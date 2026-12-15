// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatThread } from './ChatView';

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.status': vi.fn().mockResolvedValue({
      chat: { id: 'ch_a_TST', status: 'idle', version: 1 },
      unread_count: 0,
      runner: null,
      default_agent: 'Codex',
    }),
  },
}));

afterEach(cleanup);

it('offers file attachment in the Advisor composer', async () => {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ChatThread
          read={{
            chat: {
              id: 'ch_a_TST',
              project_key: 'TST',
              scope: 'advisor',
              item_id: null,
              role: 'advisor',
              agent: 'Codex',
              model: null,
              agent_session_id: null,
              session_agent: null,
              status: 'idle',
              totals_json: '{}',
              version: 1,
              created_at: '',
              updated_at: '',
            },
            messages: [],
            cards: [],
            cards_next_after: null,
            next_before: null,
          }}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByRole('button', { name: 'Attach' })).toBeTruthy();
});
