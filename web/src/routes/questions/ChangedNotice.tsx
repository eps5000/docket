import type { QuestionEntryItem } from '@docket/shared';

/** What happened to the question while the owner was reading it. */
export interface QuestionChange {
  kind: 'withdrawn' | 'changed' | 'answered';
  /** The question as it was when the owner opened it. */
  before: QuestionEntryItem;
  now: QuestionEntryItem;
}

/** Says at once that the question changed. DKT-656 fills it and finds the change. */
export function ChangedNotice(_props: {
  change: QuestionChange | null;
  /** Go on to the next question. */
  onNext: () => void;
}) {
  return null;
}
