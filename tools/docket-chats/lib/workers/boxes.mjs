import { mkdir, readFile, writeFile, rename, rm, link } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify, stripVTControlCharacters } from 'node:util';
import { validateAgentCommand } from '../config.mjs';
import { maskText } from './box-record.mjs';

// The commands of one cloud box provider, for the actions of the decision core (box-state.mjs).
// Each call answers done, refused or unclear and nothing else: no retry, no next step.
// Rules and evidence: docs/decisions/DKT-680.md.

const exec = promisify(execFile);
const MINUTE = 60_000;
export const BOX_LIMITS = Object.freeze({
  create: 8 * MINUTE,
  reach: MINUTE,
  setup: 15 * MINUTE,
  list: MINUTE,
  stop: 2 * MINUTE,
  delete: 2 * MINUTE,
});
const REQUIRED = ['create', 'reach', 'list', 'delete'];
const MAX_OUTPUT = 1024 * 1024;
const END_MS = 10_000; // A stopped call is answered at the latest after this, ended or not.
const BOX_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

// What each provider's CLI was really seen to print (docs/decisions/DKT-680.md). `noBoxes` stands
// before an empty JSON list. A failure is refused only if its whole output is one of `refusals`;
// any other text is unclear, because the box may exist already. {name} is our box's name.
const KNOWN = new Map([
  [
    'namespace',
    {
      noBoxes: 'No devbox available yet. Try running `devbox create`.',
      refusals: [
        [
          'capacity',
          /^rpc error: code = ResourceExhausted desc = failed to create devbox: per-user devbox limit reached \(\d+\)\. Remove unused devboxes or ask your Namespace administrator to increase the limit, then retry \(rid=[a-z0-9]+\)$/,
        ],
        [
          'name_or_argument',
          /^rpc error: code = AlreadyExists desc = failed to create devbox: devbox name "\{name\}" already exists \(rid=[a-z0-9]+\)$/,
        ],
        ['name_or_argument', /^name must be at most 63 characters$/],
      ],
    },
  ],
]);
// What stderr doesn't say beside a whole listing.
const NOT_WHOLE =
  /time[ds]?[ -]?out|deadline|time limit|rate.?limit|too many requests|larger than max|\bconnect|network|\bdial\b|unavailable|reset by peer|\bEOF\b|\bHCS_E_|\bE(?:CONN|TIMEDOUT|HOST|NOTFOUND|AI_AGAIN|PIPE)|cancell?ed|\bcreated\b|\bwait|\bread(?:y|iness)\b|\bssh|\bset[ -]?up\b|\bstart|\bboot|partial|incomplete|can(?:no|')t|could ?n[o']t|unable|unreachable|denied|skipp|missing|failed|error|warning/i;

/** DKT-750: a Docket instance's id, as Docket gives it (BOX_INSTANCE in shared/src/api/agent-workers.ts). */
export const BOX_INSTANCE = /^[a-z2-7]{8}$/;

/**
 * The same name as Docket gives the dispatch (boxName in shared/src/api/agent-workers.ts; this
 * copy because the installed runner doesn't load @docket/shared): `docket-<instance>-<dispatch>`.
 * The dispatch part is the ID without `dp_`, its letter case the other way round: an upper-case
 * letter is lower case, a lower-case one is `-` and the letter, `_` is `--`.
 */
export function boxName(dispatchId, instance) {
  const name = `docket-${instance}-${[...String(dispatchId).slice(3)]
    .map((one) =>
      one === '_'
        ? '--'
        : /[A-Z]/.test(one)
          ? one.toLowerCase()
          : /[a-z]/.test(one)
            ? `-${one}`
            : one,
    )
    .join('')}`;
  if (
    !/^dp_[A-Za-z0-9_]+$/.test(dispatchId) ||
    !BOX_INSTANCE.test(String(instance)) ||
    !BOX_NAME.test(name)
  )
    throw new Error('Invalid box dispatch ID or Docket instance');
  return name;
}

/**
 * What a listed name is: `{ instance, dispatchId }` for a Docket box of any instance, `{ older:
 * true }` for a name from before DKT-750 (`docket-dp--…`), null for any other name.
 */
export function readBoxName(name) {
  const text = String(name);
  const instance = /^docket-([a-z2-7]{8})-/.exec(text)?.[1];
  if (instance) {
    const body = text.slice(16);
    let id = 'dp_';
    for (let at = 0; at < body.length; at++) {
      const one = body[at];
      if (one !== '-') id += /[a-z]/.test(one) ? one.toUpperCase() : one;
      else if (body[at + 1] === '-' || /[a-z]/.test(body[at + 1] || '')) {
        id += body[at + 1] === '-' ? '_' : body[at + 1];
        at++;
      } else return null;
    }
    try {
      return boxName(id, instance) === text ? { instance, dispatchId: id } : null;
    } catch {
      return null;
    }
  }
  return /^docket-dp--[a-z0-9-]+$/.test(text) && text.length <= 63 ? { older: true } : null;
}

function validateCommands(config) {
  if (!config || typeof config !== 'object') throw new Error('Invalid box config');
  if (typeof config.provider !== 'string' || !config.provider.trim())
    throw new Error('Invalid box provider');
  for (const kind of Object.keys(BOX_LIMITS)) {
    const command = config[kind];
    if (command === undefined && !REQUIRED.includes(kind)) continue;
    if (
      !Array.isArray(command) ||
      !command.length ||
      command.some((part) => typeof part !== 'string' || !part || /[\r\n\0]/.test(part))
    )
      throw new Error(`Invalid box ${kind} command`);
    validateAgentCommand({ name: 'box', command: command[0], args: command.slice(1) });
    // Without the name, a stop or delete could reach every box of the account.
    if (!['list', 'setup'].includes(kind) && !command.some((part) => part.includes('{name}')))
      throw new Error(`Box ${kind} command needs the {name} placeholder`);
    if (kind === 'list' && command.some((part) => part.includes('{name}')))
      throw new Error('Box list command must list every box, not one {name}');
  }
  if (config.stop_keeps_files !== undefined && typeof config.stop_keeps_files !== 'boolean')
    throw new Error('Box stop_keeps_files must be true or false');
  return structuredClone(config);
}

const WINDOWS = process.platform === 'win32';
/** Living processes as { pid, parent, born }; born only on Windows, where a dead parent's ID can be reused. */
async function processes() {
  const { stdout } = WINDOWS
    ? await exec(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())" }',
        ],
        { windowsHide: true, timeout: 8000, maxBuffer: MAX_OUTPUT },
      )
    : await exec('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 3000, maxBuffer: MAX_OUTPUT });
  return stdout
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
    .map(([pid, parent, born = 0]) => ({ pid, parent, born }));
}

function descendants(all, root, since) {
  const found = [];
  let parents = [{ pid: root, born: since }];
  while (parents.length) {
    parents = all.filter(
      (one) =>
        one.pid !== root &&
        !found.includes(one) &&
        parents.some((parent) => one.parent === parent.pid && one.born >= parent.born),
    );
    found.push(...parents);
  }
  return found.map((one) => one.pid);
}

const end = (pid) => {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
};

/** Ends the command and everything it started, also when the command itself is gone already. */
async function endTree(child, since) {
  const { pid } = child;
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  if (WINDOWS && !gone()) {
    // Fast and whole while the command lives.
    const ended = await exec('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 5000,
    }).then(
      () => true,
      () => false,
    );
    if (ended) return;
  }
  const dead = gone();
  const all = await processes().catch(() => []);
  // The ID of a dead command can belong to a stranger by now. Only Windows still names it as the
  // parent of those it left behind; elsewhere they are in its process group.
  const ours = dead ? WINDOWS && !all.some((one) => one.pid === pid) : true;
  if (!WINDOWS) end(-pid);
  else if (!gone()) child.kill('SIGKILL');
  if (ours) descendants(all, pid, WINDOWS ? since : 0).forEach(end);
}

/** Runs one command without a shell. `ended` is exit only if it and all who hold its output are done. */
function run(argv, { limitMs, signal, drainMs, key, daytonaTestUrl, input }) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ended: 'stopped' });
    const since = Date.now() - 1000;
    let child;
    try {
      const env = { ...process.env };
      delete env.DOCKET_BOX_KEY;
      delete env.DOCKET_DAYTONA_TEST_URL;
      if (daytonaTestUrl) env.DOCKET_DAYTONA_TEST_URL = daytonaTestUrl;
      if (key) env.DOCKET_BOX_KEY = key;
      child = spawn(argv[0], argv.slice(1), {
        env,
        stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: !WINDOWS,
      });
    } catch {
      return resolve({ ended: 'not_started' });
    }
    if (input) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(input);
    }
    const kept = { stdout: [], stderr: [] };
    const timers = [];
    let size = 0;
    let cut = false;
    let closed = false;
    let treeEnded = false;
    let why = null;
    const settle = () => {
      timers.forEach(clearTimeout);
      signal?.removeEventListener('abort', stopped);
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      resolve({
        ended: why || 'exit',
        code: child.exitCode,
        cut,
        stdout: Buffer.concat(kept.stdout),
        stderr: Buffer.concat(kept.stderr),
      });
    };
    const stop = async (reason) => {
      if (why) return;
      why = reason;
      timers.push(setTimeout(settle, END_MS));
      await endTree(child, since);
      treeEnded = true;
      if (closed) settle();
    };
    const stopped = () => void stop('stopped');
    for (const name of ['stdout', 'stderr']) {
      child[name]?.on('error', () => {});
      child[name]?.on('data', (part) => {
        size += part.length;
        if (size > MAX_OUTPUT) cut = true;
        else kept[name].push(part);
      });
    }
    child.on('error', () => {
      if (child.pid !== undefined) return;
      why = 'not_started';
      settle();
    });
    child.on('exit', () => {
      // Whoever still holds the output may still be at work.
      timers.push(setTimeout(() => void stop('still_running'), drainMs));
    });
    child.on('close', () => {
      closed = true;
      if (!why || treeEnded) settle();
    });
    if (child.pid === undefined) return;
    timers.push(setTimeout(() => void stop('limit'), limitMs));
    signal?.addEventListener('abort', stopped, { once: true });
  });
}

/** The names of a whole listing, or null. It is a JSON array, or an object with nothing but one. */
function listedNames(bytes, sentence) {
  let value;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const said = sentence !== undefined && text.startsWith(sentence);
    value = JSON.parse(said ? text.slice(sentence.length) : text);
    if (said && !(Array.isArray(value) && value.length === 0)) return null;
  } catch {
    return null;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const fields = Object.keys(value);
    if (fields.length !== 1 || /error|warning/i.test(fields[0])) return null;
    value = value[fields[0]];
  }
  if (!Array.isArray(value)) return null;
  const names = value.map((entry) => (typeof entry === 'string' ? entry : entry?.name));
  return names.every((name) => typeof name === 'string' && name) ? names : null;
}

const plain = (bytes) => stripVTControlCharacters(String(bytes ?? ''));

function answerOf(kind, name, known, call, builtin) {
  const unclear = (why) => ({ result: 'unclear', why });
  if (call.ended !== 'exit') return unclear(call.ended);
  if (call.code === null) return unclear('killed');
  if (call.cut && (kind === 'list' || call.code !== 0)) return unclear('output_cut');
  if (builtin && call.code !== 0 && !call.stdout.length) {
    const why = /^refused: (exists|capacity|key|snapshot_rights)\r?\n?$/.exec(
      String(call.stderr),
    )?.[1];
    if (why)
      return { result: 'refused', why, ...(kind === 'create' && { capacity: why === 'capacity' }) };
  }
  if (kind === 'list') {
    if (call.code !== 0) return unclear('failed');
    if (NOT_WHOLE.test(plain(call.stderr))) return unclear('not_whole');
    const names = listedNames(call.stdout, known?.noBoxes);
    if (!names) return unclear('not_a_list');
    return { result: 'done', ...(name && { present: names.includes(name) }), names };
  }
  if (call.code === 0) return { result: 'done' };
  const lines = plain(`${call.stderr}\n${call.stdout}`).split(/\r?\n/).filter(Boolean);
  const text = lines.length === 1 ? lines[0].replaceAll(`"${name}"`, '"{name}"') : '';
  const why = known?.refusals.find(([, whole]) => whole.test(text))?.[0];
  if (!why) return unclear('failed');
  return { result: 'refused', why, ...(kind === 'create' && { capacity: why === 'capacity' }) };
}

// Each launch gets an immutable file, even if two connections renew together.
async function daytonaHost(home, name, token, test) {
  const dir = join(home, 'daytona-hosts', name);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const known = join(home, 'daytona-known-hosts');
  const quote = (path) => {
    if (/["\r\n]/.test(path)) throw Error();
    return '"' + path.replaceAll('\\', '/').replaceAll('%', '%%') + '"';
  };
  await writeFile(known, '', { flag: 'a', mode: 0o600 });
  const file = join(dir, randomUUID());
  const entry = [
    'Host ' + name + '.daytona.docket',
    'User ' + token,
    'HostName ' + (test ? '127.0.0.1' : 'ssh.app.daytona.io'),
    ...(test ? ['Port ' + test.port, 'IdentityFile ' + quote(test.identity)] : []),
    'StrictHostKeyChecking accept-new',
    'GlobalKnownHostsFile none',
    'UserKnownHostsFile ' + quote(known),
    'UpdateHostKeys no',
    '',
  ].join('\n');
  await writeFile(file, entry, { flag: 'wx', mode: 0o600 });
  await link(file, file + '.tmp');
  await rename(file + '.tmp', join(dir, 'current'));
  const hosts = join(home, 'provider-hosts');
  // Include at global scope. Appending after another Host would scope it to that alias.
  const include = 'Include ' + quote(join(home, 'daytona-hosts', '*', 'current')) + '\n';
  const existing = await readFile(hosts, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (!existing.startsWith(include)) {
    const temp = hosts + '.' + randomUUID();
    await writeFile(temp, include + existing, { flag: 'wx', mode: 0o600 });
    await rename(temp, hosts);
  }
  return file;
}

function builtinDaytona(commands, argv) {
  return commands.provider === 'daytona' && argv?.[0] === 'docket-box' && argv[1] === 'daytona';
}

// Custom providers can share the Daytona settings schema without issuing SSH files.
export function usesDaytonaSetup(config) {
  return Boolean(config.box_settings?.setup && builtinDaytona(config, config.reach));
}

/**
 * create, reach, setup, list, stop and delete for one machine's config. Each takes the box name and
 * { limitMs, signal }, and answers { result: done | refused | unclear, why?, ...facts of the core }.
 * A call that its limit or signal ends is unclear, and its whole process tree ends with it.
 * list without a name answers `names` alone.
 *
 * Every answer that isn't done logs the provider's text. The default mask knows the usual secret
 * shapes only: the caller must pass one that also knows the secrets saved in the box store.
 */
export function createBoxCommands(
  config,
  {
    log = () => {},
    mask = maskText,
    readProviderKey,
    home,
    addKnownSecret,
    daytonaTestUrl,
    daytonaTestSsh,
    drainMs = 2000,
  } = {},
) {
  const commands = validateCommands(config);
  const report = async (kind, { result, why }, { stderr, stdout }) => {
    try {
      const text = mask(
        [stderr, stdout]
          .filter((part) => part?.length)
          .map(plain)
          .join(' '),
      );
      await log(`Box ${kind} ${result} (${why}): ${JSON.stringify(text.slice(0, 300))}`);
    } catch {
      // A log that fails never changes the answer.
    }
  };
  const call = async (kind, name, { limitMs = BOX_LIMITS[kind], signal, snapshot, extra } = {}) => {
    if (!Number.isFinite(limitMs) || limitMs <= 0 || limitMs >= 2 ** 31)
      throw new TypeError('Invalid box time limit');
    const everyBox = kind === 'list' && name === undefined;
    if (!everyBox && (typeof name !== 'string' || !BOX_NAME.test(name)))
      return { result: 'refused', why: 'name_or_argument' };
    if (kind === 'stop' && !(commands.stop && commands.stop_keeps_files === true))
      return { result: 'refused', why: 'not_marked' };
    // The project script belongs to the claimed sandbox, never the runner's shell.
    const projectSetup = commands.box_settings?.setup;
    if (kind === 'setup' && usesDaytonaSetup(commands)) {
      const access = await call('reach', name, { signal });
      if (access.result !== 'done' || !access.sshFile) return { result: 'unclear', why: 'failed' };
      const argv = [
        'ssh',
        '-T',
        '-F',
        access.sshFile,
        '-o',
        'BatchMode=yes',
        '-o',
        'ClearAllForwardings=yes',
        '--',
        name + '.daytona.docket',
        'sh -s',
      ];
      const ran = await run(argv, { limitMs, signal, drainMs, input: projectSetup + '\n' });
      // Suppress project output, including any shell diagnostics or partial secrets.
      return ran.ended === 'exit' && ran.code === 0
        ? { result: 'done' }
        : { result: 'unclear', why: 'failed' };
    }
    const snapshotCall = kind === 'snapshot-ensure' || kind === 'snapshot-prune';
    if ((snapshotCall || snapshot) && !builtinDaytona(commands, commands.create))
      return { result: 'refused', why: 'snapshot_provider' };
    if (!snapshotCall && !commands[kind]) return { result: 'done' };
    const argv = snapshotCall
      ? ['docket-box', 'daytona', kind, ...extra]
      : commands[kind].map((part) => part.replaceAll('{name}', name));
    // Setup runs project code. Only provider lifecycle commands can use the key.

    const builtin = kind !== 'setup' && builtinDaytona(commands, argv);
    const observation = builtin ? {} : undefined;
    const key = kind === 'setup' ? null : await readProviderKey?.(commands.provider, observation);
    if (builtin) {
      if (!key) return { result: 'refused', why: 'no_key' };
      if (argv[2] !== kind) return { result: 'refused', why: 'name_or_argument' };
      argv.splice(
        0,
        1,
        process.execPath,
        fileURLToPath(new URL('./providers/daytona.mjs', import.meta.url)),
      );
      if (kind === 'create') argv.push(...(commands.box_settings?.create_flags ?? []));
    }
    if (snapshotCall && home) argv.push('--records', join(home, 'daytona-snapshots'));
    if (kind === 'create' && snapshot) argv.push('--snapshot', snapshot);
    const ran = await run(argv, {
      limitMs,
      signal,
      drainMs,
      key,
      daytonaTestUrl: builtin ? daytonaTestUrl : undefined,
    });
    if (builtin && ran.code === 0 && ran.ended === 'exit') {
      try {
        if (kind === 'reach') {
          const token = String(ran.stdout);
          if (ran.cut || !token || !home) throw Error();
          addKnownSecret(token);
          const sshFile = await daytonaHost(home, name, token, daytonaTestUrl && daytonaTestSsh);
          await observation?.record?.(true);
          return { result: 'done', sshFile };
        }
        if (kind === 'delete' && home)
          await rm(join(home, 'daytona-hosts', name), { recursive: true, force: true });
      } catch {
        return { result: 'unclear', why: 'failed' };
      }
    }
    const answer = answerOf(kind, name, KNOWN.get(commands.provider), ran, builtin);
    if (answer.result === 'done' || answer.why === 'key')
      await observation?.record?.(answer.result === 'done');
    // Never log keyed output, even a truncated fragment. Only list returns provider text.
    if (key && answer.names?.some((value) => value.includes(key)))
      return { result: 'unclear', why: 'not_a_list' };
    if (answer.result !== 'done') void report(kind, answer, key ? {} : ran);
    return answer;
  };
  const actions = Object.fromEntries(
    Object.keys(BOX_LIMITS).map((kind) => [kind, (name, options) => call(kind, name, options)]),
  );
  actions.snapshotEnsure = (name, { snapshot, dockerfile, size, ...options }) =>
    call('snapshot-ensure', name, {
      ...options,
      extra: [
        snapshot,
        '--dockerfile',
        dockerfile,
        '--cpu',
        String(size.vcpu),
        '--memory',
        String(size.ram_gib),
        '--disk',
        String(size.disk_gib),
      ],
    });
  actions.snapshotPrune = (name, { project, snapshot, ...options }) =>
    call('snapshot-prune', name, { ...options, extra: [project, '--keep', snapshot] });
  actions.check = async (options) => {
    const answer = await actions.list(undefined, options);
    if (answer.result === 'done') return 'works';
    if (answer.why === 'key') return 'key not accepted';
    if (answer.why === 'no_key') return 'no key saved';
    return 'could not list sandboxes';
  };
  return actions;
}

// DKT-787: the box presets of providers.json, for Settings > Workers' "Fill from a preset". The
// same list, bounds and header as shared/src/api/agent-workers.ts (a contract test compares them;
// the installed runner doesn't load @docket/shared). Docket checks and masks them again.
export const BOX_PRESET_HEADER = 'x-docket-runner-box-presets';
export const BOX_PRESET_KEYS = Object.freeze([
  'name',
  'provider',
  'create',
  'reach',
  'list',
  'delete',
  'setup',
  'stop',
  'stop_keeps_files',
  'target',
  'work_dir',
  'slots',
  'hourly_price_usd',
  'weekly_cap_usd',
]);
/** Half of Node's 16 KB for all of a request's headers: the rest stays free (DKT-787.md). */
export const BOX_PRESET_LIMITS = Object.freeze({ count: 10, header_chars: 8192 });
const bounded = (max) => (value) =>
  typeof value === 'string' && value.length >= 1 && value.length <= max;
const commandOk = (value) =>
  Array.isArray(value) && value.length >= 1 && value.length <= 30 && value.every(bounded(500));
const amount = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100_000;
const PRESET_RULES = {
  name: bounded(60),
  provider: bounded(100),
  create: commandOk,
  reach: commandOk,
  list: commandOk,
  delete: commandOk,
  setup: commandOk,
  stop: commandOk,
  stop_keeps_files: (value) => typeof value === 'boolean',
  target: bounded(200),
  work_dir: bounded(1000),
  slots: (value) => Number.isInteger(value) && value >= 1 && value <= 100,
  hourly_price_usd: amount,
  weekly_cap_usd: amount,
};
const PRESET_REQUIRED = ['name', 'provider', 'create', 'reach', 'list', 'delete'];
const plainObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
/** A value within its key's bounds: the same rules as Docket's boxPresetSchema (a test compares). */
export const presetValueOk = (key, value) => Boolean(PRESET_RULES[key]?.(value));

const MASKED = '[masked secret]';
/**
 * Values shaped like a credential, beyond the usual secret shapes that maskText knows. A name is a
 * credential's when one of its word parts (split at -, _, . and camelCase) is token, secret,
 * password, pass, auth, key and the like, unless it names a file, path or folder. Such a name set
 * anywhere in a value (`--token=…`, `--env=GITHUB_TOKEN=…`, `?access_token=…`, `NSC_AUTH=…`) or as a
 * header (`X-Api-Key: …`, `Authorization: …`), Bearer and a token, and user:pass@ make the whole
 * value go. A flag such as --token or a bare Bearer makes the next argument one. Settings then
 * shows the preset as one it can't fill. A credential behind a flag or encoding not listed here
 * (-p, --pass or --auth with a separate value, base64) still travels: README and DKT-787.md.
 */
const CREDENTIAL_WORDS = new Set([
  'token',
  'tokens',
  'secret',
  'secrets',
  'password',
  'passwd',
  'pass',
  'pwd',
  'auth',
  'authorization',
  'key',
  'apikey',
  'credential',
  'credentials',
]);
const NOT_THE_VALUE = new Set(['file', 'path', 'dir']);
const credentialName = (name) => {
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return (
    !parts.some((part) => NOT_THE_VALUE.has(part)) &&
    parts.some((part) => CREDENTIAL_WORDS.has(part))
  );
};
/** Each NAME= in a value: at its start, or after a space, =, ?, &, ;, , or /, with any dashes. */
const ASSIGNMENT = /(?<=^|[\s=?&;,/])-{0,2}([A-Za-z][\w.-]*)=/g;
const HEADER = /^\s*([A-Za-z][\w-]*)\s*:\s*\S/;
const credentialShaped = (value) =>
  [...value.matchAll(ASSIGNMENT)].some((match) => credentialName(match[1])) ||
  (HEADER.test(value) && credentialName(HEADER.exec(value)[1])) ||
  /\bbearer\s+\S/i.test(value) ||
  /[^\s/@:]+:[^\s/@]+@/.test(value);
const NEXT_IS_CREDENTIAL =
  /^(?:--?[\w-]*(?:token|password|passwd|secret|api[-_]?key)|(?:authorization:\s*)?bearer)$/i;
const dropCredentials = (value) =>
  Array.isArray(value)
    ? value.map((part, i) =>
        credentialShaped(part) || (i > 0 && NEXT_IS_CREDENTIAL.test(value[i - 1])) ? MASKED : part,
      )
    : typeof value === 'string' && credentialShaped(value)
      ? MASKED
      : value;

/**
 * The presets of a providers.json, as Docket gets them: allow-listed keys only, each value within
 * a saved box's bounds (a preset with one outside is left out whole), every string masked, at most
 * BOX_PRESET_LIMITS.count. `name` is the file's key; slots and prices sit beside `config`.
 */
export function boxPresets(file, { mask = (value) => maskText(value) } = {}) {
  if (!plainObject(file)) return [];
  const presets = [];
  for (const [name, entry] of Object.entries(file)) {
    if (presets.length >= BOX_PRESET_LIMITS.count) break;
    if (!plainObject(entry)) continue;
    const config = plainObject(entry.config) ? entry.config : {};
    const source = { ...config, name, slots: entry.slots };
    source.hourly_price_usd = entry.hourly_price_usd;
    source.weekly_cap_usd = entry.weekly_cap_usd;
    const preset = {};
    for (const key of BOX_PRESET_KEYS) if (source[key] !== undefined) preset[key] = source[key];
    if (PRESET_REQUIRED.some((key) => preset[key] === undefined)) continue;
    if (!Object.entries(preset).every(([key, value]) => PRESET_RULES[key](value))) continue;
    for (const [key, raw] of Object.entries(preset)) {
      const value = dropCredentials(raw);
      if (typeof value === 'string') preset[key] = mask(value);
      else if (Array.isArray(value)) preset[key] = value.map((part) => mask(part));
    }
    presets.push(preset);
  }
  return presets;
}

/** The header's value: base64url JSON, the presets in order while they fit its bound. */
export function boxPresetsHeader(presets, log = () => {}) {
  const sent = [];
  for (const preset of presets) {
    const next = Buffer.from(JSON.stringify([...sent, preset])).toString('base64url');
    if (next.length <= BOX_PRESET_LIMITS.header_chars) sent.push(preset);
    else log(`Box preset ${preset.name} left out: the presets are too long for one heartbeat`);
  }
  return Buffer.from(JSON.stringify(sent)).toString('base64url');
}

/**
 * Reads providers.json in the background, at most once a minute: `now()` never waits for the disk.
 * A file that can't be read or isn't JSON gives undefined, so no header is sent and Docket keeps
 * what it had.
 */
export function createPresetReader({ path, mask, log = () => {}, everyMs = MINUTE }) {
  let value;
  let readAt = -Infinity;
  let reading = null;
  let logged = '';
  /** Each line once, until what it says changes. */
  const report = (lines) => {
    const now = lines.join('\n');
    if (now !== logged) for (const line of lines) log(line);
    logged = now;
  };
  const read = () => {
    const lines = [];
    return import('node:fs/promises')
      .then(({ readFile }) => readFile(path, 'utf8'))
      .then(
        (body) =>
          (value = boxPresetsHeader(boxPresets(JSON.parse(body), { mask }), (line) =>
            lines.push(line),
          )),
      )
      .catch(() => {
        value = undefined;
        lines.push("Box presets not sent: providers.json can't be read or isn't JSON");
      })
      .finally(() => {
        report(lines);
        readAt = Date.now();
        reading = null;
      });
  };
  return {
    now() {
      if (!reading && Date.now() - readAt >= everyMs) reading = read();
      return value;
    },
  };
}
