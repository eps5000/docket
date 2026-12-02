/** Deterministic cleanup of settled Docket work. Host actions stay here. */
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { orcaExecutable } from './orca-presence.mjs';
import { verifiedCustody, suspectProcesses } from './orca-audit.mjs';
import { findGit, gitEnv } from '../lib/git.mjs';

export const name = 'resource-cleanup';
export const intervalMs = 3 * 60_000;
export const batchSize = 10;
export const independent = true;
export const enabled = (settings) => settings?.enabled === true;
const RUN = /^run_[A-Za-z0-9_-]{1,96}$/;
const DISPATCH = /^ctx_[A-Za-z0-9_-]{1,96}$/;
const SHA = /^[0-9a-f]{40}$/i;
const ARTIFACTS = new Set([
  'node_modules',
  '.turbo',
  '.cache',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
]);
const CACHE = /\.(?:json|gz|bin|pack|log|txt|html|css|js|map|info|xml)$/i;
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
const normalizedPath = (path) => {
  const value = path?.replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? value?.toLowerCase() : value;
};
const pathEntry = (path) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
};
const extraResources = (target, worker) =>
  (worker?.worker?.residualResources ?? []).filter(
    (r) =>
      !(r.kind === 'worktree' && r.id === worker?.projection?.workspace?.id) &&
      !(
        r.kind === 'terminal' &&
        r.role === 'agent' &&
        r.id === worker?.terminalResource?.terminalHandle
      ),
  );

function observedResources(target, seen, result) {
  const path = target.path || '(missing worktree path)';
  const processes = seen.processes?.read
    ? seen.processes.count === 0
      ? [{ kind: 'process', name: path, state: 'absent' }]
      : seen.processes.items?.length === seen.processes.count
        ? seen.processes.items.map((p) => ({
            kind: 'process',
            name: path,
            state: 'unknown',
            pid: p.pid,
            started_at: p.started_at,
          }))
        : [{ kind: 'process', name: path, state: 'unknown' }]
    : [{ kind: 'process', name: path, state: 'unknown' }];
  return [
    {
      kind: 'worker',
      name: target.dispatch_id ?? '(unknown dispatch)',
      state: seen.worker
        ? seen.worker.terminalResource?.releaseState === 'released'
          ? 'released'
          : 'present'
        : 'unknown',
    },
    ...processes,
    {
      kind: 'worktree',
      name: path,
      state:
        seen.tree?.registered === true
          ? 'present'
          : seen.tree?.registered === false
            ? 'absent'
            : 'unknown',
    },
    {
      kind: 'folder',
      name: path,
      state: seen.folder === 'absent' ? 'absent' : seen.folder ? 'present' : 'unknown',
    },
    ...(seen.artifactDirs ?? []).slice(0, 6).map((name) => ({
      kind: 'folder',
      name: join(path, name),
      state: result.actions?.includes('artifacts_removed')
        ? 'absent'
        : result.reason === 'artifact_removal_failed'
          ? 'unknown'
          : 'present',
    })),
  ];
}

/** No relative path, link, root itself, or escape may be removed. */
export function ownedPath(root, path) {
  if (!root || !path || !isAbsolute(root) || !isAbsolute(path)) return false;
  const base = resolve(root);
  const target = resolve(path);
  const inside = relative(base, target);
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return false;
  const entry = pathEntry(target);
  if (entry?.isSymbolicLink()) return false;
  if (!plainPath(base) || !plainPath(entry ? target : dirname(target))) return false;
  return true;
}

/** A link-bearing tree is held; no deletion pass may remove even the link. */
export function removeTreeNoFollow(base, root) {
  if (!ownedPath(root, base)) throw new Error('artifact_path');
  const entry = pathEntry(base);
  if (!entry?.isDirectory() || entry.isSymbolicLink()) throw new Error('artifact_link');
  const scan = (current) => {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error('link_bearing_held');
    if (!stat.isDirectory()) {
      if (!stat.isFile()) throw new Error('artifact_special_file');
      return;
    }
    for (const name of readdirSync(current)) {
      if (name === '.git') throw new Error('artifact_git');
      scan(join(current, name));
    }
  };
  scan(base);
  const removePlain = (current) => {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error('link_bearing_held');
    if (stat.isDirectory()) {
      for (const name of readdirSync(current)) removePlain(join(current, name));
      rmdirSync(current);
    } else if (stat.isFile()) unlinkSync(current);
    else throw new Error('artifact_special_file');
  };
  removePlain(base);
  if (pathEntry(base)) throw new Error('artifact_removal_unverified');
}

function containsLink(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return true;
  return stat.isDirectory() && readdirSync(path).some((name) => containsLink(join(path, name)));
}

const artifactHold = (error, actions = []) =>
  hold(
    error?.message === 'link_bearing_held' ? 'link_bearing_held' : 'artifact_removal_failed',
    actions,
  );

function plainPath(path) {
  if (path.length > 1024 || /[\x00-\x1f\x7f]/.test(path)) return false;
  const absolute = resolve(path);
  let current = parse(absolute).root;
  try {
    for (const part of absolute.slice(current.length).split(sep).filter(Boolean)) {
      current = resolve(current, part);
      if (lstatSync(current).isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The run ended before worktree removal; that time is a conservative artifact cutoff. */
function artifactProof(base, kind, endedAt, root) {
  const cutoff = Date.parse(endedAt);
  if (!Number.isFinite(cutoff) || cutoff > Date.now()) return false;
  if (
    kind === 'node_modules' &&
    !existsSync(join(base, '.modules.yaml')) &&
    !existsSync(join(base, '.package-lock.json'))
  )
    return false;
  let count = 0;
  const packageFile = (file) => {
    const relativeName = relative(base, file).replaceAll('\\', '/');
    if (['.modules.yaml', '.package-lock.json', '.pnpm/lock.yaml'].includes(relativeName))
      return true;
    if (relativeName.startsWith('.bin/')) return /\.(?:cmd|ps1)$/i.test(file);
    for (let dir = dirname(file); dir !== base && dir.startsWith(base + sep); dir = dirname(dir))
      if (existsSync(join(dir, 'package.json'))) return true;
    return false;
  };
  const walk = (path) => {
    const within = relative(resolve(root), resolve(path));
    if (
      ++count > 100_000 ||
      !within ||
      within === '..' ||
      within.startsWith(`..${sep}`) ||
      isAbsolute(within) ||
      path.split(/[\\/]/).some((p) => p.toLowerCase() === '.git')
    )
      return false;
    const stat = lstatSync(path);
    if (stat.mtimeMs > cutoff) return false;
    if (stat.isSymbolicLink()) {
      const resolved = realpathSync(path);
      const inside = relative(base, resolved);
      return (
        !!inside &&
        inside !== '..' &&
        !inside.startsWith(`..${sep}`) &&
        !isAbsolute(inside) &&
        !resolved.split(/[\\/]/).some((p) => p.toLowerCase() === '.git') &&
        ownedPath(root, resolved)
      );
    }
    if (stat.isDirectory()) return readdirSync(path).every((name) => walk(join(path, name)));
    if (!stat.isFile()) return false;
    if (kind === 'node_modules') return packageFile(path);
    return CACHE.test(path) || /^[a-f0-9]{16,64}$/i.test(path.split(sep).at(-1) ?? '');
  };
  try {
    return walk(base);
  } catch {
    return false;
  }
}

/** A registered, clean and entirely merged checkout is the only removal candidate. */
export function decide(target, worker, tree) {
  if (!RUN.test(target?.run_id ?? '') || !DISPATCH.test(target?.dispatch_id ?? ''))
    return hold('unknown_identity');
  if (!['done', 'canceled'].includes(target.state)) return hold('ticket_not_eligible');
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
    async workers() {
      const rows = [];
      const cursors = new Set();
      let cursor;
      for (let page = 0; page < 50; page += 1) {
        const result = await orca([
          'orchestration',
          'worker-list',
          '--limit',
          '100',
          ...(cursor ? ['--cursor', cursor] : []),
        ]);
        if (
          result?.scope?.source !== 'all' ||
          !Array.isArray(result.workers) ||
          result.workers.length > 100
        )
          throw new Error('worker_inventory_unknown');
        const warnings = result.warnings ? [result.warnings].flat() : [];
        if (
          warnings.some(
            (warning) =>
              !result.nextCursor ||
              result.workers.length !== 100 ||
              !/^Showing 100 of [1-9]\d* Dispatches, newest first; more are on later pages\. Follow page\.nextCursor with --cursor\.$/.test(
                warning,
              ),
          )
        )
          throw new Error('worker_inventory_warning');
        if (result.workers.some((w) => !w || !DISPATCH.test(w.dispatchId ?? '')))
          throw new Error('worker_inventory_malformed');
        rows.push(...result.workers);
        if (!result.nextCursor) return rows;
        if (cursors.has(result.nextCursor)) throw new Error('worker_inventory_cursor');
        cursors.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      throw new Error('worker_inventory_overflow');
    },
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
      const ignoredFiles = ignored.split('\0').filter(Boolean);
      const artifactDirs = [...new Set(ignoredFiles.map((p) => p.split(/[\\/]/)[0]))];
      const artifactOnly =
        artifactDirs.every((dir) => ARTIFACTS.has(dir)) &&
        (
          await Promise.all(
            artifactDirs.map((dir) => git(target.path, ['ls-files', '--cached', '--', dir])),
          )
        ).every((tracked) => tracked.length === 0);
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
          (artifactOnly ? 0 : ignoredFiles.length),
        artifactDirs: artifactOnly ? artifactDirs : [],
        unpushed: Number.isInteger(unpushed) && unpushed >= 0 ? unpushed : null,
        merged,
      };
    },
    remove: (target) => git(target.repo_path, ['worktree', 'remove', target.path]),
    folder: (path) => {
      const stat = pathEntry(path);
      if (!stat) return 'absent';
      if (!stat.isDirectory() || stat.isSymbolicLink()) return 'unsafe';
      return readdirSync(path).length === 0 ? 'empty' : 'nonempty';
    },
    artifactDirs: (path) => {
      if (!existsSync(path) || !lstatSync(path).isDirectory()) return null;
      const names = readdirSync(path);
      return names.every(
        (name) =>
          ARTIFACTS.has(name) &&
          lstatSync(join(path, name)).isDirectory() &&
          !lstatSync(join(path, name)).isSymbolicLink(),
      )
        ? names
        : null;
    },
    async removeArtifacts(path, names, root, registered, endedAt) {
      for (const name of names) {
        if (!ARTIFACTS.has(name) || !ownedPath(root, join(path, name)))
          throw new Error('artifact_path');
        if (registered) {
          if ((await git(path, ['status', '--porcelain=v1', '--untracked-files=all'])).length)
            throw new Error('artifact_dirty');
          const ignored = await git(path, [
            'ls-files',
            '--others',
            '--ignored',
            '--exclude-standard',
            '-z',
          ]);
          if (
            ignored
              .split('\0')
              .filter(Boolean)
              .some((p) => !names.includes(p.split(/[\\/]/)[0]))
          )
            throw new Error('artifact_unknown');
        } else if (readdirSync(path).some((entry) => !names.includes(entry))) {
          throw new Error('artifact_unknown');
        }
        const candidate = join(path, name);
        const stat = lstatSync(candidate);
        if (stat.isSymbolicLink() || containsLink(candidate)) throw new Error('link_bearing_held');
        if (!stat.isDirectory()) throw new Error('artifact_link');
        if (!artifactProof(candidate, name, endedAt, root))
          throw new Error('artifact_unknown_content');
        if (registered && (await git(path, ['ls-files', '--cached', '--', name])).length)
          throw new Error('tracked_artifact');
        removeTreeNoFollow(candidate, root);
      }
    },
    rmdir: (path) => rmdirSync(path),
  };
}

/** Every action is preceded and followed by exact identity reads. Fail closed. */
export async function cleanup(target, ports, root) {
  if (target?.path && pathEntry(target.path)?.isSymbolicLink()) return hold('link_bearing_held');
  if (
    !ownedPath(root, target?.path) ||
    !ownedPath(root, target?.repo_path) ||
    resolve(target.path).replaceAll('\\', '/').toLowerCase() ===
      resolve(target.repo_path).replaceAll('\\', '/').toLowerCase()
  )
    return hold('outside_worktree_root');
  if (pathEntry(target.path)?.isDirectory() && containsLink(target.path))
    return hold('link_bearing_held');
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
      extraResources(target, worker).length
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
    let folder = ports.folder(target.path);
    const actions = [];
    if (folder === 'nonempty') {
      if (containsLink(target.path)) return hold('link_bearing_held');
      const names = ports.artifactDirs?.(target.path);
      if (!names?.length) return hold('leftover_folder_has_files');
      try {
        await ports.removeArtifacts(target.path, names, root, false, target.run_ended_at);
        actions.push('artifacts_removed');
      } catch (error) {
        return artifactHold(error);
      }
      folder = ports.folder(target.path);
    }
    if (folder === 'empty') {
      try {
        await ports.rmdir(target.path);
        actions.push('folder_removed');
      } catch {
        return hold('leftover_removal_failed', actions);
      }
      if (ports.folder(target.path) !== 'absent')
        return hold('leftover_removal_unverified', actions);
    } else if (folder !== 'absent') return hold('leftover_folder_has_files', actions);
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
  if (candidate.count > 0 && extraResources(target, worker).length === 0)
    return hold('unproven_process_parentage');
  const reread = await ports.worker(target.dispatch_id).catch(() => null);
  const current = ports.current ? await ports.current(target).catch(() => null) : target;
  if (!sameTarget(target, current) || !reread || decide(target, reread, tree).state !== 'ready')
    return hold('custody_changed');
  // A scheduled pass cannot guarantee the coordinator no-send window required
  // before worker-stop fences a Dispatch. Keep supervised descendants for triage.
  if (extraResources(target, reread).length > 0) return hold('descendant_stop_needs_custody');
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
    extraResources(target, worker).length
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
  if (tree.artifactDirs?.length) {
    try {
      await ports.removeArtifacts(target.path, tree.artifactDirs, root, true, target.run_ended_at);
      actions.push('artifacts_removed');
      tree = await ports.tree(target);
      if (decide(target, worker, tree).state !== 'ready' || tree.artifactDirs?.length)
        return hold('artifact_removal_unverified', actions);
    } catch (error) {
      return artifactHold(error, actions);
    }
  }
  try {
    await ports.remove(target);
    actions.push('worktree_removed');
  } catch {
    return hold('worktree_remove_failed', actions);
  }
  const after = await ports.tree(target).catch(() => null);
  if (after?.registered !== false) return hold('worktree_remove_unverified', actions);
  let folder = ports.folder(target.path);
  if (folder === 'nonempty') {
    if (containsLink(target.path)) return hold('link_bearing_held', actions);
    const names = ports.artifactDirs?.(target.path);
    if (!names?.length) return hold('leftover_folder_has_files', actions);
    try {
      await ports.removeArtifacts(target.path, names, root, false, target.run_ended_at);
      actions.push('artifacts_removed');
    } catch (error) {
      return artifactHold(error, actions);
    }
    folder = ports.folder(target.path);
  }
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

/** Retire only the missing folder of a legacy target, preserving other holds. */
export async function retireLegacyAbsent(target, ports, root) {
  if (target.repo_path || !ownedPath(root, target.path)) return hold('resource_identity_unknown');
  if (ports.folder(target.path) !== 'absent') return hold('resource_identity_unknown');
  if (target.dispatch_id) {
    const worker = await ports.worker(target.dispatch_id).catch(() => null);
    if (
      worker?.dispatch?.id !== target.dispatch_id ||
      worker?.terminalResource?.ownerDispatchId !== target.dispatch_id
    )
      return hold('unknown_host_state');
  }
  await ports.processes(target.path, true).catch(() => ({ read: false }));
  const current = ports.current ? await ports.current(target).catch(() => null) : target;
  if (!sameTarget(target, current) || ports.folder(target.path) !== 'absent')
    return hold('custody_changed');
  return hold('legacy_absent_retired', ['folder_absent']);
}

export async function collect({ settings, state, log, signal, docket }, options = {}) {
  const root = options.root ?? process.env.DOCKET_SYNC_WORKTREE_ROOT;
  const targets = Array.isArray(settings.targets) ? settings.targets : [];
  if (settings.more || targets.length > 500)
    throw Object.assign(new Error('Cleanup inventory overflow'), { code: 'cleanup_overflow' });
  const offset = (state?.offset ?? 0) % Math.max(1, targets.length);
  const chosen = [...targets.slice(offset), ...targets.slice(0, offset)].slice(0, 10);
  let workers;
  if (chosen.some((t) => !t.dispatch_id && t.path)) {
    try {
      workers = await (options.ports ?? hostPorts(orcaExecutable(), signal)).workers();
    } catch {
      workers = null;
    }
  }
  const records = [];
  for (const original of chosen) {
    if (signal?.aborted) break;
    const targetSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)].filter(Boolean));
    const ports = { ...(options.ports ?? hostPorts(orcaExecutable(), targetSignal)) };
    const seen = {};
    for (const method of ['worker', 'tree', 'processes']) {
      const read = ports[method];
      if (read)
        ports[method] = async (...args) => {
          const value = await read(...args);
          seen[method] = value;
          return value;
        };
    }
    for (const method of ['folder', 'artifactDirs']) {
      const read = ports[method];
      if (read)
        ports[method] = (...args) => {
          const value = read(...args);
          seen[method] = value;
          return value;
        };
    }
    const matches =
      !original.dispatch_id && workers
        ? workers.filter(
            (w) =>
              w.host === 'local' &&
              normalizedPath(w.workspace?.split('::').slice(1).join('::')) ===
                normalizedPath(original.path),
          )
        : [];
    const target =
      original.dispatch_id || matches.length !== 1
        ? original
        : { ...original, dispatch_id: matches[0].dispatchId };
    const readCurrent = ports.current;
    if (docket || readCurrent)
      ports.current = async () => {
        const row = docket
          ? (
              await docket.get('/api/sync/resource-cleanup', { signal: targetSignal })
            )?.settings?.targets?.find((row) => row.run_id === original.run_id)
          : await readCurrent(original);
        return sameTarget(original, row) ? { ...row, dispatch_id: target.dispatch_id } : null;
      };
    const result =
      !original.path || !original.closed_at
        ? hold('resource_identity_unknown')
        : !original.repo_path
          ? !original.dispatch_id && !workers
            ? hold('worker_inventory_unknown')
            : !original.dispatch_id && matches.length > 1
              ? hold('dispatch_ambiguous')
              : await retireLegacyAbsent(target, ports, root)
          : !original.dispatch_id && !workers
            ? hold('worker_inventory_unknown')
            : !original.dispatch_id && matches.length !== 1
              ? hold(matches.length ? 'dispatch_ambiguous' : 'dispatch_no_match')
              : await cleanup(target, ports, root).catch(() => hold('unknown_host_state'));
    if (result.reason === 'retention_pending') continue;
    records.push({
      key: original.run_id,
      dispatch_id: target.dispatch_id,
      item_id: original.item_id,
      observed_at: options.observedAt?.() ?? new Date().toISOString(),
      resolution: original.dispatch_id
        ? 'recorded'
        : matches.length === 1
          ? 'workspace_unique'
          : matches.length
            ? 'ambiguous'
            : 'none',
      ...(!original.dispatch_id
        ? {
            candidates: matches.slice(0, 5).map((w) => w.dispatchId),
            candidate_count: matches.length,
          }
        : {}),
      ...result,
      resources: observedResources(target, seen, result),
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
