import type { Evidence } from './service.js';
import type { NoticeReason } from '@docket/shared';
import { placedRole } from '../usage-ingest/session.js';
import { patternFor } from './patterns.js';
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

function explain({ at, quarters, history, sample, session_checks }: Evidence) {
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
      const standout = slots.filter((s) => s.session_code === sample.sessions[0]);
      if (session_checks !== undefined) {
        if (!standout.some((s) => s.project !== null && placedRole(s.role))) return 'not_clear';
        return patternFor(session_checks.find((c) => c.session_code === sample.sessions[0]));
      }
      // Older evidence recorded outside attribution without session checks.
      return standout.length && standout.every((s) => s.role === 'outside')
        ? 'outside_your_tickets'
        : 'not_clear';
    }
    // A below-threshold increase is still extra work. Only a flat or
    // declining token count supports the limit-only explanation.
    if (rise <= 0) {
      return sample.limits.some(([, l]) => l && l.rise > rule.high * l.busy)
        ? 'limit_faster_than_work'
        : 'not_clear';
    }
    if (
      sessions > usual.sessions &&
      2 * sample.typical * (sessions - usual.sessions) >= rise * usual.sessions
    )
      return 'more_work';
    // A positive balancing amount alone is not evidence of growth.
    if (
      parts.steps > 0 &&
      current.stepsPerSession !== null &&
      current.stepsPerSession > usual.stepsPerSession
    )
      return 'more_steps';
    if (
      parts.context > 0 &&
      current.contextPerStep !== null &&
      current.contextPerStep > usual.contextPerStep
    )
      return 'longer_conversations';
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
export function verdictFor(e: Evidence): Verdict | typeof UNAVAILABLE {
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
  return explain(e);
}
