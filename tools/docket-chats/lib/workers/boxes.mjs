import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hostCapabilityPath } from '../docket.mjs';
import { validateAgentCommand } from '../config.mjs';

const exec = promisify(execFile);
const safeDispatch = /^dp_[A-Za-z0-9_]+$/;
const safeProvider = /^[A-Za-z0-9_-]{1,100}$/;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const failures = new Map();

export class BoxRequeueError extends Error {
  constructor(reason) {
    super(reason);
    this.code = 'box_requeue';
    this.reason = reason;
  }
}

function boxName(dispatch) {
  if (!safeDispatch.test(dispatch?.id || '')) throw new Error('Invalid box dispatch ID');
  return `docket-${dispatch.id}`;
}

function provider(machine) {
  const c = machine?.config;
  if (!safeProvider.test(c?.provider || '')) throw new Error('Invalid box provider');
  for (const key of ['create', 'reach', 'list', 'delete']) {
    if (
      !Array.isArray(c[key]) ||
      !c[key].length ||
      c[key].some((part) => typeof part !== 'string' || !part || /[\r\n\0]/.test(part))
    )
      throw new Error(`Invalid box ${key} command`);
    validateAgentCommand({ name: 'box', command: c[key][0], args: c[key].slice(1) });
  }
  if (
    c.setup &&
    (!Array.isArray(c.setup) ||
      !c.setup.length ||
      c.setup.some((part) => typeof part !== 'string' || /[\r\n\0]/.test(part)))
  )
    throw new Error('Invalid box setup command');
  if (c.setup) validateAgentCommand({ name: 'box', command: c.setup[0], args: c.setup.slice(1) });
  return c;
}

function expand(command, name) {
  return command.map((part) => part.replaceAll('{name}', name));
}

async function runCommand(argv, timeout = 120_000) {
  const { stdout } = await exec(argv[0], argv.slice(1), {
    timeout,
    windowsHide: true,
    maxBuffer: 256 * 1024,
  });
  return stdout.trim();
}

function providerFailure(error) {
  const text = `${error?.message || ''} ${error?.stderr || ''}`;
  if (/quota|capacity|too many|limit reached/i.test(text)) return 'capacity';
  if (/timeout|timed out|HCS_E_CONNECTION_TIMEOUT/i.test(text) || error?.code === 'ETIMEDOUT')
    return 'timeout';
  return 'other';
}

function sshMachine(machine, name) {
  const c = provider(machine);
  const target = (c.target || '{name}').replaceAll('{name}', name);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(target)) throw new Error('Invalid box SSH target');
  return {
    ...machine,
    kind: 'ssh',
    config: { target, work_dir: c.work_dir || '/workspaces/workers' },
  };
}

async function hostReporter(config, event) {
  const root = (config.baseUrl || 'http://127.0.0.1:7420').replace(/\/+$/, '');
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(root))
    throw new Error('Box reports require loopback Docket');
  const capability =
    config.hostCapability ||
    (await readFile(config.capabilityFile || hostCapabilityPath(), 'utf8')).trim();
  const response = await (config.fetchImpl || fetch)(`${root}/agent/boxes/events`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'x-docket-host-capability': capability, 'content-type': 'application/json' },
    body: JSON.stringify({ idempotency_key: randomUUID(), ...event }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Box event report refused (${response.status})`);
}

/** One cloud box per dispatch; the SSH adapter owns the remote bridge and ACP path. */
export function createBoxAdapter(config) {
  const ssh = config.sshAdapter;
  const command = config.command || runCommand;
  const sleep = config.sleep || pause;
  const clock = config.clock || { now: () => Date.now() };
  const report = config.report || ((event) => hostReporter(config, event));
  const live = new Map();
  const resumeFile = (dispatch) =>
    config.home && join(config.home, 'workers', 'box-resume', `${dispatch.id}.json`);
  async function saveResume(entry) {
    if (!config.home || !ssh.snapshotResume)
      throw new Error('Box run credential cannot be preserved');
    const files = await ssh.snapshotResume({ dispatch: entry.dispatch, machine: entry.sshMachine });
    if (!Object.keys(files).length) throw new Error('Box run credential is unavailable');
    const file = resumeFile(entry.dispatch);
    await mkdir(join(config.home, 'workers', 'box-resume'), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(files), { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  }
  async function restoreResume(entry) {
    const file = resumeFile(entry.dispatch);
    if (!file) return;
    let bytes;
    try {
      bytes = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (!ssh.restoreResume) throw new Error('Box run credential cannot be restored');
    await ssh.restoreResume({
      dispatch: entry.dispatch,
      machine: entry.sshMachine,
      files: JSON.parse(bytes),
    });
  }
  const event = (entry, kind) =>
    report({
      dispatch_id: entry.dispatch.id,
      lease_token: entry.lease,
      box_name: entry.name,
      provider: entry.machine.config.provider,
      event: kind,
      observed_at: new Date(clock.now()).toISOString(),
      ...(kind === 'deleted'
        ? { box_hours: Math.max(0, clock.now() - entry.startedAt) / 3_600_000 }
        : {}),
    });
  async function deleteBox(entry) {
    await command(expand(provider(entry.machine).delete, entry.name));
    await event(entry, 'deleted');
    live.delete(entry.dispatch.id);
  }
  return {
    async prepare({ dispatch, machine, workspace, lease }) {
      if (!lease) throw new Error('Box dispatch lease unavailable');
      const c = provider(machine);
      const name = boxName(dispatch);
      const entry = { dispatch, machine, lease, name, sshMachine: sshMachine(machine, name) };
      let made = false;
      for (let attempt = 0; attempt < 3 && !made; attempt++) {
        try {
          await command(expand(c.create, name));
          entry.startedAt = clock.now();
          made = true;
        } catch (error) {
          // Create may have made a partial box before the CLI timed out.
          await command(expand(c.delete, name)).catch((cleanupError) => {
            throw cleanupError;
          });
          const kind = providerFailure(error);
          if (kind === 'capacity') throw new BoxRequeueError('Box provider is at capacity');
          if (kind !== 'timeout') throw error;
          if (attempt === 2) throw new BoxRequeueError('Box create timed out after three attempts');
          await sleep(1000 * (attempt + 1));
        }
      }
      live.set(dispatch.id, entry);
      try {
        await event(entry, 'created');
        let reached = false;
        for (let attempt = 0; attempt < 30; attempt++) {
          try {
            await command(expand(c.reach, name), 15_000);
            reached = true;
            break;
          } catch {
            await sleep(1000);
          }
        }
        if (!reached) throw new Error('Box did not become reachable');
        await event(entry, 'reachable');
        if (c.setup) await command(expand(c.setup, name));
        await event(entry, 'setup');
        const cwd = await ssh.prepare({ dispatch, workspace, machine: entry.sshMachine });
        await restoreResume(entry);
        return cwd;
      } catch (error) {
        await deleteBox(entry);
        throw error;
      }
    },
    async openBridge(ctx) {
      const entry = live.get(ctx.dispatch.id);
      if (!entry) throw new Error('Box not created');
      entry.bridge = await ssh.openBridge({ ...ctx, machine: entry.sshMachine });
      return entry.bridge;
    },
    async start(ctx) {
      const entry = live.get(ctx.dispatch.id);
      if (!entry) throw new Error('Box not created');
      return ssh.start({ ...ctx, machine: entry.sshMachine });
    },
    async teardown(ctx) {
      const entry = live.get(ctx.dispatch.id);
      if (!entry) return;
      const parked = ['parked', 'stopped'].includes(ctx.reason);
      const preserve = ['closing', 'wake retry'].includes(ctx.reason);
      let safe = true;
      if (parked) {
        try {
          const branch = await ssh.branchState({ machine: entry.sshMachine, cwd: ctx.cwd });
          safe = branch.clean && branch.pushed;
        } catch {
          safe = false;
        }
        if (safe && config.home) {
          try {
            await saveResume(entry);
          } catch {
            safe = false;
          }
        }
        if (!safe) {
          await entry.bridge
            ?.call('add_note', {
              id: entry.dispatch.item_id,
              to: 'worker',
              text: 'Push the branch before the parked box can be deleted.',
            })
            .catch(() => {});
        }
      }
      await ssh.teardown({
        ...ctx,
        machine: entry.sshMachine,
        reason: parked && safe ? 'ended' : ctx.reason,
      });
      if (!preserve && safe) await deleteBox(entry);
      if (!parked && !preserve && resumeFile(entry.dispatch))
        await rm(resumeFile(entry.dispatch), { force: true });
    },
  };
}

/** Lists only the provider's Docket prefix and requires an exact server record before delete. */
export async function sweepBoxes({
  providers,
  records,
  command = runCommand,
  clock = { now: () => Date.now() },
  onProblem = async () => {},
}) {
  const result = { deleted: [], unknown: [], unknown_reason: 'Not started by Docket', failed: [] };
  const owned = new Map(records.map((record) => [`${record.provider}:${record.box_name}`, record]));
  for (const machine of providers) {
    const c = provider(machine);
    const output = String(await command(c.list));
    let names;
    if (c.list.includes('json')) {
      const start = output.indexOf('[');
      if (start < 0) throw new Error('Box provider list is not JSON');
      const listed = JSON.parse(output.slice(start));
      if (!Array.isArray(listed)) throw new Error('Box provider list is not an array');
      names = listed.map((box) => box?.name).filter((name) => typeof name === 'string');
    } else
      names = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    for (const name of names) {
      if (!/^docket-dp_[A-Za-z0-9_]+$/.test(name)) continue;
      const record = owned.get(`${c.provider}:${name}`);
      if (!record) {
        result.unknown.push(name);
        continue;
      }
      if (record.state !== 'ended') continue;
      const key = `${c.provider}:${name}`;
      const failure = failures.get(key);
      if (failure && clock.now() < failure.next) continue;
      try {
        await command(expand(c.delete, name));
        failures.delete(key);
        result.deleted.push(name);
      } catch {
        const first = failure?.first ?? clock.now();
        const attempts = (failure?.attempts ?? 0) + 1;
        failures.set(key, {
          first,
          attempts,
          next: clock.now() + Math.min(10 * 60_000, 30_000 * 2 ** (attempts - 1)),
        });
        result.failed.push(name);
        if (clock.now() - first >= 60 * 60_000)
          await onProblem({
            kind: 'dispatch_resources',
            dispatch_id: record.dispatch_id,
            box_name: name,
          });
      }
    }
  }
  return result;
}
