// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { ChatView } from './ChatView';
// @ts-expect-error The runner module is plain JavaScript and has no declaration file.
import { plainUpdate } from '../../../../tools/docket-chats/lib/acp-client.mjs';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  status: vi.fn(),
  needsYou: vi.fn(),
  decisions: vi.fn(),
  item: vi.fn(),
  markRead: vi.fn(),
  messages: vi.fn(),
  selectAgent: vi.fn(),
  retry: vi.fn(),
  send: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.status': api.status,
    'chats.markRead': api.markRead,
    'chats.messages': api.messages,
    'chats.selectAgent': api.selectAgent,
    'chats.retry': api.retry,
    'chats.send': api.send,
    'needsYou.get': api.needsYou,
    'decisions.list': api.decisions,
    'items.get': api.item,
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
  agent: null,
  model: null,
  agent_session_id: null,
  session_agent: null,
  status: 'running',
  totals_json: '{}',
  version: 2,
  created_at: '',
  updated_at: '',
};
function message(
  id: string,
  author: 'owner' | 'agent' | 'docket',
  kind: 'text' | 'line',
  body: string,
  second: number,
) {
  return {
    id,
    chat_id: chat.id,
    author,
    kind,
    body,
    turn_id: author === 'owner' ? null : 'ct_1',
    ref_json: null,
    created_at: `2026-12-12T01:00:${String(second).padStart(2, '0')}Z`,
  };
}
function show(messages: ReturnType<typeof message>[], cards: unknown[] = []) {
  api.read.mockResolvedValue({
    chat,
    messages: [...messages].reverse(),
    cards,
    cards_next_after: null,
    next_before: null,
  });
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatView epicId="TST-1" epicStatus="planning" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  api.status.mockResolvedValue({
    chat,
    unread_count: 0,
    latest_agent_message_id: null,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'Claude', state: 'ready' },
        { name: 'Codex', state: 'ready' },
      ],
    },
    default_agent: 'Claude',
  });
  api.needsYou.mockResolvedValue({ for_you_now: [] });
  api.decisions.mockResolvedValue({ items: [], next_cursor: null });
  api.item.mockResolvedValue({ latest_answer: null, activity: [] });
  api.markRead.mockResolvedValue({ chat });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const tool = (title?: string) => plainUpdate({ sessionUpdate: 'tool_call', title }).text as string;

it('folds known runner calls but leaves a switch visible', async () => {
  show([
    message('cm_1', 'agent', 'line', tool('Read file'), 1),
    message(
      'cm_2',
      'agent',
      'line',
      `${tool('Get context')}${tool()}\nSwitching to Codex while Claude is usage limited\n${tool('Heartbeat')}`,
      2,
    ),
    {
      ...message('cm_3', 'agent', 'text', 'Done.', 3),
      turn_ended_at: '2026-12-12T01:00:09Z',
    } as never,
  ]);
  await screen.findByText('Done.');
  expect(document.querySelectorAll('.chat-turn-work .chat-work-line')).toHaveLength(4);
  expect(document.querySelector('.chat-turn-work')?.hasAttribute('open')).toBe(false);
  expect(screen.getByText('Switching to Codex while Claude is usage limited')).toBeTruthy();
});

it('shows the real default on a started chat even when it is signed out, or no selection without a default', async () => {
  api.status.mockResolvedValue({
    chat,
    unread_count: 0,
    latest_agent_message_id: null,
    default_agent: 'Codex',
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'Claude', state: 'ready' },
        { name: 'Codex', state: 'signed_out' },
      ],
    },
  });
  show([message('cm_1', 'agent', 'text', 'Started.', 1)]);
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Runs on' });
  await waitFor(() => expect(picker.value).toBe('Codex'));
  cleanup();
  api.status.mockResolvedValue({
    chat,
    unread_count: 0,
    latest_agent_message_id: null,
    default_agent: null,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [{ name: 'Claude', state: 'ready' }],
    },
  });
  show([message('cm_1', 'agent', 'text', 'Started.', 1)]);
  const emptyPicker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Runs on' });
  await waitFor(() => expect(emptyPicker.value).toBe(''));
});

it('starts an empty chat on a working agent when its default is signed out', async () => {
  const empty = { ...chat, status: 'empty', version: 0 };
  api.status.mockResolvedValue({
    chat: empty,
    unread_count: 0,
    latest_agent_message_id: null,
    default_agent: 'Codex',
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'Claude', state: 'ready' },
        { name: 'Codex', state: 'signed_out' },
      ],
    },
  });
  api.read.mockResolvedValue({
    chat: empty,
    messages: [],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  api.send.mockResolvedValue({
    chat: { ...empty, version: 1, agent: 'Claude' },
    message: message('cm_sent', 'owner', 'text', 'Hello', 1),
  });
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatView epicId="TST-1" epicStatus="planning" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', {
    name: 'Runs on',
  });
  await waitFor(() => expect(picker.value).toBe('Claude'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the planner' }), {
    target: { value: 'Hello' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(api.send).toHaveBeenCalledWith(
    expect.objectContaining({ body: expect.objectContaining({ agent: 'Claude' }) }),
  );
});

it('sets an unset agent before retrying a signed-out turn', async () => {
  const failed = { ...chat, status: 'failed', retry_turn_id: 'ct_1' };
  api.status.mockResolvedValue({
    chat: failed,
    unread_count: 0,
    latest_agent_message_id: null,
    default_agent: 'Claude',
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [{ name: 'Claude', state: 'ready' }],
    },
  });
  api.selectAgent.mockResolvedValue({ chat: { ...failed, agent: 'Claude', version: 3 } });
  api.retry.mockResolvedValue({ chat: { ...failed, agent: 'Claude', version: 4 } });
  api.read.mockResolvedValue({
    chat: failed,
    messages: [],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatView epicId="TST-1" epicStatus="planning" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /retry/i }));
  await waitFor(() => expect(api.retry).toHaveBeenCalled());
  expect(api.selectAgent).toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining({ agent: 'Claude', expected_version: 2 }),
    }),
  );
  expect(api.retry).toHaveBeenCalledWith(
    expect.objectContaining({ body: expect.objectContaining({ expected_version: 3 }) }),
  );
});

it('shows usage after a finished turn containing only runner lines', async () => {
  show([
    message('cm_1', 'agent', 'line', tool('Read file'), 1),
    {
      ...message('cm_2', 'agent', 'line', tool('Get context'), 2),
      turn_agent: 'Codex',
      turn_ended_at: '2026-12-12T01:00:09Z',
      turn_cost_usd: 0.5,
    } as never,
  ]);
  await screen.findByText(/Planner worked/i);
  expect(document.body.textContent).toContain('$0.50');
  expect(document.body.textContent).toContain('Codex');
});

it('refreshes card pages already loaded when the chat read changes', async () => {
  const card = (state: string) => ({
    kind: 'question',
    record_id: 'q_late',
    event_seq: 60,
    title: 'Late question',
    href: '/items/TST-1',
    source_message_id: null,
    turn_id: 'ct_1',
    state,
  });
  let state = 'open';
  api.messages.mockImplementation(async ({ query }: { query: { cards_after: number } }) => ({
    messages: [],
    cards: query.cards_after < 60 ? [card(state)] : [],
    cards_next_after: null,
    next_before: null,
  }));
  const base = {
    chat,
    messages: [message('cm_1', 'agent', 'text', 'Done.', 1)],
    cards: [],
    cards_next_after: 50,
    next_before: null,
  };
  api.read.mockResolvedValue(base);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ChatView epicId="TST-1" epicStatus="planning" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Show more records' }));
  await waitFor(() =>
    expect(document.querySelector('[data-record-id="q_late"]')?.textContent).toContain(
      'Needs your answer',
    ),
  );
  state = 'answered';
  api.read.mockResolvedValue({ ...base, chat: { ...chat, version: 3 } });
  await client.invalidateQueries();
  await waitFor(() =>
    expect(document.querySelector('[data-record-id="q_late"]')?.textContent).toContain(
      'You answered',
    ),
  );
});

it('formats only agent replies and groups consecutive stored tool lines without swallowing other lines', async () => {
  show([
    message('cm_1', 'owner', 'text', 'Keep **these stars**', 0),
    message('cm_2', 'agent', 'line', 'used tool mcp.docket.get_item', 1),
    message('cm_3', 'agent', 'line', 'used tool mcp.docket.get_context', 2),
    message(
      'cm_4',
      'agent',
      'text',
      'Got **DKT-544**. [Open](https://example.com).\n\n- List item\n\n```ts\nconst n = 1;\n```\n\n![remote](https://bad.example/x) <img src="https://bad.example/y">',
      3,
    ),
    message('cm_5', 'agent', 'line', 'Switching to Codex while Claude is usage limited', 4),
    {
      ...message('cm_6', 'agent', 'line', 'used tool mcp.docket.heartbeat', 5),
      turn_ended_at: '2026-12-12T01:00:09Z',
    } as never,
  ]);
  const strong = await screen.findByText('DKT-544');
  expect(strong.tagName).toBe('STRONG');
  expect(screen.getByText('Keep **these stars**').textContent).toBe('Keep **these stars**');
  expect(document.querySelector('img')).toBeNull();
  expect(screen.getByText('List item').closest('li')).toBeTruthy();
  expect(screen.getByText('const n = 1;').closest('code')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open' }).getAttribute('rel')).toContain('noopener');
  expect(screen.getByText('Switching to Codex while Claude is usage limited')).toBeTruthy();
  expect(document.querySelectorAll('.chat-turn-work')).toHaveLength(1);
  fireEvent.click(document.querySelector('.chat-turn-work > summary')!);
  expect(screen.getByText('used tool mcp.docket.get_item')).toBeTruthy();
  expect(screen.getByText('used tool mcp.docket.get_context')).toBeTruthy();
  expect(document.querySelectorAll('.chat-work-line')).toHaveLength(3);
});

it('shows the project default in the picker while the chat has no explicit agent', async () => {
  show([]);
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Runs on' });
  await waitFor(() => expect(picker.value).toBe('Claude'));
  expect(screen.getByRole('option', { name: 'Codex' })).toBeTruthy();
});

it('names the recorded state and selected answer on cards after their action disappears', async () => {
  api.decisions.mockResolvedValue({
    items: [
      { id: 'dec_1', status: 'withdrawn' },
      { id: 'dec_2', status: 'superseded' },
    ],
    next_cursor: null,
  });
  const card = (kind: string, record_id: string, event_seq: number) => ({
    kind,
    record_id,
    event_seq,
    title: record_id,
    href: '/items/TST-1',
    source_message_id: null,
    turn_id: 'ct_1',
  });
  show(
    [message('cm_1', 'agent', 'text', 'Recorded.', 0)],
    [
      { ...card('question', 'q_1', 1), state: 'answered', answer: 'Yes' },
      { ...card('planning_form', 'q_2', 2), state: 'open' },
      { ...card('question', 'q_3', 3), state: 'withdrawn' },
      { ...card('decision', 'dec_1', 4), state: 'withdrawn' },
      { ...card('decision', 'dec_2', 5), state: 'superseded' },
    ],
  );
  await screen.findByText('Recorded.');
  await waitFor(() =>
    expect(document.querySelector('[data-record-id="q_1"]')?.textContent).toContain('You answered'),
  );
  expect(document.querySelector('[data-record-id="q_1"]')?.textContent).toContain('Yes');
  expect(document.querySelector('[data-record-id="q_2"]')?.textContent).toContain('Planning form');
  expect(document.querySelector('[data-record-id="q_3"]')?.textContent).toContain('Withdrawn');
  expect(document.querySelector('[data-record-id="dec_1"]')?.textContent).toContain('Undone');
  expect(document.querySelector('[data-record-id="dec_2"]')?.textContent).toContain('Replaced');
});
