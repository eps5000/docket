import { TICKET_CLEAR_PIN_LABEL } from '@docket/shared';
import type { Db } from '../../db/client.js';
import { requireItem } from '../model.js';

/** An old owner Inbox→Planning move was pinned only because Planning had not
 * been requested through Start planning. Match its causal event; ambiguous
 * history stays held. */
export function routinePlanningPin(db: Db, item: ReturnType<typeof requireItem>): boolean {
  if (
    item.status !== 'planning' ||
    item.status_pin !== 'planning' ||
    item.status_pin_by !== 'owner' ||
    !item.status_pin_at
  )
    return false;
  const move = db.sqlite
    .prepare(
      `SELECT seq FROM events WHERE item_id = ? AND type = 'item.status_changed'
       AND actor_kind = 'owner' AND at = ?
       AND json_extract(data, '$.status.old') = 'inbox'
       AND json_extract(data, '$.status.new') = 'planning'
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(item.id, item.status_pin_at) as { seq: number } | undefined;
  if (!move) return false;
  const later = db.sqlite
    .prepare(
      `SELECT 1 FROM events e WHERE e.item_id = ? AND e.seq > ? AND
       (e.type = 'item.status_changed' OR
        (e.type = 'item.updated' AND (
          json_type(e.data, '$.changed.status_pin') IS NOT NULL OR
          EXISTS (SELECT 1 FROM json_each(json_extract(e.data, '$.fields')) WHERE value = 'status_pin')
        ))) LIMIT 1`,
    )
    .get(item.id, move.seq);
  return !later;
}

/** Only current Planning Build tickets can join a verified epic's Ready move. */
export function epicPlanningChildren(db: Db, epicId: string): string[] {
  return (
    db.sqlite
      .prepare(
        `SELECT id FROM items WHERE epic_id = ? AND status = 'planning'
         AND type NOT IN ('Epic', 'Release') AND archived_at IS NULL ORDER BY id`,
      )
      .all(epicId) as { id: string }[]
  ).map((row) => row.id);
}

export function heldEpicPlanningChild(db: Db, epicId: string): string | null {
  for (const id of epicPlanningChildren(db, epicId)) {
    const child = requireItem(db, id);
    if (child.status_pin && !routinePlanningPin(db, child)) return id;
  }
  return null;
}

export function heldEpicPlanningChildAction(epicId: string, childId: string): string {
  return `Owner: ${childId} is held in Planning by the owner. Open ${childId} and use ${TICKET_CLEAR_PIN_LABEL}, then move ${epicId} to Ready.`;
}
