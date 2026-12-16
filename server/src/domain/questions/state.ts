/**
 * The state of a question (DKT-306; DKT-646). `stateOf` is the one place that
 * decides whether a question is needed now, waits, is being discussed, is
 * answered or is closed. It works from stored facts and the time, so nothing
 * has to run for a question to become needed and a restart loses nothing.
 *
 * Every function here takes the read context first. `stateOf` is pure: give it
 * `factsOf(r, question)`. Whether the owner holds an item is asked here too
 * (`holding`, DKT-654), so no caller counts open questions itself.
 */
import type { Statement } from 'better-sqlite3';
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
import { severalOn } from './switch.js';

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

/**
 * One read's question facts (DKT-756). A read that asks about many items, such
 * as a page of workflow states, asks which questions hold an epic from its
 * facts, its planning steps, its owner waits and its next action. With one of
 * these passed on as `questionFacts`, `factsOf` works out each question's
 * facts once for the read and the other calls reuse them. Make one per read
 * and drop it with the read: it is never kept, nor shared with another read, a
 * run or a write, so it never serves facts a write has changed.
 */
export class QuestionFactsCache {
  private readonly facts = new Map<string, QuestionFacts>();
  private readonly statements = new Map<string, Statement>();

  /** The facts of `key`, worked out by `work` the first time in this read. */
  get(key: string, work: () => QuestionFacts): QuestionFacts {
    let facts = this.facts.get(key);
    if (!facts) {
      facts = work();
      this.facts.set(key, facts);
    }
    return facts;
  }

  /** A statement prepared once for the read. */
  prepare(r: Pick<ReadContext, 'db'>, query: string): Statement {
    let statement = this.statements.get(query);
    if (!statement) {
      statement = r.db.sqlite.prepare(query);
      this.statements.set(query, statement);
    }
    return statement;
  }
}

/** A read that keeps its question facts (DKT-756); see `QuestionFactsCache`. */
export interface KeepsQuestionFacts {
  readonly questionFacts?: QuestionFactsCache;
}

/** What the functions below read: the database and the time, and the read's question facts if it keeps them. */
export type QuestionRead = Pick<ReadContext, 'db' | 'now'> & KeepsQuestionFacts;
type Facts = QuestionRead;

/** The stored facts `stateOf` needs for one question; once per read that keeps them. */
export function factsOf(
  r: Facts,
  question: Pick<StoredQuestion, 'item_id' | 'waits_for'>,
): QuestionFacts {
  const cache = r.questionFacts;
  if (!cache) return workOutFacts(r, question, (query) => r.db.sqlite.prepare(query));
  return cache.get(JSON.stringify([r.now, question.item_id, question.waits_for]), () =>
    workOutFacts(r, question, (query) => cache.prepare(r, query)),
  );
}

function workOutFacts(
  r: Facts,
  question: Pick<StoredQuestion, 'item_id' | 'waits_for'>,
  prepare: (query: string) => Statement,
): QuestionFacts {
  const itemOf = (id: string) =>
    prepare('SELECT id, type, status, epic_id FROM items WHERE id = ?').get(id) as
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
  const last = prepare(
    `SELECT max(q.answered_at) AS at FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.withdrawn_at IS NULL AND (q.item_id = ? OR i.epic_id = ?)`,
  ).get(top?.id ?? question.item_id, epicId) as { at: string | null };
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
function openQuestions(r: Pick<ReadContext, 'db'>, itemId: string): StoredQuestion[] {
  return r.db.sqlite
    .prepare(
      `SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL
       ORDER BY created_at, id`,
    )
    .all(itemId) as StoredQuestion[];
}

/** The item's own questions that are needed now, in the order they were asked. */
/** DKT-608: the owner chose *Let's discuss* on this question. */
export const questionTalkStarted = (question: Pick<StoredQuestion, 'discussion_at'>): boolean =>
  question.discussion_at !== null;

/** The item's newest open question, and whether the owner discusses it (waits). */
export function newestOpenQuestion(
  r: Pick<ReadContext, 'db'>,
  itemId: string,
): { id: string; discussed: boolean } | undefined {
  const question = r.db.sqlite
    .prepare(
      'SELECT id, discussion_at FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1',
    )
    .get(itemId) as { id: string; discussion_at: string | null } | undefined;
  return question && { id: question.id, discussed: questionTalkStarted(question) };
}

export function neededNow(r: ReadContext, itemId: string): StoredQuestion[] {
  return openQuestions(r, itemId).filter(
    (question) => stateOf(question, factsOf(r, question), r.now).state === 'needed',
  );
}

const URGENCY: readonly QuestionState[] = ['needed', 'discussion', 'waiting'];

/** The item's open questions with their state: needed, then discussed, then waiting. */
export function openByUrgency(
  r: Facts,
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

/** It waits for a ticket that exists, not for "later". */
const waitsForTicket = (q: Pick<StoredQuestion, 'waits_for'>): q is { waits_for: string } =>
  q.waits_for !== null && q.waits_for !== WAITS_FOR_LATER;

/** An open question with its state now. */
export interface Holding {
  question: StoredQuestion;
  state: QuestionState;
}

/**
 * The open questions that hold each of `itemIds` now (FR-024, FR-025, FR-029),
 * needed first, then in the order they were asked:
 * - its own question that is needed now, or in discussion while it waits for no
 *   ticket;
 * - a question that waits for it as its ticket, waiting or not, until it is
 *   answered or withdrawn. It holds only that ticket, not the item that asked.
 *
 * A question that waits for a ticket holds nothing else while it waits. With
 * several questions off no question waits or is discussed, so every open
 * question holds its item, as before (`severalOn`).
 */
export function holdingOf(r: Facts, itemIds: readonly string[]): Map<string, Holding[]> {
  const out = new Map<string, Holding[]>(itemIds.map((id) => [id, []]));
  if (itemIds.length === 0) return out;
  const rows = r.db.sqlite
    .prepare(
      `SELECT * FROM questions WHERE answered_at IS NULL AND withdrawn_at IS NULL
       AND (item_id IN (SELECT value FROM json_each(?)) OR waits_for IN (SELECT value FROM json_each(?)))
       ORDER BY created_at, id`,
    )
    .all(JSON.stringify(itemIds), JSON.stringify(itemIds)) as StoredQuestion[];
  // With several questions off, every open question holds its item and nothing
  // else, as before, also one stored while they were on.
  const on = severalOn(r.db);
  for (const question of rows) {
    // Most questions wait for nothing and aren't discussed: needed, without reading more.
    const facts =
      !on || (question.waits_for === null && question.discussion_at === null)
        ? null
        : factsOf(r, question);
    const state = facts ? stateOf(question, facts, r.now).state : 'needed';
    if (!on) {
      out.get(question.item_id)?.push({ question, state });
      continue;
    }
    const own = out.get(question.item_id);
    if (own && (state === 'needed' || (state === 'discussion' && !waitsForTicket(question))))
      own.push({ question, state });
    const ticket = waitsForTicket(question) ? out.get(question.waits_for) : undefined;
    if (ticket && question.waits_for !== question.item_id && facts?.ticket?.in_epic)
      ticket.push({ question, state });
  }
  for (const list of out.values())
    list.sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state));
  return out;
}

/** The open questions that hold `itemId` now; see `holdingOf`. */
export function holding(r: Facts, itemId: string): Holding[] {
  return holdingOf(r, [itemId]).get(itemId) ?? [];
}

/** The open questions that wait for `ticketId` as their ticket: it can't start before they are answered. */
export function waitingFor(r: Facts, ticketId: string): StoredQuestion[] {
  return holding(r, ticketId)
    .map(({ question }) => question)
    .filter((question) => question.waits_for === ticketId);
}

/**
 * The open questions on the epic or its tickets that wait for "later": each must
 * be tied to a ticket or answered before the epic becomes Ready (FR-005).
 */
export function untied(r: Pick<ReadContext, 'db'>, epicId: string): StoredQuestion[] {
  if (!severalOn(r.db)) return [];
  return r.db.sqlite
    .prepare(
      `SELECT q.* FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL AND q.waits_for = ?
         AND (i.id = ? OR i.epic_id = ?)
       ORDER BY q.created_at, q.id`,
    )
    .all(WAITS_FOR_LATER, epicId, epicId) as StoredQuestion[];
}
