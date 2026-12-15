// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatThread } from './ChatView';

const api = vi.hoisted(() => ({
  suggestions: vi.fn(),
  status: vi.fn(),
  send: vi.fn(),
  markRead: vi.fn(),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.mentions': api.suggestions,
    'chats.status': api.status,
    'chats.send': api.send,
    'chats.markRead': api.markRead,
  },
}));

const chat = {
  id: 'ch_e_TST-1',
  project_key: 'TST',
  scope: 'epic' as const,
  item_id: 'TST-1',
  role: 'planner',
  agent: 'codex',
  model: null,
  agent_session_id: null,
  session_agent: null,
  status: 'idle',
  totals_json: '{}',
  version: 1,
  created_at: '',
  updated_at: '',
};
const read = { chat, messages: [], cards: [], cards_next_after: null, next_before: null };

beforeEach(() => {
  vi.clearAllMocks();
  api.suggestions.mockResolvedValue({
    code_folder: true,
    files: [{ kind: 'file', id: 'docs/UI_SPEC.md', label: 'UI_SPEC.md', description: 'docs' }],
    tickets: [{ kind: 'ticket', id: 'TST-2', label: 'TST-2', description: 'A ticket' }],
    documents: [{ kind: 'document', id: 'dv_abc', label: 'spec.md', description: 'TST-1' }],
  });
  api.status.mockResolvedValue({ chat, unread_count: 0, runner: null, default_agent: null });
  api.markRead.mockResolvedValue({ chat });
});
afterEach(cleanup);

function show() {
  return render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatThread read={read} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

it('opens the grouped mention list with @, filters, and chooses by keyboard', async () => {
  show();
  const input = screen.getByRole('textbox', { name: 'Message the planner' });
  fireEvent.change(input, { target: { value: '@' } });
  const list = await screen.findByRole('listbox', { name: 'Files, tickets and documents' });
  await waitFor(() => {
    for (const name of ['Files', 'Tickets', 'Documents'])
      expect(within(list).getByRole('group', { name })).toBeTruthy();
  });
  await waitFor(() => expect(input.getAttribute('aria-activedescendant')).toBeTruthy());
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect((input as HTMLTextAreaElement).value).toContain('TST-2');
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('the Mention button opens the list and a chosen reference is sent without contents', async () => {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Mention' }));
  await screen.findByRole('listbox', { name: 'Files, tickets and documents' });
  fireEvent.click(await screen.findByRole('option', { name: /TST-2/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(api.send.mock.calls[0]?.[0]?.body.mentions).toEqual([{ kind: 'ticket', id: 'TST-2' }]);
  expect(JSON.stringify(api.send.mock.calls[0]?.[0])).not.toContain('A ticket');
});

it('filters, reports no match, closes with Escape and chooses with Tab', async () => {
  show();
  const input = screen.getByRole('textbox', { name: 'Message the planner' });
  fireEvent.change(input, { target: { value: '@TST-2' } });
  await screen.findByRole('option', { name: /TST-2/ });
  expect(screen.queryByRole('group', { name: 'Files' })).toBeNull();
  fireEvent.change(input, { target: { value: '@nonesuch' } });
  expect(await screen.findByText(/Nothing matches/)).toBeTruthy();
  fireEvent.keyDown(input, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  fireEvent.change(input, { target: { value: '@' } });
  await screen.findByRole('option', { name: /UI_SPEC.md/ });
  fireEvent.keyDown(input, { key: 'Tab' });
  expect((input as HTMLTextAreaElement).value).toContain('@docs/UI_SPEC.md');
});

it('explains the missing code folder while keeping Tickets and Documents available', async () => {
  api.suggestions.mockResolvedValueOnce({
    code_folder: false,
    files: [],
    tickets: [{ kind: 'ticket', id: 'TST-2', label: 'TST-2', description: 'A ticket' }],
    documents: [{ kind: 'document', id: 'dv_abc', label: 'spec.md', description: 'TST-1' }],
  });
  show();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the planner' }), {
    target: { value: '@' },
  });
  await screen.findByRole('listbox');
  expect(screen.queryByRole('group', { name: 'Files' })).toBeNull();
  expect(await screen.findByText(/code folder/i)).toBeTruthy();
});
