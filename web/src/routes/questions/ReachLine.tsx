import type { QuestionReach } from '@docket/shared';

/**
 * How far the answer reaches, said before the owner answers. The step and the
 * single answer dialog already show it; DKT-653 fills it.
 */
export function ReachLine(_props: {
  /** Null: an older question, "Reach not recorded". */
  reach: QuestionReach | null;
  /** The ticket or epic that asked. */
  ticketId: string;
}) {
  return null;
}
