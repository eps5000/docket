/**
 * *Take the recommendation* on the last page of the owner's window (DKT-652,
 * FR-012). `recommendRefusal` is the only gate: the set offers a question for
 * it (`can.recommendation`) exactly when the route would take it. The route
 * answers each named question through `answers.save` with its recommended
 * choice, so the answer, its decision, its event and its place in a relay are
 * the ones the owner's own pick writes; all of them in one write, so one Undo
 * takes them back.
 */
import {
  ToolError,
  type ErrorCode,
  type QuestionKind,
  type QuestionState,
  type RecommendInput,
} from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { requireItem } from '../model.js';
import { parseQuestionForm } from '../question-form.js';
import type { WriteContext } from '../write.js';
import { assertCurrent, questionView, save } from './answers.js';
import { several } from './rules.js';
import { factsOf, kindOf, stateOf, type StoredQuestion } from './state.js';

/** The label of the question's recommended choice; null when it has none. */
export function recommendedOption(q: Pick<StoredQuestion, 'form'>): string | null {
  return parseQuestionForm(q.form)?.options.find((o) => o.recommended)?.label ?? null;
}

/** What needs the owner's own answer, in the words of the refusal. */
const OWN_ANSWER: Record<Exclude<QuestionKind, 'plain'>, string> = {
  rule: 'A question that sets a rule',
  permission: 'A permission',
  approval: 'An approval',
  outcomes: 'Confirming outcomes',
  scope: 'A choice about what is in the epic',
  known_gaps: 'Approving known gaps',
};

export interface RecommendRefusal {
  code: ErrorCode;
  message: string;
}

/**
 * Why *Take the recommendation* can't answer `q`; null when it can: several
 * questions are on, and `q` is a plain question that is open, needed now and
 * has a recommended choice. Never a rule, a permission, an approval or another
 * of Docket's own questions.
 */
export function recommendRefusal(
  r: ReadContext,
  deps: ServiceDeps,
  q: StoredQuestion,
  /** Its state, when the caller worked it out already for this read. */
  state?: QuestionState,
): RecommendRefusal | null {
  if (!several(deps))
    return {
      code: 'unavailable',
      message: 'Taking the recommendation is not available yet. Nothing was saved.',
    };
  if (q.withdrawn_at !== null)
    return {
      code: 'conflict',
      message: 'This question was withdrawn while you read it. Nothing was saved.',
    };
  if (q.answered_at !== null)
    return {
      code: 'conflict',
      message: 'This question was answered while you read it. Nothing was saved.',
    };
  const kind = kindOf(q);
  if (kind !== 'plain')
    return {
      code: 'forbidden',
      message: `${OWN_ANSWER[kind]} needs your own answer, so the recommendation can’t be taken for it. Nothing was saved.`,
    };
  if (recommendedOption(q) === null)
    return {
      code: 'validation',
      message: 'This question has no recommendation. Answer it yourself. Nothing was saved.',
    };
  if ((state ?? stateOf(q, factsOf(r, q), r.now).state) !== 'needed')
    return {
      code: 'conflict',
      message:
        'This question can wait or is being discussed now, so the recommendation can’t be taken for it. Nothing was saved.',
    };
  return null;
}

/** The epic of a ticket, else the item itself: whose window it is. */
const topOf = (r: Pick<ReadContext, 'db'>, itemId: string): string => {
  const item = requireItem(r.db, itemId);
  return item.type !== 'Epic' && item.epic_id ? item.epic_id : item.id;
};

/**
 * Answer exactly the named questions of `itemId`'s window with their
 * recommended choice. Every one is checked before anything is written; one
 * that can't be taken refuses them all.
 */
export function recommend(
  w: WriteContext,
  deps: ServiceDeps,
  itemId: string,
  input: RecommendInput,
): void {
  const top = topOf(w, itemId);
  const questions = input.questions.map(({ id, expected_version }) => {
    const q = w.get('questions', id) as StoredQuestion | undefined;
    if (!q || topOf(w, q.item_id) !== top)
      throw new ToolError(
        'validation',
        `${id} isn’t one of the questions on ${top}. Reload the page. Nothing was saved.`,
        { details: { fields: { questions: 'a question of this window' } } },
      );
    assertCurrent(q, expected_version);
    const refusal = recommendRefusal(w, deps, q);
    if (refusal) throw new ToolError(refusal.code, refusal.message, { current: questionView(q) });
    return q;
  });
  for (const q of questions)
    save(
      w,
      deps,
      w.require('questions', q.id) as StoredQuestion,
      { option: recommendedOption(q)! },
      q.revision,
    );
}
