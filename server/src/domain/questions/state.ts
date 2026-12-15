/**
 * The state of a question (DKT-306; DKT-646). `stateOf` is the one place that
 * decides whether a question is needed now, waits, is being discussed, is
 * answered or is closed. It works from stored facts and the time, so nothing
 * has to run for a question to become needed and a restart loses nothing.
 *
 * Every function here takes the read context first. `stateOf` is pure: give it
 * `factsOf(r, question)`. Nothing outside this directory calls these yet.
 */
import {
  WAITS_FOR_LATER,
  isRuleReach,
  type QuestionKind,
  type QuestionNeededReason,
  type QuestionState,
  type Status,
} from '@docket/shared';
import type { questions } from '../../db/schema.js';
import type { ReadContext } from '../contracts.js';
import { BlockIndex } from '../model.js';
import { parseQuestionForm } from '../question-form.js';

/** One row of `questions`, as stored (JSON columns are text). */
export type StoredQuestion = typeof questions.$inferSelect;

/** Answers go to the agent this long after the owner's last answer on the epic (FR-015, FR-016). */
export const ANSWER_WAIT_MS = 2 * 60_000;
/** A discussion without an answer, a new request or a withdrawal for this long is quiet (FR-029). */
export const DISCUSSION_QUIET_MS = 24 * 60 * 60_000;

/** What `stateOf` needs beside the question and the time. */
export interface QuestionFacts {
  /** The epic, or the item itself without one, is still in Inbox or Planning. */
  planning: boolean;
  /** The ticket it waits for; null when it waits for none or the ticket is gone. */
  ticket: {
    status: Status;
    /** It is still in the epic of the item that asked. */
    in_epic: boolean;
    /** The status of each ticket that still blocks it. */
    blockers: Status[];
  } | null;
  /** The owner's last answer on the epic; null when there is none. */
  last_answered_at: string | null;
}

export interface QuestionStatus {
  state: QuestionState;
  /** Why a question that waited is needed now; null in every other case. */
  reason: QuestionNeededReason | null;
  /** `answered`: when the agent may have it (*Send*, or two minutes after the last answer). */
  ready_at: string | null;
  /** `answered`: that time has come. */
  ready: boolean;
  /** `discussion`: nothing ended it for a day. */
  quiet: boolean;
}

const BEFORE_WORK: readonly Status[] = ['inbox', 'planning'];
const BEING_BUILT: readonly Status[] = ['progress', 'review', 'done'];

/** Why a waiting question is needed now; null while it can still wait. */
function neededReason(waitsFor: string, facts: QuestionFacts): QuestionNeededReason | null {
  if (waitsFor === WAITS_FOR_LATER) return facts.planning ? null : 'no_ticket';
  const { ticket } = facts;
  if (!ticket) return 'ticket_left_epic';
  if (ticket.status === 'canceled') return 'ticket_canceled';
  if (!ticket.in_epic) return 'ticket_left_epic';
  if (ticket.status === 'done') return 'ticket_done';
  if (BEING_BUILT.includes(ticket.status)) return 'ticket_started';
  if (ticket.blockers.length === 0) return facts.planning ? null : 'ticket_unblocked';
  return ticket.blockers.every((status) => BEING_BUILT.includes(status)) ? 'ticket_next' : null;
}

/**
 * The state of `question` at `now`. The first that holds wins:
 * 1. withdrawn, also after an answer: `closed`;
 * 2. answered: `answered`, also after a discussion or while it could wait;
 * 3. the owner chose *Let's discuss*: `discussion`, whether it was needed or waiting;
 * 4. it waits for a ticket that isn't next: `waiting`;
 * 5. everything else: `needed`, with the reason when it waited.
 */
export function stateOf(
  question: Pick<
    StoredQuestion,
    'withdrawn_at' | 'answered_at' | 'answer_ready_at' | 'discussion_at' | 'waits_for'
  >,
  facts: QuestionFacts,
  now: string,
): QuestionStatus {
  const at = Date.parse(now);
  const status = (state: QuestionState, more: Partial<QuestionStatus> = {}): QuestionStatus => ({
    state,
    reason: null,
    ready_at: null,
    ready: false,
    quiet: false,
    ...more,
  });
  if (question.withdrawn_at !== null) return status('closed');
  if (question.answered_at !== null) {
    const last =
      facts.last_answered_at && facts.last_answered_at > question.answered_at
        ? facts.last_answered_at
        : question.answered_at;
    const readyAt =
      question.answer_ready_at ?? new Date(Date.parse(last) + ANSWER_WAIT_MS).toISOString();
    return status('answered', { ready_at: readyAt, ready: at >= Date.parse(readyAt) });
  }
  if (question.discussion_at !== null)
    return status('discussion', {
      quiet: at - Date.parse(question.discussion_at) >= DISCUSSION_QUIET_MS,
    });
  if (question.waits_for === null) return status('needed');
  const reason = neededReason(question.waits_for, facts);
  return reason ? status('needed', { reason }) : status('waiting');
}

interface ItemFacts {
  id: string;
  type: string;
  status: Status;
  epic_id: string | null;
}

/** The stored facts `stateOf` needs for one question. */
export function factsOf(
  r: ReadContext,
  question: Pick<StoredQuestion, 'item_id' | 'waits_for'>,
): QuestionFacts {
  const sql = r.db.sqlite;
  const itemOf = (id: string) =>
    sql.prepare('SELECT id, type, status, epic_id FROM items WHERE id = ?').get(id) as
      ItemFacts | undefined;
  const asker = itemOf(question.item_id);
  const epicId = asker ? (asker.type === 'Epic' ? asker.id : asker.epic_id) : null;
  const top = (epicId ? itemOf(epicId) : undefined) ?? asker;
  const ticket =
    question.waits_for && question.waits_for !== WAITS_FOR_LATER
      ? itemOf(question.waits_for)
      : undefined;
  let blockers: Status[] = [];
  if (ticket) {
    const index = new BlockIndex(r.db, ticket.id, r.now);
    blockers = (index.blockers.get(ticket.id) ?? [])
      .filter((link) => !index.cleared(link, r.now))
      .flatMap((link) => index.status(link.from_id) ?? []);
  }
  const last = sql
    .prepare(
      `SELECT max(q.answered_at) AS at FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.withdrawn_at IS NULL AND (q.item_id = ? OR i.epic_id = ?)`,
    )
    .get(top?.id ?? question.item_id, epicId) as { at: string | null };
  return {
    planning: !!top && BEFORE_WORK.includes(top.status),
    ticket: ticket
      ? {
          status: ticket.status,
          in_epic: epicId !== null && ticket.epic_id === epicId,
          blockers,
        }
      : null,
    last_answered_at: last.at,
  };
}

/** What a question is, from its form and its reach. */
export function kindOf(question: Pick<StoredQuestion, 'form' | 'reach'>): QuestionKind {
  const form = parseQuestionForm(question.form);
  if (form?.form?.kind === 'confirm_outcomes') return 'outcomes';
  if (form?.form?.kind === 'approve_planning_set') return 'approval';
  if (form?.scope_decision) return 'scope';
  if (form?.ready_with_gaps) return 'known_gaps';
  if (form?.proposed_grant || form?.gap?.kind === 'action') return 'permission';
  return isRuleReach(question.reach) ? 'rule' : 'plain';
}

/** The item's open questions, in the order they were asked. */
function openQuestions(r: ReadContext, itemId: string): StoredQuestion[] {
  return r.db.sqlite
    .prepare(
      `SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL
       ORDER BY created_at, id`,
    )
    .all(itemId) as StoredQuestion[];
}

/** The item's own questions that are needed now, in the order they were asked. */
export function neededNow(r: ReadContext, itemId: string): StoredQuestion[] {
  return openQuestions(r, itemId).filter(
    (question) => stateOf(question, factsOf(r, question), r.now).state === 'needed',
  );
}

const URGENCY: readonly QuestionState[] = ['needed', 'discussion', 'waiting'];

/** The item's open questions with their state: needed, then discussed, then waiting. */
export function openByUrgency(
  r: ReadContext,
  itemId: string,
): { question: StoredQuestion; state: QuestionState }[] {
  return openQuestions(r, itemId)
    .map((question) => ({ question, state: stateOf(question, factsOf(r, question), r.now).state }))
    .sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state));
}

/** The one open question to show where only one fits. */
export function mostUrgent(r: ReadContext, itemId: string): StoredQuestion | null {
  return openByUrgency(r, itemId)[0]?.question ?? null;
}

/** The item's open question of this kind, such as its one open planning request. */
export function openOfForm(
  r: ReadContext,
  itemId: string,
  kind: QuestionKind,
): StoredQuestion | null {
  return openQuestions(r, itemId).find((question) => kindOf(question) === kind) ?? null;
}
