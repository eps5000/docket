import type { Db } from '../../db/client.js';

interface Boundary {
  at: string | null;
  has_hr: boolean;
  no_undecided: boolean;
  review_history: boolean;
}

/** One indexed lookup defines the last completed, nonarchived Build ticket for all readers. */
export function lastBuildBoundaries(db: Db, epicIds: readonly string[]): Map<string, Boundary> {
  if (epicIds.length === 0) return new Map();
  const values = epicIds.map(() => '(?)').join(',');
  const rows = db.sqlite
    .prepare(
      `WITH target(id) AS (VALUES ${values})
       SELECT target.id,
         (SELECT max(coalesce(closed_at, updated_at)) FROM items
          WHERE epic_id = target.id AND type NOT IN ('Epic', 'Release')
            AND status = 'done' AND archived_at IS NULL) AS at,
         EXISTS(SELECT 1 FROM hr_items WHERE item_id = target.id) AS has_hr,
         NOT EXISTS(SELECT 1 FROM hr_items WHERE item_id = target.id
           AND state IN ('declared', 'ready')) AS no_undecided,
         EXISTS(SELECT 1 FROM events WHERE item_id = target.id
           AND type = 'item.status_changed'
           AND (json_extract(data, '$.status.old') = 'review'
             OR json_extract(data, '$.status.new') = 'review')) AS review_history
       FROM target`,
    )
    .all(...epicIds) as {
    id: string;
    at: string | null;
    has_hr: number;
    no_undecided: number;
    review_history: number;
  }[];
  return new Map(
    rows.map(({ id, at, has_hr, no_undecided, review_history }) => [
      id,
      {
        at,
        has_hr: !!has_hr,
        no_undecided: !!no_undecided,
        review_history: !!review_history,
      },
    ]),
  );
}

export function lastBuildCloses(db: Db, epicIds: readonly string[]): Map<string, string> {
  const closes = new Map<string, string>();
  for (const [id, boundary] of lastBuildBoundaries(db, epicIds))
    if (boundary.at !== null) closes.set(id, boundary.at);
  return closes;
}

export function lastBuildClose(db: Db, epicId: string): string | null {
  return lastBuildBoundaries(db, [epicId]).get(epicId)?.at ?? null;
}
