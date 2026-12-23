// DKT-591 owns the verdict and reason.
import type { NoticeReason } from '@docket/shared';
export interface Verdict {
  unexpected: boolean;
  reason: NoticeReason;
}
