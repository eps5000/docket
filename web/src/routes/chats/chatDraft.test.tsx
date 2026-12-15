// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { ComponentProps } from 'react';
import { ChatThread } from './ChatView';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  send: vi.fn(),
  page: vi.fn(),
  markRead: vi.fn(),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.status': api.status,
    'chats.send': api.send,
    'chats.messages': api.page,
    'chats.markRead': api.markRead,
  },
}));

function chat(id: string) {
  const advisor = id.startsWith('ch_a_');
  return {
    id,
    project_key: advisor ? id.slice(5) : 'RCP',
    scope: advisor ? 'advisor' : 'epic',
    item_id: advisor ? null : id.slice(5),
    role: advisor ? 'advisor' : 'planner',
    agent: null,
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'empty',
    totals_json: '{}',
    version: 0,
    created_at: '',
    updated_at: '',
  };
}

function read(id: string): ComponentProps<typeof ChatThread>['read'] {
  return {
    chat: chat(id),
    messages: [],
    cards: [],
    next_before: null,
    cards_next_after: null,
  } as ComponentProps<typeof ChatThread>['read'];
}

function show(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (chatId: string) => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ChatThread key={chatId} read={read(chatId)} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const result = render(view(id));
  return { switchTo: (next: string) => result.rerender(view(next)), unmount: result.unmount };
}

function box(role: 'advisor' | 'planner') {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: `Message the ${role}` });
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  api.status.mockImplementation(({ params }: { params: { id: string } }) =>
    Promise.resolve({ chat: chat(params.id), unread_count: 0, runner: null, default_agent: null }),
  );
  api.send.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('keeps each unsent draft through chat remounts, without sending it to another chat', async () => {
  const view = show('ch_a_RCP');
  const first = box('advisor');
  fireEvent.input(first, { target: { value: 'RCP note to finish' } });
  expect(first.value).toBe('RCP note to finish');

  view.switchTo('ch_a_DOC');
  expect(box('advisor').value).toBe('');
  fireEvent.input(box('advisor'), { target: { value: 'DOC question' } });

  view.switchTo('ch_e_RCP-2');
  expect(box('planner').value).toBe('');
  fireEvent.input(box('planner'), { target: { value: 'Epic plan' } });

  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe('RCP note to finish'));
  view.switchTo('ch_a_DOC');
  await waitFor(() => expect(box('advisor').value).toBe('DOC question'));
  view.switchTo('ch_e_RCP-2');
  await waitFor(() => expect(box('planner').value).toBe('Epic plan'));
  expect(api.send).not.toHaveBeenCalled();
});

it('clears an acknowledged draft even after the panel unmounts, but keeps a failed one', async () => {
  let acknowledge!: (result: unknown) => void;
  api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const view = show('ch_a_RCP');
  fireEvent.input(box('advisor'), { target: { value: 'Send when ready' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  view.switchTo('ch_a_DOC');
  await act(async () =>
    acknowledge({
      mutation_id: 'mut_1',
      chat: { ...chat('ch_a_RCP'), version: 1 },
      message: {
        id: 'cm_1',
        chat_id: 'ch_a_RCP',
        author: 'owner',
        kind: 'text',
        body: 'Send when ready',
        turn_id: null,
        ref_json: null,
        created_at: '2026-12-15T00:00:00Z',
      },
    }),
  );
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe(''));

  api.send.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.input(box('advisor'), { target: { value: 'Keep on failure' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
  view.switchTo('ch_a_DOC');
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe('Keep on failure'));
});

it('does not erase newer typing when an earlier send is acknowledged', async () => {
  let acknowledge!: (result: unknown) => void;
  api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const view = show('ch_a_RCP');
  fireEvent.input(box('advisor'), { target: { value: 'First message' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  fireEvent.input(box('advisor'), { target: { value: 'Next message still being written' } });
  await act(async () =>
    acknowledge({
      mutation_id: 'mut_2',
      chat: { ...chat('ch_a_RCP'), version: 1 },
      message: {
        id: 'cm_2',
        chat_id: 'ch_a_RCP',
        author: 'owner',
        kind: 'text',
        body: 'First message',
        turn_id: null,
        ref_json: null,
        created_at: '2026-12-15T00:00:00Z',
      },
    }),
  );
  expect(box('advisor').value).toBe('Next message still being written');
  view.switchTo('ch_a_DOC');
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe('Next message still being written'));
});

it('clears a draft whose sent text had surrounding whitespace', async () => {
  api.send.mockResolvedValueOnce({
    mutation_id: 'mut_whitespace',
    chat: { ...chat('ch_a_RCP'), version: 1 },
    message: {
      id: 'cm_whitespace',
      chat_id: 'ch_a_RCP',
      author: 'owner',
      kind: 'text',
      body: 'hello',
      turn_id: null,
      ref_json: null,
      created_at: '2026-12-15T00:00:00Z',
    },
  });
  const view = show('ch_a_RCP');
  fireEvent.input(box('advisor'), { target: { value: '  hello  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  expect(api.send.mock.calls[0]?.[0]?.body?.body).toBe('hello');
  await waitFor(() => expect(box('advisor').value).toBe(''));
  view.switchTo('ch_a_DOC');
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe(''));
});

it('clears a reopened composer when its pending send is acknowledged', async () => {
  let acknowledge!: (result: unknown) => void;
  api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const view = show('ch_a_RCP');
  fireEvent.input(box('advisor'), { target: { value: 'Sent while reopened' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
  view.switchTo('ch_a_DOC');
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe('Sent while reopened'));
  await act(async () =>
    acknowledge({
      mutation_id: 'mut_reopened',
      chat: { ...chat('ch_a_RCP'), version: 1 },
      message: {
        id: 'cm_reopened',
        chat_id: 'ch_a_RCP',
        author: 'owner',
        kind: 'text',
        body: 'Sent while reopened',
        turn_id: null,
        ref_json: null,
        created_at: '2026-12-15T00:00:00Z',
      },
    }),
  );
  await waitFor(() => expect(box('advisor').value).toBe(''));
});

it('forgets a cleared draft and still lets the owner type when storage refuses writes', async () => {
  const view = show('ch_a_RCP');
  fireEvent.input(box('advisor'), { target: { value: 'Clear me' } });
  fireEvent.input(box('advisor'), { target: { value: '' } });
  view.switchTo('ch_a_DOC');
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe(''));

  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage blocked');
  });
  fireEvent.input(box('advisor'), { target: { value: 'Still usable' } });
  expect(box('advisor').value).toBe('Still usable');
  view.switchTo('ch_a_DOC');
  view.switchTo('ch_a_RCP');
  await waitFor(() => expect(box('advisor').value).toBe('Still usable'));
});
