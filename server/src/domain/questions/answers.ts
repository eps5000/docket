/**
 * Saving an answer (DKT-306): the first one, a changed one, or one narrowed to
 * this epic. Only the first one works, also as *None of these* (DKT-651);
 * DKT-653 adds *Only this epic* and DKT-668 changing and `undo`.
 */
import {
  ToolError,
  formatChoice,
  type QuestionChoice,
  type QuestionKind,
  type SaveAnswerInput,
} from '@docket/shared';
import { notImplemented, type ServiceDeps } from '../contracts.js';
import { onGapsAnswer } from '../epic-readiness.js';
import { requireItem } from '../model.js';
import { confirmGrant } from '../owner-grants.js';
import { choiceField, formatNone, parseQuestionForm, type NoneAnswer } from '../question-form.js';
import { onPlanningAnswer } from '../workflow/planning-approval.js';
import { onScopeAnswer, openPendingScopeQuestion } from '../workflow/scope.js';
import type { InverseOp, Row, WriteContext } from '../write.js';
import { answerIn, sendsAtOnce } from './delivery.js';
import { end } from './discuss.js';
import * as records from './records.js';
import { kindOf, type StoredQuestion } from './state.js';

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

export const quote = (text: string, max = 80) =>
  `“${text.length > max ? `${text.slice(0, max - 1)}…` : text}”`;

export const questionView = (q: StoredQuestion) => ({
  id: q.id,
  text: q.text,
  asked_at: q.created_at,
  answer: q.answer,
  answered_at: q.answered_at,
  ...choiceField(q.answer_choice),
});

/** Why the owner can't save an answer to `q`; null when they can. The window shows it. */
export function answerRefusal(
  q: Pick<StoredQuestion, 'withdrawn_at' | 'answered_at'>,
): string | null {
  if (q.withdrawn_at !== null) return 'This question was withdrawn. It no longer needs an answer.';
  if (q.answered_at !== null) return 'You already answered this question.';
  return null;
}

/** The other kinds need one of their own choices, because something happens with it. */
const TAKES_NONE: readonly QuestionKind[] = ['plain', 'rule'];

/**
 * Decision 47: what the owner's answer stores. A picked option is stored both
 * as a choice and as readable text, so text-only clients see it too. "None of
 * these" is no choice: it is stored with a mark of its own (`none`), and its
 * text says that nothing was chosen, with what the owner wrote.
 */
function resolveAnswer(
  q: StoredQuestion,
  input: {
    text?: string | undefined;
    option?: string | undefined;
    note?: string | undefined;
    none?: true | undefined;
  },
): { answer: string; choice: QuestionChoice | null; none?: NoneAnswer } {
  if (input.none) {
    if (!parseQuestionForm(q.form)?.options.length || !TAKES_NONE.includes(kindOf(q)))
      throw new ToolError(
        'validation',
        '“None of these” isn’t an answer to this question. Pick one of its choices or write your own answer.',
        { details: { fields: { none: 'only on an ordinary question with choices' } } },
      );
    return { answer: formatNone(input.text), choice: null, none: { none: true } };
  }
  if ((input.text === undefined) === (input.option === undefined)) {
    throw new ToolError('validation', 'Pick one of the options or write an answer.', {
      details: { fields: { text: 'pass text or option (one of the two)' } },
    });
  }
  if (input.text !== undefined) {
    if (input.note !== undefined) {
      throw new ToolError('validation', 'A note goes with a picked option. Put it in the answer.', {
        details: { fields: { note: 'only with option' } },
      });
    }
    return { answer: input.text, choice: null };
  }
  const options = parseQuestionForm(q.form)?.options ?? [];
  const picked = options.find((o) => o.label === input.option);
  if (!picked) {
    throw new ToolError(
      'validation',
      options.length > 0
        ? `“${input.option}” isn't one of this question's options. Reload and pick again.`
        : 'This question has no options. Write an answer instead.',
      { details: { fields: { option: 'not an option of this question' } } },
    );
  }
  const choice: QuestionChoice = {
    option: picked.label,
    recommended: picked.recommended === true,
    note: input.note ?? null,
  };
  return { answer: formatChoice(choice), choice };
}

/**
 * Save the owner's answer to `question`. `version` is the one the owner read
 * (`revision`); another one is refused as a `conflict` with the question as it
 * is now, and nothing is stored.
 */
export function save(
  w: WriteContext,
  deps: ServiceDeps,
  q: StoredQuestion,
  input: Omit<SaveAnswerInput, 'expected_version'>,
  version: number,
): SaveResult {
  assertCurrent(q, version);
  if (input.reach !== undefined)
    throw new ToolError('unavailable', "“Only this epic” can't be saved yet. Nothing was changed.");
  const item = requireItem(w.db, q.item_id);
  if (q.withdrawn_at !== null) {
    throw new ToolError(
      'conflict',
      `This question was withdrawn: ${quote(q.withdrawn_reason ?? '', 200)} It no longer needs an answer.`,
      { current: questionView(q) },
    );
  }
  if (q.answered_at !== null) {
    throw new ToolError(
      'conflict',
      `You already answered this question: ${quote(q.answer ?? '')}. Leave a note to add to it.`,
      { current: questionView(q) },
    );
  }
  const { answer, choice, none } = resolveAnswer(q, input);
  const stored = choice ?? none;
  const questionForm = parseQuestionForm(q.form);
  const proposal = questionForm?.proposed_grant;
  const approving = proposal && choice?.option === proposal.approve_option;
  if ((approving && !input.grant) || (!approving && input.grant)) {
    throw new ToolError(
      'validation',
      approving
        ? 'Approval omitted the typed grant; reload this page, review the grant fields, and send the answer again.'
        : 'Only the proposed approval option can confirm a typed grant.',
    );
  }
  const inverse = saved(w, q, {
    answer,
    answer_choice: stored ? JSON.stringify(stored) : null,
    answered_at: w.now,
  });
  const approvalInverses = onPlanningAnswer(
    w,
    deps,
    item.id,
    q.id,
    parseQuestionForm(q.form)?.form,
    choice,
  );
  // Decided before the answer counts: whether it goes now or waits for *Send* (DKT-650).
  const held = !sendsAtOnce(w, deps, q);
  const undoable = [
    inverse,
    ...approvalInverses,
    ...end(w, { kind: 'question', id: q.id }, { kind: 'answered' }),
    ...records.answered(w, deps, w.require('questions', q.id) as StoredQuestion),
  ];
  const answerSeq = w.event({
    type: 'question.answered',
    summary: `You answered ${q.asked_by}'s question.`,
    item_id: item.id,
    project_key: item.project_key,
    data: { question_id: q.id, run_id: q.run_id, ...(held ? { held: true } : {}) },
    objects: [{ kind: 'question', id: q.id }],
    inverse: undoable,
  });
  if (approving && input.grant) {
    confirmGrant(w, {
      ...input.grant,
      source_event_seq: answerSeq,
      source_version: 1,
      source_ref: q.id,
      source_kind: 'answer',
    });
  }
  const scopeDecision = questionForm?.scope_decision;
  if (scopeDecision)
    onScopeAnswer(
      w,
      deps,
      item.id,
      q.id,
      scopeDecision.ticket_id,
      choice?.option ?? null,
      choice?.note ?? null,
      answerSeq,
    );
  const kept = answerIn(w, deps, w.require('questions', q.id) as StoredQuestion);
  // Decision 58: "Approve with these gaps" on Docket's question approves them.
  onGapsAnswer(w, deps, item.id, parseQuestionForm(q.form), choice);
  if (item.type === 'Epic' && deps.config.engineWrites.includes('build'))
    openPendingScopeQuestion(w, item.id, deps.config);
  return {
    kind: 'first',
    question: w.require('questions', q.id) as StoredQuestion,
    inverse: [...undoable, ...kept],
  };
}

/**
 * *Undo* took back what the owner did in `mutationId`: for each answer in it,
 * its decision and its relay follow. Undo itself already restored the question.
 */
export function answersUndone(w: WriteContext, deps: ServiceDeps, mutationId: string): void {
  const undone = w.db.sqlite
    .prepare(
      `SELECT q.* FROM events e JOIN questions q ON q.id = json_extract(e.data, '$.question_id')
       WHERE e.mutation_id = ? AND e.type = 'question.answered' ORDER BY e.seq`,
    )
    .all(mutationId) as StoredQuestion[];
  for (const question of undone) {
    records.undone(w, deps, question);
    answerIn(w, deps, question);
  }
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
