/** What the owner picked and wrote in one step, and the answer it becomes. */
import type { GrantProposalFields, QuestionEntryItem, SaveAnswerInput } from '@docket/shared';
import {
  OTHER,
  answerFields,
  recommendedOption,
  type Draft,
  type Picked,
} from '../shared/QuestionFields';
import { withChangeNote } from '@docket/shared';
import { changedOutcomes } from './outcomesChanged';

/** "None of these": never a choice's label, because it isn't text. */
export const NONE = Symbol('none of these');

export interface StepDraft {
  /** Null: nothing is picked yet. */
  picked: Picked | typeof NONE | null;
  note: string;
  other: string;
  grant: GrantProposalFields | undefined;
  /** *Only this epic*, on a rule (DKT-653). */
  onlyEpic: boolean;
}

/**
 * A plain question or a rule has the new step with "None of these". Every other
 * kind, and an older question without choices, keeps the form it has today.
 */
export const hasOwnStep = (
  q: QuestionEntryItem,
): q is QuestionEntryItem & { form: NonNullable<QuestionEntryItem['form']> } =>
  q.form !== null && (q.kind === 'plain' || q.kind === 'rule');

/**
 * The saved answer, or the recommendation of an ordinary question. Nothing is
 * picked for a rule, a permission, an approval and the like: the owner goes
 * from question to question with one button, and it must not grant or approve
 * something by itself.
 */
export function initialDraft(q: QuestionEntryItem): StepDraft {
  const blank = { note: '', other: '', grant: q.form?.proposed_grant?.grant, onlyEpic: false };
  if (q.answer) {
    const { choice, none, text } = q.answer;
    const onlyEpic = !!q.rule && q.answer.reach === 'epic';
    // What the owner wrote with it, also with "None of these" (DKT-668).
    const note = q.answer.note ?? choice?.note ?? '';
    if (none) return { ...blank, picked: NONE, note, onlyEpic };
    if (choice) return { ...blank, picked: choice.option, note, onlyEpic };
    // Own words, from today's *Something else*.
    return hasOwnStep(q)
      ? { ...blank, picked: NONE, note: text, onlyEpic }
      : { ...blank, picked: OTHER, other: text };
  }
  if (!q.form) return { ...blank, picked: OTHER };
  return {
    ...blank,
    // DKT-648: outcomes that changed since they were asked start with what changed.
    note: changedOutcomes(q.form),
    picked: q.kind === 'plain' ? recommendedOption(q.form).label : null,
  };
}

/** The question changed: the owner chooses again, and keeps what they wrote. */
export const draftAfterChange = (q: QuestionEntryItem, draft: StepDraft): StepDraft => ({
  ...initialDraft(q),
  ...(q.form ? { picked: null } : {}),
  // Own words are out of sight while nothing is picked; the note isn't.
  note: withChangeNote(changedOutcomes(q.form), draft.note || draft.other),
  other: draft.other,
});

/** The draft as today's form takes it. */
export const formDraft = (draft: StepDraft): Draft => ({
  picked: draft.picked === NONE ? OTHER : draft.picked,
  note: draft.note,
  other: draft.other,
});

export type StepAnswer =
  { body: Omit<SaveAnswerInput, 'expected_version'> } | { missing: 'choice' | 'answer' | 'grant' };

export function stepAnswer(q: QuestionEntryItem, draft: StepDraft): StepAnswer {
  const reach = draft.onlyEpic ? { reach: 'epic' as const } : {};
  if (q.form && draft.picked === null) return { missing: 'choice' };
  if (draft.picked === NONE) {
    const text = draft.note.trim();
    return { body: { none: true, ...(text ? { text } : {}), ...reach } };
  }
  const answer = answerFields(q.form, formDraft(draft), draft.grant);
  return 'missing' in answer ? answer : { body: { ...answer.fields, ...reach } };
}
