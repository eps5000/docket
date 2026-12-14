/**
 * What a new question must have, and the switch for several questions
 * (DKT-306). This is the only file that reads `severalQuestions`; only files in
 * this directory and `api/routes/questions.ts` may call `several`
 * (dkt306-switched-off.test.ts holds both). DKT-663 removes the switch.
 */
import type { QuestionReach } from '@docket/shared';
import {
  notImplemented,
  type In,
  type Out,
  type ReadContext,
  type ServiceDeps,
} from '../contracts.js';
import type { ItemRow } from '../model.js';
import type { InverseOp, WriteContext } from '../write.js';
import type { QuestionCaller } from './rights.js';
import type { StoredQuestion } from './state.js';

/** An item can hold several open questions. Off until DKT-663. */
export function several(deps: Pick<ServiceDeps, 'config'>): boolean {
  return deps.config.severalQuestions;
}

export interface AcceptInput {
  item: ItemRow;
  /** The whole call, so a rule can look at more than the question's text. */
  ask: In<'ask_owner'>;
  by: QuestionCaller;
}

/** The fields DKT-306 adds to a stored question; `agreed` is JSON text. */
export type QuestionFields = Pick<
  StoredQuestion,
  'reach' | 'rule' | 'rule_replaces' | 'waits_for' | 'replaces_id' | 'agreed'
> & { reach: QuestionReach | null };

/** What happens with a question. A refusal is a thrown `ToolError` that names the field to fix. */
export type AcceptedQuestion =
  /** Store it with these fields; `replace` is the question it closes. */
  | { kind: 'new'; fields: QuestionFields; replace: StoredQuestion | null }
  /** The same question is open already. */
  | { kind: 'existing'; question: StoredQuestion }
  /** Already decided, with the decision. */
  | { kind: 'settled'; settled: NonNullable<Out<'ask_owner'>['settled']> };

export function acceptQuestion(
  _w: WriteContext,
  _deps: ServiceDeps,
  _input: AcceptInput,
): AcceptedQuestion {
  return notImplemented('questions.acceptQuestion')();
}

/**
 * The question `by` was stored and replaces `old`: close `old`. Its discussion,
 * if any, ends right after this. Returns what undoing restores. DKT-666 fills it.
 */
export function replaced(
  _w: WriteContext,
  _deps: ServiceDeps,
  _old: StoredQuestion,
  _by: string,
): InverseOp[] {
  return notImplemented('questions.replaced')();
}

/** An open question or an unread answer keeps an existing permission from being relied on. */
export function holdsPermission(_r: ReadContext, _itemId: string): boolean {
  return notImplemented('questions.holdsPermission')();
}
