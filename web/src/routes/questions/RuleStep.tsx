import type { ReactNode } from 'react';
import type { QuestionEntryItem } from '@docket/shared';

type Rule = NonNullable<QuestionEntryItem['rule']>;

/**
 * A question that sets a rule. It wraps the question and its choices, so the
 * rule can come before them and "How far should your answer reach?" after them,
 * as designed. DKT-653 fills it; until then the question stands as it is.
 */
export function RuleStep({
  children,
}: {
  rule: Rule['text'];
  affected: Rule['affected'];
  replaces: Rule['replaces'];
  /** `epic`: the owner limited the answer to this epic. The step saves it as `reach`. */
  picked: 'epic' | null;
  onPick: (reach: 'epic' | null) => void;
  children: ReactNode;
}) {
  return children;
}
