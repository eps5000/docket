/** DKT-430: durable, bounded event wakes for a hosted epic lead. */
import { createHash, randomUUID } from 'node:crypto';
import type { Problem } from '@docket/shared';
import type { Db } from '../db/client.js';
import { projectPause } from './project-pause.js';
import { queueTurn } from './chat-turns.js';
import { producerWakeProblem } from './needs-you-routing.js';
import { SYSTEM_ACTOR, type EventInput, type WriteContext, type WritePath } from './write.js';

const QUIET_MS = 60_000;
const MAX_WAIT_MS = 120_000;
const HOUR_MS = 3_600_000;
const ACTIVE_EPIC_SQL = "e.status NOT IN ('done','canceled')";

type WakeRow = {
  id: string;
  chat_id: string;
  event_cursor: number;
  source_key?: string | null;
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
  reconcileTimer: NodeJS.Timeout | null;
  stopScan?: () => void;
  onError?: (error: unknown) => void;
};
const states = new WeakMap<Db, WakeState>();

const wakeTypes = new Set([
  'question.answered',
  'question.answers_sent',
  'question.discussion_started',
  'item.created',
  'item.updated',
  'run.ended',
  'run.parked',
  'run.finished_partly',
  'run.wait_flagged',
  'run.resume_ready',
  'run.check_in_overdue',
  'worker.updated',
  'producer_note.added',
]);

function eligibleType(w: WriteContext, input: EventInput): boolean {
  if (input.type === 'worker.updated') return input.data?.wake_reason === 'worker_stalled';
  // DKT-686: a lost worker that Docket starts again needs nobody.
  if (input.type === 'run.ended') return !input.data?.restarted_run_id;
  // DKT-650: an answer that waits for *Send* or the 2 minutes wakes nobody yet;
  // `question.answers_sent` does when it goes.
  if (input.type === 'question.answered') return w.actor.kind === 'owner' && !input.data?.held;
  if (input.type === 'question.answers_sent') return w.actor.kind === 'owner';
  // DKT-608: the owner wants to talk; its summary carries none of the owner's words.
  if (input.type === 'question.discussion_started') return w.actor.kind === 'owner';
  if (input.type === 'item.updated') {
    const changed = input.data?.changed as Record<string, { new?: unknown }> | undefined;
    return typeof changed?.epic_id?.new === 'string';
  }
  if (input.type === 'run.check_in_overdue')
    return (input.data?.route as { actor?: string } | undefined)?.actor === 'producer';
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
       JOIN items e ON e.id = c.item_id AND ${ACTIVE_EPIC_SQL}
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
       JOIN items e ON e.id = c.item_id AND ${ACTIVE_EPIC_SQL}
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
    try {
      flushDueWakes(state.write);
    } catch (error) {
      state.onError?.(error);
    } finally {
      schedule(state, true);
    }
  }, delay);
  state.timer.unref();
}

function recordWake(
  w: WriteContext,
  state: WakeState,
  chatId: string,
  cursor: number,
  reason: string,
  eventType: string,
  sourceKey: string | null = null,
): void {
  const id = `cw_${randomUUID()}`;
  w.insert('chat_wakes', {
    id,
    chat_id: chatId,
    event_cursor: cursor,
    source_key: sourceKey,
    reason,
    event_type: eventType,
    at: w.now,
    turn_id: null,
    queued_at: null,
    launched: false,
  });
  const queued = w.db.sqlite
    .prepare("SELECT id FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
    .get(chatId) as { id: string } | undefined;
  if (queued) {
    const turn = queueWakeTurn(
      w,
      chatId,
      [
        {
          id,
          chat_id: chatId,
          event_cursor: cursor,
          reason,
          event_type: eventType,
          at: w.now,
          turn_id: null,
        },
      ],
      state,
    );
    w.update('chat_wakes', id, { turn_id: turn.id, queued_at: w.now });
  } else schedule(state);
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
  if (
    w.actor.session_id &&
    w.db.sqlite
      .prepare(
        "SELECT 1 FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open','needs_input','parked') AND session_id = ?",
      )
      .get(epic.id, w.actor.session_id)
  )
    return;
  if (
    epic.id === input.item_id &&
    ['run.ended', 'run.parked', 'run.finished_partly'].includes(input.type) &&
    // DKT-531: a worker that the producer requested on the epic itself is not its own run.
    !w.db.sqlite
      .prepare("SELECT 1 FROM dispatches WHERE run_id = ? AND requested_by = 'producer'")
      .get(input.data?.run_id ?? null)
  )
    return;
  if (projectPause(w.db, epic.project) || !hasHostedLead(w, epic.id, state)) return;
  recordWake(
    w,
    state,
    `ch_e_${epic.id}`,
    cursor,
    input.type === 'worker.updated' ? 'worker_stalled' : input.summary,
    input.type,
  );
}

function derivedKey(w: WriteContext, chatId: string, problem: Problem): string {
  // A new run-bound write starts a new quiet episode even if the run's last
  // signal time did not change. Other problem kinds use their observed time.
  const lastRunEvent =
    problem.kind === 'stale_run' && problem.run_id
      ? (
          w.db.sqlite
            .prepare('SELECT max(seq) AS seq FROM events WHERE run_id = ?')
            .get(problem.run_id) as { seq: number | null }
        ).seq
      : null;
  return createHash('sha256')
    .update(
      JSON.stringify([chatId, problem.kind, problem.id, problem.observed_at ?? '', lastRunEvent]),
    )
    .digest('hex');
}

/** Reconcile the real read-derived problem set; the timer calls this off the event hot path. */
export function reconcileDerivedWakes(write: WritePath, problems: readonly Problem[]): number {
  let recorded = 0;
  for (const problem of problems) {
    if (!problem.id || problem.acknowledged || !producerWakeProblem(problem)) continue;
    const result = write.run(
      { actor: SYSTEM_ACTOR, operation: 'chat.wake-derived', args: { problem: problem.id } },
      (w) => {
        const state = states.get(w.db);
        const epic = epicFor(w, problem.item_id!);
        if (!state || !epic || (problem.kind === 'stale_run' && epic.id === problem.item_id))
          return false;
        if (
          projectPause(w.db, epic.project) ||
          !projectHasHostedChat(w, epic.project, state) ||
          !hasHostedLead(w, epic.id, state)
        )
          return false;
        const chatId = `ch_e_${epic.id}`;
        const sourceKey = derivedKey(w, chatId, problem);
        if (w.db.sqlite.prepare('SELECT 1 FROM chat_wakes WHERE source_key = ?').get(sourceKey))
          return false;
        const cursor = w.event({
          type: 'chat.updated',
          summary: `Problem routed to the producer: ${problem.reason}`,
          item_id: problem.item_id,
          project_key: epic.project,
          objects: [{ kind: 'chat', id: chatId }],
          data: { problem_id: problem.id, kind: problem.kind, source_key: sourceKey },
        });
        recordWake(w, state, chatId, cursor, problem.reason, `problem.${problem.kind}`, sourceKey);
        return true;
      },
    );
    if (result.result && !result.replayed) recorded++;
  }
  return recorded;
}

/** Flush due batches inside the ordinary write path; tests drive this with a fake clock. */
export function flushDueWakes(write: WritePath): number {
  const groups = group(pending(write.db));
  let started = 0;
  for (const [chatId, snapshot] of groups) {
    if (write.now().getTime() < dueAt(snapshot)) continue;
    const cursors = snapshot.map((row) => row.event_cursor);
    const key = `chat_wake_${createHash('sha256')
      .update(JSON.stringify([chatId, cursors]))
      .digest('hex')}`;
    const result = write.run(
      {
        actor: SYSTEM_ACTOR,
        operation: 'chat.wake',
        args: { chatId, cursors },
        idempotencyKey: key,
        idempotencyOnNoop: false,
      },
      (w) => {
        const rows = w.db.sqlite
          .prepare(
            'SELECT * FROM chat_wakes WHERE chat_id = ? AND turn_id IS NULL ORDER BY at,event_cursor',
          )
          .all(chatId) as WakeRow[];
        // A second process may have consumed this snapshot, or another event
        // may have extended the quiet window. Never queue from the stale read.
        if (
          rows.length !== cursors.length ||
          rows.some((row, i) => row.event_cursor !== cursors[i]) ||
          write.now().getTime() < dueAt(rows)
        )
          return false;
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
    if (result.result && !result.replayed) started++;
  }
  return started;
}

/** Install after the runtime's write path is ready; one startup scan recovers pending wakes. */
export function startChatWakes(
  write: WritePath,
  readProblems?: (
    project: string,
    hostedEpicIds: readonly string[],
  ) => {
    problems: readonly Problem[];
    nextDeadlineAt: number | null;
  },
  onError?: (error: unknown) => void,
): () => void {
  const state: WakeState = {
    write,
    hosted: new Map(),
    hostedProjects: new Map(),
    joining: new Set(),
    timer: null,
    reconcileTimer: null,
    onError,
  };
  states.set(write.db, state);
  schedule(state);
  if (readProblems) {
    let lastSeq = -1;
    let lastScanAt = -Infinity;
    let nextDeadlineAt: number | null = null;
    let priorProjects = '';
    let scanning = false;
    let stopped = false;
    const scan = async () => {
      if (scanning || stopped) return;
      scanning = true;
      try {
        const hosted = write.db.sqlite
          .prepare(
            `SELECT DISTINCT c.project_key, e.id AS epic_id FROM chats c JOIN items e ON e.id = c.item_id AND ${ACTIVE_EPIC_SQL}
           JOIN runs r ON r.item_id = e.id AND r.is_lead = 1 AND r.state IN ('open','needs_input','parked')
           JOIN chat_turns t ON t.chat_id = c.id AND t.mcp_session_id = r.session_id
           WHERE c.scope = 'epic' ORDER BY c.project_key, e.id`,
          )
          .all() as { project_key: string; epic_id: string }[];
        const projects = new Map<string, string[]>();
        for (const row of hosted) {
          const ids = projects.get(row.project_key) ?? [];
          ids.push(row.epic_id);
          projects.set(row.project_key, ids);
        }
        const now = write.now().getTime();
        const seq =
          (
            write.db.sqlite
              .prepare("SELECT max(seq) AS seq FROM events WHERE type <> 'chat.updated'")
              .get() as { seq: number | null }
          ).seq ?? 0;
        const projectKey = hosted.map((row) => `${row.project_key}:${row.epic_id}`).join('\0');
        if (
          lastSeq === seq &&
          priorProjects === projectKey &&
          now - lastScanAt < 300_000 &&
          (nextDeadlineAt === null || now < nextDeadlineAt)
        )
          return;
        let deadline: number | null = null;
        for (const [index, [project, epicIds]] of [...projects].entries()) {
          if (index) await new Promise<void>((resolve) => setImmediate(resolve));
          if (stopped) return;
          const result = readProblems(project, epicIds);
          reconcileDerivedWakes(write, result.problems);
          if (result.nextDeadlineAt !== null)
            deadline =
              deadline === null ? result.nextDeadlineAt : Math.min(deadline, result.nextDeadlineAt);
        }
        lastSeq = seq;
        lastScanAt = now;
        nextDeadlineAt = deadline;
        priorProjects = projectKey;
      } catch (error) {
        onError?.(error);
      } finally {
        scanning = false;
      }
    };
    void scan();
    state.reconcileTimer = setInterval(() => void scan(), 30_000);
    state.reconcileTimer.unref();
    const priorStop = () => {
      stopped = true;
    };
    state.stopScan = priorStop;
  }
  return () => {
    state.stopScan?.();
    if (state.timer) clearTimeout(state.timer);
    if (state.reconcileTimer) clearInterval(state.reconcileTimer);
    states.delete(write.db);
  };
}
