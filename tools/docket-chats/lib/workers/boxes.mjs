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

export class BoxRequeueError extends Error {
  constructor(reason) {
    super(reason);
    this.code = 'box_requeue';
    this.reason = reason;
  }
}

function boxName(dispatch) {
  if (!safeDispatch.test(dispatch?.id || '')) throw new Error('Invalid box dispatch ID');
  // Reversible ASCII encoding: '_' becomes '--' and uppercase becomes '-lowercase'.
  const name = `docket-${[...dispatch.id]
    .map((part) => (part === '_' ? '--' : /[A-Z]/.test(part) ? `-${part.toLowerCase()}` : part))
    .join('')}`;
  if (name.length > 63) throw new Error('Box dispatch name is too long');
  return name;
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
    if (
      ['create', 'reach', 'delete'].includes(key) &&
      !c[key].some((part) => part.includes('{name}'))
    )
      throw new Error(`Box ${key} command needs a name placeholder`);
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
  const text = `${error?.stderr || ''} ${error?.message || ''}`;
  if (/quota|capacity|too many|limit reached/i.test(text)) return 'capacity';
  if (
    error?.code === 'ETIMEDOUT' ||
    error?.killed ||
    error?.signal === 'SIGTERM' ||
    /HCS_E_CONNECTION_TIMEOUT|timed out/i.test(error?.stderr || '')
  )
    return 'timeout';
  return 'other';
}

function listedNames(output) {
  output = String(output || '');
  const names = new Set();
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    /* Providers may return plain names or a table. */
  }
  if (value !== undefined) {
    const visit = (part) => {
      if (typeof part === 'string' && /^docket-[a-z0-9-]{1,56}$/.test(part)) names.add(part);
      else if (Array.isArray(part)) part.forEach(visit);
      else if (part && typeof part === 'object') Object.values(part).forEach(visit);
    };
    visit(value);
  } else {
    for (const match of output.matchAll(/(?:^|\s)(docket-[a-z0-9-]{1,56})(?=\s|$)/g))
      names.add(match[1]);
  }
  return names;
}

function missingBox(error) {
  return /(?:box|devbox|container).*(?:not found|does not exist|no such)|(?:not found|no such).*(?:box|devbox|container)/i.test(
    `${error?.message || ''} ${error?.stderr || ''}`,
  );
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
    if (!entry.createdHere) return;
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
    await rm(file);
  }
  const event = (entry, kind) =>
    report({
      dispatch_id: entry.dispatch.id,
      lease_token: entry.lease,
      box_name: entry.name,
      provider: entry.machine.config.provider,
      event: kind,
      ...(kind === 'deleted' ? { idempotency_key: (entry.deletedReportKey ??= randomUUID()) } : {}),
      observed_at: new Date(clock.now()).toISOString(),
      ...(kind === 'deleted'
        ? { box_hours: Math.max(0, clock.now() - entry.startedAt) / 3_600_000 }
        : {}),
    });
  async function deleteBox(entry) {
    if (!entry.deleted) {
      try {
        await command(expand(provider(entry.machine).delete, entry.name));
      } catch (error) {
        if (!missingBox(error)) throw error;
      }
      entry.deleted = true;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await event(entry, 'deleted');
        live.delete(entry.dispatch.id);
        return;
      } catch (error) {
        if (attempt === 2)
          throw Object.assign(new Error('Box deletion report pending', { cause: error }), {
            code: 'box_report_pending',
            boxReport: {
              name: entry.name,
              startedAt: entry.startedAt,
              reportKey: entry.deletedReportKey,
            },
          });
        await sleep(1000 * (attempt + 1));
      }
    }
  }
  async function cleanupPartial(entry) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await command(expand(provider(entry.machine).delete, entry.name));
        return;
      } catch (error) {
        if (missingBox(error)) return;
        if (attempt === 2) {
          await event(entry, 'failed');
          throw new Error('Partial box cleanup failed; box retained for cleanup', { cause: error });
        }
        await sleep(1000 * (attempt + 1));
      }
    }
  }
  return {
    async retryDeletedReport({ dispatch, machine, lease, boxReport }) {
      if (!lease || boxReport?.name !== boxName(dispatch))
        throw new Error('Box deletion report custody is invalid');
      let existing;
      try {
        existing = listedNames(await command(provider(machine).list));
      } catch {
        throw new BoxRequeueError('Box provider inventory is unavailable');
      }
      if (existing.has(boxReport.name))
        throw new Error('Deleted box still appears in provider inventory');
      await deleteBox({
        dispatch,
        machine,
        lease,
        name: boxReport.name,
        startedAt: boxReport.startedAt,
        deletedReportKey: boxReport.reportKey,
        deleted: true,
      });
    },
    async prepare({ dispatch, machine, workspace, lease }) {
      if (!lease) throw new Error('Box dispatch lease unavailable');
      const c = provider(machine);
      const name = boxName(dispatch);
      const old = live.get(dispatch.id);
      if (old && old.name !== name) throw new Error('Box dispatch name changed');
      let entry = old || {
        dispatch,
        machine,
        lease,
        name,
        sshMachine: sshMachine(machine, name),
      };
      entry.dispatch = dispatch;
      entry.lease = lease;
      let existing;
      try {
        existing = listedNames(await command(c.list));
      } catch {
        throw new BoxRequeueError('Box provider inventory is unavailable');
      }
      const reuse = existing.has(name);
      if (old && !reuse) {
        // A successful inventory is authoritative. Finish any pending deletion
        // report before reserving a fresh box for this dispatch.
        old.deleted = true;
        await deleteBox(old);
        entry = { dispatch, machine, lease, name, sshMachine: sshMachine(machine, name) };
      }
      if (reuse && !old && !['created', 'reachable', 'setup'].includes(dispatch.box_state))
        throw new BoxRequeueError('Existing box requires ownership review');
      if (!reuse && existing.size >= machine.slots)
        throw new BoxRequeueError('Box provider is at its slot cap');
      let made = reuse;
      if (reuse) entry.startedAt ??= Date.parse(dispatch.box_observed_at || '') || clock.now();
      entry.createdHere = !reuse;
      entry.setupDone = reuse;
      for (let attempt = 0; attempt < 3 && !made; attempt++) {
        try {
          await command(expand(c.create, name));
          entry.startedAt = clock.now();
          made = true;
        } catch (error) {
          // A stale provider inventory must never turn a duplicate refusal into
          // deletion of a worker's existing unpushed work.
          if (
            /already exists|duplicate name|name is taken/i.test(
              `${error?.stderr || ''} ${error?.message || ''}`,
            )
          )
            throw error;
          // Create may have made a partial box before the CLI timed out.
          await cleanupPartial(entry);
          const kind = providerFailure(error);
          if (kind === 'capacity') throw new BoxRequeueError('Box provider is at capacity');
          if (kind !== 'timeout') throw error;
          if (attempt === 2) throw new BoxRequeueError('Box create timed out after three attempts');
          await sleep(1000 * (attempt + 1));
        }
      }
      live.set(dispatch.id, entry);
      try {
        if (!reuse) await event(entry, 'created');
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
        if (!entry.setupDone) {
          if (c.setup) await command(expand(c.setup, name));
          await event(entry, 'setup');
          entry.setupDone = true;
        }
        const cwd = await ssh.prepare({ dispatch, workspace, machine: entry.sshMachine });
        return cwd;
      } catch (error) {
        if (!reuse) await deleteBox(entry);
        throw error;
      }
    },
    async openBridge(ctx) {
      const entry = live.get(ctx.dispatch.id);
      if (!entry) throw new Error('Box not created');
      entry.bridge = await ssh.openBridge({ ...ctx, machine: entry.sshMachine });
      await restoreResume(entry);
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
      if (entry.deleted) {
        await deleteBox(entry);
        return;
      }
      const parked = ['parked', 'stopped'].includes(ctx.reason);
      const preserve = ['closing', 'wake retry'].includes(ctx.reason);
      let safe = true;
      if (!preserve) {
        try {
          const branch = await ssh.branchState({ machine: entry.sshMachine, cwd: ctx.cwd });
          safe = branch.clean && branch.pushed;
        } catch {
          safe = false;
        }
        if (safe && parked && config.home) {
          try {
            await saveResume(entry);
          } catch {
            safe = false;
          }
        }
      }
      await ssh.teardown({
        ...ctx,
        machine: entry.sshMachine,
        reason: !safe ? 'parked' : parked ? 'ended' : ctx.reason,
      });
      if (!preserve && safe) {
        await entry.bridge?.close();
        await deleteBox(entry);
      }
      if (!parked && !preserve && safe && resumeFile(entry.dispatch))
        await rm(resumeFile(entry.dispatch), { force: true });
      if (!preserve && !safe)
        return {
          retainedReason: `Box kept: unpushed work on ${ctx.branch || ctx.workspace?.branch_hint || 'unknown branch'}`,
        };
    },
  };
}
