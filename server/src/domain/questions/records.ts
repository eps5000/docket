/**
 * The decision an answer writes (DKT-306): in the owner's name, where the
 * answer applies (`answer_reach`, else `reach`, else the item that asked),
 * linked both ways: `questions.decision_id` and `decision_records.question_id`.
 * "Every project" is `decision_records.all_projects`, on a project record.
 * DKT-570 writes and removes it; DKT-653 and DKT-668 replace it.
 *
 * Each runs in the transaction of the answer and returns what undoing restores.
 */
import { notImplemented, type ServiceDeps } from '../contracts.js';
import type { InverseOp, WriteContext } from '../write.js';
import type { StoredQuestion } from './state.js';

/** The first answer was saved: write its decision. */
export function answered(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.answered')();
}

/** The answer changed: its new decision replaces the old one, which stays readable. */
export function changed(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.changed')();
}

/** The answer was undone: remove its decision. */
export function undone(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.undone')();
}
