// @vitest-environment jsdom
/**
 * *Answer later* (DKT-655, epic DKT-306; UI_SPEC §6.3): in the questions
 * window the owner picks the ticket that needs the answer, the question moves
 * under *Can wait* and the window goes on. With no ticket left, it says why it
 * isn't possible. A put-off question can still be answered, and one that is
 * needed again says which ticket it could wait for and why it is needed now,
 * in the window and in Needs you. Real focus order and axe in both themes are
 * in e2e/dkt306-answer-later.spec.ts. All content is synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  answerLaterBody,
  questionSetSchema,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionGroup,
  type QuestionSet,
} from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { QuestionEntryCard } from '../needs-you/QuestionEntry';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { QuestionWindowHost } from './QuestionWindowHost';
import { closeQuestionWindow } from './openQuestions';

const form: QuestionForm = {
  context: 'Lists can be printed or sent.',
  why_it_matters: 'It decides what the print screen offers.',
  options: [
    {
      label: 'A4 only',
      description: 'One paper size.',
      consequences: 'Simple to build.',
      recommended: true,
    },
    { label: 'A4 and Letter', description: 'Two sizes.', consequences: 'More to test.' },
  ],
  recommendation_reason: 'Most people here print on A4.',
  details: null,
};
const entry = (id: string, text: string, more: Partial<QuestionEntryItem> = {}) =>
  ({
    id,
    version: 1,
    item_id: 'RCP-12',
    item_title: 'Share a shopping list',
    kind: 'plain',
    state: 'needed',
    needed_reason: null,
    text,
    form,
    asked_by: 'codex',
    asked_at: '2026-12-14T10:00:00.000Z',
    asker_gone: false,
    reach: 'epic',
    rule: null,
    waits_for: null,
    discussion: null,
    agreed: [],
    replaces: null,
    answer: null,
    closed: null,
    can: {
      answer: true,
      answer_refusal: null,
      only_epic: false,
      recommendation: true,
      later: true,
      later_refusal: null,
      discuss: true,
    },
    ...more,
  }) satisfies QuestionEntryItem;

const TICKETS: QuestionSet['tickets'] = [
  { item_id: 'RCP-12', title: 'Share a shopping list' },
  { item_id: 'RCP-15', title: 'Tick off items' },
  { item_id: 'RCP-19', title: 'Print a list' },
];
let tickets = TICKETS;
const setOf = (questions: QuestionEntryItem[]): QuestionSet =>
  questionSetSchema.parse({
    item_id: 'RCP-1',
    title: 'Recipe box',
    project: 'RCP',
    questions,
    tickets,
    can: { several: true, later: true, discuss: true },
    unsent: 0,
    next_ready_at: null,
  });

const A = entry('q_a', 'Which paper sizes must a printed list fit?');
const B = entry('q_b', 'Who may change a shared list?');
const NONE_LEFT =
  'Answer later isn’t possible: every ticket of this epic has started or is next already.';

let stored: QuestionEntryItem[] = [];
let sent: { id: string; body: unknown }[] = [];
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => {
  stored = [A, B];
  sent = [];
  tickets = TICKETS;
  sessionStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      if (url.pathname.endsWith('/questions')) return json({ set: setOf(stored) });
      const later = /^\/api\/questions\/([^/]+)\/later$/.exec(url.pathname);
      if (later) {
        const body = answerLaterBody.parse(JSON.parse(String(init?.body)));
        sent.push({ id: later[1]!, body });
        const title = tickets.find((t) => t.item_id === body.ticket_id)?.title ?? null;
        stored = stored.map((q) =>
          q.id === later[1]
            ? {
                ...q,
                version: q.version + 1,
                state: 'waiting',
                waits_for: { item_id: body.ticket_id, title },
                can: { ...q.can, later: false },
              }
            : q,
        );
        return json({ mutation_id: 'mut_later', set: setOf(stored) });
      }
      const answer = /^\/api\/questions\/([^/]+)\/answer$/.exec(url.pathname);
      if (answer) {
        sent.push({ id: answer[1]!, body: JSON.parse(String(init?.body)) });
        stored = stored.map((q) =>
          q.id === answer[1]
            ? {
                ...q,
                version: q.version + 1,
                answer: {
                  text: 'Chose: A4 only',
                  choice: null,
                  none: false,
                  reach: 'epic',
                  answered_at: '2026-12-14T10:06:00.000Z',
                  given: false,
                },
              }
            : q,
        );
        return json({ mutation_id: 'mut_answer', set: setOf(stored) });
      }
      return json({});
    }),
  );
});
afterEach(() => {
  act(() => closeQuestionWindow());
  cleanup();
  vi.unstubAllGlobals();
});

function page(question: QuestionEntryItem = A) {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <QuestionAnswer
          itemId="RCP-12"
          questionId={question.id}
          question={question.text}
          form={question.form}
          agent="codex"
          buttonLabel="Answer codex on RCP-12"
        />
        <QuestionWindowHost />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function open(question: QuestionEntryItem = A) {
  page(question);
  press('Answer codex on RCP-12');
  await screen.findByRole('heading', { level: 3, name: question.text });
  return screen.getByRole('dialog');
}
const laterButton = () => screen.getByRole('button', { name: 'Answer later…' });
const picker = () =>
  screen.getByRole('combobox', { name: 'Ask me again when this ticket is next' });
const lastToast = () => toasts.snapshot().at(-1)?.message;
const list = () => within(screen.getByRole('navigation', { name: 'Questions' }));
/** The titles of the list's groups, each with the questions under it. */
const groups = () =>
  [...screen.getByRole('navigation', { name: 'Questions' }).querySelectorAll('h3, h4')].map(
    (h) => h.textContent,
  );

describe('Answer later in the window', () => {
  it('lists the epic’s tickets that can wait, puts the question off and goes on', async () => {
    await open();
    expect(laterButton().getAttribute('aria-expanded')).toBe('false');
    press('Answer later…');
    expect(laterButton().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(picker());
    // The ticket that asked needs it now: it isn't offered.
    expect(
      within(picker())
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['RCP-15 Tick off items', 'RCP-19 Print a list']);
    expect(
      screen.getByRole('group', { name: 'Ask me again when this ticket is next' }).textContent,
    ).toContain('That ticket can’t start without your answer. Everything else goes on.');
    fireEvent.change(picker(), { target: { value: 'RCP-19' } });
    press('Ask me then');
    await screen.findByRole('heading', { level: 3, name: B.text });
    expect(sent).toEqual([{ id: 'q_a', body: { expected_version: 1, ticket_id: 'RCP-19' } }]);
    expect(lastToast()).toBe('Docket asks you again when RCP-19 Print a list is next.');
    // It is under *Can wait* now, and no longer counted among those needed now.
    expect(groups()).toEqual(['Needed now', 'Can wait', 'Finish']);
    const waiting = screen
      .getByRole('navigation', { name: 'Questions' })
      .querySelectorAll('ol')[1]!;
    expect(waiting.textContent).toContain(A.text);
    expect(document.querySelector('.qw-progress')?.textContent).toBe(
      'Question 1 of 2 · 0 of 1 needed now answered',
    );
  });

  it('Cancel and Esc close only its fields and give the focus back', async () => {
    await open();
    press('Answer later…');
    press('Cancel');
    expect(
      screen.queryByRole('combobox', { name: 'Ask me again when this ticket is next' }),
    ).toBeNull();
    expect(document.activeElement).toBe(laterButton());
    press('Answer later…');
    fireEvent.keyDown(picker(), { key: 'Escape' });
    expect(
      screen.queryByRole('combobox', { name: 'Ask me again when this ticket is next' }),
    ).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(laterButton());
    expect(sent).toEqual([]);
  });

  it('with no ticket left, says why it isn’t possible and offers nothing to pick', async () => {
    tickets = [];
    stored = [
      { ...A, can: { ...A.can, later_refusal: NONE_LEFT } },
      { ...B, can: { ...B.can, later_refusal: NONE_LEFT } },
    ];
    await open();
    press('Answer later…');
    const why = screen.getByRole('group', { name: 'Answer later' });
    expect(why.textContent).toContain(NONE_LEFT);
    // The focus is in it, so Esc closes only it.
    expect(document.activeElement).toBe(within(why).getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Answer later' })).toBeNull();
    expect(document.activeElement).toBe(laterButton());
    press('Answer later…');
    expect(
      screen.queryByRole('combobox', { name: 'Ask me again when this ticket is next' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask me then' })).toBeNull();
  });

  it('is not offered where Docket doesn’t offer it', async () => {
    stored = [A, { ...B, can: { ...B.can, later: false } }];
    await open();
    expect(laterButton()).toBeTruthy();
    press('Skip for now');
    await screen.findByRole('heading', { level: 3, name: B.text });
    expect(screen.queryByRole('button', { name: 'Answer later…' })).toBeNull();
  });

  it('a put-off question can still be answered', async () => {
    stored = [
      B,
      {
        ...A,
        state: 'waiting',
        waits_for: { item_id: 'RCP-19', title: 'Print a list' },
        can: { ...A.can, later: false },
      },
    ];
    await open(B);
    list()
      .getByRole('button', { name: new RegExp(A.text) })
      .click();
    await screen.findByRole('heading', { level: 3, name: A.text });
    expect(screen.getByText('Can wait until RCP-19 Print a list')).toBeTruthy();
    press('Save and next');
    await vi.waitFor(() => expect(sent.map((s) => s.id)).toEqual(['q_a']));
  });

  it('a question needed again says which ticket it could wait for and why it is needed now', async () => {
    stored = [
      {
        ...A,
        needed_reason: 'ticket_next',
        waits_for: { item_id: 'RCP-19', title: 'Print a list' },
      },
      B,
    ];
    await open();
    expect(
      screen.getByText(
        'This could wait until RCP-19 Print a list. The last thing before that ticket is being built now.',
      ),
    ).toBeTruthy();
  });
});

describe('Needs you', () => {
  it('says which ticket a question needed again could wait for, and why', () => {
    const group: QuestionGroup = {
      item_id: 'RCP-1',
      title: 'Recipe box',
      project: 'RCP',
      epic: true,
      needed: [
        {
          id: 'q_a',
          item_id: 'RCP-12',
          text: A.text,
          asked_by: 'codex',
          asked_at: A.asked_at,
          kind: 'plain',
          reach: 'epic',
          needed_reason: 'ticket_next',
          waits_for: { item_id: 'RCP-19', title: 'Print a list' },
        },
        {
          id: 'q_b',
          item_id: 'RCP-12',
          text: B.text,
          asked_by: 'codex',
          asked_at: B.asked_at,
          kind: 'plain',
          reach: 'epic',
          needed_reason: null,
        },
      ],
      waiting: [],
      discussion: [],
      unsent: 0,
    };
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter>
          <QuestionEntryCard group={group} rows={[]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      screen.getByText(
        'This could wait until RCP-19 Print a list. The last thing before that ticket is being built now.',
      ),
    ).toBeTruthy();
    // Only the one that waited says it.
    expect(screen.getAllByText(/This could wait until/)).toHaveLength(1);
  });
});
