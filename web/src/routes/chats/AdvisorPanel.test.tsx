// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { AdvisorPanel } from './AdvisorPanel';

const api = vi.hoisted(() => ({
  advisor: vi.fn(),
  messages: vi.fn(),
  status: vi.fn(),
  markRead: vi.fn(),
}));

vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.advisor': api.advisor,
    'chats.messages': api.messages,
    'chats.status': api.status,
    'chats.markRead': api.markRead,
  },
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
HTMLElement.prototype.scrollIntoView = vi.fn();

const chat = {
  id: 'ch_a_RCP',
  project_key: 'RCP',
  scope: 'advisor',
  item_id: null,
  role: 'advisor',
  agent: null,
  model: null,
  agent_session_id: null,
  session_agent: null,
  status: 'idle',
  totals_json: '{}',
  version: 1,
  created_at: '',
  updated_at: '',
};
const message = (id: string, body: string) => ({
  id,
  chat_id: chat.id,
  author: 'owner',
  kind: 'text',
  body,
  turn_id: null,
  ref_json: null,
  created_at: '2026-12-15T00:00:00Z',
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('hides the earlier button after a linked Advisor message loads the final page', async () => {
  api.advisor.mockResolvedValue({
    chat,
    messages: [message('cm_latest', 'Latest message')],
    next_before: 'cm_latest',
    cards: [],
    cards_next_after: null,
  });
  api.messages.mockResolvedValue({
    messages: [message('cm_target', 'Older linked message')],
    next_before: null,
    cards: [],
    cards_next_after: null,
  });
  api.status.mockResolvedValue({ chat, unread_count: 0, runner: null, default_agent: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <AdvisorPanel projectKey="RCP" focusMessageId="cm_target" onClose={() => undefined} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  const advisor = screen.getByRole('complementary', { name: 'Advisor · RCP' });
  await waitFor(() => expect(api.messages).toHaveBeenCalledTimes(1));
  expect(await within(advisor).findByText('Older linked message')).toBeTruthy();
  expect(within(advisor).queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
});
