// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Attachment, PendingAttachment } from '@assistant-ui/react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatThread } from './ChatView';
import { createChatAttachmentAdapter } from './chatAttachmentAdapter';
import { ApiError } from '../../lib/api';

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

it('refuses disguised credential file names before upload', async () => {
  const refused: string[] = [];
  const adapter = createChatAttachmentAdapter('ch_a_TST', (reason) => refused.push(reason));
  for (const name of [
    'private.key.txt',
    'credentials.json',
    'id_rsa.txt',
    'service-account.json',
    '.npmrc.txt',
  ])
    await expect(adapter.add({ file: new File(['value'], name) })).rejects.toThrow(
      `${name} was not added because it can hold passwords or keys.`,
    );
  expect(refused).toHaveLength(5);
  expect(api.upload).not.toHaveBeenCalled();
});

it('releases each uploaded file slot after repeated successful sends', async () => {
  const adapter = createChatAttachmentAdapter('ch_a_TST', () => {});
  for (let index = 0; index < 12; index++) {
    const id = `ca_sent${index}`;
    api.upload.mockResolvedValueOnce({
      attachment: { id, name: `note-${index}.txt`, mime: 'text/plain', size: 4, kind: 'text' },
    });
    const local = (await adapter.add({
      file: new File(['note'], `note-${index}.txt`),
    })) as PendingAttachment;
    const uploaded = await adapter.send(local);
    expect(adapter.sizeOf(local.id)).toBeUndefined();
    expect(adapter.sizeOf(id)).toBe(4);
    adapter.markSent([id]);
    expect(adapter.sizeOf(id)).toBeUndefined();
    expect(uploaded.content).toContainEqual(expect.objectContaining({ data: id }));
  }
});

it('counts a failed-send restore only once alongside new files', async () => {
  const adapter = createChatAttachmentAdapter('ch_a_TST', () => {});
  api.upload.mockResolvedValueOnce({
    attachment: { id: 'ca_failed', name: 'failed.txt', mime: 'text/plain', size: 4, kind: 'text' },
  });
  const local = (await adapter.add({
    file: new File(['note'], 'failed.txt'),
  })) as PendingAttachment;
  await adapter.send(local);
  adapter.trackRestored([{ id: 'ca_failed', size: 4 }]);
  expect(adapter.sizeOf(local.id)).toBeUndefined();
  expect(adapter.sizeOf('ca_failed')).toBe(4);
  for (let index = 0; index < 9; index++)
    await adapter.add({ file: new File(['note'], `new-${index}.txt`) });
  await expect(adapter.add({ file: new File(['note'], 'eleventh.txt') })).rejects.toThrow(
    'eleventh.txt was not added. A message can hold 10 files.',
  );
});

it('releases an uploaded file slot when its chip is removed', async () => {
  const adapter = createChatAttachmentAdapter('ch_a_TST', () => {});
  api.upload.mockResolvedValueOnce({
    attachment: {
      id: 'ca_removed',
      name: 'removed.txt',
      mime: 'text/plain',
      size: 4,
      kind: 'text',
    },
  });
  const local = (await adapter.add({
    file: new File(['note'], 'removed.txt'),
  })) as PendingAttachment;
  const uploaded = await adapter.send(local);
  await adapter.remove(uploaded);
  expect(adapter.sizeOf('ca_removed')).toBeUndefined();
});

it('counts restored files with their sizes alongside newly chosen files', async () => {
  const refused: string[] = [];
  const adapter = createChatAttachmentAdapter('ch_a_TST', (reason) => refused.push(reason));
  adapter.trackRestored(
    Array.from({ length: 5 }, (_, index) => ({ id: `ca_restored${index}`, size: 2048 })),
  );
  expect(adapter.sizeOf('ca_restored0')).toBe(2048);
  const added: Attachment[] = [];
  for (let index = 0; index < 5; index++)
    added.push(
      (await adapter.add({ file: new File(['note'], `note-${index}.txt`) })) as Attachment,
    );
  expect(adapter.sizeOf(added[0]!.id)).toBe(4);
  await expect(adapter.add({ file: new File(['note'], 'eleventh.txt') })).rejects.toThrow(
    'eleventh.txt was not added. A message can hold 10 files.',
  );
  expect(refused).toHaveLength(1);
  await adapter.remove(added[0]!);
  expect(await adapter.add({ file: new File(['note'], 'replacement.txt') })).toMatchObject({
    name: 'replacement.txt',
  });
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

it('restores an uploaded file with its size when sending the message fails', async () => {
  api.upload.mockResolvedValue({
    attachment: { id: 'ca_failed', name: 'notes.txt', mime: 'text/plain', size: 5, kind: 'text' },
  });
  api.send.mockRejectedValue(new Error('offline'));
  show();
  fireEvent.drop(document.querySelector('.chat-composer')!, {
    dataTransfer: {
      files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })],
      types: ['Files'],
    },
  });
  expect(await screen.findByText('notes.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Could not send the message. Try again.')).toBeTruthy();
  expect(screen.getByText('5 bytes')).toBeTruthy();
  expect(
    screen.getByText(
      'This file goes to Codex and, if a usage limit switches agents, to the next agent.',
    ),
  ).toBeTruthy();
});

it('says multiple attached files can reach the next agent after a usage-limit switch', async () => {
  show();
  fireEvent.drop(document.querySelector('.chat-composer')!, {
    dataTransfer: {
      files: [
        new File(['one'], 'first.txt', { type: 'text/plain' }),
        new File(['two'], 'second.txt', { type: 'text/plain' }),
      ],
      types: ['Files'],
    },
  });
  expect(await screen.findByText('first.txt')).toBeTruthy();
  expect(await screen.findByText('second.txt')).toBeTruthy();
  expect(
    screen.getByText(
      'These files go to Codex and, if a usage limit switches agents, to the next agent.',
    ),
  ).toBeTruthy();
});

it('explains a full queued reply and keeps its text and file ready to retry', async () => {
  api.upload.mockResolvedValue({
    attachment: { id: 'ca_wait', name: 'later.txt', mime: 'text/plain', size: 5, kind: 'text' },
  });
  api.send.mockRejectedValue(
    new ApiError('chats.send', 400, {
      code: 'validation',
      message:
        'This queued reply already has 100 MB of files. Wait for it to start, then send again.',
    }),
  );
  show();
  const input = screen.getByRole('textbox', { name: 'Message the advisor' });
  fireEvent.change(input, { target: { value: 'Please use this later' } });
  fireEvent.drop(document.querySelector('.chat-composer')!, {
    dataTransfer: {
      files: [new File(['later'], 'later.txt', { type: 'text/plain' })],
      types: ['Files'],
    },
  });
  expect(await screen.findByText('later.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Wait for it to start, then send again.',
  );
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe('Please use this later'));
  expect(screen.getByText('later.txt')).toBeTruthy();
  expect(screen.getByText('5 bytes')).toBeTruthy();
});
