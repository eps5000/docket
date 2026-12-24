import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { patternFor } from '../../src/domain/notices/patterns.js';
import { sessionCode } from '../../src/domain/usage-ingest/session.js';

const identity = {
  session_code: sessionCode('example'),
  asked_at: '2026-12-13T07:45:00Z',
  done_at: '2026-12-13T07:46:00Z',
};
const limits = {
  steps: 734,
  largest_context_tokens: 858094,
  most_repeated_call_count: 39,
  largest_output_bytes: 397124,
  errors: 13,
  helpers_started: 14,
};

it('reproduces the six maxima and leaves all 232 ordinary sessions unclassified', () => {
  const data = readFileSync(
    new URL('../fixtures/notice-replay/session-counts.csv', import.meta.url),
    'utf8',
  )
    .trim()
    .split('\n');
  expect(data).toHaveLength(232);
  const rows = data.map((line) => {
    const values = line.split(',').map(Number);
    expect(values).toHaveLength(6);
    expect(values.every((v) => Number.isSafeInteger(v) && v >= 0)).toBe(true);
    return values;
  });
  expect(Object.keys(limits).map((_, i) => Math.max(...rows.map((row) => row[i]!)))).toEqual(
    Object.values(limits),
  );
  for (const [
    steps,
    largest_context_tokens,
    most_repeated_call_count,
    largest_output_bytes,
    errors,
    helpers_started,
  ] of rows) {
    expect(
      patternFor({
        ...identity,
        steps: steps!,
        largest_context_tokens: largest_context_tokens!,
        most_repeated_call_count: most_repeated_call_count!,
        largest_output_bytes: largest_output_bytes!,
        errors: errors!,
        helpers_started: helpers_started!,
      }),
    ).toBe('not_clear');
  }
});

it('matches the Dec 13 coordinator peak, independently of the other metrics', () => {
  // 07:30 UTC. Only the measured peak is used from that session.
  expect(patternFor({ ...identity, ...limits, largest_context_tokens: 964912 })).toBe(
    'very_long_conversation',
  );
});

it('uses strict maxima and fixed priority, without inferring a cause from step count', () => {
  const base = { ...identity, ...limits, steps: limits.steps + 1 };
  expect(patternFor(base)).toBe('not_clear');
  const cases = [
    ['helpers_started', 'many_helpers_started'],
    ['errors', 'many_failures_in_a_row'],
    ['largest_output_bytes', 'very_large_outputs'],
    ['most_repeated_call_count', 'same_call_repeated'],
    ['largest_context_tokens', 'very_long_conversation'],
  ] as const;
  for (const [metric, reason] of cases) {
    base[metric]++;
    expect.soft(patternFor(base)).toBe(reason);
  }
  expect(patternFor({ ...base, steps: NaN })).toBe('not_clear');
  expect(patternFor({ ...identity, done_at: null })).toBe('not_clear');
  expect(patternFor(identity)).toBe('not_clear');
});
