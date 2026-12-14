import type { Db } from '../../db/client.js';

/** The last completed, nonarchived Build ticket is the release review boundary. */
export function lastBuildCloses(db: Db, epicIds: readonly string[]): Map<string, string> {
  if (epicIds.length === 0) return new Map();
  const marks = epicIds.map(() => '?').join(',');
  const rows = db.sqlite
    .prepare(
      `SELECT epic_id, max(coalesce(closed_at, updated_at)) AS at FROM items
     WHERE epic_id IN (${marks}) AND type NOT IN ('Epic', 'Release')
       AND status = 'done' AND archived_at IS NULL
     GROUP BY epic_id`,
    )
    .all(...epicIds) as { epic_id: string; at: string }[];
  return new Map(rows.map(({ epic_id, at }) => [epic_id, at]));
}

export function lastBuildClose(db: Db, epicId: string): string | null {
  return lastBuildCloses(db, [epicId]).get(epicId) ?? null;
}
