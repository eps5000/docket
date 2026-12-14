import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';

/** A destination cannot disappear while it is the named home of moved review work. */
export function assertReviewDestinationCanClose(
  db: Db,
  itemId: string,
  action: 'cancel' | 'archive',
): void {
  const rows = db.sqlite
    .prepare(
      `SELECT source_hr_item_id, source_item_id
    FROM review_item_transfers WHERE destination_item_id = ?
    ORDER BY source_item_id, source_hr_item_id`,
    )
    .all(itemId) as { source_hr_item_id: string; source_item_id: string }[];
  if (rows.length === 0) return;
  throw new ToolError(
    'conflict',
    `Move the review work from ${rows.map((row) => `${row.source_item_id}/${row.source_hr_item_id}`).join(', ')} to a new home before you ${action} ${itemId}. The source stays closed.`,
    { details: { review_items: rows.map((row) => row.source_hr_item_id) } },
  );
}
