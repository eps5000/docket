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
           i.epic_id, i.project_key,
           COALESCE((SELECT e.at FROM events e
             WHERE e.type = 'resource.register_changed'
               AND json_extract(e.data, '$.resource_id') = rr.id
               AND json_extract(e.data, '$.state') = 'unknown'
               AND json_extract(e.data, '$.custody') = 'held'
               AND json_extract(e.data, '$.action') IN ('identity_conflict', 'host_unknown', 'unknown')
             ORDER BY e.seq DESC LIMIT 1),
             rr.created_at) AS hold_at,
           (SELECT e.seq FROM events e
             WHERE e.type = 'resource.register_changed'
               AND json_extract(e.data, '$.resource_id') = rr.id
               AND json_extract(e.data, '$.state') = 'unknown'
               AND json_extract(e.data, '$.custody') = 'held'
               AND json_extract(e.data, '$.action') IN ('identity_conflict', 'host_unknown', 'unknown')
             ORDER BY e.seq DESC LIMIT 1) AS hold_seq,
           (SELECT e.at FROM events e
             WHERE e.type = 'resource.register_changed'
               AND json_extract(e.data, '$.resource_id') = rr.id
               AND json_extract(e.data, '$.action') = 'owner_stop_authorized'
             ORDER BY e.seq DESC LIMIT 1) AS stop_at,
           (SELECT e.seq FROM events e
             WHERE e.type = 'resource.register_changed'
               AND json_extract(e.data, '$.resource_id') = rr.id
               AND json_extract(e.data, '$.action') = 'owner_stop_authorized'
             ORDER BY e.seq DESC LIMIT 1) AS stop_seq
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
    'triage_seq' | 'present' | 'stop_authorized' | 'retriage_due'
  > & {
    epic_id: string | null;
    project_key: string;
    hold_reason: string | null;
    identity_key: string | null;
    hold_seq: number | null;
    stop_at: string | null;
    stop_seq: number | null;
  })[];
  if (rows.length === 0) return [];
  const detail = cleanupDetail(db).register_rows;
  return rows.flatMap((row) => {
    const age = Date.parse(now) - Date.parse(row.hold_at);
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
    const stopAt = Date.parse(row.stop_at ?? '');
    const stopAge = Date.parse(now) - stopAt;
    const retriageDue = stopAuthorized && Number.isFinite(stopAge) && stopAge >= DAY;
    const producer = row.epic_id ? epicProducer(db, row.epic_id) : null;
    const noteSince = stopAuthorized
      ? Number.isFinite(stopAt)
        ? new Date(stopAt + DAY).toISOString()
        : null
      : row.hold_at;
    const noteAfter = stopAuthorized ? row.stop_seq : row.hold_seq;
    const notes = producer?.session
      ? (db.sqlite
          .prepare(
            `
          SELECT e.seq, e.summary, e.label,
                 json_extract(e.data, '$.author_session') AS author_session
          FROM events e WHERE e.item_id = ? AND e.type = 'producer_note.added'
            AND e.actor_kind = 'agent' AND e.at >= ? AND e.seq > ?
          ORDER BY e.seq DESC LIMIT 40
        `,
          )
          .all(row.item_id, noteSince, noteAfter ?? 0) as {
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
        hold_at: row.hold_at,
        triage_seq: triage?.seq ?? null,
        present,
        stop_authorized: stopAuthorized,
        retriage_due: retriageDue,
      },
    ];
  });
}
