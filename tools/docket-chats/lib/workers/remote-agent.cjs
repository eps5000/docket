#!/usr/bin/env node
'use strict';
// Runs one worker's agent on a remote machine, behind the SSH link of one launch.
// finish (ssh.mjs) sends this same file to a cloud box and uses its functions there.
// Rules and evidence: docs/decisions/DKT-681.md.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');

// No KEY, SECRET or TOKEN in the name: agents hide such variables from their commands.
const LAUNCH_ENV = 'DOCKET_LAUNCH_ID';
// Codex may need a second try in one launch. Each wrapper marks what it started, and stops only that.
const TRY_ENV = 'DOCKET_LAUNCH_TRY';
const LINK = '{"docket_link":';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const missing = (error) => error.code === 'ENOENT' || error.code === 'ESRCH';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, file);
}

/** One living process, or null. A leader that ended before its other threads still lives. */
function readProcess(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [state, parent, ...rest] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ended = /[ZXx]/.test(state);
    if (ended && fs.readdirSync(`/proc/${pid}/task`).length < 2) return null;
    const uids = /^Uid:\s+(.*)$/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1];
    return {
      pid,
      ended,
      name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')),
      parent: Number(parent),
      born: Number(rest[17]), // clock ticks since the machine's start
      uids: uids.split(/\s+/).map(Number),
    };
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

function bootId() {
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return null; // Not Linux: an SSH machine of another kind, never a box.
  }
}

/** The connections of the SSH service run as its user and hide their environment. */
function sshSession(one) {
  const parent = one.name.startsWith('sshd') && readProcess(one.parent);
  return !!parent && parent.name.startsWith('sshd') && parent.uids[0] === 0;
}

/** Every process with these marks, and those that could be one: hidden, ours and born since then. */
function scanLaunch(marks, since) {
  const found = [];
  const unknown = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    const one = readProcess(entry);
    if (!one) continue;
    let env = null;
    try {
      if (!one.ended) env = fs.readFileSync(`/proc/${entry}/environ`, 'latin1');
    } catch (error) {
      if (missing(error)) continue;
    }
    if (env === null) {
      if (one.born >= since && one.uids.includes(process.getuid()) && !sshSession(one))
        unknown.push(one);
      continue;
    }
    const variables = env.split('\0');
    if (marks.every((mark) => variables.includes(mark))) found.push(one);
  }
  return { found, unknown };
}

/**
 * Stops every process of a launch, or of one try. stopped is true only after two scans in a row
 * without one: a single scan can miss a child whose parent ends at that moment.
 */
async function stopLaunch(launchId, options = {}) {
  const { tryId, since = Infinity, graceMs = 2000, limitMs = 10_000 } = options;
  const marks = [`${LAUNCH_ENV}=${launchId}`, ...(tryId ? [`${TRY_ENV}=${tryId}`] : [])];
  const started = performance.now();
  const asked = new Map();
  for (let empty = 0; ; await pause(100)) {
    const { found, unknown } = scanLaunch(marks, since);
    const now = performance.now();
    for (const { pid, born } of found) {
      const id = `${pid}:${born}`;
      if (!asked.has(id)) asked.set(id, now);
      try {
        if (asked.get(id) === now) process.kill(pid, 'SIGTERM');
        else if (now - asked.get(id) >= graceMs) process.kill(pid, 'SIGKILL');
      } catch {
        /* the next scan tells whether it is still there */
      }
    }
    empty = found.length || unknown.length ? 0 : empty + 1;
    if (empty === 2 || now - started > limitMs) return { stopped: empty === 2 };
  }
}

const launchFile = (folder, launchId, kind) =>
  path.join(
    folder,
    'launches',
    `${createHash('sha256').update(launchId).digest('hex').slice(0, 32)}.${kind}.json`,
  );

/** Marks a launch as started, then looks whether it is closed. closeLaunch does it the other way round. */
function openLaunch(folder, launchId) {
  const file = launchFile(folder, launchId, 'started');
  const boot = bootId();
  const earlier = readJson(file); // Codex's second try keeps the time of the first.
  if (!earlier || earlier.boot_id !== boot)
    writeJson(file, { boot_id: boot, born: readProcess(process.pid)?.born ?? 0 });
  return readJson(launchFile(folder, launchId, 'closed')) === null;
}

/** After this no wrapper of the launch starts an agent. Returns the launch's trace, or null. */
function closeLaunch(folder, launchId) {
  writeJson(launchFile(folder, launchId, 'closed'), {});
  return readJson(launchFile(folder, launchId, 'started'));
}

const isClosed = (folder, launchId) => readJson(launchFile(folder, launchId, 'closed')) !== null;

// ---- DKT-451: what one launch hands its agent. Only the private folder holds it, until the wipe.
const SECRETS = ['sign-in', 'secrets.json', 'github-token', 'gh'];
function wipeSecrets({ folder }) {
  for (const name of SECRETS) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
  return true;
}
const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
/** As agentConfigVariant on this PC: ours wins, and a path in replace is ours alone. */
function mergeConfig(base, ours, replace, prefix = '') {
  const merged = { ...base };
  for (const [key, value] of Object.entries(ours)) {
    const at = prefix ? `${prefix}.${key}` : key;
    merged[key] =
      plain(value) && !replace.has(at)
        ? mergeConfig(plain(merged[key]) ? merged[key] : {}, value, replace, at)
        : value;
  }
  return merged;
}
/** This launch's secrets: a file left by an older launch (its wipe failed) is not used. */
function launchSecrets(file, launchId) {
  const secrets = readJson(file);
  return (secrets?.launch_id === launchId && secrets.env) || {};
}
/** The machine's environment, the launch's settings, its secrets; a JSON setting of the machine stays under ours. */
function agentEnv(machine, spec, secrets = {}) {
  const env = { ...machine, ...spec.env, ...secrets };
  for (const [name, replace] of Object.entries(spec.merge_env || {})) {
    let theirs;
    try {
      theirs = JSON.parse(machine[name]);
    } catch {
      continue; // Unreadable or absent: ours alone, as before.
    }
    if (!plain(theirs) || !spec.env?.[name]) continue;
    // As agentConfigVariant: a replaced path written as a dotted key of the machine's goes too.
    for (const at of replace) {
      const [head, ...rest] = at.split('.');
      for (const key of Object.keys(theirs))
        if (key === at || key.startsWith(`${at}.`)) delete theirs[key];
      if (rest.length === 1 && plain(theirs[head])) {
        theirs[head] = { ...theirs[head] };
        for (const key of Object.keys(theirs[head]))
          if (key.startsWith(`${rest[0]}.`)) delete theirs[head][key];
      }
    }
    env[name] = JSON.stringify(mergeConfig(theirs, JSON.parse(spec.env[name]), new Set(replace)));
  }
  return env;
}

// ---- What ssh.mjs does on a cloud box. Each function gets { folder, ... } and answers in JSON.
const boxFile = (folder) => path.join(folder, 'box.json');
const copyFile = (folder) => path.join(folder, 'run-copy.json');
const copyFolder = (folder) => path.join(folder, 'resume'); // as in remote-bridge.cjs
const SHA = /^[0-9a-f]{40,64}$/;

async function markBox({ folder, cwd, generation }, execGit) {
  const earlier = readJson(boxFile(folder));
  if (earlier) return earlier.generation === generation ? 'done' : 'refused';
  const origin = await execGit(cwd, ['config', '--get', 'remote.origin.url'], 15_000);
  // DKT-700 (G35): the commit it starts at is no work of the worker's, even once origin drops it.
  const start = await execGit(cwd, ['rev-parse', 'HEAD'], 15_000).catch(() => null);
  writeJson(boxFile(folder), { generation, cwd, origin, ...(SHA.test(start) ? { start } : {}) });
  return 'done';
}

/** The run credentials that the box holds since this launch began, if it began. */
function copiesOf({ folder, launchId }) {
  if (readJson(copyFile(folder))?.launch_id !== launchId) return { tagged: false };
  if (!isClosed(folder, launchId)) throw new Error('This launch may still run');
  const files = {};
  const root = copyFolder(folder);
  for (const bucket of fs.existsSync(root) ? fs.readdirSync(root) : [])
    for (const name of fs.readdirSync(path.join(root, bucket))) {
      if (!/^run_[A-Za-z0-9_-]{1,96}\.json$/.test(name)) continue; // A lock or a half-written copy.
      const file = path.join(root, bucket, name);
      const { size } = fs.lstatSync(file);
      if (!fs.lstatSync(file).isFile() || size > 16_384 || files[name])
        throw new Error('Unsafe run credential');
      files[name] = fs.readFileSync(file).toString('base64');
    }
  return { tagged: true, files };
}

function putCopies({ folder, launchId, files }) {
  if (isClosed(folder, launchId)) throw new Error('This launch is closed');
  const { proxyPort, proxyKey } = readJson(path.join(folder, 'bridge.json'));
  const url = `http://127.0.0.1:${proxyPort}/${proxyKey}`;
  // Without the tag, what lies here is worth nothing: this PC's copy stays the valid one.
  fs.rmSync(copyFile(folder), { force: true });
  fs.rmSync(copyFolder(folder), { recursive: true, force: true });
  const bucket = createHash('sha256').update(url).digest('hex').slice(0, 24);
  for (const [name, copy] of Object.entries(files))
    writeJson(path.join(copyFolder(folder), bucket, name), { ...copy, url });
  writeJson(copyFile(folder), { launch_id: launchId });
  return true;
}

async function finishLaunch({ folder, launchId, generation, take, graceMs, limitMs }) {
  const box = readJson(boxFile(folder));
  if (!box) return { stopped: false };
  if (box.generation !== generation) return { other_box: true };
  const trace = closeLaunch(folder, launchId);
  const boot = bootId();
  const rebooted = !!trace?.boot_id && !!boot && trace.boot_id !== boot;
  // Hidden processes count only beside a launch that really started, and not after a restart.
  const since = trace && !rebooted ? trace.born : Infinity;
  const { stopped } = await stopLaunch(launchId, { since, graceMs, limitMs });
  // DKT-451: once nothing of the launch runs, its sign-in and token go, also on a box that is kept.
  if (stopped) wipeSecrets({ folder });
  return { stopped, ...(stopped && take ? copiesOf({ folder, launchId }) : { tagged: false }) };
}

/** What Git leaves in a worktree's folder during a rebase, merge, cherry-pick or revert. */
const UNFINISHED =
  /^(rebase-merge|rebase-apply|MERGE_HEAD|MERGE_AUTOSTASH|CHERRY_PICK_HEAD|REVERT_HEAD|sequencer)$/;

/**
 * Whether all work in the box's clone is on origin. Only after finishLaunch, with the copies saved.
 * DKT-527: readOnly stops nothing and removes nothing, so it may run while the agent still works
 * (the push turn) and after the end (the sweep).
 */
async function workState({ folder, launchId, gitTimeoutMs, readOnly = false, worktree }, execGit) {
  // This PC has the valid copy now. A late call leaves the copy of a newer launch alone.
  if (!readOnly && readJson(copyFile(folder))?.launch_id === launchId) {
    fs.rmSync(copyFile(folder));
    fs.rmSync(copyFolder(folder), { recursive: true, force: true });
  }
  // DKT-775: an SSH machine has no box.json; the runner gives what it recorded at prepare.
  const { cwd, origin, start } = worktree || readJson(boxFile(folder));
  // The worker could write the clone's settings and hooks. None of them runs here.
  const fixed = [
    'core.hooksPath=/dev/null',
    'core.fsmonitor=false',
    'gc.auto=0',
    'maintenance.auto=false',
  ];
  const git = (dir, ...args) =>
    execGit(
      dir,
      ['--no-replace-objects', ...fixed.flatMap((setting) => ['-c', setting]), ...args],
      gitTimeoutMs,
    );
  const no = (reason) => ({ clean: false, reason });
  const locked = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .some((entry) =>
        entry.isDirectory()
          ? entry.name !== 'objects' && locked(path.join(dir, entry.name))
          : entry.name.endsWith('.lock'),
      );
  // An older finish whose link broke may still be at work, or a killed command left it half done.
  if (locked(path.resolve(cwd, await git(cwd, 'rev-parse', '--git-common-dir'))))
    return { unclear: true };
  // Fetch takes the first of several URLs: exactly one, the recorded one (DKT-775).
  if ((await git(cwd, 'config', '--get-all', 'remote.origin.url')) !== origin)
    return no('origin_changed');
  // DKT-775: a clone's own insteadOf or pushInsteadOf sends Git elsewhere than that origin.
  const scoped = await git(cwd, 'config', '--list', '--show-scope', '--includes');
  if (
    scoped.split('\n').some((line) => /^(local|worktree)\turl\..*\.(push)?insteadof=/i.test(line))
  )
    return no('origin_changed');
  const trees = (await git(cwd, 'worktree', 'list', '--porcelain')).split(/\n\n+/).map((block) =>
    Object.fromEntries(
      block.split('\n').map((line) => {
        const [key] = line.split(' ', 1);
        return [key, line.slice(key.length + 1)];
      }),
    ),
  );
  if (fs.realpathSync(trees[0].worktree) !== fs.realpathSync(cwd))
    throw new Error('Incomplete list of worktrees');
  for (const tree of trees) {
    if ('prunable' in tree) return no('worktree_missing'); // Deleted or moved: nobody can tell.
    // Such an operation can hold changes that no branch, stash or status shows.
    const gitDir = await git(tree.worktree, 'rev-parse', '--absolute-git-dir');
    const inGitDir = fs.readdirSync(gitDir);
    if (inGitDir.some((name) => UNFINISHED.test(name))) return no('unfinished');
    // A submodule that was fetched is a repository of its own, also after it was put away.
    const unused = await git(tree.worktree, 'submodule', 'status').then(
      (list) => list.split('\n').every((line) => !line || line.startsWith('-')),
      // It fails for a repository that was added without being a submodule. Any other failure,
      // a broken .gitmodules or a timeout, says nothing about the work: DKT-700 (G36).
      (error) => (/no submodule mapping found/.test(error.gitStderr || '') ? false : null),
    );
    if (unused === null) return { unclear: true };
    if (!unused || inGitDir.includes('modules')) return no('submodule');
    const status = [
      'status',
      '--porcelain',
      '--untracked-files=normal',
      '--ignore-submodules=none',
    ];
    if (await git(tree.worktree, ...status)) return no('uncommitted');
  }
  const format = '--format=%(objectname) %(refname)';
  const refs = (await git(cwd, 'for-each-ref', format, 'refs/heads', 'refs/stash'))
    .split('\n')
    .filter(Boolean);
  if (refs.some((line) => line.endsWith(' refs/stash'))) return no('stash');
  const tips = [...trees.map((tree) => tree.HEAD), ...refs.map((line) => line.split(' ')[0])];
  const commits = [...new Set(tips)].filter((tip) => !/^0+$/.test(tip)); // Zeros: no commit yet.
  if (!commits.every((tip) => SHA.test(tip))) throw new Error('Unreadable commit');
  const refspec = '+refs/heads/*:refs/remotes/origin/*';
  try {
    const quiet = ['--quiet', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head'];
    await git(cwd, 'fetch', ...quiet, '--prune', 'origin', refspec);
  } catch (error) {
    if (/\.lock|File exists|cannot lock/i.test(error.gitStderr || '')) return { unclear: true };
    return no('origin_unreachable');
  }
  // The start and its history count as on origin; a commit on top of it still counts as work.
  const known =
    SHA.test(start || '') &&
    (await git(cwd, 'cat-file', '-e', `${start}^{commit}`).then(
      () => true,
      () => false,
    ));
  const missingOf = (...some) =>
    git(
      cwd,
      'rev-list',
      '--max-count=1',
      ...some,
      '--not',
      '--remotes=origin',
      ...(known ? [start] : []),
    );
  if (!commits.length || !(await missingOf(...commits))) return { clean: true };
  // A branch that was merged as one new commit and deleted is still on origin, under its PR.
  let pulls;
  try {
    pulls = await git(cwd, 'ls-remote', 'origin', 'refs/pull/*/head');
  } catch {
    return no('origin_unreachable');
  }
  const onPulls = new Set(pulls.split('\n').map((line) => line.split('\t')[0]));
  for (const tip of commits)
    if (!onPulls.has(tip) && (await missingOf(tip))) return no('not_on_origin');
  return { clean: true };
}

// ---- DKT-775: an SSH worker's worktree, <workDir>/<dispatch id>, at its dispatch's end.

/** The processes whose current folder or an open file is inside target. Null without /proc. */
function usersOf(target) {
  if (!fs.existsSync('/proc/self/fd')) return null;
  const inside = (link) => link === target || link.startsWith(target + path.sep);
  const found = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    const links = [];
    try {
      links.push(fs.readlinkSync(`/proc/${entry}/cwd`));
      for (const fd of fs.readdirSync(`/proc/${entry}/fd`))
        links.push(fs.readlinkSync(`/proc/${entry}/fd/${fd}`));
    } catch {
      /* Ended meanwhile, or another user's: what could be read counts. */
    }
    if (links.some(inside)) found.push(Number(entry));
  }
  return found;
}

/**
 * Checks and removes the worktree in one call, never signalling a process: its path must be
 * exactly <workDir>/<dispatch id> and no link, nothing may run in it (two empty scans in a row),
 * and all its work must be on the recorded origin. A folder that isn't there is gone.
 */
async function removeWorktree(
  { workDir, dispatchId, origin, start, gitTimeoutMs, settleMs = 10_000 },
  execGit,
) {
  if (!/^dp_[A-Za-z0-9_]{1,96}$/.test(dispatchId || '')) throw new Error('Invalid dispatch');
  const folder = path.join(workDir, dispatchId);
  const kept = (reason) => ({ clean: false, reason });
  let target;
  const ours = () => {
    const stat = fs.lstatSync(folder);
    return !stat.isSymbolicLink() && stat.isDirectory() && fs.realpathSync(folder) === target;
  };
  try {
    target = path.join(fs.realpathSync(workDir), dispatchId);
  } catch {
    // An unmounted disk or an unreadable work folder says nothing about the worktree in it.
    return kept('unreadable');
  }
  try {
    if (!ours()) return kept('unreadable');
  } catch (error) {
    if (missing(error)) return { gone: true };
    throw error;
  }
  if (!fs.existsSync(path.join(target, '.git'))) return kept('unreadable');
  for (let empty = 0, started = Date.now(); empty < 2; await pause(100)) {
    const users = usersOf(target);
    if (users === null) return kept('unreadable');
    empty = users.length ? 0 : empty + 1;
    if (users.length && Date.now() - started > settleMs) return kept('agent_running');
  }
  const work = await workState(
    { gitTimeoutMs, readOnly: true, worktree: { cwd: target, origin, start } },
    execGit,
  );
  if (!work || work.unclear) return kept('unreadable');
  if (!work.clean) return kept(work.reason);
  // Whatever started in it during the Git checks keeps it too.
  const late = usersOf(target);
  if (late === null) return kept('unreadable');
  if (late.length) return kept('agent_running');
  if (!ours()) return kept('unreadable');
  fs.rmSync(target, { recursive: true, force: true });
  return { removed: true };
}

function eachLine(stream, onLine) {
  let rest = [];
  stream.on('data', (chunk) => {
    let from = 0;
    for (let at; (at = chunk.indexOf(10, from)) >= 0; from = at + 1) {
      onLine(Buffer.concat([...rest, chunk.subarray(from, at + 1)]));
      rest = [];
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  });
}

function cpuFile(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return ''; // This controller may be absent or hidden from the worker.
  }
}

function agentCommand(spec, read = cpuFile) {
  const root = '/sys/fs/cgroup';
  const maximum = read(root + '/cpu.max');
  const [quota, period] = maximum
    ? maximum.split(/\s+/)
    : [read(root + '/cpu/cpu.cfs_quota_us'), read(root + '/cpu/cpu.cfs_period_us')];
  if (!(Number(quota) > 0 && Number(period) > 0)) return spec;
  const count = Math.ceil(Number(quota) / Number(period));
  // CPU IDs need not start at zero, or even be contiguous inside a cpuset.
  const allowed = read('/proc/self/status').match(/^Cpus_allowed_list:\s*([\d,-]+)/m)?.[1];
  if (!allowed) return spec;
  const cpus = [];
  for (const range of allowed.split(',')) {
    const [first, last = first] = range.split('-').map(Number);
    for (let cpu = first; cpu <= last; cpu++) {
      if (cpus.length === count)
        return { command: 'taskset', args: ['-c', cpus.join(','), spec.command, ...spec.args] };
      cpus.push(cpu);
    }
  }
  return spec;
}

async function run(configPath) {
  const spec = readJson(configPath);
  const launchId = process.env[LAUNCH_ENV];
  // Without its settings the launch is over: an SSH machine's private folder is removed then.
  if (!spec || !launchId || !openLaunch(path.dirname(configPath), launchId)) process.exit(3);
  const tryId = randomUUID();
  const limit = spec.watchdog_ms || 90_000;
  const clocks = () => [Date.now(), performance.now()];
  let heard = clocks();
  // The wall clock also counts the time in which the machine was suspended.
  const silent = () => clocks().some((now, i) => now - heard[i] >= limit);
  const { command, args } = process.platform === 'linux' ? agentCommand(spec) : spec;
  const child = spawn(command, args, {
    cwd: spec.cwd,
    env: {
      ...agentEnv(
        process.env,
        spec,
        launchSecrets(path.join(path.dirname(configPath), 'secrets.json'), launchId),
      ),
      [LAUNCH_ENV]: launchId,
      [TRY_ENV]: tryId,
    },
    stdio: ['pipe', 'pipe', 'ignore'],
    shell: false,
    detached: process.platform !== 'win32',
  });
  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  const say = (state) =>
    new Promise((done) => process.stdout.write(`${LINK}"${state}"}\n`, () => done()));
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    if (child.pid) {
      signalGroup('SIGTERM');
      // Without /proc only the agent's own process group can be stopped.
      // Silence ends the launch, including its relay. Ordinary Codex retries share the relay.
      const expired = spec.stream_link && silent();
      if (expired) {
        try {
          closeLaunch(path.dirname(configPath), launchId);
        } catch {
          // Even a full disk must not prevent the process scan and kill.
        }
      }
      await stopLaunch(launchId, expired ? {} : { tryId }).catch(() => pause(2000));
      signalGroup('SIGKILL');
    }
    process.exit(child.exitCode ?? 1);
  }
  const watch = setInterval(() => silent() && stop(), Math.min(1000, limit / 4));
  child.stdin.on('error', () => {});
  process.stdout.on('error', () => {});
  eachLine(process.stdin, (line) => {
    if (!line.toString('latin1', 0, LINK.length).startsWith(LINK)) return child.stdin.write(line);
    if (silent() || stopping) return stop();
    heard = clocks();
    say('pong');
  });
  // Only whole lines, so that an answer never lands inside one. The agent can't speak for us.
  eachLine(child.stdout, (line) => {
    if (line.toString('latin1', 0, LINK.length).startsWith(LINK)) return;
    if (process.stdout.write(line)) return;
    child.stdout.pause();
    process.stdout.once('drain', () => child.stdout.resume());
  });
  process.stdin.on('end', stop);
  process.stdin.on('error', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  child.on('error', stop);
  child.on('exit', async () => {
    clearInterval(watch);
    // Its last output first. A command that outlives the agent can hold that pipe open.
    if (!child.stdout.readableEnded)
      await Promise.race([new Promise((done) => child.stdout.once('end', done)), pause(500)]);
    await Promise.race([say('exited'), pause(500)]);
    stop();
  });
}

module.exports = {
  markBox,
  copiesOf,
  putCopies,
  finishLaunch,
  workState,
  removeWorktree,
  wipeSecrets,
  agentEnv,
  agentCommand,
  launchSecrets,
};
if (process.argv[2]) run(process.argv[2]);
