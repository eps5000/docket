/**
 * Saving an answer (DKT-306): the first one, a changed one, or one narrowed to
 * this epic. DKT-665 moves today's first answer here; DKT-653 adds *Only this
 * epic* and DKT-668 changing.
 */
import { ToolError, type SaveAnswerInput } from '@docket/shared';
import { notImplemented, type ServiceDeps } from '../contracts.js';
import type { InverseOp, Row, WriteContext } from '../write.js';
import type { StoredQuestion } from './state.js';

/**
 * Store a changed answer or question and raise its `revision`, the version the
 * owner's window sends back. Only this function raises it, so being sent to an
 * agent, read or relayed never makes the owner's open window out of date.
 * Undoing raises it again rather than going back, so a window that still shows
 * the undone answer can't match a later one.
 */
export function saved(
  w: WriteContext,
  question: Pick<StoredQuestion, 'id' | 'revision'>,
  set: Row,
): InverseOp {
  const inverse = w.update('questions', question.id, { ...set, revision: question.revision + 1 });
  return inverse.op === 'update'
    ? { ...inverse, set: { ...inverse.set, revision: question.revision + 2 } }
    : inverse;
}

/** Refuse a window that read an older `version` (`revision`), with the question as it is now. */
export function assertCurrent(question: StoredQuestion, version: number): void {
  if (question.revision === version) return;
  throw new ToolError(
    'conflict',
    'This question changed while you read it. Your text is kept; nothing was saved.',
    {
      current: {
        id: question.id,
        version: question.revision,
        text: question.text,
        answer: question.answer,
        answered_at: question.answered_at,
        withdrawn_reason: question.withdrawn_reason,
      },
    },
  );
}

export interface SaveResult {
  kind: 'first' | 'changed' | 'narrowed';
  /** The question with the saved answer. */
  question: StoredQuestion;
  /** What *Undo* restores. */
  inverse: InverseOp[];
}

/**
 * Save the owner's answer to `question`. `version` is the one the owner read
 * (`revision`); another one is refused as a `conflict` with the question as it
 * is now, and nothing is stored.
 */
export function save(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
  _input: Omit<SaveAnswerInput, 'expected_version'>,
  _version: number,
): SaveResult {
  return notImplemented('questions.save')();
}

/** Take the saved answer back, with its decision and its place in a relay, while that is possible. */
export function undo(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
  _version: number,
): Pick<SaveResult, 'question'> {
  return notImplemented('questions.undo')();
}
