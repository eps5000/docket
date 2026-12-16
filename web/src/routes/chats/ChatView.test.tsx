// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import { ChatView } from './ChatView';
import { applyChange } from '../../app/useLiveStream';
import { ConflictError, queryKeys } from '../../lib/api';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  page: vi.fn(),
  send: vi.fn(),
  stop: vi.fn(),
  status: vi.fn(),
  agent: vi.fn(),
  markRead: vi.fn(),
  needsYou: vi.fn(),
  decisions: vi.fn(),
  withdraw: vi.fn(),
  answer: vi.fn(),
}));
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
    'chats.status': api.status,
    'chats.selectAgent': api.agent,
    'chats.markRead': api.markRead,
    'needsYou.get': api.needsYou,
    'decisions.list': api.decisions,
    'decisions.withdraw': api.withdraw,
    'items.answer': api.answer,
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

beforeEach(() => {
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    unread_count: 0,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [{ name: 'codex', state: 'configured' }],
    },
    default_agent: 'codex',
  });
  api.markRead.mockResolvedValue({ chat });
});

function show(entry = '/', epicStatus = 'planning') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function CurrentLocation() {
    const location = useLocation();
    return <output data-testid="current-location">{location.pathname + location.search}</output>;
  }
  render(
    <MemoryRouter initialEntries={[entry]}>
      <QueryClientProvider client={client}>
        <ChatView epicId="TST-1" epicStatus={epicStatus} />
        <CurrentLocation />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return client;
}

it.each(['done', 'canceled'])('hides signed-out retry on a %s epic', async (epicStatus) => {
  const failed = {
    ...chat,
    agent: 'codex',
    status: 'failed',
    wait_reason: 'Claude is signed out. Run claude auth login in PowerShell.',
    retry_turn_id: 'ct_failed',
  };
  api.read.mockResolvedValue({ chat: failed, messages: [], next_before: null });
  api.status.mockResolvedValue({
    chat: failed,
    unread_count: 0,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'Claude', state: 'signed_out', sign_in: 'Run claude auth login in PowerShell.' },
        { name: 'codex', state: 'ready' },
      ],
    },
    default_agent: 'codex',
  });
  show('/', epicStatus);
  expect(await screen.findByText(/Claude is signed out.*claude auth login/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry with selected agent' })).toBeNull();
  expect(screen.queryByText(/Choose another working agent/)).toBeNull();
});

const card = (
  kind: 'decision' | 'question' | 'planning_form' | 'owner_step' | 'document' | 'item' | 'link',
  recordId: string,
  eventSeq: number,
) => ({
  kind,
  record_id: recordId,
  title: `${kind} record`,
  href: kind === 'document' ? '/documents/dv_1/view?name=spec.md' : '/items/TST-1',
  source_message_id: 'cm_1',
  turn_id: 'ct_1',
  event_seq: eventSeq,
});

it('shows reported turn tokens and estimated cost, with the chat total in the header', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle', cost_usd: 0.75 },
    messages: [
      {
        ...message('cm_cost', 'agent', 'Costed reply'),
        turn_usage_json: JSON.stringify({ input_tokens: 120, output_tokens: 30 }),
        turn_cost_usd: 0.02,
        turn_agent: 'Codex',
        turn_model: 'gpt-5',
        turn_started_at: '2026-12-12T01:00:00Z',
        turn_ended_at: '2026-12-12T01:00:10Z',
      },
    ],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'idle', cost_usd: 0.75 },
    unread_count: 0,
    runner: null,
    default_agent: null,
  });
  show();
  await screen.findByText('Costed reply');
  expect(await screen.findByText(/About \$0\.75 so far/)).toBeTruthy();
  expect(screen.getByText(/150 tokens, about \$0\.02/)).toBeTruthy();
});

it('labels missing turn and chat cost as not reported', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle', cost_usd: null },
    messages: [
      {
        ...message('cm_uncosted', 'agent', 'Unpriced reply'),
        turn_usage_json: null,
        turn_cost_usd: null,
        turn_ended_at: '2026-12-12T01:00:10Z',
      },
    ],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  show();
  await screen.findByText('Unpriced reply');
  expect(screen.queryByText(/About .* so far/)).toBeNull();
  expect(screen.getByText(/tokens not reported, cost not reported/)).toBeTruthy();
});

it('shows each saved record as a quiet linked line', async () => {
  const cards = [
    { ...card('decision', 'dec_1', 1), href: '/projects/TST/decisions?decision=dec_1' },
    card('question', 'q_1', 2),
    card('planning_form', 'q_2', 3),
    card('owner_step', 'TST-1', 4),
    card('document', 'doc_1', 5),
    card('item', 'TST-2', 6),
    { ...card('link', 'lnk_1', 7), href: '/items/TST-2' },
  ];
  cards[5]!.href = '/items/TST-2';
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [
      message('cm_2', 'agent', 'I recorded these.'),
      message('cm_1', 'owner', 'Please record them.'),
    ],
    cards,
    cards_next_after: null,
    next_before: null,
  });
  api.needsYou.mockResolvedValue({ for_you_now: [] });
  api.decisions.mockResolvedValue({ items: [], next_cursor: null });
  show();
  await screen.findByText('I recorded these.');
  for (const [index, record] of cards.entries()) {
    const row = document.querySelector(`[data-record-id="${record.record_id}"]`);
    expect(row?.getAttribute('data-card-kind')).toBe(record.kind);
    expect(row?.textContent).toContain(record.title);
    expect(row?.classList.contains('chat-record-open')).toBe(index === 1 || index === 2);
    const recordLink = screen.getByRole('link', { name: record.title });
    expect(recordLink.getAttribute('href')).toBe(record.href);
    fireEvent.click(recordLink);
    expect(screen.getByTestId('current-location').textContent).toBe(record.href);
    expect(row?.textContent).not.toContain('From your chat message');
  }
});

it('keeps cards from unloaded turns in an earlier-records group, then moves them into the loaded message', async () => {
  const oldCard = {
    ...card('document', 'doc_old', 1),
    source_message_id: 'cm_old',
    turn_id: 'ct_old',
  };
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [{ ...message('cm_new', 'agent', 'Latest reply'), turn_id: 'ct_new' }],
    cards: [oldCard],
    cards_next_after: null,
    next_before: 'before-new',
  });
  api.page.mockResolvedValue({
    chat,
    messages: [{ ...message('cm_old', 'agent', 'Older reply'), turn_id: 'ct_old' }],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  show();
  expect(await screen.findByRole('heading', { name: 'Earlier records' })).toBeTruthy();
  const oldRow = document.querySelector('[data-record-id="doc_old"]')!;
  expect(oldRow.closest('[data-message-id]')).toBeNull();
  expect(
    oldRow.compareDocumentPosition(screen.getByText('Latest reply')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  await screen.findByText('Older reply');
  await waitFor(() =>
    expect(
      document
        .querySelector('[data-record-id="doc_old"]')
        ?.closest('[data-message-id]')
        ?.getAttribute('data-message-id'),
    ).toBe('cm_old'),
  );
  expect(screen.queryByRole('heading', { name: 'Earlier records' })).toBeNull();
});

it('finds a source anchor across several older pages without taking focus from the composer', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_latest', 'agent', 'Latest reply')],
    cards: [],
    cards_next_after: null,
    next_before: 'page-1',
  });
  const pages = [
    { messages: [message('cm_middle', 'agent', 'Middle reply')], next_before: 'page-2' },
    { messages: [message('cm_older', 'agent', 'Older reply')], next_before: 'page-3' },
    { messages: [message('cm_target', 'owner', 'The source words')], next_before: null },
  ];
  let release: (() => void) | undefined;
  api.page.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { chat, cards: [], cards_next_after: null, ...pages.shift()! };
  });
  show('/items/TST-1?tab=chat&message=cm_target');
  const composer = await screen.findByRole('textbox', { name: 'Message the planner' });
  composer.focus();
  for (let page = 0; page < 3; page += 1) {
    await waitFor(() => expect(release).toBeTruthy());
    const next = release!;
    release = undefined;
    next();
  }
  await waitFor(() => expect(document.getElementById('chat-message-cm_target')).toBeTruthy());
  expect(document.getElementById('chat-message-cm_target')?.className).toContain(
    'chat-message-highlight',
  );
  expect(document.activeElement).toBe(composer);
  expect(api.page).toHaveBeenCalledTimes(3);
});

it('shows a new record after the 50-card cursor was exhausted and chat.updated arrives', async () => {
  const first = Array.from({ length: 50 }, (_, index) =>
    card('link', `lnk_${index + 1}`, index + 1),
  );
  const next = Array.from({ length: 10 }, (_, index) =>
    card('link', `lnk_${index + 51}`, index + 51),
  );
  api.read
    .mockResolvedValueOnce({
      chat: { ...chat, status: 'idle' },
      messages: [message('cm_2', 'agent', 'Records')],
      cards: first,
      cards_next_after: 50,
      next_before: null,
    })
    .mockResolvedValue({
      chat: { ...chat, status: 'idle', version: 5 },
      messages: [message('cm_2', 'agent', 'Records')],
      cards: first,
      cards_next_after: 50,
      next_before: null,
    });
  api.page
    .mockResolvedValueOnce({
      chat,
      messages: [],
      cards: next,
      cards_next_after: null,
      next_before: null,
    })
    .mockResolvedValue({
      chat,
      messages: [],
      cards: [card('link', 'lnk_61', 61)],
      cards_next_after: null,
      next_before: null,
    });
  const client = show();
  fireEvent.click(await screen.findByRole('button', { name: 'Show more records' }));
  await waitFor(() =>
    expect(document.querySelectorAll('[data-card-kind="link"]')).toHaveLength(60),
  );
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await waitFor(() => expect(document.querySelector('[data-record-id="lnk_61"]')).toBeTruthy());
  expect(api.page).toHaveBeenLastCalledWith({
    params: { id: chat.id },
    query: { cards_after: 60 },
  });
});

it('shows each outcome of a planning form with where it applies, and agreed rules apart (DKT-648)', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [],
    cards: [card('planning_form', 'q_2', 1)],
    cards_next_after: null,
    next_before: null,
  });
  api.needsYou.mockResolvedValue({
    for_you_now: [
      {
        kind: 'question',
        item_id: 'TST-1',
        question_id: 'q_2',
        asked_by: 'codex',
        form: {
          form: {
            kind: 'confirm_outcomes',
            outcomes: [
              { text: 'Share a list.', reach: 'epic' },
              { text: 'Ticked-off items go last.', reach: 'ticket', ticket: 'TST-4' },
              { text: 'Deleted things stay 30 days.', reach: 'all', question: 'q_9' },
            ],
          },
          options: [{ label: 'Confirm outcomes' }],
        },
      },
    ],
  });
  show();
  await screen.findByRole('button', { name: 'Confirm outcomes' });
  const [outcomes, rules] = screen.getAllByRole('list');
  expect(
    within(outcomes!)
      .getAllByRole('listitem')
      .map((li) => li.textContent),
  ).toEqual([
    'Share a list. Applies to this epic only',
    'Ticked-off items go last. Applies to TST-4 only',
  ]);
  expect(rules!.textContent).toContain('Deleted things stay 30 days. Rule for every project');
  expect(screen.getByText('Rules you already agreed to on the way')).toBeTruthy();
});

it('a changed outcomes form offers Request changes with what changed, and no Confirm (DKT-648)', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [],
    cards: [card('planning_form', 'q_2', 1)],
    cards_next_after: null,
    next_before: null,
  });
  const narrowed =
    'You answered its rule question for this epic only, so it applies to this epic now.';
  api.needsYou.mockResolvedValue({
    for_you_now: [
      {
        kind: 'question',
        item_id: 'TST-1',
        question_id: 'q_2',
        asked_by: 'codex',
        form: {
          form: {
            kind: 'confirm_outcomes',
            outcomes: [
              { text: 'Share a list.', reach: 'epic' },
              { text: 'Deleted things stay 30 days.', reach: 'epic', changed: narrowed },
            ],
          },
          options: [{ label: 'Confirm outcomes', recommended: true }, { label: 'Request changes' }],
        },
      },
    ],
  });
  api.answer.mockResolvedValue({ mutation_id: 'mut_answer' });
  show();
  const confirm = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Confirm outcomes',
  });
  expect(confirm.disabled).toBe(true);
  expect(
    screen.getByText(
      'These outcomes changed since the agent asked. Request changes so the agent asks again.',
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Request changes' }));
  await waitFor(() =>
    expect(api.answer).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: {
        question_id: 'q_2',
        option: 'Request changes',
        note: `These outcomes changed since the agent asked.\nOutcome 2: ${narrowed}`,
      },
    }),
  );
});

it('answers a question and planning form through owner routes and withdraws only a cited chat decision', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_2', 'agent', 'Records'), message('cm_1', 'owner', 'My words')],
    cards: [
      card('decision', 'dec_1', 1),
      card('question', 'q_1', 2),
      card('planning_form', 'q_2', 3),
    ],
    cards_next_after: null,
    next_before: null,
  });
  api.needsYou.mockResolvedValue({
    for_you_now: [
      { kind: 'question', item_id: 'TST-1', question_id: 'q_1', asked_by: 'codex', form: null },
      {
        kind: 'question',
        item_id: 'TST-1',
        question_id: 'q_2',
        asked_by: 'codex',
        form: {
          form: { kind: 'confirm_outcomes', outcomes: 'Ship it' },
          options: [{ label: 'Confirm outcomes' }],
        },
      },
    ],
  });
  api.decisions.mockResolvedValue({
    items: [
      {
        id: 'dec_1',
        status: 'active',
        version: 2,
        chat_provenance: { kind: 'owner_words_via_chat', message_id: 'cm_1', chat_id: chat.id },
      },
    ],
    next_cursor: null,
  });
  api.answer.mockResolvedValue({ mutation_id: 'mut_answer' });
  api.withdraw.mockResolvedValue({ mutation_id: 'mut_withdraw' });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Answer q_1' }));
  fireEvent.change(screen.getByRole('textbox', { name: /Your answer/ }), {
    target: { value: 'Yes' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  await waitFor(() =>
    expect(api.answer).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { question_id: 'q_1', text: 'Yes' },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Confirm outcomes' }));
  await waitFor(() =>
    expect(api.answer).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { question_id: 'q_2', option: 'Confirm outcomes' },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Undo dec_1' }));
  await waitFor(() =>
    expect(api.withdraw).toHaveBeenCalledWith({
      params: { id: 'dec_1' },
      body: { reason: expect.any(String), expected_version: 2 },
    }),
  );
});

it('offers the exact planning-set approval option through the owner answer route', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [
      message('cm_2', 'agent', 'Planning set'),
      message('cm_1', 'owner', 'Please show it'),
    ],
    cards: [card('planning_form', 'q_approval', 1)],
    cards_next_after: null,
    next_before: null,
  });
  api.needsYou.mockResolvedValue({
    for_you_now: [
      {
        kind: 'question',
        item_id: 'TST-1',
        question_id: 'q_approval',
        asked_by: 'codex',
        form: {
          options: [{ label: 'Approve planning set' }, { label: 'Request changes' }],
          form: {
            kind: 'approve_planning_set',
            documents: [{ name: 'spec.md', document_version_id: 'dv_spec' }],
          },
        },
      },
    ],
  });
  api.answer.mockResolvedValue({ mutation_id: 'mut_approval' });
  show();
  expect(await screen.findByRole('link', { name: 'spec.md' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Approve planning set' }));
  await waitFor(() =>
    expect(api.answer).toHaveBeenCalledWith({
      params: { id: 'TST-1' },
      body: { question_id: 'q_approval', option: 'Approve planning set' },
    }),
  );
});

it('does not present Undo for an agent decision without verified owner-chat provenance', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_2', 'agent', 'Independent decision')],
    cards: [card('decision', 'dec_2', 1), card('decision', 'dec_3', 2)],
    cards_next_after: null,
    next_before: null,
  });
  api.decisions.mockResolvedValue({
    items: [
      { id: 'dec_2', status: 'active', version: 1, authority: 'agent' },
      { id: 'dec_3', status: 'active', version: 1, authority: 'agent' },
    ],
    next_cursor: null,
  });
  show();
  expect(await screen.findByRole('button', { name: 'Confirm dec_2' })).toBeTruthy();
  expect(await screen.findByRole('button', { name: 'Confirm dec_3' })).toBeTruthy();
  expect(api.decisions).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Undo dec_2' })).toBeNull();
});

it('scrolls to and highlights the message named by the URL', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_2', 'agent', 'Later'), message('cm_1', 'owner', 'Target')],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  show('/items/TST-1?tab=chat&message=cm_1');
  await screen.findByText('Target');
  await waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(
    document
      .querySelector('[data-message-id="cm_1"]')
      ?.classList.contains('chat-message-highlight'),
  ).toBe(true);
  expect(document.getElementById('chat-message-cm_1')).toBeTruthy();
});

it('pages to an older source message before highlighting it', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_2', 'agent', 'Latest')],
    cards: [],
    cards_next_after: null,
    next_before: 'cm_2',
  });
  api.page.mockResolvedValue({
    messages: [message('cm_1', 'owner', 'Older target')],
    cards: [],
    cards_next_after: null,
    next_before: null,
  });
  show('/items/TST-1?tab=chat&message=cm_1');
  await screen.findByText('Older target');
  await waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(api.page).toHaveBeenCalledWith({ params: { id: chat.id }, query: { before: 'cm_2' } });
  expect(
    document
      .querySelector('[data-message-id="cm_1"]')
      ?.classList.contains('chat-message-highlight'),
  ).toBe(true);
});

it('loads another bounded card page without duplicating records', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_2', 'agent', 'Recorded'), message('cm_1', 'owner', 'My words')],
    cards: [card('item', 'TST-2', 1)],
    cards_next_after: 1,
    next_before: null,
  });
  api.page.mockResolvedValue({
    messages: [],
    cards: [card('item', 'TST-2', 1), card('link', 'lnk_2', 2)],
    cards_next_after: null,
    next_before: null,
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: 'Show more records' }));
  await waitFor(() => expect(document.querySelectorAll('[data-card-kind]')).toHaveLength(2));
  expect(api.page).toHaveBeenCalledWith({ params: { id: chat.id }, query: { cards_after: 1 } });
  expect(screen.queryByRole('button', { name: 'Show more records' })).toBeNull();
});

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
  expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
});

it('shows only the empty state when a chat has no messages or earlier page', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'empty' },
    messages: [],
    next_before: null,
  });
  show();
  expect(await screen.findByText('Start a chat with the planner.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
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
  expect(
    screen.getByRole('button', { name: 'Show earlier messages' }).hasAttribute('disabled'),
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  await screen.findByText('Third');
  expect(ids()).toEqual(['cm_3', 'cm_4', 'cm_5', 'cm_6']);
  const lastPageButton = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Show earlier messages',
  });
  lastPageButton.focus();
  await userEvent.keyboard('{Enter}');
  await screen.findByText('First');
  expect(ids()).toEqual(['cm_1', 'cm_2', 'cm_3', 'cm_4', 'cm_5', 'cm_6']);
  expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Chat messages' }));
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

it('shows idle, replying, waiting with reset, and runner off without hiding messages', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [message('cm_1', 'agent', 'Kept reply')],
    next_before: null,
  });
  const client = show();
  expect(await screen.findByText('Kept reply')).toBeTruthy();
  expect(screen.queryByText('Idle')).toBeNull();
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'running' },
    unread_count: 0,
    runner: { version: 'test', last_seen_at: new Date().toISOString(), agents: [] },
    default_agent: null,
  });
  await client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) });
  expect(await screen.findByText(/Planner is working/)).toBeTruthy();
  api.status.mockResolvedValue({
    chat: {
      ...chat,
      status: 'waiting',
      wait_reason: 'codex usage limit until 2026-12-13T14:00:00Z',
    },
    unread_count: 0,
    runner: { version: 'test', last_seen_at: new Date().toISOString(), agents: [] },
    default_agent: null,
  });
  await client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) });
  expect(await screen.findByText(/Waiting:.*codex.*usage limit.*Dec/)).toBeTruthy();
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'queued' },
    unread_count: 0,
    runner: null,
    default_agent: null,
  });
  await client.invalidateQueries({ queryKey: queryKeys.chat(chat.id) });
  expect(await screen.findByText("This chat can't run right now")).toBeTruthy();
  expect(screen.getByText(/Your messages are kept/)).toBeTruthy();
  expect(screen.getByText('Kept reply')).toBeTruthy();
});

it('lists working agents and changes an existing chat through a guarded owner route', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    messages: [],
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'idle' },
    unread_count: 0,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'codex', state: 'auth_unknown' },
        { name: 'claude', state: 'signed_out' },
      ],
    },
    default_agent: 'codex',
  });
  api.agent.mockResolvedValue({ chat: { ...chat, agent: 'codex', version: 5 } });
  show();
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Runs on' });
  expect(Array.from(picker.options, (option) => option.textContent)).toContain('codex');
  expect(Array.from(picker.options, (option) => option.textContent)).toContain(
    'claude · signed out',
  );
  expect(Array.from(picker.options).find((option) => option.value === 'claude')?.disabled).toBe(
    true,
  );
  fireEvent.change(picker, { target: { value: 'codex' } });
  await waitFor(() =>
    expect(api.agent).toHaveBeenCalledWith(
      expect.objectContaining({
        params: { id: chat.id },
        body: { agent: 'codex', expected_version: 4, idempotency_key: expect.any(String) },
      }),
    ),
  );
});

it('picks an agent before the first message and sends it with the empty chat version', async () => {
  api.read.mockResolvedValue({
    chat: { ...chat, status: 'empty', version: 0 },
    messages: [],
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat: { ...chat, status: 'empty', version: 0 },
    unread_count: 0,
    runner: {
      version: 'test',
      last_seen_at: new Date().toISOString(),
      agents: [
        { name: 'codex', state: 'configured' },
        { name: 'claude', state: 'ready' },
      ],
    },
    default_agent: 'codex',
  });
  api.send.mockResolvedValue({
    chat: { ...chat, version: 1 },
    message: message('cm_first', 'owner', 'Start'),
    turn: {},
  });
  show();
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', {
    name: 'Runs on',
  });
  fireEvent.change(picker, { target: { value: 'claude' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the planner' }), {
    target: { value: 'Start' },
  });
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message the planner' }), { key: 'Enter' });
  await waitFor(() =>
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ agent: 'claude', expected_version: 0 }),
      }),
    ),
  );
});

it('keeps a newer unread status when an earlier read mark resolves late', async () => {
  api.read.mockResolvedValue({
    chat,
    messages: [message('cm_old', 'agent', 'Earlier reply')],
    next_before: null,
  });
  const initial = {
    chat,
    unread_count: 1,
    latest_agent_message_id: 'cm_old',
    runner: null,
    default_agent: null,
  };
  const newer = {
    chat: { ...chat, version: 6 },
    unread_count: 1,
    latest_agent_message_id: 'cm_later',
    runner: null,
    default_agent: null,
  };
  api.status.mockResolvedValueOnce(initial).mockResolvedValue(newer);
  let resolveMark!: (value: { chat: typeof chat }) => void;
  api.markRead.mockReturnValue(
    new Promise((resolve) => {
      resolveMark = resolve;
    }),
  );
  const client = show();
  await waitFor(() => expect(api.markRead).toHaveBeenCalledTimes(1));
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await waitFor(() =>
    expect(client.getQueryData<typeof newer>(queryKeys.chatStatus(chat.id))?.chat.version).toBe(6),
  );
  resolveMark({ chat: { ...chat, version: 5 } });
  await waitFor(() =>
    expect(client.getQueryData<typeof newer>(queryKeys.chatStatus(chat.id))?.unread_count).toBe(1),
  );
  expect(client.getQueryData<typeof newer>(queryKeys.chatStatus(chat.id))?.chat.version).toBe(6);
});

it('tries once on a later heartbeat after bounded read-mark retries exhaust', async () => {
  api.read.mockResolvedValue({
    chat,
    messages: [message('cm_new', 'agent', 'New reply')],
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat,
    unread_count: 1,
    latest_agent_message_id: 'cm_new',
    runner: null,
    default_agent: null,
  });
  api.markRead.mockRejectedValue(new Error('offline'));
  const client = show();
  await waitFor(() => expect(api.markRead).toHaveBeenCalledTimes(4), { timeout: 6500 });
  const readsBeforeEvent = api.status.mock.calls.length;
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  await waitFor(() => expect(api.status).toHaveBeenCalledTimes(readsBeforeEvent + 1));
  await waitFor(() => expect(api.markRead).toHaveBeenCalledTimes(5), { timeout: 2500 });
});

it('marks only an agent reply present in the rendered transcript', async () => {
  api.read
    .mockResolvedValueOnce({
      chat,
      messages: [message('cm_old', 'agent', 'Earlier reply')],
      next_before: null,
    })
    .mockResolvedValue({
      chat: { ...chat, version: 5 },
      messages: [
        message('cm_new', 'agent', 'New reply'),
        message('cm_old', 'agent', 'Earlier reply'),
      ],
      next_before: null,
    });
  api.status.mockResolvedValue({
    chat,
    unread_count: 1,
    latest_agent_message_id: 'cm_new',
    runner: { version: 'test', last_seen_at: new Date().toISOString(), agents: [] },
    default_agent: null,
  });
  const client = show();
  expect(await screen.findByText('Earlier reply')).toBeTruthy();
  await waitFor(() => expect(api.status).toHaveBeenCalled());
  expect(api.markRead).not.toHaveBeenCalled();
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  expect(await screen.findByText('New reply')).toBeTruthy();
  await waitFor(() => expect(api.markRead).toHaveBeenCalledTimes(1));
  expect(api.markRead.mock.calls[0]?.[0]).toEqual(
    expect.objectContaining({ body: expect.objectContaining({ message_id: 'cm_new' }) }),
  );
});

it('retries a failed read mark with a fresh key after the reply is visible', async () => {
  api.read.mockResolvedValue({
    chat,
    messages: [message('cm_new', 'agent', 'New reply')],
    next_before: null,
  });
  api.status.mockResolvedValue({
    chat,
    unread_count: 1,
    latest_agent_message_id: 'cm_new',
    runner: { version: 'test', last_seen_at: new Date().toISOString(), agents: [] },
    default_agent: null,
  });
  api.markRead
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ chat: { ...chat, version: 5 } });
  show();
  expect(await screen.findByText('New reply')).toBeTruthy();
  await waitFor(() => expect(api.markRead).toHaveBeenCalledTimes(2), { timeout: 3000 });
  expect(api.markRead.mock.calls[0]?.[0].body.idempotency_key).not.toBe(
    api.markRead.mock.calls[1]?.[0].body.idempotency_key,
  );
});

it('refreshes status on chat.updated without a recurring status poll', async () => {
  api.read.mockResolvedValue({ chat, messages: [], next_before: null });
  api.status
    .mockResolvedValueOnce({
      chat: { ...chat, status: 'idle' },
      unread_count: 0,
      runner: { version: 'test', last_seen_at: new Date().toISOString(), agents: [] },
      default_agent: null,
    })
    .mockResolvedValue({
      chat: { ...chat, status: 'queued' },
      unread_count: 0,
      runner: null,
      default_agent: null,
    });
  const client = show();
  expect(await screen.findByText('Chat with the planner')).toBeTruthy();
  expect(screen.queryByText("This chat can't run right now")).toBeNull();
  expect(
    (
      client.getQueryCache().find({ queryKey: queryKeys.chatStatus(chat.id) })?.options as {
        refetchInterval?: unknown;
      }
    )?.refetchInterval,
  ).toBeUndefined();
  applyChange(
    client,
    JSON.stringify({ type: 'chat.updated', objects: [{ kind: 'chat', id: chat.id }] }),
  );
  expect(await screen.findByText("This chat can't run right now")).toBeTruthy();
  expect(api.status).toHaveBeenCalledTimes(2);
});

it('refreshes once when a runner heartbeat expires without another event', async () => {
  api.read.mockResolvedValue({ chat, messages: [], next_before: null });
  api.status
    .mockResolvedValueOnce({
      chat: { ...chat, status: 'queued' },
      unread_count: 0,
      runner: {
        version: 'test',
        last_seen_at: new Date(Date.now() - 149_700).toISOString(),
        agents: [],
      },
      default_agent: null,
    })
    .mockResolvedValue({
      chat: { ...chat, status: 'queued' },
      unread_count: 0,
      runner: null,
      default_agent: null,
    });
  show();
  expect(await screen.findByText('Waiting to reply')).toBeTruthy();
  expect(
    await screen.findByText("This chat can't run right now", {}, { timeout: 3000 }),
  ).toBeTruthy();
  expect(api.status).toHaveBeenCalledTimes(2);
});
