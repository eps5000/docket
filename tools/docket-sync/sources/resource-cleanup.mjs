/** Deterministic cleanup of settled Docket work. Host actions stay here. */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { orcaExecutable } from './orca-presence.mjs';
import { verifiedCustody, suspectProcesses } from './orca-audit.mjs';
import { findGit, gitEnv } from '../lib/git.mjs';
import { dockerCall, RequestLedger } from './resource-register.mjs';
import {
  probeProcess,
  probeListener,
  probeFolder,
  processBootToken,
  processIncarnationToken,
} from '../lib/inspectors.mjs';

export const name = 'resource-cleanup';
export const intervalMs = 3 * 60_000;
export const batchSize = 10;
export const independent = true;
export const enabled = (settings) => settings?.enabled === true;
const ORCA_COMMAND_TIMEOUT_MS = 15_000;
// The observed 37-page host inventory takes 28-40 s. Four seconds per page
// gives it a separate 148 s budget, below the source's 3-minute cadence.
const WORKER_INVENTORY_PAGE_BUDGET_MS = 4_000;
// Above 50,000 reported Dispatches, hold rather than spend over 33 minutes
// or keep an unbounded inventory in memory. Never infer absence from a prefix.
const WORKER_INVENTORY_MAX_PAGES = 500;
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
const canonicalPath = (path) => {
  if (typeof path !== 'string' || !path) return null;
  const slashed = path.replaceAll('\\', '/');
  const unc = /^\/\/([^/]+)\/([^/]+)(?:\/|$)/.exec(slashed);
  if (
    !isAbsolute(slashed) ||
    (slashed.startsWith('//') &&
      (!unc || [unc[1], unc[2]].some((part) => ['.', '..'].includes(part)))) ||
    (process.platform === 'win32' && !/^[A-Za-z]:\//.test(slashed) && !unc)
  )
    return null;
  const absolute = resolve(slashed);
  if (!isAbsolute(absolute)) return null;
  const trimmed = absolute.replaceAll('\\', '/').replace(/\/+$/, '');
  const value = !trimmed ? '/' : /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed;
  return process.platform === 'win32' ? value.toLowerCase() : value;
};
const normalizedPath = (path) => {
  const value = path?.replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? value?.toLowerCase() : value;
};
const inventoryPath = (id) => {
  const separator = typeof id === 'string' ? id.indexOf('::') : -1;
  if (separator <= 0) return null;
  return canonicalPath(id.slice(separator + 2));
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
      state: seen.workerAbsent
        ? 'absent'
        : seen.worker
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
      state:
        seen.folder === 'absent'
          ? 'absent'
          : seen.folder || ['link_bearing_held', 'nonempty_held'].includes(result.reason)
            ? 'present'
            : 'unknown',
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

/** Only an empty, link-free folder may be removed, with non-recursive rmdir. */
export function removeTreeNoFollow(base, root) {
  if (pathEntry(base)?.isSymbolicLink()) throw new Error('link_bearing_held');
  if (!ownedPath(root, base)) throw new Error('artifact_path');
  const entry = pathEntry(base);
  if (!entry?.isDirectory()) throw new Error('artifact_path');
  if (containsLink(base)) throw new Error('link_bearing_held');
  if (readdirSync(base).length) throw new Error('nonempty_held');
  rmdirSync(base);
  if (pathEntry(base)) throw new Error('artifact_removal_unverified');
}

function containsLink(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return true;
  return stat.isDirectory() && readdirSync(path).some((name) => containsLink(join(path, name)));
}

const artifactHold = (error, actions = []) =>
  hold(
    ['link_bearing_held', 'nonempty_held'].includes(error?.message)
      ? error.message
      : 'artifact_removal_failed',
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

function run(exe, args, { cwd, env, signal, allowFailure = false } = {}) {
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
        timeout: ORCA_COMMAND_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => (error && !allowFailure ? reject(error) : resolve(stdout)),
    ),
  );
}

const orcaEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^ORCA_/i.test(key)));

export function hostPorts(exe = orcaExecutable(), signal, execute = run, gitExe = findGit()) {
  const orca = async (args, commandSignal = signal) => {
    if (!exe) throw new Error('orca_unavailable');
    const result = JSON.parse(
      await execute(exe, [...args, '--json'], {
        env: orcaEnv(),
        signal: commandSignal,
        allowFailure: true,
      }),
    );
    if (result?.ok !== true)
      throw Object.assign(new Error('orca_unavailable'), { code: result?.error?.code });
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
      let expectedPages = 1;
      let inventorySignal = signal;
      for (let page = 0; page < expectedPages; page += 1) {
        const result = await orca(
          [
            'orchestration',
            'worker-list',
            '--limit',
            '100',
            ...(cursor ? ['--cursor', cursor] : []),
          ],
          inventorySignal,
        );
        if (
          result?.scope?.source !== 'all' ||
          !Array.isArray(result.workers) ||
          result.workers.length > 100
        )
          throw new Error('worker_inventory_unknown');
        const warnings = result.warnings ? [result.warnings].flat() : [];
        const totals = warnings.map((warning) =>
          /^Showing 100 of ([1-9]\d*) Dispatches, newest first; more are on later pages\. Follow page\.nextCursor with --cursor\.$/.exec(
            warning,
          ),
        );
        if (
          warnings.some(
            (_, index) => !result.nextCursor || result.workers.length !== 100 || !totals[index],
          )
        )
          throw new Error('worker_inventory_warning');
        if (result.workers.some((w) => !w || !DISPATCH.test(w.dispatchId ?? '')))
          throw new Error('worker_inventory_malformed');
        rows.push(...result.workers);
        if (!result.nextCursor) return rows;
        if (page === 0) {
          if (totals.length !== 1) throw new Error('worker_inventory_warning');
          const total = Number(totals[0][1]);
          expectedPages = Math.ceil(total / 100);
          const budget = expectedPages * WORKER_INVENTORY_PAGE_BUDGET_MS;
          if (
            !Number.isSafeInteger(total) ||
            expectedPages < 2 ||
            expectedPages > WORKER_INVENTORY_MAX_PAGES ||
            budget > 2_147_483_647
          )
            throw new Error('worker_inventory_overflow');
          inventorySignal = AbortSignal.any([signal, AbortSignal.timeout(budget)].filter(Boolean));
        }
        if (page + 1 >= expectedPages) throw new Error('worker_inventory_overflow');
        if (cursors.has(result.nextCursor)) throw new Error('worker_inventory_cursor');
        cursors.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      throw new Error('worker_inventory_overflow');
    },
    worker: (id) => orca(['orchestration', 'worker-show', '--dispatch', id, '--full']),
    worktreeIdentity: (instance) =>
      orca([
        'worktree',
        'show',
        '--environment',
        'local',
        '--worktree',
        `identity:wt2:local:${instance}`,
      ]),
    release: (id) => orca(['orchestration', 'worker-release', '--dispatch', id, '--full']),
    async terminals(path) {
      try {
        return await orca(['terminal', 'list', '--worktree', `path:${path}`, '--limit', '50']);
      } catch (error) {
        if (error?.code !== 'selector_not_found') throw error;
      }
      // Orca cannot select a removed worktree. A complete host-wide inventory
      // can still prove that no terminal retains its exact path.
      const all = await orca(['terminal', 'list', '--limit', '1000']);
      if (
        all?.truncated !== false ||
        !Array.isArray(all?.terminals) ||
        all.totalCount !== all.terminals.length ||
        !all?.hostScope?.hostIds?.includes('local') ||
        !Array.isArray(all?.hostScope?.omittedHostIds) ||
        all.hostScope.omittedHostIds.length ||
        all.terminals.some((terminal) => {
          const idPath = inventoryPath(terminal?.worktreeId);
          return (
            !idPath ||
            (terminal.worktreePath != null &&
              terminal.worktreePath !== '' &&
              canonicalPath(terminal.worktreePath) !== idPath)
          );
        })
      )
        throw new Error('terminal_inventory_unknown');
      const matching = all.terminals.filter(
        (terminal) =>
          canonicalPath(terminal.worktreePath) === canonicalPath(path) ||
          inventoryPath(terminal.worktreeId) === canonicalPath(path),
      );
      return { ...all, terminals: matching, totalCount: matching.length };
    },
    agents: () => orca(['agent', 'list', '--state', 'working']),
    allAgents: () => orca(['agent', 'list']),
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
      const mainRef = `refs/remotes/origin/${target.main_branch}`;
      let merged = false;
      try {
        await git(target.path, ['merge-base', '--is-ancestor', 'HEAD', mainRef]);
        merged = true;
      } catch {
        /* Unique commits must be retained. */
      }
      const dirty =
        (status ? status.trimEnd().split(/\r?\n/).length : 0) +
        (artifactOnly ? 0 : ignoredFiles.length);
      if (unpushed === null && merged && dirty === 0) {
        try {
          await git(target.path, [
            'rev-parse',
            '--abbrev-ref',
            '--symbolic-full-name',
            '@{upstream}',
          ]);
        } catch {
          try {
            const reflog = (await git(target.path, ['reflog', 'show', '--format=%H', 'HEAD']))
              .trim()
              .split(/\r?\n/);
            // An oversized or incomplete proof stays held for triage.
            if (
              reflog.length > 0 &&
              reflog.length <= 500 &&
              reflog.includes(head) &&
              reflog.every((sha) => SHA.test(sha)) &&
              (
                await git(target.path, ['rev-list', '--count', ...reflog, '--not', mainRef])
              ).trim() === '0'
            )
              unpushed = 0;
          } catch {
            /* Unknown reflog or remote ref must hold. */
          }
        }
      }
      return {
        registered: true,
        is_main:
          row.includes('\nbranch refs/heads/' + target.main_branch + '\n') &&
          target.path.replaceAll('\\', '/').toLowerCase() ===
            target.repo_path.replaceAll('\\', '/').toLowerCase(),
        locked: /(?:^|\n)locked(?:\n|$)/.test(row),
        head,
        dirty,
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
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('artifact_link');
        if (!registered) {
          if (containsLink(candidate)) throw new Error('link_bearing_held');
          if (readdirSync(candidate).length) throw new Error('nonempty_held');
        }
        if (!artifactProof(candidate, name, endedAt, root))
          throw new Error('artifact_unknown_content');
        if (registered && (await git(path, ['ls-files', '--cached', '--', name])).length)
          throw new Error('tracked_artifact');
        if (registered) {
          rmSync(candidate, { recursive: true, force: false });
          if (existsSync(candidate)) throw new Error('artifact_removal_unverified');
        } else removeTreeNoFollow(candidate, root);
      }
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
      return hold('nonempty_held');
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
    return hold('nonempty_held', actions);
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

/** Historical claims never authorize a stop. A complete read-only absence proof
 * may clear their close gate without assigning ownership to a path match. */
async function settledLegacyWorker(summary, path, ports) {
  if (summary.host !== 'local') return false;
  if (['succeeded', 'failed'].includes(summary.state) && summary.terminalState === 'released')
    return true;
  if (!DISPATCH.test(summary.dispatchId ?? '') || !ports.worker) return false;
  const exact = await ports.worker(summary.dispatchId).catch(() => null);
  if (
    exact?.dispatch?.id !== summary.dispatchId ||
    exact?.worker?.dispatchId !== summary.dispatchId ||
    exact?.projection?.dispatchId !== summary.dispatchId ||
    exact?.dispatch?.hostScope?.kind !== 'local' ||
    exact?.projection?.host?.kind !== 'local' ||
    inventoryPath(exact?.worker?.worktreeId) !== canonicalPath(path) ||
    inventoryPath(exact?.projection?.workspace?.id) !== canonicalPath(path) ||
    !Array.isArray(exact?.worker?.residualResources)
  )
    return false;
  if (summary.state === 'stopped' && summary.terminalState === 'released')
    return (
      exact.dispatch.status === 'failed' &&
      exact.worker.state === 'stopped' &&
      exact.projection.outcome === 'failed' &&
      exact.terminalResource?.releaseState === 'released' &&
      exact.worker.residualResources.length === 0
    );
  return (
    ['succeeded', 'failed'].includes(summary.state) &&
    summary.terminalState == null &&
    exact.worker.state === summary.state &&
    ['completed', 'failed'].includes(exact.dispatch.status) &&
    ['succeeded', 'failed'].includes(exact.projection.outcome) &&
    exact.terminal === null &&
    exact.terminalResource === null &&
    exact.worker.residualResources.every(
      (resource) => resource.kind === 'terminal' && resource.role === 'agent',
    )
  );
}

export async function observeLegacyAbsent(target, ports, root) {
  const seen = {};
  const report = (result) => ({ result, seen });
  if (!ownedPath(root, target?.path) || !target.closed_at || !target.run_ended_at)
    return report(hold('legacy_identity_unproven'));
  const current = ports.current ? await ports.current(target).catch(() => null) : target;
  if (!sameTarget(target, current)) return report(hold('legacy_target_changed'));
  seen.folder = ports.folder(target.path);
  if (seen.folder !== 'absent') return report(hold('legacy_folder_not_absent'));
  seen.tree = { registered: false };
  if (target.repo_path) {
    if (!ownedPath(root, target.repo_path)) return report(hold('legacy_repo_unproven'));
    seen.tree = await ports.tree(target).catch(() => null);
    if (seen.tree?.registered !== false) return report(hold('legacy_worktree_unproven'));
  }
  if (target.dispatch_id) {
    seen.worker = await ports.worker(target.dispatch_id).catch(() => null);
    if (
      !verifiedCustody(target, seen.worker) ||
      !['completed', 'failed'].includes(seen.worker?.dispatch?.status) ||
      !['succeeded', 'failed'].includes(seen.worker?.projection?.outcome) ||
      !['succeeded', 'failed'].includes(seen.worker?.worker?.state) ||
      seen.worker?.terminalResource?.releaseState !== 'released' ||
      !Array.isArray(seen.worker?.worker?.residualResources) ||
      extraResources(target, seen.worker).length
    )
      return report(hold('legacy_worker_unsettled'));
  } else {
    const workers = await ports.workers().catch(() => null);
    if (!workers) return report(hold('legacy_worker_inventory_unknown'));
    const matching = workers.filter(
      (worker) => inventoryPath(worker.workspace) === canonicalPath(target.path),
    );
    if (
      !(
        await Promise.all(matching.map((worker) => settledLegacyWorker(worker, target.path, ports)))
      ).every(Boolean)
    )
      return report(hold('legacy_worker_unsettled'));
    seen.workerAbsent = true;
  }
  seen.processes = await ports.processes(target.path, true).catch(() => ({ read: false }));
  if (!seen.processes?.read || seen.processes.count !== 0)
    return report(hold('legacy_process_unproven'));
  const terminals = await ports.terminals(target.path).catch(() => null);
  if (
    terminals?.truncated !== false ||
    terminals?.hostScope?.omittedHostIds?.length ||
    terminals?.totalCount !== 0 ||
    terminals?.terminals?.length !== 0
  )
    return report(hold('legacy_terminal_unproven'));
  const agents = await ports.allAgents().catch(() => null);
  if (
    agents?.truncated !== false ||
    !agents?.hostScope?.hostIds?.includes('local') ||
    !Array.isArray(agents?.hostScope?.omittedHostIds) ||
    agents.hostScope.omittedHostIds.length ||
    !Array.isArray(agents?.agents) ||
    agents.agents.some((agent) => !inventoryPath(agent?.worktreeId)) ||
    agents.agents.some((agent) => inventoryPath(agent.worktreeId) === canonicalPath(target.path))
  )
    return report(hold('legacy_agent_unproven'));
  const after = ports.current ? await ports.current(target).catch(() => null) : target;
  if (!sameTarget(target, after) || ports.folder(target.path) !== 'absent')
    return report(hold('legacy_target_changed'));
  return report({ state: 'clean', actions: ['worktree_absent', 'folder_absent'] });
}

const sameRegisterRow = (expected, actual) =>
  !!actual &&
  ['id', 'item_id', 'run_id', 'kind', 'request_key', 'host_id', 'dispatch_id'].every(
    (key) => expected[key] === actual[key],
  ) &&
  JSON.stringify(expected.identity) === JSON.stringify(actual.identity) &&
  actual.custody === 'exact' &&
  !actual.pending_transfer_key;

async function registeredRows(docket, runId, signal) {
  if (!docket?.hostList) return null;
  const rows = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ run_id: runId, limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const result = await docket.hostList(query, { signal });
    if (!Array.isArray(result?.rows) || result.rows.length > 100) return null;
    rows.push(...result.rows);
    if (!result.next_cursor) return rows;
    if (result.next_cursor === cursor) return null;
    cursor = result.next_cursor;
  }
  return null;
}

const sameHeldTarget = (before, after) =>
  !!after &&
  [
    'resource_id',
    'item_id',
    'run_id',
    'kind',
    'request_key',
    'host_id',
    'state',
    'custody',
    'hold_at',
    'pending_transfer_key',
  ].every((key) => before[key] === after[key]) &&
  JSON.stringify(before.identity) === JSON.stringify(after.identity);

/** Read-only, kind-specific absence. Changed incarnations stay held. */
export async function inspectHeldAbsence(target, rows, ports, root, options = {}) {
  const identity = target.identity;
  if (!identity || identity.kind !== target.kind || identity.host !== target.host_id)
    return 'unknown';
  if (target.kind === 'port') {
    const processRow = rows.find(
      (row) =>
        row.kind === 'process' &&
        row.item_id === target.item_id &&
        row.run_id === target.run_id &&
        row.identity?.kind === 'process' &&
        row.identity.host === identity.host &&
        row.identity.boot === identity.boot &&
        processIncarnationToken(identity.boot, row.identity.pid, row.identity.created_at) ===
          identity.process,
    );
    if (!processRow || identity.protocol !== 'tcp' || identity.address !== '127.0.0.1')
      return 'unknown';
    const seen = await (options.probeListener ?? probeListener)(
      identity.port,
      processRow.identity.pid,
    );
    return seen.state === 'gone' ? 'absent' : seen.state === 'live' ? 'present' : 'unknown';
  }
  if (target.kind === 'process') {
    if (
      rows.some(
        (row) =>
          row.kind === 'port' &&
          row.item_id === target.item_id &&
          row.run_id === target.run_id &&
          !['released', 'failed'].includes(row.state),
      )
    )
      return 'unknown';
    const seen = await (options.probeProcess ?? probeProcess)(identity.pid);
    if (seen.state === 'gone') return 'absent';
    if (seen.state !== 'live') return 'unknown';
    return processBootToken(seen.value.boot) === identity.boot &&
      seen.value.created_at === identity.created_at
      ? 'present'
      : 'unknown';
  }
  if (target.kind === 'temp_dir') {
    if (
      identity.root !== 'e2e_host_git' ||
      !identity.root_id ||
      !identity.nonce.startsWith(`fixture_${target.request_key}_`)
    )
      return 'unknown';
    const seen = await (options.probeFolder ?? probeFolder)(target.request_key);
    if (seen.root_id !== identity.root_id) return 'unknown';
    if (seen.state === 'gone') return 'absent';
    return seen.state === 'live' &&
      seen.value.nonce === identity.nonce &&
      seen.value.file_id === identity.file_id
      ? 'present'
      : 'unknown';
  }
  if (target.kind === 'container') {
    const docker = options.docker ?? dockerCall;
    const engine = await docker(['info', '--format', '{{.ID}}']);
    if (`eng_${createHash('sha256').update(engine).digest('hex').slice(0, 32)}` !== identity.engine)
      return 'unknown';
    const found = (
      await docker([
        'ps',
        '-a',
        '--no-trunc',
        '--filter',
        `id=${identity.container_id}`,
        '--format',
        '{{.ID}}',
      ])
    )
      .split(/\r?\n/)
      .filter(Boolean);
    if (found.length === 0) return 'absent';
    return found.length === 1 && found[0] === identity.container_id ? 'present' : 'unknown';
  }
  if (target.kind === 'worker') {
    if (
      identity.dispatch !== target.dispatch_id ||
      !root ||
      identity.repo.root !== identity.worktree.root
    )
      return 'unknown';
    const path = join(root, identity.worktree.relative_path);
    if (!ownedPath(root, path)) return 'unknown';
    const worker = await ports.worker(identity.dispatch);
    const workspace = worker?.projection?.workspace?.id;
    return ['succeeded', 'failed'].includes(worker?.worker?.state) &&
      ['succeeded', 'failed'].includes(worker?.projection?.outcome) &&
      worker?.dispatch?.runId === identity.orca_run &&
      worker?.dispatch?.taskId === identity.orca_task &&
      worker?.worker?.dispatchId === identity.dispatch &&
      workspace?.startsWith(`${identity.repo.repo_id}::`) &&
      normalizedPath(workspace.slice(identity.repo.repo_id.length + 2)) === normalizedPath(path) &&
      worker?.terminalResource?.releaseState === 'released' &&
      Array.isArray(worker?.worker?.residualResources) &&
      worker.worker.residualResources.length === 0
      ? 'absent'
      : 'unknown';
  }
  if (target.kind === 'worktree') {
    if (!root || identity.repo.root !== identity.worktree.root) return 'unknown';
    const path = join(root, identity.worktree.relative_path);
    const repoPath = join(root, identity.repo.relative_path);
    if (
      !ownedPath(root, path) ||
      !ownedPath(root, repoPath) ||
      normalizedPath(path) === normalizedPath(repoPath)
    )
      return 'unknown';
    const worker = rows.find(
      (row) =>
        row.kind === 'worker' &&
        row.item_id === target.item_id &&
        row.run_id === target.run_id &&
        row.identity?.workspace_instance === identity.instance &&
        row.identity?.repo?.repo_id === identity.repo.repo_id &&
        row.identity?.host === identity.host &&
        JSON.stringify(row.identity?.worktree) === JSON.stringify(identity.worktree),
    );
    if (!worker || !['released', 'failed'].includes(worker.state)) return 'unknown';
    const tree = await ports.tree({ ...target, path, repo_path: repoPath });
    const folder = ports.folder(path);
    return tree?.registered === false && folder === 'absent'
      ? 'absent'
      : tree?.registered === true || folder === 'nonempty'
        ? 'present'
        : 'unknown';
  }
  return 'unknown';
}

/** Held rows are only inspected. No host stop, remove, or release method is called. */
export async function settleHeld(target, ports, root, docket, signal, options = {}) {
  if (
    target.state !== 'unknown' ||
    target.custody !== 'held' ||
    target.pending_transfer_key ||
    target.host_id !== 'local' ||
    !docket?.hostSettle ||
    !docket?.hostList ||
    !docket?.get
  )
    return hold('register_custody_unproven');
  const reread = async () => {
    const current = (
      await docket.get('/api/sync/resource-cleanup', { signal })
    )?.settings?.register_targets?.find((row) => row.resource_id === target.resource_id);
    const rows = await registeredRows(docket, target.run_id, signal);
    const row = rows?.find((entry) => entry.id === target.resource_id);
    return sameHeldTarget(target, current) &&
      row &&
      sameHeldTarget(
        { ...target, resource_id: target.resource_id },
        { ...row, resource_id: row.id, hold_at: row.updated_at },
      ) &&
      current.ticket_state === 'done' &&
      !row.pending_transfer_key
      ? rows
      : null;
  };
  try {
    let rows = await reread();
    if (!rows) return hold('register_or_host_changed');
    let proof;
    if (target.identity) {
      const result = await inspectHeldAbsence(target, rows, ports, root, options);
      if (result !== 'absent')
        return hold(result === 'present' ? 'resource_still_present' : 'absence_unproven');
      proof = { result: 'absent', identity: target.identity };
    } else {
      const home =
        options.ledgerHome ??
        process.env.DOCKET_E2E_REGISTER_HOME ??
        join(process.env.LOCALAPPDATA ?? tmpdir(), 'docket-e2e-register');
      if (!home) return hold('ledger_unavailable');
      const ledger = options.ledger ?? new RequestLedger(home);
      const entry = await ledger.read(target.request_key);
      if (
        !entry ||
        entry.phase === 'action_started' ||
        entry.resource_id !== target.resource_id ||
        entry.item_id !== target.item_id ||
        entry.run_id !== target.run_id ||
        entry.kind !== target.kind ||
        entry.host_id !== target.host_id
      )
        return hold('never_created_unproven');
      proof = { result: 'never_created', ledger: 'action_not_started' };
    }
    rows = await reread();
    if (!rows) return hold('register_or_host_changed');
    const settled = await docket.hostSettle(
      target.resource_id,
      {
        request_key: target.request_key,
        observed_at: options.observedAt?.() ?? new Date().toISOString(),
        proof,
      },
      { signal },
    );
    return settled?.state === (proof.result === 'absent' ? 'released' : 'failed')
      ? { state: 'clean', actions: [proof.result === 'absent' ? 'host_released' : 'never_created'] }
      : hold('settlement_unverified');
  } catch {
    return hold('host_recheck_unavailable');
  }
}

/** Exact register pair plus fresh Orca incarnation is the admission authority.
 * Other kinds remain held until a kind-specific host proof and stop path exists. */
export async function pruneRegistered(target, siblings, ports, root, docket, signal) {
  const identity = target.identity;
  if (
    target.state !== 'active' ||
    target.custody !== 'exact' ||
    !identity ||
    target.pending_transfer_key ||
    identity.kind !== target.kind ||
    identity.host !== target.host_id ||
    target.host_id !== 'local'
  )
    return hold('register_custody_unproven');
  if (target.kind !== 'worktree') return hold('kind_host_pruner_unavailable');
  if (!docket?.hostRelease || !docket?.hostList || !docket?.get)
    return hold('host_capability_unavailable');
  const worker = siblings.find(
    (r) =>
      r.kind === 'worker' &&
      r.run_id === target.run_id &&
      r.item_id === target.item_id &&
      r.identity?.kind === 'worker' &&
      r.identity.workspace_instance === identity.instance &&
      r.identity.dispatch === r.dispatch_id &&
      r.identity.host === identity.host &&
      JSON.stringify(r.identity.repo) === JSON.stringify(identity.repo) &&
      JSON.stringify(r.identity.worktree) === JSON.stringify(identity.worktree),
  );
  if (
    !worker ||
    !['active', 'released'].includes(worker.state) ||
    worker.custody !== 'exact' ||
    worker.pending_transfer_key
  )
    return hold('worker_custody_unproven');
  if (
    identity.repo.root !== identity.worktree.root ||
    worker.identity.host !== worker.host_id ||
    typeof root !== 'string' ||
    !/^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(
      identity.worktree.relative_path,
    )
  )
    return hold('register_custody_unproven');
  const path = join(root, identity.worktree.relative_path);
  const repo_path = join(root, identity.repo.relative_path);
  if (
    !ownedPath(root, path) ||
    !ownedPath(root, repo_path) ||
    normalizedPath(path) === normalizedPath(repo_path)
  )
    return hold('outside_worktree_root');
  const legacyTarget = {
    run_id: target.run_id,
    item_id: target.item_id,
    dispatch_id: worker.dispatch_id,
    state: target.ticket_state,
    merged: true,
    path,
    repo_path,
    main_branch: target.main_branch,
    closed_at: target.closed_at,
    run_ended_at: target.run_ended_at,
  };
  const readPair = async () => {
    const currentTargets = (await docket?.get?.('/api/sync/resource-cleanup', { signal }))?.settings
      ?.register_targets;
    const freshTarget = currentTargets?.find((r) => r.resource_id === target.resource_id);
    if (
      !freshTarget ||
      !['done', 'canceled'].includes(freshTarget.ticket_state) ||
      [
        'resource_id',
        'item_id',
        'run_id',
        'ticket_state',
        'kind',
        'state',
        'custody',
        'host_id',
        'request_key',
        'closed_at',
        'run_ended_at',
        'main_branch',
      ].some((key) => freshTarget[key] !== target[key]) ||
      JSON.stringify(freshTarget.identity) !== JSON.stringify(target.identity)
    )
      return false;
    const rows = await registeredRows(docket, target.run_id, signal);
    if (!rows) return false;
    const currentTree = rows.find((r) => r.id === target.resource_id);
    const currentWorker = rows.find((r) => r.id === worker.resource_id);
    if (
      !sameRegisterRow({ ...target, id: target.resource_id }, currentTree) ||
      !sameRegisterRow({ ...worker, id: worker.resource_id }, currentWorker) ||
      currentTree.state !== 'active' ||
      !['active', 'released'].includes(currentWorker.state)
    )
      return false;
    const liveWorker = await ports.worker(worker.dispatch_id);
    const workspace = liveWorker?.projection?.workspace?.id;
    if (
      liveWorker?.dispatch?.runId !== worker.identity.orca_run ||
      liveWorker?.dispatch?.taskId !== worker.identity.orca_task ||
      liveWorker?.projection?.runId !== worker.identity.orca_run ||
      liveWorker?.projection?.taskId !== worker.identity.orca_task ||
      liveWorker?.worker?.dispatchId !== worker.identity.dispatch ||
      !workspace?.startsWith(`${identity.repo.repo_id}::`) ||
      normalizedPath(workspace.slice(identity.repo.repo_id.length + 2)) !== normalizedPath(path) ||
      !verifiedCustody(legacyTarget, liveWorker)
    )
      return false;
    const tree = await ports.tree(legacyTarget);
    if (tree?.registered === true) {
      const seen = await ports.worktreeIdentity(identity.instance);
      const exact = seen?.worktree ?? seen;
      if (
        exact?.identity?.instanceId !== identity.instance ||
        exact?.repoId !== identity.repo.repo_id ||
        exact?.hostId !== identity.host ||
        normalizedPath(exact?.path) !== normalizedPath(path)
      )
        return false;
    } else if (tree?.registered !== false || !['absent', 'empty'].includes(ports.folder(path))) {
      return false;
    }
    return true;
  };
  let attempted = false;
  let mutationActions = [];
  const holdUnknown = async (reason, actions = []) => {
    if (!docket?.hostOutcome) return hold('host_capability_unavailable', actions);
    try {
      for (const row of [target, worker]) {
        const fresh = (await registeredRows(docket, target.run_id, signal))?.find(
          (r) => r.id === row.resource_id,
        );
        if (fresh?.state === 'released') continue;
        if (!sameRegisterRow({ ...row, id: row.resource_id }, fresh) || fresh.state !== 'active')
          return hold('register_hold_unverified', actions);
        const held = await docket.hostOutcome(
          row.resource_id,
          { request_key: row.request_key, outcome: 'unknown' },
          { signal },
        );
        if (held?.state !== 'unknown' || held?.custody !== 'held')
          return hold('register_hold_unverified', actions);
      }
      return hold(reason, actions);
    } catch {
      return hold('register_hold_unverified', actions);
    }
  };
  try {
    if (!(await readPair())) return hold('register_or_host_changed');
    const guardedPorts = {
      ...ports,
      current: async () => ((await readPair()) ? legacyTarget : null),
    };
    for (const method of ['release', 'removeArtifacts', 'remove', 'rmdir']) {
      if (typeof ports[method] === 'function')
        guardedPorts[method] = async (...args) => {
          attempted = true;
          return ports[method](...args);
        };
    }
    const result = await cleanup(legacyTarget, guardedPorts, root);
    mutationActions = result.actions ?? [];
    if (result.state !== 'clean')
      return attempted ? holdUnknown(result.reason, mutationActions) : result;
    if (!(await readPair()))
      return attempted
        ? holdUnknown('register_or_host_changed', mutationActions)
        : hold('register_or_host_changed', mutationActions);
    for (const row of [worker, target]) {
      const fresh = (await registeredRows(docket, target.run_id, signal))?.find(
        (r) => r.id === row.resource_id,
      );
      if (!sameRegisterRow({ ...row, id: row.resource_id }, fresh))
        return holdUnknown('register_or_host_changed', mutationActions);
      if (fresh.state === 'released') continue;
      attempted = true;
      const released = await docket
        .hostRelease(row.resource_id, { request_key: row.request_key }, { signal })
        .catch(() => null);
      if (released?.state !== 'released')
        return holdUnknown('register_release_unverified', mutationActions);
    }
    return { state: 'clean', actions: result.actions };
  } catch (error) {
    if (attempted) return holdUnknown('unknown_host_state', mutationActions);
    return hold(
      [
        'host_capability_absent',
        'host_capability_unreadable',
        'host_capability_invalid',
        'needs_local_trust',
      ].includes(error?.code)
        ? 'host_capability_unavailable'
        : 'unknown_host_state',
    );
  }
}

export async function collect({ settings, state, log, signal, docket }, options = {}) {
  const root = options.root ?? process.env.DOCKET_SYNC_WORKTREE_ROOT;
  const legacy = Array.isArray(settings.targets) ? settings.targets : [];
  const registered = Array.isArray(settings.register_targets) ? settings.register_targets : [];
  // Legacy more signals another page. Register custody still needs a complete inventory.
  if (settings.register_more || legacy.length > 500 || registered.length > 500)
    throw Object.assign(new Error('Cleanup inventory overflow'), { code: 'cleanup_overflow' });
  const targets = [
    ...registered.map((target) => ({ registered: true, target })),
    ...legacy.map((target) => ({ registered: false, target })),
  ];
  const offset = (state?.offset ?? 0) % Math.max(1, targets.length);
  const chosen = [...targets.slice(offset), ...targets.slice(0, offset)].slice(0, 10);
  const makePorts = options.makePorts ?? ((portSignal) => hostPorts(orcaExecutable(), portSignal));
  let workerInventory;
  if (
    !options.ports &&
    chosen.some(({ registered, target }) => !registered && !target.dispatch_id)
  ) {
    // Fetch before starting any target's 20 s clock. workers() derives its own
    // deadline from Orca's total and holds on an incomplete inventory.
    workerInventory = makePorts(signal)
      .workers()
      .catch(() => null);
    await workerInventory;
  }
  const records = [];
  for (const { registered: isRegistered, target } of chosen) {
    if (signal?.aborted) break;
    const targetSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)].filter(Boolean));
    if (isRegistered) {
      if (
        target.kind === 'worker' &&
        target.custody === 'exact' &&
        target.state === 'active' &&
        !target.pending_transfer_key &&
        registered.some(
          (r) =>
            r.kind === 'worktree' &&
            r.run_id === target.run_id &&
            r.state === 'active' &&
            r.custody === 'exact' &&
            !r.pending_transfer_key,
        )
      )
        continue;
      const ports = options.ports ?? makePorts(targetSignal);
      const result =
        target.state === 'unknown' && target.custody === 'held'
          ? await settleHeld(target, ports, root, docket, targetSignal, options)
          : target.kind === 'worktree'
            ? await pruneRegistered(target, registered, ports, root, docket, targetSignal)
            : target.custody !== 'exact' || target.state !== 'active'
              ? hold('register_custody_unproven')
              : hold('kind_host_pruner_unavailable');
      if (result.reason === 'retention_pending') continue;
      // The register's failed transition is the durable receipt. Sync's
      // historical clean-row shape only describes host-released resources.
      if (result.actions?.includes('never_created')) continue;
      records.push({
        key: target.resource_id,
        item_id: target.item_id,
        run_id: target.run_id,
        kind: target.kind,
        observed_at: options.observedAt?.() ?? new Date().toISOString(),
        state: result.state,
        ...(result.state === 'clean' ? { action: 'host_released' } : { reason: result.reason }),
      });
    } else {
      // A path match never grants cleanup authority. A complete fresh absence
      // read may only clear the historical close gate; it cannot mutate a host.
      const originalPorts = options.ports ?? makePorts(targetSignal);
      const ports = {
        ...originalPorts,
        workers: () => (workerInventory ??= originalPorts.workers()),
        current: async () =>
          docket?.get
            ? (
                await docket.get('/api/sync/resource-cleanup', { signal: targetSignal })
              )?.settings?.targets?.find((row) => row.run_id === target.run_id)
            : originalPorts.current
              ? originalPorts.current(target)
              : target,
      };
      let { result, seen } = await observeLegacyAbsent(target, ports, root).catch(() => ({
        result: hold('legacy_host_read_unknown'),
        seen: {},
      }));
      if (result.state === 'clean') {
        const proof = await (
          docket?.hostList
            ? docket.hostList(new URLSearchParams({ limit: '1' }), { signal: targetSignal })
            : Promise.resolve(null)
        ).catch(() => null);
        if (!Array.isArray(proof?.rows)) result = hold('host_capability_unavailable');
      }
      records.push({
        key: target.run_id,
        dispatch_id: target.dispatch_id,
        item_id: target.item_id,
        observed_at: options.observedAt?.() ?? new Date().toISOString(),
        resolution: target.dispatch_id ? 'recorded' : 'none',
        ...(!target.dispatch_id ? { candidates: [], candidate_count: 0 } : {}),
        ...result,
        resources: observedResources(target, seen, result),
      });
    }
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
