import type { QuestionReach } from '@docket/shared';

/**
 * Where an outcome applies: the epic or one ticket. It stands under the outcomes
 * to confirm, in the answer dialog and in the window; DKT-648 fills it.
 */
export function OutcomeReach(_props: {
  entry: { text: string; reach: QuestionReach | null; ticket_id?: string | null };
}) {
  return null;
}
