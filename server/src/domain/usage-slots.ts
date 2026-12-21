import { NOTICE_ROLES, normalizeWorkspace, type NoticeRole } from '@docket/shared';
import { ulid } from 'ulid';
import type { Db } from '../db/client.js';
import type { usage_slots } from '../db/schema.js';
import { pricedChatSessions, usageSetting } from './usage.js';

type Slot = typeof usage_slots.$inferSelect;
type Total = Omit<Slot, 'created_at' | 'updated_at' | 'id' | 'role'>;
export const QUARTER_MS = 900_000;
export function quarterStart(at: string) {
  return new Date(Math.floor(Date.parse(at) / QUARTER_MS) * QUARTER_MS).toISOString();
}

/** Half-open UTC window. Leave gaps in the series for the coverage reader. */
export function readUsageSlots(db: Db, from: string, to: string): Slot[] {
  if (!usageSetting(db).enabled) return [];
  return db.sqlite
    .prepare(
      'SELECT * FROM usage_slots WHERE quarter_start>=? AND quarter_start<? ORDER BY quarter_start,session_id,project_key',
    )
    .all(from, to) as Slot[];
}

function knownRole(value: string | null): NoticeRole | undefined {
  return NOTICE_ROLES.find((role) => role === value);
}

/** Prepare once per upload or history step. Never copy labels or workspaces into a slot. */
export function slotWriter(db: Db, now: string, history = false, priced = pricedChatSessions(db)) {
  const sql = db.sqlite;
  const worker =
    sql.prepare(`SELECT d.role FROM worker_sessions s JOIN dispatches d ON d.id=s.dispatch_id
 WHERE s.acp_session_id=@session OR s.mcp_session_id=@session ORDER BY s.started_at DESC LIMIT 1`);
  const run = sql.prepare(`SELECT r.label,r.is_lead,i.type,d.role,r.workspace,r.session_id
 FROM runs r JOIN items i ON i.id=r.item_id LEFT JOIN dispatches d ON d.run_id=r.id
 WHERE r.session_id=@session OR (r.item_id=@item AND r.created_at<=@at)
 ORDER BY (r.session_id IS @session) DESC,r.created_at DESC`);
  const chat =
    sql.prepare(`SELECT coalesce(json_extract(t.trigger_json,'$[0].chat_role'),c.role) role
 FROM chat_turns t JOIN chats c ON c.id=t.chat_id
 WHERE t.agent_session_id=@session OR t.mcp_session_id=@session ORDER BY t.ended_at DESC LIMIT 1`);
  const folders = new Map(
    usageSetting(db).coordinator_folders.map((f) => [normalizeWorkspace(f.path), f.project]),
  );
  const save =
    sql.prepare(`INSERT INTO usage_slots(id,project_key,item_id,session_id,quarter_start,provider,link,role,responses,fresh_input,cached_input,cache_write,output,created_at,updated_at)
 VALUES(@id,@project_key,@item_id,@session_id,@quarter_start,@provider,@link,@role,@responses,@fresh_input,@cached_input,@cache_write,@output,@now,@now)
 ON CONFLICT(session_id,quarter_start,project_key) DO ${
   history
     ? 'NOTHING'
     : `UPDATE SET item_id=excluded.item_id,
 provider=excluded.provider,link=excluded.link,role=excluded.role,responses=excluded.responses,
 fresh_input=excluded.fresh_input,cached_input=excluded.cached_input,cache_write=excluded.cache_write,
 output=excluded.output,updated_at=excluded.updated_at`
 }`);
  function roleOf(
    total: Total,
    at: string,
    workspace: string | null,
    chatRole?: string,
    alias?: string | null,
  ): NoticeRole {
    const sessions = alias ? [total.session_id, alias] : [total.session_id];
    for (const session of sessions) {
      const match = worker.get({ session }) as { role: string } | undefined;
      const role = knownRole(match?.role ?? null);
      if (role) return role;
    }
    for (const session of sessions) {
      const runs = run.all({ session, item: workspace ? total.item_id : null, at }) as {
        label: string | null;
        is_lead: number;
        type: string;
        role: string | null;
        workspace: string | null;
        session_id: string | null;
      }[];
      for (const r of runs) {
        if (r.session_id !== session) {
          const path = r.workspace && (JSON.parse(r.workspace) as { path?: string }).path;
          if (!path || normalizeWorkspace(path) !== workspace) continue;
        }
        const role =
          knownRole(r.role) ??
          r.label
            ?.toLowerCase()
            .split(/[^a-z]+/)
            .map(knownRole)
            .find(Boolean);
        if (role) return role;
        if (r.is_lead) return r.type === 'Epic' ? 'producer' : 'implementer';
      }
    }
    const role =
      chatRole ?? (chat.get({ session: total.session_id }) as { role: string } | undefined)?.role;
    return (
      knownRole(role ?? null) ??
      (workspace && folders.get(workspace) === total.project_key ? 'coordinator' : 'outside')
    );
  }
  return (
    total: Total,
    at: string,
    workspace: string | null,
    chatRole?: string,
    alias?: string | null,
  ) => {
    if (workspace !== null && priced.covers(total.session_id, total.quarter_start)) return;
    save.run({
      ...total,
      role: roleOf(total, at, workspace, chatRole, alias),
      now,
      id: (workspace === null ? 'usc_' : 'usl_') + ulid(),
    });
  };
}

/** Re-linking can remove a whole project group. Replace every log group
 * of each touched session before writing its authoritative project totals. */
export function rebuildQuarter(
  db: Db,
  start: string,
  write: ReturnType<typeof slotWriter>,
  sessions: Set<string>,
) {
  const end = new Date(Date.parse(start) + QUARTER_MS).toISOString();
  const ids = JSON.stringify([...sessions]);
  db.sqlite
    .prepare(
      "DELETE FROM usage_slots WHERE quarter_start=? AND session_id IN (SELECT value FROM json_each(?)) AND id GLOB 'usl_*'",
    )
    .run(start, ids);
  // SQLite's single max selects the latest attribution within each project.
  const rows = db.sqlite
    .prepare(
      `SELECT project_key,item_id,session_id,client provider,link,workspace,at,
 max(at||key) latest,count(*) responses,sum(fresh_input) fresh_input,sum(cached_input) cached_input,
 sum(cache_write) cache_write,sum(output) output FROM usage_turns
 WHERE at>=? AND at<? AND session_id IN (SELECT value FROM json_each(?)) GROUP BY session_id,project_key`,
    )
    .all(start, end, ids) as (Omit<Total, 'quarter_start'> & { workspace: string; at: string })[];
  for (const row of rows) write({ ...row, quarter_start: start }, row.at, row.workspace);
}

type Counts = Pick<Total, 'responses' | 'fresh_input' | 'cached_input' | 'cache_write' | 'output'>;
type Source = Omit<Total, 'quarter_start' | 'responses'> & {
  at: string;
  workspace: string;
  key: string;
};
export type HistoryCursor = { after: [string, string, string, string]; pending?: Counts };

/** Keyset seek in source order. One lookahead row distinguishes a complete group
 * from one that needs another page. Only the latter carries counts forward.
 * A live upload/relink always replaces a whole group and wins over this snapshot. */
export function historyPage(db: Db, now: string, cursor: HistoryCursor): HistoryCursor | null {
  const rows = db.sqlite
    .prepare(
      `SELECT key,session_id,project_key,item_id,link,client provider,workspace,at,
 fresh_input,cached_input,cache_write,output FROM usage_turns
 WHERE (session_id,project_key,at,key)>(?,?,?,?)
 ORDER BY session_id,project_key,at,key LIMIT 257`,
    )
    .all(...cursor.after) as Source[];
  const write = slotWriter(db, now, true);
  let previous = cursor.after;
  let counts = cursor.pending;
  let groups = 0,
    n = 0;
  for (const row of rows) {
    const start = quarterStart(row.at);
    if (
      !counts ||
      previous[0] !== row.session_id ||
      previous[1] !== row.project_key ||
      quarterStart(previous[2]) !== start
    ) {
      counts = { responses: 0, fresh_input: 0, cached_input: 0, cache_write: 0, output: 0 };
    }
    counts.responses++;
    counts.fresh_input += row.fresh_input;
    counts.cached_input += row.cached_input;
    counts.cache_write += row.cache_write;
    counts.output += row.output;
    previous = [row.session_id, row.project_key, row.at, row.key];
    const current = rows[n + 1];
    if (
      !current ||
      current.session_id !== row.session_id ||
      current.project_key !== row.project_key ||
      quarterStart(current.at) !== start
    ) {
      write({ ...row, ...counts, quarter_start: start }, row.at, row.workspace);
      counts = undefined;
      groups++;
    }
    if (++n >= 256 || groups >= 8) return { after: previous, ...(counts && { pending: counts }) };
  }
  return null;
}

/** The existing finish handler clears both current CLI IDs session-wide.
 * Within that same transaction retain only responses for earlier gaps, so a
 * restart can rebuild them from source even if no collector uploads again. */
export function retainUncoveredLogs(db: Db, id: string, now: string, usage: unknown) {
  const sql = db.sqlite;
  const turn = sql
    .prepare('SELECT agent_session_id,mcp_session_id FROM chat_turns WHERE id=?')
    .get(id) as { agent_session_id: string | null; mcp_session_id: string | null } | undefined;
  if (!turn) return;
  const { gaps } = pricedChatSessions(db);
  const counts = usage as { input_tokens?: number; output_tokens?: number } | null;
  const complete =
    Number.isSafeInteger(counts?.input_tokens) && Number.isSafeInteger(counts?.output_tokens);
  const read = sql.prepare('SELECT * FROM usage_turns WHERE session_id=? AND at>=? AND at<?').raw();
  const rows: unknown[][] = [];
  for (const session of new Set([turn.agent_session_id, turn.mcp_session_id])) {
    if (!session) continue;
    const quarters = gaps.get(session) ?? new Set<number>();
    if (!complete) quarters.add(Math.floor(Date.parse(now) / QUARTER_MS));
    for (const quarter of quarters) {
      const start = new Date(quarter * QUARTER_MS).toISOString();
      const end = new Date((quarter + 1) * QUARTER_MS).toISOString();
      for (const row of read.iterate(session, start, end)) rows.push(row as unknown[]);
    }
  }
  if (!rows.length) return;
  return () => {
    const restore = sql.prepare(
      'INSERT INTO usage_turns VALUES (' + rows[0]!.map(() => '?').join(',') + ')',
    );
    for (const row of rows) restore.run(...row);
  };
}

/** Price selects the source for the whole session, not which turns count.
 * On takeover reconcile earlier unpriced quarters too. The history job visits
 * every finished turn, so it only needs the quarter containing its cursor. */
export function rebuildChatSession(db: Db, now: string, id: string, history = false) {
  const sql = db.sqlite;
  const source = sql
    .prepare(
      `SELECT coalesce(t.agent_session_id,t.mcp_session_id,t.id) session_id,t.ended_at
 FROM chat_turns t WHERE t.id=? AND t.ended_at IS NOT NULL AND (t.cost_usd IS NOT NULL OR EXISTS (
 SELECT 1 FROM chat_turns p WHERE p.agent_session_id=t.agent_session_id AND p.cost_usd IS NOT NULL))`,
    )
    .get(id) as { session_id: string; ended_at: string } | undefined;
  if (!source) return;
  const { session_id, ended_at } = source;
  const coverage = pricedChatSessions(db);
  const logs = sql
    .prepare(
      `SELECT id,session_id,quarter_start FROM usage_slots
    WHERE id GLOB 'usl_*' AND (session_id=? OR session_id IN (
      SELECT mcp_session_id FROM chat_turns WHERE agent_session_id=?))`,
    )
    .all(session_id, session_id) as Pick<Slot, 'id' | 'session_id' | 'quarter_start'>[];
  const remove = sql.prepare('DELETE FROM usage_slots WHERE id=?');
  for (const log of logs)
    if (coverage.covers(log.session_id, log.quarter_start)) remove.run(log.id);
  const start = quarterStart(ended_at);
  const rows = sql
    .prepare(
      `SELECT c.project_key,c.item_id,t.ended_at,t.mcp_session_id,
 coalesce(t.reply_agent,t.agent,c.agent) provider,coalesce(json_extract(t.trigger_json,'$[0].chat_role'),c.role) role,
 json_extract(t.usage_json,'$.input_tokens') input,json_extract(t.usage_json,'$.output_tokens') output
 FROM chat_turns t JOIN chats c ON c.id=t.chat_id JOIN projects p ON p.key=c.project_key
 WHERE p.deleted_at IS NULL AND t.ended_at>=? AND t.ended_at<?
 AND coalesce(t.agent_session_id,t.mcp_session_id,t.id)=? AND json_valid(t.usage_json)
 ORDER BY c.project_key,t.ended_at,t.id`,
    )
    .all(
      history ? start : '',
      history ? new Date(Date.parse(start) + QUARTER_MS).toISOString() : '9999',
      session_id,
    ) as {
    project_key: string;
    item_id: string | null;
    ended_at: string;
    mcp_session_id: string | null;
    provider: string | null;
    role: string;
    input: number | null;
    output: number | null;
  }[];
  const write = slotWriter(db, now, false, coverage);
  let total: Total | undefined;
  let last: (typeof rows)[number] | undefined;
  function flush() {
    if (total && last) write(total, last.ended_at, null, last.role, last.mcp_session_id);
  }
  for (const row of rows) {
    if (!Number.isSafeInteger(row.input) || !Number.isSafeInteger(row.output)) continue;
    const quarter_start = quarterStart(row.ended_at);
    if (!total || total.quarter_start !== quarter_start || total.project_key !== row.project_key) {
      flush();
      total = {
        session_id,
        quarter_start,
        project_key: row.project_key,
        item_id: row.item_id,
        link: row.item_id ? 'ticket' : 'overhead',
        provider: row.provider === 'claude' ? 'claude-code' : (row.provider ?? 'unknown'),
        responses: 0,
        fresh_input: 0,
        cached_input: 0,
        cache_write: 0,
        output: 0,
      };
    }
    total.responses++;
    total.fresh_input += row.input!;
    total.output += row.output!;
    last = row;
  }
  flush();
}
