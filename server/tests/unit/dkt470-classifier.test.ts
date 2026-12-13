import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EPIC_HEADLINE_STATES } from '@docket/shared';
import { classifyEpic, HEADLINE_ORDER } from '../../src/domain/epic-headline.js';
import { EPIC_HEADLINE_WORDS, epicWaitReason } from '../../src/domain/headline-words.js';

// The approved prototype-epic-header.html v3 is the independent wording oracle.
// Each row is verdict | sentence | second line | button, copied from its strip.
const prototype = {
  gf215: [
    'Needs you',
    "Can't start until you release two finished epics.",
    'GF-538 and GF-539 are built and need your go-ahead for production. One answer covers both.',
    'Answer on GF-538',
  ],
  gf215b: [
    'Waiting',
    'Starts after GF-538 and GF-539 are live.',
    'You released both. An agent is putting them live now.',
    '',
  ],
  idea: [
    'Not started',
    'This is only an idea so far.',
    'Nothing happens until you start planning.',
    'Start planning',
  ],
  asked: [
    'Waiting',
    'You asked for a plan. No agent has picked it up yet.',
    'Asked 20 minutes ago.',
    '',
  ],
  planning: [
    'Agents on it',
    'An agent is working out the plan.',
    "You'll get one set of questions, then one approval.",
    '',
  ],
  planq: [
    'Needs you',
    'Planning needs your answer.',
    '“Which header layout should agents build?” and 3 more choices.',
    'Answer',
  ],
  approve: [
    'Needs you',
    'The plan is ready for you to approve.',
    'A prototype, a spec and a plan.',
    'Review the plan',
  ],
  tickets: [
    'Agents on it',
    'You approved the plan. Agents are turning it into tickets.',
    'Building starts by itself after a final check.',
    '',
  ],
  gaps: [
    'Needs you',
    'Ready to build, with 2 open points for you to accept.',
    'Agents want to settle these while building.',
    'Review open points',
  ],
  ready: [
    'Not started',
    'Ready to build. No agent has started yet.',
    '7 tickets are planned and nothing is in the way.',
    '',
  ],
  unshaped: [
    'Agents on it',
    'Almost ready: 1 ticket still needs its details.',
    'An agent is finishing it. Building starts after that.',
    '',
  ],
  waits: [
    'Waiting',
    'Starts after GF-233 Assets.',
    'Agents are on GF-233: 6 of 10 tickets are done.',
    '',
  ],
  nobody: [
    'Stuck',
    "Can't start: it needs GF-230, and no agent is working on that.",
    'The coordinator was told 4 hours ago.',
    'Open GF-230',
  ],
  cancelled: [
    'Stuck',
    "Can't start: it waits for GF-102, which was canceled.",
    'An agent has to remove that link.',
    '',
  ],
  loop: [
    'Stuck',
    "Can't start: GF-233 and this epic each wait for the other.",
    'An agent has to remove one of the two links.',
    '',
  ],
  building: [
    'Agents on it',
    'Being built: 3 tickets in progress.',
    'Nothing for you right now.',
    '',
  ],
  paused: [
    'Waiting',
    'Building is paused until DKT-444 is checked.',
    'The same agent carries on after that.',
    '',
  ],
  tq: ['Needs you', 'Two tickets need your answer.', 'Other tickets carry on meanwhile.', ''],
  quiet: [
    'Stuck',
    'The agent on this stopped responding 3 hours ago.',
    'Its work so far is saved. You can give it to another agent.',
    'Hand over',
  ],
  alone: [
    'Stuck',
    'No agent is working on this, and 1 epic waits for it.',
    'The coordinator was told 4 hours ago.',
    '',
  ],
  checks: [
    'Agents on it',
    'Everything is built. Final checks are running.',
    "You'll be asked to try it next.",
    '',
  ],
  bugs: [
    'Agents on it',
    'Built, but 2 bugs must be fixed before release.',
    'Agents are on both.',
    '',
  ],
  review: [
    'Needs you',
    'Ready for you to try.',
    '2 things to check on docket-dev, about 20 minutes.',
    'Open review',
  ],
  stale: [
    'Needs you',
    'Ready for you to try, but it changed after it was sent.',
    'An agent should refresh the review. You can start now or wait.',
    'Open review',
  ],
  fixing: [
    'Agents on it',
    'Agents are fixing the 2 things you found.',
    "You'll get a new review when they're done.",
    '',
  ],
  accepted: [
    'Needs you',
    'Accepted. Press Update to put it live.',
    'Production still runs the version from Dec 11.',
    'Open Update',
  ],
  goahead: [
    'Needs you',
    'Built and checked. Release it to production?',
    '18 epics wait for this. Your answer also covers GF-539.',
    'Answer',
  ],
  lastcheck: [
    'Stuck',
    'Built, but nobody is doing the last production check.',
    'The coordinator was told 1 hour ago.',
    '',
  ],
  golive: ['Agents on it', 'Going live now.', 'Docket is checking that production works.', ''],
  failed: [
    'Stuck',
    'The release failed. Production still runs the version before it.',
    'An agent is looking into it.',
    'See what failed',
  ],
  done: ['Done', 'Done and live since Dec 11.', 'All 7 tickets finished.', ''],
  canceled: ['Closed', 'Canceled on Dec 3.', 'Your reason: “Playtest feedback moves to V2.”', ''],
  projpause: [
    'Waiting',
    'You paused Gameflow. Nothing starts until you resume it.',
    'Your note: “Finish the CI cleanup first.”',
    'Resume Gameflow',
  ],
  many: ['Needs you', '3 things need you.', 'The first one holds up the most work.', ''],
  probs: ['Agents on it', 'Being built: 1 ticket in progress.', 'Nothing for you right now.', ''],
  later: ['Agents on it', 'Being built: 3 tickets in progress.', 'Nothing for you right now.', ''],
  pick: [
    'Needs you',
    'The agent that asked you is gone. Who should get your answer?',
    'You answered on Dec 3. Two other agents are on this epic now.',
    'Choose',
  ],
  hand: [
    'Not started',
    'Ready to build. No agent has started yet.',
    'You set this status yourself.',
    '',
  ],
} as const;

const verdictKey = {
  'Needs you': 'needs_you',
  Stuck: 'stuck',
  Waiting: 'waiting',
  'Agents on it': 'agents_on_it',
  'Not started': 'not_started',
  Done: 'done',
  Closed: 'done',
} as const;

describe('DKT-497 approved epic headline rules', () => {
  it('has exactly one prototype row for every record state', () => {
    expect(Object.keys(prototype)).toEqual([...EPIC_HEADLINE_STATES]);
    expect(Object.keys(EPIC_HEADLINE_WORDS)).toEqual([...EPIC_HEADLINE_STATES]);
  });

  it.each(Object.entries(prototype))(
    '%s has the approved verdict, sentence, second line and button',
    (state, [word, text, detail, button]) => {
      const result = classifyEpic({ signals: [state], actionHref: '/target' });
      expect([
        result.verdict_word,
        result.text,
        result.detail ?? '',
        result.action?.label ?? '',
      ]).toEqual([word, text, detail, button]);
      expect(result.verdict).toBe(verdictKey[word]);
      expect(result.state).toBe(state);
    },
  );

  it('chooses the earlier rule for every neighbouring pair, independent of signal order', () => {
    for (let i = 0; i < HEADLINE_ORDER.length - 1; i += 1) {
      const [earlier, later] = HEADLINE_ORDER.slice(i, i + 2);
      expect(classifyEpic({ signals: [later!, earlier!] }).state).toBe(earlier);
      expect(classifyEpic({ signals: [earlier!, later!] }).state).toBe(earlier);
    }
  });

  it('keeps the BUILD_SPEC state table in the same order as the classifier', () => {
    const document = readFileSync(resolve(process.cwd(), '../docs/BUILD_SPEC.md'), 'utf8');
    const section = document
      .split('### 5.76 Epic headline classification')[1]
      ?.split('## 6. MCP tool contract')[0];
    expect(section).toBeTruthy();
    const rows = [...section!.matchAll(/^\| \d+ \| ([^|]+) \|/gm)];
    const groups = rows.map((row) => [...row[1]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]));
    expect(groups.map((group) => group[0])).toEqual(HEADLINE_ORDER);
    expect(groups.flat().sort()).toEqual([...EPIC_HEADLINE_STATES].sort());
  });

  it.each(['quiet', 'alone', 'lastcheck'])(
    '%s is stuck only without an active agent, owner ask or ordinary wait',
    (state) => {
      expect(classifyEpic({ signals: [state] }).verdict).toBe('stuck');
      expect(classifyEpic({ signals: [state], activeAgent: true }).verdict).not.toBe('stuck');
      expect(classifyEpic({ signals: [state], ownerAsk: true }).verdict).not.toBe('stuck');
      expect(classifyEpic({ signals: [state], ordinaryWait: true }).verdict).not.toBe('stuck');
    },
  );

  it.each(['nobody', 'cancelled', 'loop', 'failed'])(
    '%s is stuck because a dependency or release cannot clear',
    (state) => {
      expect(classifyEpic({ signals: [state] }).verdict).toBe('stuck');
      expect(classifyEpic({ signals: [state], activeAgent: true }).verdict).toBe('stuck');
    },
  );

  it('renders the four approved wait-reason lines from one word table', () => {
    expect(epicWaitReason('nobody')).toBe('No agent is working on it.');
    expect(epicWaitReason('cancelled')).toBe('Canceled.');
    expect(epicWaitReason('loop')).toBe('Waits for this epic.');
    expect(epicWaitReason('building', { done: 6, total: 10 })).toBe(
      'Being built: 6 of 10 tickets done.',
    );
  });

  it('uses record-specific names and notice times supplied by the reader', () => {
    const result = classifyEpic({
      signals: ['nobody'],
      actionHref: '/items/DKT-9',
      replacements: {
        'GF-230': 'DKT-9',
        '4 hours': '2 hours',
      },
    });
    expect(result.text).toContain('DKT-9');
    expect(result.text).not.toContain('GF-230');
    expect(result.detail).toContain('2 hours');
    expect(result.action).toEqual({ label: 'Open DKT-9', href: '/items/DKT-9', primary: false });
  });

  it('replaces each original name once even when replacement names overlap', () => {
    const result = classifyEpic({
      signals: ['gf215'],
      replacements: { 'GF-538': 'GF-539', 'GF-539': 'GF-540' },
      actionHref: '/items/GF-539',
    });
    expect(result.detail).toContain('GF-539 and GF-540 are built');
    expect(result.detail).not.toContain('GF-540 and GF-540');
    expect(result.action?.label).toBe('Answer on GF-539');
  });

  it('puts an independently true owner ask ahead of a failed release', () => {
    expect(classifyEpic({ signals: ['failed'], ownerAsk: true }).verdict).toBe('needs_you');
    expect(classifyEpic({ signals: ['planq', 'failed'], ownerAsk: true }).state).toBe('planq');
    expect(classifyEpic({ signals: ['failed'], ownerAsk: false }).state).toBe('failed');
  });

  it('keeps words only in headline-words, with no banned terms or internal state names', () => {
    const words = Object.values(EPIC_HEADLINE_WORDS).flatMap(Object.values).join(' ');
    expect(words).not.toMatch(
      /\b(substatus|claimable|coordinator relay|moot|unshaped|dispatch)\b/i,
    );
    for (const state of [
      'gf215',
      'gf215b',
      'planq',
      'unshaped',
      'tq',
      'projpause',
      'goahead',
      'lastcheck',
    ])
      expect(words).not.toMatch(new RegExp(`\\b${state}\\b`, 'i'));
    for (const file of [
      'server/src/domain/epic-headline.ts',
      'server/src/domain/epic-headline-read.ts',
      'shared/src/epic-headline.ts',
    ]) {
      const source = readFileSync(resolve(process.cwd(), '..', file), 'utf8');
      for (const [, [word, text, detail, button]] of Object.entries(prototype)) {
        for (const phrase of [word, text, detail, button].filter((value) => value.length > 8))
          expect(source).not.toContain(phrase);
      }
    }
  });

  it('falls back to the status only without owner work and logs an unhandled state once', () => {
    const log = vi.fn();
    const first = classifyEpic({ signals: [], status: 'Planning', ownerAsk: false }, log);
    const second = classifyEpic({ signals: [], status: 'Planning', ownerAsk: false }, log);
    expect(first.text).toBe('Planning');
    expect(first.detail).toBe('Nothing for you right now.');
    expect(second).toEqual(first);
    expect(log).toHaveBeenCalledTimes(1);
    expect(classifyEpic({ signals: [], status: 'Planning', ownerAsk: true }, log).detail).not.toBe(
      'Nothing for you right now.',
    );
    const review = classifyEpic({ signals: [], status: 'Review', ownerAsk: false }, log);
    expect(review.verdict).toBe('waiting');
    expect(review.verdict_word).toBe('Waiting');
    expect(review.text).toBe('Review');
  });
});
