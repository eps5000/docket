// @vitest-environment jsdom
/**
 * Questions asked together are one card in the chat (DKT-660, epic DKT-306;
 * UI_SPEC §6.1; FR-032, FR-034). The card lists each question with its state
 * as the server read it, and *Answer* opens the same questions window as Needs
 * you, with all of them. A card without `questions`, one question or a card
 * stored before the update, is today's card. The browser journey and axe are
 * in e2e/dkt306-chat-card.spec.ts. All content is synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { questionSetSchema, type QuestionEntryItem, type QuestionForm } from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { queryKeys } from '../../lib/api';
import { QuestionWindowHost } from '../questions/QuestionWindowHost';
import { closeQuestionWindow } from '../questions/openQuestions';
import { ChatCards } from './ChatCards';

type Card = ComponentProps<typeof ChatCards>['cards'][number];
type Chat = ComponentProps<typeof ChatCards>['chat'];

const form: QuestionForm = {
  context: 'Plans can be shared.',
  why_it_matters: 'It decides what the sharing screen offers.',
  options: [
    {
      label: 'Everyone',
      description: 'Anyone with the plan can change it.',
      consequences: 'Two people can work from one plan.',
      recommended: true,
    },
    { label: 'Only the maker', description: 'Others read it.', consequences: 'Nothing changes.' },
  ],
  recommendation_reason: 'Most people share a plan to let someone else cook.',
  details: null,
};
const entry = (id: string, text: string, more: Partial<QuestionEntryItem> = {}) =>
  ({
    id,
    version: 1,
    item_id: 'RCP-1',
    item_title: 'Meal plans',
    kind: 'plain',
    state: 'needed',
    needed_reason: null,
    text,
    form,
    asked_by: 'codex',
    asked_at: '2026-12-16T10:00:00.000Z',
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
      later: false,
      discuss: false,
    },
    ...more,
  }) satisfies QuestionEntryItem;

const TEXTS = [
  'Who may change a shared plan?',
  'Where does the week go after a reload?',
  'Which paper sizes must a printed plan fit?',
] as const;

const grouped = (states: Card['questions'] = undefined): Card => ({
  kind: 'question',
  record_id: 'q_a',
  title: TEXTS[0],
  href: '/items/RCP-1',
  turn_id: 'ct_1',
  source_message_id: null,
  event_seq: 3,
  state: 'open',
  answer: null,
  questions: states ?? [
    { id: 'q_a', text: TEXTS[0], state: 'needed', answer: null },
    { id: 'q_b', text: TEXTS[1], state: 'needed', answer: null },
    { id: 'q_c', text: TEXTS[2], state: 'needed', answer: null },
  ],
});
const chat = { id: 'ch_e_RCP-1', item_id: 'RCP-1', project_key: 'RCP' } as Chat;

let reads: string[] = [];
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
beforeEach(() => {
  reads = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = new URL(String(input), 'http://docket.test');
      reads.push(url.pathname + url.search);
      if (url.pathname === '/api/items/RCP-1/questions')
        return json({
          set: questionSetSchema.parse({
            item_id: 'RCP-1',
            title: 'Meal plans',
            project: 'RCP',
            questions: TEXTS.map((text, i) => entry(`q_${'abc'[i]}`, text)),
            tickets: [],
            can: { several: true, later: false, discuss: false },
            unsent: 0,
            next_ready_at: null,
          }),
        });
      if (url.pathname === '/api/needs-you') return json({ for_you_now: [] });
      return json({});
    }),
  );
});
afterEach(() => {
  act(() => closeQuestionWindow());
  cleanup();
  vi.unstubAllGlobals();
});

function show(cards: readonly Card[], client = createAppQueryClient()) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ChatCards cards={cards} messages={[]} chat={chat} />
        <QuestionWindowHost />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
const card = () => document.querySelector<HTMLElement>('[data-card-kind="questions"]')!;

describe('questions asked in one turn', () => {
  it('are one card with each question and Answer', () => {
    show([grouped()]);
    expect(document.querySelectorAll('.chat-record-card')).toHaveLength(1);
    const c = within(card());
    expect(c.getByText('3 questions for you')).toBeTruthy();
    for (const text of TEXTS) expect(c.getByText(text)).toBeTruthy();
    expect(c.getAllByText('Needed now')).toHaveLength(3);
    expect(c.getByRole('button', { name: 'Answer the questions on RCP-1' })).toBeTruthy();
  });

  it('opens the questions window with all three, not a second form in the chat', async () => {
    show([grouped()]);
    fireEvent.click(screen.getByRole('button', { name: 'Answer the questions on RCP-1' }));
    const dialog = await screen.findByRole('dialog');
    for (const text of TEXTS) expect(within(dialog).getAllByText(text).length).toBeGreaterThan(0);
    expect(reads).toContain('/api/items/RCP-1/questions?open=q_a');
    // Nothing to answer is drawn in the chat itself.
    expect(within(card()).queryByRole('textbox')).toBeNull();
    expect(within(card()).queryByRole('radio')).toBeNull();
  });

  it('reads the chat again when the window closes, so the card shows what was answered', async () => {
    const client = createAppQueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    show([grouped()], client);
    fireEvent.click(screen.getByRole('button', { name: 'Answer the questions on RCP-1' }));
    await screen.findByRole('dialog');
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.chat('ch_e_RCP-1') });
    act(() => closeQuestionWindow());
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.chat('ch_e_RCP-1') }),
    );
  });

  it('opens on the first question still needed', async () => {
    show([
      grouped([
        { id: 'q_a', text: TEXTS[0], state: 'answered', answer: 'Everyone' },
        { id: 'q_b', text: TEXTS[1], state: 'needed', answer: null },
        { id: 'q_c', text: TEXTS[2], state: 'needed', answer: null },
      ]),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Answer the questions on RCP-1' }));
    await screen.findByRole('dialog');
    expect(reads).toContain('/api/items/RCP-1/questions?open=q_b');
  });

  it('shows what is answered, withdrawn or in discussion, with the window’s words', () => {
    show([
      grouped([
        { id: 'q_a', text: TEXTS[0], state: 'answered', answer: 'Everyone' },
        { id: 'q_b', text: TEXTS[1], state: 'closed', answer: null },
        { id: 'q_c', text: TEXTS[2], state: 'discussion', answer: null },
      ]),
    ]);
    const rows = [...card().querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual([
      `Answered${TEXTS[0]} Everyone`,
      `Withdrawn${TEXTS[1]}`,
      `In discussion${TEXTS[2]}`,
    ]);
    expect(within(card()).getByText('No answer needed now')).toBeTruthy();
    // A question in discussion can still be answered from the window.
    expect(
      within(card()).getByRole('button', { name: 'Answer the questions on RCP-1' }),
    ).toBeTruthy();
  });

  it('a question that can wait says so and is not counted', () => {
    show([
      grouped([
        { id: 'q_a', text: TEXTS[0], state: 'needed', answer: null },
        { id: 'q_b', text: TEXTS[1], state: 'waiting', answer: null },
      ]),
    ]);
    expect(within(card()).getByText('1 question for you')).toBeTruthy();
    expect(within(card()).getByText('Can wait')).toBeTruthy();
  });

  it('once nothing is open, says so and offers no Answer', () => {
    show([
      {
        ...grouped([
          { id: 'q_a', text: TEXTS[0], state: 'answered', answer: 'Everyone' },
          { id: 'q_b', text: TEXTS[1], state: 'answered', answer: 'Only the maker' },
          { id: 'q_c', text: TEXTS[2], state: 'closed', answer: null },
        ]),
        state: 'answered',
      },
    ]);
    expect(within(card()).getByText('All questions answered')).toBeTruthy();
    expect(within(card()).queryByRole('button')).toBeNull();
  });

  it('after a reload shows what the new read says, not what it showed before', () => {
    const view = show([grouped()]);
    expect(within(card()).getAllByText('Needed now')).toHaveLength(3);
    // A reload reads the chat again; the card follows the stored questions.
    view.unmount();
    show([
      grouped([
        { id: 'q_a', text: TEXTS[0], state: 'answered', answer: 'Everyone' },
        { id: 'q_b', text: TEXTS[1], state: 'closed', answer: null },
        { id: 'q_c', text: TEXTS[2], state: 'needed', answer: null },
      ]),
    ]);
    expect(within(card()).getByText('1 question for you')).toBeTruthy();
    expect(within(card()).getByText('Answered')).toBeTruthy();
    expect(within(card()).getByText('Withdrawn')).toBeTruthy();
  });
});

describe('cards of today (FR-034)', () => {
  it('an old chat’s stored question cards show as before, one card each', async () => {
    // Read from a chat stored before the update: no `questions` on any card.
    const old: Card[] = [
      {
        kind: 'question',
        record_id: 'q_old1',
        title: 'Which colour for the plan?',
        href: '/items/RCP-1',
        turn_id: 'ct_old',
        source_message_id: null,
        event_seq: 1,
        state: 'answered',
        answer: 'Green',
      },
      {
        kind: 'question',
        record_id: 'q_old2',
        title: 'Which week starts the plan?',
        href: '/items/RCP-17',
        turn_id: 'ct_old',
        source_message_id: null,
        event_seq: 2,
        state: 'withdrawn',
        answer: null,
      },
    ];
    show(old);
    expect(document.querySelector('[data-card-kind="questions"]')).toBeNull();
    expect(document.querySelector('[data-record-id="q_old1"]')?.textContent).toBe(
      'You answered: Which colour for the plan? — Answer: Green',
    );
    expect(document.querySelector('[data-record-id="q_old2"]')?.textContent).toBe(
      'Withdrawn question: Which week starts the plan?',
    );
    await waitFor(() => expect(reads).not.toContain('/api/items/RCP-1/questions'));
  });
});
