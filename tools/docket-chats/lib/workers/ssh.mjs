import { readProxy, watchStream } from './stream-link.mjs';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { dirname, join, posix, win32 } from 'node:path';
import { once } from 'node:events';
import { startAgent } from '../acp-client.mjs';
import { execGit, missingCommit, ORIGIN_LACKS, unfetchedCommit } from '../worktree.mjs';
import { renameHeld } from './held-rename.mjs';
import { createGateway } from './gateway.mjs';

export const docketInvestigator = (d) => d?.requested_by === 'docket' && d.role === 'investigator';
export const requestedWorker = (d) => d?.requested_by === 'producer' || docketInvestigator(d);
export const limitStop = (d, reason) => docketInvestigator(d) && reason === 'investigator_limit';

const here = dirname(fileURLToPath(import.meta.url));
const safeAlias = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const safeId = /^dp_[A-Za-z0-9_]+$/;
const safeRef = /^origin\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const safeBranch = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const githubRepository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const safeLaunch = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const safeRunFile = /^run_[A-Za-z0-9_-]{1,96}\.json$/;
const LAUNCH_ENV = 'DOCKET_LAUNCH_ID'; // as in remote-agent.cjs
const DOCKET_URL = 'http://127.0.0.1:7420';
/**
 * What Git and SSH print when they refuse this repository; that is about the ticket's project.
 * Anything else (no network, a proxy, a time limit, an unknown text) says nothing about it. The
 * texts are English on every machine, because the script sets LC_ALL.
 */
const GIT_REFUSES = {
  git_access:
    /^fatal: Authentication failed for |^fatal: could not read (Username|Password) for |Permission denied \(publickey|^(remote|ERROR): Repository not found|^fatal: repository '.*' (not found|does not exist)$/m,
  commit_missing: ORIGIN_LACKS,
  branch_open: /already used by worktree|already checked out at/i,
};
const isBox = (machine) => machine?.kind === 'box';
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const stoppedError = () => Object.assign(new Error('The step was stopped'), { code: 'stopped' });
/**
 * DKT-451: Git asks this for the GitHub token, from the caller's environment (prepare, finish) or
 * from the file beside it (the agent: Codex hides variables named like a token from its commands).
 * It answers the whole prompts of the token's own host only: Git may show a crafted user name
 * decoded, so a prompt that only starts the same way gets nothing.
 */
export const askpass = (host) => {
  const at = /^(https?):\/\/([A-Za-z0-9.-]+(?::\d{1,5})?)$/.exec(host);
  if (!at) throw new Error('Invalid Git host for the token');
  return `#!/bin/sh
case "$1" in
"Username for '${host}': ") echo x-access-token ;;
"Password for '${at[1]}://x-access-token@${at[2]}': ") if [ -n "$DOCKET_GIT_PASSWORD" ]; then printf '%s\\n' "$DOCKET_GIT_PASSWORD"; else cat "$(dirname "$0")/github-token"; fi ;;
*) exit 1 ;;
esac
`;
};
/** Git with the token: the askpass, and no credential helper that could keep it. */
const gitAuth = (folder, path, token) => ({
  GIT_ASKPASS: path.join(folder, 'askpass'),
  GIT_CONFIG_PARAMETERS: "'credential.helper='",
  ...(token ? { DOCKET_GIT_PASSWORD: token } : {}),
});

/** DKT-775: the origin that prepare gives an SSH worker's clone, as the runner records it. */
export const sshCloneUrl = (repository) =>
  githubRepository.test(repository) ? `https://github.com/${repository}.git` : repository;
/** DKT-775: why a worktree is kept, as Docket takes it; anything else is unreadable. */
const KEPT = new Set([
  ...['uncommitted', 'not_on_origin', 'stash', 'unfinished', 'submodule', 'worktree_missing'],
  ...['origin_changed', 'origin_unreachable', 'agent_running', 'unreadable'],
]);

export function placement(machine) {
  const target = machine?.config?.target;
  const workDir = machine?.config?.work_dir;
  const path = /^[A-Za-z]:[\\/]/.test(workDir || '') ? win32 : posix;
  if (
    !safeAlias.test(target || '') ||
    typeof workDir !== 'string' ||
    !path.isAbsolute(workDir) ||
    path.parse(workDir).root === workDir ||
    workDir.split(/[\\/]/).includes('..') ||
    /[\r\n\0"]/.test(workDir)
  )
    throw new Error('SSH machine needs a safe config alias and absolute work_dir');
  return { target, workDir: workDir.replace(/[\\/]+$/, ''), path };
}

function remoteNodeCommand(script, configPath, launchId) {
  const encoded = Buffer.from(JSON.stringify({ script, configPath })).toString('base64');
  return `${launchId ? `env ${LAUNCH_ENV}=${launchId} ` : ''}node -e "const p=JSON.parse(Buffer.from(process.argv[1],'base64'));process.argv[2]=p.configPath;require(p.script)" ${encoded}`;
}

async function sshArgs(config, machine, command, reverse) {
  const access = await machine.refreshAccess?.(config.signal);
  if (machine.refreshAccess && access?.result !== 'done') throw new Error('SSH access unavailable');
  config.signal?.throwIfAborted();
  const { target } = placement(machine);
  const hosts = config.home && join(config.home, 'provider-hosts');
  const file =
    machine.config.docket_link === 'stream' && hosts && existsSync(hosts)
      ? hosts
      : config.sshConfigPath;
  return [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ServerAliveInterval=3',
    '-o',
    'ServerAliveCountMax=2',
    '-o',
    'ControlMaster=no',
    '-o',
    'ControlPath=none',
    '-o',
    'ConnectTimeout=10',
    ...(access?.sshFile || file ? ['-F', access?.sshFile ?? file] : []),
    ...(machine.config.docket_link === 'stream' ? ['-o', 'ClearAllForwardings=yes'] : []),
    ...(reverse ? ['-o', 'ExitOnForwardFailure=yes', '-R', reverse] : []),
    '--',
    target,
    command,
  ];
}

/** The remote script ends with this line and its exit code. Without it an answer isn't complete. */
const END = /\n#docket-end:(\d+)\n$/;

/**
 * Runs a script on the machine. Its end is the line above, not the end of ssh: a program on either
 * side that keeps the output open can hold ssh or its pipes back for as long as it likes.
 * config.signal stops it at once, and its ssh with it.
 */
async function remoteCommand(config, machine, source, payload = {}, timeout) {
  const { signal } = config;
  if (signal?.aborted) return Promise.reject(stoppedError());
  const args = await sshArgs(config, machine, 'node -');
  const input = `const payload=JSON.parse(Buffer.from('${Buffer.from(JSON.stringify(payload)).toString('base64')}','base64'));\nprocess.once('beforeExit',(code)=>process.stdout.write('\\n#docket-end:'+code+'\\n'));\n(async()=>{${source}\n})().catch(()=>{process.exitCode=1});\n`;
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let stdout = '';
    let settled = false;
    const settle = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      child.stdout.destroy();
      // ssh normally ends by itself now.
      setTimeout(() => child.kill(), 1000).unref();
      const end = END.exec(stdout);
      const output = (end ? stdout.slice(0, end.index) : stdout).trim();
      if (end?.[1] === '0') return resolve(output);
      const lost = !end && (exitCode === 255 || exitCode === null);
      reject(
        Object.assign(new Error('SSH machine command failed'), {
          code: lost ? 'ssh_unavailable' : 'remote_command_failed',
          remoteOutput: output,
        }),
      );
    };
    const stop = () => {
      child.kill('SIGKILL');
      settle(null);
    };
    signal?.addEventListener('abort', stop);
    const timer = setTimeout(() => settle(null), timeout || config.commandTimeoutMs || 30_000);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      if (END.test(stdout.slice(-40)) || stdout.length > 65_536) settle(null);
    });
    child.once('error', () => settle(null));
    child.once('close', settle);
    // Output can still come after ssh ended, but not for long.
    child.once('exit', (code) => setTimeout(() => settle(code), 1000).unref());
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function remoteJson(config, machine, source, payload, timeout) {
  return JSON.parse(await remoteCommand(config, machine, source, payload, timeout));
}

function privateDir(machine, dispatch) {
  const { workDir, path } = placement(machine);
  if (!safeId.test(dispatch?.id || '')) throw new Error('Invalid SSH dispatch');
  return path.join(workDir, '.docket-runner', dispatch.id);
}

async function removePrivate(config, machine, dispatch) {
  const { workDir } = placement(machine);
  const folder = privateDir(machine, dispatch);
  await remoteCommand(
    config,
    machine,
    `
    const fs=require('node:fs');const path=require('node:path');
    if(fs.existsSync(payload.folder)){
      const root=fs.realpathSync(payload.workDir);
      const expectedParent=path.join(root,'.docket-runner');
      const parent=fs.realpathSync(path.dirname(payload.folder));
      const target=fs.realpathSync(payload.folder);
      if(parent!==expectedParent||path.dirname(target)!==parent||
        fs.lstatSync(payload.folder).isSymbolicLink())throw Error('unsafe private folder');
      fs.rmSync(payload.folder,{recursive:true,force:true});
    }
    process.stdout.write('ok');
  `,
    { workDir, folder },
  );
}

async function installFiles(config, machine, dispatch, files, existingWorkDir = false) {
  const folder = privateDir(machine, dispatch);
  // DKT-775: a removal never makes the work folder (a disk not mounted stays unreadable).
  const root = existingWorkDir ? placement(machine).workDir : null;
  await remoteCommand(
    config,
    machine,
    `
    const fs=require('node:fs');const path=require('node:path');
    if(process.platform==='win32')throw Error('Remote Windows ACLs are unavailable');
    if(payload.root&&!fs.statSync(payload.root,{throwIfNoEntry:false})?.isDirectory())throw Error('no work folder');
    let current=path.parse(payload.folder).root;
    for(const segment of path.relative(current,payload.folder).split(/[\\/]/).filter(Boolean)){
      current=path.join(current,segment);
      if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw Error('symlink');
    }
    fs.mkdirSync(payload.folder,{recursive:true,mode:0o700});
    fs.chmodSync(payload.folder,0o700);
    for(const [name,content] of Object.entries(payload.files)){
      const file=path.join(payload.folder,name);
      if(path.relative(payload.folder,file).split(/[\\/]/).includes('..'))throw Error('outside');
      for(let dir=path.dirname(file);dir!==payload.folder;dir=path.dirname(dir))
        if(fs.existsSync(dir)&&fs.lstatSync(dir).isSymbolicLink())throw Error('symlink');
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('symlink');
      // DKT-451: the askpass is a program; everything else is only read.
      const mode=name==='askpass'?0o700:0o600;
      fs.writeFileSync(file,content,{mode});fs.chmodSync(file,mode);
    }
    process.stdout.write('ok');
  `,
    { folder, files, root },
  );
  return folder;
}

async function checkPermission(config, machine, cwd, params) {
  const { path: remotePath } = placement(machine);
  const call = params?.toolCall;
  if (
    !call ||
    ![
      'read',
      'search',
      'think',
      'edit',
      'delete',
      'move',
      'execute',
      'fetch',
      'switch_mode',
    ].includes(call.kind)
  )
    return false;
  const paths = Array.isArray(call.locations) ? call.locations.map((x) => x.path) : [];
  if (call.kind === 'execute' && call.rawInput?.cwd) paths.push(call.rawInput.cwd);
  if (!paths.length) return call.kind === 'execute';
  if (
    paths.some(
      (path) =>
        typeof path !== 'string' ||
        !remotePath.isAbsolute(path) ||
        path.split(/[\\/]/).includes('..'),
    )
  )
    return false;
  try {
    return (
      (await remoteJson(
        config,
        machine,
        `
      const fs=require('node:fs');const path=require('node:path');
      const root=path.resolve(payload.cwd);
      const inside=(target)=>{const full=path.resolve(target);if(full!==root&&!full.startsWith(root+path.sep))return false;
        let current=path.parse(full).root;for(const part of path.relative(current,full).split(/[\\/]/).filter(Boolean)){
          current=path.join(current,part);try{if(fs.lstatSync(current).isSymbolicLink())return false;}
          catch(e){if(e.code==='ENOENT')break;return false;}}
        return true;};
      process.stdout.write(JSON.stringify(payload.paths.every(inside)));
    `,
        { cwd, paths },
      )) === true
    );
  } catch {
    return false;
  }
}

/**
 * The link to one launch's wrapper, inside the agent's own stream. Reports heard for each answer and
 * then one of link_lost (no answer for lostMs, or SSH ended) and ended (the wrapper said so).
 */
export function createLink({ launchId, onLink = () => {}, pingMs = 10_000, lostMs = 30_000 }) {
  let early = []; // Nothing is reported before the launch has answered.
  const report = (state) => {
    const event = { launch_id: launchId, state };
    if (early) early.push(event);
    else onLink(event);
  };
  return {
    open() {
      const waiting = early || [];
      early = null;
      waiting.forEach(onLink);
    },
    wire(child) {
      const stdout = new PassThrough();
      let over = false;
      // Either clock may say that the time is over: one stands still in sleep, one can be set back.
      const clocks = () => [Date.now(), performance.now()];
      const passed = (since, ms) => clocks().some((now, i) => now - since[i] >= ms);
      let heardAt = clocks();
      let askedAt = [-Infinity, -Infinity];
      let rest = '';
      const end = (state) => {
        if (over) return;
        over = true;
        clearInterval(timer);
        if (state) report(state);
      };
      const beat = () => {
        if (passed(heardAt, lostMs)) return end('link_lost');
        if (!passed(askedAt, pingMs)) return;
        askedAt = clocks();
        child.stdin.write('{"docket_link":"ping"}\n');
      };
      const timer = setInterval(beat, Math.min(1000, pingMs / 2));
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        if (!chunk.includes('\n')) return void (rest += chunk);
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('{"docket_link":')) stdout.write(line + '\n');
          else if (line === '{"docket_link":"exited"}') end('ended');
          else if (over) continue;
          else if (passed(heardAt, lostMs)) end('link_lost');
          else {
            heardAt = clocks();
            report('heard');
          }
        }
      });
      child.stdout.on('end', () => stdout.end());
      child.once('close', () => end('link_lost'));
      beat();
      return { stdout, stop: () => end() };
    },
  };
}

/** A parse error would quote the text, and a run credential may be nowhere in an error. */
function parseRun(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('A saved run is unreadable');
  }
}

/**
 * This PC's copy of the run credential of one box dispatch. Renaming current.json makes a new copy
 * valid, so a crash leaves the old copy or the new one. Outside a launch it is the only valid copy.
 */
function runCopies(config, dispatch) {
  if (!safeId.test(dispatch?.id || '')) throw new Error('Invalid box dispatch');
  const url = (config.baseUrl || DOCKET_URL).replace(/\/+$/, '').replace(/\/mcp$/, '');
  const folder = join(config.home, 'workers', 'box-runs', dispatch.id);
  const current = join(folder, 'current.json');
  async function write(file, value) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(value));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await renameHeld(temporary, file);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
      throw new Error('This PC could not save the run');
    }
  }
  async function read() {
    let record;
    try {
      record = JSON.parse(await readFile(current, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { launches: [], saved: null, store: null, run_id: null };
      throw new Error('The run saved on this PC is unreadable');
    }
    if (!Array.isArray(record?.launches) || !(record.store === null || /^copy-/.test(record.store)))
      throw new Error('The run saved on this PC is unreadable');
    return record;
  }
  async function save(record, launchId, files) {
    const copies = Object.entries(files).map(([name, bytes]) => {
      const copy = parseRun(Buffer.from(bytes, 'base64').toString('utf8'));
      if (!safeRunFile.test(name) || copy.run_id !== name.slice(0, -5))
        throw new Error('Wrong run');
      return copy;
    });
    const store = copies.length ? `copy-${randomUUID()}` : null;
    if (store) await mkdir(join(folder, store), { recursive: true, mode: 0o700 });
    for (const copy of copies)
      await write(join(folder, store, `${copy.run_id}.json`), { ...copy, url });
    // Runs that the worker opened for its helpers lie beside its own.
    const own = copies.filter((copy) => copy.item_id === dispatch.item_id);
    const run =
      copies.find((copy) => copy.run_id === record.run_id) ||
      [own, copies].find((some) => some.length === 1)?.[0];
    const next = { ...record, saved: launchId, store, run_id: run?.run_id ?? null };
    await write(current, next);
    for (const name of await readdir(folder))
      if (name.startsWith('copy-') && name !== store)
        await rm(join(folder, name), { recursive: true, force: true }).catch(() => {});
    return next;
  }
  return {
    folder,
    url,
    read,
    save,
    async begin(record, launchId) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const next = { ...record, launches: [...record.launches, launchId] };
      await write(current, next);
      return next;
    },
    /** After a launch has stopped: takes over what the box changed, once. Throws if that fails. */
    async settle(record, launchId, box) {
      if (record.saved === launchId) return record;
      const known = record.launches.includes(launchId);
      if (box.tagged)
        return save(known ? record : await this.begin(record, launchId), launchId, box.files);
      // The box never got a copy for this launch, so nothing there can have changed ours.
      if (known) {
        const next = { ...record, saved: launchId };
        await write(current, next);
        return next;
      }
      if (record.saved !== (record.launches.at(-1) ?? null))
        throw new Error('An earlier launch is not saved');
      return record;
    },
    async files(record) {
      if (!record.store) return {};
      const files = {};
      for (const name of await readdir(join(folder, record.store)))
        if (safeRunFile.test(name))
          files[name] = parseRun(await readFile(join(folder, record.store, name), 'utf8'));
      return files;
    },
  };
}

/** Runs one of the box functions of remote-agent.cjs there. An error never carries its output. */
async function onBox(config, machine, dispatch, call, payload = {}, timeout) {
  const source = await readFile(join(here, 'remote-agent.cjs'), 'utf8');
  try {
    return await remoteJson(
      config,
      machine,
      `
      const {spawn,execFileSync}=require('node:child_process');
      const gitEnv={...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',LC_ALL:'C',
        GIT_ASKPASS:'__docket_git_prompt_disabled__',SSH_ASKPASS:'__docket_git_prompt_disabled__',
        GIT_OPTIONAL_LOCKS:'0',...payload.auth};
      const execGit=${execGit.toString()};
      const box={exports:{}};
      new Function('module','require',payload.source)(box,require);
      process.stdout.write(JSON.stringify(await box.exports.${call}(payload,execGit)));
    `,
      { ...payload, folder: privateDir(machine, dispatch), source: source.replace(/^#!.*/, '') },
      timeout,
    );
  } catch (error) {
    // DKT-775: an SSH machine that can't be reached is tried again later, never judged.
    throw Object.assign(new Error('The box gave no readable answer'), { code: error.code });
  }
}

/** DKT-563: the steps of a box take a stop signal. After it, none starts or leaves an ssh process. */
export function createSshAdapter(settings) {
  const gateway = createGateway({ baseUrl: settings.baseUrl || DOCKET_URL });
  // gitHost is for tests: it comes only from the runner's own settings, never from a machine.
  const ASKPASS = askpass(settings.gitHost || 'https://github.com');
  const bridgeStates = new Map();
  const launchOf = (machine, dispatch, launchId) => {
    const id =
      launchId ??
      (isBox(machine) ? null : (bridgeStates.get(dispatch.id)?.launchId ?? `ssh_${randomUUID()}`));
    if (!safeLaunch.test(id || '')) throw new Error('Invalid launch ID');
    return id;
  };
  // One at a time for each dispatch: a finish that overtakes another would save what is no longer there.
  const turns = new Map();
  const inTurn = (dispatch, work) => {
    const turn = (turns.get(dispatch.id) ?? Promise.resolve()).then(work);
    turns.set(
      dispatch.id,
      turn.catch(() => {}),
    );
    return turn;
  };
  const linkLimits = { pingMs: settings.linkPingMs, lostMs: settings.linkLostMs };
  /** DKT-451: wipes under way, by dispatch. The next prepare or hand-over of it waits for its own. */
  const wipes = new Map();
  const wipe = (machine, dispatch) => {
    const task = onBox(settings, machine, dispatch, 'wipeSecrets')
      .catch(() => {}) // Gap 3 of DKT-451: the next start or end of the dispatch removes them.
      .finally(() => wipes.get(dispatch.id) === task && wipes.delete(dispatch.id));
    wipes.set(dispatch.id, task);
  };
  return {
    async check({ machine, agents = [], signal }) {
      const config = { ...settings, signal };
      const versions = await remoteJson(
        config,
        machine,
        `
        const cp=require('node:child_process');
        const run=(cmd,args)=>cp.execFileSync(cmd,args,{encoding:'utf8',timeout:10000}).trim();
        process.stdout.write(JSON.stringify({node:run('node',['--version']),git:run('git',['--version']),
          free_memory_mb:Math.floor(require('node:os').freemem()/1048576)}));
      `,
      );
      const states = {};
      /** DKT-757: why each agent didn't start, in the agent's own plain startup words. */
      const reasons = {};
      for (const agent of agents) {
        const probe = { id: `dp_check_${randomUUID().replace(/-/g, '')}` };
        let started;
        try {
          if (!agent?.name || !agent?.command || !Array.isArray(agent.args || [])) throw Error();
          const folder = await installFiles(config, machine, probe, {
            'remote-agent.cjs': await readFile(join(here, 'remote-agent.cjs'), 'utf8'),
            'agent.json': JSON.stringify({
              command: agent.command,
              args: agent.args || [],
              env: (({ CODEX_CONFIG: _localCodexConfig, ...remoteAgentEnv }) => remoteAgentEnv)(
                agent.env || {},
              ),
              cwd: placement(machine).workDir,
            }),
          });
          const launchId = `check_${randomUUID()}`;
          started = await startAgent(
            {
              command: 'ssh',
              args: await sshArgs(
                config,
                machine,
                remoteNodeCommand(
                  placement(machine).path.join(folder, 'remote-agent.cjs'),
                  placement(machine).path.join(folder, 'agent.json'),
                  launchId,
                ),
              ),
            },
            config.home || process.cwd(),
            () => {},
            undefined,
            // DKT-757: close() mid-check stops the probe, so finally removes its folder.
            { wire: createLink({ launchId, ...linkLimits }).wire, signal },
          );
          states[agent.name] = 'ready';
        } catch (error) {
          states[agent.name] = 'unavailable';
          if (agent?.name)
            reasons[agent.name] = String(error?.startReason || 'Agent could not start')
              .split('\n')[0]
              .trim()
              .slice(0, 200);
        } finally {
          await started?.close().catch(() => {});
          // DKT-757: not with the check's signal, which close() may have aborted already.
          const cleanup = { ...config, signal: AbortSignal.timeout(30_000) };
          await removePrivate(cleanup, machine, probe).catch(() => {});
        }
      }
      return { ...versions, agents: states, ...(Object.keys(reasons).length && { reasons }) };
    },
    /** DKT-757: an idle machine's free memory alone. It starts no agent, so it spends nothing. */
    async readMemory({ machine, signal }) {
      const { free_memory_mb } = await remoteJson(
        { ...settings, signal },
        machine,
        `process.stdout.write(JSON.stringify({free_memory_mb:Math.floor(require('node:os').freemem()/1048576)}));`,
        {},
        30_000,
      );
      if (!Number.isInteger(free_memory_mb) || free_memory_mb < 0)
        throw new Error('The machine gave no free memory');
      return { free_memory_mb };
    },
    async prepare({ dispatch, workspace, machine, signal, token }) {
      const config = { ...settings, signal };
      await wipes.get(dispatch.id);
      const { workDir, path: remotePath } = placement(machine);
      const gitTimeoutMs = config.gitTimeoutMs || 600_000;
      const branch = workspace?.branch_hint?.replace('<owner>', config.workerBranchOwner || '');
      const requested = requestedWorker(dispatch);
      const commit = requested ? workspace?.commit : undefined;
      const repository = workspace?.repository;
      const repositoryName =
        typeof repository === 'string' &&
        githubRepository.test(repository) &&
        !repository.split('/').some((part) => part === '.' || part === '..');
      const localRepository =
        typeof repository === 'string' &&
        remotePath.isAbsolute(repository) &&
        !repository.split(/[\\/]/).includes('..');
      if (!repository) {
        const reason = `${dispatch.project_key || 'This project'} has no repository set. Set its GitHub repository in Settings.`;
        throw Object.assign(new Error(reason), { startReason: reason });
      }
      if (
        !safeRef.test(workspace?.base_ref || '') ||
        workspace.base_ref.includes('..') ||
        (commit && !/^[a-f0-9]{40}$/.test(commit)) ||
        (!requested &&
          (!safeBranch.test(branch || '') || branch.includes('..') || branch.includes('//'))) ||
        (!repositoryName && !localRepository) ||
        /[\r\n\0]/.test(repository)
      )
        throw new Error('SSH worker repository or branch is invalid');
      const cloneUrl = sshCloneUrl(repository);
      const cwd = remotePath.join(workDir, dispatch.id);
      const folder = privateDir(machine, dispatch);
      // DKT-451: the token reaches only these Git processes, through stdin and their environment.
      if (token) await installFiles(config, machine, dispatch, { askpass: ASKPASS });
      await remoteCommand(
        config,
        machine,
        `
        const fs=require('node:fs');const {spawn,execFileSync}=require('node:child_process');
        const gitEnv={...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',
          GIT_ASKPASS:'__docket_git_prompt_disabled__',SSH_ASKPASS:'__docket_git_prompt_disabled__',LC_ALL:'C',
          ...payload.auth};
        const execGit=${execGit.toString()};
        const git=(args)=>execGit(payload.workDir,args,payload.gitTimeoutMs);
        const refuses=${JSON.stringify(GIT_REFUSES, (_, rule) => (rule instanceof RegExp ? [rule.source, rule.flags] : rule))};
        const asking=(what,always)=>async(args)=>{try{return await git(args)}catch(error){
          const late=error.message==='Git command timed out';
          const refused=!late&&new RegExp(...refuses[what]).test(error.gitStderr||'');
          if(refused||always(late))process.stdout.write(what+(refused?' refused':''));
          throw error;
        }};
        const accessGit=asking('git_access',()=>true);
        const branchGit=asking('branch_open',()=>false);
        fs.mkdirSync(payload.workDir,{recursive:true,mode:0o700});
        const fresh=!fs.existsSync(payload.cwd+'/.git');
        if(fresh)await accessGit(['clone','--no-checkout','--',payload.repository,payload.cwd]);
        const origin=await git(['-C',payload.cwd,'config','--get','remote.origin.url']);
        if(origin!==payload.repository)throw Error('repository mismatch');
        await accessGit(['-C',payload.cwd,'fetch','origin',payload.base]);
        if(payload.requested){
          // The last step of the checkout writes the index, so without it there is still no code here.
          if(!fs.existsSync(payload.cwd+'/.git/index')){
            // DKT-700: only Git's own words say that origin lacks it; anything else is a failed fetch.
            if(payload.commit)await git(['-C',payload.cwd,'fetch','origin',payload.commit]).catch((error)=>{
              const refused=new RegExp(...refuses.commit_missing).test(error.gitStderr||'');
              if(error.message!=='Git command timed out')process.stdout.write(refused?'commit_missing refused':'commit_fetch');
              throw error});
            await git(['-C',payload.cwd,'checkout','--detach',payload.commit||'origin/'+payload.base]);
          }
          process.stdout.write(payload.cwd);
          return;
        }
        const current=await git(['-C',payload.cwd,'branch','--show-current']);
        if(!fresh&&current&&current!==payload.branch)throw Error('branch mismatch');
        if(fresh){
          const pushed=await accessGit(['-C',payload.cwd,'ls-remote','--heads','origin','refs/heads/'+payload.branch]);
          if(pushed)await accessGit(['-C',payload.cwd,'fetch','origin',payload.branch]);
          await branchGit(['-C',payload.cwd,'switch','--no-track','-c',payload.branch,'origin/'+(pushed?payload.branch:payload.base)]);
        }
        else if(!current){
          const existing=await git(['-C',payload.cwd,'branch','--list',payload.branch]);
          await branchGit(['-C',payload.cwd,'switch',...(existing?[]:['--no-track','-c']),payload.branch,...(existing?[]:['origin/'+payload.base])]);
        }
        const dirty=await git(['-C',payload.cwd,'status','--porcelain']);
        if(!dirty){try{await git(['-C',payload.cwd,'merge','--ff-only','origin/'+payload.base]);}catch(error){if(error.message==='Git command timed out')throw error}}
        process.stdout.write(payload.cwd);
      `,
        {
          workDir,
          cwd,
          repository: cloneUrl,
          base: workspace.base_ref.slice(7),
          branch,
          requested,
          commit,
          gitTimeoutMs,
          ...(token && { auth: gitAuth(folder, remotePath, token) }),
        },
        gitTimeoutMs + 60_000,
      ).catch((error) => {
        if (error.code === 'ssh_unavailable') {
          const reason = `SSH machine ${machine.config.target} is unavailable. Check its connection before retrying.`;
          throw Object.assign(new Error(reason), { startReason: reason });
        }
        const [what, refused] = (error.remoteOutput || '').split(' ');
        const reason =
          what === 'git_access'
            ? `SSH worker could not get ${repository}. Check Git access on that machine and its repository setting.`
            : what === 'commit_missing'
              ? missingCommit(commit, repository)
              : what === 'commit_fetch'
                ? unfetchedCommit(commit, repository)
                : what === 'branch_open'
                  ? `SSH worker branch ${branch} in ${repository} is already open in another folder. Resolve that Git worktree before retrying.`
                  : // DKT-700: a requested worker has no branch of its own to name.
                    `SSH worker ${requested ? 'checkout' : `branch ${branch}`} in ${repository} could not be prepared. Check its Git worktree before retrying.`;
        throw Object.assign(new Error(reason), {
          startReason: reason,
          refusedByGit: refused === 'refused',
        });
      });
      await installFiles(config, machine, dispatch, {
        'remote-agent.cjs': await readFile(join(here, 'remote-agent.cjs'), 'utf8'),
      });
      return cwd;
    },
    /**
     * DKT-451: one launch's sign-in and GitHub token, into the private folder and nowhere else.
     * The agent finds them through secrets.json; finish or teardown wipes them.
     */
    async handOver({ dispatch, machine, launchId, signIn, token, signal }) {
      const config = { ...settings, signal };
      const { path: remotePath } = placement(machine);
      const folder = privateDir(machine, dispatch);
      const files = {};
      const env = {};
      if (signIn) {
        const dir = remotePath.join('sign-in', signIn.dir);
        for (const [name, bytes] of Object.entries(signIn.files))
          files[remotePath.join(dir, name)] = Buffer.from(bytes, 'base64').toString('utf8');
        env[signIn.variable] = remotePath.join(folder, dir);
      }
      if (token) {
        files.askpass = ASKPASS;
        files['github-token'] = `${token}\n`;
        // gh reads this folder; its name hides nothing from Codex's commands.
        files['gh/hosts.yml'] = `github.com:\n    oauth_token: ${token}\n    git_protocol: https\n`;
        Object.assign(env, gitAuth(folder, remotePath), {
          GH_TOKEN: token,
          GH_CONFIG_DIR: remotePath.join(folder, 'gh'),
        });
      }
      // Only this launch takes them: a file that an older launch left is not read.
      const secrets = JSON.stringify({ launch_id: launchOf(machine, dispatch, launchId), env });
      await wipes.get(dispatch.id);
      // On a box, in the same turn as its run credential (decision (b)).
      const write = () =>
        installFiles(config, machine, dispatch, { ...files, 'secrets.json': secrets });
      await (isBox(machine) ? inTurn(dispatch, write) : write());
    },
    /** Writes on a prepared box which generation it is. finish works only on that one. */
    async markBox({ dispatch, machine, generation, signal }) {
      const config = { ...settings, signal };
      const { workDir, path: remotePath } = placement(machine);
      const cwd = remotePath.join(workDir, dispatch.id);
      const payload = { cwd, generation };
      const result = await onBox(config, machine, dispatch, 'markBox', payload).catch(() => null);
      return { result: ['done', 'refused'].includes(result) ? result : 'unclear' };
    },
    async openBridge({ dispatch, machine, launchId, signal, reach, onLink }) {
      const config = { ...settings, signal };
      const { path: remotePath } = placement(machine);
      const launch = launchOf(machine, dispatch, launchId);
      const folder = privateDir(machine, dispatch);
      const previous = await remoteJson(
        config,
        machine,
        `
        const fs=require('node:fs');let value=null;
        try{value=JSON.parse(fs.readFileSync(payload.file,'utf8'));}
        catch(error){if(error.code!=='ENOENT')throw error;}
        process.stdout.write(JSON.stringify(value));
      `,
        { file: remotePath.join(folder, 'bridge.json') },
      );
      if (
        previous &&
        (!Number.isInteger(previous.proxyPort) ||
          previous.proxyPort < 1 ||
          previous.proxyPort > 65535 ||
          !/^[a-f0-9]{64}$/.test(previous.proxyKey))
      )
        throw new Error('Saved SSH bridge URL is invalid');
      await remoteCommand(
        config,
        machine,
        `const fs=require('node:fs');fs.rmSync(payload.file,{force:true});process.stdout.write('ok');`,
        { file: remotePath.join(folder, 'session.json') },
      );
      const gate = await gateway.open({ dispatchId: dispatch.id });
      let tunnel, stopWatching;
      try {
        const stream = machine.config.docket_link === 'stream';
        const forwardPort = stream
          ? null
          : Number(
              await remoteCommand(
                config,
                machine,
                `
          const net=require('node:net');const server=net.createServer();
          server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>process.stdout.write(String(port)));});
        `,
              ),
            );
        if (!stream && (!Number.isInteger(forwardPort) || forwardPort < 1))
          throw new Error('Remote forward port unavailable');
        const proxyKey =
          previous?.proxyKey || randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
        await installFiles(config, machine, dispatch, {
          'remote-proxy.cjs': await readFile(join(here, 'remote-proxy.cjs'), 'utf8'),
          'remote-bridge.cjs': await readFile(join(here, 'remote-bridge.cjs'), 'utf8'),
          'mcp-stdio.cjs': await readFile(join(here, '../mcp-stdio.cjs'), 'utf8'),
          'docket-mcp.cjs': await readFile(config.bridgePath, 'utf8'),
          'proxy.json': JSON.stringify({
            upstream: stream ? 'stdio' : 'forward',
            forwardPort,
            key: gate.key,
            proxyKey,
            listenPort: previous?.proxyPort || 0,
          }),
        });
        const startTunnel = async (port, signal = config.signal) =>
          spawn(
            'ssh',
            await sshArgs(
              { ...config, signal },
              machine,
              remoteNodeCommand(
                remotePath.join(folder, 'remote-proxy.cjs'),
                remotePath.join(folder, 'proxy.json'),
                stream ? launch : undefined,
              ) + (port ? ` --port ${port}` : ''),
              stream ? undefined : `127.0.0.1:${forwardPort}:127.0.0.1:${gate.address.port}`,
            ),
            { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
          );
        tunnel = await startTunnel();
        const stopTunnel = () => tunnel.kill('SIGKILL');
        signal?.addEventListener('abort', stopTunnel);
        tunnel.once('exit', () => signal?.removeEventListener('abort', stopTunnel));
        if (signal?.aborted) stopTunnel();
        let limit;
        const ready = await Promise.race([
          readProxy(tunnel, stream ? gate.address.port : null),
          new Promise((_, reject) => {
            const late = new Error('SSH gateway tunnel did not become ready');
            limit = setTimeout(() => reject(late), 15_000);
          }),
        ]).finally(() => clearTimeout(limit));
        if (
          !Number.isInteger(ready.port) ||
          ready.port < 1 ||
          ready.port > 65535 ||
          (previous && ready.port !== previous.proxyPort)
        )
          throw new Error('Remote gateway port unavailable');
        const publicBind =
          !stream &&
          (await remoteJson(
            config,
            machine,
            `
          const os=require('node:os');const net=require('node:net');
          const addresses=Object.values(os.networkInterfaces()).flat().filter(x=>x&&!x.internal).map(x=>x.address);
          const reaches=(host)=>new Promise(resolve=>{const socket=net.connect({host,port:payload.port});
            socket.setTimeout(500);socket.once('connect',()=>{socket.destroy();resolve(true)});
            socket.once('error',()=>resolve(false));socket.once('timeout',()=>{socket.destroy();resolve(false)});});
          process.stdout.write(JSON.stringify(!addresses.length||(await Promise.all(addresses.map(reaches))).some(Boolean)));
        `,
            { port: forwardPort },
          ));
        if (publicBind) throw new Error('SSH public reverse bind refused');
        await installFiles(config, machine, dispatch, {
          'bridge.json': JSON.stringify({ proxyPort: ready.port, proxyKey }),
        });
        if (stream) {
          stopWatching = watchStream({
            tunnel,
            signal,
            reach:
              machine.config.reach_each_connect && !machine.refreshAccess
                ? (slot) => reach(slot)
                : undefined,
            lost: () => onLink?.({ launch_id: launch, state: 'link_lost' }),
            async connect(slot) {
              const child = await startTunnel(ready.port, slot);
              const cancel = () => child.kill('SIGKILL');
              slot.addEventListener('abort', cancel);
              try {
                const reply = await readProxy(child, gate.address.port);
                if (slot.aborted || reply.port !== ready.port)
                  throw new Error('Stream reconnect failed');
                tunnel = child;
                return child;
              } catch (error) {
                cancel();
                throw error;
              } finally {
                slot.removeEventListener('abort', cancel);
              }
            },
          });
        }
        let sessionId = null;
        let closed = false;
        let closing = null;
        const state = { preserve: isBox(machine), launchId: launch };
        bridgeStates.set(dispatch.id, state);
        const sessionFile = remotePath.join(folder, 'session.json');
        const mcpServer = {
          name: 'docket',
          command: 'node',
          args: [remotePath.join(folder, 'remote-bridge.cjs')],
          // Agents don't hand their whole environment to an MCP server.
          env: [{ name: LAUNCH_ENV, value: launch }],
        };
        const bridge = {
          mcpServer,
          gatewayAddress: gate.address,
          remoteForwardPort: forwardPort,
          remoteProxyPort: ready.port,
          get sessionId() {
            return sessionId;
          },
          async ready() {
            for (let attempt = 0; attempt < 50; attempt++) {
              const state = await remoteJson(
                config,
                machine,
                `
                const fs=require('node:fs');let value={};
                try{value=JSON.parse(fs.readFileSync(payload.file,'utf8'));}catch{}
                process.stdout.write(JSON.stringify(value));
              `,
                { file: sessionFile },
              );
              if (state.session_id) {
                sessionId = state.session_id;
                return sessionId;
              }
              await pause(100);
            }
            throw new Error('Remote MCP bridge did not start');
          },
          async call(name, args) {
            const reply = await remoteJson(
              config,
              machine,
              `
              const fs=require('node:fs');
              const session=JSON.parse(fs.readFileSync(payload.file,'utf8'));
              const response=await fetch('http://127.0.0.1:'+session.control_port,{
                method:'POST',headers:{authorization:'Bearer '+session.control_token,'content-type':'application/json'},
                body:JSON.stringify({name:payload.name,args:payload.args})});
              if(!response.ok)throw Error('control refused');
              const result=await response.json();
              const latest=JSON.parse(fs.readFileSync(payload.file,'utf8'));
              process.stdout.write(JSON.stringify({result,sessionId:latest.session_id}));
            `,
              { file: sessionFile, name, args },
            );
            if (reply.sessionId) sessionId = reply.sessionId;
            const result = reply.result;
            if (result.isError || result.structuredContent?.code)
              throw new Error(`Remote Docket ${name} refused`);
            return result.structuredContent;
          },
          async hasCredential(runId) {
            return remoteJson(
              config,
              machine,
              `
              const fs=require('node:fs');const path=require('node:path');
              let found=false;const visit=(p)=>{if(!fs.existsSync(p))return;for(const name of fs.readdirSync(p)){
                const child=path.join(p,name);if(fs.statSync(child).isDirectory())visit(child);else if(name===payload.run+'.json')found=true;}};
              visit(payload.folder);process.stdout.write(JSON.stringify(found));
            `,
              { folder: remotePath.join(folder, 'resume'), run: runId },
            );
          },
          async close() {
            if (closed) return;
            if (closing) return closing;
            closing = (async () => {
              stopWatching?.();
              await gate.close();
              tunnel.stdin.end();
              if (tunnel.exitCode === null && tunnel.signalCode === null)
                await Promise.race([once(tunnel, 'exit'), pause(1500)]);
              if (tunnel.exitCode === null && tunnel.signalCode === null) tunnel.kill();
              if (!state.preserve) await removePrivate(config, machine, dispatch);
              closed = true;
              bridgeStates.delete(dispatch.id);
            })();
            try {
              await closing;
            } finally {
              closing = null;
            }
          },
        };
        return bridge;
      } catch (error) {
        stopWatching?.();
        tunnel?.kill();
        await gate.close();
        bridgeStates.delete(dispatch.id);
        if (previous || isBox(machine)) {
          await remoteCommand(
            config,
            machine,
            `
            const fs=require('node:fs');const path=require('node:path');
            const root=fs.realpathSync(payload.folder);
            for(const name of ['proxy.json','session.json']){
              const file=path.join(root,name);
              if(path.dirname(file)!==root)throw Error('unsafe bridge file');
              fs.rmSync(file,{force:true});
            }
            process.stdout.write('ok');
          `,
            { folder },
          ).catch(() => {});
        } else await removePrivate(config, machine, dispatch).catch(() => {});
        throw error;
      }
    },
    /** On a box a failed start says nothing about the agent: finish has to prove that it stopped. */
    async start({
      agentConfig,
      cwd,
      dispatch,
      machine,
      onUpdate,
      permissionPolicy = () => false,
      launchId,
      onLink,
      signal,
    }) {
      const config = { ...settings, signal };
      const folder = privateDir(machine, dispatch);
      const launch = launchOf(machine, dispatch, launchId);
      const bridged = bridgeStates.get(dispatch.id);
      if (bridged && bridged.launchId !== launch)
        throw new Error('The Docket bridge belongs to another launch');
      if (!agentConfig?.command || !Array.isArray(agentConfig.args || []))
        throw new Error('Invalid SSH ACP command');
      const { CODEX_CONFIG: _localCodexConfig, ...remoteAgentEnv } = agentConfig.env || {};
      const agentJson = (env) =>
        JSON.stringify({
          command: agentConfig.command,
          args: agentConfig.args || [],
          env,
          cwd,
          watchdog_ms: config.watchdogMs,
          ...(machine.config.docket_link === 'stream' ? { stream_link: true } : {}),
          // DKT-451: the machine's own CODEX_CONFIG stays under ours (remote-agent.cjs agentEnv).
          ...(env.CODEX_CONFIG
            ? { merge_env: { CODEX_CONFIG: agentConfig.config_env_json_replace || [] } }
            : {}),
        });
      const bringCopies = async () => {
        const copies = runCopies(config, dispatch);
        let record = await copies.read();
        if (record.launches.includes(launch)) throw new Error('This launch was already started');
        const last = record.launches.at(-1);
        if (last && record.saved !== last) {
          // The last finish didn't get this far; the box may hold a newer copy than this PC.
          const box = await onBox(config, machine, dispatch, 'copiesOf', { launchId: last });
          record = await copies.settle(record, last, box);
        }
        record = await copies.begin(record, launch);
        const files = await copies.files(record);
        await onBox(config, machine, dispatch, 'putCopies', { launchId: launch, files });
      };
      if (isBox(machine)) await inTurn(dispatch, bringCopies);
      await installFiles(config, machine, dispatch, {
        'agent.json': agentJson(remoteAgentEnv),
        'remote-agent.cjs': await readFile(join(here, 'remote-agent.cjs'), 'utf8'),
      });
      const remoteCommandPath = remoteNodeCommand(
        placement(machine).path.join(folder, 'remote-agent.cjs'),
        placement(machine).path.join(folder, 'agent.json'),
        launch,
      );
      const link = createLink({ launchId: launch, onLink, ...linkLimits });
      const agent = await startAgent(
        {
          command: 'ssh',
          args: agentConfig.config_env_json
            ? []
            : await sshArgs(config, machine, remoteCommandPath),
          env: agentConfig.config_env_json ? { CODEX_CONFIG: '{}' } : {},
          config_env_json: agentConfig.config_env_json,
          config_env_json_fallback: agentConfig.config_env_json_fallback,
          config_env_json_replace: agentConfig.config_env_json_replace,
        },
        config.home || process.cwd(),
        onUpdate,
        (params) =>
          permissionPolicy(params, cwd, { pathsChecked: true }) &&
          checkPermission(config, machine, cwd, params),
        {
          prepareVariant: agentConfig.config_env_json
            ? async (variant) => {
                await installFiles(config, machine, dispatch, {
                  'agent.json': agentJson({
                    ...remoteAgentEnv,
                    CODEX_CONFIG: variant.env.CODEX_CONFIG,
                  }),
                });
                variant.args = await sshArgs(config, machine, remoteCommandPath);
              }
            : undefined,
          wire: link.wire,
          signal,
        },
      );
      link.open();
      return agent;
    },
    /**
     * Ends a launch on its box: no process of it is left or can still start, its run credential is
     * back on this PC, and all work is on origin. clean says that all three are proven.
     */
    async finish({ dispatch, machine, launchId, generation, signal, token }) {
      const config = { ...settings, signal };
      const launch = launchOf(machine, dispatch, launchId);
      if (!isBox(machine) || !Number.isSafeInteger(generation)) throw new Error('Invalid box');
      const facts = { launch_id: launch, stopped: false, clean: false, run_id: null };
      const early = await inTurn(dispatch, async () => {
        const copies = runCopies(config, dispatch);
        const record = await copies.read().catch(() => null);
        const box = await onBox(config, machine, dispatch, 'finishLaunch', {
          launchId: launch,
          generation,
          take: !!record && record.saved !== launch,
          graceMs: config.stopGraceMs,
          limitMs: config.stopLimitMs,
        }).catch(() => null);
        if (box?.other_box) return { result: 'refused', reason: 'other_box' };
        if (!box?.stopped) return { result: 'unclear', reason: 'not_proven_stopped' };
        facts.stopped = true;
        if (record?.launches.includes(launch) && record.launches.at(-1) !== launch)
          return { result: 'done', reason: 'newer_launch' };
        try {
          facts.run_id = (await copies.settle(record, launch, box)).run_id;
        } catch {
          return { result: 'unclear', reason: 'credential_not_saved' };
        }
      });
      if (early) return { ...early, ...facts };
      const gitTimeoutMs = config.finishGitTimeoutMs || 120_000;
      const limit = 2 * gitTimeoutMs + 60_000;
      const asked = {
        launchId: launch,
        gitTimeoutMs,
        ...(token && {
          auth: gitAuth(privateDir(machine, dispatch), placement(machine).path, token),
        }),
      };
      const work = await onBox(config, machine, dispatch, 'workState', asked, limit).catch(
        () => null,
      );
      if (!work || work.unclear) return { result: 'unclear', ...facts, reason: 'work_not_checked' };
      return {
        result: 'done',
        ...facts,
        clean: work.clean === true,
        ...(work.reason && { reason: work.reason }),
      };
    },
    /**
     * DKT-527: the work check alone, read-only: it stops nothing and removes nothing, so it can run
     * while the agent works (the push turn) and after the end (the sweep). Unreadable: it throws.
     */
    async checkWork({ dispatch, machine, signal, token, wipe: after = false }) {
      if (!isBox(machine)) throw new Error('Invalid box');
      const config = { ...settings, signal };
      const gitTimeoutMs = config.finishGitTimeoutMs || 120_000;
      const folder = privateDir(machine, dispatch);
      // DKT-451: Git reads origin with the project's token, as finish does; it stays in memory.
      const asked = {
        readOnly: true,
        gitTimeoutMs,
        ...(token && { auth: gitAuth(folder, placement(machine).path, token) }),
      };
      try {
        if (token) await installFiles(config, machine, dispatch, { askpass: ASKPASS });
        const work = await onBox(
          config,
          machine,
          dispatch,
          'workState',
          asked,
          2 * gitTimeoutMs + 60_000,
        );
        if (!work || work.unclear) throw new Error('The work on the box could not be read');
        return work.clean === true ? { clean: true } : { clean: false, reason: work.reason };
      } finally {
        // The sweep, after the end: no sign-in or token of the launch stays on a kept box.
        if (after) await onBox(settings, machine, dispatch, 'wipeSecrets').catch(() => {});
      }
    },
    /**
     * DKT-775: at an SSH dispatch's end, the one call that checks its worktree and removes it once
     * all its work is on origin and nothing runs in it. Only <workDir>/<dispatch id> is asked for.
     */
    async removeWorktree({ dispatch, machine, folder, repository, start, token, signal }) {
      const { workDir, path: remotePath } = placement(machine);
      if (
        isBox(machine) ||
        !safeId.test(dispatch?.id || '') ||
        folder !== remotePath.join(workDir, dispatch.id)
      )
        return { result: 'kept', reason: 'unreadable' };
      const config = { ...settings, signal };
      const gitTimeoutMs = config.finishGitTimeoutMs || 120_000;
      const asked = {
        workDir,
        dispatchId: dispatch.id,
        origin: repository,
        start,
        gitTimeoutMs,
        ...(token && { auth: gitAuth(privateDir(machine, dispatch), remotePath, token) }),
      };
      try {
        if (token) await installFiles(config, machine, dispatch, { askpass: ASKPASS }, true);
        const answer = await onBox(
          config,
          machine,
          dispatch,
          'removeWorktree',
          asked,
          2 * gitTimeoutMs + 90_000,
        );
        if (answer?.removed) return { result: 'removed' };
        if (answer?.gone) return { result: 'gone' };
        return { result: 'kept', reason: KEPT.has(answer?.reason) ? answer.reason : 'unreadable' };
      } catch (error) {
        if (error.code === 'ssh_unavailable') return { result: 'unreachable' };
        return { result: 'kept', reason: 'unreadable' };
      } finally {
        const cleanup = { ...settings, signal: AbortSignal.timeout(30_000) };
        if (token) await removePrivate(cleanup, machine, dispatch).catch(() => {});
      }
    },
    /** Where this PC can use a box worker's run while no launch runs: options for the Docket client. */
    async savedRun({ dispatch }) {
      const copies = runCopies(settings, dispatch);
      const { store, run_id } = await copies.read();
      return store ? { run_id, url: copies.url, store: join(copies.folder, store) } : null;
    },
    async teardown({ agent, dispatch, machine, reason }) {
      // On a box the private folder goes with the box: finish needs it, and the run is in it.
      const preserve =
        isBox(machine) || ['parked', 'stopped', 'closing', 'wake retry'].includes(reason);
      const state = bridgeStates.get(dispatch.id);
      if (state) state.preserve = preserve;
      try {
        await agent?.close();
      } finally {
        if (!preserve) await removePrivate(settings, machine, dispatch);
        // DKT-451: the run stays for the wake, the sign-in and token go, and nobody waits for it.
        else if (!isBox(machine)) wipe(machine, dispatch);
      }
    },
    async close() {
      await Promise.allSettled(wipes.values());
      return gateway.close();
    },
  };
}
