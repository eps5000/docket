import { CompositeAttachmentAdapter, type AttachmentAdapter } from '@assistant-ui/react';
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FILE_MAX_COUNT,
  chatFileSize,
  isSensitiveChatFileName,
} from '@docket/shared';
import { apiClient } from '../../app/queryClient';

const IMAGE = 'png jpg jpeg gif webp'.split(' ');
const TEXT = 'md txt log json yaml yml csv ts tsx js mjs cjs css html sql sh ps1 py toml xml'.split(
  ' ',
);
const typeOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';

export type ChatAttachmentAdapter = AttachmentAdapter & {
  trackRestored: (files: readonly { id: string; size: number }[]) => void;
  markSent: (ids: readonly string[]) => void;
  sizeOf: (id: string) => number | undefined;
};

export function createChatAttachmentAdapter(
  chatId: string,
  refuse: (message: string) => void,
): ChatAttachmentAdapter {
  // Includes restored Undo/failed-send chips as well as newly picked files.
  const active = new Map<string, number>();
  const adapter = (accept: string, type: 'image' | 'document' | 'file'): AttachmentAdapter => ({
    accept,
    async add({ file }) {
      const name = file.name || 'The file';
      const ext = typeOf(name);
      const reason = isSensitiveChatFileName(name)
        ? `${name} was not added because it can hold passwords or keys.`
        : !IMAGE.includes(ext) && ext !== 'pdf' && !TEXT.includes(ext)
          ? `${name} was not added. Attach pictures, PDFs or text files.`
          : file.size > CHAT_FILE_MAX_BYTES
            ? `${name} was not added. It is ${chatFileSize(file.size)} and the limit is 10 MB.`
            : active.size >= CHAT_FILE_MAX_COUNT
              ? `${name} was not added. A message can hold 10 files.`
              : null;
      if (reason) {
        refuse(reason);
        throw new Error(reason);
      }
      const id = crypto.randomUUID();
      active.set(id, file.size);
      return {
        id,
        type,
        name,
        contentType: file.type,
        file,
        status: { type: 'requires-action', reason: 'composer-send' },
      };
    },
    async remove(attachment) {
      active.delete(attachment.id);
      for (const part of attachment.content ?? [])
        if (part.type === 'file' && part.sourceType === 'id') active.delete(part.data);
    },
    async send(attachment) {
      const result = await apiClient['chats.uploadAttachment']({
        params: { id: chatId },
        body: { file: attachment.file },
      });
      const size = active.get(attachment.id);
      if (size !== undefined) {
        active.delete(attachment.id);
        active.set(result.attachment.id, size);
      }
      return {
        ...attachment,
        status: { type: 'complete' },
        content: [
          {
            type: 'file',
            filename: attachment.name,
            data: result.attachment.id,
            mimeType: result.attachment.mime,
            sourceType: 'id',
          },
        ],
      };
    },
  });
  const composite = new CompositeAttachmentAdapter([
    adapter(IMAGE.map((ext) => `.${ext}`).join(','), 'image'),
    adapter(['pdf', ...TEXT].map((ext) => `.${ext}`).join(','), 'document'),
    adapter('*', 'file'),
  ]);
  return Object.assign(composite, {
    trackRestored: (files: readonly { id: string; size: number }[]) => {
      for (const file of files) active.set(file.id, file.size);
    },
    markSent: (ids: readonly string[]) => {
      for (const id of ids) active.delete(id);
    },
    sizeOf: (id: string) => active.get(id),
  });
}

export function attachmentIds(message: {
  attachments?: readonly { content: readonly { type: string; data?: string }[] }[];
}): string[] {
  return (message.attachments ?? []).flatMap((attachment) =>
    attachment.content
      .filter((part) => part.type === 'file' && /^ca_[A-Za-z0-9]+$/.test(part.data ?? ''))
      .map((part) => part.data!),
  );
}
