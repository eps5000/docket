// DKT-591 owns the verdict and reason.
import type { Evidence } from './service.js';
import type { NoticeReason } from '@docket/shared';
export interface Verdict {
  unexpected: boolean;
  reason: NoticeReason;
}
export const UNAVAILABLE = { status: 'unavailable' } as const;
export function verdictFor(_evidence: Evidence): Verdict | typeof UNAVAILABLE {
  return UNAVAILABLE;
}
