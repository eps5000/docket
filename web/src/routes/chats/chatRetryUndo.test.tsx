// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatView } from './ChatView';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  status: vi.fn(),
  retry: vi.fn(),
  deleteMessage: vi.fn(),
  markRead: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.status': api.status,
    'chats.retry': api.retry,
    'chats.deleteMessage': api.deleteMessage,
    'chats.markRead': api.markRead,
  },
}));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const chat = {
  id: 'ch_e_TST-1',
  project_key: 'TST',
  scope: 'epic',
  item_id: 'TST-1',
  role: 'planner',
  agent: 'codex',
  model: null,
  agent_session_id: null,
  session_agent: null,
  status: 'interrupted',
  version: 3,
  created_at: '',
  updated_at: '',
};
const ownerMessage = {
  id: 'cm_owner',
  chat_id: chat.id,
  author: 'owner',
  turn_id: 'ct_waiting',
  kind: 'text',
  body: 'Take this back',
  ref_json: null,
  created_at: '2026-12-15T01:00:00Z',
  turn_state: 'queued',
};

function show(epicStatus = 'planning') {
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatView epicId="TST-1" epicStatus={epicStatus} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.read.mockResolvedValue({
    chat,
    messages: [],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: { ...chat, retry_turn_id: 'ct_interrupted' },
    unread_count: 0,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [{ name: 'codex', state: 'ready' }],
    },
    default_agent: 'codex',
  });
  api.retry.mockResolvedValue({ turn: { id: 'ct_retry' } });
});
afterEach(cleanup);

it('offers one Retry for the latest interrupted reply and queues it by mouse', async () => {
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(api.retry).toHaveBeenCalledTimes(1));
  expect(api.retry).toHaveBeenCalledWith(
    expect.objectContaining({
      params: { id: chat.id, turn: 'ct_interrupted' },
      body: expect.objectContaining({ expected_version: 3 }),
    }),
  );
});

it('undoes a queued owner message and puts its text above the current draft', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'queued' },
    messages: [ownerMessage],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'queued' },
    unread_count: 0,
    runner: null,
    default_agent: null,
  });
  api.deleteMessage.mockResolvedValue({ deleted: true, message_id: ownerMessage.id });
  show();
  const composer = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(composer, { target: { value: 'Existing draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(api.deleteMessage).toHaveBeenCalledWith(
      expect.objectContaining({ params: { id: chat.id, messageId: ownerMessage.id } }),
    ),
  );
  await waitFor(() => expect(composer.value).toBe('Take this back\nExisting draft'));
  expect(screen.queryByText('Take this back')).toBeNull();
});

it.each(['done', 'canceled'])('offers neither Retry nor Undo on a %s epic', async (epicStatus) => {
  api.read.mockResolvedValue({
    chat,
    messages: [ownerMessage],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  show(epicStatus);
  expect(await screen.findByText('Take this back')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});
