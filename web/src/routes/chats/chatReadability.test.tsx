// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { ChatView } from './ChatView';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  status: vi.fn(),
  needsYou: vi.fn(),
  decisions: vi.fn(),
  item: vi.fn(),
  markRead: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.status': api.status,
    'chats.markRead': api.markRead,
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
    message('cm_6', 'agent', 'line', 'used tool mcp.docket.heartbeat', 5),
  ]);
  const strong = await screen.findByText('DKT-544');
  expect(strong.tagName).toBe('STRONG');
  expect(screen.getByText('Keep **these stars**').textContent).toBe('Keep **these stars**');
  expect(document.querySelector('img')).toBeNull();
  expect(screen.getByText('List item').closest('li')).toBeTruthy();
  expect(screen.getByText('const n = 1;').closest('code')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open' }).getAttribute('rel')).toContain('noopener');
  expect(screen.getByText('Switching to Codex while Claude is usage limited')).toBeTruthy();
  const groups = screen.getAllByText(/used 2 tools|used 1 tool/i);
  expect(groups).toHaveLength(2);
  fireEvent.click(screen.getByText(/used 2 tools/i));
  expect(screen.getByText('used tool mcp.docket.get_item')).toBeTruthy();
  expect(screen.getByText('used tool mcp.docket.get_context')).toBeTruthy();
  expect(document.querySelectorAll('.chat-message').length).toBe(5);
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
    expect(document.querySelector('[data-record-id="q_1"]')?.textContent).toContain('Answered'),
  );
  expect(document.querySelector('[data-record-id="q_1"]')?.textContent).toContain('Yes');
  expect(document.querySelector('[data-record-id="q_2"]')?.textContent).toContain('Open');
  expect(document.querySelector('[data-record-id="q_3"]')?.textContent).toContain('Withdrawn');
  expect(document.querySelector('[data-record-id="dec_1"]')?.textContent).toContain('Undone');
  expect(document.querySelector('[data-record-id="dec_2"]')?.textContent).toContain('Replaced');
});
