// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpicHeadline, ItemDetailResponse } from '@docket/shared';
import { EPIC_HEADLINE_WORDS } from '../../../../server/src/domain/headline-words';
import { queryKeys } from '../../lib/api';
import type * as openQuestions from '../questions/openQuestions';
import { EpicHeader } from './EpicHeader';

const mocks = vi.hoisted(() => ({
  successors: vi.fn(),
  set: vi.fn(),
  answer: vi.fn(),
  open: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'questionSuccessors.list': mocks.successors,
    'questions.set': mocks.set,
    'items.answer': mocks.answer,
  },
}));
vi.mock('../questions/openQuestions', async (original) => ({
  ...(await original<typeof openQuestions>()),
  openQuestionWindow: mocks.open,
}));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.resetAllMocks();
});

const records = [
  { id: 'LAB-61', title: 'Harbor export', done: 2, total: 7, date: 'Jan 19' },
  { id: 'LAB-84', title: 'Hill inventory', done: 4, total: 9, date: 'Feb 23' },
] as const;

function detail(record: (typeof records)[number], headline: EpicHeadline): ItemDetailResponse {
  return {
    item: {
      id: record.id,
      project: 'LAB',
      type: 'Epic',
      title: record.title,
      status: 'progress',
      priority: 2,
      version: 4,
      archived: false,
      open_question: null,
      workflow_state: { flags: { pinned: false } },
      checklist: { work: [], checks: [], human_review: [] },
      links: { blocked_by: [], blocks: [], relates: [] },
      labels: [],
      runs: [],
    },
    children: Array.from({ length: record.total }, (_, index) => ({
      id: `LAB-${100 + index}`,
      status: index < record.done ? 'done' : 'ready',
    })),
    activity: [],
    headline,
  } as unknown as ItemDetailResponse;
}

function show(record: (typeof records)[number], headline: EpicHeadline) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id={record.id} data={detail(record, headline)} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.getByText(headline.text).closest('[data-section="epic-header"]')!;
}

it('shows two distinct record sets for every state without repeating old status facts', () => {
  for (const [state, words] of Object.entries(EPIC_HEADLINE_WORDS)) {
    for (const record of records) {
      const headline: EpicHeadline = {
        state: state as EpicHeadline['state'],
        verdict: words.verdict,
        verdict_word: words.verdict_word,
        text: `${record.title}: ${record.done} of ${record.total} tasks reached ${state}.`,
        detail: `Checked ${record.date} for ${record.id}.`,
        owner_rows: [],
        counts: { later: 0, problems: 0, waiting_epics: 0 },
      };
      const header = show(record, headline);
      expect(header.textContent).toContain(record.id);
      expect(header.textContent).toContain(record.title);
      expect(header.textContent).toContain(`${record.done} of ${record.total} tickets done`);
      expect(header.textContent).toContain(headline.text);
      expect(header.textContent).toContain(headline.detail);
      expect(header.textContent).toContain(words.verdict_word);
      expect(header.textContent).not.toContain('Open blockers:');
      expect(header.textContent).not.toContain('next:');
      cleanup();
    }
  }
});

it('fills the ticket meter only for work that is done', () => {
  const record = records[0];
  const header = show(record, {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'The harbor export is underway.',
    detail: '',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  expect(header.querySelectorAll('.pbar i')).toHaveLength(1);
  expect(header.querySelector('.pbar .sb-done')?.getAttribute('style')).toContain('28.571');
});

it('does not repeat the owner planning step below its headline', () => {
  const record = records[0];
  const data = detail(record, {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'The plan needs approval.',
    detail: '',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  data.item.status = 'planning';
  data.item.workflow_state = {
    ...data.item.workflow_state!,
    next_owner: 'owner',
  } as ItemDetailResponse['item']['workflow_state'];
  data.epic_planning = {
    steps: [
      { key: 'technical_plan', state: 'current', reason: 'Approve the current planning set.' },
    ],
  } as ItemDetailResponse['epic_planning'];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText('The plan needs approval.')).toBeTruthy();
  expect(screen.queryByText('Owner: Approve the current planning set.')).toBeNull();
});

it('names a held Planning child and how its owner releases it', () => {
  const record = records[0];
  const data = detail(record, {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'The plan is ready.',
    detail: '',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  data.item.status = 'planning';
  data.item.workflow_state = {
    ...data.item.workflow_state!,
    next_action:
      'Owner: LAB-101 is held in Planning by the owner. Open LAB-101 and use Clear pin, then move LAB-61 to Ready.',
  } as ItemDetailResponse['item']['workflow_state'];
  data.children[0]!.status = 'planning';
  data.children[0]!.workflow_state = {
    flags: { pinned: true },
  } as (typeof data.children)[number]['workflow_state'];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText(/LAB-101 is held in Planning by the owner/)).toBeTruthy();
});

it('keeps the known ID and title with skeleton lines while loading', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id="LAB-61" cachedTitle="Harbor export" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByRole('heading', { name: 'Harbor export' })).toBeTruthy();
  await waitFor(() => expect(screen.getAllByRole('status').length).toBeGreaterThan(0));
  expect(screen.queryByText('Nothing for you right now.')).toBeNull();
});

it('shows one connection strip with stale facts and no loading placeholders', () => {
  const record = records[0];
  const data = detail(record, {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'The harbor export is underway.',
    detail: '',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} loadError onRetry={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const header = document.querySelector('[data-section="epic-header"]')!;
  expect(header.textContent).toContain(record.title);
  expect(header.textContent).toContain('2 of 7 tickets done');
  expect(header.textContent).toContain('No connection');
  expect(header.textContent).toContain("Couldn't load this epic.");
  expect(header.textContent).toContain('Docket isn’t answering. What you see below may be old.');
  expect(header.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(header.querySelector('[data-skeleton]')).toBeNull();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

it('shows a single connection strip when no epic data arrived', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id="LAB-84" cachedTitle="Hill inventory" loadError onRetry={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const header = document.querySelector('[data-section="epic-header"]')!;
  expect(header.textContent).toContain('Hill inventory');
  expect(header.textContent).toContain('No connection');
  expect(header.textContent).not.toContain('What you see below may be old.');
  expect(header.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(header.querySelector('[data-skeleton]')).toBeNull();
});

it('keeps Archive in the canceled epic menu', async () => {
  const record = records[1];
  const data = detail(record, {
    state: 'canceled',
    verdict: 'done',
    verdict_word: 'Done',
    text: 'The hill inventory was canceled.',
    detail: '',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  data.item.status = 'canceled';
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
  expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: /Cancel item/ })).toBeNull();
});

it('lets the rows own the actions in many and ticket-question states', () => {
  for (const state of ['many', 'tq'] as const) {
    const record = records[0];
    const headline: EpicHeadline = {
      state,
      verdict: 'needs_you',
      verdict_word: 'Needs you',
      text: 'Three harbor tasks need you.',
      detail: '',
      action: { label: 'Open task', href: '/items/LAB-61', primary: true },
      owner_rows: [
        {
          target: 'LAB-71',
          text: 'Choose the pier access window.',
          action: { label: 'Answer', href: '/items/LAB-71' },
          tickets: 1,
        },
      ],
      counts: { later: 0, problems: 0, waiting_epics: 0 },
    };
    show(record, headline);
    expect(screen.queryByRole('link', { name: 'Open task' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Answer' })).toBeTruthy();
    cleanup();
  }
});

it('opens the server-selected ticket question without rewriting the headline', async () => {
  mocks.successors.mockResolvedValue({
    status: 'lost',
    candidates: [{ handle: 'a' }],
    note: null,
  });
  const record = records[0];
  const data = detail(record, {
    state: 'pick',
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: EPIC_HEADLINE_WORDS.pick.text,
    detail: 'You answered on Jan 19. 1 other agent is on this epic now.',
    action: { label: 'Choose', href: '/items/LAB-101', primary: true },
    owner_rows: [],
    counts: { later: 1, problems: 0, waiting_epics: 0 },
  });
  data.answer_pick = { question_id: 'q-61', item_id: 'LAB-101' };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(document.querySelector('[data-epic-sentence]')?.textContent).toBe(
    EPIC_HEADLINE_WORDS.pick.text,
  );
  expect(
    screen.getByText('You answered on Jan 19. 1 other agent is on this epic now.'),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Choose' })).toBeTruthy();
  await waitFor(() => expect(mocks.successors).toHaveBeenCalledWith({ params: { id: 'q-61' } }));
  expect(screen.getByText('1 thing for you later')).toBeTruthy();
});

it('keeps an older server response quiet when it has no answer choice pointer', async () => {
  mocks.successors.mockResolvedValue({ status: 'lost', candidates: [{ handle: 'a' }] });
  const record = records[1];
  const data = detail(record, {
    state: 'building',
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Building the hill inventory.',
    detail: '',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  data.answer_unread = true;
  data.latest_answer = { question_id: 'q-84', question: 'Which batch?', answer: 'Batch 5.' };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText('Building the hill inventory.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Choose' })).toBeNull();
  expect(mocks.successors).not.toHaveBeenCalled();
});

it.each(['done', 'projpause'] as const)('does not put a choice over %s', async (state) => {
  mocks.successors.mockResolvedValue({ status: 'lost', candidates: [{ handle: 'a' }] });
  const record = records[0];
  const data = detail(record, {
    state,
    verdict: state === 'done' ? 'done' : 'needs_you',
    verdict_word: state === 'done' ? 'Done' : 'Needs you',
    text: `Server says ${state}.`,
    detail: 'Server detail.',
    owner_rows: [],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  data.answer_pick = { question_id: 'q-61', item_id: 'LAB-101' };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(screen.getByText(`Server says ${state}.`)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Choose' })).toBeNull();
  expect(mocks.successors).not.toHaveBeenCalled();
});

it('returns focus to a row action after its answer window closes', async () => {
  const record = records[0];
  const data = detail(record, {
    state: 'tq',
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'The harbor needs an answer.',
    detail: '',
    action: { label: 'Answer', href: `/items/${record.id}`, primary: true },
    owner_rows: [
      {
        target: record.id,
        text: 'Choose the loading window.',
        action: { label: 'Answer', href: `/items/${record.id}` },
        tickets: 1,
      },
    ],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  data.item.open_question = {
    id: 'q-61',
    text: 'Which loading window?',
    asked_at: '2026-01-19T12:00:00.000Z',
    answer: null,
  } as ItemDetailResponse['item']['open_question'];
  data.question_form = null;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const action = screen.getByRole('button', { name: 'Answer' });
  await userEvent.click(action);
  expect(screen.getByRole('dialog')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(document.activeElement).toBe(action));
});

it('the answer button shows that the questions are read, and hands over to the questions window', async () => {
  const record = records[0];
  const data = detail(record, {
    state: 'tq',
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'The harbor needs an answer.',
    detail: '',
    action: undefined,
    owner_rows: [
      {
        target: record.id,
        text: 'Choose the loading window.',
        action: { label: 'Answer', href: `/items/${record.id}` },
        tickets: 1,
      },
    ],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  } as EpicHeadline);
  data.item.open_question = {
    id: 'q-61',
    text: 'Which loading window?',
    asked_at: '2026-01-19T12:00:00.000Z',
    answer: null,
  } as ItemDetailResponse['item']['open_question'];
  const set = { can: { several: true }, questions: [{ id: 'q-61' }, { id: 'q-62' }] };
  let answer = (_: unknown) => {};
  mocks.set.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <EpicHeader id={record.id} data={data} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const action = screen.getByRole('button', { name: 'Answer' });
  await userEvent.click(action);
  await userEvent.click(action);
  expect(action.getAttribute('aria-disabled')).toBe('true');
  await act(async () => answer({ set }));
  expect(mocks.set).toHaveBeenCalledTimes(1);
  expect(mocks.open).toHaveBeenCalledExactlyOnceWith(set, 'q-61');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(action.getAttribute('aria-disabled')).toBe('false');
  // The window has the focus; the header doesn't take it back.
  (document.activeElement as HTMLElement).blur();
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(document.activeElement).toBe(document.body);
  // Pressing it again opens the window again.
  mocks.set.mockResolvedValue({ set });
  await userEvent.click(action);
  await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
});

/** DKT-667: the header shows the epic's next question in the same dialog, and gives it no key. */
describe('the question changes while its dialog is open', () => {
  const record = records[0];
  const asking = (id: string, text: string) => {
    const data = detail(record, {
      state: 'tq',
      verdict: 'needs_you',
      verdict_word: 'Needs you',
      text: 'The harbor needs an answer.',
      detail: '',
      action: undefined,
      owner_rows: [
        {
          target: record.id,
          text: 'Choose the loading window.',
          action: { label: 'Answer', href: `/items/${record.id}` },
          tickets: 1,
        },
      ],
      counts: { later: 0, problems: 0, waiting_epics: 0 },
    } as EpicHeadline);
    data.item.open_question = {
      id,
      text,
      asked_at: '2026-01-19T12:00:00.000Z',
      answer: null,
    } as ItemDetailResponse['item']['open_question'];
    data.question_form = {
      context: 'Synthetic harbor context.',
      why_it_matters: 'It decides the loading plan.',
      options: [
        { label: `Yes to ${id}`, description: 'Do it.', consequences: 'Done.', recommended: true },
        { label: `No to ${id}`, description: 'Leave it.', consequences: 'Nothing changes.' },
      ],
      recommendation_reason: 'It is ready.',
      details: null,
    };
    return data;
  };
  const FIRST = asking('q-61', 'Which loading window?');
  const SECOND = asking('q-62', 'May the harbor close early?');
  /** What Docket answers for the epic; the page reads it again after an answer. */
  let now: ItemDetailResponse;
  function Page() {
    const { data } = useQuery({ queryKey: queryKeys.item(record.id), queryFn: () => now });
    // Another part of the page, which takes longer to read again.
    useQuery({
      queryKey: queryKeys.bootstrap(),
      queryFn: () => new Promise((resolve) => setTimeout(() => resolve(1), 60)),
    });
    return data ? (
      <>
        <output>{data.item.open_question?.id}</output>
        <EpicHeader id={record.id} data={data} />
      </>
    ) : null;
  }
  let client: QueryClient;
  const start = async () => {
    now = FIRST;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Page />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    await screen.findByRole('dialog', { name: 'Which loading window?' });
  };
  const ask = async (next: ItemDetailResponse) => {
    now = next;
    void client.invalidateQueries({ queryKey: queryKeys.item(record.id) });
    await screen.findByText(next.item.open_question!.id);
  };
  const note = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /Add a note/ });
  /** Docket's read with several questions off: both questions are open, at version 1. */
  const off = () => ({
    set: {
      item_id: record.id,
      can: { several: false, later: false, discuss: false },
      questions: ['q-61', 'q-62'].map((id) => ({
        id,
        version: 1,
        item_id: record.id,
        state: 'needed',
        reach: 'epic',
        replaces: null,
        answer: null,
        closed: null,
        agreed: [],
        can: {
          answer: true,
          answer_refusal: null,
          only_epic: false,
          recommendation: true,
          later: false,
          discuss: false,
        },
      })),
    },
  });

  it('shows nothing until the new one is read, then starts it with its own text', async () => {
    mocks.set.mockResolvedValue(off());
    mocks.answer.mockResolvedValue({ mutation_id: 'mut_2' });
    await start();
    await userEvent.click(screen.getByRole('radio', { name: /^No to q-61/ }));
    await userEvent.type(note(), 'Only on Mondays.');

    let read = () => {};
    mocks.set.mockReturnValue(
      new Promise((resolve) => {
        read = () => resolve(off());
      }),
    );
    await ask(SECOND);
    // Between the two there is nothing to send, also with the keyboard.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(mocks.answer).not.toHaveBeenCalled();

    await act(async () => read());
    const dialog = await screen.findByRole('dialog', { name: 'May the harbor close early?' });
    expect(note().value).toBe('');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Yes to q-62/ }).checked).toBe(
      true,
    );
    expect(screen.queryByRole('radio', { name: /q-61/ })).toBeNull();
    // The focus is in the dialog, and a key meant for the old question sends nothing.
    expect(dialog.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard('{Enter} {Control>}{Enter}{/Control}');
    expect(mocks.answer).not.toHaveBeenCalled();

    await userEvent.type(note(), 'Not in June.');
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.answer.mock.calls.map(([call]) => call.body)).toEqual([
      { question_id: 'q-62', expected_version: 1, option: 'Yes to q-62', note: 'Not in June.' },
    ]);

    // The old text is still with its own question.
    await ask(FIRST);
    mocks.set.mockResolvedValue(off());
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await screen.findByRole('dialog', { name: 'Which loading window?' });
    expect(note().value).toBe('Only on Mondays.');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^No to q-61/ }).checked).toBe(true);
  });

  it('an answer that fails after the change stays with its question', async () => {
    mocks.set.mockResolvedValue(off());
    let fail = () => {};
    mocks.answer.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = () => reject(new Error('No connection.'));
      }),
    );
    await start();
    await userEvent.type(note(), 'Only on Mondays.');
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await ask(SECOND);
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => fail());
    await screen.findByRole('dialog', { name: 'May the harbor close early?' });
    expect(note().value).toBe('');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await ask(FIRST);
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await screen.findByRole('dialog', { name: 'Which loading window?' });
    expect(note().value).toBe('Only on Mondays.');
    expect(mocks.answer).toHaveBeenCalledTimes(1);
  });

  it('an answer saved after closing leaves the next question open', async () => {
    mocks.set.mockResolvedValue(off());
    let save = () => {};
    mocks.answer.mockReturnValueOnce(
      new Promise((resolve) => {
        save = () => resolve({ mutation_id: 'mut_3' });
      }),
    );
    await start();
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await ask(SECOND);
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await screen.findByRole('dialog', { name: 'May the harbor close early?' });
    await userEvent.type(note(), 'Not in June.');
    save();
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(screen.getByRole('dialog', { name: 'May the harbor close early?' })).toBeTruthy();
    expect(note().value).toBe('Not in June.');
  });

  it('an answer closes the dialog before the next question is there, and opens nothing', async () => {
    mocks.set.mockResolvedValueOnce(off());
    mocks.answer.mockImplementation(async () => {
      now = SECOND;
      return { mutation_id: 'mut_1' };
    });
    await start();
    mocks.set.mockResolvedValue({
      set: {
        item_id: record.id,
        can: { several: true },
        questions: [{ id: 'q-62' }, { id: 'q-63' }],
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(mocks.answer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(document.body);
  });
});

/** DKT-659: the epic's questions are one entry, and every place opens the same window. */
describe('one entry for the questions of the epic', () => {
  const entryHeadline = (label: string): EpicHeadline => ({
    state: 'many',
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: '5 things need you.',
    detail: '',
    action: { label: 'Open task', href: '/items/LAB-71', primary: true },
    owner_rows: [
      {
        target: 'LAB-71',
        text: 'Check the pier export: 2 things to check',
        action: { label: 'Open review', href: '/review/LAB-71' },
        tickets: 1,
      },
      {
        target: 'LAB-72',
        text: 'Accept the open point.',
        action: { label: 'Review', href: '/items/LAB-72?tab=details' },
        tickets: 1,
      },
      {
        target: 'LAB-73',
        text: 'Approve the go-ahead.',
        action: { label: 'View ticket', href: '/items/LAB-73' },
        tickets: 1,
      },
      {
        target: 'LAB-61',
        text: '3 questions left, 1 answered',
        action: { label: label, href: '/items/LAB-61' },
        tickets: 1,
      },
    ],
    counts: { later: 0, problems: 0, waiting_epics: 0 },
  });
  const withEntry = (headline: EpicHeadline) => {
    const data = detail(records[0], headline);
    data.questions = {
      group: {
        item_id: 'LAB-61',
        title: 'Harbor export',
        project: 'LAB',
        needed: [
          {
            id: 'q-61',
            item_id: 'LAB-61',
            text: 'Which harbor file goes first?',
            asked_by: 'codex',
            asked_at: '2026-12-01T10:00:00.000Z',
            kind: 'plain',
            reach: 'epic',
            needed_reason: null,
          },
        ],
        waiting: [],
        discussion: [],
        unsent: 1,
      },
      answers: [],
    };
    return data;
  };
  const mount = (data: ItemDetailResponse) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <EpicHeader id="LAB-61" data={data} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it('its row opens the questions window on the first question needed now, even when it is not among the first three', async () => {
    const set = { can: { several: true }, questions: [{ id: 'q-61' }, { id: 'q-62' }] };
    mocks.set.mockResolvedValue({ set });
    mount(withEntry(entryHeadline('Continue')));
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledExactlyOnceWith(set, 'q-61'));
    expect(mocks.set).toHaveBeenCalledWith(
      { params: { id: 'LAB-61' }, query: { open: 'q-61' } },
      expect.anything(),
    );
  });

  it('*Answer* for a ticket question opens the same window', async () => {
    const set = { can: { several: true }, questions: [{ id: 'q-71' }, { id: 'q-72' }] };
    mocks.set.mockResolvedValue({ set });
    const headline: EpicHeadline = {
      ...entryHeadline('Answer'),
      state: 'tq',
      text: '2 tickets need your answer.',
      action: { label: 'Answer', href: '/items/LAB-72', primary: true },
      owner_rows: [],
    };
    mount(withEntry(headline));
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledExactlyOnceWith(set, 'q-61'));
  });

  it('*Answer* opens the window on the first question needed now, not on the epic’s newest one that can wait', async () => {
    const set = { can: { several: true }, questions: [{ id: 'q-61' }, { id: 'q-63' }] };
    mocks.set.mockResolvedValue({ set });
    const data = withEntry({
      ...entryHeadline('Answer'),
      state: 'tq',
      text: 'It needs your answer.',
      action: { label: 'Answer', href: '/items/LAB-61', primary: true },
      owner_rows: [],
    });
    data.questions!.group!.unsent = 0;
    data.item.open_question = {
      id: 'q-63',
      text: 'Which paper sizes must the export fit?',
      asked_at: '2026-12-01T10:05:00.000Z',
      answer: null,
    } as ItemDetailResponse['item']['open_question'];
    mount(data);
    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(mocks.open).toHaveBeenCalledExactlyOnceWith(set, 'q-61'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with several questions off, the rows stay links', async () => {
    mount(detail(records[0], entryHeadline('Continue')));
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe(
      '/items/LAB-61',
    );
  });
});
