// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { ChatView } from './ChatView';

const api = vi.hoisted(() => ({ read: vi.fn(), status: vi.fn() }));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.epic': api.read,
    'chats.status': api.status,
  },
}));

const chat = {
  id: 'ch_e_TST-1',
  project_key: 'TST',
  scope: 'epic',
  item_id: 'TST-1',
  role: 'planner',
  agent: 'Codex',
  model: 'gpt-6',
  agent_session_id: null,
  session_agent: null,
  status: 'running',
  totals_json: '{}',
  version: 1,
  created_at: '2026-12-12T01:00:00Z',
  updated_at: '2026-12-12T01:00:00Z',
};
const agentMessage = (id: string, trigger: unknown, createdAt = '2026-12-12T01:00:00Z') => ({
  id,
  chat_id: chat.id,
  author: 'agent',
  turn_id: 'ct_1',
  kind: 'text',
  body: `Reply ${id}`,
  ref_json: null,
  created_at: createdAt,
  turn_agent: 'Codex',
  turn_model: 'gpt-6',
  turn_role: undefined as string | undefined,
  turn_trigger_json: JSON.stringify(trigger),
  turn_first_agent_message_id: 'cm_1',
  turn_started_at: '2026-12-12T00:59:00Z',
  turn_ended_at: createdAt,
});

function show(role: string, messages: ReturnType<typeof agentMessage>[]) {
  const value = { ...chat, role };
  api.read.mockResolvedValue({
    chat: value,
    messages: [...messages].reverse(),
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: value,
    unread_count: 0,
    runner: null,
    default_agent: null,
  });
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatView epicId="TST-1" epicStatus="progress" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(['advisor', 'planner', 'producer'])(
  'keeps %s role, agent and model in the finished turn line',
  async (role) => {
    show(role, [agentMessage('cm_1', [{ type: 'owner_message', message_id: 'cm_owner' }])]);
    const row = (await screen.findByText('Reply cm_1')).closest('[data-message-id]')!;
    expect(within(row as HTMLElement).getByText(new RegExp(`^${role} worked`, 'i'))).toBeTruthy();
    expect(within(row as HTMLElement).getByText(/Ran on Codex gpt-6/)).toBeTruthy();
  },
);

it('shows an owner message trigger once in the folded turn', async () => {
  const trigger = [{ type: 'owner_message', message_id: 'cm_owner' }];
  show('planner', [
    agentMessage('cm_1', trigger),
    agentMessage('cm_2', trigger, '2026-12-12T01:00:01Z'),
  ]);
  await screen.findByText('Reply cm_2');
  expect(screen.getAllByText('Your message')).toHaveLength(1);
  expect(
    within(document.querySelector('[data-message-id="cm_2"]') as HTMLElement).getByText(
      'Your message',
    ),
  ).toBeTruthy();
});

it('shows Start planning as the turn trigger', async () => {
  show('planner', [agentMessage('cm_1', [{ type: 'planning_request' }])]);
  await screen.findByText('Reply cm_1');
  expect(screen.getByText('Start planning')).toBeTruthy();
});

it('lists both wake events with their item IDs', async () => {
  show('producer', [
    agentMessage('cm_1', [
      {
        type: 'wake',
        events: [
          { type: 'run.ended', reason: 'Run finished', item_id: 'TST-2' },
          { type: 'question.answered', reason: 'You answered', item_id: 'TST-3' },
        ],
      },
    ]),
  ]);
  await screen.findByText('Reply cm_1');
  expect(screen.getByText('Woke for: TST-2 Run finished; TST-3 You answered')).toBeTruthy();
});

it('keeps a planner reply labelled Planner after the chat changes to Producer', async () => {
  show('producer', [
    {
      ...agentMessage('cm_1', [{ type: 'planning_request' }]),
      turn_role: 'planner',
    },
  ]);
  const row = (await screen.findByText('Reply cm_1')).closest('[data-message-id]')!;
  expect(within(row as HTMLElement).getByText(/^Planner worked/)).toBeTruthy();
});

it('does not move the trigger to a later reply when the page begins mid-turn', async () => {
  show('producer', [
    {
      ...agentMessage('cm_2', [{ type: 'owner_message', message_id: 'cm_owner' }]),
      turn_first_agent_message_id: 'cm_1',
    },
  ]);
  await screen.findByText('Reply cm_2');
  expect(screen.queryByText('Your message')).toBeNull();
});

it.each(['not-json', JSON.stringify([{ type: 'future_trigger' }])])(
  'explains an unknown trigger %s in plain words',
  async (trigger) => {
    show('planner', [{ ...agentMessage('cm_1', []), turn_trigger_json: trigger }]);
    await screen.findByText('Reply cm_1');
    expect(screen.getByText('Started by Docket')).toBeTruthy();
  },
);
