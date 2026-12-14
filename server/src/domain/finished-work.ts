import type { Db } from '../db/client.js';
import { runningDocketRevision, DOCKET_REPO } from './production-pending.js';

/** Passive Update context. This never contributes an owner action or a close gate. */
export function finishedWork(db: Db, version: string) {
  const running = runningDocketRevision(db, version);
  const rows = db.sqlite
    .prepare(
      `WITH finished AS (
         SELECT i.id, i.title, i.project_key AS project, i.closed_at,
           row_number() OVER (PARTITION BY i.project_key ORDER BY i.closed_at DESC, i.id DESC) AS position,
           count(*) OVER (PARTITION BY i.project_key) AS total
         FROM items i JOIN projects p ON p.key = i.project_key
         LEFT JOIN project_git g ON g.project_key = i.project_key
         WHERE i.status = 'done' AND i.archived_at IS NULL AND p.deleted_at IS NULL
           AND (coalesce(lower(g.github_repo), '') <> ? OR (? IS NOT NULL AND EXISTS (
             SELECT 1 FROM github_pr_links l JOIN github_prs pr ON pr.id = l.pr_id
             WHERE l.item_id = i.id AND l.kind = 'primary' AND lower(pr.repo) = ?
               AND pr.state = 'merged' AND pr.merged_at IS NOT NULL
               AND julianday(pr.merged_at) > julianday(?)
           )))
       )
       SELECT id, title, project, total FROM finished WHERE position <= 5
       ORDER BY project, position`,
    )
    .all(DOCKET_REPO, running.merged_at, DOCKET_REPO, running.merged_at) as {
    id: string;
    title: string;
    project: string;
    total: number;
  }[];
  const groups = new Map<
    string,
    { project: string; total: number; items: { id: string; title: string }[] }
  >();
  for (const row of rows) {
    const group = groups.get(row.project) ?? { project: row.project, total: row.total, items: [] };
    group.items.push({ id: row.id, title: row.title });
    groups.set(row.project, group);
  }
  return [...groups.values()];
}
