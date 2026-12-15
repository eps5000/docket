import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { supersededReviewCopy } from './review-chain.js';

type Source = { source_hr_item_id: string; source_item_id: string; source_state: string };

function actionableSources<T extends Source>(db: Db, rows: T[]): T[] {
  return rows.filter(
    (row) =>
      !supersededReviewCopy(db, {
        id: row.source_hr_item_id,
        item_id: row.source_item_id,
        state: row.source_state,
      }),
  );
}

/** A destination cannot disappear while it is the named home of moved review work. */
export function assertReviewDestinationCanClose(
  db: Db,
  itemId: string,
  action: 'cancel' | 'archive',
): void {
  const rows = db.sqlite
    .prepare(
      `SELECT t.source_hr_item_id, t.source_item_id, source.state AS source_state
    FROM review_item_transfers t JOIN hr_items h ON h.id = t.destination_hr_item_id
      JOIN hr_items source ON source.id = t.source_hr_item_id
    WHERE t.destination_item_id = ? AND h.state != 'approved'
      AND NOT (h.state = 'deferred' AND
        (h.follow_up_item_id IS NOT NULL OR EXISTS
          (SELECT 1 FROM review_item_transfers onward WHERE onward.source_hr_item_id = h.id)))
    UNION
    SELECT h.id AS source_hr_item_id, h.item_id AS source_item_id, h.state AS source_state
    FROM hr_items h WHERE h.follow_up_item_id = ? AND h.state = 'deferred'
      AND NOT EXISTS (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id)
      AND NOT EXISTS (
        SELECT 1 FROM items home WHERE home.id = h.follow_up_item_id
          AND json_extract(home.from_review, '$.hr_item_id') = h.id
          AND NOT EXISTS (SELECT 1 FROM hr_items copy
            WHERE copy.item_id = home.id AND copy.state IN ('declared', 'ready'))
      )
    ORDER BY source_item_id, source_hr_item_id`,
    )
    .all(itemId, itemId) as Source[];
  if (rows.length === 0) return;
  const active = actionableSources(db, rows);
  if (active.length === 0)
    throw new ToolError(
      'conflict',
      `${itemId} has only superseded review sources. Repair the review links before you ${action} it.`,
    );
  throw new ToolError(
    'conflict',
    `Move the review work from ${active.map((row) => `${row.source_item_id}/${row.source_hr_item_id}`).join(', ')} to a new home before you ${action} ${itemId}. The source stays closed.`,
    { details: { review_items: active.map((row) => row.source_hr_item_id) } },
  );
}

/** A destination review item cannot disappear while it carries another item's move. */
export function assertReviewDestinationHrCanRemove(db: Db, hrId: string): void {
  const rows = db.sqlite
    .prepare(
      `SELECT t.source_hr_item_id, t.source_item_id, source.state AS source_state, t.destination_item_id
       FROM review_item_transfers t JOIN hr_items source ON source.id = t.source_hr_item_id
       WHERE t.destination_hr_item_id = ? ORDER BY t.source_item_id, t.source_hr_item_id`,
    )
    .all(hrId) as (Source & { destination_item_id: string })[];
  if (rows.length === 0) return;
  const row = actionableSources(db, rows)[0];
  if (!row)
    throw new ToolError(
      'conflict',
      `${hrId} has only superseded review sources. Repair the review links before removing this item.`,
    );
  throw new ToolError(
    'conflict',
    `${hrId} on ${row.destination_item_id} carries moved review from ${row.source_item_id}/${row.source_hr_item_id}. Use Move to give the source review a new home before removing this item.`,
    { details: { source_item_id: row.source_item_id, source_hr_item_id: row.source_hr_item_id } },
  );
}
