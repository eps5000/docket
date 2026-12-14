/**
 * Who may read an answer and who may withdraw a question (DKT-306).
 * DKT-665 moves today's rules here; DKT-550 and DKT-565 change them.
 */
import { notImplemented, type ReadContext, type ServiceDeps } from '../contracts.js';
import type { RunRow } from '../model.js';
import type { StoredQuestion } from './state.js';

/** The agent that calls. Its client, label and session are in the context's `actor`. */
export interface QuestionCaller {
  run: RunRow | null;
  /** A coordinator names itself to withdraw (`coordinator`) ... */
  coordinator?: string | undefined;
  /** ... and its dispatch to read an answer (`coordinator_dispatch_id`). */
  dispatch_id?: string | undefined;
}

export function mayRead(
  _r: ReadContext,
  _deps: ServiceDeps,
  _run: QuestionCaller,
  _question: StoredQuestion,
): boolean {
  return notImplemented('questions.mayRead')();
}

export function mayWithdraw(
  _r: ReadContext,
  _deps: ServiceDeps,
  _run: QuestionCaller,
  _question: StoredQuestion,
): boolean {
  return notImplemented('questions.mayWithdraw')();
}
