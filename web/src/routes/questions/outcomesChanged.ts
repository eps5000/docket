/**
 * Outcomes to confirm that changed since the agent asked (DKT-648). Docket refuses
 * to confirm them. The owner's forms show Confirm as unavailable, with why, suggest
 * the other choice as Docket's own hint (the agent's recommendation stays as asked),
 * and start the note with what changed.
 */
import { outcomesChangedNote, type QuestionForm } from '@docket/shared';

/** The choice that confirms the outcomes. */
export const CONFIRM_OUTCOMES = 'Confirm outcomes';

/** Why Confirm isn't a choice now. */
export const OUTCOMES_CHANGED =
  'These outcomes changed since the agent asked. Request changes so the agent asks again.';

/** Docket's hint at the choice it picks first: never the agent's "Recommended". */
export const SUGGESTED = 'Suggested because the outcomes changed';

/** Said where a kept Confirm pick was dropped (DKT-667's rule: the words stay). */
export const PICK_DROPPED = {
  title: 'These outcomes changed since you picked Confirm outcomes',
  text: 'Confirm outcomes isn’t available now, so it’s no longer picked. What you wrote is still here, after what changed.',
};

/** What changed, as it starts the note: the lead, then "Outcome 2: …"; empty when nothing did. */
export function changedOutcomes(form: QuestionForm | null | undefined): string {
  return form?.form?.kind === 'confirm_outcomes' ? outcomesChangedNote(form.form.outcomes) : '';
}

/** The option the owner can't choose now, or null. */
export const unavailableOption = (form: QuestionForm | null | undefined): string | null =>
  changedOutcomes(form) ? CONFIRM_OUTCOMES : null;

/** The choice Docket picks first when the outcomes changed (Request changes), or null. */
export function suggestedOption(form: QuestionForm | null | undefined): string | null {
  if (!form || !unavailableOption(form)) return null;
  return (
    form.options.find((o) => o.label === 'Request changes')?.label ??
    form.options.find((o) => o.label !== CONFIRM_OUTCOMES)?.label ??
    null
  );
}
