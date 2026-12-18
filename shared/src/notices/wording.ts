/** Approved DKT-539 prototype wording, shared by every notice surface. */
export const NOTICE_STATES = [
  'busy', 'grew', 'look', 'bug', 'both', 'again', 'agent', 'unclear', 'miss', 'outside', 'limit',
] as const;
export type NoticeState = (typeof NOTICE_STATES)[number];

export interface NoticeWordsInput {
  amount: number;
  laterAmount: number;
  tickets: number;
  laterTickets: number;
  usualTickets: number;
  share: number;
  outsideShare: number;
  agentShare: number;
  session: string;
  ticket: string;
  contextTokens: string;
  bug: string;
  readTime: string;
  provider: string;
  limitPoints: number;
  usualPoints: number;
}

export function noticeWords(_state: NoticeState, _input: NoticeWordsInput): { title: string; detail: string } {
  return { title: '', detail: '' };
}

export type HealthState = 'ok' | 'run' | 'learn' | 'off' | 'miss' | 'part';

export function healthWords(_state: HealthState, _input: { age?: string; seen?: number; readTime?: string; provider?: string }): string {
  return '';
}
