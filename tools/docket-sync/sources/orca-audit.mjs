/** Read-only, bounded Orca dispatch and worktree audit. No command output leaves the host. */
import { execFile } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { orcaExecutable } from './orca-presence.mjs';
import { createGit } from '../lib/git.mjs';

export const name = 'orca-audit';
export const intervalMs = 60_000;
export const independent = true;
// One POST per pass; the runner's 30-second POST timeout is part of the cadence bound.
export const batchSize = 51;
export const auditConcurrency = 17;
export const targetLimit = 160;
export const targetLimitMs = 17_000;
export const collectionLimitMs = 80_000;
let drainingBatch = null;
export const enabled = (settings) => settings?.enabled === true;

const DISPATCH = /^ctx_[A-Za-z0-9_-]{1,96}$/;
const RUN = /^run_[A-Za-z0-9_-]{1,96}$/;
const LOCAL_PATH = /^[A-Za-z]:[\\/](?![\\/])/;
const workspacePath = (id) =>
  typeof id === 'string' && id.includes('::') ? id.slice(id.indexOf('::') + 2) : null;
const pathKey = (path) => {
  // eslint-disable-next-line no-control-regex -- Reject control characters in host paths.
  if (typeof path !== 'string' || /[\x00-\x1f\x7f]/.test(path)) return null;
  if (LOCAL_PATH.test(path)) return path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
  if (/^\/(?!\/)/.test(path)) return path.replace(/\/+$/, '');
  return null;
};
const workspaceIdKey = (id) => {
  if (typeof id !== 'string') return null;
  const separator = id.indexOf('::');
  const path = separator > 0 ? pathKey(id.slice(separator + 2)) : null;
  return path ? `${id.slice(0, separator)}::${path}` : null;
};

const promptCustody = (target) => ['open', 'parked', 'needs_input'].includes(target.state);
const RUN_STATES = new Set(['open', 'parked', 'needs_input', 'finished', 'failed', 'interrupted']);

/** Keep prompt-custody targets on every pass; rotate all other exact dispatches by ID. */
export function selectTargets(targets, state = {}, more = false) {
  if (!Array.isArray(targets) || targets.length > targetLimit || more)
    throw Object.assign(new Error('Audit inventory incomplete'), { code: 'audit_overflow' });
  if (
    targets.some(
      (target) =>
        !RUN.test(target?.run_id ?? '') ||
        !DISPATCH.test(target?.dispatch_id ?? '') ||
        !RUN_STATES.has(target?.state),
    ) ||
    new Set(targets.map((target) => target.run_id)).size !== targets.length
  )
    throw Object.assign(new Error('Audit inventory invalid'), { code: 'audit_inventory_invalid' });

  const priority = targets.filter(promptCustody);
  const ended = targets.filter((target) => !promptCustody(target));
  const endedById = new Map(ended.map((target) => [target.run_id, target]));
  const queued = [];
  const seen = new Set();
  for (const id of [...(Array.isArray(state?.ended) ? state.ended : []), ...endedById.keys()]) {
    if (endedById.has(id) && !seen.has(id)) {
      queued.push(id);
      seen.add(id);
    }
  }
  const endedSlots = batchSize - priority.length;
  // Four independent passes at (15 s settings + 80 s collection + 30 s POST
  // + 60 s interval), plus 95 s within a pass, are 835 s (< 15 minutes).
  if (endedSlots < 0 || ended.length > 4 * endedSlots)
    throw Object.assign(new Error('Audit capacity exceeded'), { code: 'audit_overflow' });
  const chosen = queued.slice(0, endedSlots);
  return {
    batch: [...priority, ...chosen.map((id) => endedById.get(id))],
    state: { ended: [...queued.slice(chosen.length), ...chosen] },
  };
}

export const worktreeFailure = (error, aborted = false) =>
  !aborted && error?.code === 'selector_not_found' ? 'missing' : 'unknown';

export function terminalCount(list) {
  return list?.truncated === false &&
    Array.isArray(list.hostScope?.omittedHostIds) &&
    list.hostScope.omittedHostIds.length === 0 &&
    Number.isInteger(list.totalCount) &&
    list.totalCount >= 0
    ? Math.min(50, list.totalCount)
    : null;
}

/** Docket's run/dispatch association is checked again at ingest; Orca's runId is a different ID. */
export function verifiedCustody(target, worker) {
  const projection = worker?.projection;
  const dispatch = worker?.dispatch;
  const path = workspacePath(projection?.workspace?.id);
  const expected = pathKey(target?.path);
  const workspace = workspaceIdKey(projection?.workspace?.id);
  if (
    !expected ||
    pathKey(path) !== expected ||
    !workspace ||
    dispatch?.id !== target.dispatch_id ||
    projection?.id !== target.dispatch_id ||
    projection?.dispatchId !== target.dispatch_id ||
    worker?.worker?.dispatchId !== target.dispatch_id ||
    !dispatch.runId ||
    projection.runId !== dispatch.runId ||
    (worker.worker.worktreeId && workspaceIdKey(worker.worker.worktreeId) !== workspace) ||
    (worker.terminalResource?.worktreeId &&
      workspaceIdKey(worker.terminalResource.worktreeId) !== workspace)
  )
    return null;
  return path;
}
const orcaEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)));

export function completedOrcaFailure(error, stdout, signal) {
  if (error?.code !== 1 || error.killed || error.signal != null || signal?.aborted) return false;
  try {
    return JSON.parse(stdout)?.ok === false;
  } catch {
    return false;
  }
}

function call(exe, args, signal, timeout = 15_000, extraEnv = {}) {
  return new Promise((resolve, reject) =>
    execFile(
      exe,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...orcaEnv(), ...extraEnv },
        signal,
      },
      (error, stdout) => {
        if (!error) return resolve(stdout);
        // Orca uses exit 1 for typed JSON errors; transport and cancellation remain unknown.
        if (completedOrcaFailure(error, stdout, signal)) return resolve(stdout);
        reject(error);
      },
    ),
  );
}

async function orca(exe, args, signal) {
  const response = JSON.parse(await call(exe, [...args, '--json'], signal));
  if (response?.ok !== true) {
    const error = new Error('Orca read unavailable');
    if (/^[a-z_]{1,40}$/.test(response?.error?.code ?? '')) error.code = response.error.code;
    throw error;
  }
  return response.result;
}

/** A path through a junction or symlink is not eligible for a host read. */
export function safeLocalPath(path) {
  if (
    typeof path !== 'string' ||
    path.length > 1024 ||
    !LOCAL_PATH.test(path) ||
    // eslint-disable-next-line no-control-regex -- Reject control characters in host paths.
    /[\x00-\x1f\x7f]/.test(path)
  )
    return false;
  const parts = path.replaceAll('/', '\\').split('\\');
  try {
    let current = parts[0] + '\\';
    for (const part of parts.slice(1)) {
      if (!part || part === '.' || part === '..') return false;
      current += part;
      if (lstatSync(current).isSymbolicLink()) return false;
      current += '\\';
    }
    return true;
  } catch {
    return false;
  }
}

export async function artifacts(path, mainBranch, signal) {
  if (
    !safeLocalPath(path) ||
    typeof mainBranch !== 'string' ||
    !/^[A-Za-z0-9._/-]{1,255}$/.test(mainBranch) ||
    mainBranch.includes('..')
  )
    return 'unknown';
  try {
    const git = createGit();
    const options = { signal, timeoutMs: 12_000 };
    const untracked = await git.read(path, ['ls-files', '--others', '--exclude-standard', '-z'], {
      ...options,
      countNul: 1,
    });
    if (untracked.unknown || untracked.status !== 0) return 'unknown';
    if (untracked.count > 0) return 'dirty';
    for (const args of [
      ['diff', '--quiet', '--no-ext-diff', '--no-textconv'],
      ['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv'],
    ]) {
      const result = await git.read(path, args, options);
      if (result.unknown || ![0, 1].includes(result.status)) return 'unknown';
      if (result.status === 1) return 'dirty';
    }
    const commits = await git.read(
      path,
      ['rev-list', '--count', `origin/${mainBranch}..HEAD`],
      options,
    );
    if (commits.unknown || commits.status !== 0 || !/^\d+\s*$/.test(commits.stdout))
      return 'unknown';
    if (Number(commits.stdout) > 0) return 'dirty';
    const ignored = await git.read(
      path,
      ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      { ...options, countNul: 1 },
    );
    return ignored.unknown || ignored.status !== 0
      ? 'unknown'
      : ignored.count > 0
        ? 'private'
        : 'clean';
  } catch {
    return 'unknown';
  }
}

/** Matching a command line is suspicion only; this never proves parentage or stops a process. */
export async function suspectProcesses(path, signal, { allowMissing = false } = {}) {
  const safe =
    safeLocalPath(path) || (allowMissing && !existsSync(path) && safeLocalPath(dirname(path)));
  if (!safe || process.platform !== 'win32') return { count: 0, read: false };
  const script =
    '$a=$env:DOCKET_AUDIT_PATH.Replace("/", "\\"); $b=$a.Replace("\\", "/"); $rows=@(Get-CimInstance Win32_Process | Where-Object { $c=$_.CommandLine; $c -and $_.ProcessId -ne $PID -and ($c.IndexOf($a, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $c.IndexOf($b, [StringComparison]::OrdinalIgnoreCase) -ge 0) } | ForEach-Object { @{ pid=[int]$_.ProcessId; started_at=$_.CreationDate.ToUniversalTime().ToString("o") } }); if($rows.Count -gt 50){throw "overflow"}; [Console]::Write((ConvertTo-Json -InputObject @{items=$rows} -Compress -Depth 3))';
  try {
    const output = await call(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      signal,
      15_000,
      { DOCKET_AUDIT_PATH: path },
    );
    const items = JSON.parse(output)?.items;
    return Array.isArray(items) &&
      items.length <= 50 &&
      items.every(
        (p) => Number.isInteger(p.pid) && p.pid > 0 && Number.isFinite(Date.parse(p.started_at)),
      )
      ? { count: items.length, read: true, items }
      : { count: 0, read: false, items: [] };
  } catch {
    return { count: 0, read: false, items: [] };
  }
}

export function projectAudit(target, worker, worktree, terminals, processes, artifactState, at) {
  const projection = worker?.projection ?? {};
  const outcome = ['in_progress', 'succeeded', 'failed'].includes(projection.outcome)
    ? projection.outcome
    : 'unknown';
  const liveness = ['live', 'lost'].includes(projection.liveness?.verdict)
    ? projection.liveness.verdict
    : 'unknown';
  const terminal = worker?.terminalResource?.releaseState ?? projection.resource?.terminalState;
  const terminal_state = [
    'active',
    'reclaimable',
    'retained',
    'release_pending',
    'release_unknown',
    'released',
  ].includes(terminal)
    ? terminal
    : 'unknown';
  const agent_state =
    projection.stage?.activity === 'working'
      ? 'working'
      : outcome !== 'in_progress'
        ? 'done'
        : 'unknown';
  return {
    key: target.dispatch_id,
    run_id: target.run_id,
    observed_at: at,
    outcome,
    liveness,
    terminal_state,
    protected_hold: worker?.terminalResource?.retainedReason === 'user_requested',
    agent_state,
    worktree_status: worktree,
    live_terminals: Math.min(50, terminals),
    suspected_processes: processes.count,
    process_read: processes.read,
    artifacts: artifactState,
  };
}

/** Missing or inconsistent Orca identity is unknown, with no host path or process reads. */
export async function collectTarget(target, worker, scan, at) {
  const observedAt = () => (typeof at === 'function' ? at() : at);
  const path = verifiedCustody(target, worker);
  if (!path)
    return projectAudit(
      target,
      null,
      'unknown',
      0,
      { count: 0, read: false },
      'unknown',
      observedAt(),
    );
  const result = await scan(path, target.main_branch);
  if (
    !Number.isInteger(result?.terminals) ||
    result.terminals < 0 ||
    result.terminals > 50 ||
    !Number.isInteger(result?.processes?.count) ||
    result.processes.count < 0 ||
    result.processes.count > 50 ||
    typeof result.processes.read !== 'boolean' ||
    !['in-progress', 'completed', 'missing', 'unknown'].includes(result.worktree) ||
    !['dirty', 'private', 'clean', 'unknown'].includes(result.artifacts)
  )
    return projectAudit(
      target,
      null,
      'unknown',
      0,
      { count: 0, read: false },
      'unknown',
      observedAt(),
    );
  return projectAudit(
    target,
    worker,
    result.worktree,
    result.terminals,
    result.processes,
    result.artifacts,
    observedAt(),
  );
}

/** A deadline fails the pass immediately; unfinished reads must drain before another pass. */
export async function collectBounded(batch, audit, signal, limitMs = collectionLimitMs) {
  if (drainingBatch)
    throw Object.assign(new Error('Previous audit still draining'), { code: 'audit_busy' });
  const controller = new AbortController();
  const passSignal = AbortSignal.any([signal, controller.signal].filter(Boolean));
  const records = new Array(batch.length);
  let next = 0;
  let failed = false;
  let rejectFailure;
  const failure = new Promise((_, reject) => {
    rejectFailure = reject;
  });
  const workers = Array.from({ length: Math.min(auditConcurrency, records.length) }, async () => {
    while (!passSignal.aborted && next < records.length) {
      const index = next++;
      try {
        records[index] = await audit(batch[index], passSignal);
      } catch (error) {
        if (!failed) {
          failed = true;
          controller.abort();
          rejectFailure(error);
        }
        throw error;
      }
    }
  });
  const work = Promise.allSettled(workers);
  drainingBatch = work;
  void work.finally(() => {
    if (drainingBatch === work) drainingBatch = null;
  });
  let deadline;
  try {
    await Promise.race([
      work,
      failure,
      new Promise((_, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error('Audit deadline exceeded'), { code: 'audit_timeout' }));
        }, limitMs);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
  if (signal?.aborted) throw new Error('Audit aborted');
  return records;
}

/** Keep the first observation younger than 55 seconds before the bounded POST. */
export function observationsFreshForPost(records, nowMs = Date.now()) {
  if (records.length === 0) return true;
  const oldest = Math.min(...records.map((record) => Date.parse(record.observed_at)));
  return Number.isFinite(oldest) && nowMs - oldest < 55_000;
}

export async function collect({ signal, settings, state }) {
  const exe = orcaExecutable();
  if (!exe) throw Object.assign(new Error('Orca unavailable'), { code: 'orca_unavailable' });
  const selected = selectTargets(settings.targets, state, settings.more === true);
  const unknown = (target) =>
    projectAudit(
      target,
      null,
      'unknown',
      0,
      { count: 0, read: false },
      'unknown',
      new Date().toISOString(),
    );
  const audit = async (target, passSignal) => {
    if (passSignal.aborted) return unknown(target);
    const targetSignal = AbortSignal.any([passSignal, AbortSignal.timeout(targetLimitMs)]);
    let worker = null;
    try {
      worker = await orca(
        exe,
        ['orchestration', 'worker-show', '--dispatch', target.dispatch_id, '--full'],
        targetSignal,
      );
    } catch {
      /* Unknown custody stays unknown. */
    }
    if (targetSignal.aborted) return unknown(target);
    try {
      const record = await collectTarget(
        target,
        worker,
        async (path, mainBranch) => {
          let worktree = 'unknown';
          let terminals = 0;
          if (safeLocalPath(path)) {
            try {
              const tree = await orca(
                exe,
                ['worktree', 'show', '--worktree', `path:${path}`],
                targetSignal,
              );
              const status = tree.worktree?.workspaceStatus;
              worktree =
                status === 'completed'
                  ? 'completed'
                  : status === 'in-progress'
                    ? 'in-progress'
                    : 'unknown';
            } catch (error) {
              worktree = worktreeFailure(error, targetSignal.aborted);
            }
            try {
              const list = await orca(
                exe,
                ['terminal', 'list', '--worktree', `path:${path}`, '--limit', '50'],
                targetSignal,
              );
              terminals = terminalCount(list);
              if (terminals === null) throw new Error('Terminal inventory unknown');
            } catch {
              throw new Error('Terminal inventory unknown');
            }
          }
          return {
            worktree,
            terminals,
            artifacts: await artifacts(path, mainBranch, targetSignal),
            processes: await suspectProcesses(path, targetSignal),
          };
        },
        () => new Date().toISOString(),
      );
      return targetSignal.aborted ? unknown(target) : record;
    } catch {
      return unknown(target);
    }
  };
  const records = await collectBounded(selected.batch, audit, signal);
  // Leave room for the runner's single 30-second POST and the 90-second ingest limit.
  if (!observationsFreshForPost(records))
    throw Object.assign(new Error('Audit observations too old to post'), { code: 'audit_timeout' });
  return { records, state: selected.state };
}
