// @vitest-environment jsdom
/**
 * What is kept of an unsent answer (DKT-667): the cases the window's own tests
 * (questionWindow.test.tsx) don't reach. All content is synthetic.
 */
import { beforeEach, expect, it } from 'vitest';
import type { QuestionEntryItem, QuestionForm, QuestionSet } from '@docket/shared';
import { OTHER } from '../shared/QuestionFields';
import {
  forgetClosed,
  forgetDraft,
  keepFormDraft,
  keepStepDraft,
  keptFormDraft,
  keptStepDraft,
  textSoFar,
} from './drafts';
import { NONE, initialDraft } from './stepDraft';
import { openWindow, windowReducer } from './windowState';

const grant = {
  project: 'RCP',
  scope: { kind: 'item' as const, id: 'RCP-12' },
  descendants: [],
  operation: 'merge',
  target: 'synthetic-pr-12',
  environment: 'github',
  role: 'agent',
  required_outcome: 'One synthetic merge.',
  red_lines: [],
  delegated_choices: [],
  owner_only_choices: [],
  max_uses: 1,
  expires_at: '2026-12-20T12:00:00.000Z',
};
const form: QuestionForm = {
  context: 'Lists can be sent to someone else.',
  why_it_matters: 'It decides what the sharing screen offers.',
  options: [
    { label: 'Yes', description: 'Do it.', consequences: 'It is done.', recommended: true },
    { label: 'No', description: 'Leave it.', consequences: 'Nothing changes.' },
  ],
  recommendation_reason: 'It is ready.',
  details: null,
};
const question = (id: string, more: Partial<QuestionEntryItem> = {}) =>
  ({
    id,
    version: 1,
    kind: 'plain',
    state: 'needed',
    form,
    rule: null,
    answer: null,
    closed: null,
    ...more,
  }) as QuestionEntryItem;
const permission = question('q_p', {
  kind: 'permission',
  form: { ...form, proposed_grant: { approve_option: 'Yes', grant } },
});
const setOf = (item_id: string, ...questions: QuestionEntryItem[]) =>
  ({ item_id, questions }) as QuestionSet;
const A = question('q_a');
const typed = (q: QuestionEntryItem, note: string) => ({ ...initialDraft(q), note });
const stored = (id: string) => sessionStorage.getItem(`docket.question-answer.${id}`);

beforeEach(() => sessionStorage.clear());

it('stores the text and limits of a permission, never the choice', () => {
  keepStepDraft('RCP-1', permission, {
    ...typed(permission, 'Only today.'),
    picked: 'Yes',
    grant: { ...grant, target: 'synthetic-pr-13' },
  });
  expect(JSON.parse(stored('q_p')!).draft.picked).toBeNull();
  expect(keptStepDraft(permission)).toMatchObject({
    picked: null,
    note: 'Only today.',
    grant: { target: 'synthetic-pr-13' },
  });
  // Changed by the agent: its new limits count, not the edited old ones.
  expect(keptStepDraft({ ...permission, version: 2 })).toMatchObject({
    picked: null,
    note: 'Only today.',
    grant: { target: 'synthetic-pr-12' },
  });
  // Picked and nothing else: there is nothing to keep.
  keepStepDraft('RCP-1', permission, { ...initialDraft(permission), picked: 'Yes' });
  expect(stored('q_p')).toBeNull();
});

it.each(['Yes', 'No'])(
  'a permission picked as %s in today’s form starts unpicked here',
  (picked) => {
    const inForm = { id: 'q_p', form: permission.form, version: 1, set: 'RCP-1' };
    keepFormDraft(inForm, { draft: { picked, note: 'Only today.', other: '' }, grant });
    expect(keptStepDraft(permission)).toMatchObject({ picked: null, note: 'Only today.' });
    // Today's form itself keeps its choice, as before.
    expect(keptFormDraft(inForm).draft.picked).toBe(picked);
  },
);

it('reads what an older page stored, and ignores anything else', () => {
  const put = (value: unknown) =>
    sessionStorage.setItem('docket.question-answer.q_a', JSON.stringify(value));
  const inForm = { id: 'q_a', form, version: 1, set: 'RCP-1' };
  // It stored the start of every question on the page. Nobody typed that.
  put({ draft: { picked: 'Yes', note: '', other: '' } });
  expect(keptStepDraft(A)).toBeNull();
  put({ draft: { picked: null, note: '', other: 'Ask the others.' } });
  expect(keptStepDraft(A)).toMatchObject({ note: 'Ask the others.', picked: null });
  expect(keptFormDraft(inForm).draft).toEqual({
    picked: OTHER,
    note: '',
    other: 'Ask the others.',
  });
  for (const broken of [null, 7, { draft: { picked: 3 } }, { draft: 'x' }]) {
    put(broken);
    expect(keptStepDraft(A)).toBeNull();
    expect(keptFormDraft(inForm).draft.picked).toBe('Yes');
  }
  sessionStorage.setItem('docket.question-answer.q_a', '{');
  expect(keptStepDraft(A)).toBeNull();
});

it('clears only questions of the set that was read', () => {
  const B = question('q_b');
  keepStepDraft('RCP-1', A, typed(A, 'a'));
  keepStepDraft('RCP-1', B, typed(B, 'b'));
  keepStepDraft('RCP-9', question('q_other'), typed(A, 'other epic'));
  forgetClosed(setOf('RCP-1', A), textSoFar());
  expect([stored('q_a'), stored('q_b'), stored('q_other')].map(Boolean)).toEqual([
    true,
    false,
    true,
  ]);
  // Answered elsewhere, and read because its button was pressed.
  forgetClosed(setOf('RCP-1', { ...A, version: 2, answer: {} } as QuestionEntryItem), textSoFar());
  expect(stored('q_a')).toBeNull();
});

it('a read or a save never clears what was written after it started', () => {
  keepStepDraft('RCP-1', A, typed(A, 'before'));
  const asOf = textSoFar();
  // The same text again is not a new one.
  keepStepDraft('RCP-1', A, typed(A, 'before'));
  forgetClosed(setOf('RCP-1'), asOf);
  expect(stored('q_a')).toBeNull();
  keepStepDraft('RCP-1', A, typed(A, 'after'));
  forgetClosed(setOf('RCP-1'), asOf);
  forgetDraft('q_a', asOf);
  expect(keptStepDraft(A)).toMatchObject({ note: 'after' });
  // The next read clears it, when the question is really gone.
  forgetClosed(setOf('RCP-1'), textSoFar());
  expect(stored('q_a')).toBeNull();
});

it('a change typed on a saved answer stays when the questions are read without it (DKT-668)', () => {
  const answered = question('q_c', {
    version: 2,
    state: 'answered',
    answer: {
      text: 'Chose: Yes (the recommended option)',
      choice: { option: 'Yes', recommended: true, note: null },
      none: false,
      note: null,
      reach: 'ticket',
      answered_at: '2026-12-15T10:00:00.000Z',
      given: true,
    },
  });
  keepStepDraft('RCP-1', answered, { ...initialDraft(answered), picked: 'No', note: 'Not yet.' });
  // The window for the other questions reads the epic without it.
  forgetClosed(setOf('RCP-1', A), textSoFar());
  expect(keptStepDraft(answered)).toMatchObject({ picked: 'No', note: 'Not yet.' });
  // Its answer moved on elsewhere: opening it again starts from that answer.
  forgetClosed(setOf('RCP-1', { ...answered, version: 3 }), textSoFar());
  expect(stored('q_c')).toBeNull();
  // Saving it clears it too.
  keepStepDraft('RCP-1', answered, { ...initialDraft(answered), picked: 'No' });
  forgetDraft('q_c');
  expect(stored('q_c')).toBeNull();
});

it('a saved "None of these" opens with what the owner wrote (DKT-668)', () => {
  const none = question('q_n', {
    version: 2,
    state: 'answered',
    answer: {
      text: 'None of the offered options was chosen. Note: Let me choose in settings.',
      choice: null,
      none: true,
      note: 'Let me choose in settings.',
      reach: 'ticket',
      answered_at: '2026-12-15T10:00:00.000Z',
      given: false,
    },
  });
  expect(initialDraft(none)).toMatchObject({ picked: NONE, note: 'Let me choose in settings.' });
});

it('a question that is put off or discussed keeps its text; a saved or closed one doesn’t', () => {
  const start = openWindow({ set: setOf('RCP-1', A, question('q_b')) });
  const state = windowReducer(start, {
    type: 'draft',
    id: 'q_a',
    draft: { ...typed(A, 'Ask the others.'), picked: NONE },
  });
  const done = (now: Partial<QuestionEntryItem>) =>
    windowReducer(state, {
      type: 'done',
      about: 'q_a',
      seq: 1,
      set: setOf('RCP-1', { ...A, version: 2, ...now }, question('q_b')),
    }).drafts.q_a;
  expect(done({ state: 'waiting' })).toMatchObject({ picked: null, note: 'Ask the others.' });
  expect(done({ answer: {} as QuestionEntryItem['answer'] })).toBeUndefined();
  expect(done({ closed: {} as QuestionEntryItem['closed'] })).toBeUndefined();
});
