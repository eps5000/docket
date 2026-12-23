import { expect, it } from 'vitest';
import { verdictFor, UNAVAILABLE } from '../../src/domain/notices/reason.js';
import type { Evidence } from '../../src/domain/notices/service.js';
import { rule } from '../../src/domain/notices/rule.js';

function evidence(
  sessions: number,
  responses: number,
  tokens: number,
  tickets = sessions,
): Evidence {
  const at = Date.parse('2026-12-13T02:00Z');
  const divide = (n: number, i: number) => Math.floor(n / sessions) + Number(i < n % sessions);
  const slots = Array.from({ length: sessions }, (_, i) => ({
    session_code: String(i),
    project: 'example',
    item: 'T-' + (i % tickets),
    role: null,
    provider: 'codex',
    responses: divide(responses, i),
    confident_tokens: divide(tokens, i),
    ambiguous_tokens: 0,
    fresh_input: divide(tokens, i),
    cached_input: 0,
    cache_write: 0,
    output: 0,
  }));
  return {
    at,
    sample: {
      status: 'ready',
      workingHours: 48,
      tokens,
      typical: 100,
      busy: 120,
      p99: 150,
      sessions: [],
      limits: [],
    },
    quarters: Array.from({ length: 12 }, (_, i) => ({
      at: at - rule.span + i * rule.quarter,
      slots: i === 0 ? slots : [],
    })),
    history: Array.from({ length: 48 }, (_, i) => ({
      at: at - rule.span - i * 4 * rule.quarter,
      tokens: 100,
      responses: 10,
      sessions: 2,
      tickets: 1,
    })),
  };
}

it('attributes exactly half to sessions inclusively and balances the remaining tokens', () => {
  expect(verdictFor(evidence(4, 24, 300))).toMatchObject({
    unexpected: false,
    reason: 'more_work',
    parts: { sessions: 100, steps: 40, context: 60 },
  });
});

it('chooses more steps before longer conversations', () => {
  expect(verdictFor(evidence(2, 15, 240))).toMatchObject({
    unexpected: true,
    reason: 'more_steps',
    parts: { sessions: 0, steps: 50, context: 90 },
  });
});

it('keeps offsetting decreases in the sum when context grows', () => {
  expect(verdictFor(evidence(2, 8, 240))).toMatchObject({
    unexpected: true,
    reason: 'longer_conversations',
    parts: { sessions: 0, steps: -20, context: 160 },
  });
});

it('a standout without a pattern overrides the volume explanation', () => {
  const e = evidence(6, 30, 300);
  e.sample.sessions = ['0'];
  expect(verdictFor(e)).toMatchObject({ unexpected: true, reason: 'not_clear' });
});

it('reports a fast limit with no additional tokens separately', () => {
  const e = evidence(2, 10, 100);
  e.sample.limits = [['codex:1:10080', { rise: 9, busy: 4 }]];
  expect(verdictFor(e)).toMatchObject({ unexpected: true, reason: 'limit_faster_than_work' });
});

it('does not compare incomplete or ambiguous windows', () => {
  const e = evidence(4, 24, 300);
  expect(verdictFor(e)).toMatchObject({ reason: 'more_work' });
  e.quarters[0]!.slots[0]!.ambiguous_tokens = 1;
  expect(verdictFor(e)).toEqual(UNAVAILABLE);
  e.quarters.shift();
  expect(verdictFor(e)).toEqual(UNAVAILABLE);
  expect(verdictFor({ ...evidence(4, 24, 300), history: [] })).toEqual(UNAVAILABLE);
});

it('reproduces the approved 8 pm comparison independently of input order', () => {
  const e = evidence(41, 4650, 866000000, 16);
  Object.assign(e.sample, { typical: 254000000, busy: 563000000 });
  // Controlled baseline from DKT-539 prototype-notices.html v1, busy Why table,
  // and findings.md v3. The later DB export has different medians (DKT-591.md).
  // Independent medians for totals, steps per session and context per step.
  e.history.forEach((h, i) =>
    Object.assign(h, {
      sessions: 12,
      tickets: 6,
      responses: i < 16 ? 1300 : i < 32 ? 1416 : 1600,
      tokens: i < 16 ? 254000000 : i < 32 ? 1416 * 168000 : 1600 * 168000,
    }),
  );
  const result = verdictFor(e);
  expect(result).toMatchObject({
    unexpected: false,
    reason: 'more_work',
    current: {
      sessions: 41,
      tickets: 16,
      stepsPerSession: 4650 / 41,
      contextPerStep: 866000000 / 4650,
    },
    usual: { sessions: 12, tickets: 6, stepsPerSession: 118, contextPerStep: 168000 },
  });
  e.history.reverse();
  e.quarters.reverse();
  for (const q of e.quarters) q.slots.reverse();
  expect(JSON.stringify(verdictFor(e))).toBe(JSON.stringify(result));
});

it('projects only before reset and distinguishes missing from zero pace', () => {
  const e = evidence(4, 24, 300);
  const reading = { rise: 9, busy: 4, percent: 39, reset: e.at + 73200001 };
  const equal = { ...reading, reset: e.at + 73200000 };
  const flat = { ...reading, rise: 0 };
  e.sample.limits = [
    ['a', reading],
    ['b', equal],
    ['c', flat],
    ['d', null],
  ];
  expect(verdictFor(e)).toMatchObject({ projections: [e.at + 73200000, null, null, null] });
});

it('keeps the outside reason for a standout anonymous session', () => {
  const e = evidence(4, 24, 300);
  e.sample.sessions = ['0'];
  Object.assign(e.quarters[0]!.slots[0]!, { role: 'outside', item: null, project: null });
  expect(verdictFor(e)).toMatchObject({ unexpected: true, reason: 'outside_your_tickets' });
});

it.each([
  'very_long_conversation',
  'same_call_repeated',
  'very_large_outputs',
  'many_failures_in_a_row',
  'many_helpers_started',
] as const)('prioritizes a matching standout pattern: %s', (reason) => {
  const e = evidence(4, 24, 300);
  e.sample.sessions = ['0'];
  const other = { sessionCode: '1', reason: 'very_long_conversation' } as const;
  const match = { sessionCode: '0', reason };
  expect(verdictFor(e, [other])).toMatchObject({ reason: 'not_clear' });
  expect(verdictFor(e, [other, match])).toMatchObject({ unexpected: true, reason });
  expect(JSON.stringify(verdictFor(e, [match, other]))).toEqual(
    JSON.stringify(verdictFor(e, [other, match])),
  );
});

it('keeps an explained rise expected even when only the limit crosses its threshold', () => {
  const e = evidence(3, 15, 150);
  e.sample.limits = [['codex:1:10080', { rise: 9, busy: 4 }]];
  expect(verdictFor(e)).toMatchObject({
    unexpected: false,
    reason: 'more_work',
    parts: { sessions: 50, steps: 0, context: 0 },
  });
});

it('does not infer a longer conversation from a residual when context actually fell', () => {
  const e = evidence(4, 20, 500);
  Object.assign(e.sample, { typical: 300, busy: 300 });
  // Median 300 tokens, 4 sessions, 5 steps/session, 30 tokens/step.
  e.history.forEach((h, i) =>
    Object.assign(
      h,
      i < 23
        ? { sessions: 2, responses: 10, tokens: 300 }
        : i < 46
          ? { sessions: 6, responses: 30, tokens: 300 }
          : { sessions: 4, responses: 20, tokens: 600 },
    ),
  );
  expect(verdictFor(e)).toMatchObject({
    unexpected: true,
    reason: 'not_clear',
    current: { contextPerStep: 25 },
    usual: { contextPerStep: 30 },
  });
});
