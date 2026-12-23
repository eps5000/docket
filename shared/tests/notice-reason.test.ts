import { patternWords } from '../src/notices/wording.js';
import { expect, it } from 'vitest';
import { riseWords, exhaustionWords } from '../src/index.js';

it('uses the approved busy cause and balances signed contributions', () => {
  const parts = { sessions: 614000000, steps: -36000000, context: 34000000 };
  expect(riseWords('more_work', parts)).toEqual({
    detail: 'More sessions were working. That explains all of the rise.',
    contributions: [
      'More sessions: 614,000,000',
      'More steps per session: −36,000,000',
      'Longer conversations: 34,000,000',
    ],
  });
});
it('reports only the share explained by the chosen cause', () => {
  const parts = { sessions: 10, steps: 60, context: 30 };
  expect(riseWords('more_steps', parts).detail).toBe(
    'Sessions took more steps. That explains most of the rise.',
  );
  expect(riseWords('longer_conversations', parts).detail).toBe(
    'Conversations were longer. That explains part of the rise.',
  );
  expect(riseWords('not_clear', parts).detail).toBe('Docket can’t tell why usage rose.');
});
it('pairs the predicted time with the reset', () => {
  expect(exhaustionWords('13 Dec, about 4 pm', '18 Dec, 10 pm')).toBe(
    'Runs out 13 Dec, about 4 pm. Resets 18 Dec, 10 pm',
  );
});

it.each([
  ['very_long_conversation', 'Very long conversation'],
  ['same_call_repeated', 'Same call repeated'],
  ['very_large_outputs', 'Very large outputs'],
  ['many_failures_in_a_row', 'Failures in a row'],
  ['many_helpers_started', 'Helpers started'],
] as const)('uses the prototype check label for %s', (cause, label) => {
  expect(patternWords(cause)).toBe(label);
});
