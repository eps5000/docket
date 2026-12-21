import { expect, it } from 'vitest';
import { planLimitWords } from '../src/notices/wording.js';

it('uses the prototype weekly reading and source line', () => {
  expect(
    planLimitWords({
      client: 'codex',
      minutes: 10080,
      percent: 92,
      reset: '18 Dec, 10 pm',
      read: '3:50 pm',
    }),
  ).toEqual({
    label: 'Codex, weekly limit',
    value: '92% used',
    detail: 'resets 18 Dec, 10 pm · read 3:50 pm',
  });
});
it('labels a second account and an hourly window, including a reported zero', () => {
  expect(
    planLimitWords({
      client: 'codex',
      minutes: 300,
      account: 'account 2',
      percent: 0,
      reset: '18 Dec, 10 pm',
      read: '6 pm',
    }),
  ).toEqual({
    label: 'Codex account 2, 5-hour limit',
    value: '0% used',
    detail: 'resets 18 Dec, 10 pm · read 6 pm',
  });
});
it('never guesses the cause of a missing Codex reading', () => {
  expect(planLimitWords({ client: 'codex', percent: null })).toEqual({
    label: 'Codex, weekly limit',
    value: 'Not available',
    detail: '',
  });
});
it('explains why Claude is unavailable', () => {
  expect(planLimitWords({ client: 'claude-code', percent: null })).toEqual({
    label: 'Claude, weekly limit',
    value: 'Not available',
    detail: 'Claude doesn’t report it here',
  });
});
