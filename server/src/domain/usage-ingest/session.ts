import { createHash } from 'node:crypto';
import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

type Check = NonNullable<UsageSyncBody['session_check']>;
type Request = Pick<Check, 'client' | 'session_id'>;
type Pending = { id: string; session_code: string; project_key: string; asked_at: string };

/** The notice holds only a digest. Resolve it from ticket-linked turns at
 * request time and again inside ingest, since attribution can change. */
export function sessionCode(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex');
}

function nextSession(db: Db): (Pending & Request) | null {
  const pending = db.sqlite
    .prepare(
      `
    SELECT s.id, s.session_code, s.project_key, s.asked_at
    FROM notice_sessions s JOIN notices n ON n.id = s.notice_id
    WHERE s.done_at IS NULL AND s.project_key IS NOT NULL
      AND n.kind = 'unexpected' AND n.ended_at IS NULL
      AND (n.project_key IS NULL OR n.project_key = s.project_key)
    ORDER BY s.asked_at, s.id`,
    )
    .all() as Pending[];
  if (!pending.length) return null;

  const candidates = new Map<string, Request | null>();
  for (const row of db.sqlite
    .prepare(
      `
    SELECT DISTINCT project_key, client, session_id FROM usage_turns
    WHERE link = 'ticket' AND item_id IS NOT NULL
      AND project_key IN (SELECT project_key FROM notice_sessions WHERE done_at IS NULL)
  `,
    )
    .iterate() as Iterable<Request & { project_key: string }>) {
    const key = row.project_key + ':' + sessionCode(row.session_id);
    // The same opaque ID from two providers is ambiguous.
    candidates.set(
      key,
      candidates.has(key) ? null : { client: row.client, session_id: row.session_id },
    );
  }
  for (const row of pending) {
    const request = candidates.get(row.project_key + ':' + row.session_code);
    if (request) return { ...row, ...request };
  }
  return null;
}

export function sessionRequest(db: Db): Request | null {
  const next = nextSession(db);
  return next ? { client: next.client, session_id: next.session_id } : null;
}

/** Called in the usage upload transaction. A stale reply cannot close a later request. */
export function ingestSession(db: Db, check: Check): void {
  const next = nextSession(db);
  const { client, session_id, checked_at, ...counts } = check;
  if (
    !next ||
    next.client !== client ||
    next.session_id !== session_id ||
    Date.parse(checked_at) < Date.parse(next.asked_at)
  )
    return;
  db.sqlite
    .prepare(
      `
    UPDATE notice_sessions SET counts_json = ?, done_at = ?, updated_at = ?, version = version + 1
    WHERE id = ? AND done_at IS NULL`,
    )
    .run(JSON.stringify(counts), checked_at, checked_at, next.id);
}
