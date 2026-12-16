// @vitest-environment jsdom
/**
 * DKT-656 (FR-008, FR-014, FR-018; epic DKT-306): a question that changes while
 * the owner reads it says so at once, in the questions window and in today's
 * single answer dialog, and an answer to the old one isn't accepted. Every
 * change arrives the way the page learns of it: a live change from Docket's
 * stream, then a read. The browser run with two windows and an agent is
 * e2e/dkt306-changed.spec.ts. DKT-658: a request Docket retired because what it
 * asked about changed says so the same way, with what changed (dkt658-retired.spec.ts).
 * All content is synthetic.
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  questionSetSchema,
  saveAnswerBody,
  type QuestionEntryItem,
  type QuestionForm,
  type QuestionSet,
} from '@docket/shared';
import { applyChange } from '../../app/useLiveStream';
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
      discuss: false,
    },
    ...more,
  }) satisfies QuestionEntryItem;
/** Answered, by the owner somewhere else: it can still be changed (DKT-668). */
const answered = (q: QuestionEntryItem, option = 'Everyone'): QuestionEntryItem => ({
  ...q,
  version: q.version + 1,
  state: 'answered',
  answer: {
    text: `Chose: ${option}`,
    choice: { option, recommended: option === 'Everyone', note: null },
    none: false,
    note: null,
    reach: 'epic',
    answered_at: '2026-12-14T10:05:00.000Z',
    given: false,
  },
});
const withdrawn = (
  q: QuestionEntryItem,
  by = 'codex',
  reason = 'Lists can no longer be shared.',
  replaced_by: string | null = null,
): QuestionEntryItem => ({
  ...q,
  state: 'closed',
  closed: { at: '2026-12-14T10:06:00.000Z', by, reason, replaced_by },
  can: { ...q.can, answer: false, answer_refusal: 'This question was withdrawn.' },
});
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
/** A asked again with a third choice: the agent changed it. */
const A2 = entry('q_a2', 'Who may change a shared list, and who takes over?', {
  replaces: A.id,
  form: {
    ...form,
    options: [
      ...form.options,
      {
        label: 'Ask the others',
        description: 'Everyone gets a message.',
        consequences: 'A list can be without an owner for a while.',
      },
    ],
  },
});
/** A replaced by A2, as Docket has it after the agent asked again. */
const replacedA = withdrawn(A, 'codex', `Asked again as: ${A2.text}`, A2.id);
/** A2 asked again in turn: A to A2 to A3. */
const A3 = entry('q_a3', 'Who may change a shared list, who takes over, and by when?', {
  replaces: A2.id,
  form: A2.form,
});
const replacedA2 = withdrawn(A2, 'codex', `Asked again as: ${A3.text}`, A3.id);

/** What Docket holds; the reads and saves below work on it. */
let stored: QuestionEntryItem[] = [];
let saves: { id: string; body: Record<string, unknown> }[] = [];
let oldSaves: Record<string, unknown>[] = [];
let reads = 0;
/** Answers the next requests instead of the store. */
let reply:
  ((url: string, init?: RequestInit, search?: string) => Promise<Response> | undefined) | null =
  null;
let client: QueryClient;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const refusal = (message: string) =>
  json({ error: { code: 'conflict', message, current: {} } }, 409);
/** Open questions and answers that wait, as `questionSet` lists them; `also`: with `open`. */
const openSet = (also?: string | null) =>
  setOf(...stored.filter((q) => (!q.answer && !q.closed) || q.id === also));

beforeEach(() => {
  stored = [A, B, C, D];
  saves = [];
  oldSaves = [];
  reads = 0;
  reply = null;
  sessionStorage.clear();
  toasts.reset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input), 'http://docket.test');
      const special = reply?.(url.pathname, init, url.search);
      if (special) return special;
      if (url.pathname === '/api/items/RCP-12/questions') {
        reads += 1;
        return json({ set: openSet(url.searchParams.get('open')) });
      }
      if (url.pathname === '/api/items/RCP-12/answer') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const now = stored.find((q) => q.id === body.question_id);
        // Docket refuses an older version, and a question withdrawn, asked again or answered since.
        if (body.expected_version !== undefined && now?.version !== body.expected_version)
          return refusal('This question changed while you read it. Your text is kept.');
        if (!now || now.closed || now.answer)
          return refusal('This question was withdrawn. Your text is kept.');
        oldSaves.push(body);
        return json({ mutation_id: 'mut_old', question: {} });
      }
      const id = /^\/api\/questions\/(\w+)\/answer$/.exec(url.pathname)?.[1];
      if (id) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        saveAnswerBody.parse(body);
        const now = stored.find((q) => q.id === id)!;
        // Docket refuses an answer to an older version, and to a withdrawn question.
        if (now.version !== body.expected_version || now.closed)
          return refusal('This question changed while you read it. Your text is kept.');
        saves.push({ id, body });
        stored = stored.map((q) => (q.id === id ? answered(q, String(body.option)) : q));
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

/** Docket's stream says a question of the epic changed, as it does for every question event. */
const docketSays = async (type = 'question.withdrawn') => {
  await act(async () => {
    applyChange(
      client,
      JSON.stringify({ seq: 1, type, objects: [{ kind: 'item', id: 'RCP-12' }], for_you: false }),
    );
    await Promise.resolve();
  });
};

function page(questions: QuestionEntryItem[] = [A]) {
  client = createAppQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {questions.map((question) => (
          <QuestionAnswer
            key={question.id}
            itemId="RCP-12"
            questionId={question.id}
            question={question.text}
            form={question.form}
            agent="codex"
            buttonLabel="Answer codex on RCP-12"
          />
        ))}
        <QuestionWindowHost />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const heading = (name: string) => screen.findByRole('heading', { level: 3, name });
const dialog = () => screen.getByRole('dialog');
const list = () => within(screen.getByRole('navigation', { name: 'Questions' }));
const listed = () =>
  list()
    .getAllByRole('button')
    .map((b) => b.textContent);
const NOTE = 'Add a note (optional)';
const box = (name = NOTE) => screen.getByRole<HTMLTextAreaElement>('textbox', { name });
const type = (value: string, name = NOTE) => fireEvent.change(box(name), { target: { value } });
const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name });
const picked = () =>
  screen.queryAllByRole<HTMLInputElement>('radio').filter((option) => option.checked);
const toastsSaid = () => toasts.snapshot().map((t) => t.message);
/** A request that waits until released. */
const hold = () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
};

async function openWindow() {
  page();
  fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
  await heading(A.text);
}

describe('the window, while the owner reads a question', () => {
  it('says who withdrew it and why, and offers the next one (FR-014)', async () => {
    await openWindow();
    stored = [withdrawn(A), B, C, D];
    await docketSays();
    expect(await screen.findByText('The agent withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain('Lists can no longer be shared.');
    expect(dialog().textContent).toContain('There is nothing to answer.');
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Save and next' })).toBeNull();
    expect(listed()[0]).toContain('Withdrawn');
    // The focus moves to the question as it is now, so the next key goes nowhere old.
    expect(document.activeElement).toBe(await heading(A.text));
    press('Next question');
    await heading(B.text);
  });

  it.each([
    ['the owner', 'owner', 'You dismissed this question'],
    ['Docket', 'Docket', 'Docket withdrew this question'],
    ['a coordinator', 'orca (coordinator)', 'The coordinator orca withdrew this question'],
    ['another agent', 'claude', 'claude withdrew this question'],
  ])('names who withdrew it when it was %s', async (_, by, words) => {
    await openWindow();
    stored = [withdrawn(A, by), B, C, D];
    await docketSays();
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it('shows what the owner wrote when it is withdrawn while they write', async () => {
    await openWindow();
    type('Tell people by email too.');
    stored = [withdrawn(A), B, C, D];
    await docketSays();
    await screen.findByText('The agent withdrew this question');
    expect(dialog().textContent).toContain('What you wrote: Tell people by email too.');
  });

  it('shows the new question at once when the agent replaces it: the note stays, the choice doesn’t', async () => {
    await openWindow();
    fireEvent.click(radio(/^Only the maker/));
    type('Tell people by email too.');
    stored = [replacedA, A2, B, C, D];
    await docketSays('question.asked');
    await heading(A2.text);
    expect(dialog().textContent).toContain(
      'The agent changed this question while you were reading',
    );
    expect(box().value).toBe('Tell people by email too.');
    expect(picked()).toEqual([]);
    expect(screen.getAllByRole('radio')).toHaveLength(4);
    // In the old one's place: nothing moves under the owner.
    expect(listed()[0]).toContain(A2.text);
    expect(listed().some((text) => text?.includes(A.text))).toBe(false);
    expect(dialog().textContent).toContain('Question 1 of 4');
    // The answer goes to the new question, with the version read.
    fireEvent.click(radio(/^Ask the others/));
    press('Save and next');
    await heading(B.text);
    expect(saves).toEqual([
      {
        id: A2.id,
        body: { expected_version: 1, option: 'Ask the others', note: 'Tell people by email too.' },
      },
    ]);
  });

  it('shows the newest question at once when it was asked again twice: A to A2 to A3', async () => {
    await openWindow();
    fireEvent.click(radio(/^Only the maker/));
    type('Tell people by email.');
    stored = [replacedA, replacedA2, A3, B, C, D];
    await docketSays('question.asked');
    await heading(A3.text);
    expect(dialog().textContent).toContain(
      'The agent changed this question while you were reading',
    );
    expect(box().value).toBe('Tell people by email.');
    expect(picked()).toEqual([]);
    expect(listed()[0]).toContain(A3.text);
    expect(listed().some((text) => text?.includes(A.text) || text?.includes(A2.text))).toBe(false);
    expect(listed()).toHaveLength(5);
    fireEvent.click(radio(/^Ask the others/));
    press('Save and next');
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]!.id).toBe(A3.id);
  });

  it('never brings back the first question from a late read, after it was asked again twice', async () => {
    await openWindow();
    const { held, release } = hold();
    let first = true;
    reply = (url) => {
      if (!url.endsWith('/questions') || !first) return undefined;
      first = false;
      const before = openSet(A.id);
      return held.then(() => json({ set: before }));
    };
    await docketSays();
    stored = [replacedA, replacedA2, A3, B, C, D];
    await docketSays('question.asked');
    await heading(A3.text);
    release();
    await act(async () => {
      await held;
    });
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A3.text);
    expect(listed().some((text) => text?.includes(A.text))).toBe(false);
    expect(listed()).toHaveLength(5);
  });

  it('says the question that replaced it was withdrawn, when the agent withdraws that one too', async () => {
    await openWindow();
    stored = [replacedA, A2, B, C, D];
    await docketSays('question.asked');
    await heading(A2.text);
    stored = [replacedA, withdrawn(A2, 'codex', 'Lists stay with their maker.'), B, C, D];
    await docketSays();
    expect(await screen.findByText('The agent withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain('Lists stay with their maker.');
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A2.text);
  });

  it('keeps the new question when an older read that still has the old one lands late', async () => {
    await openWindow();
    const { held, release } = hold();
    let first = true;
    reply = (url) => {
      if (!url.endsWith('/questions') || !first) return undefined;
      first = false;
      const before = openSet(A.id);
      return held.then(() => json({ set: before }));
    };
    await docketSays();
    stored = [replacedA, A2, B, C, D];
    await docketSays('question.asked');
    await heading(A2.text);
    release();
    await act(async () => {
      await held;
    });
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(1));
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A2.text);
    expect(listed().some((text) => text?.includes(A.text))).toBe(false);
    expect(listed()).toHaveLength(5);
  });

  it('shows an answer given in another window, with Change (FR-014)', async () => {
    await openWindow();
    stored = [answered(A, 'Only the maker'), B, C, D];
    await docketSays('question.answered');
    expect(
      await screen.findByText('This was answered somewhere else while this window was open'),
    ).toBeTruthy();
    expect(dialog().textContent).toContain('Your answer: Chose: Only the maker');
    expect(screen.getByRole('button', { name: 'Change my answer' })).toBeTruthy();
    expect(listed()[0]).toContain('Answered');
  });

  /** A answered by the owner here, and on screen again from the last page's list. */
  async function onAnsweredA() {
    await openWindow();
    fireEvent.click(radio(/^Only the maker/));
    press('Save and next');
    await heading(B.text);
    fireEvent.click(list().getAllByRole('button')[0]!);
    await heading(A.text);
    expect(dialog().textContent).toContain('Your answer: Chose: Only the maker');
  }

  it('shows the answer on screen as it is now when it is changed in another window, and says so', async () => {
    await onAnsweredA();
    stored = [answered(stored[0]!, 'Everyone'), B, C, D];
    await docketSays('question.answered');
    expect(await screen.findByText('This was answered in another window')).toBeTruthy();
    expect(dialog().textContent).toContain('Your answer: Chose: Everyone');
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A.text);
    // A change from here goes with the version now on screen.
    fireEvent.click(radio(/^Only the maker/));
    press('Change my answer');
    await waitFor(() => expect(saves).toHaveLength(2));
    expect(saves[1]!.body.expected_version).toBe(stored[0]!.version - 1);
  });

  it('keeps what the owner picked while the change was on its way, with the same notice', async () => {
    await onAnsweredA();
    const { held, release } = hold();
    reply = (url) => {
      if (!url.endsWith('/questions')) return undefined;
      reply = null;
      return held.then(() => json({ set: openSet(A.id) }));
    };
    stored = [answered(stored[0]!, 'Everyone'), B, C, D];
    await docketSays('question.answered');
    fireEvent.click(radio(/^Only the maker/));
    type('Keep it with the maker.');
    release();
    expect(await screen.findByText('This was answered in another window')).toBeTruthy();
    expect(dialog().textContent).toContain('What you picked and wrote is still here.');
    expect(radio(/^Only the maker/).checked).toBe(true);
    expect(box().value).toBe('Keep it with the maker.');
  });

  it('says an answer saved elsewhere unseen when it refuses the owner’s save, on the same step', async () => {
    await openWindow();
    type('Keep the plan.');
    // Answered in another window; the change wasn't read here.
    stored = [answered(A, 'Only the maker'), B, C, D];
    fireEvent.click(radio(/^Everyone/));
    press('Save and next');
    expect(
      await screen.findByText(
        'An answer was saved elsewhere after you opened this, so yours isn’t saved',
      ),
    ).toBeTruthy();
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A.text);
    expect(box().value).toBe('Keep the plan.');
    expect(saves).toEqual([]);
  });

  it('stays on the step when the read for it fails and the next read finds it answered elsewhere', async () => {
    await openWindow();
    stored = [answered(A, 'Only the maker'), B, C, D];
    reply = (url, _init, search) => {
      if (!url.endsWith('/questions') || !search?.includes('open=')) return undefined;
      reply = null;
      return Promise.reject(new TypeError('Failed to fetch'));
    };
    await docketSays('question.answered');
    expect(
      await screen.findByText('This was answered somewhere else while this window was open'),
    ).toBeTruthy();
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A.text);
  });

  it('doesn’t call the owner’s own save an answer from elsewhere when a read lands during it', async () => {
    await openWindow();
    const { held, release } = hold();
    reply = (url, init) => {
      if (!url.endsWith('/answer')) return undefined;
      reply = null;
      // Docket stores it at once; the reply is slow.
      stored = [answered(A), B, C, D];
      saves.push({ id: A.id, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return held.then(() => json({ mutation_id: 'mut_a', set: openSet(A.id) }));
    };
    press('Save and next');
    await docketSays('question.answered');
    await waitFor(() => expect(reads).toBeGreaterThan(0));
    release();
    await heading(B.text);
    expect(screen.queryByText(/answered somewhere else/)).toBeNull();
    expect(toastsSaid()).toContain('Answer saved.');
  });

  it('refuses a save against the old version while a change lands: the text stays, nothing shows as saved', async () => {
    await openWindow();
    fireEvent.click(radio(/^Only the maker/));
    type('Tell people.');
    const { held, release } = hold();
    reply = (url) => {
      if (!url.endsWith('/answer')) return undefined;
      reply = null;
      return held.then(() =>
        refusal('This question changed while you read it. Your text is kept.'),
      );
    };
    press('Save and next');
    // The agent replaces it while the save is on its way.
    stored = [replacedA, A2, B, C, D];
    release();
    await heading(A2.text);
    expect(box().value).toBe('Tell people.');
    expect(toastsSaid()).not.toContain('Answer saved.');
    expect(listed()[0]).not.toContain('Answered');
    expect(dialog().textContent).toContain('0 of 3 needed now answered');
    expect(saves).toEqual([]);
  });

  it('keeps what the owner types when another question changes meanwhile', async () => {
    await openWindow();
    const note = box();
    note.focus();
    type('Tell people.');
    stored = [A, B, withdrawn(C), D];
    await docketSays();
    await waitFor(() => expect(listed()[2]).toContain('Withdrawn'));
    expect(box().value).toBe('Tell people.');
    expect(document.activeElement).toBe(note);
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(A.text);
  });

  it('puts a question that joins at the end of the list without moving the owner (FR-008)', async () => {
    await openWindow();
    press('Skip for now');
    await heading(B.text);
    const note = box();
    note.focus();
    const E = entry('q_e', 'Can a list be printed?');
    stored = [A, B, C, D, E];
    await docketSays('question.asked');
    await waitFor(() => expect(listed()).toHaveLength(6));
    expect(listed()[3]).toContain(E.text);
    expect(listed()[4]).toContain(D.text);
    expect(document.activeElement).toBe(note);
    expect(document.querySelector('h3.qw-question')?.textContent).toBe(B.text);
    expect(dialog().textContent).toContain(
      'The agent added a question. It is at the end of the list.',
    );
    expect(dialog().textContent).toContain('Question 2 of 5');
  });

  it('says the next agent gets the answer when the one that asked has ended (FR-018)', async () => {
    await openWindow();
    stored = [{ ...A, asker_gone: true }, B, C, D];
    await docketSays('run.updated');
    expect(await screen.findByText('The agent that asked is no longer working')).toBeTruthy();
    expect(dialog().textContent).toContain('The next agent on RCP-12 gets your answer.');
  });

  it('drops a change that lands after the window closed', async () => {
    await openWindow();
    const { held, release } = hold();
    reply = (url) =>
      url.endsWith('/questions') ? held.then(() => json({ set: openSet() })) : undefined;
    stored = [withdrawn(A), B, C, D];
    await docketSays();
    press('Close');
    release();
    await act(async () => {
      await held;
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toastsSaid().some((said) => /wasn’t saved/.test(said ?? ''))).toBe(false);
  });
});

describe('today’s single answer dialog, while the owner reads its question (DKT-651)', () => {
  /** One question open: *Answer* opens the dialog, not the window. */
  async function openDialog() {
    stored = [A];
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
    return within(await screen.findByRole('dialog', { name: A.text }));
  }

  it('says who withdrew it and why, keeps what was written, and can’t send', async () => {
    const shown = await openDialog();
    type('Tell people.');
    stored = [withdrawn(A)];
    await docketSays();
    expect(await shown.findByText('The agent withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain('Lists can no longer be shared.');
    expect(dialog().textContent).toContain('What you wrote: Tell people.');
    expect(shown.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(shown.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
  });

  it('shows the new question at once when it is replaced: the note stays, the choice doesn’t', async () => {
    const shown = await openDialog();
    type('Tell people.');
    stored = [replacedA, A2];
    await docketSays('question.asked');
    expect(await screen.findByRole('dialog', { name: A2.text })).toBeTruthy();
    expect(dialog().textContent).toContain(
      'The agent changed this question while you were reading',
    );
    expect(box().value).toBe('Tell people.');
    expect(picked()).toEqual([]);
    fireEvent.click(radio(/^Ask the others/));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(oldSaves).toHaveLength(1));
    expect(oldSaves[0]).toEqual({
      question_id: A2.id,
      expected_version: 1,
      option: 'Ask the others',
      note: 'Tell people.',
    });
    expect(shown).toBeTruthy();
  });

  it('shows the newest question at once when it was asked again twice', async () => {
    const shown = await openDialog();
    type('Tell people.');
    stored = [replacedA, replacedA2, A3];
    await docketSays('question.asked');
    expect(await screen.findByRole('dialog', { name: A3.text })).toBeTruthy();
    expect(box().value).toBe('Tell people.');
    expect(picked()).toEqual([]);
    fireEvent.click(radio(/^Ask the others/));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(oldSaves).toHaveLength(1));
    expect(oldSaves[0]).toMatchObject({ question_id: A3.id, expected_version: 1 });
    expect(shown).toBeTruthy();
  });

  it('shows an answer given in another window, with Change', async () => {
    await openDialog();
    stored = [answered(A, 'Only the maker')];
    await docketSays('question.answered');
    expect(
      await screen.findByText('This was answered somewhere else while this window was open'),
    ).toBeTruthy();
    expect(dialog().textContent).toContain('Your answer: Chose: Only the maker');
    expect(within(dialog()).getByRole('button', { name: 'Change' })).toBeTruthy();
    expect(within(dialog()).queryByRole('button', { name: 'Send answer' })).toBeNull();
  });

  it('offers no Send while it couldn’t read its question; the text stays, and Try again reads it', async () => {
    stored = [A];
    let failing = true;
    reply = (url) =>
      url.endsWith('/questions') && failing
        ? Promise.reject(new TypeError('Failed to fetch'))
        : undefined;
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
    const shown = within(await screen.findByRole('dialog', { name: A.text }));
    expect(await shown.findByText('Couldn’t check this question with Docket')).toBeTruthy();
    expect(dialog().textContent).toContain('Check your connection and try again.');
    expect(dialog().textContent).not.toContain('older than Docket');
    expect(shown.queryByRole('button', { name: 'Send answer' })).toBeNull();
    type('Tell people.');
    failing = false;
    fireEvent.click(shown.getByRole('button', { name: 'Try again' }));
    expect(await shown.findByRole('button', { name: 'Send answer' })).toBeTruthy();
    expect(shown.queryByText('Couldn’t check this question with Docket')).toBeNull();
    expect(box().value).toBe('Tell people.');
    fireEvent.click(radio(/^Only the maker/));
    fireEvent.click(shown.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(oldSaves).toHaveLength(1));
    expect(oldSaves[0]).toMatchObject({ question_id: A.id, expected_version: A.version });
  });

  it('names the version it read when it sends', async () => {
    await openDialog();
    fireEvent.click(radio(/^Only the maker/));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(oldSaves).toHaveLength(1));
    expect(oldSaves[0]).toMatchObject({ question_id: A.id, expected_version: A.version });
  });

  it('saves with the version it read: an older one is refused, the text stays, nothing shows as saved', async () => {
    await openDialog();
    type('Tell people.');
    // Answered and taken back elsewhere: still open, at a later version, not streamed yet.
    stored = [{ ...A, version: 2 }];
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(toastsSaid().length).toBeGreaterThan(0));
    expect(oldSaves).toEqual([]);
    expect(screen.getByRole('dialog', { name: A.text })).toBeTruthy();
    expect(box().value).toBe('Tell people.');
    expect(toastsSaid().some((said) => /posted/.test(said ?? ''))).toBe(false);
  });

  it('is refused for a question withdrawn before the change came: the text stays, nothing shows as saved', async () => {
    await openDialog();
    type('Tell people.');
    // Withdrawn by Docket after the dialog read it, before any change was streamed.
    stored = [withdrawn(A)];
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(toastsSaid().length).toBeGreaterThan(0));
    expect(saves).toEqual([]);
    expect(oldSaves).toEqual([]);
    expect(screen.getByRole('dialog', { name: A.text })).toBeTruthy();
    // DKT-658: it reads the question again and says what happened; what was written stays.
    expect(await screen.findByText('The agent withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain('What you wrote: Tell people.');
    expect(toastsSaid().some((said) => /posted/.test(said ?? ''))).toBe(false);
  });

  it('says the next agent gets the answer when the one that asked has ended', async () => {
    await openDialog();
    stored = [{ ...A, asker_gone: true }];
    await docketSays('run.updated');
    expect(await screen.findByText('The agent that asked is no longer working')).toBeTruthy();
  });

  it('tells the owner in a toast when the page takes the withdrawn question away under it', async () => {
    const shown = await openDialog();
    expect(shown).toBeTruthy();
    stored = [withdrawn(A)];
    // The row with the question goes before the dialog's own read is back.
    cleanup();
    await waitFor(() =>
      expect(toastsSaid()).toContain(
        `The agent withdrew “${A.text}” while you were answering it: Lists can no longer be shared.`,
      ),
    );
  });

  it('says it in a toast too when the page takes the question away just after the dialog said it', async () => {
    await openDialog();
    stored = [withdrawn(A)];
    await docketSays();
    expect(await screen.findByText('The agent withdrew this question')).toBeTruthy();
    cleanup();
    expect(toastsSaid()).toContain(
      `The agent withdrew “${A.text}” while you were answering it: Lists can no longer be shared.`,
    );
  });
});

describe('a send that never ends while the page moves to the next question (DKT-667)', () => {
  it('lets Answer open the next question', async () => {
    stored = [A];
    reply = (url) => (url.endsWith('/answer') ? new Promise<Response>(() => undefined) : undefined);
    client = createAppQueryClient();
    const show = (question: QuestionEntryItem) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <QuestionAnswer
            itemId="RCP-12"
            questionId={question.id}
            question={question.text}
            form={question.form}
            agent="codex"
            buttonLabel="Answer codex on RCP-12"
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(show(A));
    press('Answer codex on RCP-12');
    await screen.findByRole('dialog', { name: A.text });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    // The page shows B; A's send never ends.
    stored = [B];
    view.rerender(show(B));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press('Answer codex on RCP-12');
    expect(await screen.findByRole('dialog', { name: B.text })).toBeTruthy();
  });

  it('lets a page that controls the dialog open the next question too, as an epic’s header does', async () => {
    stored = [A];
    reply = (url) => (url.endsWith('/answer') ? new Promise<Response>(() => undefined) : undefined);
    client = createAppQueryClient();
    function Header({ question }: { question: QuestionEntryItem }) {
      const [open, setOpen] = useState(false);
      const [openedAt, setOpenedAt] = useState(0);
      return (
        <>
          <button
            onClick={() => {
              setOpenedAt((n) => n + 1);
              setOpen(true);
            }}
          >
            Answer in the header
          </button>
          <QuestionAnswer
            itemId="RCP-12"
            questionId={question.id}
            question={question.text}
            form={question.form}
            agent="codex"
            buttonLabel="Answer"
            open={open}
            onOpenChange={setOpen}
            openedAt={openedAt}
          />
        </>
      );
    }
    const show = (question: QuestionEntryItem) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Header question={question} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(show(A));
    press('Answer in the header');
    await screen.findByRole('dialog', { name: A.text });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Send answer' }));
    stored = [B];
    view.rerender(show(B));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press('Answer in the header');
    expect(await screen.findByRole('dialog', { name: B.text })).toBeTruthy();
  });
});

describe('a request Docket retired because what it asked about changed (DKT-658)', () => {
  const REASON =
    'Since you were asked, the known gaps changed. They are now: 1) Which retry limit to use; 2) Whether the banner can be dismissed. The agent is told to ask again.';
  const retired = (q: QuestionEntryItem): QuestionEntryItem => ({
    ...withdrawn(q, 'Docket', REASON),
    can: {
      ...q.can,
      answer: false,
      answer_refusal: `Docket withdrew this request: ${REASON} Nothing was saved.`,
    },
  });

  it('the window says Docket withdrew it, with what changed, and offers the next one', async () => {
    await openWindow();
    stored = [retired(A), B, C, D];
    await docketSays();
    expect(await screen.findByText('Docket withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain(REASON);
    expect(dialog().textContent).toContain('There is nothing to answer.');
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Save and next' })).toBeNull();
    press('Next question');
    await heading(B.text);
  });

  it('the answer dialog says it too, keeps what was written and can’t send', async () => {
    stored = [A];
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
    const shown = within(await screen.findByRole('dialog', { name: A.text }));
    type('Approve them.');
    stored = [retired(A)];
    await docketSays();
    expect(await shown.findByText('Docket withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain(REASON);
    expect(dialog().textContent).toContain('What you wrote: Approve them.');
    expect(shown.queryByRole('button', { name: 'Send answer' })).toBeNull();
  });

  it('an answer sent before the page knew is refused; the dialog then says what changed, nothing shows as saved', async () => {
    stored = [A];
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
    const shown = within(await screen.findByRole('dialog', { name: A.text }));
    type('Approve them.');
    // Docket retired it after the dialog read it, before the change was streamed.
    stored = [retired(A)];
    reply = (url) =>
      url === '/api/items/RCP-12/answer'
        ? Promise.resolve(refusal(`Docket withdrew this request: ${REASON} Nothing was saved.`))
        : undefined;
    fireEvent.click(shown.getByRole('button', { name: 'Send answer' }));
    // The dialog reads the question again and says what happened, with what changed.
    expect(await shown.findByText('Docket withdrew this question')).toBeTruthy();
    expect(dialog().textContent).toContain(REASON);
    expect(dialog().textContent).toContain('What you wrote: Approve them.');
    expect(shown.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(oldSaves).toEqual([]);
    expect(toastsSaid().some((said) => /posted/.test(said ?? ''))).toBe(false);
  });

  it('a toast says it when the page takes the retired question away under the dialog', async () => {
    stored = [A];
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Answer codex on RCP-12' }));
    await screen.findByRole('dialog', { name: A.text });
    stored = [retired(A)];
    cleanup();
    await waitFor(() =>
      expect(toastsSaid()).toContain(
        `Docket withdrew “${A.text}” while you were answering it: ${REASON}`,
      ),
    );
  });
});
