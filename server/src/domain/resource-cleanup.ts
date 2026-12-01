/** Host cleanup admission, receipts and the Release resource gate (DKT-167). */
import type { ResourceCleanupRecord } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { hostRepoPath } from './host-worktrees.js';

export interface CleanupTarget {
  run_id: string;
  item_id: string;
  dispatch_id: string;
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
    if (!dispatch_id || !path || !repo_path || !row.closed_at) continue;
    targets.push({
      run_id: row.run_id,
      item_id: row.item_id,
      dispatch_id,
      state: 'done',
      merged: true,
      path,
      repo_path,
      main_branch: row.main_branch,
      closed_at: row.closed_at,
      run_ended_at: row.run_ended_at,
    });
  }
  return { targets: targets.slice(0, 500), more: rows.length > 5000 || targets.length > 500 };
}

export interface CleanupDetail {
  rows: Record<string, ResourceCleanupRecord>;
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
    target.dispatch_id === record.dispatch_id &&
    age >= -5_000 &&
    age <= 5 * 60_000 &&
    (record.state !== 'clean' || (record.actions !== undefined && !record.reason)) &&
    (record.state !== 'triage' || !!record.reason)
  );
}

/** Each surviving resource gets an action for the producer in the gate refusal. */
export function remainingResources(db: Db, epic: string): string[] {
  const detail = cleanupDetail(db).rows;
  const rows = db.sqlite
    .prepare(
      `
    SELECT r.id AS run_id, r.item_id, r.orchestrator, r.workspace,
      r.resource_observation, i.status,
      (SELECT count(*) FROM run_resources rr WHERE rr.run_id = r.id AND rr.released_at IS NULL) AS unreleased,
      (EXISTS (SELECT 1 FROM artifacts a WHERE a.item_id = i.id AND a.kind = 'pr' AND lower(a.state) = 'merged')
       OR EXISTS (SELECT 1 FROM github_pr_links l JOIN github_prs pr ON pr.id = l.pr_id
                  WHERE l.item_id = i.id AND l.kind = 'primary' AND pr.state = 'merged')) AS merged
    FROM runs r JOIN items i ON i.id = r.item_id
    WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release')
    ORDER BY i.id, r.id`,
    )
    .all(epic) as (Candidate & {
    status: string;
    unreleased: number;
    merged: number;
    resource_observation: string | null;
  })[];
  const left: string[] = [];
  for (const row of rows) {
    if (row.unreleased > 0)
      left.push(
        `${row.item_id}: ${row.unreleased} declared resource(s) still held; verify and release them`,
      );
    if (!['done', 'canceled'].includes(row.status)) continue;
    if (!row.workspace && !row.orchestrator) continue;
    const receipt = detail[row.run_id];
    if (row.status !== 'done' || !row.merged) {
      left.push(
        `${row.item_id}: worker or worktree still recorded; finish the ticket and merge its PR, or triage`,
      );
    } else if (!dispatchOf(row.orchestrator) || !pathOf(row.workspace)) {
      left.push(`${row.item_id}: resource identity unknown; send a triage agent`);
    } else if (!receipt || receipt.state !== 'clean') {
      left.push(
        `${row.item_id}: ${receipt?.reason ?? 'cleanup pending'}; run resource cleanup or send a triage agent`,
      );
    } else if (row.resource_observation) {
      try {
        const audit = JSON.parse(row.resource_observation) as {
          observed_at?: string;
          terminal_state?: string;
          live_terminals?: number;
          suspected_processes?: number;
          worktree_status?: string;
        };
        if (
          Date.parse(audit.observed_at ?? '') > Date.parse(receipt.observed_at) &&
          (audit.terminal_state !== 'released' ||
            audit.live_terminals !== 0 ||
            audit.suspected_processes !== 0 ||
            audit.worktree_status !== 'missing')
        )
          left.push(
            `${row.item_id}: a newer host audit still sees resources; run cleanup or triage`,
          );
      } catch {
        left.push(`${row.item_id}: newer resource audit unreadable; send a triage agent`);
      }
    }
  }
  return left;
}
