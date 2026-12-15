// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatThread, ChatView } from './ChatView';
import { ConflictError } from '../../lib/api';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  status: vi.fn(),
  retry: vi.fn(),
  send: vi.fn(),
  deleteMessage: vi.fn(),
  markRead: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.status': api.status,
    'chats.retry': api.retry,
    'chats.send': api.send,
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
  totals_json: '{}',
  version: 3,
  created_at: '',
  updated_at: '',
};
const ownerMessage = {
  id: 'cm_owner',
  chat_id: chat.id,
  author: 'owner' as const,
  turn_id: 'ct_waiting',
  kind: 'text' as const,
  body: 'Take this back',
  ref_json: null,
  created_at: '2026-12-15T01:00:00Z',
  turn_state: 'queued' as 'queued' | 'running',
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

function showAdvisor(messages = [ownerMessage]) {
  const advisor = {
    ...chat,
    id: 'ch_a_TST',
    scope: 'advisor' as const,
    item_id: null,
    role: 'advisor',
    status: 'queued',
  };
  const read = {
    chat: advisor,
    messages: messages.map((message) => ({ ...message, chat_id: advisor.id })),
    cards: [],
    cards_next_after: null,
    next_before: null,
  };
  api.status.mockResolvedValue({
    chat: advisor,
    unread_count: 0,
    runner: null,
    default_agent: null,
  });
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatThread read={read} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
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

it('moves keyboard focus to the chat log after Retry', async () => {
  show();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  retry.focus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(api.retry).toHaveBeenCalledTimes(1));
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Chat messages' }));
});

it('puts Retry beside a stored interruption without repeating its text', async () => {
  api.read.mockResolvedValue({
    chat,
    messages: [
      {
        ...ownerMessage,
        id: 'cm_interrupted',
        author: 'agent',
        kind: 'line',
        turn_id: 'ct_interrupted',
        body: 'Interrupted. The agent process ended during the turn.',
        turn_state: 'interrupted',
      },
    ],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  show();
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.getAllByText(/Interrupted\./).length).toBe(1);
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
  expect(document.querySelector('.chat-owner-text')).toBeNull();
});

it('offers Undo as soon as a send is acknowledged and queued', async () => {
  const empty = { ...chat, status: 'empty', version: 0 };
  api.read.mockResolvedValue({
    chat: empty,
    messages: [],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: empty,
    unread_count: 0,
    runner: null,
    default_agent: 'codex',
  });
  api.send.mockResolvedValue({
    chat: { ...chat, status: 'queued', version: 1 },
    message: ownerMessage,
    turn: { state: 'queued' },
    mutation_id: 'm_1',
  });
  show();
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message the planner' }), {
    target: { value: ownerMessage.body },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
});

it('undoes a waiting Advisor message by keyboard', async () => {
  api.deleteMessage.mockResolvedValue({ deleted: true, message_id: ownerMessage.id });
  showAdvisor();
  const undo = await screen.findByRole('button', { name: 'Undo' });
  undo.focus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(api.deleteMessage).toHaveBeenCalledTimes(1));
  const composer = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the advisor',
  });
  await waitFor(() => expect(composer.value).toBe('Take this back'));
  expect(document.activeElement).toBe(composer);
  expect(document.querySelector('.chat-owner-text')).toBeNull();
});

it('does not offer Undo after the queued message becomes a running turn', async () => {
  showAdvisor([{ ...ownerMessage, turn_state: 'running' }]);
  expect((await screen.findAllByText('Take this back')).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

it('keeps the message and draft when Undo reaches the server too late', async () => {
  const queued = {
    chat: { ...chat, status: 'queued' },
    messages: [ownerMessage],
    cards: [],
    cards_next_after: null,
    next_before: null,
  };
  api.read
    .mockResolvedValueOnce(queued)
    .mockResolvedValue({ ...queued, messages: [{ ...ownerMessage, turn_state: 'running' }] });
  api.status.mockResolvedValue({
    chat: queued.chat,
    unread_count: 0,
    runner: null,
    default_agent: null,
  });
  api.deleteMessage.mockRejectedValue(
    new ConflictError('chats.deleteMessage', {
      code: 'conflict',
      message: 'This chat changed since you read it.',
    }),
  );
  show();
  const composer = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(composer, { target: { value: 'Keep this draft' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Too late to undo');
  expect(composer.value).toBe('Keep this draft');
  expect(screen.getAllByText('Take this back').length).toBeGreaterThan(0);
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
