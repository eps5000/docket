/**
 * Outcomes to confirm that changed since the agent asked (DKT-648). Docket refuses
 * to confirm them and recommends asking again; the owner's forms show Confirm as
 * unavailable, with why, and start the note with what changed.
 */
import type { QuestionForm } from '@docket/shared';

/** The choice that confirms the outcomes. */
export const CONFIRM_OUTCOMES = 'Confirm outcomes';

/** Why Confirm isn't a choice now. */
export const OUTCOMES_CHANGED =
  'These outcomes changed since the agent asked. Request changes so the agent asks again.';

/** What changed, one line per outcome ("Outcome 2: …"); empty when nothing did. */
export function changedOutcomes(form: QuestionForm | null | undefined): string {
  const outcomes = form?.form?.kind === 'confirm_outcomes' ? form.form.outcomes : null;
  if (!outcomes || typeof outcomes === 'string') return '';
  return outcomes
    .flatMap((entry, i) => (entry.changed ? [`Outcome ${i + 1}: ${entry.changed}`] : []))
    .join('\n');
}

/** The option the owner can't choose now, or null. */
export const unavailableOption = (form: QuestionForm | null | undefined): string | null =>
  changedOutcomes(form) ? CONFIRM_OUTCOMES : null;
