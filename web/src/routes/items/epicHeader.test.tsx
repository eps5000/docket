// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { EpicHeadline, ItemDetailResponse } from '@docket/shared';
import { EPIC_HEADLINE_WORDS } from '../../../../server/src/domain/headline-words';
import type * as openQuestions from '../questions/openQuestions';
import { EpicHeader } from './EpicHeader';

const mocks = vi.hoisted(() => ({ successors: vi.fn(), set: vi.fn(), open: vi.fn() }));
vi.mock('../../app/queryClient', () => ({
  apiClient: { 'questionSuccessors.list': mocks.successors, 'questions.set': mocks.set },
}));
vi.mock('../questions/openQuestions', async (original) => ({
  ...(await original<typeof openQuestions>()),
  openQuestionWindow: mocks.open,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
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
