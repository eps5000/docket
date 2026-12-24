import type { NoticeCheck, NoticeRole } from './index.js';

/** Approved DKT-539 prototype wording, shared by every notice surface. */
export const NOTICE_STATES = [
  'busy',
  'grew',
  'look',
  'bug',
  'both',
  'again',
  'agent',
  'unclear',
  'miss',
  'outside',
  'limit',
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
  acknowledgedAt?: string;
  acknowledgedAmount?: number;
  combinedAmount?: number;
  repeatInterval?: string;
  agentTokensUsed?: string;
  agentTokenLimit?: string;
  limitWindow?: string;
}

const oneSession = 'One session is using far more than usual.';

/** Text only: the caller renders the bug ID as a link after escaping it. */
export function noticeWords(
  state: NoticeState,
  n: NoticeWordsInput,
): { title: string; detail: string } {
  switch (state) {
    case 'busy':
      return {
        title: 'Busier than usual.',
        detail: `Agents used about ${n.amount} times the typical amount in the last 3 hours, because ${n.tickets} tickets are being worked on instead of about ${n.usualTickets}. Nothing looks wrong.`,
      };
    case 'grew':
      return {
        title: 'Still getting busier.',
        detail: `Agents used about ${n.laterAmount} times the typical amount in the last 3 hours, because more sessions are working. Nothing looks wrong. You acknowledged this at ${n.acknowledgedAt}, when it was about ${n.acknowledgedAmount} times.`,
      };
    case 'look':
      return {
        title: oneSession,
        detail: `${n.session} used ${n.share}% of everything in the last 3 hours. Docket is reading its log to find out why.`,
      };
    case 'bug':
      return {
        title: oneSession,
        detail: `${n.session} used ${n.share}% of everything in the last 3 hours, because each step re-reads a conversation of about ${n.contextTokens} tokens. Docket filed ${n.bug} for you to triage.`,
      };
    case 'both':
      return {
        title: oneSession,
        detail: `${n.session} used ${n.share}% of everything in the last 3 hours, because each step re-reads a conversation of about ${n.contextTokens} tokens. Docket filed ${n.bug} for you to triage. It’s also busy: about ${n.combinedAmount} times the typical amount, with ${n.laterTickets} tickets being worked on instead of about ${n.usualTickets}.`,
      };
    case 'again':
      return {
        title: 'It happened again.',
        detail: `${n.session} is re-reading a very long conversation on every step, for the second time ${n.repeatInterval}. Docket added it to ${n.bug}, which is still in the Inbox.`,
      };
    case 'agent':
      return {
        title: oneSession,
        detail: `${n.ticket} used ${n.agentShare}% of everything in the last 3 hours. Its log doesn’t show why, so one agent is looking into it. It has used ${n.agentTokensUsed} of its ${n.agentTokenLimit} tokens.`,
      };
    case 'unclear':
      return {
        title: oneSession,
        detail: `${n.ticket} used ${n.agentShare}% of everything in the last 3 hours. Docket and one agent looked and couldn’t tell why. What they found is on ${n.bug} for you to triage.`,
      };
    case 'miss':
      return {
        title: `Usage isn’t known since ${n.readTime}.`,
        detail:
          'Docket isn’t getting usage from this PC. It fills in the gap when the reader is back.',
      };
    case 'outside':
      return {
        title: 'One session outside your tickets is using far more than usual.',
        detail: `It used ${n.outsideShare}% of everything in the last 3 hours. Docket only counts sessions it can’t place, so it doesn’t look inside them or file a bug.`,
      };
    case 'limit':
      return {
        title: `The ${n.limitWindow} ${n.provider} limit is going faster than the work explains.`,
        detail: `It rose ${n.limitPoints} points in 3 hours; ${n.usualPoints} is typical. Docket counted no extra work, so something it can’t see may be using the limit.`,
      };
  }
}

export type HealthState = 'ok' | 'run' | 'learn' | 'off' | 'miss' | 'part';

/** The 16 selectable prototype states; every UI surface resolves them here. */
export const OVERVIEW_STATES = {
  quiet: { notice: null, health: 'ok', toast: null },
  expected: { notice: 'busy', health: 'ok', toast: null },
  looking: { notice: 'look', health: 'ok', toast: null },
  bug: { notice: 'bug', health: 'ok', toast: null },
  again: { notice: 'again', health: 'ok', toast: null },
  grew: { notice: 'grew', health: 'ok', toast: null },
  two: { notice: 'both', health: 'ok', toast: null },
  ack: { notice: null, health: 'run', toast: 'Notice acknowledged.' },
  missing: { notice: 'miss', health: 'miss', toast: null },
  agent: { notice: 'agent', health: 'ok', toast: null },
  unclear: { notice: 'unclear', health: 'ok', toast: null },
  limit: { notice: 'limit', health: 'ok', toast: null },
  outside: { notice: 'outside', health: 'ok', toast: null },
  learning: { notice: null, health: 'learn', toast: null },
  part: { notice: null, health: 'part', toast: null },
  off: { notice: null, health: 'off', toast: null },
} as const satisfies Record<
  string,
  { notice: NoticeState | null; health: HealthState; toast: string | null }
>;
export type OverviewState = keyof typeof OVERVIEW_STATES;

export function healthWords(
  state: HealthState,
  input: { age?: string; seen?: number; readTime?: string; provider?: string },
): string {
  switch (state) {
    case 'ok':
      return `Usage checked ${input.age} ago`;
    case 'run':
      return `Usage checked ${input.age} ago. One notice is still running`;
    case 'learn':
      return `Learning your usual usage: ${input.seen} of 48 working hours seen`;
    case 'off':
      return 'Usage isn’t tracked. Turn it on in Settings';
    case 'miss':
      return `Usage last read ${input.readTime}`;
    case 'part':
      return `Usage checked ${input.age} ago. ${input.provider}’s plan limit isn’t available`;
  }
}

export const NOTICE_KIND_WORDS = {
  expected: 'Expected',
  unexpected: 'Unexpected',
  missing: 'No data',
} as const;

export const NOTICE_ACTION_WORDS = {
  details: 'Details',
  acknowledge: 'Acknowledge',
  acknowledged: 'Notice acknowledged.',
  undo: 'Undo',
  usefulPrompt: 'Was this useful?',
  useful: 'Useful',
  notUseful: 'Not useful',
  noBug: 'No bug',
  notYet: 'Not yet',
  cleared: 'Cleared by itself',
  fix: 'How to fix it',
} as const;

/** Token use card, prototype-notices.html v1. */
export function planLimitWords(
  input: {
    client: 'codex' | 'claude-code';
  } & (
    | { percent: null; minutes?: never; account?: never }
    | { percent: number; minutes: number; account?: string; reset: string; read: string }
  ),
) {
  const provider = input.client === 'codex' ? 'Codex' : 'Claude';
  const minutes = input.minutes ?? 10080;
  const window =
    minutes === 10080
      ? 'weekly'
      : minutes % 60 === 0
        ? `${minutes / 60}-hour`
        : `${minutes}-minute`;
  const label = `${provider}${input.account ? ' ' + input.account : ''}, ${window} limit`;
  if (input.percent === null)
    return {
      label,
      value: 'Not available',
      detail: input.client === 'claude-code' ? 'Claude doesn’t report it here' : '',
    };
  return {
    label,
    value: `${input.percent}% used`,
    detail: `resets ${input.reset} · read ${input.read}`,
  };
}

/** Machine key only. Visible labels belong to the shared notice copy. */
export function noticeSubject(check: NoticeCheck, role: NoticeRole | null): string {
  return role === null ? check : check + ':' + role;
}

type RiseParts = { sessions: number; steps: number; context: number };
type RiseCause = 'more_work' | 'more_steps' | 'longer_conversations' | 'not_clear';

export function riseWords(cause: RiseCause, parts: RiseParts) {
  const { sessions, steps, context } = parts;
  const rise = sessions + steps + context;
  const format = (n: number) => (n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US');
  const contributions = [
    'More sessions: ' + format(sessions),
    'More steps per session: ' + format(steps),
    'Longer conversations: ' + format(context),
  ];
  if (cause === 'not_clear') return { detail: 'Docket can’t tell why usage rose.', contributions };
  const explanations = {
    more_work: ['More sessions were working.', sessions],
    more_steps: ['Sessions took more steps.', steps],
    longer_conversations: ['Conversations were longer.', context],
  } as const satisfies Record<Exclude<RiseCause, 'not_clear'>, readonly [string, number]>;
  const [sentence, amount] = explanations[cause];
  const coverage = amount >= rise ? 'all' : amount * 2 > rise ? 'most' : 'part';
  return { detail: sentence + ' That explains ' + coverage + ' of the rise.', contributions };
}

export function exhaustionWords(full: string, reset: string) {
  return 'Runs out ' + full + '. Resets ' + reset;
}

type PatternCause =
  | 'very_long_conversation'
  | 'same_call_repeated'
  | 'very_large_outputs'
  | 'many_failures_in_a_row'
  | 'many_helpers_started';

/** Prototype v1, What Docket checked. DKT-602 owns detection. */
export function patternWords(cause: PatternCause): string {
  return {
    very_long_conversation: 'Very long conversation',
    same_call_repeated: 'Same call repeated',
    very_large_outputs: 'Very large outputs',
    many_failures_in_a_row: 'Failures in a row',
    many_helpers_started: 'Helpers started',
  }[cause];
}

/** Older servers omit the state. Absence says nothing about triage. */
export function triageWords(n: { bug_id: string | null; investigation_state?: string }) {
  if (n.bug_id && n.investigation_state === 'not_needed')
    return `Docket filed ${n.bug_id} for you to triage.`;
}
