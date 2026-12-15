// @vitest-environment jsdom
/**
 * The item page's question banners (DKT-659; UI_SPEC §6.3): the epic's one
 * entry with the same words and window as Needs you, and a successor for an
 * older answer no agent has yet while a newer question fills the banner.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type { ItemDetailResponse, QuestionGroup } from '@docket/shared';
import type * as openQuestions from '../questions/openQuestions';
import { QuestionBanner, QuestionEntryBanner } from './ItemBanners';

const mocks = vi.hoisted(() => ({ list: vi.fn(), set: vi.fn(), open: vi.fn() }));
vi.mock('../../app/queryClient', () => ({
  apiClient: { 'questionSuccessors.list': mocks.list, 'questions.set': mocks.set },
}));
vi.mock('../questions/openQuestions', async (original) => ({
  ...(await original<typeof openQuestions>()),
  openQuestionWindow: mocks.open,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const shown = (node: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

const line = (id: string, item: string, text: string) => ({
  id,
  item_id: item,
  text,
  asked_by: 'codex',
  asked_at: '2026-12-02T10:00:00.000Z',
  kind: 'plain' as const,
  reach: 'ticket' as const,
  needed_reason: null,
});
const group: QuestionGroup = {
  item_id: 'RCP-1',
  title: 'Meal planning MVP',
  project: 'RCP',
  needed: [
    line('q_1', 'RCP-17', 'Where does the week go after a reload?'),
    line('q_2', 'RCP-1', 'Who may change a shared plan?'),
  ],
  waiting: [],
  discussion: [],
  unsent: 1,
};

it('shows the entry of its epic in the words of Needs you, and opens the same window on its first question', async () => {
  const set = { can: { several: true }, questions: [{ id: 'q_1' }, { id: 'q_2' }] };
  mocks.set.mockResolvedValue({ set });
  shown(<QuestionEntryBanner group={group} itemId="RCP-17" />);
  const banner = document.querySelector('[data-banner="question-entry"]')!;
  expect(banner.textContent).toContain('2 questions left, 1 answered on RCP-1 Meal planning MVP');
  expect(banner.textContent).toContain('Where does the week go after a reload?');
  expect(banner.textContent).toContain('Who may change a shared plan?');
  expect(banner.textContent).toContain(
    'Your 1 answer is saved. The agent gets it together with the rest.',
  );
  expect(screen.getByRole('button', { name: 'Send these now' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Continue the questions on RCP-1' }));
  await waitFor(() => expect(mocks.open).toHaveBeenCalledExactlyOnceWith(set, 'q_1'));
  expect(mocks.set).toHaveBeenCalledWith(
    { params: { id: 'RCP-1' }, query: { open: 'q_1' } },
    expect.anything(),
  );
});

it('offers a successor for an older answer no agent has yet while a newer question fills the banner', async () => {
  mocks.list.mockResolvedValue({ status: 'lost', candidates: [], note: null, question: null });
  shown(
    <QuestionBanner
      itemId="RCP-17"
      question={
        {
          id: 'q_new',
          text: 'Which week comes first?',
          asked_at: '2026-12-02T11:00:00.000Z',
          answer: null,
        } as NonNullable<ItemDetailResponse['item']['open_question']>
      }
      agent="claude"
      unread
      hasLead={false}
      status={{
        question_id: 'q_old',
        answered_at: '2026-12-02T10:30:00.000Z',
        coordinator: null,
        relay_state: 'none',
        relay_attempt_count: 0,
        relay_acknowledged_at: null,
        delivered_at: null,
        read_by_agent_at: null,
      }}
      form={null}
      links={{ blocked_by: [], blocks: [], relates: [] } as never}
    />,
  );
  // Before DKT-659 the banner showed only the new question; nothing asked about q_old.
  await waitFor(() => expect(mocks.list).toHaveBeenCalledWith({ params: { id: 'q_old' } }));
});
