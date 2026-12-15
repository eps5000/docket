// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatThread } from './ChatView';

const api = vi.hoisted(() => ({ upload: vi.fn(), send: vi.fn() }));
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
vi.mock('../../app/queryClient', () => ({
  apiClient: {
    'chats.uploadAttachment': api.upload,
    'chats.send': api.send,
    'chats.status': vi.fn().mockResolvedValue({
      chat: { id: 'ch_a_TST', status: 'idle', version: 1 },
      unread_count: 0,
      runner: null,
      default_agent: 'Codex',
    }),
  },
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function show() {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ChatThread
          read={{
            chat: {
              id: 'ch_a_TST',
              project_key: 'TST',
              scope: 'advisor',
              item_id: null,
              role: 'advisor',
              agent: 'Codex',
              model: null,
              agent_session_id: null,
              session_agent: null,
              status: 'idle',
              totals_json: '{}',
              version: 1,
              created_at: '',
              updated_at: '',
            },
            messages: [],
            cards: [],
            cards_next_after: null,
            next_before: null,
          }}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

it('offers file attachment in the Advisor composer', async () => {
  show();
  expect(await screen.findByRole('button', { name: 'Attach' })).toBeTruthy();
});

it('keeps a refused type out of the composer with the prototype wording', async () => {
  show();
  fireEvent.drop(document.querySelector('.chat-composer')!, {
    dataTransfer: {
      files: [new File(['x'], 'release.webm', { type: 'video/webm' })],
      types: ['Files'],
    },
  });
  expect(
    await screen.findByText('release.webm was not added. Attach pictures, PDFs or text files.'),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
});

it('sends a files-only message after assistant-ui uploads the attachment', async () => {
  api.upload.mockResolvedValue({
    attachment: { id: 'ca_test', name: 'notes.txt', mime: 'text/plain', size: 5, kind: 'text' },
  });
  api.send.mockResolvedValue({
    chat: { id: 'ch_a_TST', status: 'queued', version: 2 },
    message: {
      id: 'cm_test',
      chat_id: 'ch_a_TST',
      author: 'owner',
      kind: 'text',
      body: '',
      created_at: new Date().toISOString(),
      attachments: [
        { id: 'ca_test', name: 'notes.txt', mime: 'text/plain', size: 5, kind: 'text' },
      ],
    },
    turn: { id: 'ct_test', state: 'queued' },
    mutation_id: 'mut_test',
  });
  show();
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
        body: expect.objectContaining({ body: '', attachment_ids: ['ca_test'] }),
      }),
    ),
  );
});
