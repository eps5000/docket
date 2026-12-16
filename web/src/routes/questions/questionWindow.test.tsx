// @vitest-environment jsdom
/**
 * The questions window (DKT-651, epic DKT-306; UI_SPEC §6.3): every open
 * question of an epic, one at a time. Real focus order, axe, the size and a lost
 * connection are in e2e/dkt306-window.spec.ts. All content is synthetic.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  questionSetSchema,
  saveAnswerBody,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionSet,
} from '@docket/shared';
import { createAppQueryClient } from '../../app/queryClient';
import { toasts } from '../../lib/undo';
import { QuestionAnswer } from '../shared/QuestionAnswer';
import { QuestionWindowHost } from './QuestionWindowHost';
import { closeQuestionWindow, openQuestionWindow } from './openQuestions';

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
const answered = (q: QuestionEntryItem, text = 'Chose: Everyone'): QuestionEntryItem => ({
  ...q,
  version: q.version + 1,
  state: 'answered',
  answer: {
    text,
    choice: { option: 'Everyone', recommended: true, note: null },
    none: false,
    reach: 'epic',
    answered_at: '2026-12-14T10:05:00.000Z',
    given: false,
  },
  can: { ...q.can, answer: false, answer_refusal: 'You already answered this question.' },
});
const closedNow = {
  at: '2026-12-14T10:06:00.000Z',
  by: 'codex',
  reason: 'Lists can no longer be shared.',
  replaced_by: null,
};
const setOf = (...questions: QuestionEntryItem[]): QuestionSet =>
  questionSetSchema.parse({
    item_id: 'RCP-12',
    title: 'Share a shopping list',
    project: 'RCP',
    questions,
    tickets: [],
    can: { several: true, later: false, discuss: false },
    unsent: 0,
    next_ready_at: null,
  });

const A = entry('q_a', 'Who may change a shared list?');
const B = entry('q_b', 'What happens when its maker leaves?');
const C = entry('q_c', 'Where do ticked-off items go?');
const D = entry('q_d', 'Which paper sizes must a printed list fit?', {
  state: 'waiting',
  waits_for: { item_id: 'RCP-19', title: 'Print a list' },
});

/** What Docket holds; the reads and saves below work on it. */
let stored: QuestionEntryItem[] = [];
let saves: { id: string; body: Record<string, unknown> }[] = [];
/** Answers the next requests instead of the store. */
let reply: ((url: string, init?: RequestInit) => Promise<Response> | undefined) | null = null;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const refusal = (status: number, code: string, message: string) =>
  json({ error: { code, message, ...(code === 'conflict' ? { current: {} } : {}) } }, status);
const openSet = (also?: string | null) =>
  setOf(...stored.filter((q) => (!q.answer && !q.closed) || q.id === also));

beforeEach(() => {
  stored = [A, B, C, D];
  saves = [];
  reply = null;
  sessionStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      const special = reply?.(url.pathname, init);
      if (special) return special;
      if (url.pathname === '/api/items/RCP-12/questions')
        return json({ set: openSet(url.searchParams.get('open')) });
      const id = /^\/api\/questions\/(\w+)\/answer$/.exec(url.pathname)?.[1];
      if (id) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        saveAnswerBody.parse(body);
        saves.push({ id, body });
        const choice = { option: String(body.option), recommended: false, note: null };
        stored = stored.map((q) => {
          if (q.id !== id) return q;
          const done = answered(q);
          const note = typeof body.note === 'string' ? body.note : null;
          return body.option
            ? { ...done, answer: { ...done.answer!, choice: { ...choice, note } } }
            : done;
        });
        return json({ mutation_id: `mut_${id}`, set: openSet(id) });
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

/** One *Answer* button per question. With two, `claude` asked the second. */
function page(...questions: QuestionEntryItem[]) {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <MemoryRouter>
        {(questions.length ? questions : [A]).map((question, i) => (
          <QuestionAnswer
            key={question.id}
            itemId="RCP-12"
            questionId={question.id}
            question={question.text}
            form={question.form}
            agent={i ? 'claude' : 'codex'}
            buttonLabel={`Answer ${i ? 'claude' : 'codex'} on RCP-12`}
          />
        ))}
        <QuestionWindowHost />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const opener = () => screen.getByRole('button', { name: 'Answer codex on RCP-12' });
const heading = (name: string) => screen.findByRole('heading', { level: 3, name });
const list = () => within(screen.getByRole('navigation', { name: 'Questions' }));
const listed = () =>
  list()
    .getAllByRole('button')
    .map((b) => b.textContent);
async function openWindow() {
  page();
  opener().focus();
  fireEvent.click(opener());
  await heading(A.text);
}
const lastToast = () => toasts.snapshot().at(-1)?.message;

describe('the window', () => {
  it('opens on the question, with its background, why, choices and the recommendation picked', async () => {
    await openWindow();
    const dialog = screen.getByRole('dialog', {
      name: 'Questions on RCP-12 Share a shopping list',
    });
    expect(dialog.textContent).toContain('Question 1 of 4 · 0 of 3 needed now answered');
    expect(dialog.textContent).toContain(form.context);
    expect(dialog.textContent).toContain(form.why_it_matters);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Everyone/ }).checked).toBe(true);
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(listed()).toEqual([
      `1${A.text}`,
      `2${B.text}`,
      `3${C.text}`,
      `4${D.text}`,
      '≡Your answers',
    ]);
    expect(list().getByRole('button', { current: 'step' }).textContent).toContain(A.text);
    expect(document.activeElement).toBe(await heading(A.text));
    // Parts of later tickets show nothing.
    expect(screen.queryByRole('button', { name: /discuss|later/i })).toBeNull();
  });

  it('saves each answer with the version that was read and opens the next one', async () => {
    await openWindow();
    fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a note (optional)' }), {
      target: { value: ' Tell people. ' },
    });
    press('Save and next');
    const next = await heading(B.text);
    expect(document.activeElement).toBe(next);
    expect(saves).toEqual([
      {
        id: A.id,
        body: { expected_version: 1, option: 'Only the maker', note: 'Tell people.' },
      },
    ]);
    expect(listed()[0]).toContain('✓');
    expect(listed()[0]).toContain('Answered');
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Question 2 of 4 · 1 of 3 needed now answered');
    expect(dialog.textContent).toContain('1 answer saved. The agent gets it when you finish.');
    expect(screen.getByRole('status').textContent).toBe('Question 2 of 4');
    expect(toasts.snapshot()[0]).toMatchObject({ message: 'Answer saved.' });
    expect(toasts.snapshot()[0]!.onUndo).toBeTypeOf('function');
    // The answered one shows its answer.
    press(new RegExp(A.text.replace('?', '\\?')));
    await heading(A.text);
    expect(dialog.textContent).toContain('You already answered this');
    expect(dialog.textContent).toContain('Your answer: Chose: Everyone');
    expect(screen.queryByRole('button', { name: 'Save and next' })).toBeNull();
    press('Next question');
    await heading(B.text);
  });

  it('skips, goes back, and ends after the last question that is needed', async () => {
    await openWindow();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Back' }).disabled).toBe(true);
    press('Skip for now');
    await heading(B.text);
    expect(listed()[0]).toContain('Skipped');
    press('Back');
    await heading(A.text);
    press('Skip for now');
    await heading(B.text);
    press('Save and next');
    await heading(C.text);
    press('Save and next');
    // The skipped one and the one that can wait are left; the last page lists them (DKT-652).
    await heading('Your answers so far');
    expect(screen.getByRole('list', { name: 'Still needed' }).textContent).toContain(A.text);
    expect(screen.getByRole('list', { name: 'Can wait' }).textContent).toContain(D.text);
    press('Back');
    await heading(D.text);
    expect(screen.getByText('Can wait until RCP-19 Print a list')).toBeTruthy();
    press('Save and next');
    await heading('Your answers so far');
    expect(saves.map((s) => s.id)).toEqual([B.id, C.id, D.id]);
  });

  it('“None of these” takes an optional text', async () => {
    await openWindow();
    const none = /^None of these/;
    fireEvent.click(screen.getByRole('radio', { name: none }));
    fireEvent.change(
      screen.getByRole('textbox', { name: 'What do you want instead? (optional)' }),
      { target: { value: 'Let me choose each time.' } },
    );
    press('Save and next');
    await heading(B.text);
    fireEvent.click(screen.getByRole('radio', { name: none }));
    press('Save and next');
    await heading(C.text);
    expect(saves.map((s) => s.body)).toEqual([
      { expected_version: 1, none: true, text: 'Let me choose each time.' },
      { expected_version: 1, none: true },
    ]);
  });

  it('saves once, and a double press never answers or skips the next question', async () => {
    await openWindow();
    const save = screen.getByRole('button', { name: 'Save and next' });
    fireEvent.click(save, { detail: 1 });
    fireEvent.click(save, { detail: 2 });
    await heading(B.text);
    // The second press of a slow double click lands after the reply.
    fireEvent.click(screen.getByRole('button', { name: 'Save and next' }), { detail: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }), { detail: 2 });
    await act(() => Promise.resolve());
    await heading(B.text);
    expect(saves.map((s) => s.id)).toEqual([A.id]);
  });

  it('opens a long background with Show all', async () => {
    stored = [{ ...A, form: { ...form, context: 'People share lists. '.repeat(30) } }, B];
    await openWindow();
    const all = screen.getByRole('button', { name: 'Show all' });
    expect(all.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(all);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
  });

  it('picks nothing for a rule, and asks for a choice', async () => {
    const rule = {
      ...A,
      kind: 'rule' as const,
      reach: 'project' as const,
      rule: { text: 'Deleted things stay for 30 days.', affected: [], replaces: null },
    };
    stored = [rule];
    await openWindow();
    // One rule has the step without the list.
    expect(screen.getByRole('dialog', { name: 'Question on RCP-12 Share a shopping list' }));
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getAllByRole<HTMLInputElement>('radio').some((r) => r.checked)).toBe(false);
    press('Send answer');
    expect(lastToast()).toBe('Pick one of the choices first.');
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[0]);
    expect(saves).toEqual([]);
    fireEvent.click(screen.getByRole('radio', { name: /^Everyone/ }));
    press('Send answer');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(saves).toEqual([{ id: A.id, body: { expected_version: 1, option: 'Everyone' } }]);
    expect(lastToast()).toBe('Answer sent.');
  });
});

it('Undo takes an answer back in the open window, and the owner goes on from it', async () => {
  await openWindow();
  fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tell people.' } });
  press('Save and next');
  await heading(B.text);
  reply = (url) => {
    if (url !== '/api/mutations/mut_q_a/undo') return undefined;
    stored = stored.map((q) => (q.id === A.id ? { ...A, version: 3 } : q));
    return Promise.resolve(json({ undone: true }));
  };
  (document.activeElement as HTMLElement).blur();
  toasts.snapshot()[0]!.onUndo!();
  await waitFor(() => expect(listed()[0]).not.toContain('Answered'));
  expect(document.activeElement).toBe(await heading(B.text));
  press('Back');
  await heading(A.text);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Only the maker/ }).checked).toBe(
    true,
  );
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Tell people.');
  press('Save and next');
  await heading(B.text);
  expect(saves[1]!.body).toMatchObject({ expected_version: 3, option: 'Only the maker' });
});

describe('what goes wrong', () => {
  it('keeps the answer and shows nothing as saved when Docket can’t be reached', async () => {
    await openWindow();
    fireEvent.click(screen.getByRole('radio', { name: /^Only the maker/ }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tell people.' } });
    reply = (url) =>
      url.endsWith('/answer') ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
    const save = screen.getByRole('button', { name: 'Save and next' });
    save.focus();
    fireEvent.click(save);
    // A disabled button would drop the focus out of the window.
    expect(document.activeElement).toBe(save);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Docket can’t be reached, so this answer isn’t savedWhat you picked and wrote is still here. Try again in a moment.',
    );
    expect(document.activeElement).toBe(save);
    expect(listed()[0]).not.toContain('Answered');
    expect(screen.getByRole('dialog').textContent).toContain('0 of 3 needed now answered');
    expect(toasts.snapshot()).toEqual([]);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Only the maker/ }).checked).toBe(
      true,
    );
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Tell people.');
    reply = null;
    press('Save and next');
    await heading(B.text);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(saves[0]!.body).toMatchObject({ option: 'Only the maker', note: 'Tell people.' });
  });

  it('shows the question as it is now after a refusal for an older version', async () => {
    await openWindow();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tell people.' } });
    stored = [{ ...A, version: 2, text: 'Who may change or delete a shared list?' }, B, C, D];
    reply = (url) =>
      url.endsWith('/answer')
        ? Promise.resolve(refusal(409, 'conflict', 'This question changed.'))
        : undefined;
    press('Save and next');
    await heading('Who may change or delete a shared list?');
    expect((await screen.findByRole('alert')).textContent).toContain('Please choose again.');
    expect(screen.getAllByRole<HTMLInputElement>('radio').some((r) => r.checked)).toBe(false);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Tell people.');
    reply = null;
    fireEvent.click(screen.getByRole('radio', { name: /^Everyone/ }));
    press('Save and next');
    await heading(B.text);
    expect(saves[0]!.body).toEqual({
      expected_version: 2,
      option: 'Everyone',
      note: 'Tell people.',
    });
  });

  it('shows the outcomes as they are now when confirming them is refused (DKT-648)', async () => {
    const outcomes = (changed?: string) =>
      ({
        ...form,
        options: [
          { ...form.options[0]!, label: 'Confirm outcomes' },
          { ...form.options[1]!, label: 'Request changes' },
        ],
        form: {
          kind: 'confirm_outcomes',
          outcomes: [
            { text: 'You can send a list to anyone.', reach: 'epic' },
            changed
              ? {
                  text: 'Deleted things are kept for 30 days.',
                  reach: 'epic',
                  question: 'q_9',
                  changed,
                }
              : {
                  text: 'Deleted things are kept for 30 days.',
                  reach: 'project',
                  question: 'q_9',
                  decided_at: '2026-12-14T09:00:00.000Z',
                },
          ],
        },
      }) satisfies QuestionForm;
    const O = {
      ...A,
      kind: 'outcomes' as const,
      text: 'Do these outcomes say what you want?',
      form: outcomes(),
    };
    stored = [O, B];
    page(O);
    opener().focus();
    fireEvent.click(opener());
    await heading(O.text);
    expect(screen.getByRole('dialog').textContent).toContain(
      'Rules you already agreed to on the way',
    );
    const narrowed =
      'You answered its rule question for this epic only, so it applies to this epic now.';
    const reason =
      'These outcomes changed since the agent asked. Request changes so the agent asks again.';
    // As Docket reads a changed form: the agent's, with what changed at its outcome.
    stored = [{ ...O, form: outcomes(narrowed) }, B];
    reply = (url) =>
      url.endsWith('/answer')
        ? Promise.resolve(
            refusal(409, 'conflict', `Outcome 2 changed since you were asked: ${narrowed}`),
          )
        : undefined;
    fireEvent.click(screen.getByRole('radio', { name: /^Confirm outcomes/ }));
    press('Save and next');
    expect((await screen.findByRole('alert')).textContent).toContain('Outcome 2 changed');
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(`Changed since you were asked: ${narrowed}`);
    expect(dialog.textContent).not.toContain('Rules you already agreed to on the way');
    // Confirm is no choice now; Request changes is, with what changed already written.
    const confirm = screen.getByRole<HTMLInputElement>('radio', { name: /^Confirm outcomes/ });
    expect(confirm.disabled).toBe(true);
    expect(confirm.checked).toBe(false);
    expect(confirm.closest('label')!.textContent).toContain(`Not available: ${reason}`);
    const suggested = screen
      .getByRole<HTMLInputElement>('radio', { name: /^Request changes/ })
      .closest('label')!.textContent;
    expect(suggested).toContain('Suggested because the outcomes changed');
    expect(suggested).not.toContain('Recommended');
    const written = `These outcomes changed since the agent asked.\nOutcome 2: ${narrowed}`;
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Add a note (optional)' }).value,
    ).toBe(written);
    reply = null;
    fireEvent.click(screen.getByRole('radio', { name: /^Request changes/ }));
    press('Save and next');
    await heading(B.text);
    expect(saves.at(-1)!.body).toMatchObject({ option: 'Request changes', note: written });
  });

  it('opens a changed outcomes form with Confirm unavailable and what changed written', async () => {
    const reason =
      'These outcomes changed since the agent asked. Request changes so the agent asks again.';
    const O = {
      ...A,
      kind: 'outcomes' as const,
      text: 'Do these outcomes say what you want?',
      form: {
        ...form,
        options: [
          { ...form.options[0]!, label: 'Confirm outcomes', recommended: true },
          { ...form.options[1]!, label: 'Request changes' },
        ],
        form: {
          kind: 'confirm_outcomes',
          outcomes: [
            { text: 'You can send a list to anyone.', reach: 'epic' },
            {
              text: 'Ticked-off items move to the bottom.',
              reach: 'ticket',
              ticket: 'RCP-31',
              changed: 'RCP-31 is no longer a ticket of RCP-12.',
            },
          ],
        },
      } satisfies QuestionForm,
    };
    stored = [O, B];
    page(O);
    opener().focus();
    fireEvent.click(opener());
    await heading(O.text);
    const confirm = screen.getByRole<HTMLInputElement>('radio', { name: /^Confirm outcomes/ });
    expect(confirm.disabled).toBe(true);
    expect(confirm.closest('label')!.textContent).toContain(`Not available: ${reason}`);
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Add a note (optional)' }).value,
    ).toBe(
      'These outcomes changed since the agent asked.\nOutcome 2: RCP-31 is no longer a ticket of RCP-12.',
    );
  });

  describe('a recovery read that lands after the owner moved on leaves them where they moved', () => {
    /** A's save is refused; the read that would show A as it is now waits until released. */
    const refusedWithReadHeld = async () => {
      await openWindow();
      stored = [{ ...A, version: 2, text: 'Who may change or delete a shared list?' }, B, C, D];
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reading = false;
      reply = (url) => {
        if (url.endsWith('/answer'))
          return Promise.resolve(refusal(409, 'conflict', 'This question changed.'));
        if (url !== '/api/items/RCP-12/questions') return undefined;
        reading = true;
        return held.then(() => json({ set: openSet('q_a') }));
      };
      press('Save and next');
      await waitFor(() => expect(reading).toBe(true));
      return release;
    };
    const stayedOn = async (text: string) => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.getByRole('heading', { level: 3, name: text })).toBeTruthy();
      expect(screen.queryByRole('heading', { level: 3, name: /delete a shared list/ })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    };

    it('with the list', async () => {
      const release = await refusedWithReadHeld();
      fireEvent.click(
        list()
          .getAllByRole('button')
          .find((b) => b.textContent?.includes(C.text))!,
      );
      await heading(C.text);
      release();
      await stayedOn(C.text);
    });

    it('and the notice waits on its question until the owner has seen it there', async () => {
      const release = await refusedWithReadHeld();
      const go = (text: string) =>
        fireEvent.click(
          list()
            .getAllByRole('button')
            .find((b) => b.textContent?.includes(text))!,
        );
      go(C.text);
      await heading(C.text);
      release();
      await stayedOn(C.text);
      // Back on A: the question as it is now, and why the save didn't go.
      go('delete a shared list');
      await heading('Who may change or delete a shared list?');
      expect((await screen.findByRole('alert')).textContent).toContain('Please choose again.');
      // Seen there: it doesn't come back.
      go(B.text);
      await heading(B.text);
      expect(screen.queryByRole('alert')).toBeNull();
      go('delete a shared list');
      await heading('Who may change or delete a shared list?');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    const notSaved = (text: string) =>
      toasts.snapshot().filter((t) => t.message === `Your change to “${text}” wasn’t saved.`);

    it('closed while that read runs: the failure is a toast outside the window, once', async () => {
      const release = await refusedWithReadHeld();
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      release();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(notSaved(A.text)).toHaveLength(1);
    });

    it('closed before the owner saw its notice: a toast outside the window, once', async () => {
      const release = await refusedWithReadHeld();
      fireEvent.click(
        list()
          .getAllByRole('button')
          .find((b) => b.textContent?.includes(C.text))!,
      );
      await heading(C.text);
      release();
      await stayedOn(C.text);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(notSaved(A.text)).toHaveLength(1);
    });

    it('closed after the owner saw it: no toast', async () => {
      const release = await refusedWithReadHeld();
      release();
      expect((await screen.findByRole('alert')).textContent).toContain('Please choose again.');
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(notSaved(A.text)).toHaveLength(0);
      expect(notSaved('Who may change or delete a shared list?')).toHaveLength(0);
    });

    it('with the menu', async () => {
      const release = await refusedWithReadHeld();
      const menu = screen.getByRole('combobox', { name: 'Go to' });
      fireEvent.keyDown(menu, { key: 'ArrowDown' });
      fireEvent.change(menu, { target: { value: C.id } });
      await heading(C.text);
      release();
      await stayedOn(C.text);
    });
  });

  it('shows why a question that was withdrawn has nothing to answer', async () => {
    await openWindow();
    stored = [
      {
        ...A,
        version: 2,
        state: 'closed',
        closed: {
          at: '2026-12-14T10:06:00.000Z',
          by: 'codex',
          reason: 'Lists can no longer be shared.',
          replaced_by: null,
        },
        can: { ...A.can, answer: false, answer_refusal: 'Withdrawn.' },
      },
      B,
    ];
    reply = (url) =>
      url.endsWith('/answer')
        ? Promise.resolve(refusal(409, 'conflict', 'This question changed.'))
        : undefined;
    press('Save and next');
    expect(await screen.findByText('The agent withdrew this question')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('Lists can no longer be shared.');
    // Its Save button is gone; the focus stays in the window.
    expect(document.activeElement).toBe(await heading(A.text));
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(listed()[0]).toContain('Withdrawn');
    press('Next question');
    await heading(B.text);
  });
});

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
const permission = entry('q_p', 'May I merge it?', {
  kind: 'permission',
  form: { ...form, proposed_grant: { approve_option: 'Everyone', grant } },
});

it('a permission keeps today’s form in its step, also its refusal', async () => {
  stored = [permission, B];
  page(permission);
  fireEvent.click(opener());
  await heading(permission.text);
  // *Save and next* grants nothing by itself.
  expect(screen.getAllByRole<HTMLInputElement>('radio').some((r) => r.checked)).toBe(false);
  press('Save and next');
  expect(lastToast()).toBe('Pick one of the choices first.');
  expect(saves).toEqual([]);
  fireEvent.click(screen.getByRole('radio', { name: /^Everyone/ }));
  expect(screen.getByText(/An agent may merge on synthetic-pr-12/)).toBeTruthy();
  expect(screen.getByRole('radio', { name: /^Something else/ })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: /^None of these/ })).toBeNull();
  press('Edit details');
  fireEvent.change(screen.getByRole('textbox', { name: 'Exact target' }), {
    target: { value: 'synthetic-pr-13' },
  });
  reply = (url) =>
    url.endsWith('/answer')
      ? Promise.resolve(refusal(400, 'validation', 'Reload and review the limits.'))
      : undefined;
  press('Save and next');
  expect((await screen.findByRole('alert')).textContent).toBe('Reload and review the limits.');
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Exact target' }).value).toBe(
    'synthetic-pr-13',
  );
  reply = null;
  press('Save and next');
  await heading(B.text);
  expect(saves).toEqual([
    {
      id: 'q_p',
      body: {
        expected_version: 1,
        option: 'Everyone',
        grant: { ...grant, target: 'synthetic-pr-13' },
      },
    },
  ]);
});

describe('closing', () => {
  it('Esc closes, says what happened and returns the focus to the button', async () => {
    await openWindow();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(lastToast()).toBe('Nothing was sent.');
    expect(document.activeElement).toBe(opener());
    fireEvent.click(opener());
    await heading(A.text);
    press('Save and next');
    await heading(B.text);
    press('Close');
    expect(lastToast()).toBe('Your answers are saved.');
  });
});

describe('opening', () => {
  it('on one question, also an answered one, shows its answer', async () => {
    // An answered step opens once it is read again (DKT-652): Docket has it so.
    const given = answered(A, 'Chose: Everyone. Note: Tell people.');
    stored = [given];
    page();
    act(() => openQuestionWindow(setOf(given), A.id));
    await heading(A.text);
    const dialog = screen.getByRole('dialog', { name: 'Question on RCP-12 Share a shopping list' });
    expect(dialog.textContent).toContain('Your answer: Chose: Everyone. Note: Tell people.');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });

  it('on a saved "None of these" to change it: its text is there, and the change names the version read (DKT-668)', async () => {
    const none: QuestionEntryItem = {
      ...answered(A),
      answer: {
        text: 'None of the offered options was chosen. Note: Let me choose in settings.',
        choice: null,
        none: true,
        note: 'Let me choose in settings.',
        reach: 'epic',
        answered_at: '2026-12-14T10:05:00.000Z',
        given: true,
      },
      can: { ...A.can, answer: true, answer_refusal: null },
    };
    stored = [none, B];
    page();
    act(() => openQuestionWindow(setOf(none, B), A.id));
    await heading(A.text);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('The agent already has this answer');
    expect(dialog.textContent).toContain(
      'If you change it, the agent is told and the earlier decision is marked as replaced.',
    );
    expect((screen.getByRole('radio', { name: /None of these/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(
      (
        screen.getByRole('textbox', {
          name: 'What do you want instead? (optional)',
        }) as HTMLTextAreaElement
      ).value,
    ).toBe('Let me choose in settings.');
    fireEvent.click(screen.getByRole('radio', { name: /Only the maker/ }));
    press('Change my answer');
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({
      id: A.id,
      body: { expected_version: none.version, option: 'Only the maker' },
    });
    await waitFor(() =>
      expect(toasts.snapshot()[0]).toMatchObject({ message: 'Changed. The agent is told.' }),
    );
  });

  it('after an answer saved elsewhere, shows it as it is now and keeps what was written (DKT-668)', async () => {
    const saved: QuestionEntryItem = {
      ...answered(A, 'Chose: Everyone'),
      can: { ...A.can, answer: true, answer_refusal: null },
    };
    stored = [saved, B];
    page();
    act(() => openQuestionWindow(setOf(saved, B), A.id));
    await heading(A.text);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tell people.' } });
    fireEvent.click(screen.getByRole('radio', { name: /Only the maker/ }));
    // Another tab changed the answer first.
    stored = [
      {
        ...saved,
        version: saved.version + 1,
        answer: {
          ...saved.answer!,
          text: 'Chose: Nobody',
          answered_at: '2026-12-14T10:09:00.000Z',
        },
      },
      B,
    ];
    reply = (url) =>
      url.endsWith('/answer')
        ? Promise.resolve(refusal(409, 'conflict', 'This question changed.'))
        : undefined;
    press('Change my answer');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'An answer was saved elsewhere after you opened this, so yours isn’t saved',
    );
    expect(screen.getByRole('dialog').textContent).toContain('Your answer: Chose: Nobody');
    expect(screen.getAllByRole<HTMLInputElement>('radio').some((r) => r.checked)).toBe(false);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Tell people.');
  });

  it('shows that it works while it reads, and a second press does nothing', async () => {
    let answer = (_: Response) => {};
    const sets: string[] = [];
    reply = (url) => {
      if (!url.endsWith('/questions')) return undefined;
      sets.push(url);
      return new Promise((resolve) => {
        answer = resolve;
      });
    };
    page();
    opener().focus();
    fireEvent.click(opener());
    fireEvent.click(opener());
    expect(opener().getAttribute('aria-busy')).toBe('true');
    expect(opener().hasAttribute('disabled')).toBe(false);
    expect((await screen.findByRole('button', { name: /^Opening…/ })).textContent).toBe('Opening…');
    await act(async () => answer(json({ set: openSet() })));
    await heading(A.text);
    expect(sets).toHaveLength(1);
    expect(opener().getAttribute('aria-busy')).toBeNull();
  });

  it('shows today’s dialog when one question is open', async () => {
    reply = (url) =>
      url.endsWith('/questions') ? Promise.resolve(json({ set: setOf(A) })) : undefined;
    page();
    fireEvent.click(opener());
    const dialog = await screen.findByRole('dialog', { name: A.text });
    expect(within(dialog).getByRole('radio', { name: /^Something else/ })).toBeTruthy();
    expect(within(dialog).queryByRole('radio', { name: /^None of these/ })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Send answer' })).toBeTruthy();
    expect(toasts.snapshot()).toEqual([]);
  });

  // DKT-656: an answer names the version read; with none read, Send waits for a read.
  it.each([
    ['Docket refuses the read', () => refusal(503, 'unavailable', 'Docket can’t do this yet.')],
    ['Docket can’t be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('shows today’s dialog without Send when %s', async (_, answer) => {
    reply = (url) => (url.endsWith('/questions') ? Promise.resolve(answer()) : undefined);
    page();
    fireEvent.click(opener());
    const dialog = await screen.findByRole('dialog', { name: A.text });
    expect(within(dialog).getByRole('radio', { name: /^Something else/ })).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toContain(
      'Couldn’t check this question with Docket',
    );
    expect(within(dialog).queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(toasts.snapshot()).toEqual([]);
  });
});

describe('two Answer buttons', () => {
  const other = () => screen.getByRole('button', { name: 'Answer claude on RCP-12', hidden: true });
  const first = () => screen.getByRole('button', { name: 'Answer codex on RCP-12', hidden: true });
  const several = () => json({ set: setOf(A, B, C) });
  const offline = () => Promise.reject(new TypeError('Failed to fetch'));
  /** Presses A's button, then B's, before either read is back. The reads answer when told to. */
  function pressBoth() {
    const answers: ((reply: Response | Promise<Response>) => void)[] = [];
    reply = (url) =>
      url.endsWith('/questions')
        ? new Promise((resolve) => {
            answers.push(resolve);
          })
        : undefined;
    page(A, B);
    fireEvent.click(first());
    fireEvent.click(other());
    const settle = (i: number, value: Response | Promise<Response>) =>
      act(async () => {
        answers[i]!(value);
        await new Promise((resolve) => setTimeout(resolve));
      });
    return settle;
  }
  const onlyWindowOnB = () => {
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 3, name: B.text })).toBeTruthy();
    expect(list().getByRole('button', { current: 'step' }).textContent).toContain(B.text);
  };

  it('open on the last one pressed when the older reply comes first', async () => {
    const settle = pressBoth();
    await settle(0, several());
    await settle(1, several());
    onlyWindowOnB();
    // Its answer goes to the question on screen.
    press('Save and next');
    await waitFor(() => expect(saves.map((s) => s.id)).toEqual([B.id]));
  });

  it('show work only on the last one pressed, and the older reply opens nothing', async () => {
    const settle = pressBoth();
    expect(first().getAttribute('aria-busy')).toBeNull();
    expect(other().getAttribute('aria-busy')).toBe('true');
    await settle(0, several());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(other().getAttribute('aria-busy')).toBe('true');
  });

  it('open on the last one pressed when the older reply comes last', async () => {
    const settle = pressBoth();
    await settle(1, several());
    onlyWindowOnB();
    await settle(0, several());
    onlyWindowOnB();
  });

  it('open only the last one when the older read fails, before or after it', async () => {
    const settle = pressBoth();
    await settle(0, offline());
    expect(screen.queryByRole('dialog')).toBeNull();
    await settle(1, several());
    onlyWindowOnB();
    cleanup();
    act(() => closeQuestionWindow());

    const again = pressBoth();
    await again(1, several());
    await again(0, offline());
    onlyWindowOnB();
  });

  it('show today’s dialog of the last one pressed when its read fails', async () => {
    const settle = pressBoth();
    await settle(1, offline());
    await settle(0, several());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: B.text })).toBeTruthy();
  });

  it('never replace an open window or dialog, so what is typed in it stays', async () => {
    const note = () =>
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Add a note (optional)' });
    const typed = 'Tell people.';
    const pressOther = () =>
      act(async () => {
        fireEvent.click(other());
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    page(A, B);
    fireEvent.click(first());
    await heading(A.text);
    fireEvent.change(note(), { target: { value: typed } });
    await pressOther();
    act(() => openQuestionWindow(setOf(A, B, C), B.id));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 3, name: A.text })).toBeTruthy();
    expect(note().value).toBe(typed);
    expect(other().getAttribute('aria-busy')).toBeNull();
    press('Close');

    // Closed, the next one starts fresh.
    await pressOther();
    await heading(B.text);
    expect(note().value).toBe('');
    press('Close');

    // Also today's dialog, when only one question is open.
    stored = [A];
    fireEvent.click(first());
    await screen.findByRole('dialog', { name: A.text });
    fireEvent.change(note(), { target: { value: typed } });
    stored = [A, B, C];
    await pressOther();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(note().value).toBe(typed);
  });
});

/** DKT-667: what the owner picked and wrote stays until it is saved or the question closes. */
describe('what is typed', () => {
  const NOTE = 'Add a note (optional)';
  const INSTEAD = 'What do you want instead? (optional)';
  const box = (name: string) => screen.getByRole<HTMLTextAreaElement>('textbox', { name });
  const type = (name: string, value: string) => fireEvent.change(box(name), { target: { value } });
  const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name });
  const picked = () =>
    screen.getAllByRole<HTMLInputElement>('radio').filter((option) => option.checked);
  const keys = () => Object.keys(sessionStorage).filter((key) => key.includes('question-answer'));
  const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  /** What a reload leaves: the page is gone, and what the browser kept is there. */
  const reload = () => {
    act(() => closeQuestionWindow());
    cleanup();
  };
  const reopen = async (question = A) => {
    page(question);
    fireEvent.click(opener());
    await heading(question.text);
  };

  it.each([
    ['closing with Esc', () => escape()],
    ['closing with the cross', () => press('Close')],
    ['a reload', () => reload()],
  ])('is there after %s, on its own question only', async (_, leave) => {
    await openWindow();
    fireEvent.click(radio(/^Only the maker/));
    type(NOTE, 'Tell people.');
    press('Skip for now');
    await heading(B.text);
    expect(box(NOTE).value).toBe('');
    fireEvent.click(radio(/^None of these/));
    type(INSTEAD, 'Let me choose.');
    press('Skip for now');
    await heading(C.text);
    expect(box(NOTE).value).toBe('');
    press('Back');
    await heading(B.text);
    expect(box(INSTEAD).value).toBe('Let me choose.');
    leave();
    cleanup();

    await reopen();
    expect(radio(/^Only the maker/).checked).toBe(true);
    expect(box(NOTE).value).toBe('Tell people.');
    press('Skip for now');
    await heading(B.text);
    expect(radio(/^None of these/).checked).toBe(true);
    expect(box(INSTEAD).value).toBe('Let me choose.');
    press('Skip for now');
    await heading(C.text);
    expect(radio(/^Everyone/).checked).toBe(true);
    expect(box(NOTE).value).toBe('');
    expect(saves).toEqual([]);
  });

  it('leaves nothing in the browser when nothing was typed or the typed text was taken out', async () => {
    await openWindow();
    expect(keys()).toEqual([]);
    type(NOTE, 'Tell people.');
    expect(keys()).toHaveLength(1);
    type(NOTE, '');
    expect(keys()).toEqual([]);
  });

  it('is gone when the answer is saved, also when the window closed before the reply', async () => {
    await openWindow();
    type(NOTE, 'Tell people.');
    press('Save and next');
    await heading(B.text);
    expect(keys()).toEqual([]);

    type(NOTE, 'Ask them first.');
    let arrive = () => {};
    reply = (url) =>
      url.endsWith('/answer')
        ? new Promise((resolve) => {
            arrive = () => resolve(json({ mutation_id: 'mut_late', set: openSet() }));
          })
        : undefined;
    press('Save and next');
    press('Close');
    expect(keys()).toHaveLength(1);
    await act(async () => {
      arrive();
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(lastToast()).toBe('Answer saved.');
    expect(keys()).toEqual([]);
  });

  it('stays after a save that didn’t reach Docket and a reload', async () => {
    await openWindow();
    type(NOTE, 'Tell people.');
    reply = (url) =>
      url.endsWith('/answer') ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
    press('Save and next');
    await screen.findByRole('alert');
    reload();
    await reopen();
    expect(box(NOTE).value).toBe('Tell people.');
  });

  it('is cleared for questions that closed or were answered while the window was shut', async () => {
    await openWindow();
    type(NOTE, 'For the first.');
    press('Skip for now');
    await heading(B.text);
    type(NOTE, 'For the second.');
    press('Skip for now');
    await heading(C.text);
    type(NOTE, 'For the third.');
    sessionStorage.setItem('docket.tabs', 'stays');
    press('Close');
    expect(keys()).toHaveLength(3);
    // A was answered elsewhere and B withdrawn.
    stored = [answered(A), { ...B, version: 2, closed: closedNow }, C, D];
    cleanup();
    await reopen(C);
    expect(box(NOTE).value).toBe('For the third.');
    expect(keys()).toEqual([`docket.question-answer.${C.id}`]);
    expect(sessionStorage.getItem('docket.tabs')).toBe('stays');
  });

  it('is cleared when the question on screen turns out to be withdrawn', async () => {
    await openWindow();
    type(NOTE, 'Tell people.');
    stored = [{ ...A, version: 2, closed: closedNow, can: { ...A.can, answer: false } }, B];
    reply = (url) =>
      url.endsWith('/answer')
        ? Promise.resolve(refusal(409, 'conflict', 'This question changed.'))
        : undefined;
    press('Save and next');
    expect(await screen.findByText('The agent withdrew this question')).toBeTruthy();
    expect(keys()).toEqual([]);
  });

  it('keeps the text and not the choice when the agent changed the question', async () => {
    await openWindow();
    fireEvent.click(radio(/^Only the maker/));
    type(NOTE, 'Tell people.');
    press('Skip for now');
    await heading(B.text);
    fireEvent.click(radio(/^None of these/));
    type(INSTEAD, 'Let me choose.');
    press('Close');
    stored = [{ ...A, version: 2 }, { ...B, version: 2 }, C, D];
    cleanup();
    await reopen();
    expect(picked()).toEqual([]);
    expect(box(NOTE).value).toBe('Tell people.');
    press('Save and next');
    expect(lastToast()).toBe('Pick one of the choices first.');
    press('Skip for now');
    await heading(B.text);
    expect(picked()).toEqual([]);
    expect(box(NOTE).value).toBe('Let me choose.');
    expect(saves).toEqual([]);
  });

  it('never approves or grants by one press: the text and the limits stay, the choice doesn’t', async () => {
    stored = [permission, B];
    await reopen(permission);
    fireEvent.click(radio(/^Everyone/));
    press('Edit details');
    type('Exact target', 'synthetic-pr-13');
    type(NOTE, 'Only this one.');
    reload();

    await reopen(permission);
    expect(picked()).toEqual([]);
    expect(box(NOTE).value).toBe('Only this one.');
    press('Save and next');
    expect(lastToast()).toBe('Pick one of the choices first.');
    expect(saves).toEqual([]);
    fireEvent.click(radio(/^Everyone/));
    expect(screen.getByText(/An agent may merge on synthetic-pr-13/)).toBeTruthy();

    // The owner’s own words approve nothing, so they stay picked and in sight.
    fireEvent.click(radio(/^Something else/));
    type('Your answer', 'Ask me again tomorrow.');
    press('Close');
    cleanup();
    await reopen(permission);
    expect(radio(/^Something else/).checked).toBe(true);
    expect(box('Your answer').value).toBe('Ask me again tomorrow.');

    // Also not in today’s form, which opens when it is the only question left.
    fireEvent.click(radio(/^Only the maker/));
    press('Close');
    stored = [permission];
    fireEvent.click(opener());
    await screen.findByRole('dialog', { name: permission.text });
    expect(picked()).toEqual([]);
    expect(box(NOTE).value).toBe('Only this one.');
    press('Send answer');
    expect(lastToast()).toBe('Pick one of the choices first.');
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[0]);
  });

  it('goes along to today’s form when one question is left, and back to the window', async () => {
    await openWindow();
    fireEvent.click(radio(/^None of these/));
    type(INSTEAD, 'Let me choose.');
    press('Skip for now');
    await heading(B.text);
    fireEvent.click(radio(/^Only the maker/));
    type(NOTE, 'Tell people.');
    press('Close');

    stored = [A];
    fireEvent.click(opener());
    await screen.findByRole('dialog', { name: A.text });
    expect(radio(/^Something else/).checked).toBe(true);
    expect(box('Your answer').value).toBe('Let me choose.');
    type('Your answer', 'Let me choose each time.');
    press('Cancel');

    stored = [A, C];
    fireEvent.click(opener());
    await heading(A.text);
    expect(radio(/^None of these/).checked).toBe(true);
    expect(box(INSTEAD).value).toBe('Let me choose each time.');
  });

  it('survives an older read that arrives late and doesn’t know its question yet', async () => {
    const E = entry('q_e', 'Who is told when a list changes?');
    const answers: ((value: Response) => void)[] = [];
    reply = (url) =>
      url.endsWith('/questions')
        ? new Promise((resolve) => {
            answers.push(resolve);
          })
        : undefined;
    const settle = (i: number, set: QuestionSet) =>
      act(async () => {
        answers[i]!(json({ set }));
        await new Promise((resolve) => setTimeout(resolve));
      });
    page(A, E);
    fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
    fireEvent.click(screen.getByRole('button', { name: 'Answer claude on RCP-12' }));
    await settle(1, setOf(A, B, E));
    await heading(E.text);
    type(NOTE, 'Only the maker.');
    await settle(0, setOf(A, B));
    expect(keys()).toEqual([`docket.question-answer.${E.id}`]);
    reload();

    reply = null;
    stored = [A, B, E];
    await reopen(E);
    expect(box(NOTE).value).toBe('Only the maker.');
  });

  /** Holds the next save until `end` is called. */
  const holdSave = () => {
    let end = (_: Response | Promise<Response>) => {};
    reply = (url) =>
      url.endsWith('/answer')
        ? new Promise((resolve) => {
            end = resolve;
          })
        : undefined;
    return (value: Response | Promise<Response>) =>
      act(async () => {
        reply = null;
        end(value);
        await new Promise((resolve) => setTimeout(resolve));
      });
  };
  const failed = () => Promise.reject(new TypeError('Failed to fetch'));

  it('can’t be changed while its save runs, and can again when the save fails', async () => {
    await openWindow();
    type(NOTE, 'Tell people.');
    box(NOTE).focus();
    const end = holdSave();
    fireEvent.keyDown(box(NOTE), { key: 'Enter', ctrlKey: true });
    expect(box(NOTE).readOnly).toBe(true);
    expect(box(NOTE).disabled).toBe(false);
    expect(document.activeElement).toBe(box(NOTE));
    type(NOTE, 'Tell people. And me.');
    fireEvent.click(radio(/^Only the maker/));
    expect(box(NOTE).value).toBe('Tell people.');
    expect(radio(/^Everyone/).checked).toBe(true);
    expect(radio(/^Only the maker/).getAttribute('aria-disabled')).toBe('true');
    // Another question isn't being saved.
    press('Skip for now');
    await heading(B.text);
    expect(box(NOTE).readOnly).toBe(false);
    press('Back');
    await heading(A.text);
    expect(box(NOTE).readOnly).toBe(true);

    await end(failed());
    expect(box(NOTE).readOnly).toBe(false);
    expect(radio(/^Only the maker/).getAttribute('aria-disabled')).toBeNull();
    type(NOTE, 'Tell people. And me.');
    expect(box(NOTE).value).toBe('Tell people. And me.');
  });

  it('is locked for a permission too, with every one of its limits', async () => {
    stored = [permission, B];
    await reopen(permission);
    fireEvent.click(radio(/^Everyone/));
    press('Edit details');
    const end = holdSave();
    press('Save and next');
    const dialog = screen.getByRole('dialog');
    const fields = [...dialog.querySelectorAll<HTMLInputElement>('input:not([type="radio"])')];
    const areas = [...dialog.querySelectorAll<HTMLTextAreaElement>('textarea')];
    expect(fields.length).toBeGreaterThan(5);
    expect([...fields, ...areas].filter((field) => !field.readOnly)).toEqual([]);
    const scope = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Scope' });
    fireEvent.change(scope, { target: { value: 'project' } });
    expect(scope.value).toBe('item');
    press('Add red line');
    expect(screen.queryByRole('textbox', { name: 'Red line 1 operation' })).toBeNull();
    await end(failed());
    expect([...fields, ...areas].filter((field) => field.readOnly)).toEqual([]);
  });

  it.each([
    ['is saved', false],
    ['fails', true],
  ])('opens again only after a save that still runs %s', async (_, fails) => {
    await openWindow();
    type(NOTE, 'Tell people.');
    const end = holdSave();
    press('Save and next');
    press('Close');
    fireEvent.click(opener());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('dialog')).toBeNull();
    if (fails) {
      await end(failed());
      await heading(A.text);
      expect(box(NOTE).value).toBe('Tell people.');
      expect(box(NOTE).readOnly).toBe(false);
    } else {
      stored = [answered(A), B, C, D];
      await end(json({ mutation_id: 'mut_q_a', set: openSet(A.id) }));
      await heading(A.text);
      expect(screen.getByRole('dialog').textContent).toContain('You already answered this');
      expect(keys()).toEqual([]);
    }
  });

  it('stays until a reload when the browser refuses to store it', async () => {
    const refuse = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse);
    try {
      await openWindow();
      type(NOTE, 'Tell people.');
      press('Close');
      fireEvent.click(opener());
      await heading(A.text);
      expect(box(NOTE).value).toBe('Tell people.');
      press('Save and next');
      await heading(B.text);
      expect(saves[0]!.body).toMatchObject({ note: 'Tell people.' });
    } finally {
      for (const spy of [set, get, remove]) spy.mockRestore();
    }
  });
});

/** Which of the two shows is up to the width (questions.css; e2e/dkt306-window-drafts.spec.ts). */
describe('the menu of a narrow window', () => {
  const menu = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Go to' });
  const lines = () => [...menu().options].map((option) => option.textContent);

  it('has every question with its number and word, and opens any of them', async () => {
    await openWindow();
    expect(lines()).toEqual([
      `1. ${A.text}`,
      `2. ${B.text}`,
      `3. ${C.text}`,
      `4. ${D.text}`,
      'Your answers',
    ]);
    expect(menu().value).toBe(A.id);
    press('Skip for now');
    await heading(B.text);
    press('Save and next');
    await heading(C.text);
    expect(lines().slice(0, 2)).toEqual([`1. ${A.text} (Skipped)`, `2. ${B.text} (Answered)`]);

    // A pointer or touch choice goes to the question, like every other step.
    fireEvent.pointerDown(menu());
    fireEvent.change(menu(), { target: { value: D.id } });
    expect(document.activeElement).toBe(await heading(D.text));
    fireEvent.change(menu(), { target: { value: '' } });
    expect(document.activeElement).toBe(await heading('Your answers so far'));
  });

  it('keeps the focus while the arrow keys go through it', async () => {
    await openWindow();
    menu().focus();
    fireEvent.keyDown(menu(), { key: 'ArrowDown' });
    fireEvent.change(menu(), { target: { value: B.id } });
    await heading(B.text);
    expect(document.activeElement).toBe(menu());
    expect(screen.getByRole('status').textContent).toBe('Question 2 of 4');
    fireEvent.keyDown(menu(), { key: 'ArrowDown' });
    fireEvent.change(menu(), { target: { value: C.id } });
    expect(document.activeElement).toBe(menu());
    // Any other step goes to the question again.
    press('Skip for now');
    expect(document.activeElement).toBe(await heading(A.text));
  });
});
