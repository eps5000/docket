// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatView } from './ChatView';
import { applyChange } from '../../app/useLiveStream';
import { ConflictError, queryKeys } from '../../lib/api';

const api = vi.hoisted(() => ({ read: vi.fn(), page: vi.fn(), send: vi.fn(), stop: vi.fn() }));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.messages': api.page,
    'chats.send': api.send,
    'chats.stop': api.stop,
  },
}));

const message = (id: string, author: 'owner' | 'agent', body: string) => ({
  id,
  chat_id: 'ch_e_TST-1',
  author,
  turn_id: author === 'agent' ? 'ct_1' : null,
  kind: 'text' as const,
  body,
  ref_json: null,
  created_at: '2026-12-12T01:00:00Z',
});
const chat = {
  id: 'ch_e_TST-1',
  project_key: 'TST',
  scope: 'epic',
  item_id: 'TST-1',
  role: 'planner',
  agent: null,
  model: null,
  agent_session_id: null,
  session_agent: null,
  status: 'running',
  totals_json: '{}',
  version: 4,
  created_at: '',
  updated_at: '',
};

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ChatView epicId="TST-1" epicStatus="planning" />
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  for (const fn of Object.values(api)) fn.mockReset();
});

it('reads latest messages, pages older, grows the agent reply, sends on Enter and stops', async () => {
  api.read
    .mockResolvedValueOnce({
      chat,
      messages: [message('cm_2', 'agent', 'Partial')],
      next_before: 'cm_2',
    })
    .mockResolvedValue({
      chat: { ...chat, version: 5 },
      messages: [message('cm_2', 'agent', 'Partial answer')],
      next_before: 'cm_2',
    });
  api.page.mockResolvedValue({
    messages: [message('cm_1', 'owner', 'Earlier')],
    next_before: null,
  });
  api.send.mockResolvedValue({
    chat: { ...chat, version: 5 },
    message: message('cm_3', 'owner', 'Hello'),
    turn: {},
  });
  api.stop.mockResolvedValue({ turn: { state: 'interrupted' } });
  const client = show();
  expect(await screen.findByText('Partial')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  expect(await screen.findByText('Earlier')).toBeTruthy();
  expect(api.page).toHaveBeenCalledWith({ params: { id: chat.id }, query: { before: 'cm_2' } });
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  expect(await screen.findByText('Partial answer')).toBeTruthy();
  expect(document.querySelectorAll('[data-message-id="cm_2"]')).toHaveLength(1);
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the planner' }), {
    target: { value: 'Hello' },
  });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message the planner' }), {
    key: 'Enter',
    shiftKey: true,
  });
  expect(api.send).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message the planner' }), { key: 'Enter' });
  await waitFor(() =>
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { id: chat.id },
        body: expect.objectContaining({
          body: 'Hello',
          expected_version: 5,
          idempotency_key: expect.any(String),
        }),
      }),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop reply' }));
  await waitFor(() =>
    expect(api.stop).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { id: chat.id },
        body: expect.objectContaining({ expected_version: 5, idempotency_key: expect.any(String) }),
      }),
    ),
  );
});

it('renders the latest 50 stored messages without inventing an older page', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: Array.from({ length: 50 }, (_, i) =>
      message(`cm_${i + 1}`, 'owner', `Message ${i + 1}`),
    ),
    next_before: null,
  });
  show();
  expect(await screen.findByText('Message 50')).toBeTruthy();
  expect(document.querySelectorAll('.chat-message')).toHaveLength(50);
  expect(
    screen.getByRole('button', { name: 'Show earlier messages' }).hasAttribute('disabled'),
  ).toBe(true);
});

it('renders newest-first responses in transcript order across older pages', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_6', 'agent', 'Sixth'), message('cm_5', 'owner', 'Fifth')],
    next_before: 'cm_5',
  });
  api.page
    .mockResolvedValueOnce({
      messages: [message('cm_4', 'agent', 'Fourth'), message('cm_3', 'owner', 'Third')],
      next_before: 'cm_3',
    })
    .mockResolvedValueOnce({
      messages: [message('cm_2', 'agent', 'Second'), message('cm_1', 'owner', 'First')],
      next_before: null,
    });
  show();
  const ids = () =>
    Array.from(document.querySelectorAll('[data-message-id]'), (node) =>
      node.getAttribute('data-message-id'),
    );
  expect(await screen.findByText('Sixth')).toBeTruthy();
  expect(ids()).toEqual(['cm_5', 'cm_6']);
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  await screen.findByText('Third');
  expect(ids()).toEqual(['cm_3', 'cm_4', 'cm_5', 'cm_6']);
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  await screen.findByText('First');
  expect(ids()).toEqual(['cm_1', 'cm_2', 'cm_3', 'cm_4', 'cm_5', 'cm_6']);
  expect(api.page).toHaveBeenNthCalledWith(2, {
    params: { id: chat.id },
    query: { before: 'cm_3' },
  });
});

it('keeps the page boundary message when the latest page advances', async () => {
  api.read
    .mockResolvedValueOnce({
      chat: { ...chat, status: 'idle' },
      messages: [message('cm_3', 'agent', 'Third'), message('cm_2', 'owner', 'Second')],
      next_before: 'cm_2',
    })
    .mockResolvedValue({
      chat: { ...chat, status: 'idle', version: 5 },
      messages: [message('cm_4', 'agent', 'Fourth'), message('cm_3', 'agent', 'Third')],
      next_before: 'cm_3',
    });
  api.page.mockResolvedValue({ messages: [message('cm_1', 'owner', 'First')], next_before: null });
  const client = show();
  await screen.findByText('Third');
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  await screen.findByText('First');
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await screen.findByText('Fourth');
  expect(
    Array.from(document.querySelectorAll('[data-message-id]'), (node) =>
      node.getAttribute('data-message-id'),
    ),
  ).toEqual(['cm_1', 'cm_2', 'cm_3', 'cm_4']);
});

it('keeps previously seen messages after an acknowledged send crosses page 50', async () => {
  const rows = (first: number, last: number) =>
    Array.from({ length: last - first + 1 }, (_, index) => {
      const number = last - index;
      return message(`cm_${String(number).padStart(3, '0')}`, 'owner', `Row ${number}`);
    });
  api.read
    .mockResolvedValueOnce({
      chat: { ...chat, status: 'idle' },
      messages: rows(1, 50),
      next_before: null,
    })
    .mockResolvedValue({
      chat: { ...chat, status: 'idle', version: 5 },
      messages: rows(2, 51),
      next_before: 'cm_002',
    });
  api.send.mockResolvedValue({
    mutation_id: 'mut_52',
    chat: { ...chat, status: 'idle', version: 6 },
    message: message('cm_052', 'owner', 'Row 52'),
    turn: {},
  });
  const client = show();
  await screen.findByText('Row 1');
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await screen.findByText('Row 51');
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' });
  fireEvent.change(input, { target: { value: 'Row 52' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('Row 52');
  expect(screen.getByText('Row 1')).toBeTruthy();
  expect(document.querySelectorAll('.chat-message')).toHaveLength(52);
});

it('does not roll back a confirmed chat version when a stale stream read finishes', async () => {
  api.read
    .mockResolvedValueOnce({ chat: { ...chat, status: 'idle' }, messages: [], next_before: null })
    .mockResolvedValue({ chat: { ...chat, status: 'idle' }, messages: [], next_before: null });
  api.send.mockImplementation(async ({ body }: { body: { body: string } }) => ({
    mutation_id: 'mut_confirmed',
    chat: { ...chat, status: 'idle', version: 5 },
    message: message('cm_confirmed', 'owner', body.body),
    turn: {},
  }));
  const client = show();
  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(input, { target: { value: 'First send' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('First send');
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(client.getQueryState(queryKeys.chat(chat.id))?.fetchStatus).toBe('idle'),
  );
  expect(
    client.getQueryData<{ chat: { version: number } }>(queryKeys.chat(chat.id))?.chat.version,
  ).toBe(5);
  fireEvent.change(input, { target: { value: 'Second send' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
  expect(api.send.mock.calls[1]?.[0]).toEqual(
    expect.objectContaining({ body: expect.objectContaining({ expected_version: 5 }) }),
  );
});

it('starts an empty chat with Enter using version zero', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle', version: 0 },
    messages: [],
    next_before: null,
  });
  api.send.mockResolvedValue({
    chat: { ...chat, version: 1 },
    message: message('cm_1', 'owner', 'Start'),
    turn: {},
  });
  show();
  const input = await screen.findByRole('textbox', { name: 'Message the planner' });
  fireEvent.change(input, { target: { value: 'Start' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() =>
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ body: 'Start', expected_version: 0 }),
      }),
    ),
  );
  expect(await screen.findByText('Start')).toBeTruthy();
});

it('keeps Stop available when a queued owner message follows a running turn', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'queued' },
    messages: [],
    next_before: null,
  });
  api.stop.mockResolvedValue({ turn: { state: 'interrupted' } });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Stop reply' }));
  await waitFor(() =>
    expect(api.stop).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ expected_version: 4 }),
      }),
    ),
  );
});

it('refreshes the chat after a stale Stop before another attempt', async () => {
  api.read
    .mockResolvedValueOnce({ chat, messages: [], next_before: null })
    .mockResolvedValue({ chat: { ...chat, version: 5 }, messages: [], next_before: null });
  api.stop
    .mockRejectedValueOnce(
      new ConflictError('chats.stop', { code: 'conflict', message: 'version mismatch' }),
    )
    .mockResolvedValue({ turn: { state: 'interrupted' } });
  const client = show();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  fireEvent.click(await screen.findByRole('button', { name: 'Stop reply' }));
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
  expect(invalidate).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Stop reply' }));
  await waitFor(() => expect(api.stop).toHaveBeenCalledTimes(2));
  expect(api.stop.mock.calls[1]?.[0]).toEqual(
    expect.objectContaining({ body: expect.objectContaining({ expected_version: 5 }) }),
  );
  expect(invalidate).toHaveBeenCalledTimes(1);
});

it('refreshes once after a missed chat update so a stale draft can be retried', async () => {
  api.read
    .mockResolvedValueOnce({ chat: { ...chat, status: 'idle' }, messages: [], next_before: null })
    .mockResolvedValue({
      chat: { ...chat, status: 'idle', version: 5 },
      messages: [],
      next_before: null,
    });
  api.send
    .mockRejectedValueOnce(
      new ConflictError('chats.send', {
        code: 'conflict',
        message: 'version mismatch: expected 4, actual 5',
      }),
    )
    .mockResolvedValue({
      mutation_id: 'mut_retry',
      chat: { ...chat, version: 6 },
      message: message('cm_retry', 'owner', 'Keep this draft'),
      turn: {},
    });
  const client = show();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(input, { target: { value: 'Keep this draft' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/chat changed/i));
  expect(input.value).toBe('Keep this draft');
  expect(screen.getByRole('alert').textContent).not.toMatch(/version mismatch/i);
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
  expect(invalidate).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
  expect(api.send.mock.calls[1]?.[0]).toEqual(
    expect.objectContaining({ body: expect.objectContaining({ expected_version: 5 }) }),
  );
  await waitFor(() => expect(input.value).toBe(''));
  expect(invalidate).toHaveBeenCalledTimes(1);
});

it('treats an acknowledged send as sent when the stream refresh fails', async () => {
  api.read
    .mockResolvedValueOnce({ chat: { ...chat, status: 'idle' }, messages: [], next_before: null })
    .mockRejectedValue(new Error('Read unavailable'));
  api.send.mockResolvedValue({
    mutation_id: 'mut_1',
    chat: { ...chat, version: 5 },
    message: message('cm_1', 'owner', 'Already sent'),
    turn: {},
  });
  const client = show();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(input, { target: { value: 'Already sent' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(input.value).toBe(''));
  expect(invalidate).not.toHaveBeenCalled();
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(api.send).toHaveBeenCalledTimes(1);
});

it('does not turn a cache update failure into a failed POST', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [],
    next_before: null,
  });
  api.send.mockResolvedValue({
    mutation_id: 'mut_confirmed',
    chat: { ...chat, version: 5 },
    message: message('cm_confirmed', 'owner', 'Confirmed'),
    turn: {},
  });
  const client = show();
  vi.spyOn(client, 'setQueryData').mockImplementation(() => {
    throw new Error('Cache unavailable');
  });
  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(input, { target: { value: 'Confirmed' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(input.value).toBe(''));
  expect(api.send).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert').textContent).toMatch(/message sent/i);
});

it('keeps the draft on a failed network send', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [],
    next_before: null,
  });
  api.send.mockRejectedValue(new Error('Connection lost'));
  show();
  const input = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  });
  fireEvent.change(input, { target: { value: 'Try this later' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe('Could not send the message. Try again.'),
  );
  expect(input.value).toBe('Try this later');
});
