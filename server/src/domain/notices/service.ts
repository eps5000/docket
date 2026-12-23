import type { ReadContext } from '../contracts.js';
import type { NoticeRecord, RouteQuery } from '@docket/shared';
import type { Verdict } from './reason.js';
export function listNotices(
  _r: ReadContext,
  _query: RouteQuery<'notices.list'>,
): { notices: NoticeRecord[]; next_cursor: string | null } {
  return { notices: [], next_cursor: null };
}
export function runNotices(_r: ReadContext, _decide?: () => Verdict): void {}
