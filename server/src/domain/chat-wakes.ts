/** DKT-430: durable, bounded event wakes for a hosted epic lead. */
import { randomUUID } from 'node:crypto';
import type { Db } from '../db/client.js';
import { projectPause } from './project-pause.js';
import { queueTurn } from './chat-turns.js';
import { SYSTEM_ACTOR, type EventInput, type WriteContext, type WritePath } from './write.js';

const QUIET_MS = 60_000;
const MAX_WAIT_MS = 120_000;
const HOUR_MS = 3_600_000;

type WakeRow = {
  id: string;
  chat_id: string;
  event_cursor: number;
  reason: string;
  event_type: string;
  at: string;
  turn_id: string | null;
};
type WakeState = {
  write: WritePath;
  hosted: Map<string, boolean>;
  hostedProjects: Map<string, boolean>;
  joining: Set<string>;
  timer: NodeJS.Timeout | null;
};
const states = new WeakMap<Db, WakeState>();

const wakeTypes = new Set([
  'question.answered',
  'item.created',
  'item.updated',
  'run.ended',
  'run.parked',
  'run.finished_partly',
  'run.wait_flagged',
  'run.resume_ready',
  'run.check_in_overdue',
  'run.status_updated',
]);

function eligibleType(w: WriteContext, input: EventInput): boolean {
  if (input.type === 'question.answered') return w.actor.kind === 'owner';
  if (input.type === 'item.updated') {
    const changed = input.data?.changed as Record<string, { new?: unknown }> | undefined;
    return typeof changed?.epic_id?.new === 'string';
  }
  if (input.type === 'run.status_updated') {
    // Ordinary status and heartbeat reports are bookkeeping. A stale or
    // producer-routed problem is a wake; DKT-413 can add worker_stalled here.
    return (
      input.data?.state === 'stale' ||
      input.data?.status === 'stale' ||
      input.data?.kind === 'stalled_chain' ||
      input.data?.problem_kind === 'stalled_chain' ||
      input.data?.route === 'producer'
    );
  }
  return wakeTypes.has(input.type);
}

function epicFor(w: WriteContext, itemId: string): { id: string; project: string } | null {
  const item = w.db.sqlite
    .prepare('SELECT id, epic_id, project_key, type FROM items WHERE id = ?')
    .get(itemId) as
    { id: string; epic_id: string | null; project_key: string; type: string } | undefined;
  if (!item) return null;
  const id = item.type === 'Epic' ? item.id : item.epic_id;
  return id ? { id, project: item.project_key } : null;
}

function hasHostedLead(w: WriteContext, epicId: string, state: WakeState): boolean {
  const cached = state.hosted.get(epicId);
  if (cached !== undefined) return cached;
  // DKT-436 claims the epic lead through the chat's registered MCP session.
  // An Orca lead on an epic chat does not satisfy this join.
  const hosted = !!w.db.sqlite
    .prepare(
      `SELECT 1 FROM chats c
       JOIN items e ON e.id = c.item_id AND e.status = 'progress'
       JOIN runs r ON r.item_id = e.id AND r.is_lead = 1
         AND r.state IN ('open','needs_input','parked') AND r.session_id IS NOT NULL
       JOIN chat_turns t ON t.chat_id = c.id AND t.mcp_session_id = r.session_id
       WHERE c.item_id = ? AND c.scope = 'epic' LIMIT 1`,
    )
    .get(epicId);
  state.hosted.set(epicId, hosted);
  return hosted;
}

function projectHasHostedChat(w: WriteContext, project: string, state: WakeState): boolean {
  const cached = state.hostedProjects.get(project);
  if (cached !== undefined) return cached;
  const hosted = !!w.db.sqlite
    .prepare(
      `SELECT 1 FROM chats c
       JOIN items e ON e.id = c.item_id AND e.status = 'progress'
       JOIN runs r ON r.item_id = e.id AND r.is_lead = 1
         AND r.state IN ('open','needs_input','parked') AND r.session_id IS NOT NULL
       JOIN chat_turns t ON t.chat_id = c.id AND t.mcp_session_id = r.session_id
       WHERE c.project_key = ? AND c.scope = 'epic' LIMIT 1`,
    )
    .get(project);
  state.hostedProjects.set(project, hosted);
  return hosted;
}

function trigger(rows: WakeRow[]) {
  return {
    type: 'wake',
    event_cursor: rows[0]!.event_cursor,
    events: rows.map((row) => ({
      type: row.event_type,
      event_cursor: row.event_cursor,
      reason: row.reason,
      at: row.at,
    })),
  };
}

function pending(db: Db): WakeRow[] {
  return db.sqlite
    .prepare('SELECT * FROM chat_wakes WHERE turn_id IS NULL ORDER BY at,event_cursor')
    .all() as WakeRow[];
}

function dueAt(rows: WakeRow[]): number {
  return Math.min(
    Date.parse(rows[0]!.at) + MAX_WAIT_MS,
    Date.parse(rows[rows.length - 1]!.at) + QUIET_MS,
  );
}

function group(rows: WakeRow[]): Map<string, WakeRow[]> {
  const byChat = new Map<string, WakeRow[]>();
  for (const row of rows) {
    const group = byChat.get(row.chat_id) ?? [];
    group.push(row);
    byChat.set(row.chat_id, group);
  }
  return byChat;
}

function queueWakeTurn(w: WriteContext, chatId: string, rows: WakeRow[], state: WakeState) {
  state.joining.add(chatId);
  try {
    return queueTurn(w, chatId, trigger(rows));
  } finally {
    state.joining.delete(chatId);
  }
}

function joinPendingTurn(
  w: WriteContext,
  chatId: string,
  projectKey: string | null | undefined,
  state: WakeState,
): void {
  if (state.joining.has(chatId) || !projectKey || projectPause(w.db, projectKey)) return;
  const rows = w.db.sqlite
    .prepare(
      'SELECT * FROM chat_wakes WHERE chat_id = ? AND turn_id IS NULL ORDER BY at,event_cursor',
    )
    .all(chatId) as WakeRow[];
  if (rows.length === 0) return;
  const queued = w.db.sqlite
    .prepare("SELECT id FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
    .get(chatId);
  if (!queued) return;
  const turn = queueWakeTurn(w, chatId, rows, state);
  for (const row of rows) w.update('chat_wakes', row.id, { turn_id: turn.id, queued_at: w.now });
  schedule(state);
}

function schedule(state: WakeState, backoff = false): void {
  if (state.timer) clearTimeout(state.timer);
  const groups = group(pending(state.write.db));
  if (groups.size === 0) {
    state.timer = null;
    return;
  }
  const next = Math.min(...[...groups.values()].map(dueAt));
  const now = state.write.now().getTime();
  const delay = next <= now && backoff ? QUIET_MS : Math.max(1, next - now);
  state.timer = setTimeout(() => {
    flushDueWakes(state.write);
    schedule(state, true);
  }, delay);
  state.timer.unref();
}

/** Called only after the source event has been appended in its write transaction. */
export function projectWakeEvent(w: WriteContext, input: EventInput, cursor: number): void {
  const state = states.get(w.db);
  if (!state) return;
  // Invalidation is memory-only. The common event write pays no SQL query.
  if (input.type === 'chat.updated') {
    if (input.project_key) state.hostedProjects.delete(input.project_key);
    for (const ref of input.objects ?? []) {
      if (ref.kind === 'chat' && ref.id.startsWith('ch_e_')) {
        state.hosted.delete(ref.id.slice(5));
        joinPendingTurn(w, ref.id, input.project_key, state);
      }
    }
    return;
  }
  if (
    input.item_id &&
    [
      'claim.granted',
      'claim.released',
      'run.ended',
      'run.status_updated',
      'item.status_changed',
    ].includes(input.type)
  )
    state.hosted.delete(input.item_id);
  if (
    input.project_key &&
    [
      'claim.granted',
      'claim.released',
      'run.ended',
      'run.status_updated',
      'item.status_changed',
    ].includes(input.type)
  )
    state.hostedProjects.delete(input.project_key);
  if (!wakeTypes.has(input.type) || !eligibleType(w, input) || !input.item_id) return;
  if (input.project_key && !projectHasHostedChat(w, input.project_key, state)) return;
  const epic = epicFor(w, input.item_id);
  if (!epic || (input.project_key && input.project_key !== epic.project)) return;
  if (projectPause(w.db, epic.project) || !hasHostedLead(w, epic.id, state)) return;
  const chatId = `ch_e_${epic.id}`;
  const id = `cw_${randomUUID()}`;
  w.insert('chat_wakes', {
    id,
    chat_id: chatId,
    event_cursor: cursor,
    reason: input.summary,
    event_type: input.type,
    at: w.now,
    turn_id: null,
    queued_at: null,
    launched: false,
  });
  const queued = w.db.sqlite
    .prepare("SELECT id FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
    .get(chatId) as { id: string } | undefined;
  if (queued) {
    // The existing turn has not started. Add this wake without consuming an
    // hourly wake launch; queueTurn owns trigger mutation and its audit event.
    const turn = queueWakeTurn(
      w,
      chatId,
      [
        {
          id,
          chat_id: chatId,
          event_cursor: cursor,
          reason: input.summary,
          event_type: input.type,
          at: w.now,
          turn_id: null,
        },
      ],
      state,
    );
    w.update('chat_wakes', id, { turn_id: turn.id, queued_at: w.now });
  } else {
    schedule(state);
  }
}

/** Flush due batches inside the ordinary write path; tests drive this with a fake clock. */
export function flushDueWakes(write: WritePath): number {
  const groups = group(pending(write.db));
  let started = 0;
  for (const [chatId, rows] of groups) {
    if (write.now().getTime() < dueAt(rows)) continue;
    const result = write.run(
      {
        actor: SYSTEM_ACTOR,
        operation: 'chat.wake',
        args: { chatId, cursor: rows.at(-1)!.event_cursor },
      },
      (w) => {
        const chat = w.db.sqlite
          .prepare('SELECT project_key,item_id FROM chats WHERE id = ?')
          .get(chatId) as { project_key: string; item_id: string | null } | undefined;
        const state = states.get(w.db);
        if (
          !chat?.item_id ||
          !state ||
          projectPause(w.db, chat.project_key) ||
          !hasHostedLead(w, chat.item_id, state)
        )
          return false;
        const queued = w.db.sqlite
          .prepare("SELECT id FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
          .get(chatId) as { id: string } | undefined;
        const cap =
          (
            w.db.sqlite
              .prepare('SELECT wakes_per_hour FROM chat_settings WHERE project_key = ?')
              .get(chat.project_key) as { wakes_per_hour: number } | undefined
          )?.wakes_per_hour ?? 6;
        const launched = (
          w.db.sqlite
            .prepare(
              'SELECT count(*) AS n FROM chat_wakes WHERE chat_id = ? AND launched = 1 AND queued_at > ?',
            )
            .get(chatId, new Date(Date.parse(w.now) - HOUR_MS).toISOString()) as { n: number }
        ).n;
        if (!queued && launched >= cap) return false;
        const turn = queueWakeTurn(w, chatId, rows, state);
        for (const [index, row] of rows.entries())
          w.update('chat_wakes', row.id, {
            turn_id: turn.id,
            queued_at: w.now,
            launched: !queued && index === 0,
          });
        return !queued;
      },
    );
    if (result.result) started++;
  }
  return started;
}

/** Install after the runtime's write path is ready; one startup scan recovers pending wakes. */
export function startChatWakes(write: WritePath): () => void {
  const state: WakeState = {
    write,
    hosted: new Map(),
    hostedProjects: new Map(),
    joining: new Set(),
    timer: null,
  };
  states.set(write.db, state);
  schedule(state);
  return () => {
    if (state.timer) clearTimeout(state.timer);
    states.delete(write.db);
  };
}
