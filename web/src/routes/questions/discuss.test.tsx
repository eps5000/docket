// @vitest-environment jsdom
/**
 * *Let's discuss* (DKT-608, epic DKT-306; UI_SPEC §6.3): in the questions
 * window and in the answer dialog of a single question, with or without text,
 * and the list of what was agreed when the agent asks again. Real focus order
 * and axe in both themes are in e2e/dkt306-discuss.spec.ts. All content is
 * synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  discussBody,
  questionSetSchema,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionSet,
} from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { QuestionWindowHost } from './QuestionWindowHost';
import { closeQuestionWindow } from './openQuestions';

const form: QuestionForm = {
  context: 'Lists can be sent to someone else.',
  why_it_matters: 'It decides what the sharing screen offers.',
  options: [
    {
      label: 'Everyone',
      description: 'Anyone who has the list can change it.',
      consequences: 'Two people can work from one list.',
      recommended: true,
    },
    { label: 'Only the maker', description: 'Others read it.', consequences: 'Nothing changes.' },
  ],
  recommendation_reason: 'Most people share a list to let someone else shop.',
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
      later: false,
      discuss: true,
    },
    ...more,
  }) satisfies QuestionEntryItem;
const setOf = (questions: QuestionEntryItem[]): QuestionSet =>
  questionSetSchema.parse({
    item_id: 'RCP-12',
    title: 'Share a shopping list',
    project: 'RCP',
    questions,
    tickets: [],
    can: { several: true, later: false, discuss: true },
    unsent: 0,
    next_ready_at: null,
  });

const A = entry('q_a', 'Who may change a shared list?');
const B = entry('q_b', 'What happens when its maker leaves?');
const WORDS = 'I want to talk about who owns a shared list first.';

let stored: QuestionEntryItem[] = [];
let sent: Record<string, unknown>[] = [];
let refuse: Response | null = null;
/** The epic's lead works in its Docket chat. */
let hosted = true;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => {
  stored = [A, B];
  sent = [];
  refuse = null;
  hosted = true;
  sessionStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      if (url.pathname === '/api/items/RCP-12/questions') return json({ set: setOf(stored) });
      if (url.pathname === '/api/questions/discuss') {
        if (refuse) return refuse;
        const body = discussBody.parse(JSON.parse(String(init?.body)));
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        stored = stored.map((q) =>
          q.id === body.request.id
            ? {
                ...q,
                version: q.version + 1,
                state: 'discussion',
                discussion: {
                  started_at: '2026-12-14T10:05:00.000Z',
                  text: body.text ?? null,
                  chat: hosted,
                },
                can: { ...q.can, discuss: false },
              }
            : q,
        );
        return json({ mutation_id: 'mut_discuss', set: setOf(stored) });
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
  return screen.findByRole('dialog');
}
const discussButton = () => screen.getByRole('button', { name: 'Let’s discuss' });
const field = () =>
  screen.getByRole('textbox', { name: 'What do you want to talk about? (optional)' });
const lastToast = () => toasts.snapshot().at(-1)?.message;

describe("Let's discuss in the window", () => {
  it('opens its field under the question, sends the words, and goes on to the next question', async () => {
    await open();
    await screen.findByRole('heading', { level: 3, name: A.text });
    expect(discussButton().getAttribute('aria-expanded')).toBe('false');
    press('Let’s discuss');
    expect(discussButton().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(field());
    expect(
      screen.getByRole('group', { name: /What do you want to talk about/ }).textContent,
    ).toContain(
      'The question stays open but stops counting in Needs you. The agent asks again or withdraws it.',
    );
    fireEvent.change(field(), { target: { value: `  ${WORDS}  ` } });
    press('Start talking');
    await screen.findByRole('heading', { level: 3, name: B.text });
    expect(sent).toEqual([
      { request: { kind: 'question', id: 'q_a' }, expected_version: 1, text: WORDS },
    ]);
    expect(lastToast()).toBe('In discussion. The talk is in the epic’s chat.');
    // The list says so.
    const list = within(screen.getByRole('navigation', { name: 'Questions' }));
    expect(list.getByRole('button', { name: new RegExp(A.text) }).textContent).toContain(
      'In discussion',
    );
  });

  it('works without text, and Esc closes only its field; with no chat the agent reads it', async () => {
    hosted = false;
    await open();
    await screen.findByRole('heading', { level: 3, name: A.text });
    press('Let’s discuss');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: /talk about/ })).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(discussButton());
    press('Let’s discuss');
    press('Start talking');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ request: { kind: 'question', id: 'q_a' }, expected_version: 1 });
    // No chat to talk in: the toast doesn't send the owner to one.
    await waitFor(() =>
      expect(lastToast()).toBe('In discussion. The agent will see your words on the question.'),
    );
  });

  it('keeps the field and says why when Docket refuses', async () => {
    await open();
    await screen.findByRole('heading', { level: 3, name: A.text });
    refuse = json(
      {
        error: {
          code: 'conflict',
          message: 'This question changed while you read it.',
          current: {},
        },
      },
      409,
    );
    press('Let’s discuss');
    fireEvent.change(field(), { target: { value: WORDS } });
    press('Start talking');
    expect((await screen.findByRole('alert')).textContent).toContain('changed while you read it');
    expect(field()).toHaveProperty('value', WORDS);
  });

  it('is not offered where the server doesn’t offer it', async () => {
    stored = [{ ...A, can: { ...A.can, discuss: false } }, B];
    await open();
    await screen.findByRole('heading', { level: 3, name: A.text });
    expect(screen.queryByRole('button', { name: 'Let’s discuss' })).toBeNull();
  });
});

describe("Let's discuss on a single question", () => {
  it('is in the answer dialog, and closes it once the talk started', async () => {
    stored = [A];
    const dialog = await open();
    expect(within(dialog).getByRole('button', { name: 'Let’s discuss' })).toBeTruthy();
    press('Let’s discuss');
    // Its field opens under the question, not in the footer.
    expect(dialog.querySelector('footer')?.contains(field())).toBe(false);
    press('Start talking');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toHaveLength(1);
  });

  // Without a chat the toast promises no timing and names no item type (review 3).
  it.each([
    ['a ticket', 'RCP-12'],
    ['an epic', 'RCP-1'],
  ])(
    'on %s’s question without a chat, says the agent will see the words on the question',
    async (_, itemId) => {
      hosted = false;
      const question = entry('q_c', 'Who may hand a shared list on?', { item_id: itemId });
      stored = [question];
      await open(question);
      press('Let’s discuss');
      press('Start talking');
      await waitFor(() =>
        expect(lastToast()).toBe('In discussion. The agent will see your words on the question.'),
      );
      expect(lastToast()).not.toMatch(/ticket|epic|next/i);
    },
  );
});

describe('what was agreed', () => {
  it('comes first when the agent asked again after the talk', async () => {
    const agreed = [
      'Nobody becomes the owner without being told.',
      'The new owner can pass it on.',
    ];
    stored = [entry('q_c', 'Who may hand a shared list on?', { agreed, replaces: 'q_a' })];
    const dialog = await open(stored[0]);
    expect(dialog.textContent).toContain('Asked again after your talk');
    for (const line of agreed) expect(dialog.textContent).toContain(line);
    expect(dialog.textContent).toContain('Your answer here is what counts, not the talk.');
  });
});
