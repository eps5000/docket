import type { NoticeRecord, NoticeHealth } from '../api/notices.js';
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
export function noticeWords(state: NoticeState, n: NoticeWordsInput) {
  return renderNotice(state, n);
}

function renderNotice(
  state: NoticeState,
  n: Partial<NoticeWordsInput>,
): { title: string; detail: string } {
  switch (state) {
    case 'busy':
      return {
        title: 'Busier than usual.',
        detail: `Agents used about ${n.amount} times the typical amount in the last 3 hours, because ${n.tickets} ${n.tickets === 1 ? 'ticket is' : 'tickets are'} being worked on instead of about ${n.usualTickets}. Nothing looks wrong.`,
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
        detail: `${n.session} used ${n.share}% of everything in the last 3 hours, because each step re-reads a conversation of about ${n.contextTokens} tokens. Docket filed ${n.bug} for you to triage. It’s also busy: about ${n.combinedAmount} times the typical amount, with ${n.laterTickets} ${n.laterTickets === 1 ? 'ticket' : 'tickets'} being worked on instead of about ${n.usualTickets}.`,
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

function clock(at: string) {
  return new Date(at)
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .toLowerCase();
}
function providerName(provider: 'claude-code' | 'codex') {
  return provider === 'codex' ? 'Codex' : 'Claude';
}
export function overviewHealthWords(h: NoticeHealth | undefined, now: number, started = now) {
  const unavailable =
    'Usage check unavailable · ' + clock(h?.attempted_at ?? new Date(started).toISOString());
  if (!h) return unavailable;
  if (h.state === 'off') return healthWords('off', {});
  if (h.state === 'learn' && h.seen !== undefined) return healthWords('learn', { seen: h.seen });
  if (h.state === 'miss' && h.attempted_at)
    return healthWords('miss', { readTime: clock(h.attempted_at) });
  if (h.checked_at) {
    const minutes = Math.floor((now - Date.parse(h.checked_at)) / 60000);
    const age = minutes + ' min';
    if (minutes >= 0) {
      if (h.state === 'ok' || h.state === 'run') return healthWords(h.state, { age });
      if (h.state === 'part' && h.provider)
        return healthWords('part', { age, provider: providerName(h.provider) });
    }
  }
  return unavailable;
}

export function overviewNoticeWords(record: NoticeRecord, scope: string) {
  const { state, role, bug_id, reason, numbers: n } = record;
  const fallback = { title: 'Usage was unusual.', detail: 'Not clear' };
  if (state === 'miss') return renderNotice(state, { readTime: clock(record.started_at) });
  if (!n) return fallback;
  const amount = n.amount === undefined ? undefined : Math.round(n.amount * 10) / 10;
  const session = role ? 'The ' + role : undefined;
  const ticket = n.ticket !== undefined && scope !== 'all' ? scope + '-' + n.ticket : session;
  const { share } = n;
  // The verdict measures session growth. Several sessions may share one ticket.
  const increased =
    n.tickets !== undefined && n.usual_tickets !== undefined && n.tickets > n.usual_tickets;
  if (state === 'busy' && amount !== undefined && increased)
    return renderNotice(state, { amount, tickets: n.tickets, usualTickets: n.usual_tickets });
  if (state === 'grew' && amount !== undefined && n.prior_amount !== undefined && n.prior_at)
    return renderNotice(state, {
      laterAmount: amount,
      acknowledgedAt: clock(n.prior_at),
      acknowledgedAmount: Math.round(n.prior_amount * 10) / 10,
    });
  if (
    state === 'limit' &&
    n.provider &&
    n.window_minutes &&
    n.rise !== undefined &&
    n.usual !== undefined
  ) {
    const m = n.window_minutes;
    return renderNotice(state, {
      limitWindow: m === 10080 ? 'weekly' : m % 60 === 0 ? m / 60 + '-hour' : m + '-minute',
      provider: providerName(n.provider),
      limitPoints: n.rise,
      usualPoints: n.usual,
    });
  }
  if (share !== undefined) {
    if (state === 'outside') return renderNotice(state, { outsideShare: share });
    if (state === 'look' && session && n.pending === 1)
      return renderNotice(state, { session, share });
    if (state === 'again' && session && bug_id)
      return renderNotice(state, { session, bug: bug_id, repeatInterval: 'this week' });
    if ((state === 'bug' || state === 'both') && session && bug_id && n.context_tokens) {
      const fields = {
        session,
        share,
        bug: bug_id,
        contextTokens: n.context_tokens.toLocaleString('en-US'),
      };
      if (state === 'both' && amount !== undefined && increased)
        return renderNotice(state, {
          ...fields,
          combinedAmount: amount,
          laterTickets: n.tickets,
          usualTickets: n.usual_tickets,
        });
      return renderNotice('bug', fields);
    }
    if (state === 'agent' && ticket && n.agent_used !== undefined && n.agent_limit)
      return renderNotice(state, {
        ticket,
        agentShare: share,
        agentTokensUsed: n.agent_used / 1e6 + 'M',
        agentTokenLimit: n.agent_limit / 1e6 + 'M',
      });
    if (state === 'unclear' && ticket && bug_id)
      return renderNotice(state, { ticket, agentShare: share, bug: bug_id });
    return {
      title: 'One session used ' + share + '% of everything in the last 3 hours.',
      detail: '',
    };
  }
  if (
    n.parts &&
    (reason === 'more_steps' ||
      reason === 'longer_conversations' ||
      reason === 'not_clear' ||
      reason === 'more_work')
  )
    return { title: 'Usage rose.', detail: riseWords(reason, n.parts).detail };
  return fallback;
}

/** Older servers omit the state. Absence says nothing about triage. */
export function triageWords(n: { bug_id: string | null; investigation_state?: string }) {
  if (n.bug_id && n.investigation_state === 'not_needed')
    return `Docket filed ${n.bug_id} for you to triage.`;
}

/** DKT-595, prototype report and trend variants. */
export const efficiencyWords = {
  title: 'Usage per finished ticket',
  caption: 'Usage per finished ticket by week',
  headers: [
    'Week of',
    'Usage per finished ticket',
    'Finished tickets',
    'Context re-read per step',
    'Steps per ticket',
    'Outside tickets',
    'While waiting',
  ],
  better: 'Better',
  worse: 'Worse',
  same: 'About the same',
  insufficient: 'Not enough data yet',
  missing: 'Not available',
  historical: 'Not counted then',
  waiting: 'Not measured',
  note: 'Counts every agent that worked for the project: implementers, producers, reviews and the coordinator. Dollars are an estimate at list prices; a subscription may cost less.',
  amount: (tokens: string, usd: number | null) =>
    usd === null
      ? `${tokens} tokens · Dollars · Not available`
      : `${tokens} tokens, about $${usd.toFixed(2)}`,
  comparison: (change: number | null) =>
    change === null
      ? ''
      : [
          change === 0
            ? ''
            : `${change > 0 ? 'Up' : 'Down'} ${Number((Math.abs(change) * 100).toFixed(1))}% on the 4 weeks before.`,
          Math.abs(change) < 0.25 ? 'Under 25% either way counts as the same.' : '',
        ]
          .filter(Boolean)
          .join(' '),
} as const;

// DKT-593 · Notices history and measured evidence
export const NOTICE_PAGE = {
  title: 'Notices',
  codex: 'Codex',
  claude: 'Claude',
  pace: 'At this pace',
  coordinator: 'Coordinator: context re-read per step',
  back: '← Overview',
  unavailable: 'Unavailable',
  empty: 'No notices yet.',
  off: 'Notices are unavailable while usage tracking is off.',
  more: 'Load more',
  running: 'still running',
  unknown: 'Unknown',
  ack: 'Acknowledged: ',
  you: 'you',
  lasted: 'lasted ',
  minutes: ' min',
  hours: ' hours',
  hour: ' hour',
  loading: 'Loading…',
  usage: 'Tokens used in the last 3 hours',
  busy: 'busy spell',
  context: 'Context re-read per step',
  typical: 'Typical',
  time: 'Time',
  tokens: 'Tokens',
  why: 'Why',
  changed: 'What changed',
  most: 'Who used most',
  limits: 'Plan limits',
  limit: 'Weekly Codex limit used',
  used: '% used',
  share: 'Share',
  now: 'Now',
  reset: 'Resets',
  window: 'Last 3 hours',
  session: 'This session',
  usual: 'Typical session',
  happened: 'What happened',
  checked: 'What Docket checked',
  done: 'What’s being done',
  earlier: 'Earlier in this notice: busier than usual',
  steps: 'Steps',
  found: 'Found',
  wrong: 'Looks wrong?',
  yes: 'Yes',
  no: 'No',
  none: 'None',
  table: 'Show data',
  gap: 'Missing data',
  metric: 'Measure',
  label: 'Session',
  people: 'Sessions',
  tickets: 'Tickets being worked on',
  per: 'Steps per session',
  finished: 'Tickets finished, last 12 hours',
  shortened: 'Times the conversation was shortened',
  comparison: 'Not compared',
  checks: [
    'Very long conversation',
    'Same call repeated',
    'Very large outputs',
    'Failures in a row',
    'Helpers started',
  ],
  prior: 'Under ',
  percentile: ' for 99 in 100',
  provider: 'Provider',
  marker: 'Notice',
  sessionTokens: 'Tokens, last 3 hours',
  weekly: 'Weekly',
  missing: 'Usage wasn’t known',
  to: ' to ',
  from: 'From ',
  limitName: 'Limit',
  outside: 'Outside your tickets',
  other: 'Everyone else',
  perStep: ' per step',
  bytes: ' bytes',
  typicalLine: 'typical',
} as const;

// DKT-600 · Token use on Overview and the daily brief.
export const USAGE_SHARE_WORDS = {
  quarter: 'By quarter hour',
  empty: 'No tokens recorded',
  unavailable: 'Shares unavailable',
  estimate: 'Estimated cost for placed work',
  labels: {
    tickets: 'Tickets',
    producer: 'Producer',
    reviewer: 'Reviewer',
    verifier: 'Verifier',
    orchestrator: 'Orchestrator',
    implementer: 'Implementer',
    investigator: 'Investigator',
    planner: 'Planner',
    advisor: 'Advisor',
    coordinator: 'Coordinator',
    outside: 'Outside tickets',
  },
} as const;

// DKT-603 · Investigator progress, outcomes and measured use
export const INVESTIGATION_WORDS = {
  standout: 'One session is using far more than usual.',
  status: {
    pending: 'One agent is waiting to start.',
    running: 'One agent is looking into it.',
    done: 'One agent looked into it.',
    stopped: 'The agent was stopped.',
    lost: 'Docket lost contact with the agent.',
    never_started: 'The agent never started.',
    failed: 'The investigation failed.',
    unavailable: 'Investigation status unavailable.',
  },
  answers: {
    more_work: 'More work',
    longer_conversations: 'Longer conversations',
    more_steps: 'More steps',
    very_long_conversation: 'Very long conversation',
    same_call_repeated: 'Same call repeated',
    very_large_outputs: 'Very large outputs',
    many_failures_in_a_row: 'Many failures in a row',
    many_helpers_started: 'Many helpers started',
    outside_your_tickets: 'Outside your tickets',
    limit_faster_than_work: 'Limit faster than the work',
    not_clear: 'The cause still isn’t clear.',
    empty: 'No usable answer was recorded.',
    unavailable: 'The findings are on the bug. Cause unavailable.',
  },
  noAnswer: 'No answer was recorded.',
  found: 'The agent found the cause. ',
  noReading: 'Token use unavailable. The limit is ',
  tokens: ' tokens.',
  used: 'It has used ',
  last: 'The last reading was ',
  of: ' of its ',
  triage: ' Docket filed ',
  forTriage: ' for you to triage.',
} as const;
