/** Host cleanup admission, receipts and the Release resource gate (DKT-167). */
import type { ResourceCleanupRecord } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { hostRepoPath } from './host-worktrees.js';

export interface CleanupTarget {
  run_id: string;
  item_id: string;
  dispatch_id: string | null;
  state: 'done';
  merged: true;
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
  closed_at: string | null;
  run_ended_at: string;
};

/** Docket chooses only Done tickets with a merged PR; the host rechecks every action. */
export function cleanupTargets(
  db: Db,
  config: Config,
  pendingOnly = false,
): { targets: CleanupTarget[]; more: boolean } {
  const rows = db.sqlite
    .prepare(
      `
    SELECT r.id AS run_id, r.item_id, r.orchestrator, r.workspace,
           r.updated_at AS run_ended_at, i.closed_at, p.repo_path, p.main_branch
    FROM runs r JOIN items i ON i.id = r.item_id
    JOIN projects p ON p.key = i.project_key
    WHERE i.status = 'done' AND i.archived_at IS NULL
      AND r.state IN ('finished', 'failed', 'interrupted')
      AND (r.orchestrator IS NOT NULL OR r.workspace IS NOT NULL)
      AND (EXISTS (SELECT 1 FROM artifacts a WHERE a.item_id = i.id
                   AND a.kind = 'pr' AND lower(a.state) = 'merged')
           OR EXISTS (SELECT 1 FROM github_pr_links l JOIN github_prs pr ON pr.id = l.pr_id
                      WHERE l.item_id = i.id AND l.kind = 'primary' AND pr.state = 'merged'))
    ORDER BY r.id LIMIT 5001`,
    )
    .all() as Candidate[];
  const completed = pendingOnly ? cleanupDetail(db).rows : {};
  const targets: CleanupTarget[] = [];
  for (const row of rows) {
    if (completed[row.run_id]?.state === 'clean') continue;
    const dispatch_id = dispatchOf(row.orchestrator);
    const path = pathOf(row.workspace);
    const repo_path = row.repo_path ? hostRepoPath(config, row.repo_path) : null;
    targets.push({
      run_id: row.run_id,
      item_id: row.item_id,
      dispatch_id,
      state: 'done',
      merged: true,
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
  rows: Record<string, ResourceCleanupRecord & { resources?: CleanupResource[] }>;
}

export interface CleanupResource {
  kind: 'worker' | 'process' | 'worktree' | 'folder';
  name: string;
  next: string;
}

/** Store explicit resource names and next actions for producer triage and DKT-169. */
export function cleanupResources(
  target: CleanupTarget,
  record: ResourceCleanupRecord,
): CleanupResource[] {
  const path = target.path || '(missing worktree path)';
  const dispatch = record.dispatch_id ?? '(unknown dispatch)';
  const candidates = record.candidates?.length
    ? `; candidates ${record.candidates.join(', ')}${(record.candidate_count ?? 0) > record.candidates.length ? ` +${record.candidate_count! - record.candidates.length} more` : ''}`
    : '';
  const done = new Set(record.actions ?? []);
  const clean = record.state === 'clean';
  return [
    {
      kind: 'worker',
      name: `${dispatch}${candidates}`,
      next:
        clean || done.has('worker_released')
          ? 'released'
          : 'verify exact custody and release, or triage ambiguous dispatches',
    },
    {
      kind: 'process',
      name: path,
      next: clean
        ? 'verified absent'
        : record.reason === 'descendant_stop_needs_custody'
          ? 'establish a no-send window before stopping proven descendants'
          : 'verify parentage and triage any remaining process',
    },
    {
      kind: 'worktree',
      name: path,
      next:
        clean || done.has('worktree_removed')
          ? 'removed'
          : 'verify clean pushed merged state, then remove without force',
    },
    {
      kind: 'folder',
      name: path,
      next:
        clean || done.has('folder_removed')
          ? 'removed'
          : 'classify artifact-only contents and remove inside the root',
    },
  ];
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
  targets: ReadonlyMap<string, CleanupTarget>,
  now: string,
): boolean {
  const target = targets.get(record.key);
  const age = Date.parse(now) - Date.parse(record.observed_at);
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
    (record.state !== 'clean' || (record.actions !== undefined && !record.reason)) &&
    (record.state !== 'triage' || !!record.reason)
  );
}
