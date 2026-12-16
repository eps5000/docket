// @vitest-environment jsdom
/**
 * The last page of the questions window (DKT-652, epic DKT-306; UI_SPEC §6.3):
 * every answer with its reach and *Change*, what is still needed, what can
 * wait, *Send* and *Take the recommendation*. The full journey, axe and the
 * sizes are in e2e/dkt306-last-page.spec.ts. All content is synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RECOMMEND_MAX,
  questionSetSchema,
  recommendBody,
  saveAnswerBody,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionSet,
} from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { QuestionWindowHost } from './QuestionWindowHost';
import { QuestionStep } from './QuestionStep';
import {
  closeQuestionWindow,
  openQuestionWindow,
  openToChange,
  readAnswered,
  useQuestionWindow,
} from './openQuestions';
import { PICK_DROPPED } from './outcomesChanged';
import { initialDraft } from './stepDraft';
import { openWindow, unseenFailures, windowReducer } from './windowState';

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
      discuss: false,
    },
    ...more,
  }) satisfies QuestionEntryItem;

const A = entry('q_a', 'Who may change a shared list?');
const B = entry('q_b', 'What happens when its maker leaves?', { reach: 'ticket' });
const C = entry('q_c', 'Where do ticked-off items go?');
const RULE = entry('q_r', 'How long can a deleted list be restored?', {
  kind: 'rule',
  reach: 'project',
  rule: { text: 'Deleted lists can be restored for 30 days.', affected: [], replaces: null },
  can: {
    answer: true,
    answer_refusal: null,
    only_epic: true,
    recommendation: false,
    later: false,
    discuss: false,
  },
});
const WAIT = entry('q_w', 'Which paper sizes must a printed list fit?', {
  state: 'waiting',
  waits_for: { item_id: 'RCP-19', title: 'Print a list' },
  can: {
    answer: true,
    answer_refusal: null,
    only_epic: false,
    recommendation: false,
    later: false,
    discuss: false,
  },
});

/** What Docket holds: each question with its answer, and whether that was sent or given. */
let stored: (QuestionEntryItem & { sent?: boolean })[] = [];
let posts: { path: string; body: Record<string, unknown> }[] = [];
/** Docket can't be reached when the window reads a question again. */
let readsFail = false;
/** Answers a request instead of the store, or holds it back. */
let hold: ((url: URL, init?: RequestInit) => Promise<Response> | Response | undefined) | null =
  null;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
/** The set as the server has it since DKT-652: open questions and answers that wait to be sent. */
const setNow = (also?: string | null): QuestionSet =>
  questionSetSchema.parse({
    item_id: 'RCP-12',
    title: 'Share a shopping list',
    project: 'RCP',
    questions: stored
      .filter((q) => !q.closed && (!q.answer || !q.sent || q.id === also))
      .map(({ sent: _sent, ...q }) => q),
    tickets: [],
    can: { several: true, later: false, discuss: false },
    unsent: stored.filter((q) => q.answer && !q.sent).length,
    next_ready_at: null,
  });
const answer = (q: QuestionEntryItem, option: string): QuestionEntryItem => ({
  ...q,
  version: q.version + 1,
  state: 'answered',
  answer: {
    text: `Chose: ${option}`,
    choice: { option, recommended: option === 'Everyone', note: null },
    none: false,
    note: null,
    reach: q.reach,
    answered_at: '2026-12-14T10:05:00.000Z',
    given: false,
  },
});

beforeEach(() => {
  stored = [A, B, C, RULE, WAIT];
  posts = [];
  readsFail = false;
  hold = null;
  sessionStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      const held = hold?.(url, init);
      if (held) return held;
      if (url.pathname === '/api/items/RCP-12/questions') {
        if (readsFail && url.searchParams.has('open')) throw new TypeError('Failed to fetch');
        return json({ set: setNow(url.searchParams.get('open')) });
      }
      if (init?.method !== 'POST') return json({});
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      posts.push({ path: url.pathname, body });
      const id = /^\/api\/questions\/(\w+)\/answer$/.exec(url.pathname)?.[1];
      if (id) {
        saveAnswerBody.parse(body);
        stored = stored.map((q) =>
          q.id === id ? { ...answer(q, String(body.option)), sent: false } : q,
        );
        return json({ mutation_id: `mut_${id}`, set: setNow(id) });
      }
      if (url.pathname === '/api/items/RCP-12/questions/recommend') {
        const { questions } = recommendBody.parse(body);
        stored = stored.map((q) =>
          questions.some((x) => x.id === q.id) ? { ...answer(q, 'Everyone'), sent: false } : q,
        );
        return json({ mutation_id: 'mut_rec', set: setNow() });
      }
      if (url.pathname === '/api/items/RCP-12/questions/send') {
        stored = stored.map((q) => (q.answer ? { ...q, sent: true } : q));
        return json({ mutation_id: 'mut_send', set: setNow() });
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

function Open() {
  return <span data-testid="open">{useQuestionWindow() ? 'open' : 'closed'}</span>;
}
function show(openOn?: string) {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        <QuestionWindowHost />
        <Open />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  act(() => openQuestionWindow(setNow(), openOn));
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const heading = (name: string) => screen.findByRole('heading', { level: 3, name });
const section = (name: string) => within(screen.getByRole('list', { name }));
const rows = (name: string) =>
  section(name)
    .getAllByRole('listitem')
    .map((li) => li.textContent);
/** The step's or page's heading has the focus, once the window moved it there. */
const focused = (name: string) =>
  waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 3, name })),
  );
const lastToast = () => toasts.snapshot().at(-1)?.message;
const toLastPage = async () => {
  press(/Your answers$/);
  await screen.findByRole('heading', {
    level: 3,
    name: /^Your answers so far$|^You answered everything/,
  });
};

describe('the last page', () => {
  it('lists every answer with its reach and Change, then what is needed and what can wait', async () => {
    show();
    await heading(A.text);
    press('Save and next');
    await heading(B.text);
    fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
    press('Save and next');
    await heading(C.text);
    await toLastPage();

    await focused('Your answers so far');
    expect(screen.getByRole('dialog').textContent).toContain(
      'The agent gets these together with the rest. You can also send them now.',
    );
    expect(rows('Your answers')).toEqual([
      `${A.text}EveryoneApplies to this epic onlyChange`,
      `${B.text}Only the makerApplies to this ticket onlyChange`,
    ]);
    expect(rows('Still needed')).toEqual([
      `${C.text}Recommended: EveryoneAnswer`,
      `${RULE.text}Sets a rule, so it needs your own answerAnswer`,
    ]);
    expect(rows('Can wait')).toEqual([
      `${WAIT.text}Docket asks again when RCP-19 Print a list is next.Answer`,
    ]);
    // One plain question is left: nothing to take the recommendation for.
    expect(screen.queryByRole('button', { name: /Take the recommendation/ })).toBeNull();
    // Each button names its question.
    expect(screen.getByRole('button', { name: `Change: ${A.text}` })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send these now' })).toBeTruthy();
  });

  it('Change opens that step with the answer in it, and a change comes back here', async () => {
    show();
    await heading(A.text);
    press('Save and next');
    await heading(B.text);
    await toLastPage();
    press(`Change: ${A.text}`);
    await focused(A.text);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Everyone/ }).checked).toBe(true);
    expect(screen.getByRole('dialog').textContent).toContain('Your answer: Chose: Everyone');

    fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
    press('Change my answer');
    await focused('Your answers so far');
    expect(rows('Your answers')[0]).toContain('Only the maker');
    expect(posts.at(-1)).toEqual({
      path: `/api/questions/${A.id}/answer`,
      body: { expected_version: 2, option: 'Only the maker' },
    });
    expect(lastToast()).toBe('Answer changed.');
  });

  it('says before a change that the agent already has the answer and will be told', async () => {
    show();
    await heading(A.text);
    press('Skip for now');
    await heading(B.text);
    press('Save and next');
    await heading(C.text);
    // The agent reads it while the window is open.
    stored = stored.map((q) =>
      q.id === B.id ? { ...q, sent: true, answer: { ...q.answer!, given: true } } : q,
    );
    await toLastPage();
    press(`Change: ${B.text}`);
    await heading(B.text);
    const dialog = screen.getByRole('dialog').textContent;
    expect(dialog).toContain('The agent already has this answer');
    expect(dialog).toContain(
      'If you change it, the agent is told and the earlier decision is marked as replaced.',
    );
    fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
    press('Change my answer');
    await heading('Your answers so far');
    expect(lastToast()).toBe('Changed. The agent is told.');
  });

  it('stays here when the answer can’t be read again, says so, and opens it once a read succeeds', async () => {
    show();
    await heading(A.text);
    press('Skip for now');
    await heading(B.text);
    press('Save and next');
    await heading(C.text);
    // The agent reads it while the window is open, and then Docket can't be reached.
    stored = stored.map((q) =>
      q.id === B.id ? { ...q, sent: true, answer: { ...q.answer!, given: true } } : q,
    );
    readsFail = true;
    await toLastPage();
    press(`Change: ${B.text}`);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      `Couldn’t check your answer to “${B.text}” with Docket, so it can’t be changed yet. Check your connection and try again.Try again`,
    );
    // Never the step from what the window had before.
    expect(screen.getByRole('heading', { level: 3, name: 'Your answers so far' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: B.text })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change my answer' })).toBeNull();

    // Still failing: still here.
    press('Try again');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Try again' }).getAttribute('aria-disabled'),
      ).toBeNull(),
    );
    expect(screen.queryByRole('heading', { level: 3, name: B.text })).toBeNull();

    readsFail = false;
    press('Try again');
    await focused(B.text);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('The agent already has this answer');
  });
});

describe('Take the recommendation', () => {
  it('with two or more plain questions left, answers exactly those and names them first', async () => {
    show();
    await heading(A.text);
    await toLastPage();
    // A, B and C are plain with a recommendation; the rule is never included.
    expect(rows('Still needed')).toEqual([
      `${A.text}Recommended: EveryoneAnswer`,
      `${B.text}Recommended: EveryoneAnswer`,
      `${C.text}Recommended: EveryoneAnswer`,
      `${RULE.text}Sets a rule, so it needs your own answerAnswer`,
    ]);
    press('Take the recommendation for 3 of these');
    await waitFor(() => expect(rows('Your answers')).toHaveLength(3));
    expect(posts).toEqual([
      {
        path: '/api/items/RCP-12/questions/recommend',
        body: {
          questions: [A, B, C].map((q) => ({ id: q.id, expected_version: 1 })),
        },
      },
    ]);
    expect(rows('Still needed')).toEqual([
      `${RULE.text}Sets a rule, so it needs your own answerAnswer`,
    ]);
    expect(lastToast()).toBe('Saved the recommended answers. You can change any of them here.');
    expect(toasts.snapshot().at(-1)!.onUndo).toBeTypeOf('function');
    expect(screen.queryByRole('button', { name: /Take the recommendation/ })).toBeNull();
  });

  const plain = (n: number) =>
    Array.from({ length: n }, (_, i) => entry(`q_${i + 1}`, `Synthetic question ${i + 1}?`));

  it(`is offered for ${RECOMMEND_MAX} questions, and takes all of them`, async () => {
    stored = plain(RECOMMEND_MAX);
    show();
    await heading('Synthetic question 1?');
    await toLastPage();
    press(`Take the recommendation for ${RECOMMEND_MAX} of these`);
    await waitFor(() => expect(rows('Your answers')).toHaveLength(RECOMMEND_MAX));
    expect((posts[0]!.body.questions as unknown[]).length).toBe(RECOMMEND_MAX);
  });

  it(`is not offered for ${RECOMMEND_MAX + 1}, more than Docket takes at once`, async () => {
    stored = plain(RECOMMEND_MAX + 1);
    show();
    await heading('Synthetic question 1?');
    await toLastPage();
    expect(rows('Still needed')).toHaveLength(RECOMMEND_MAX + 1);
    expect(screen.queryByRole('button', { name: /Take the recommendation/ })).toBeNull();
  });

  describe('an Undo that lands while the owner is on one of those answers', () => {
    /** The answers taken, then the step `on`, then *Undo* with the read after it held. */
    const undoHeld = async (reach: () => Promise<void>) => {
      show();
      await heading(A.text);
      await toLastPage();
      press('Take the recommendation for 3 of these');
      await waitFor(() => expect(rows('Your answers')).toHaveLength(3));
      const taken = toasts.snapshot().at(-1)!;
      await reach();
      expect(screen.getByRole('dialog').textContent).toContain('Your answer: Chose: Everyone');
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reading = false;
      hold = (url) => {
        if (url.pathname === '/api/mutations/mut_rec/undo') {
          stored = stored.map((q) =>
            [A.id, B.id, C.id].includes(q.id)
              ? { ...q, version: q.version + 2, state: 'needed', answer: null, sent: false }
              : q,
          );
          return json({ undone: true });
        }
        if (url.pathname !== '/api/items/RCP-12/questions' || url.searchParams.has('open'))
          return undefined;
        reading = true;
        return held.then(() => json({ set: setNow() }));
      };
      act(() => taken.onUndo!());
      await waitFor(() => expect(reading).toBe(true));
      release();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    };

    it('from the last page: back there, with the question needed again', async () => {
      await undoHeld(async () => {
        press(`Change: ${B.text}`);
        await focused(B.text);
      });
      await focused('Your answers so far');
      expect(rows('Still needed').some((row) => row?.startsWith(B.text))).toBe(true);
      expect(screen.getByRole('dialog').textContent).not.toContain('Your answer: Chose: Everyone');
    });

    it('what the owner types while it reads stays, and the step says why', async () => {
      const go = (text: string) =>
        fireEvent.click(
          within(screen.getByRole('navigation', { name: 'Questions' }))
            .getAllByRole('button')
            .find((b) => b.textContent?.includes(text))!,
        );
      show();
      await heading(A.text);
      await toLastPage();
      press('Take the recommendation for 3 of these');
      await waitFor(() => expect(rows('Your answers')).toHaveLength(3));
      const taken = toasts.snapshot().at(-1)!;
      go(A.text);
      await focused(A.text);
      go(B.text);
      await focused(B.text);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reading = false;
      hold = (url) => {
        if (url.pathname === '/api/mutations/mut_rec/undo') {
          stored = stored.map((q) =>
            [A.id, B.id, C.id].includes(q.id)
              ? { ...q, version: q.version + 2, state: 'needed', answer: null, sent: false }
              : q,
          );
          return json({ undone: true });
        }
        if (url.pathname !== '/api/items/RCP-12/questions' || url.searchParams.has('open'))
          return undefined;
        reading = true;
        return held.then(() => json({ set: setNow() }));
      };
      act(() => taken.onUndo!());
      await waitFor(() => expect(reading).toBe(true));
      // Typed after the read began.
      const note = screen.getByRole<HTMLTextAreaElement>('textbox');
      fireEvent.change(note, { target: { value: 'Only the family can change it.' } });
      release();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(
        'Only the family can change it.',
      );
      expect(screen.getByRole('alert').textContent).toContain('What you wrote is still here.');
      expect(screen.getByRole('button', { name: 'Save and next' })).toBeTruthy();
    });

    it('from another step: the question, unanswered', async () => {
      const go = (text: string) =>
        fireEvent.click(
          within(screen.getByRole('navigation', { name: 'Questions' }))
            .getAllByRole('button')
            .find((b) => b.textContent?.includes(text))!,
        );
      await undoHeld(async () => {
        go(A.text);
        await focused(A.text);
        go(B.text);
        await focused(B.text);
      });
      expect(screen.getByRole('heading', { level: 3, name: B.text })).toBeTruthy();
      expect(screen.getByRole('dialog').textContent).not.toContain('Your answer: Chose: Everyone');
      expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Everyone/ }).checked).toBe(true);
      expect(screen.getByRole('button', { name: 'Save and next' })).toBeTruthy();
    });
  });

  it('is not offered for questions the server doesn’t include', async () => {
    stored = [A, { ...B, can: { ...B.can, recommendation: false } }, RULE];
    show();
    await heading(A.text);
    await toLastPage();
    expect(screen.queryByRole('button', { name: /Take the recommendation/ })).toBeNull();
  });
});

describe('Send', () => {
  it('Send these now gives the answers to the agent at once, and the rest stays open', async () => {
    show();
    await heading(A.text);
    press('Save and next');
    await heading(B.text);
    await toLastPage();
    press('Send these now');
    await waitFor(() => expect(screen.getByTestId('open').textContent).toBe('closed'));
    expect(posts.at(-1)).toEqual({ path: '/api/items/RCP-12/questions/send', body: {} });
    expect(lastToast()).toBe('Sent. The agent has your answers.');
    expect(stored.filter((q) => !q.answer).map((q) => q.id)).toEqual([
      B.id,
      C.id,
      RULE.id,
      WAIT.id,
    ]);
  });

  it('is Send to the agent when nothing needed is left, and absent when nothing waits', async () => {
    stored = [A, B];
    show();
    await heading(A.text);
    press('Save and next');
    await heading(B.text);
    press('Save and next');
    await focused('You answered everything that is needed now');
    expect(screen.getByRole('dialog').textContent).toContain(
      'The agent gets your answers when you press Send, or 2 minutes after your last answer.',
    );
    press('Send to the agent');
    await waitFor(() => expect(screen.getByTestId('open').textContent).toBe('closed'));

    // Opened again with everything sent: nothing to send.
    stored = [...stored, C, RULE];
    act(() => openQuestionWindow(setNow()));
    await heading(C.text);
    await toLastPage();
    expect(screen.queryByRole('list', { name: 'Your answers' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
  });
});

/**
 * The review's guard: one function (`readAnswered`) is the only way into an
 * answered step, whatever opens it, and it reads the answer again first. When
 * the read fails the owner stays where they were, told so with *Try again*;
 * when it succeeds the step says the agent already has the answer.
 */
describe('an answered step opens only after a fresh read', () => {
  /** On C's step, with B answered and since read by the agent, and Docket unreachable. */
  const onCWithBGiven = async () => {
    show();
    await heading(A.text);
    press('Skip for now');
    await heading(B.text);
    press('Save and next');
    await heading(C.text);
    stored = stored.map((q) =>
      q.id === B.id ? { ...q, sent: true, answer: { ...q.answer!, given: true } } : q,
    );
    readsFail = true;
  };
  const stayedWithAlert = async (where: string) => {
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(`Couldn’t check your answer to “${B.text}” with Docket`);
    expect(screen.getByRole('heading', { level: 3, name: where })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: B.text })).toBeNull();
  };
  const opensWithWarning = async () => {
    readsFail = false;
    press('Try again');
    await focused(B.text);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('The agent already has this answer');
  };
  const listButton = (text: string) =>
    within(screen.getByRole('navigation', { name: 'Questions' }))
      .getAllByRole('button')
      .find((b) => b.textContent?.includes(text))!;

  it('Back', async () => {
    await onCWithBGiven();
    press('Back');
    await stayedWithAlert(C.text);
    await opensWithWarning();
  });

  it('the question list', async () => {
    await onCWithBGiven();
    fireEvent.click(listButton(B.text));
    await stayedWithAlert(C.text);
    await opensWithWarning();
  });

  it('the keyboard menu', async () => {
    await onCWithBGiven();
    const menu = screen.getByRole('combobox', { name: 'Go to' });
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    fireEvent.change(menu, { target: { value: B.id } });
    await stayedWithAlert(C.text);
    expect((menu as HTMLSelectElement).value).toBe(C.id);
    await opensWithWarning();
  });

  it('Change on the last page', async () => {
    await onCWithBGiven();
    await toLastPage();
    press(`Change: ${B.text}`);
    await stayedWithAlert('Your answers so far');
    await opensWithWarning();
  });

  it('a window opened on an answered question without the read', async () => {
    stored = stored.map((q) =>
      q.id === B.id
        ? {
            ...answer(q, 'Everyone'),
            sent: false,
            answer: { ...answer(q, 'Everyone').answer!, given: true },
          }
        : q,
    );
    readsFail = true;
    show(B.id);
    await stayedWithAlert('Your answers so far');
    await opensWithWarning();
  });

  it('a link that opens it to change (openToChange)', async () => {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <MemoryRouter>
          <QuestionWindowHost />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    stored = stored.map((q) =>
      q.id === B.id
        ? {
            ...answer(q, 'Everyone'),
            sent: true,
            answer: { ...answer(q, 'Everyone').answer!, given: true },
          }
        : q,
    );
    readsFail = true;
    expect(await act(() => openToChange('RCP-12', B.id))).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    readsFail = false;
    expect(await act(() => openToChange('RCP-12', B.id))).toBe(true);
    await focused(B.text);
    expect(screen.getByRole('dialog').textContent).toContain('The agent already has this answer');
  });

  it('the step itself shows an answered question only with that read', async () => {
    const given = {
      ...answer(B, 'Everyone'),
      answer: { ...answer(B, 'Everyone').answer!, given: true },
    };
    stored = stored.map((q) => (q.id === B.id ? { ...given, sent: true } : q));
    const props = {
      question: given,
      draft: initialDraft(given),
      onDraft: () => {},
      locked: false,
      error: null,
      change: null,
      onNext: () => {},
      openedAt: 0,
      formId: 'f',
      onSubmit: () => {},
      editingGrant: false,
      onEditingGrant: () => {},
      headingRef: { current: null },
      panelRef: () => {},
    };
    const client = createAppQueryClient();
    const step = (fresh: Parameters<typeof QuestionStep>[0]['fresh']) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <QuestionStep {...props} fresh={fresh} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { container, rerender } = render(step(null));
    expect(container.textContent).toBe('');
    const read = await readAnswered('RCP-12', B.id);
    rerender(step(read!.fresh));
    expect(container.textContent).toContain(B.text);
    // A read of another question doesn't open this one.
    const other = await readAnswered('RCP-12', A.id);
    rerender(step(other!.fresh));
    expect(container.textContent).toBe('');
    // Nor does a read of an older version of it, or of an older answer.
    const newer = { ...given, version: given.version + 1 };
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <QuestionStep {...props} question={newer} fresh={read!.fresh} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(container.textContent).toBe('');
    const reanswered = {
      ...given,
      answer: { ...given.answer, answered_at: '2026-12-14T10:09:00.000Z' },
    };
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <QuestionStep {...props} question={reanswered} fresh={read!.fresh} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(container.textContent).toBe('');
  });
});

/** The sixth review: a failure that a later save answered is no failure; a choice counts as writing. */
describe('what a later save and a choice change', () => {
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  const notSaved = () =>
    toasts.snapshot().filter((t) => String(t.message).startsWith('Your change to'));

  it('a refused save that Take the recommendation then answers gives no toast on close', async () => {
    show();
    await heading(A.text);
    stored = stored.map((q) => (q.id === A.id ? { ...q, version: 2 } : q));
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading = false;
    hold = (url) => {
      if (url.pathname === `/api/questions/${A.id}/answer`)
        return json(
          { error: { code: 'conflict', message: 'This question changed.', current: {} } },
          409,
        );
      if (url.pathname === '/api/items/RCP-12/questions' && url.searchParams.get('open') === A.id) {
        reading = true;
        return held.then(() => json({ set: setNow(A.id) }));
      }
      return undefined;
    };
    press('Save and next');
    await waitFor(() => expect(reading).toBe(true));
    await toLastPage();
    release();
    await settle();
    hold = null;
    press('Take the recommendation for 3 of these');
    await waitFor(() => expect(rows('Your answers')).toHaveLength(3));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await settle();
    expect(notSaved()).toEqual([]);
  });

  it('on close, no question whose answer was stored after its failure is named', () => {
    const set = setNow();
    let state = windowReducer(openWindow({ set }), { type: 'go', to: B.id });
    state = windowReducer(state, {
      type: 'notice',
      id: A.id,
      notice: { title: 'This question changed.', failed: A.text },
    });
    expect(unseenFailures(state)).toEqual([A.text]);
    // A save of it that goes, here a batch one, ends the failure: its notice is gone.
    const saved = windowReducer(state, { type: 'set', set, about: [A.id], saved: [A.id], seq: 1 });
    expect(saved.entries.find((e) => e.question.id === A.id)?.notice).toBeNull();
    // Answered since, by a read: the failure is over.
    const answeredA = { ...answer(A, 'Everyone') };
    state = windowReducer(state, {
      type: 'set',
      set: { ...set, questions: set.questions.map((q) => (q.id === A.id ? answeredA : q)) },
      about: [A.id],
      seq: 1,
    });
    expect(unseenFailures(state)).toEqual([]);
  });

  it('a choice made while the batch saves stays, and the step says why', async () => {
    show();
    await heading(A.text);
    await toLastPage();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let saving = false;
    hold = (url, init) => {
      if (url.pathname !== '/api/items/RCP-12/questions/recommend') return undefined;
      saving = true;
      const { questions } = recommendBody.parse(JSON.parse(String(init?.body ?? '{}')));
      return held.then(() => {
        stored = stored.map((q) =>
          questions.some((x) => x.id === q.id) ? { ...answer(q, 'Everyone'), sent: false } : q,
        );
        return json({ mutation_id: 'mut_rec', set: setNow() });
      });
    };
    press('Take the recommendation for 3 of these');
    await waitFor(() => expect(saving).toBe(true));
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Questions' }))
        .getAllByRole('button')
        .find((b) => b.textContent?.includes(A.text))!,
    );
    await focused(A.text);
    fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
    release();
    await settle();
    hold = null;
    // Answered by the batch: Change shows what the owner picked, and why it is there.
    await screen.findByRole('heading', { level: 3, name: 'Your answers so far' });
    press(`Change: ${A.text}`);
    await focused(A.text);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Only the maker/ }).checked).toBe(
      true,
    );
    expect(screen.getByRole('alert').textContent).toContain('still here');
  });
});

/** DKT-648: outcomes that change while the window is open; what the owner picked wins (DKT-652). */
describe('outcomes that changed since the owner picked', () => {
  const lead = 'These outcomes changed since the agent asked.';
  const narrowed =
    'You answered its rule question for this epic only, so it applies to this epic now.';
  const outcomes = (changed?: string): QuestionForm => ({
    ...form,
    options: [
      { ...form.options[0]!, label: 'Confirm outcomes' },
      { ...form.options[1]!, label: 'Request changes' },
    ],
    form: {
      kind: 'confirm_outcomes',
      outcomes: [
        changed
          ? { text: 'Deleted lists are kept for 30 days.', reach: 'epic', question: 'q_9', changed }
          : {
              text: 'Deleted lists are kept for 30 days.',
              reach: 'project',
              question: 'q_9',
              decided_at: '2026-12-14T09:00:00.000Z',
            },
      ],
    },
  });
  const O = entry('q_o', 'Do these outcomes say what you want?', {
    kind: 'outcomes',
    form: outcomes(),
  });
  /** The owner picked and wrote on O, moved on, and a read brought O with an outcome changed. */
  const readAfter = (picked: string) => {
    stored = [O, B];
    let state = openWindow({ set: setNow() });
    const draft = { ...initialDraft(O), picked, note: 'Say who may restore them.' };
    state = windowReducer(state, { type: 'draft', id: O.id, draft });
    state = windowReducer(state, { type: 'go', to: B.id });
    stored = [{ ...O, form: outcomes(narrowed) }, B];
    return windowReducer(state, { type: 'set', set: setNow(), about: [], seq: 1 });
  };
  const written = `${lead}\nOutcome 1: ${narrowed}\n\nSay who may restore them.`;

  it('keeps a pick that is still available, with what changed before the words', () => {
    const state = readAfter('Request changes');
    expect(state.drafts[O.id]).toMatchObject({ picked: 'Request changes', note: written });
    expect(state.entries.find((e) => e.question.id === O.id)?.notice).toBeNull();
  });

  it('drops only a pick that is no longer available, and its step says why', () => {
    const state = readAfter('Confirm outcomes');
    expect(state.drafts[O.id]).toMatchObject({ picked: null, note: written });
    expect(state.entries.find((e) => e.question.id === O.id)?.notice).toEqual(PICK_DROPPED);
  });
});
