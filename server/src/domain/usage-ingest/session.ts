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
  const providers = new Map<string, string | null>();
  const requestSchema = usageSyncConfigResponse.shape.settings.shape.session_check
    .unwrap()
    .unwrap();
  const sources = db.sqlite.prepare(`
    WITH wanted_projects AS (
      SELECT key FROM projects WHERE deleted_at IS NULL AND key IN (SELECT value FROM json_each(?))
    ), chat_facts AS (
      SELECT c.project_key,
        CASE coalesce(t.reply_agent,t.agent,c.agent) WHEN 'claude' THEN 'claude-code'
          ELSE coalesce(t.reply_agent,t.agent,c.agent,'unknown') END AS client,
        coalesce(t.agent_session_id,t.mcp_session_id,t.id) AS session_id,
        t.mcp_session_id AS alias,
        t.agent_session_id IS NOT NULL AND t.ended_at IS NOT NULL AND t.cost_usd IS NOT NULL AS authorizes
      FROM chat_turns t JOIN chats c ON c.id=t.chat_id
      WHERE c.project_key IN wanted_projects
    ), workers AS (
      SELECT d.project_key, w.agent, d.agent AS dispatched, w.acp_session_id, w.mcp_session_id
      FROM worker_sessions w JOIN dispatches d ON d.id=w.dispatch_id
      WHERE d.project_key IN wanted_projects
    ), registrations(project_key, agent, session_id) AS (
      -- Registrations can veto a match across items, even after the lease ends.
      SELECT project_key, agent, acp_session_id FROM workers
      UNION ALL SELECT project_key, agent, mcp_session_id FROM workers
      UNION ALL SELECT project_key, dispatched, acp_session_id FROM workers WHERE dispatched IS NOT NULL
      UNION ALL SELECT project_key, dispatched, mcp_session_id FROM workers WHERE dispatched IS NOT NULL
      UNION ALL
      SELECT i.project_key, r.client, r.session_id
      FROM runs r JOIN items i ON i.id=r.item_id WHERE i.project_key IN wanted_projects
      UNION ALL
      SELECT d.project_key, d.agent, r.session_id
      FROM dispatches d JOIN runs r ON r.id=d.run_id
      WHERE d.project_key IN wanted_projects AND d.agent IS NOT NULL
      UNION ALL
      SELECT project_key, coalesce(session_agent,agent,'unknown'), agent_session_id
      FROM chats WHERE project_key IN wanted_projects
      UNION ALL SELECT project_key, client, alias FROM chat_facts
    ), evidence AS (
      -- Only a live log or a priced agent session can supply wire identity.
      SELECT project_key, client, session_id,
        CASE WHEN link='ticket' THEN item_id END AS ticket, 1 AS authorizes
      FROM usage_turns WHERE project_key IN wanted_projects
      UNION
      SELECT project_key, client, session_id, NULL, authorizes FROM chat_facts
      UNION
      SELECT project_key, client, session_id, NULL, 0
      FROM usage_chat_logs WHERE project_key IN wanted_projects
      UNION
      SELECT project_key, provider, session_id, NULL, 0
      FROM usage_slots WHERE project_key IN wanted_projects
      UNION
      SELECT project_key, CASE agent WHEN 'claude' THEN 'claude-code' ELSE agent END,
        session_id, NULL, 0
      FROM registrations WHERE session_id IS NOT NULL
    ), identities AS (
      SELECT * FROM evidence
      UNION
      -- An alias can expose a conflict but cannot identify a file to request.
      SELECT e.project_key, e.client, c.session_id, NULL, 0
      FROM chat_facts c JOIN evidence e ON e.session_id=c.alias AND e.project_key=c.project_key
    )
    SELECT DISTINCT i.project_key, i.client, i.session_id, s.role
    FROM identities i LEFT JOIN usage_slots s ON i.authorizes=1 AND s.project_key=i.project_key
      AND s.session_id=i.session_id AND s.provider=i.client
      AND (s.item_id IS NULL OR s.item_id=i.ticket)`);
  for (const row of sources.iterate(
    JSON.stringify([...new Set(rows.map((row) => row.project_key))]),
  ) as Iterable<{
    project_key: string;
    client: string;
    session_id: string;
    role: string | null;
  }>) {
    const key = row.project_key + ':' + sessionCode(row.session_id);
    if (!wanted.has(key)) continue;
    // Count even identities with no current slot or only outside usage.
    if (!providers.has(key)) providers.set(key, row.client);
    else if (providers.get(key) !== row.client) providers.set(key, null);
    if (!placedRole(row.role)) continue;
    const request = requestSchema.safeParse({ client: row.client, session_id: row.session_id });
    if (request.success) candidates.set(key, request.data);
  }
  const original = capturedProvider(db);
  return (row: Target) => {
    const key = row.project_key + ':' + row.session_code;
    const candidate = candidates.get(key);
    if (!candidate || providers.get(key) !== candidate.client) return null;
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
