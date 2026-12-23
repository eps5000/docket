// DKT-602 owns session pattern recognition.
import type { NoticeReason } from '@docket/shared';
export interface SessionPattern {
  sessionCode: string;
  reason: NoticeReason;
}
