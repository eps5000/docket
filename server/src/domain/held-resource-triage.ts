/** Computed routing for managed holds. Legacy run_resources are deliberately excluded. */
import type { Db } from '../db/client.js';
import { epicProducer, normaliseLabel } from './epic-producer.js';
import { cleanupDetail, currentRegisterCleanupRecord } from './resource-cleanup.js';

const DAY = 24 * 60 * 60_000;

export interface HeldResourceTriage {
  id: string;
  item_id: string;
  run_id: string;
  kind: string;
  hold_at: string;
  triage_seq: number | null;
  present: boolean;
  stop_authorized: boolean;
  retriage_due: boolean;
}

/** Time is measured from the hold event. A later host recheck does not reset it. */
export function heldResourceTriage(db: Db, now: string, scope = 'all'): HeldResourceTriage[] {
  const rows = db.sqlite
    .prepare(
      `
    SELECT rr.id, rr.item_id, rr.run_id, rr.kind, rr.hold_reason, rr.identity_key,
           rr.created_at, i.epic_id, i.project_key
    FROM resource_register rr
    JOIN items i ON i.id = rr.item_id JOIN runs r ON r.id = rr.run_id
    WHERE rr.state = 'unknown' AND rr.custody = 'held'
      AND rr.pending_transfer_key IS NULL
      AND i.status = 'done'
      AND r.state IN ('finished', 'failed', 'interrupted')
      AND (? = 'all' OR i.project_key = ?)
    ORDER BY rr.id
  `,
    )
    .all(scope, scope) as (Omit<
    HeldResourceTriage,
    'hold_at' | 'triage_seq' | 'present' | 'stop_authorized' | 'retriage_due'
  > & {
    epic_id: string | null;
    project_key: string;
    created_at: string;
    hold_reason: string | null;
    identity_key: string | null;
  })[];
  if (rows.length === 0) return [];
  // The item/type index bounds this read to resource events on affected items.
  // The former four correlated subqueries scanned the whole events table once
  // per held resource, including unrelated sync and agent activity.
  const idsByItem = new Map<string, Set<string>>();
  for (const row of rows) {
    const ids = idsByItem.get(row.item_id) ?? new Set<string>();
    ids.add(row.id);
    idsByItem.set(row.item_id, ids);
  }
  const eventDetails = new Map<
    string,
    { hold_at?: string; hold_seq?: number; stop_at?: string; stop_seq?: number }
  >();
  const events = db.sqlite.prepare(
    `SELECT seq, at, data FROM events INDEXED BY events_item_type_seq
     WHERE item_id = ? AND type = 'resource.register_changed' ORDER BY seq DESC`,
  );
  for (const [itemId, ids] of idsByItem) {
    for (const event of events.all(itemId) as { seq: number; at: string; data: string | null }[]) {
      let data: { resource_id?: unknown; state?: unknown; custody?: unknown; action?: unknown };
      try {
        data = JSON.parse(event.data ?? 'null') ?? {};
      } catch {
        continue;
      }
      if (typeof data.resource_id !== 'string' || !ids.has(data.resource_id)) continue;
      const detail = eventDetails.get(data.resource_id) ?? {};
      if (
        detail.hold_seq === undefined &&
        data.state === 'unknown' &&
        data.custody === 'held' &&
        ['identity_conflict', 'host_unknown', 'unknown'].includes(String(data.action))
      ) {
        detail.hold_at = event.at;
        detail.hold_seq = event.seq;
      }
      if (detail.stop_seq === undefined && data.action === 'owner_stop_authorized') {
        detail.stop_at = event.at;
        detail.stop_seq = event.seq;
      }
      eventDetails.set(data.resource_id, detail);
    }
  }
  const detail = cleanupDetail(db).register_rows;
  return rows.flatMap((row) => {
    const event = eventDetails.get(row.id);
    const holdAt = event?.hold_at ?? row.created_at;
    const age = Date.parse(now) - Date.parse(holdAt);
    if (!Number.isFinite(age) || age < DAY) return [];
    const record = detail[row.id];
    const present =
      !!row.identity_key &&
      !!record &&
      record.state === 'triage' &&
      record.reason === 'resource_still_present' &&
      record.host_verified_presence === true &&
      currentRegisterCleanupRecord(db, record, now);
    const stopAuthorized = row.hold_reason === 'owner_stop_authorized';
    const stopAt = Date.parse(event?.stop_at ?? '');
    const stopAge = Date.parse(now) - stopAt;
    const retriageDue = stopAuthorized && Number.isFinite(stopAge) && stopAge >= DAY;
    const producer = row.epic_id ? epicProducer(db, row.epic_id) : null;
    const noteSince = stopAuthorized
      ? Number.isFinite(stopAt)
        ? new Date(stopAt + DAY).toISOString()
        : null
      : holdAt;
    const noteAfter = stopAuthorized ? event?.stop_seq : event?.hold_seq;
    // MCP add_note carries a run ID but no agent label. Only its own epic
    // lead can supply the missing label. The event still has to prove the session.
    const notes = producer?.session
      ? (db.sqlite
          .prepare(
            `
          SELECT e.seq, e.summary, coalesce(e.label, lead.label) AS label,
                 json_extract(e.data, '$.author_session') AS author_session
          FROM events e LEFT JOIN runs lead
            ON lead.id = e.run_id AND lead.item_id = ? AND lead.is_lead = 1
          WHERE e.item_id = ? AND e.type = 'producer_note.added'
            AND e.actor_kind = 'agent' AND e.at >= ? AND e.seq > ?
          ORDER BY e.seq DESC LIMIT 40
        `,
          )
          .all(row.epic_id, row.item_id, noteSince, noteAfter ?? 0) as {
          seq: number;
          summary: string;
          label: string | null;
          author_session: string | null;
        }[])
      : [];
    const prefix = `Held resource unresolved: ${row.id} - `;
    const triage = notes.find(
      (note) =>
        note.summary.startsWith(prefix) &&
        note.summary.slice(prefix.length).trim().length > 0 &&
        note.author_session === producer?.session &&
        !!note.label &&
        normaliseLabel(note.label) === normaliseLabel(producer.name),
    );
    return [
      {
        id: row.id,
        item_id: row.item_id,
        run_id: row.run_id,
        kind: row.kind,
        hold_at: holdAt,
        triage_seq: triage?.seq ?? null,
        present,
        stop_authorized: stopAuthorized,
        retriage_due: retriageDue,
      },
    ];
  });
}
