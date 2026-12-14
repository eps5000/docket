import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EPIC_HEADLINE_STATES } from '@docket/shared';
import { classifyEpic, HEADLINE_ORDER } from '../../src/domain/epic-headline.js';
import {
  EPIC_HEADLINE_WORDS,
  epicWaitReason,
  type EpicHeadlineValues,
} from '../../src/domain/headline-words.js';

function liveValues(changes: Partial<EpicHeadlineValues> = {}): EpicHeadlineValues {
  return {
    now: '2026-12-13T20:00:00Z',
    closedAt: null,
    live: false,
    canceledReason: null,
    projectName: null,
    projectBuildsDocket: false,
    projectNote: null,
    target: null,
    targetTitle: null,
    targetProject: null,
    targetSentence: null,
    targets: [],
    doneTickets: 0,
    totalTickets: 0,
    activeTickets: 0,
    unshapedTickets: 0,
    ticketQuestions: 0,
    openPoints: 0,
    ownerThings: 0,
    waitingEpics: 0,
    openBugs: 0,
    findings: null,
    checkCount: null,
    reviewMinutes: null,
    reviewEnvironment: null,
    question: null,
    planningDocuments: [],
    moreChoices: 0,
    otherTicketsHeld: true,
    futureReview: true,
    firstOwnerBlocks: true,
    answerAt: null,
    otherAgents: 0,
    askedAt: null,
    noticeAt: null,
    quietAt: null,
    pausedOn: null,
    productionAt: null,
    acceptedInReview: false,
    releaseAlso: [],
    allBugsHeld: false,
    hasWait: false,
    needsOther: false,
    stuckOther: false,
    hasAgent: false,
    promoting: true,
    ...changes,
  };
}

it('mentions production checks during promoting, not just after the release answer', () => {
  expect(
    classifyEpic({ signals: ['golive'], values: liveValues({ promoting: false }) }).detail,
  ).toBe('');
  expect(
    classifyEpic({ signals: ['golive'], values: liveValues({ promoting: true }) }).detail,
  ).toBe('Docket is checking that production works.');
});

it('uses actual days and the pinned document order in live words', () => {
  const quiet = classifyEpic({
    signals: ['quiet'],
    values: liveValues({ quietAt: '2026-12-10T20:00:00Z' }),
  });
  expect(quiet.text).toContain('3 days ago');
  const approval = classifyEpic({
    signals: ['approve'],
    values: liveValues({ planningDocuments: ['plan.md', 'spec.md', 'prototype-header.html'] }),
  });
  expect(approval.detail).toBe('A prototype, a spec and a plan.');
});

it('repeats the end-of-chain epic sentence when it is stuck for another reason', () => {
  const headline = classifyEpic({
    signals: ['nobody'],
    atEpic: 'BX-42',
    values: liveValues({
      target: 'BX-42',
      targetTitle: 'Deployment gate',
      targetProject: 'BX',
      targetSentence: 'The release failed. Production still runs the version before it.',
      stuckOther: true,
    }),
  });
  expect(headline.text).toBe("Can't start: it needs BX-42 Deployment gate (BX).");
  expect(headline.detail).toBe('The release failed. Production still runs the version before it.');
});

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

const recordCases = [
  liveValues({
    target: 'AC-12',
    targetTitle: 'Sound library',
    targetSentence: 'An agent is working out the plan.',
    targets: ['AC-12', 'AC-13'],
    closedAt: '2026-10-04T12:00:00Z',
    canceledReason: 'Changed scope',
    projectName: 'Acorn',
    projectNote: 'Finish the draft',
    doneTickets: 2,
    totalTickets: 2,
    activeTickets: 2,
    unshapedTickets: 2,
    ticketQuestions: 2,
    openPoints: 2,
    ownerThings: 2,
    waitingEpics: 2,
    openBugs: 2,
    findings: 2,
    checkCount: 2,
    reviewMinutes: 12,
    reviewEnvironment: 'review box',
    question: 'Which layout?',
    planningDocuments: ['prototype-layout.html', 'spec.md', 'plan.md'],
    moreChoices: 2,
    answerAt: '2026-10-04T12:00:00Z',
    otherAgents: 2,
    askedAt: '2026-12-13T19:37:00Z',
    noticeAt: '2026-12-13T18:00:00Z',
    quietAt: '2026-12-13T18:00:00Z',
    pausedOn: 'AC-27',
    productionAt: '2026-10-04T12:00:00Z',
    releaseAlso: ['AC-13'],
  }),
  liveValues({
    target: 'XY-73',
    targetTitle: 'Board view',
    targetSentence: 'Planning needs your answer.',
    targets: ['XY-73', 'XY-74'],
    closedAt: '2026-09-08T12:00:00Z',
    canceledReason: 'No longer needed',
    projectName: 'Xylophone',
    projectNote: 'Finish the import',
    doneTickets: 5,
    totalTickets: 6,
    activeTickets: 5,
    unshapedTickets: 5,
    ticketQuestions: 5,
    openPoints: 5,
    ownerThings: 5,
    waitingEpics: 5,
    openBugs: 5,
    findings: 5,
    checkCount: 5,
    reviewMinutes: 31,
    reviewEnvironment: 'candidate box',
    question: 'Which color?',
    planningDocuments: ['map.md', 'plan.md'],
    moreChoices: 5,
    answerAt: '2026-09-08T12:00:00Z',
    otherAgents: 5,
    askedAt: '2026-12-13T15:00:00Z',
    noticeAt: '2026-12-13T15:00:00Z',
    quietAt: '2026-12-13T15:00:00Z',
    pausedOn: 'XY-91',
    productionAt: '2026-09-08T12:00:00Z',
    releaseAlso: ['XY-74'],
  }),
] as const;

const varyingStates = new Set([
  'gf215',
  'gf215b',
  'asked',
  'approve',
  'planq',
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
  'bugs',
  'review',
  'fixing',
  'accepted',
  'goahead',
  'lastcheck',
  'done',
  'canceled',
  'projpause',
  'many',
  'probs',
  'later',
  'pick',
]);

describe('DKT-538 two real-record value sets for every state', () => {
  it.each(EPIC_HEADLINE_STATES)('%s never uses a prototype example value', (state) => {
    const outputs = recordCases.map((values) =>
      classifyEpic({
        signals: [state],
        values,
        actionHref: `/items/${values.target}`,
      }),
    );
    for (const output of outputs) {
      expect(output.state).toBe(state);
      expect(`${output.text} ${output.detail} ${output.action?.label ?? ''}`).not.toMatch(
        /GF-538|GF-539|GF-230|GF-233|Dec 11|Dec 3|18 epics|4 hours|7 tickets|3 more choices/,
      );
    }
    if (varyingStates.has(state)) {
      expect([outputs[0]!.text, outputs[0]!.detail, outputs[0]!.action?.label]).not.toEqual([
        outputs[1]!.text,
        outputs[1]!.detail,
        outputs[1]!.action?.label,
      ]);
    }
  });
});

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

  it.each(['alone', 'lastcheck'])(
    '%s is stuck only without an active agent, owner ask or ordinary wait',
    (state) => {
      expect(classifyEpic({ signals: [state] }).verdict).toBe('stuck');
      expect(classifyEpic({ signals: [state], activeAgent: true }).verdict).not.toBe('stuck');
      expect(classifyEpic({ signals: [state], ownerAsk: true }).verdict).not.toBe('stuck');
      expect(classifyEpic({ signals: [state], ordinaryWait: true }).verdict).not.toBe('stuck');
    },
  );

  it('a stale holder is stuck even while its lease still holds the epic', () => {
    expect(classifyEpic({ signals: ['quiet'], activeAgent: true }).state).toBe('quiet');
    expect(classifyEpic({ signals: ['quiet'], ownerAsk: true }).state).not.toBe('quiet');
  });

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
      values: liveValues({ target: 'DKT-9', noticeAt: '2026-12-13T18:00:00Z' }),
    });
    expect(result.text).toContain('DKT-9');
    expect(result.text).not.toContain('GF-230');
    expect(result.detail).toContain('2 hours');
    expect(result.action).toEqual({ label: 'Open DKT-9', href: '/items/DKT-9', primary: false });
  });

  it('uses each target record once even when their names overlap', () => {
    const result = classifyEpic({
      signals: ['gf215'],
      values: liveValues({ target: 'AC-12', targets: ['AC-12', 'AC-120'] }),
      actionHref: '/items/GF-539',
    });
    expect(result.detail).toContain('AC-12 and AC-120 are built');
    expect(result.detail).not.toContain('AC-120 and AC-120');
    expect(result.action?.label).toBe('Answer on AC-12');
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
