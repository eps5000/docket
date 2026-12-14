/**
 * Storing a question (DKT-647): every question goes through `storeQuestion`, an
 * agent's and Docket's own, so none is stored without saying how far its answer
 * reaches. A test refuses any other place (dkt306-own-question-reach.test.ts).
 */
import type { QuestionReach } from '@docket/shared';
import type { ItemRow } from '../model.js';
import type { InverseOp, Row, WriteContext } from '../write.js';
import { askedBy } from './rights.js';
import { kindOf, type StoredQuestion } from './state.js';

/** The reach of a question about the item itself: the epic, or the ticket. */
export const ownReach = (item: Pick<ItemRow, 'type'>): 'epic' | 'ticket' =>
  item.type === 'Epic' ? 'epic' : 'ticket';

type NewQuestion = Row & Pick<StoredQuestion, 'id' | 'item_id' | 'form'>;

/** Docket knows what it asks about, so its own question always has a reach. */
export function storeQuestion(
  w: WriteContext,
  by: 'docket',
  question: NewQuestion & { reach: QuestionReach },
): InverseOp;
/** Null only while an agent may leave the reach out: `rules.acceptQuestion` decides. */
export function storeQuestion(
  w: WriteContext,
  by: 'agent',
  question: NewQuestion & { reach: QuestionReach | null },
): InverseOp;
export function storeQuestion(
  w: WriteContext,
  by: 'agent' | 'docket',
  question: NewQuestion & { reach: QuestionReach | null },
): InverseOp {
  if (askedBy(kindOf(question)) !== by || (by === 'docket' && question.reach === null))
    throw new Error(`A ${kindOf(question)} question can't be stored like this (asked by ${by}).`);
  return w.insert('questions', question);
}
