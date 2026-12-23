import type { SessionPattern } from './patterns.js';
import type { Evidence } from './service.js';
import type { NoticeReason } from '@docket/shared';
import { rule } from './rule.js';

export interface Verdict {
  unexpected: boolean;
  reason: NoticeReason;
}
export const UNAVAILABLE = { status: 'unavailable' } as const;

function comparison(sessions: number, tickets: number, responses: number, tokens: number) {
  return {
    sessions,
    tickets,
    stepsPerSession: sessions ? responses / sessions : null,
    contextPerStep: responses ? tokens / responses : null,
  };
}

function explain({ at, quarters, history, sample }: Evidence, patterns: readonly SessionPattern[]) {
  const slots = quarters.flatMap((q) => q.slots);
  const sessions = new Set(slots.map((s) => s.session_code)).size;
  const tickets = new Set(slots.flatMap((s) => (s.item === null ? [] : [s.item]))).size;
  const responses = slots.reduce((n, s) => n + s.responses, 0);
  const current = comparison(sessions, tickets, responses, sample.tokens);
  const median = (value: (row: Evidence['history'][number]) => number) =>
    history.map(value).sort((a, b) => a - b)[Math.floor(history.length / 2)]!;
  const usual = {
    sessions: median((h) => h.sessions),
    tickets: median((h) => h.tickets),
    stepsPerSession: median((h) => h.responses / h.sessions),
    contextPerStep: median((h) => h.tokens / h.responses),
  };
  // Replace one factor at a time. Independent medians need not multiply
  // to typical tokens, so anchor the first two counterfactuals at typical.
  const bySessions = (sample.typical * sessions) / usual.sessions;
  const bySteps = (bySessions * (current.stepsPerSession ?? 0)) / usual.stepsPerSession;
  const parts = {
    sessions: Math.round(bySessions) - sample.typical,
    steps: Math.round(bySteps) - Math.round(bySessions),
    context: sample.tokens - Math.round(bySteps),
  };
  const rise = sample.tokens - sample.typical;
  function reason(): NoticeReason {
    if (sample.sessions.length) {
      // Only an observed cause for a flagged session can outrank unknown.
      // Resolve simultaneous matches in plan order, independent of arrival.
      const causes = [
        'very_long_conversation',
        'same_call_repeated',
        'very_large_outputs',
        'many_failures_in_a_row',
        'many_helpers_started',
      ] as const;
      for (const cause of causes) {
        if (patterns.some((p) => p.reason === cause && sample.sessions.includes(p.sessionCode)))
          return cause;
      }
      const standout = slots.filter((s) => s.session_code === sample.sessions[0]);
      return standout.length && standout.every((s) => s.role === 'outside')
        ? 'outside_your_tickets'
        : 'not_clear';
    }
    if (
      sample.tokens <= rule.high * sample.busy &&
      sample.limits.some(([, l]) => l && l.rise > rule.high * l.busy)
    )
      return 'limit_faster_than_work';
    if (rise > 0 && 2 * sample.typical * (sessions - usual.sessions) >= rise * usual.sessions)
      return 'more_work';
    if (parts.steps > 0) return 'more_steps';
    if (parts.context > 0) return 'longer_conversations';
    return 'not_clear';
  }
  const cause = reason();
  // Aligned with sample.limits. A null reading remains unavailable there.
  const projections = sample.limits.map(([, reading]) => {
    if (
      !reading ||
      reading.percent === undefined ||
      reading.reset === undefined ||
      reading.rise <= 0
    )
      return null;
    const full = at + Math.ceil(((100 - reading.percent) * rule.span) / reading.rise);
    return full < reading.reset ? full : null;
  });
  return { unexpected: cause !== 'more_work', reason: cause, current, usual, parts, projections };
}

// Keep the runner's injected decider contract narrow for alternative checks.
export function verdictFor(
  e: Evidence,
  patterns: readonly SessionPattern[] = [],
): Verdict | typeof UNAVAILABLE {
  const times = new Set(e.quarters.map((q) => q.at));
  if (
    e.history.length < rule.minHours ||
    e.history.some((h) => h.sessions <= 0 || h.responses < rule.minTurns) ||
    e.quarters.length !== rule.span / rule.quarter ||
    e.quarters.some((q) =>
      q.slots.some((s) => s.ambiguous_tokens !== 0 || (s.ambiguous_responses ?? 0) !== 0),
    )
  )
    return UNAVAILABLE;
  for (let t = e.at - rule.span; t < e.at; t += rule.quarter) if (!times.has(t)) return UNAVAILABLE;
  return explain(e, patterns);
}
