/** Host cleanup admission, receipts and the Release resource gate (DKT-167). */
import type { ResourceCleanupRecord } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { hostRepoPath } from './host-worktrees.js';

export interface CleanupTarget {
  run_id: string;
  item_id: string;
  dispatch_id: string | null;
  state: 'done' | 'canceled';
  /** Whether a merged PR is linked; host safety is decided by the exact git tree. */
  merged: boolean;
  path: string;
  repo_path: string;
  main_branch: string;
  closed_at: string;
  run_ended_at: string;
}

const dispatchOf = (raw: string | null): string | null => {
  try {
    const value = JSON.parse(raw ?? '') as { dispatch_id?: unknown };
    return typeof value.dispatch_id === 'string' &&
      /^ctx_[A-Za-z0-9_-]{1,96}$/.test(value.dispatch_id)
      ? value.dispatch_id
      : null;
  } catch {
    return null;
  }
};

const pathOf = (raw: string | null): string | null => {
  try {
    const value = JSON.parse(raw ?? '') as { path?: unknown };
    return typeof value.path === 'string' ? value.path : null;
  } catch {
    return null;
  }
};

type Candidate = {
  run_id: string;
  item_id: string;
  orchestrator: string | null;
  workspace: string | null;
  repo_path: string | null;
  main_branch: string;
  state: 'done' | 'canceled';
  merged: number;
  closed_at: string | null;
  run_ended_at: string;
};

/** All settled ticket runs need observation, including canceled and document-only work. */
export function cleanupTargets(
  db: Db,
  config: Config,
  pendingOnly = false,
): { targets: CleanupTarget[]; more: boolean } {
  const rows = db.sqlite
    .prepare(
      `
    SELECT r.id AS run_id, r.item_id, r.orchestrator, r.workspace,
           r.last_signal_at AS run_ended_at, i.status AS state,
           COALESCE(i.closed_at, i.updated_at) AS closed_at,
           p.repo_path, p.main_branch,
           (EXISTS (SELECT 1 FROM artifacts a WHERE a.item_id = i.id
                    AND a.kind = 'pr' AND lower(a.state) = 'merged')
            OR EXISTS (SELECT 1 FROM github_pr_links l JOIN github_prs pr ON pr.id = l.pr_id
                       WHERE l.item_id = i.id AND l.kind = 'primary' AND pr.state = 'merged')) AS merged
    FROM runs r JOIN items i ON i.id = r.item_id
    JOIN projects p ON p.key = i.project_key
    WHERE i.status IN ('done', 'canceled')
      AND r.state IN ('finished', 'failed', 'interrupted')
      AND (r.orchestrator IS NOT NULL OR r.workspace IS NOT NULL)
    ORDER BY r.id LIMIT 5001`,
    )
    .all() as Candidate[];
  const completed = pendingOnly ? cleanupDetail(db).rows : {};
  const targets: CleanupTarget[] = [];
  for (const row of rows) {
    const prior = completed[row.run_id];
    if (prior?.state === 'clean') continue;
    const dispatch = dispatchOf(row.orchestrator);
    const identityResolved = dispatch
      ? prior?.resolution === 'recorded' && prior.dispatch_id === dispatch
      : (prior?.resolution === 'none' &&
          prior.dispatch_id === null &&
          prior.candidate_count === 0) ||
        (prior?.resolution === 'workspace_unique' &&
          !!prior.dispatch_id &&
          prior.candidate_count === 1);
    // A host-verified absent legacy folder no longer needs a cleanup pass.
    // Keep its resource receipt: retained workers and unknown processes must
    // still hold the Release resource gate, never be presented as released.
    if (
      !row.repo_path &&
      identityResolved &&
      prior?.state === 'triage' &&
      prior.reason === 'legacy_absent_retired' &&
      prior.resources?.some(
        (resource) =>
          resource.kind === 'folder' &&
          resource.state === 'absent' &&
          resource.name === pathOf(row.workspace),
      )
    )
      continue;
    const dispatch_id = dispatchOf(row.orchestrator);
    const path = pathOf(row.workspace);
    const repo_path = row.repo_path ? hostRepoPath(config, row.repo_path) : null;
    targets.push({
      run_id: row.run_id,
      item_id: row.item_id,
      dispatch_id,
      state: row.state,
      merged: !!row.merged,
      path: path ?? '',
      repo_path: repo_path ?? '',
      main_branch: row.main_branch,
      closed_at: row.closed_at ?? '',
      run_ended_at: row.run_ended_at,
    });
  }
  return { targets: targets.slice(0, 500), more: rows.length > 5000 || targets.length > 500 };
}

export interface CleanupDetail {
  rows: Record<string, ResourceCleanupRecord & { resources: CleanupResource[] }>;
}

export interface CleanupResource {
  kind: 'worker' | 'process' | 'worktree' | 'folder';
  name: string;
  state: 'released' | 'present' | 'absent' | 'unknown';
  pid?: number;
  started_at?: string;
  next: string;
}

export interface RemainingTicketResource extends CleanupResource {
  item_id: string;
  run_id: string;
}

/** A Release reads the host's last exact observations, not a guessed process or worker state. */
export function remainingTicketResources(db: Db, epic: string): RemainingTicketResource[] {
  const records = cleanupDetail(db).rows;
  const runs = db.sqlite
    .prepare(
      `SELECT r.id AS run_id, r.item_id, r.state, r.workspace, r.orchestrator
       FROM runs r JOIN items i ON i.id = r.item_id
       WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release')
       ORDER BY i.id, r.id`,
    )
    .all(epic) as {
    run_id: string;
    item_id: string;
    state: string;
    workspace: string | null;
    orchestrator: string | null;
  }[];
  const remaining: RemainingTicketResource[] = [];
  for (const run of runs) {
    const record = records[run.run_id];
    // An ended run with no recorded resource identity has nothing for the host to inspect.
    if (
      !record &&
      !run.workspace &&
      !run.orchestrator &&
      ['finished', 'failed', 'interrupted'].includes(run.state)
    )
      continue;
    const path = pathOf(run.workspace) ?? `(unknown worktree for ${run.run_id})`;
    const dispatch = dispatchOf(run.orchestrator) ?? `(unknown dispatch for ${run.run_id})`;
    const resources: CleanupResource[] =
      record?.item_id === run.item_id
        ? record.resources
        : [
            {
              kind: 'worker',
              name: dispatch,
              state: 'unknown',
              next: 'run resource-cleanup host sync; verify exact custody and release or triage',
            },
            {
              kind: 'process',
              name: path,
              state: 'unknown',
              next: 'run resource-cleanup host sync; prove parentage through DKT-175 and triage unknown candidates without stopping them',
            },
            {
              kind: 'worktree',
              name: path,
              state: 'unknown',
              next: 'run resource-cleanup host sync; verify clean pushed merged state, then remove without force',
            },
            {
              kind: 'folder',
              name: path,
              state: 'unknown',
              next: 'run resource-cleanup host sync; classify contents and remove inside the configured root',
            },
          ];
    for (const resource of resources) {
      if (resource.state === 'released' || resource.state === 'absent') continue;
      remaining.push({ item_id: run.item_id, run_id: run.run_id, ...resource });
    }
  }
  return remaining;
}

/** Store explicit resource names and next actions for producer triage and DKT-169. */
export function cleanupResources(
  _target: CleanupTarget,
  record: ResourceCleanupRecord,
): CleanupResource[] {
  return record.resources.map((resource) => ({
    ...resource,
    next:
      resource.state === 'absent' || resource.state === 'released'
        ? 'verified clear'
        : resource.kind === 'worker'
          ? `verify exact custody and release, or triage dispatch candidates${record.candidates?.length ? ` ${record.candidates.join(', ')}` : ''}`
          : resource.kind === 'process'
            ? 'prove parentage through DKT-175; triage unknown candidates without stopping them'
            : resource.kind === 'worktree'
              ? 'verify clean pushed merged state, then remove without force'
              : 'classify artifact contents and remove inside the configured root',
  }));
}

export function cleanupDetail(db: Db): CleanupDetail {
  const row = db.sqlite
    .prepare("SELECT detail FROM sync_sources WHERE name = 'resource-cleanup'")
    .get() as { detail: string | null } | undefined;
  try {
    const value = JSON.parse(row?.detail ?? '') as CleanupDetail;
    return value?.rows && typeof value.rows === 'object' ? value : { rows: {} };
  } catch {
    return { rows: {} };
  }
}

export function currentCleanupRecord(
  record: ResourceCleanupRecord,
  targets: ReadonlyMap<string, Pick<CleanupTarget, 'item_id' | 'dispatch_id' | 'path'>>,
  now: string,
): boolean {
  const target = targets.get(record.key);
  const age = Date.parse(now) - Date.parse(record.observed_at);
  const path = target?.path || '(missing worktree path)';
  const worker = record.resources.find((r) => r.kind === 'worker');
  const processes = record.resources.filter((r) => r.kind === 'process');
  const worktree = record.resources.find((r) => r.kind === 'worktree');
  const folders = record.resources.filter((r) => r.kind === 'folder');
  return (
    !!target &&
    target.item_id === record.item_id &&
    (target.dispatch_id === record.dispatch_id ||
      (target.dispatch_id === null &&
        record.resolution === 'workspace_unique' &&
        /^ctx_[A-Za-z0-9_-]{1,96}$/.test(record.dispatch_id ?? '')) ||
      (target.dispatch_id === null && record.state === 'triage' && record.dispatch_id === null)) &&
    age >= -5_000 &&
    age <= 5 * 60_000 &&
    worker?.name === (record.dispatch_id ?? '(unknown dispatch)') &&
    processes.length > 0 &&
    processes.every(
      (r) => r.name === path && (r.pid === undefined) === (r.started_at === undefined),
    ) &&
    worktree?.name === path &&
    folders.length > 0 &&
    folders.every(
      (r) =>
        r.name === path ||
        r.name.replaceAll('\\', '/').startsWith(`${path.replaceAll('\\', '/')}/`),
    ) &&
    (record.state !== 'clean' ||
      (worker.state === 'released' &&
        processes.every((r) => r.state === 'absent') &&
        worktree.state === 'absent' &&
        folders.every((r) => r.state === 'absent'))) &&
    (record.state !== 'clean' || (record.actions !== undefined && !record.reason)) &&
    (record.state !== 'triage' || !!record.reason)
  );
}
