/** A child can start only while its parent epic holds a lead claim. */
import type { Db } from '../db/client.js';
import { OPEN_STORED_SQL } from './model.js';

/** Ticket IDs whose parent epic has no open, needs-input or parked lead. */
export function unclaimedParentEpics(db: Db, ticketIds: readonly string[]): Map<string, string> {
  if (ticketIds.length === 0) return new Map();
  const rows = db.sqlite
    .prepare(
      `SELECT i.id AS ticket_id, e.id AS epic_id FROM items i
       JOIN items e ON e.id = i.epic_id
       WHERE i.id IN (SELECT value FROM json_each(?))
         AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.item_id = e.id AND r.is_lead = 1
           AND r.state IN ${OPEN_STORED_SQL})`,
    )
    .all(JSON.stringify(ticketIds)) as { ticket_id: string; epic_id: string }[];
  return new Map(rows.map((row) => [row.ticket_id, row.epic_id]));
}
