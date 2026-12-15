// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { ChatView } from './ChatView';
import { buildTurnWork, liveTurnDetails, visibleLineParts } from './TurnWork';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  status: vi.fn(),
  markRead: vi.fn(),
}));
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.status': api.status,
    'chats.markRead': api.markRead,
  },
}));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

it('shows plain replies, one folded turn, and a persistent width switch', async () => {
  const chat = {
    id: 'ch_e_TST-1',
    project_key: 'TST',
    scope: 'epic',
    item_id: 'TST-1',
    role: 'producer',
    agent: 'codex',
    status: 'idle',
    version: 2,
  };
  api.read.mockResolvedValue({
    chat,
    messages: [
      {
        id: 'cm_agent',
        chat_id: chat.id,
        author: 'agent',
        turn_id: 'ct_1',
        kind: 'text',
        body: 'First line\nSecond line',
        created_at: '2026-12-14T03:23:00Z',
        turn_first_agent_message_id: 'cm_agent',
        turn_agent: 'Codex',
        turn_model: 'gpt-5',
        turn_started_at: '2026-12-14T03:21:37Z',
        turn_ended_at: '2026-12-14T03:23:00Z',
        turn_state: 'done',
        turn_trigger_json: '[{"type":"owner_message"}]',
        turn_usage_json: '{"input_tokens":120,"output_tokens":30}',
        turn_cost_usd: 0.02,
      },
      {
        id: 'cm_owner',
        chat_id: chat.id,
        author: 'owner',
        turn_id: null,
        kind: 'text',
        body: 'Please review',
        created_at: '2026-12-14T03:21:00Z',
      },
    ],
    cards: [],
    next_before: null,
    cards_next_after: null,
  });
  api.status.mockResolvedValue({ chat, unread_count: 0, runner: null, default_agent: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <ChatView epicId="TST-1" epicStatus="progress" />
      </QueryClientProvider>
    </MemoryRouter>,
  );

  expect(await screen.findByText(/First line/)).toBeTruthy();
  expect(screen.getByText('Plans and runs this epic.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Narrow' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Full width' })).toBeTruthy();
  const work = document.querySelector('.chat-turn-work')!;
  expect(work.querySelector('summary > b')?.textContent).toBe('Producer');
  expect(work.querySelector('summary > span')?.textContent).toBe('worked for 1 min 23 s');
  expect(work.querySelector('summary > time')?.textContent).toBeTruthy();
  expect(
    document.querySelector('.chat-message-assistant')?.classList.contains('chat-message-boxed'),
  ).toBe(false);
});

it('folds known tools and preceding agent progress while leaving switches and unknown lines visible', () => {
  const base = {
    author: 'agent',
    turn_id: 'ct_1',
    created_at: '2026-12-14T03:23:00Z',
  };
  const messages = [
    { ...base, id: 'progress', kind: 'text', body: 'Checking the plan.' },
    { ...base, id: 'tool', kind: 'line', body: 'used tool Docket: get_item' },
    { ...base, id: 'switch', kind: 'line', body: 'Switching to Claude while Codex is limited.' },
    {
      ...base,
      id: 'mixed',
      kind: 'line',
      body: 'used tool Docket: get_context\nAn unfamiliar notice.',
    },
    {
      ...base,
      id: 'final',
      kind: 'text',
      body: 'The answer is ready.',
      turn_ended_at: '2026-12-14T03:23:00Z',
      turn_state: 'done',
    },
  ];
  const work = buildTurnWork(messages, 'producer');
  expect([...work.folded]).toEqual(['progress', 'tool']);
  expect(work.summaries.get('final')?.lines.map((line) => line.id)).toEqual([
    'progress',
    'tool',
    'mixed',
  ]);
  expect(visibleLineParts(messages[2]!)).toEqual(['Switching to Claude while Codex is limited.']);
  expect(visibleLineParts(messages[3]!)).toEqual(['An unfamiliar notice.']);
  expect(
    visibleLineParts({
      ...base,
      id: 'wait',
      kind: 'line',
      body: 'Waiting for usage reset at 2026-12-15T14:00:00Z.',
    })[0],
  ).toMatch(/^Every agent is at its usage limit\. Waiting until /);
});

it('reads live time and tool only from output in the unfinished turn', () => {
  const previous = {
    id: 'prior-tool',
    author: 'agent',
    kind: 'line',
    body: 'used tool Docket: get_item',
    turn_id: 'ct_prior',
    turn_started_at: '2026-12-14T03:00:00Z',
    turn_ended_at: '2026-12-14T03:01:00Z',
    created_at: '2026-12-14T03:00:30Z',
  };
  expect(liveTurnDetails([previous], true)).toEqual({ startedAt: null, latestTool: null });
  const current = {
    ...previous,
    id: 'current-text',
    kind: 'text',
    body: 'Checking the latest plan.',
    turn_id: 'ct_current',
    turn_started_at: '2026-12-14T03:10:00Z',
    turn_ended_at: null,
    created_at: '2026-12-14T03:10:10Z',
  };
  expect(liveTurnDetails([previous, current], true)).toEqual({
    startedAt: '2026-12-14T03:10:00Z',
    latestTool: null,
  });
  expect(
    liveTurnDetails(
      [
        previous,
        current,
        { ...current, id: 'current-tool', kind: 'line', body: 'used tool Docket: get_context' },
      ],
      true,
    ),
  ).toEqual({ startedAt: '2026-12-14T03:10:00Z', latestTool: 'Docket: get_context' });
  expect(
    liveTurnDetails(
      [
        previous,
        current,
        { ...current, id: 'current-tool', kind: 'line', body: 'used tool Docket: get_context' },
        { ...current, id: 'current-later-text', body: 'The context is ready.' },
      ],
      true,
    ),
  ).toEqual({ startedAt: '2026-12-14T03:10:00Z', latestTool: null });
});

it.each(['interrupted', 'failed', 'waiting', undefined])(
  'keeps every reply fragment visible in a %s turn while folding only tools',
  (turnState) => {
    const base = {
      author: 'agent',
      turn_id: 'ct_1',
      turn_ended_at: '2026-12-14T03:13:00Z',
      turn_state: turnState,
      created_at: '2026-12-14T03:12:00Z',
    };
    const messages = [
      { ...base, id: 'first', kind: 'text', body: 'First reply part.' },
      { ...base, id: 'tool', kind: 'line', body: 'used tool Docket: get_item' },
      { ...base, id: 'last', kind: 'text', body: 'Second reply part.' },
    ];
    const work = buildTurnWork(messages, 'producer');
    expect([...work.folded]).toEqual(['tool']);
    expect(work.summaries.get('last')?.lines.map((line) => line.id)).toEqual(['tool']);
    const toolLast = buildTurnWork(messages.slice(0, 2), 'producer');
    expect([...toolLast.folded]).toEqual([]);
    expect(toolLast.summaries.get('tool')?.lines.map((line) => line.id)).toEqual(['tool']);
  },
);

it('keeps a previous completed turn folded when a newer abnormal turn has no output', () => {
  const messages = [
    {
      id: 'progress',
      author: 'agent',
      kind: 'text',
      body: 'Checking the plan.',
      turn_id: 'ct_previous',
      turn_ended_at: '2026-12-14T03:13:00Z',
      turn_state: 'done',
      created_at: '2026-12-14T03:12:00Z',
    },
    {
      id: 'final',
      author: 'agent',
      kind: 'text',
      body: 'The plan is ready.',
      turn_id: 'ct_previous',
      turn_ended_at: '2026-12-14T03:13:00Z',
      turn_state: 'done',
      created_at: '2026-12-14T03:13:00Z',
    },
    {
      id: 'next-owner',
      author: 'owner',
      kind: 'text',
      body: 'Please continue.',
      turn_id: null,
      created_at: '2026-12-14T03:20:00Z',
    },
  ];
  expect([...buildTurnWork(messages, 'producer').folded]).toEqual(['progress']);
});

it('keeps stopped reply fragments visible after a later turn changes the chat status', () => {
  const base = {
    author: 'agent',
    turn_id: 'ct_interrupted',
    turn_ended_at: '2026-12-14T03:13:00Z',
    turn_state: 'interrupted',
    created_at: '2026-12-14T03:12:00Z',
  };
  const messages = [
    { ...base, id: 'first', kind: 'text', body: 'First reply part.' },
    { ...base, id: 'tool', kind: 'line', body: 'used tool Docket: get_item' },
    { ...base, id: 'last', kind: 'text', body: 'Second reply part.' },
    {
      ...base,
      id: 'later',
      kind: 'text',
      turn_id: 'ct_later',
      turn_state: 'running',
      body: 'Starting again.',
    },
  ];
  expect([...buildTurnWork(messages, 'producer').folded]).toEqual(['tool']);
});
