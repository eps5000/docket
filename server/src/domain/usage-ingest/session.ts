import { createHash } from 'node:crypto';
import { noticeRoleSchema, usageSyncConfigResponse, type UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

type Check = NonNullable<UsageSyncBody['session_check']>;
type Request = Pick<Check, 'client' | 'session_id'>;
type Pending = { id: string; session_code: string; project_key: string; asked_at: string };

export function placedRole(role: string | null) {
  return role !== 'outside' && noticeRoleSchema.safeParse(role).success;
}

/** The notice holds only a digest. */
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

  // Recheck current placement both on settings reads and on upload. A role
  // slot authorizes a match, but its ID can be an internal MCP or turn ID.
  // Only a log record or an actual chat agent session supplies wire identity.
  const wanted = new Set(pending.map((s) => s.project_key + ':' + s.session_code));
  const candidates = new Map<string, Request | null>();
  const requestSchema = usageSyncConfigResponse.shape.settings.shape.session_check
    .unwrap()
    .unwrap();
  const sources = db.sqlite.prepare(`
    WITH projects_pending AS (
      SELECT DISTINCT s.project_key FROM notice_sessions s
      JOIN projects p ON p.key=s.project_key WHERE s.done_at IS NULL AND p.deleted_at IS NULL
    ), identities AS (
      SELECT DISTINCT project_key, client, session_id,
        link='ticket' AND item_id IS NOT NULL AS ticket
      FROM usage_turns WHERE project_key IN projects_pending
      UNION
      SELECT c.project_key,
        CASE coalesce(t.reply_agent,t.agent,c.agent) WHEN 'claude' THEN 'claude-code'
          ELSE coalesce(t.reply_agent,t.agent,c.agent) END,
        t.agent_session_id, 0
      FROM chat_turns t JOIN chats c ON c.id=t.chat_id
      WHERE c.project_key IN projects_pending AND t.agent_session_id IS NOT NULL
        AND t.ended_at IS NOT NULL AND t.cost_usd IS NOT NULL
    )
    SELECT DISTINCT i.project_key, i.client, i.session_id, i.ticket, s.role
    FROM identities i LEFT JOIN usage_slots s ON i.ticket=0 AND s.project_key=i.project_key
      AND s.session_id=i.session_id AND s.provider=i.client AND s.item_id IS NULL
    WHERE i.ticket OR s.role IS NOT NULL`);
  for (const row of sources.iterate() as Iterable<{
    project_key: string;
    client: string;
    session_id: string;
    ticket: number;
    role: string | null;
  }>) {
    const key = row.project_key + ':' + sessionCode(row.session_id);
    if (!wanted.has(key) || (!row.ticket && !placedRole(row.role))) continue;
    const request = requestSchema.safeParse({ client: row.client, session_id: row.session_id });
    if (!request.success) continue;
    // Multiple sources can confirm one identity. Two providers are ambiguous.
    const previous = candidates.get(key);
    candidates.set(
      key,
      previous === undefined || previous?.client === row.client ? request.data : null,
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
