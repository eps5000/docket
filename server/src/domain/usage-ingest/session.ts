import { createHash } from 'node:crypto';
import { noticeRoleSchema, usageSyncConfigResponse, type UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';
import type { Evidence } from '../notices/service.js';

type Check = NonNullable<UsageSyncBody['session_check']>;
type Request = Pick<Check, 'client' | 'session_id'>;
type Pending = {
  notice_id: string;
  id: string;
  session_code: string;
  project_key: string;
  asked_at: string;
};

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
    SELECT s.id, s.notice_id, s.session_code, s.project_key, s.asked_at
    FROM notice_sessions s JOIN notices n ON n.id = s.notice_id
    WHERE s.done_at IS NULL AND s.project_key IS NOT NULL
      AND n.kind = 'unexpected' AND n.ended_at IS NULL
      AND (n.project_key IS NULL OR n.project_key = s.project_key)
    ORDER BY s.asked_at, s.id`,
    )
    .all() as Pending[];
  if (!pending.length) return null;

  const resolve = currentSessions(db, pending);
  for (const row of pending) {
    const request = resolve(row);
    if (request) return { ...row, ...request };
  }
  return null;
}

type Target = { notice_id: string; project_key: string | null; session_code: string };

export function findingProvider(f: Evidence, code: string, project: string | null) {
  const slots = f.quarters.flatMap((q) => q.slots).filter((s) => s.session_code === code);
  if (!project || !slots.some((s) => s.project === project && placedRole(s.role))) return null;
  const providers = new Set(slots.map((s) => s.provider));
  return providers.size === 1 ? slots[0]!.provider : null;
}

// The first finding that recorded this request is the original evidence.
// Later findings and surviving turns cannot change its provider.
function capturedProvider(db: Db) {
  const query = db.sqlite.prepare('SELECT findings_json FROM notices WHERE id=?').pluck();
  const cache = new Map<string, Evidence[]>();
  return (row: Target) => {
    let findings = cache.get(row.notice_id);
    if (!findings) {
      findings = JSON.parse(query.get(row.notice_id) as string) as Evidence[];
      cache.set(row.notice_id, findings);
    }
    const original = findings.find((f) =>
      f.session_checks?.some((c) => c.session_code === row.session_code),
    );
    return original ? findingProvider(original, row.session_code, row.project_key) : null;
  };
}

/** Resolve a batch against live placement at request, upload or application. */
export function currentSessions(db: Db, rows: Target[]) {
  if (!rows.length) return () => null;
  // A placed slot authorizes a match, but its ID can be an internal MCP or turn ID.
  // Only a log record or an actual chat agent session supplies wire identity.
  const wanted = new Set(rows.map((s) => s.project_key + ':' + s.session_code));
  const candidates = new Map<string, Request>();
  const requestSchema = usageSyncConfigResponse.shape.settings.shape.session_check
    .unwrap()
    .unwrap();
  // Placement matches IDs across projects. All registrations can veto,
  // but only identities in the requested project can authorize a check.
  const sources = db.sqlite.prepare(`
    WITH wanted_projects AS (
      SELECT key FROM projects WHERE deleted_at IS NULL AND key IN (SELECT value FROM json_each(?))
    ), raw_registrations AS (
      SELECT agent, acp_session_id AS session_id, dispatch_id, NULL AS run_id, NULL AS chat_id FROM worker_sessions
      UNION ALL SELECT agent, mcp_session_id, dispatch_id, NULL, NULL FROM worker_sessions
      UNION ALL SELECT client, session_id, NULL, id, NULL FROM runs
      UNION ALL SELECT coalesce(reply_agent,agent), agent_session_id, NULL, NULL, chat_id FROM chat_turns
      UNION ALL SELECT coalesce(reply_agent,agent), mcp_session_id, NULL, NULL, chat_id FROM chat_turns
    ), chat_sessions AS (
      SELECT id, agent_session_id FROM chats
    ), chat_aliases AS (
      SELECT agent_session_id, mcp_session_id FROM chat_turns
    ), dispatch_agents AS (
      SELECT id, agent FROM dispatches
    ), run_agents AS (
      SELECT run_id AS id, agent FROM dispatches
    ), chat_agents AS (
      SELECT id, agent FROM chats
    ), session_agents AS (
      SELECT id, session_agent AS agent FROM chats
    ), registrations(agent, session_id) AS (
      SELECT coalesce(r.agent,c.agent,'unknown'), r.session_id
      FROM raw_registrations r LEFT JOIN chat_agents c ON c.id=r.chat_id
      UNION ALL
      SELECT coalesce(a.agent,'unknown'), c.agent_session_id
      FROM chat_sessions c LEFT JOIN session_agents a ON a.id=c.id
      UNION ALL
      SELECT d.agent, r.session_id FROM raw_registrations r LEFT JOIN dispatch_agents d ON d.id=r.dispatch_id
      UNION ALL
      SELECT d.agent, r.session_id FROM raw_registrations r LEFT JOIN run_agents d ON d.id=r.run_id
    ), evidence(client, session_id) AS (
      SELECT client, session_id FROM usage_turns
      UNION ALL SELECT client, session_id FROM usage_chat_logs
      UNION ALL SELECT provider, session_id FROM usage_slots
      UNION ALL SELECT CASE agent WHEN 'claude' THEN 'claude-code' ELSE agent END, session_id
        FROM registrations WHERE session_id IS NOT NULL
    ), providers AS (
      SELECT client, session_id FROM evidence
      UNION ALL
      SELECT e.client, t.agent_session_id FROM chat_aliases t JOIN evidence e ON e.session_id=t.mcp_session_id
      WHERE t.agent_session_id IS NOT NULL
    ), conflicts AS (
      SELECT session_id FROM providers GROUP BY session_id HAVING count(DISTINCT client)>1
    ), identities AS (
      -- Only these two sources can authorize, and only in the requested live project.
      SELECT project_key, client, session_id, CASE WHEN link='ticket' THEN item_id END AS ticket
      FROM usage_turns WHERE project_key IN wanted_projects
      UNION
      SELECT c.project_key,
        CASE coalesce(t.reply_agent,t.agent,c.agent) WHEN 'claude' THEN 'claude-code'
          ELSE coalesce(t.reply_agent,t.agent,c.agent,'unknown') END,
        t.agent_session_id, NULL
      FROM chat_turns t JOIN chats c ON c.id=t.chat_id
      WHERE c.project_key IN wanted_projects AND t.agent_session_id IS NOT NULL
        AND t.ended_at IS NOT NULL AND t.cost_usd IS NOT NULL
    )
    SELECT DISTINCT i.project_key, i.client, i.session_id, s.role
    FROM identities i JOIN usage_slots s ON s.project_key=i.project_key
      AND s.session_id=i.session_id AND s.provider=i.client
      AND (s.item_id IS NULL OR s.item_id=i.ticket)
    WHERE NOT EXISTS (SELECT 1 FROM conflicts WHERE session_id=i.session_id)`);
  for (const row of sources.iterate(
    JSON.stringify([...new Set(rows.map((row) => row.project_key))]),
  ) as Iterable<{
    project_key: string;
    client: string;
    session_id: string;
    role: string | null;
  }>) {
    const key = row.project_key + ':' + sessionCode(row.session_id);
    if (!wanted.has(key) || !placedRole(row.role)) continue;
    const request = requestSchema.safeParse({ client: row.client, session_id: row.session_id });
    if (request.success) candidates.set(key, request.data);
  }
  const original = capturedProvider(db);
  return (row: Target) => {
    const key = row.project_key + ':' + row.session_code;
    const candidate = candidates.get(key);
    if (!candidate) return null;
    return candidate.client === original(row) ? candidate : null;
  };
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
