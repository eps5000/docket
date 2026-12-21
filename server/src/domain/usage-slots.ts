import { NOTICE_ROLES, normalizeWorkspace, type NoticeRole } from '@docket/shared';
import { ulid } from 'ulid';
import type { Db } from '../db/client.js';
import type { usage_slots } from '../db/schema.js';
import { usageSetting } from './usage.js';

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
      'SELECT * FROM usage_slots WHERE quarter_start>=? AND quarter_start<? ORDER BY quarter_start,session_id',
    )
    .all(from, to) as Slot[];
}

function knownRole(value: string | null): NoticeRole | undefined {
  return NOTICE_ROLES.find((role) => role === value);
}

/** Prepare once per upload or history step. Never copy labels or workspaces into a slot. */
export function slotWriter(db: Db, now: string) {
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
 ON CONFLICT(session_id,quarter_start) DO UPDATE SET project_key=excluded.project_key,item_id=excluded.item_id,
 provider=excluded.provider,link=excluded.link,role=excluded.role,responses=excluded.responses,
 fresh_input=excluded.fresh_input,cached_input=excluded.cached_input,cache_write=excluded.cache_write,
 output=excluded.output,updated_at=excluded.updated_at`);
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
    save.run({
      ...total,
      role: roleOf(total, at, workspace, chatRole, alias),
      now,
      id: (workspace === null ? 'usc_' : 'usl_') + ulid(),
    });
  };
}

/** SQLite's single max selects the latest response's attribution, with key as tie-breaker.
 * The storage key permits just one attribution per session-quarter. Sum every response. */
export function rebuildQuarter(
  db: Db,
  start: string,
  write: ReturnType<typeof slotWriter>,
  scope: Set<string> | { after?: string },
) {
  const end = new Date(Date.parse(start) + QUARTER_MS).toISOString();
  const live = scope instanceof Set;
  const limit = 8;
  const rows = db.sqlite
    .prepare(
      `SELECT project_key,item_id,session_id,client provider,link,workspace,at,
 max(at||key) latest,count(*) responses,sum(fresh_input) fresh_input,sum(cached_input) cached_input,
 sum(cache_write) cache_write,sum(output) output FROM usage_turns
 WHERE at>=? AND at<? AND session_id>? GROUP BY session_id ORDER BY session_id LIMIT ?`,
    )
    .all(start, end, live ? '' : (scope.after ?? ''), live ? -1 : limit + 1) as (Omit<
    Total,
    'quarter_start'
  > & {
    workspace: string;
    at: string;
    latest: string;
  })[];
  const more = !live && rows.length > limit;
  if (more) rows.pop();
  for (const { workspace, at, ...row } of rows) {
    if (!live || scope.has(row.session_id)) write({ ...row, quarter_start: start }, at, workspace);
  }
  return more ? rows.at(-1)!.session_id : null;
}

/** Mirror the existing chat finish and upload exclusion. A priced chat takes
 * over both CLI aliases, including any log slots built before it was priced.
 * ACP already folds cache reads and writes into input_tokens. */
export function rebuildChatSession(db: Db, now: string, id: string) {
  const sql = db.sqlite;
  const source = sql
    .prepare(
      `SELECT coalesce(agent_session_id,mcp_session_id,id) session_id,mcp_session_id,ended_at
 FROM chat_turns WHERE id=? AND cost_usd IS NOT NULL`,
    )
    .get(id) as
    { session_id: string; mcp_session_id: string | null; ended_at: string | null } | undefined;
  if (!source) return;
  const { session_id, mcp_session_id, ended_at } = source;
  sql
    .prepare("DELETE FROM usage_slots WHERE session_id IN (?,?) AND id GLOB 'usl_*'")
    .run(session_id, mcp_session_id);
  if (!ended_at) return;
  const start = quarterStart(ended_at);
  const end = new Date(Date.parse(start) + QUARTER_MS).toISOString();
  const rows = sql
    .prepare(
      `SELECT c.project_key,c.item_id,t.ended_at,t.mcp_session_id,
 coalesce(t.reply_agent,t.agent,c.agent) provider,coalesce(json_extract(t.trigger_json,'$[0].chat_role'),c.role) role,
 json_extract(t.usage_json,'$.input_tokens') input,json_extract(t.usage_json,'$.output_tokens') output
 FROM chat_turns t JOIN chats c ON c.id=t.chat_id JOIN projects p ON p.key=c.project_key
 WHERE p.deleted_at IS NULL AND t.cost_usd IS NOT NULL AND t.ended_at>=? AND t.ended_at<?
 AND coalesce(t.agent_session_id,t.mcp_session_id,t.id)=? AND json_valid(t.usage_json)
 ORDER BY t.ended_at,t.id`,
    )
    .all(start, end, session_id) as {
    project_key: string;
    item_id: string | null;
    ended_at: string;
    mcp_session_id: string | null;
    provider: string | null;
    role: string;
    input: number | null;
    output: number | null;
  }[];
  const complete = rows.filter(
    (r) => Number.isSafeInteger(r.input) && Number.isSafeInteger(r.output),
  );
  const last = complete.at(-1);
  if (!last) return;
  slotWriter(db, now)(
    {
      session_id,
      quarter_start: start,
      project_key: last.project_key,
      item_id: last.item_id,
      link: last.item_id ? 'ticket' : 'overhead',
      provider: last.provider === 'claude' ? 'claude-code' : (last.provider ?? 'unknown'),
      responses: complete.length,
      fresh_input: complete.reduce((n, r) => n + r.input!, 0),
      cached_input: 0,
      cache_write: 0,
      output: complete.reduce((n, r) => n + r.output!, 0),
    },
    last.ended_at,
    null,
    last.role,
    last.mcp_session_id,
  );
}
