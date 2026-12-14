import type { QuestionEntryItem, QuestionSet } from '@docket/shared';

/**
 * *Answer later…*: the owner picks the ticket that needs the answer. It stands
 * in the window's footer; show its fields with `StepPanel`. DKT-655 fills it.
 */
export function AnswerLater(_props: {
  question: QuestionEntryItem;
  tickets: QuestionSet['tickets'];
  /** The window puts the question off until this ticket and goes on. */
  onPick: (ticketId: string) => void;
}) {
  return null;
}
