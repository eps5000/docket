// DKT-591 owns the verdict and reason.
import type { NoticeReason } from '@docket/shared';
export interface Verdict {
  unexpected: boolean;
  reason: NoticeReason;
}
export const UNAVAILABLE = { status: 'unavailable' } as const;
export function verdictFor(_evidence: unknown): Verdict | typeof UNAVAILABLE {
  return UNAVAILABLE;
}
