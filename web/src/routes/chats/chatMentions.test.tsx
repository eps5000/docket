// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatThread } from './ChatView';
import {
  draftRevision,
  forgetAcknowledgedDraft,
  readChatDraftMentions,
  rememberChatDraft,
  rememberChatDraftMentions,
} from './chatDraft';

const api = vi.hoisted(() => ({
  suggestions: vi.fn(),
  status: vi.fn(),
  upload: vi.fn(),
  send: vi.fn(),
  deleteMessage: vi.fn(),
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
    'chats.uploadAttachment': api.upload,
    'chats.send': api.send,
    'chats.deleteMessage': api.deleteMessage,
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
  sessionStorage.clear();
  api.suggestions.mockResolvedValue({
    code_folder: true,
    files: [{ kind: 'file', id: 'docs/UI_SPEC.md', label: 'UI_SPEC.md', description: 'docs' }],
    tickets: [{ kind: 'ticket', id: 'TST-2', label: 'TST-2', description: 'A ticket' }],
    documents: [{ kind: 'document', id: 'dv_abc', label: 'spec.md', description: 'TST-1' }],
  });
  api.status.mockResolvedValue({ chat, unread_count: 0, runner: null, default_agent: null });
  api.markRead.mockResolvedValue({ chat });
  api.send.mockImplementation(() => new Promise(() => undefined));
  api.deleteMessage.mockResolvedValue({ chat });
});
afterEach(cleanup);

function show(
  initialChat = chat,
  messages: ComponentProps<typeof ChatThread>['read']['messages'] = [],
) {
  const view = (activeChat: typeof chat) => (
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ChatThread key={activeChat.id} read={{ ...read, chat: activeChat, messages }} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const result = render(view(initialChat));
  return { ...result, switchTo: (activeChat: typeof chat) => result.rerender(view(activeChat)) };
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
  expect(api.send.mock.calls[0]?.[0]?.body.mentions).toEqual([
    { kind: 'ticket', id: 'TST-2', token: '@TST-2' },
  ]);
  expect(JSON.stringify(api.send.mock.calls[0]?.[0])).not.toContain('A ticket');
});

it('sends a selected mention and an uploaded file in the same message', async () => {
  api.upload.mockResolvedValue({
    attachment: { id: 'ca_notes', name: 'notes.txt', mime: 'text/plain', size: 5, kind: 'text' },
  });
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Mention' }));
  fireEvent.click(await screen.findByRole('option', { name: /TST-2/ }));
  fireEvent.drop(document.querySelector('.chat-composer')!, {
    dataTransfer: {
      files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })],
      types: ['Files'],
    },
  });
  expect(await screen.findByText('notes.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          attachment_ids: ['ca_notes'],
          mentions: [{ kind: 'ticket', id: 'TST-2', token: '@TST-2' }],
        }),
      }),
    ),
  );
});

it('retains chosen IDs through a chat switch and reload before sending', async () => {
  const view = show();
  fireEvent.click(screen.getByRole('button', { name: 'Mention' }));
  fireEvent.click(await screen.findByRole('option', { name: /TST-2/ }));
  const chosen = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the planner',
  }).value;
  view.switchTo({ ...chat, id: 'ch_e_TST-3' });
  view.switchTo(chat);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' }).value,
    ).toBe(chosen),
  );
  view.unmount();
  show();
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' }).value,
    ).toBe(chosen),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(api.send.mock.calls[0]?.[0]?.body.mentions).toEqual([
    { kind: 'ticket', id: 'TST-2', token: '@TST-2' },
  ]);
});

it('restores chosen IDs when a queued message is undone', async () => {
  const queued = {
    id: 'cm_queued',
    chat_id: chat.id,
    author: 'owner' as const,
    kind: 'text' as const,
    body: 'Check @TST-2',
    turn_id: 'ct_queued',
    ref_json: JSON.stringify([{ kind: 'ticket', id: 'TST-2', token: '@TST-2' }]),
    turn_state: 'queued' as const,
    created_at: '2026-12-15T00:00:00Z',
  };
  show(chat, [queued]);
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' }).value,
    ).toContain('@TST-2'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(api.send.mock.calls[0]?.[0]?.body.mentions).toEqual([
    { kind: 'ticket', id: 'TST-2', token: '@TST-2' },
  ]);
});

it('restores a queued mention and file together for resend', async () => {
  const file = {
    id: 'ca_queued',
    name: 'notes.txt',
    mime: 'text/plain',
    size: 5,
    kind: 'text' as const,
  };
  api.deleteMessage.mockResolvedValue({ chat, attachments: [file] });
  const queued = {
    id: 'cm_both',
    chat_id: chat.id,
    author: 'owner' as const,
    kind: 'text' as const,
    body: 'Check @TST-2',
    turn_id: 'ct_both',
    ref_json: JSON.stringify([{ kind: 'ticket', id: 'TST-2', token: '@TST-2' }]),
    attachments: [file],
    turn_state: 'queued' as const,
    created_at: '2026-12-15T00:00:00Z',
  };
  show(chat, [queued]);
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' }).value,
    ).toContain('@TST-2'),
  );
  expect(await screen.findByText('notes.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(api.send).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          attachment_ids: ['ca_queued'],
          mentions: [{ kind: 'ticket', id: 'TST-2', token: '@TST-2' }],
        }),
      }),
    ),
  );
});

it('keeps newer selected IDs when an older send acknowledges late', () => {
  rememberChatDraft(chat.id, 'First @TST-2');
  rememberChatDraftMentions(chat.id, [{ kind: 'ticket', id: 'TST-2', token: '@TST-2' }]);
  const sentRevision = draftRevision(chat.id);
  rememberChatDraft(chat.id, 'Next @docs/UI_SPEC.md');
  rememberChatDraftMentions(chat.id, [
    { kind: 'file', id: 'docs/UI_SPEC.md', token: '@docs/UI_SPEC.md' },
  ]);
  forgetAcknowledgedDraft(chat.id, 'First @TST-2', sentRevision);
  expect(readChatDraftMentions(chat.id)).toEqual([
    { kind: 'file', id: 'docs/UI_SPEC.md', token: '@docs/UI_SPEC.md' },
  ]);
});

it('uses the caret when editing an earlier mention and using Mention mid-message', async () => {
  show();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' });
  fireEvent.input(input, {
    target: { value: 'Check @TST-2 and later text', selectionStart: 11, selectionEnd: 11 },
  });
  await screen.findByRole('option', { name: /TST-2/ });
  input.setSelectionRange(7, 7);
  fireEvent.click(screen.getByRole('button', { name: 'Mention' }));
  await screen.findByRole('listbox', { name: 'Files, tickets and documents' });
  await screen.findByRole('group', { name: 'Files' });
  expect(input.value).toContain('Check @ @TST-2 and later text');
});

it('updates the query when the caret moves without typing and replaces only through the caret', async () => {
  show();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' });
  fireEvent.change(input, {
    target: { value: '@spec and later', selectionStart: 5, selectionEnd: 5 },
  });
  await screen.findByRole('option', { name: /spec.md/ });
  input.setSelectionRange(0, 0);
  fireEvent.select(input);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  input.setSelectionRange(2, 2);
  fireEvent.select(input);
  await screen.findByRole('option', { name: /spec.md/ });
  await waitFor(() =>
    expect(api.suggestions).toHaveBeenLastCalledWith({
      params: { id: chat.id },
      query: { q: 's' },
    }),
  );
  fireEvent.click(screen.getByRole('option', { name: /spec.md/ }));
  expect(input.value).toBe('@spec.md pec and later');
});

it('drops a deleted document selection before choosing another document with the same name', async () => {
  api.suggestions.mockResolvedValue({
    code_folder: true,
    files: [],
    tickets: [],
    documents: [
      { kind: 'document', id: 'dv_plan_a', label: 'plan.md', description: 'version A' },
      { kind: 'document', id: 'dv_plan_b', label: 'plan.md', description: 'version B' },
    ],
  });
  show();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' });
  fireEvent.change(input, { target: { value: 'Check @', selectionStart: 7, selectionEnd: 7 } });
  fireEvent.click(await screen.findByRole('option', { name: /plan.md.*version A/ }));
  expect(input.value).toContain('@plan.md');
  fireEvent.change(input, { target: { value: 'Check ', selectionStart: 6, selectionEnd: 6 } });
  expect(readChatDraftMentions(chat.id)).toEqual([]);
  fireEvent.change(input, { target: { value: 'Check @', selectionStart: 7, selectionEnd: 7 } });
  fireEvent.click(await screen.findByRole('option', { name: /plan.md.*version B/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(api.send.mock.calls[0]?.[0]?.body.mentions).toEqual([
    { kind: 'document', id: 'dv_plan_b', token: '@plan.md' },
  ]);
});

it('sends both selected documents when their visible names match', async () => {
  api.suggestions.mockResolvedValue({
    code_folder: true,
    files: [],
    tickets: [],
    documents: [
      { kind: 'document', id: 'dv_plan_a', label: 'plan.md', description: 'version A' },
      { kind: 'document', id: 'dv_plan_b', label: 'plan.md', description: 'version B' },
    ],
  });
  show();
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the planner' });
  fireEvent.change(input, { target: { value: 'Check @', selectionStart: 7, selectionEnd: 7 } });
  fireEvent.click(await screen.findByRole('option', { name: /plan.md.*version A/ }));
  const second = `${input.value}and @`;
  fireEvent.change(input, {
    target: { value: second, selectionStart: second.length, selectionEnd: second.length },
  });
  fireEvent.click(await screen.findByRole('option', { name: /plan.md.*version B/ }));
  expect(input.value.match(/@plan\.md/g)).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(api.send).toHaveBeenCalled());
  expect(api.send.mock.calls[0]?.[0]?.body.mentions).toEqual([
    { kind: 'document', id: 'dv_plan_a', token: '@plan.md' },
    { kind: 'document', id: 'dv_plan_b', token: '@plan.md' },
  ]);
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

it('hides sensitive file names even when a stale suggestion response contains them', async () => {
  api.suggestions.mockResolvedValue({
    code_folder: true,
    files: [
      { kind: 'file', id: 'README.md', label: 'README.md', description: 'project folder' },
      { kind: 'file', id: 'config/passwords.txt', label: 'passwords.txt', description: 'config' },
      { kind: 'file', id: 'src/key.ts', label: 'key.ts', description: 'src' },
      { kind: 'file', id: 'docs/.env.local', label: '.env.local', description: 'docs' },
    ],
    tickets: [],
    documents: [],
  });
  show();
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the planner' }), {
    target: { value: '@' },
  });
  const list = await screen.findByRole('listbox', { name: 'Files, tickets and documents' });
  await waitFor(() => expect(within(list).getByRole('option', { name: /README.md/ })).toBeTruthy());
  for (const name of ['passwords.txt', 'key.ts', '.env.local'])
    expect(
      within(list).queryByRole('option', { name: new RegExp(name.replace('.', '\\.')) }),
    ).toBeNull();
});
