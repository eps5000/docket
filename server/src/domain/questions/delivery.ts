/**
 * How an answer gets to its agent (DKT-306): when it is ready, handing it over
 * once, the state of the run that waits, and the coordinator's relay.
 * DKT-665 moves today's rules here; DKT-649, DKT-650 and DKT-668 extend them.
 *
 * `questions.relay_id` names the relay an answer went with; acknowledging,
 * undoing and the item page go by it, never by "the newest relay".
 */
import type { QuestionChoice, QuestionReach } from '@docket/shared';
import {
  notImplemented,
  type MessagesService,
  type ReadContext,
  type ReceiptContext,
  type ServiceDeps,
} from '../contracts.js';
import type { InverseOp, WriteContext } from '../write.js';
import type { QuestionCaller } from './rights.js';
import type { StoredQuestion } from './state.js';

/** One answer an agent may have now, complete by itself. */
export interface ReadyAnswer {
  question_id: string;
  item_id: string;
  question: string;
  answer: string;
  /** Also "None of these"; null for a free text. */
  choice: QuestionChoice | null;
  reach: QuestionReach | null;
  answered_at: string;
  /** The answer the agent was given before, when the owner changed it. */
  changed_from: string | null;
}

/** Every ready answer on the item that the caller may read and nobody was given yet. */
export function readyAnswers(
  _r: ReadContext,
  _deps: ServiceDeps,
  _itemId: string,
  _run: QuestionCaller,
): ReadyAnswer[] {
  return notImplemented('questions.readyAnswers')();
}

/** Mark these answers as given to the caller, each once. Bookkeeping, not an event. */
export function give(
  _r: ReceiptContext,
  _deps: ServiceDeps,
  _answers: readonly Pick<ReadyAnswer, 'question_id'>[],
  _run: QuestionCaller,
): void {
  notImplemented('questions.give')();
}

/** *Send these now*: every saved answer of the epic (or ticket without one) is ready. */
export function sendNow(_w: WriteContext, _deps: ServiceDeps, _epicId: string): void {
  notImplemented('questions.sendNow')();
}

/** When the next saved answer of the epic is ready by itself; null when none waits. */
export function nextReadyAt(_r: ReadContext, _deps: ServiceDeps, _epicId: string): string | null {
  return notImplemented('questions.nextReadyAt')();
}

/** A question was asked: its run may now wait for the owner. Returns what undoing restores. */
export function asked(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.asked')();
}

/**
 * An answer came in, changed or was undone: the state of its run and the
 * coordinator's relay. Returns what undoing restores.
 */
export function answerIn(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.answerIn')();
}

/** A question was withdrawn or dismissed: the state of its run. Returns what undoing restores. */
export function withdrawn(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.withdrawn')();
}

/** The coordinator read its relay. It covers every answer that went with it. */
export function acknowledgeRelay(
  _w: WriteContext,
  _deps: ServiceDeps,
  _input: Parameters<MessagesService['acknowledgeRelay']>[1],
): ReturnType<MessagesService['acknowledgeRelay']> {
  return notImplemented('questions.acknowledgeRelay')();
}

/** The installed relay tried to send one. After this, the next answer gets a new relay. */
export function recordRelayAttempt(
  _w: WriteContext,
  _deps: ServiceDeps,
  _input: Parameters<MessagesService['recordRelayAttempt']>[1],
): ReturnType<MessagesService['recordRelayAttempt']> {
  return notImplemented('questions.recordRelayAttempt')();
}
