/** DKT-760: private chat file storage. Paths are relative to the backed-up docs volume. */
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FILE_MAX_COUNT,
  CHAT_TURN_MAX_FILE_BYTES,
  chatFileSize,
  isSensitiveChatFileName,
  ToolError,
} from '@docket/shared';
import type { ReadContext, ServiceDeps, StagedFile } from './contracts.js';
import type { WriteContext } from './write.js';
import { newId } from './ids.js';
import { chatsService } from './chats.js';
import { extractPdfText, type PdfTextRendition } from './pdf-text.js';

const LIMIT = CHAT_FILE_MAX_BYTES;
const MAX = CHAT_FILE_MAX_COUNT;
const image = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
]);
const textExtensions = new Set(
  'md txt log json yaml yml csv ts tsx js mjs cjs css html sql sh ps1 py toml xml'.split(' '),
);
export type ChatAttachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'pdf' | 'text';
};
type Row = ChatAttachment & {
  chat_id: string;
  message_id: string | null;
  recipient_agent: string | null;
  path: string;
  pdf_text: string | null;
  pdf_reason: string | null;
  created_at: string;
};
const message = (name: string, why: string) => `${name} was not added. ${why}`;
const publicRow = ({ id, name, mime, size, kind }: Row): ChatAttachment => ({
  id,
  name,
  mime,
  size,
  kind,
});

function classify(staged: StagedFile): {
  name: string;
  mime: string;
  kind: ChatAttachment['kind'];
} {
  const name = staged.original_name;
  if (
    name.length < 1 ||
    name.length > 120 ||
    /[/\\]/.test(name) ||
    [...name].some((character) => character.charCodeAt(0) < 32)
  )
    throw new ToolError(
      'validation',
      message(name || 'The file', 'Use a file name of at most 120 characters.'),
    );
  if (isSensitiveChatFileName(name))
    throw new ToolError(
      'validation',
      `${name} was not added because it can hold passwords or keys.`,
    );
  const ext = name.split('.').pop()!.toLowerCase();
  const kind = image.has(ext)
    ? 'image'
    : ext === 'pdf'
      ? 'pdf'
      : textExtensions.has(ext)
        ? 'text'
        : null;
  if (!kind)
    throw new ToolError('validation', message(name, 'Attach pictures, PDFs or text files.'));
  if (staged.size > LIMIT)
    throw new ToolError(
      'validation',
      message(name, `It is ${chatFileSize(staged.size)} and the limit is 10 MB.`),
    );
  const bytes = readFileSync(staged.path);
  if (kind === 'pdf' && !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))
    throw new ToolError('validation', message(name, 'The file is not a readable PDF.'));
  if (kind === 'image') {
    const valid =
      ext === 'png'
        ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : ext === 'jpg' || ext === 'jpeg'
          ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
          : ext === 'gif'
            ? /^GIF8[79]a/.test(bytes.toString('ascii', 0, 6))
            : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!valid) throw new ToolError('validation', message(name, 'The picture could not be read.'));
  }
  if (kind === 'text') {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ToolError('validation', message(name, 'The text file must be UTF-8.'));
    }
  }
  return {
    name,
    mime:
      kind === 'image'
        ? image.get(ext)!
        : kind === 'pdf'
          ? 'application/pdf'
          : 'text/plain; charset=utf-8',
    kind,
  };
}

function assertChat(r: ReadContext, chatId: string) {
  if (chatId.startsWith('ch_a_')) return chatsService.advisor(r, chatId.slice(5)).chat;
  else if (chatId.startsWith('ch_e_')) return chatsService.epic(r, chatId.slice(5)).chat;
  else throw new ToolError('not_found', 'No chat with that ID.');
}

export function createChatAttachmentsService(deps: ServiceDeps) {
  const fullPath = (path: string) => {
    const docs = resolve(deps.config.paths.docs);
    const full = resolve(docs, path);
    const rel = relative(docs, full);
    if (!rel || rel.startsWith('..') || isAbsolute(rel))
      throw new ToolError('internal', 'Attachment path escapes the data volume.');
    return full;
  };
  return {
    async pdfRendition(staged: StagedFile): Promise<PdfTextRendition | null> {
      if (staged.size > LIMIT || !staged.original_name.toLowerCase().endsWith('.pdf')) return null;
      const bytes = readFileSync(staged.path);
      return bytes.subarray(0, 5).toString() === '%PDF-' ? extractPdfText(bytes) : null;
    },
    upload(
      w: WriteContext,
      chatId: string,
      staged: StagedFile,
      pdfRendition: PdfTextRendition | null = null,
    ): ChatAttachment {
      const chat = assertChat(w, chatId);
      const info = classify(staged);
      // A pending upload is only a candidate for the next message. A removed
      // chip or failed send must not consume a later message's ten-file budget.
      const id = newId('ca');
      const path = `${chat.project_key}/chat-attachments/${id}`;
      const full = fullPath(path);
      mkdirSync(dirname(full), { recursive: true });
      renameSync(staged.path, full);
      w.insert('chat_attachments', {
        id,
        chat_id: chatId,
        message_id: null,
        recipient_agent: null,
        name: info.name,
        mime: info.mime,
        kind: info.kind,
        size: staged.size,
        sha256: staged.sha256,
        path,
        pdf_text: info.kind === 'pdf' ? (pdfRendition?.text ?? null) : null,
        pdf_reason:
          info.kind === 'pdf'
            ? pdfRendition
              ? pdfRendition.reason === 'reading the PDF took too long'
                ? null
                : pdfRendition.reason
              : 'the PDF could not be read'
            : null,
        created_at: w.now,
      });
      w.event({
        type: 'chat.updated',
        summary: 'Owner chose a chat file',
        project_key: chat.project_key,
        objects: [{ kind: 'chat', id: chatId }],
        data: { attachment_id: id, state: 'pending' },
      });
      return { id, ...info, size: staged.size };
    },
    attach(
      w: WriteContext,
      chatId: string,
      messageId: string,
      ids: string[],
      agent: string | null,
      turnId: string,
    ) {
      if (ids.length > MAX || new Set(ids).size !== ids.length)
        throw new ToolError('validation', 'A message can hold 10 files.');
      if (ids.length && !agent)
        throw new ToolError('validation', 'Choose an agent before sending files.');
      const rows: Row[] = [];
      for (const id of ids) {
        const row = w.db.sqlite
          .prepare(
            'SELECT * FROM chat_attachments WHERE id = ? AND chat_id = ? AND message_id IS NULL',
          )
          .get(id, chatId) as Row | undefined;
        if (!row)
          throw new ToolError(
            'validation',
            'Choose files uploaded for this chat and not sent before.',
          );
        if (row.size > LIMIT || !['image', 'pdf', 'text'].includes(row.kind))
          throw new ToolError('validation', 'A file no longer meets the chat limit.');
        rows.push(row);
      }
      const queuedBytes = w.db.sqlite
        .prepare(
          `SELECT COALESCE(SUM(a.size),0) AS size FROM chat_attachments a
           JOIN chat_messages m ON m.id = a.message_id
           WHERE m.author = 'owner' AND m.turn_id IN
             (?, (SELECT retry_of FROM chat_turns WHERE id = ?))`,
        )
        .get(turnId, turnId) as { size: number };
      if (
        queuedBytes.size + rows.reduce((total, row) => total + row.size, 0) >
        CHAT_TURN_MAX_FILE_BYTES
      )
        throw new ToolError(
          'validation',
          'This queued reply already has 100 MB of files. Wait for it to start, then send again.',
        );
      for (const row of rows)
        w.update('chat_attachments', row.id, { message_id: messageId, recipient_agent: agent });
      return rows.map(publicRow);
    },
    release(w: WriteContext, messageId: string) {
      const rows = w.db.sqlite
        .prepare('SELECT * FROM chat_attachments WHERE message_id = ? ORDER BY created_at,id')
        .all(messageId) as Row[];
      for (const row of rows)
        w.update('chat_attachments', row.id, { message_id: null, recipient_agent: null });
      return rows.map(publicRow);
    },
    forMessages(r: ReadContext, ids: string[]) {
      const found = new Map<string, ChatAttachment[]>();
      if (!ids.length) return found;
      const rows = r.db.sqlite
        .prepare(
          `SELECT * FROM chat_attachments WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at,id`,
        )
        .all(...ids) as Row[];
      for (const row of rows)
        found.set(row.message_id!, [...(found.get(row.message_id!) ?? []), publicRow(row)]);
      return found;
    },
    forTurn(r: ReadContext, turnId: string, retryOf: string | null, agent: string) {
      const rows = r.db.sqlite
        .prepare(
          `SELECT a.*,m.id AS owner_id FROM chat_attachments a JOIN chat_messages m ON m.id=a.message_id
        WHERE m.turn_id IN (?, ?) AND m.author='owner' ORDER BY m.rowid,a.created_at,a.id`,
        )
        .all(retryOf ?? turnId, turnId) as (Row & { owner_id: string })[];
      const found = new Map<string, (ChatAttachment & { available: boolean })[]>();
      for (const row of rows)
        found.set(row.owner_id, [
          ...(found.get(row.owner_id) ?? []),
          { ...publicRow(row), available: row.recipient_agent === agent },
        ]);
      return found;
    },
    content(r: ReadContext, chatId: string, id: string) {
      assertChat(r, chatId);
      const row = r.db.sqlite
        .prepare(
          'SELECT * FROM chat_attachments WHERE chat_id = ? AND id = ? AND message_id IS NOT NULL',
        )
        .get(chatId, id) as Row | undefined;
      if (!row) throw new ToolError('not_found', 'No sent file with that ID in this chat.');
      return { ...publicRow(row), path: fullPath(row.path) };
    },
    hostContent(r: ReadContext, turnId: string, retryOf: string | null, agent: string, id: string) {
      const row = r.db.sqlite
        .prepare(
          `SELECT a.* FROM chat_attachments a JOIN chat_messages m ON m.id=a.message_id
        WHERE a.id=? AND m.turn_id IN (?, ?) AND m.author='owner' AND a.recipient_agent=?`,
        )
        .get(id, retryOf ?? turnId, turnId, agent) as Row | undefined;
      if (!row) throw new ToolError('forbidden', 'This file is not for this turn and agent.');
      return {
        ...publicRow(row),
        chat_id: row.chat_id,
        path: fullPath(row.path),
        pdf_text: row.pdf_text,
        pdf_reason: row.pdf_reason,
      };
    },
    sweep(w: WriteContext) {
      const rows = w.db.sqlite
        .prepare(
          `SELECT a.* FROM chat_attachments a LEFT JOIN chats c ON c.id=a.chat_id
        LEFT JOIN items i ON i.id=c.item_id
        WHERE (a.message_id IS NULL AND a.created_at <= ?)
          OR (c.scope='advisor' AND a.created_at <= ?)
          OR (c.scope='epic' AND i.status IN ('done','canceled') AND
            (SELECT e.at FROM events e WHERE e.item_id=i.id AND e.type='item.status_changed'
             AND json_extract(e.data,'$.status.new') IN ('done','canceled') ORDER BY e.seq DESC LIMIT 1) <= ?)
        LIMIT 100`,
        )
        .all(
          new Date(Date.parse(w.now) - 86400000).toISOString(),
          new Date(Date.parse(w.now) - 90 * 86400000).toISOString(),
          new Date(Date.parse(w.now) - 30 * 86400000).toISOString(),
        ) as Row[];
      for (const row of rows) {
        w.remove('chat_attachments', row.id);
        rmSync(fullPath(row.path), { force: true });
      }
      if (rows.length)
        w.event({
          type: 'chat.updated',
          summary: 'Expired chat files removed',
          objects: [{ kind: 'chat', id: rows[0]!.chat_id }],
          data: { count: rows.length },
        });
      return rows.length;
    },
  };
}
