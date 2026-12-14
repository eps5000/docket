/**
 * What one answer window shows (DKT-306): the open questions of an epic and
 * its tickets, needed now first, then those that can wait, each group in the
 * order asked. DKT-651 reads it; DKT-653 and DKT-656 add to it.
 */
import type { QuestionSet } from '@docket/shared';
import { notImplemented, type ReadContext, type ServiceDeps } from '../contracts.js';

/** `openOn`: also this question, when it is answered (with its answer) or closed (with why). */
export function questionSet(
  _r: ReadContext,
  _deps: ServiceDeps,
  _itemId: string,
  _openOn?: string,
): QuestionSet {
  return notImplemented('questions.questionSet')();
}
