import { CompositeAttachmentAdapter, type AttachmentAdapter } from '@assistant-ui/react';
import { apiClient } from '../../app/queryClient';

const LIMIT = 10 * 1024 * 1024;
const IMAGE = 'png jpg jpeg gif webp'.split(' ');
const TEXT = 'md txt log json yaml yml csv ts tsx js mjs cjs css html sql sh ps1 py toml xml'.split(
  ' ',
);
const typeOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';
const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} bytes`
    : bytes < 1048576
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1048576).toFixed(bytes < LIMIT ? 1 : 0)} MB`;

export function createChatAttachmentAdapter(
  chatId: string,
  refuse: (message: string) => void,
): AttachmentAdapter {
  const pending = new Set<string>();
  const adapter = (accept: string, type: 'image' | 'document' | 'file'): AttachmentAdapter => ({
    accept,
    async add({ file }) {
      const name = file.name || 'The file';
      const ext = typeOf(name);
      const reason = /^\.env|\.(?:pem|key|pfx|p12)$/i.test(name)
        ? `${name} was not added because it can hold passwords or keys.`
        : !IMAGE.includes(ext) && ext !== 'pdf' && !TEXT.includes(ext)
          ? `${name} was not added. Attach pictures, PDFs or text files.`
          : file.size > LIMIT
            ? `${name} was not added. It is ${size(file.size)} and the limit is 10 MB.`
            : pending.size >= 10
              ? `${name} was not added. A message can hold 10 files.`
              : null;
      if (reason) {
        refuse(reason);
        throw new Error(reason);
      }
      const id = crypto.randomUUID();
      pending.add(id);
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
      pending.delete(attachment.id);
    },
    async send(attachment) {
      const result = await apiClient['chats.uploadAttachment']({
        params: { id: chatId },
        body: { file: attachment.file },
      });
      pending.delete(attachment.id);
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
  return new CompositeAttachmentAdapter([
    adapter(IMAGE.map((ext) => `.${ext}`).join(','), 'image'),
    adapter(['pdf', ...TEXT].map((ext) => `.${ext}`).join(','), 'document'),
    adapter('*', 'file'),
  ]);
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
