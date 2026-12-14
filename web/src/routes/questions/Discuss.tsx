import type { DiscussRequest, QuestionSet } from '@docket/shared';

/**
 * *Let's discuss*, with an optional text. It stands in the window's footer; show
 * its fields with `StepPanel`. DKT-608 fills it, DKT-657 uses it for reviews.
 */
export function Discuss(_props: {
  /** `version`: the one the owner read. */
  request: DiscussRequest & { version: number };
  /** The discussion started: the new set, from the reply. */
  onDone: (set: QuestionSet) => void;
}) {
  return null;
}
