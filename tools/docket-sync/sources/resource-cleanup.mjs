/** Deterministic cleanup of settled, merged Docket work. Host actions stay here. */
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, rmdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { orcaExecutable } from './orca-presence.mjs';
import { safeLocalPath, verifiedCustody, suspectProcesses } from './orca-audit.mjs';
import { findGit, gitEnv } from '../lib/git.mjs';

export const name = 'resource-cleanup';
export const intervalMs = 3 * 60_000;
export const batchSize = 10;
export const independent = true;
export const enabled = (settings) => settings?.enabled === true;
const RUN = /^run_[A-Za-z0-9_-]{1,96}$/;
const DISPATCH = /^ctx_[A-Za-z0-9_-]{1,96}$/;
const SHA = /^[0-9a-f]{40}$/i;
const hold = (reason, actions = []) =>
  actions.length ? { state: 'triage', reason, actions } : { state: 'triage', reason };
const sameTarget = (a, b) =>
  a &&
  b &&
  [
    'run_id',
    'item_id',
    'dispatch_id',
    'state',
    'merged',
    'path',
    'repo_path',
    'main_branch',
    'closed_at',
    'run_ended_at',
  ].every((key) => a[key] === b[key]);

/** No relative path, link, root itself, or escape may be removed. */
export function ownedPath(root, path) {
  if (!root || !path || !isAbsolute(root) || !isAbsolute(path)) return false;
  const base = resolve(root);
  const target = resolve(path);
  const inside = relative(base, target);
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return false;
  if (!safeLocalPath(base) || !safeLocalPath(existsSync(target) ? target : dirname(target)))
    return false;
  return true;
}

/** A registered, clean and entirely merged checkout is the only removal candidate. */
export function decide(target, worker, tree) {
  if (!RUN.test(target?.run_id ?? '') || !DISPATCH.test(target?.dispatch_id ?? ''))
    return hold('unknown_identity');
  if (target.state !== 'done' || target.merged !== true) return hold('ticket_not_eligible');
  const age = Math.min(
    Date.now() - Date.parse(target.closed_at),
    Date.now() - Date.parse(target.run_ended_at),
    Date.now() - Date.parse(worker?.dispatch?.completedAt),
  );
  if (!Number.isFinite(age) || age < 2 * 60_000) return hold('retention_pending');
  if (!verifiedCustody(target, worker)) return hold('unknown_custody');
  if (worker?.dispatch?.hostScope?.kind !== 'local' || worker?.projection?.host?.kind !== 'local')
    return hold('unknown_host');
  if (
    !['succeeded', 'failed'].includes(worker?.projection?.outcome) ||
    !['completed', 'failed'].includes(worker?.dispatch?.status) ||
    !['succeeded', 'failed'].includes(worker?.projection?.stage?.worker) ||
    !['succeeded', 'failed'].includes(worker?.worker?.state)
  )
    return hold('dispatch_not_settled');
  const resource = worker?.terminalResource;
  if (
    resource?.ownerDispatchId !== target.dispatch_id ||
    (resource.originDispatchId && resource.originDispatchId !== target.dispatch_id) ||
    resource.retainedReason ||
    resource.releaseState === 'retained'
  )
    return hold(resource?.retainedReason ? 'protected_worker' : 'unknown_worker_ownership');
  if (!['reclaimable', 'released'].includes(resource.releaseState))
    return hold('unknown_worker_state');
  if (!Array.isArray(worker?.worker?.residualResources)) return hold('unknown_process_inventory');
  if (tree?.registered !== true || tree?.is_main || tree?.locked) return hold('protected_worktree');
  if (tree.dirty === null || tree.unpushed === null || tree.merged === null)
    return hold('unknown_worktree');
  if (tree.dirty > 0) return hold('dirty_worktree');
  if (tree.unpushed > 0) return hold('unpushed_worktree');
  if (!tree.merged) return hold('unmerged_worktree');
  return { state: 'ready' };
}

function run(exe, args, { cwd, env, signal } = {}) {
  return new Promise((resolve, reject) =>
    execFile(
      exe,
      args,
      {
        cwd,
        env,
        signal,
        shell: false,
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    ),
  );
}

const orcaEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)));

export function hostPorts(exe = orcaExecutable(), signal, execute = run, gitExe = findGit()) {
  const orca = async (args) => {
    if (!exe) throw new Error('orca_unavailable');
    const result = JSON.parse(await execute(exe, [...args, '--json'], { env: orcaEnv(), signal }));
    if (result?.ok !== true) throw new Error('orca_unavailable');
    return result.result;
  };
  const git = (repo, args) => {
    if (!gitExe) throw new Error('git_unavailable');
    return execute(gitExe, ['-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-C', repo, ...args], {
      cwd: dirname(gitExe),
      signal,
      env: gitEnv(),
    });
  };
  return {
    worker: (id) => orca(['orchestration', 'worker-show', '--dispatch', id, '--full']),
    release: (id) => orca(['orchestration', 'worker-release', '--dispatch', id, '--full']),
    terminals: (path) => orca(['terminal', 'list', '--worktree', `path:${path}`, '--limit', '50']),
    agents: () => orca(['agent', 'list', '--state', 'working']),
    processes: (path, allowMissing = false) => suspectProcesses(path, signal, { allowMissing }),
    async tree(target) {
      const rows = (await git(target.repo_path, ['worktree', 'list', '--porcelain'])).split(
        /\r?\n\r?\n/,
      );
      const matching = rows.filter(
        (row) =>
          row.split(/\r?\n/)[0]?.slice(9).replaceAll('\\', '/').toLowerCase() ===
          target.path.replaceAll('\\', '/').toLowerCase(),
      );
      if (matching.length !== 1) return { registered: false };
      const row = matching[0];
      const head = /^HEAD ([0-9a-f]{40})$/im.exec(row)?.[1];
      if (!head || !SHA.test(head))
        return { registered: true, dirty: null, unpushed: null, merged: null };
      const status = await git(target.path, ['status', '--porcelain=v1', '--untracked-files=all']);
      const ignored = await git(target.path, [
        'ls-files',
        '--others',
        '--ignored',
        '--exclude-standard',
        '-z',
      ]);
      let unpushed = null;
      try {
        unpushed = Number(
          (await git(target.path, ['rev-list', '--count', '@{upstream}..HEAD'])).trim(),
        );
      } catch {
        /* Unknown upstream needs triage. */
      }
      let merged = false;
      try {
        await git(target.path, [
          'merge-base',
          '--is-ancestor',
          'HEAD',
          `origin/${target.main_branch}`,
        ]);
        merged = true;
      } catch {
        /* Unique commits must be retained. */
      }
      return {
        registered: true,
        is_main:
          row.includes('\nbranch refs/heads/' + target.main_branch + '\n') &&
          target.path.replaceAll('\\', '/').toLowerCase() ===
            target.repo_path.replaceAll('\\', '/').toLowerCase(),
        locked: /(?:^|\n)locked(?:\n|$)/.test(row),
        head,
        dirty:
          (status ? status.trimEnd().split(/\r?\n/).length : 0) +
          (ignored ? ignored.split('\0').filter(Boolean).length : 0),
        unpushed: Number.isInteger(unpushed) && unpushed >= 0 ? unpushed : null,
        merged,
      };
    },
    remove: (target) => git(target.repo_path, ['worktree', 'remove', target.path]),
    folder: (path) => {
      if (!existsSync(path)) return 'absent';
      const stat = lstatSync(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return 'unsafe';
      return readdirSync(path).length === 0 ? 'empty' : 'nonempty';
    },
    rmdir: (path) => rmdirSync(path),
  };
}

/** Every action is preceded and followed by exact identity reads. Fail closed. */
export async function cleanup(target, ports, root) {
  if (
    !ownedPath(root, target?.path) ||
    !ownedPath(root, target?.repo_path) ||
    resolve(target.path).replaceAll('\\', '/').toLowerCase() ===
      resolve(target.repo_path).replaceAll('\\', '/').toLowerCase()
  )
    return hold('outside_worktree_root');
  let worker, tree;
  try {
    worker = await ports.worker(target.dispatch_id);
    tree = await ports.tree(target);
  } catch {
    return hold('unknown_host_state');
  }
  if (tree?.registered === false) {
    if (
      worker?.terminalResource?.releaseState !== 'released' ||
      !verifiedCustody(target, worker) ||
      worker?.worker?.residualResources?.length
    )
      return hold('unknown_removed_worktree');
    const processes = await ports.processes(target.path, true).catch(() => ({ read: false }));
    if (!processes.read || processes.count !== 0) return hold('unproven_process_parentage');
    const terminals = await ports.terminals(target.path).catch(() => null);
    if (
      terminals?.truncated !== false ||
      terminals?.hostScope?.omittedHostIds?.length ||
      terminals?.totalCount !== 0 ||
      terminals?.terminals?.length !== 0
    )
      return hold('terminal_release_unverified');
    const folder = ports.folder(target.path);
    const actions = [];
    if (folder === 'empty') {
      try {
        await ports.rmdir(target.path);
        actions.push('folder_removed');
      } catch {
        return hold('leftover_removal_failed');
      }
      if (ports.folder(target.path) !== 'absent') return hold('leftover_removal_unverified');
    } else if (folder !== 'absent') return hold('leftover_folder_has_files');
    return { state: 'clean', actions };
  }
  const decision = decide(target, worker, tree);
  if (decision.state !== 'ready') return decision;
  const terminals = await ports.terminals(target.path).catch(() => null);
  const agents = await ports.agents().catch(() => null);
  if (
    terminals?.truncated !== false ||
    terminals?.hostScope?.omittedHostIds?.length ||
    !Array.isArray(terminals?.terminals) ||
    terminals.totalCount !== terminals.terminals.length ||
    terminals.terminals.some((t) => t.handle !== worker.terminalResource.terminalHandle) ||
    terminals.totalCount > 1 ||
    agents?.truncated !== false ||
    agents?.hostScope?.omittedHostIds?.length ||
    !Array.isArray(agents?.agents) ||
    agents.agents.some((a) => a.worktreeId === worker.projection.workspace.id)
  )
    return hold('other_terminal_or_agent');
  const candidate = await ports.processes(target.path).catch(() => ({ read: false }));
  if (!candidate.read) return hold('unknown_processes');
  // Path matches alone do not establish parentage. Orca owns only its supervised tree.
  if (candidate.count > 0 && worker.worker.residualResources.length === 0)
    return hold('unproven_process_parentage');
  const reread = await ports.worker(target.dispatch_id).catch(() => null);
  const current = ports.current ? await ports.current(target).catch(() => null) : target;
  if (!sameTarget(target, current) || !reread || decide(target, reread, tree).state !== 'ready')
    return hold('custody_changed');
  // A scheduled pass cannot guarantee the coordinator no-send window required
  // before worker-stop fences a Dispatch. Keep supervised descendants for triage.
  if (reread.worker.residualResources.length > 0) return hold('descendant_stop_needs_custody');
  const actions = [];
  if (reread.terminalResource.releaseState !== 'released') {
    try {
      await ports.release(target.dispatch_id);
      actions.push('worker_released');
    } catch {
      return hold('worker_release_unknown');
    }
  }
  worker = await ports.worker(target.dispatch_id).catch(() => null);
  if (
    !verifiedCustody(target, worker) ||
    worker?.terminalResource?.releaseState !== 'released' ||
    worker?.worker?.residualResources?.length
  )
    return hold('worker_release_unverified', actions);
  const remaining = await ports.processes(target.path).catch(() => ({ read: false }));
  if (!remaining.read || remaining.count !== 0) return hold('unproven_process_parentage', actions);
  const quiet = await ports.terminals(target.path).catch(() => null);
  if (
    quiet?.truncated !== false ||
    quiet?.hostScope?.omittedHostIds?.length ||
    quiet?.totalCount !== 0 ||
    quiet?.terminals?.length !== 0
  )
    return hold('terminal_release_unverified', actions);
  tree = await ports.tree(target).catch(() => null);
  const beforeRemoval = ports.current ? await ports.current(target).catch(() => null) : target;
  if (
    !sameTarget(target, beforeRemoval) ||
    decide(target, worker, tree).state !== 'ready' ||
    !ownedPath(root, target.path)
  )
    return hold('worktree_changed', actions);
  try {
    await ports.remove(target);
    actions.push('worktree_removed');
  } catch {
    return hold('worktree_remove_failed', actions);
  }
  const after = await ports.tree(target).catch(() => null);
  if (after?.registered !== false) return hold('worktree_remove_unverified', actions);
  const folder = ports.folder(target.path);
  if (folder === 'empty') {
    try {
      await ports.rmdir(target.path);
      actions.push('folder_removed');
    } catch {
      return hold('leftover_removal_failed', actions);
    }
  } else if (folder !== 'absent') return hold('leftover_folder_has_files', actions);
  if (ports.folder(target.path) !== 'absent') return hold('leftover_removal_unverified', actions);
  return { state: 'clean', actions };
}

export async function collect({ settings, state, log, signal, docket }, options = {}) {
  const root = options.root ?? process.env.DOCKET_SYNC_WORKTREE_ROOT;
  const targets = Array.isArray(settings.targets) ? settings.targets : [];
  if (settings.more || targets.length > 500)
    throw Object.assign(new Error('Cleanup inventory overflow'), { code: 'cleanup_overflow' });
  const offset = (state?.offset ?? 0) % Math.max(1, targets.length);
  const chosen = [...targets.slice(offset), ...targets.slice(0, offset)].slice(0, 10);
  const records = [];
  for (const target of chosen) {
    if (signal?.aborted) break;
    const targetSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)].filter(Boolean));
    const ports = options.ports ?? hostPorts(orcaExecutable(), targetSignal);
    if (!options.ports && docket)
      ports.current = async (target) => {
        const latest = await docket.get('/api/sync/resource-cleanup', { signal: targetSignal });
        return latest?.settings?.targets?.find((row) => row.run_id === target.run_id) ?? null;
      };
    const result = await cleanup(target, ports, root).catch(() => hold('unknown_host_state'));
    if (result.reason === 'retention_pending') continue;
    records.push({
      key: target.run_id,
      dispatch_id: target.dispatch_id,
      item_id: target.item_id,
      observed_at: new Date().toISOString(),
      ...result,
    });
  }
  log?.('resource_cleanup', {
    checked: records.length,
    triage: records.filter((r) => r.state === 'triage').length,
  });
  return {
    records,
    state: { offset: targets.length ? (offset + chosen.length) % targets.length : 0 },
  };
}

export default { name, intervalMs, batchSize, independent, enabled, collect };
