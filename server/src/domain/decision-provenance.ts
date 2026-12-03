import type { Db } from '../db/client.js';

/** Count only recorded build-link writes, including their Undo, as metadata version bumps. */
export function buildLinkVersionBumps(db: Db, decisionId: string, afterSeq = 0): number {
  const row = db.sqlite
    .prepare(
      `SELECT count(*) AS n FROM events link
       WHERE link.type = 'decision.build_linked' AND link.seq > ?
         AND (
           (CASE WHEN json_valid(link.data) THEN json_extract(link.data, '$.decision_id') END) = ?
           OR EXISTS (
             SELECT 1 FROM events original
             WHERE original.mutation_id =
               (CASE WHEN json_valid(link.data) THEN json_extract(link.data, '$.undo_of') END)
               AND original.type = 'decision.build_linked'
               AND (CASE WHEN json_valid(original.data)
                 THEN json_extract(original.data, '$.decision_id') END) = ?
           )
         )`,
    )
    .get(afterSeq, decisionId, decisionId) as { n: number };
  return row.n;
}
