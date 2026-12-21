import { NOTICE_ROLES, normalizeWorkspace, type NoticeRole } from '@docket/shared';
import { ulid } from 'ulid';
import type { Db } from '../db/client.js';
import type { usage_slots } from '../db/schema.js';
import { pricedChatSessions, usageSetting } from './usage.js';

type Slot = typeof usage_slots.$inferSelect;
type Total = Omit<Slot, 'created_at' | 'updated_at' | 'id' | 'role' | `ambiguous_${string}`>;
type Reading = Slot & { confident_tokens: number; ambiguous_tokens: number };
export const QUARTER_MS = 900_000;
export function quarterStart(at: string) {
  return new Date(Math.floor(Date.parse(at) / QUARTER_MS) * QUARTER_MS).toISOString();
}

/** Half-open UTC window. Leave gaps in the series for the coverage reader. */
export function readUsageSlots(db: Db, from: string, to: string): Reading[] {
  if (!usageSetting(db).enabled) return [];
  return db.sqlite
    .prepare(
      `SELECT *,fresh_input+cached_input+cache_write+output confident_tokens,
 ambiguous_fresh_input+ambiguous_cached_input+ambiguous_cache_write+ambiguous_output ambiguous_tokens
 FROM usage_slots WHERE quarter_start>=? AND quarter_start<? ORDER BY quarter_start,session_id,project_key`,
    )
    .all(from, to) as Reading[];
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
    sql.prepare(`INSERT INTO usage_slots(id,project_key,item_id,session_id,quarter_start,provider,link,role,responses,fresh_input,cached_input,cache_write,output,ambiguous_responses,ambiguous_fresh_input,ambiguous_cached_input,ambiguous_cache_write,ambiguous_output,created_at,updated_at)
 VALUES(@id,@project_key,@item_id,@session_id,@quarter_start,@provider,@link,@role,@responses,@fresh_input,@cached_input,@cache_write,@output,@ambiguous_responses,@ambiguous_fresh_input,@ambiguous_cached_input,@ambiguous_cache_write,@ambiguous_output,@now,@now)
 ON CONFLICT(session_id,quarter_start,project_key) DO ${
   history
     ? 'NOTHING'
     : `UPDATE SET item_id=excluded.item_id,
 provider=excluded.provider,link=excluded.link,role=excluded.role,responses=excluded.responses,
 fresh_input=excluded.fresh_input,cached_input=excluded.cached_input,cache_write=excluded.cache_write,
 output=excluded.output,ambiguous_responses=excluded.ambiguous_responses,ambiguous_fresh_input=excluded.ambiguous_fresh_input,ambiguous_cached_input=excluded.ambiguous_cached_input,ambiguous_cache_write=excluded.ambiguous_cache_write,ambiguous_output=excluded.ambiguous_output,updated_at=excluded.updated_at`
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
    uncertain: Counts = emptyCounts(),
  ) => {
    if (history && priced.priced.has(total.session_id)) return;
    save.run({
      ...total,
      ambiguous_responses: uncertain.responses,
      ambiguous_fresh_input: uncertain.fresh_input,
      ambiguous_cached_input: uncertain.cached_input,
      ambiguous_cache_write: uncertain.cache_write,
      ambiguous_output: uncertain.output,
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

const emptyCounts = (): Counts => ({
  responses: 0,
  fresh_input: 0,
  cached_input: 0,
  cache_write: 0,
  output: 0,
});
/** Preserve only the known log rows the legacy pricing path is about to remove.
 * Both tables use the same columns. A log key has one durable owner. */
export function archiveChatLogs(db: Db, id: string) {
  db.sqlite
    .prepare(
      `INSERT INTO usage_chat_logs SELECT * FROM usage_turns WHERE session_id IN (
 SELECT agent_session_id FROM chat_turns WHERE id=? UNION SELECT mcp_session_id FROM chat_turns WHERE id=?)`,
    )
    .run(id, id);
}
type ChatFact = {
  id: string;
  project_key: string;
  item_id: string | null;
  started_at: string | null;
  ended_at: string;
  mcp_session_id: string | null;
  provider: string | null;
  role: string;
  input: number | null;
  output: number | null;
};
const complete = (row: ChatFact) =>
  Number.isSafeInteger(row.input) && Number.isSafeInteger(row.output);
// Same five-minute clock allowance as the sync observations.
const SKEW_MS = 5 * 60_000;
function ownership(log: Source, turns: ChatFact[], canonical: string) {
  const matches = turns.filter((t) => t.mcp_session_id === log.session_id);
  const exact =
    turns.find((t) => t.id === log.key || t.id === log.session_id) ??
    (log.session_id !== canonical && matches.length === 1 ? matches[0] : undefined);
  if (exact) return complete(exact) ? 'covered' : 'uncovered';
  const time = Date.parse(log.at);
  const disjoint = turns.every(
    (t) =>
      !complete(t) ||
      (t.started_at &&
        (time < Date.parse(t.started_at) - SKEW_MS || time > Date.parse(t.ended_at) + SKEW_MS)),
  );
  return disjoint ? 'uncovered' : 'ambiguous';
}

type ChatGroup = {
  total: Total;
  uncertain: Counts;
  at: string;
  workspace: string | null;
  chat?: ChatFact;
};
export type ChatPage = {
  turn?: string;
  session?: string;
  groups?: [string, ChatGroup][];
  alias?: number;
  at?: string;
  key?: string;
};
export const HISTORY_KEY = 'usage_slots_backfill_v1';
function invalidatePage(db: Db, session: string | null = null) {
  db.sqlite
    .prepare(
      "UPDATE settings SET value=json_remove(value,'$.page') WHERE key=? AND json_type(value,'$.page') IS NOT NULL AND (? IS NULL OR json_extract(value,'$.page.session')=?)",
    )
    .run(HISTORY_KEY, session, session);
}

/** Losing or gaining a chat changes role evidence even without a priced turn.
 * Return surviving logs to their original source when pricing no longer owns them. */
export function refreshChatAliases(db: Db, now: string, aliases: string[]) {
  const sql = db.sqlite;
  invalidatePage(db);
  const priced = pricedChatSessions(db).priced;
  const write = slotWriter(db, now);
  for (const session of new Set(aliases)) {
    if (priced.has(session)) {
      const id = sql
        .prepare(
          'SELECT id FROM chat_turns WHERE ended_at IS NOT NULL AND (agent_session_id=? OR mcp_session_id=?) ORDER BY ended_at DESC LIMIT 1',
        )
        .pluck()
        .get(session, session) as string;
      if (id) rebuildChatSession(db, now, id);
      continue;
    }
    sql
      .prepare('INSERT INTO usage_turns SELECT * FROM usage_chat_logs WHERE session_id=?')
      .run(session);
    sql.prepare('DELETE FROM usage_chat_logs WHERE session_id=?').run(session);
    sql.prepare('DELETE FROM usage_slots WHERE session_id=?').run(session);
    const dates = sql
      .prepare('SELECT DISTINCT at FROM usage_turns WHERE session_id=?')
      .pluck()
      .all(session) as string[];
    for (const start of new Set(dates.map(quarterStart)))
      rebuildQuarter(db, start, write, new Set([session]));
  }
}

/** One projection from both durable sources. Never add a delta to a saved slot. */
export function rebuildChatSession(db: Db, now: string, id: string, page?: ChatPage) {
  const sql = db.sqlite;
  const canonical = sql
    .prepare(
      `SELECT coalesce(t.agent_session_id,t.mcp_session_id,t.id)
 FROM chat_turns t WHERE t.id=? AND t.ended_at IS NOT NULL AND (t.cost_usd IS NOT NULL OR EXISTS (
 SELECT 1 FROM chat_turns p WHERE p.agent_session_id=t.agent_session_id AND p.cost_usd IS NOT NULL))`,
    )
    .pluck()
    .get(id) as string | undefined;
  if (!canonical) return false;
  const session_id = canonical;
  const turns = sql
    .prepare(
      `SELECT t.id,c.project_key,c.item_id,t.started_at,t.ended_at,t.mcp_session_id,
 coalesce(t.reply_agent,t.agent,c.agent) provider,coalesce(json_extract(t.trigger_json,'$[0].chat_role'),c.role) role,
 CASE WHEN json_valid(t.usage_json) THEN json_extract(t.usage_json,'$.input_tokens') END input,
 CASE WHEN json_valid(t.usage_json) THEN json_extract(t.usage_json,'$.output_tokens') END output
 FROM chat_turns t JOIN chats c ON c.id=t.chat_id JOIN projects p ON p.key=c.project_key
 WHERE p.deleted_at IS NULL AND t.ended_at IS NOT NULL AND coalesce(t.agent_session_id,t.mcp_session_id,t.id)=?
 ORDER BY t.ended_at,t.id`,
    )
    .all(session_id) as ChatFact[];
  if (!page) invalidatePage(db, session_id);
  const aliases = [
    ...new Set([session_id, ...turns.flatMap((t) => (t.mcp_session_id ? [t.mcp_session_id] : []))]),
  ];
  const groups = new Map<string, ChatGroup>(page?.groups);
  function group(
    row: Pick<Total, 'project_key' | 'item_id' | 'link' | 'provider'>,
    at: string,
    workspace: string | null,
    chat?: ChatFact,
  ) {
    const quarter_start = quarterStart(at),
      key = row.project_key + quarter_start;
    const prior = groups.get(key);
    const value = prior ?? {
      total: {
        ...emptyCounts(),
        quarter_start,
        session_id,
        project_key: row.project_key,
        item_id: row.item_id,
        link: row.link,
        provider: row.provider,
      },
      uncertain: emptyCounts(),
      at,
      workspace,
      chat,
    };
    if (prior && at >= prior.at) {
      Object.assign(value.total, { item_id: row.item_id, link: row.link, provider: row.provider });
      value.at = at;
      value.workspace = workspace;
      value.chat = chat;
    }
    groups.set(key, value);
    return value;
  }
  for (const turn of page?.groups ? [] : turns) {
    if (!complete(turn)) continue;
    const { total } = group(
      {
        project_key: turn.project_key,
        item_id: turn.item_id,
        link: turn.item_id ? 'ticket' : 'overhead',
        provider: turn.provider === 'claude' ? 'claude-code' : (turn.provider ?? 'unknown'),
      },
      turn.ended_at,
      null,
      turn,
    );
    total.responses++;
    total.fresh_input += turn.input!;
    total.output += turn.output!;
  }
  // Both sources seek by alias and immutable activity key. A history step
  // checkpoints partial aggregates only. Live writes discard the stale page.
  const logs =
    sql.prepare(`SELECT *,client provider FROM usage_turns WHERE session_id=@session AND (at,key)>(@at,@key)
 UNION ALL SELECT *,client provider FROM usage_chat_logs WHERE session_id=@session AND (at,key)>(@at,@key)
 ORDER BY at,key LIMIT @limit`);
  let remaining = 256;
  for (let alias = page?.alias ?? 0; alias < aliases.length; alias++) {
    const rows = logs.iterate({
      session: aliases[alias],
      at: alias === page?.alias ? page.at : '',
      key: alias === page?.alias ? page.key : '',
      limit: page ? remaining : -1,
    }) as IterableIterator<Source>;
    for (const log of rows) {
      if (page && --remaining === 0)
        Object.assign(page, { turn: id, session: session_id, alias, at: log.at, key: log.key });
      const state = ownership(log, turns, session_id);
      if (state === 'covered') continue;
      const g = group(log, log.at, log.workspace);
      const counts = state === 'ambiguous' ? g.uncertain : g.total;
      counts.responses++;
      counts.fresh_input += log.fresh_input;
      counts.cached_input += log.cached_input;
      counts.cache_write += log.cache_write;
      counts.output += log.output;
    }
    if (page && remaining === 0) {
      page.groups = [...groups];
      return true;
    }
  }
  if (page) delete page.groups;
  sql
    .prepare('DELETE FROM usage_slots WHERE session_id IN (SELECT value FROM json_each(?))')
    .run(JSON.stringify(aliases));
  const write = slotWriter(db, now);
  for (const g of groups.values())
    write(g.total, g.at, g.workspace, g.chat?.role, g.chat?.mcp_session_id, g.uncertain);
  return true;
}
