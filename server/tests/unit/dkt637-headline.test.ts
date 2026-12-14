import { expect, it } from 'vitest';
import { classifyEpic } from '../../src/domain/epic-headline.js';
import { epicHeadlineWords, type EpicHeadlineValues } from '../../src/domain/headline-words.js';

const values = {
  acceptedInReview: true,
  doneTickets: 1,
  totalTickets: 2,
  openBugs: 0,
} as EpicHeadlineValues;

it('keeps an accepted epic with unfinished tickets in agent work, outside Needs you', () => {
  const headline = classifyEpic({
    signals: ['accepted', 'building'],
    status: 'progress',
    activeAgent: true,
    ownerAsk: false,
    values,
  });
  expect(headline).toMatchObject({
    state: 'building',
    verdict: 'agents_on_it',
  });
  expect(headline.action).toBeUndefined();
});

it('keeps accepted epics with remaining release checks in agent work', () => {
  expect(
    classifyEpic({ signals: ['accepted', 'checks'], status: 'progress', values }),
  ).toMatchObject({
    state: 'checks',
    verdict: 'agents_on_it',
  });
});

it('shows accepted work as finished only with no open agent state', () => {
  expect(classifyEpic({ signals: ['accepted'], status: 'progress', values })).toMatchObject({
    state: 'accepted',
    verdict: 'done',
  });
  expect(epicHeadlineWords('accepted', { ...values, acceptedInReview: false }).text).toBe(
    'Built and checked. The work is finished.',
  );
});

it('keeps a failed release above historical acceptance', () => {
  expect(classifyEpic({ signals: ['accepted', 'failed'], status: 'review', values })).toMatchObject(
    {
      state: 'failed',
      verdict: 'stuck',
    },
  );
});

it('keeps an open Bug above historical acceptance', () => {
  expect(classifyEpic({ signals: ['accepted', 'bugs'], status: 'progress', values })).toMatchObject(
    {
      state: 'bugs',
      verdict: 'agents_on_it',
    },
  );
});
