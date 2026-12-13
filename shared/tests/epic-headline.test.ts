import { describe, expect, it } from 'vitest';
import { EPIC_HEADLINE_STATES, EPIC_VERDICTS } from '../src/epic-headline.js';
import { epicHeadlineSchema, epicListHeadlineSchema, epicCardSchema } from '../src/api/types.js';
import { itemDetailResponse, forYouRowSchema } from '../src/api/read.js';
import { roadmapRowSchema } from '../src/api/roadmap-read.js';

// The radio ids in DKT-470 prototype-epic-header.html v3, SHA-256
// 0a051e68c1b76bff99523ad582092f455c76b10665a66091970f23d4bb2f4083.
// "today" is a comparison; "loading" and "error" belong to the page shell.
const prototypeRecordStates = [
  'gf215',
  'gf215b',
  'idea',
  'asked',
  'planning',
  'planq',
  'approve',
  'tickets',
  'gaps',
  'ready',
  'unshaped',
  'waits',
  'nobody',
  'cancelled',
  'loop',
  'building',
  'paused',
  'tq',
  'quiet',
  'alone',
  'checks',
  'bugs',
  'review',
  'stale',
  'fixing',
  'accepted',
  'goahead',
  'lastcheck',
  'golive',
  'failed',
  'done',
  'canceled',
  'projpause',
  'many',
  'probs',
  'later',
  'pick',
  'hand',
] as const;

describe('DKT-487 epic headline contract', () => {
  it('keeps exactly the prototype record states and six verdict keys', () => {
    expect(EPIC_HEADLINE_STATES).toEqual(prototypeRecordStates);
    expect(EPIC_VERDICTS).toEqual([
      'needs_you',
      'stuck',
      'waiting',
      'agents_on_it',
      'not_started',
      'done',
    ]);
    expect(epicHeadlineSchema.shape.state.safeParse('loading').success).toBe(false);
    expect(epicHeadlineSchema.shape.state.safeParse('unknown').success).toBe(false);
  });

  it('carries a verdict word as data and keeps list headlines minimal', () => {
    const list = {
      verdict: 'waiting',
      verdict_word: 'Waiting',
      text: 'Another epic is moving.',
      at_epic: 'DKT-3',
    };
    expect(epicListHeadlineSchema.parse(list)).toEqual(list);
    expect(epicListHeadlineSchema.safeParse({ ...list, state: 'waits' }).success).toBe(false);
    expect(epicListHeadlineSchema.safeParse({ ...list, owner_rows: [] }).success).toBe(false);
    expect(epicListHeadlineSchema.safeParse({ ...list, counts: { later: 0 } }).success).toBe(false);
    expect(epicListHeadlineSchema.safeParse({ ...list, verdict_word: undefined }).success).toBe(
      false,
    );
    expect(Object.keys(epicListHeadlineSchema.shape)).toEqual([
      'verdict',
      'verdict_word',
      'text',
      'at_epic',
    ]);
  });

  it('makes every new response field optional for an older page', () => {
    expect(itemDetailResponse.shape.headline.isOptional()).toBe(true);
    expect(epicCardSchema.shape.headline.isOptional()).toBe(true);
    expect(roadmapRowSchema.shape.headline.isOptional()).toBe(true);
    expect(itemDetailResponse.shape.latest_answer.isOptional()).toBe(true);
    expect(itemDetailResponse.shape.epic_waits.unwrap().element.shape.reason.isOptional()).toBe(
      true,
    );
    expect(forYouRowSchema.options[1]!.shape.documents.isOptional()).toBe(true);
    expect(itemDetailResponse.shape.documents.isOptional()).toBe(true);
  });
});
