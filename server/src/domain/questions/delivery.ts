/**
 * How an answer gets to its agent (DKT-306): when it is ready, handing it over
 * once, the state of the run that waits, and the coordinator's relay.
 * DKT-665 moved today's rules here; DKT-650 and DKT-668 extend them.
 * What one read shows of it is in `shown.ts`.
 *
 * `questions.relay_id` names the relay an answer went with; acknowledging,
 * undoing and the item page go by it, never by "the newest relay".
 */
import { ToolError, type QuestionChoice, type QuestionReach } from '@docket/shared';
import {
  notImplemented,
  type MessagesService,
  type ReadContext,
  type ReceiptContext,
  type ServiceDeps,
} from '../contracts.js';
import { newId } from '../ids.js';
import { getRun, ms, requireItem } from '../model.js';
import { parseQuestionChoice } from '../question-form.js';
import type { InverseOp, WriteContext } from '../write.js';
import { mayRead, recordedCoordinator, type QuestionCaller } from './rights.js';
import type { StoredQuestion } from './state.js';

/** One answer an agent may have now, complete by itself. */
export interface ReadyAnswer {
  question_id: string;
  item_id: string;
  question: string;
  answer: string;
  /** Null for a free text and for "None of these", which `answer` says. */
  choice: QuestionChoice | null;
  reach: QuestionReach | null;
  answered_at: string;
  /** The answer the agent was given before, when the owner changed it. */
  changed_from: string | null;
}

/** The item's answers nobody was given yet, in the order their questions were asked. */
export function unreadAnswers(r: ReadContext, itemId: string): StoredQuestion[] {
  return r.db.sqlite
    .prepare(
      `SELECT * FROM questions WHERE item_id = ? AND answered_at IS NOT NULL
       AND read_by_agent_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at, id`,
    )
    .all(itemId) as StoredQuestion[];
}

/** How far an answer applies: smaller than the question's reach when the owner chose so. */
export const reachOf = (q: StoredQuestion) => q.answer_reach ?? q.reach;

/**
 * Every ready answer on the item that the caller may read and nobody was given
 * yet, the oldest question first. A saved answer is ready at once until DKT-650.
 */
export function readyAnswers(
  r: ReadContext,
  deps: ServiceDeps,
  itemId: string,
  run: QuestionCaller,
): ReadyAnswer[] {
  return unreadAnswers(r, itemId)
    .filter((q) => mayRead(r, deps, run, q))
    .map((q) => ({
      question_id: q.id,
      item_id: q.item_id,
      question: q.text,
      answer: q.answer!,
      choice: parseQuestionChoice(q.answer_choice),
      reach: reachOf(q),
      answered_at: q.answered_at!,
      changed_from: null, // DKT-668
    }));
}

/** Mark these answers as given to the caller, each once. Bookkeeping, not an event. */
export function give(
  r: ReceiptContext,
  _deps: ServiceDeps,
  answers: readonly Pick<ReadyAnswer, 'question_id'>[],
  _run: QuestionCaller,
): void {
  const sql = r.db.sqlite;
  for (const { question_id } of answers) {
    const q = sql.prepare('SELECT id, run_id FROM questions WHERE id = ?').get(question_id) as Pick<
      StoredQuestion,
      'id' | 'run_id'
    >;
    sql.prepare('UPDATE questions SET read_by_agent_at = ? WHERE id = ?').run(r.now, q.id);
    if (q.run_id && !stillWaits(r, q.run_id)) {
      sql
        .prepare(
          "UPDATE runs SET state = 'open', updated_at = ? WHERE id = ? AND state = 'needs_input'",
        )
        .run(r.now, q.run_id);
    }
  }
}

/** *Send these now*: every saved answer of the epic (or ticket without one) is ready. */
export function sendNow(_w: WriteContext, _deps: ServiceDeps, _epicId: string): void {
  notImplemented('questions.sendNow')();
}

/** When the next saved answer of the epic is ready by itself; null when none waits. */
export function nextReadyAt(_r: ReadContext, _deps: ServiceDeps, _epicId: string): string | null {
  return notImplemented('questions.nextReadyAt')();
}

/**
 * A question was asked: its run may now wait for the owner. Returns what undoing
 * restores: nothing today, because an agent's question can't be undone.
 */
export function asked(
  w: WriteContext,
  _deps: ServiceDeps,
  { run_id: boundRunId }: StoredQuestion,
): InverseOp[] {
  const run = boundRunId ? (w.get('runs', boundRunId) as { state: string } | undefined) : undefined;
  if (boundRunId && run?.state === 'open') w.update('runs', boundRunId, { state: 'needs_input' });
  return [];
}

/**
 * An answer came in, changed or was undone: the state of its run and the
 * coordinator's relay. The run still waits until it reads the answer (`give`).
 *
 * It is called after the answer's own event, so what Undo restores goes with
 * the event written here, as the relay does; it returns only what no event holds.
 */
export function answerIn(w: WriteContext, _deps: ServiceDeps, q: StoredQuestion): InverseOp[] {
  if (q.answered_at === null) return []; // Undone, and its relay went with it.
  const item = requireItem(w.db, q.item_id);
  const askingRun = q.run_id ? getRun(w.db, q.run_id) : undefined;
  const coordinator = recordedCoordinator(askingRun);
  if (coordinator) {
    const relayId = newId('qrl', ms(w.now));
    const relayInverse = w.insert('question_relays', {
      id: relayId,
      question_id: q.id,
      coordinator: coordinator.name,
      state: 'pending',
      attempt_count: 0,
      acknowledged_at: null,
    });
    const withRelay = w.update('questions', q.id, { relay_id: relayId });
    w.event({
      type: 'question.relayed',
      summary: `Answer relay ${relayId} for asking run ${q.run_id} ready for named coordinator ${coordinator.name}`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        question_id: q.id,
        relay_id: relayId,
        coordinator: coordinator.name,
        run_id: q.run_id,
      },
      objects: [{ kind: 'question', id: q.id }],
      inverse: [relayInverse, withRelay],
    });
  }
  return [];
}

/**
 * Whether a run still waits for the owner: a question it asked is open, or the
 * answer to one is unread. DKT-650 decides here which open questions count.
 */
function stillWaits(w: Pick<WriteContext, 'db'>, runId: string): boolean {
  const waitsFor = w.db.sqlite
    .prepare(
      `SELECT 1 FROM questions WHERE run_id = ? AND withdrawn_at IS NULL
       AND (answered_at IS NULL OR read_by_agent_at IS NULL) LIMIT 1`,
    )
    .get(runId);
  return waitsFor !== undefined;
}

/**
 * `q` was withdrawn or dismissed, and is stored so: its run goes on, unless it
 * still waits for something else. Returns what undoing restores. Takes no
 * `deps`: closing an item has none to give.
 */
export function withdrawn(w: WriteContext, q: StoredQuestion): InverseOp[] {
  const run = q.run_id ? getRun(w.db, q.run_id) : undefined;
  if (run?.state !== 'needs_input' || stillWaits(w, run.id)) return [];
  return [w.update('runs', run.id, { state: 'open' })];
}

/** The coordinator read its relay. It covers every answer that went with it. */
export function acknowledgeRelay(
  w: WriteContext,
  _deps: ServiceDeps,
  input: Parameters<MessagesService['acknowledgeRelay']>[1],
): ReturnType<MessagesService['acknowledgeRelay']> {
  if (w.actor.kind !== 'agent' || w.actor.label !== input.coordinator) {
    throw new ToolError('forbidden', 'Only the named coordinator can acknowledge this relay.');
  }
  const relay = w.db.sqlite
    .prepare('SELECT * FROM question_relays WHERE question_id = ? AND coordinator = ?')
    .get(input.question_id, input.coordinator) as
    | { id: string; state: string; acknowledged_at: string | null; attempt_count: number }
    | undefined;
  if (!relay || relay.state === 'withdrawn')
    throw new ToolError('not_found', 'No active relay for this coordinator.');
  const q = w.db.sqlite
    .prepare('SELECT item_id, run_id FROM questions WHERE id = ?')
    .get(input.question_id) as { item_id: string; run_id: string | null } | undefined;
  if (!q) throw new ToolError('not_found', 'Question no longer exists.');
  const item = requireItem(w.db, q.item_id);
  const askingRun = q.run_id ? getRun(w.db, q.run_id) : undefined;
  const coordinator = recordedCoordinator(askingRun);
  if (
    coordinator?.name !== input.coordinator ||
    coordinator.dispatch_id !== input.dispatch_id ||
    !w.actor.session_id ||
    coordinator.session_id !== w.actor.session_id
  ) {
    throw new ToolError('forbidden', 'This name is not a registered coordinator for the question.');
  }
  if (relay.acknowledged_at)
    return {
      question_id: input.question_id,
      coordinator: input.coordinator,
      acknowledged_at: relay.acknowledged_at,
    };
  if (relay.attempt_count === 0)
    throw new ToolError('conflict', 'No delivery attempt has been recorded for this relay.');
  w.update('question_relays', relay.id, { state: 'acknowledged', acknowledged_at: w.now });
  w.event({
    type: 'question.relay_acknowledged',
    summary: `${input.coordinator} acknowledged the answer relay`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      question_id: input.question_id,
      relay_id: relay.id,
      coordinator: input.coordinator,
    },
    objects: [{ kind: 'question', id: input.question_id }],
  });
  return {
    question_id: input.question_id,
    coordinator: input.coordinator,
    acknowledged_at: w.now,
  };
}

/** The installed relay tried to send one. After this, the next answer gets a new relay. */
export function recordRelayAttempt(
  w: WriteContext,
  _deps: ServiceDeps,
  input: Parameters<MessagesService['recordRelayAttempt']>[1],
): ReturnType<MessagesService['recordRelayAttempt']> {
  if (w.actor.kind !== 'agent' || w.actor.client !== 'docket-relay') {
    throw new ToolError('forbidden', 'Only the Docket relay client records delivery attempts.');
  }
  const relay = w.db.sqlite
    .prepare('SELECT * FROM question_relays WHERE id = ?')
    .get(input.relay_id) as
    | {
        id: string;
        question_id: string;
        coordinator: string;
        state: 'pending' | 'acknowledged' | 'withdrawn';
        attempt_count: number;
      }
    | undefined;
  if (!relay || relay.state === 'withdrawn')
    throw new ToolError('not_found', 'No active answer relay.');
  const q = w.db.sqlite
    .prepare('SELECT item_id, run_id, answered_at, withdrawn_at FROM questions WHERE id = ?')
    .get(relay.question_id) as
    | {
        item_id: string;
        run_id: string | null;
        answered_at: string | null;
        withdrawn_at: string | null;
      }
    | undefined;
  const run = q?.run_id ? getRun(w.db, q.run_id) : undefined;
  const orchestrator = recordedCoordinator(run);
  if (
    !q?.answered_at ||
    q.withdrawn_at ||
    orchestrator?.name !== relay.coordinator ||
    orchestrator.dispatch_id !== input.dispatch_id
  ) {
    throw new ToolError('conflict', 'Relay target or answered question is no longer current.');
  }
  const seen = w.db.sqlite
    .prepare(
      "SELECT 1 FROM events WHERE type = 'question.relay_attempted' AND json_extract(data, '$.relay_id') = ? AND json_extract(data, '$.attempt_key') = ? LIMIT 1",
    )
    .get(relay.id, input.attempt_key);
  if (seen || relay.state === 'acknowledged') {
    return { relay_id: relay.id, attempt_count: relay.attempt_count, state: relay.state };
  }
  const next = relay.attempt_count + 1;
  w.update('question_relays', relay.id, { attempt_count: next });
  w.event({
    type: 'question.relay_attempted',
    summary: 'Attempted a bounded answer relay',
    item_id: q.item_id,
    project_key: requireItem(w.db, q.item_id).project_key,
    data: { relay_id: relay.id, attempt_key: input.attempt_key, attempt_count: next },
    objects: [{ kind: 'question', id: relay.question_id }],
  });
  return { relay_id: relay.id, attempt_count: next, state: relay.state };
}
