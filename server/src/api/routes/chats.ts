/** Owner chat HTTP routes. All writes use the shared domain and one write path. */
import type { Env, Hono } from 'hono';
import { createReadStream, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { CHAT_FILE_MAX_BYTES } from '@docket/shared';
import { extractPdfText } from '../../domain/pdf-text.js';
import { defineRoute, type RouteDeps } from '../define.js';

const withFiles = <T extends { messages: { id: string }[] }>(
  read: Parameters<RouteDeps['services']['chatAttachments']['forMessages']>[0],
  services: RouteDeps['services'],
  result: T,
): T => {
  const files = services.chatAttachments.forMessages(
    read,
    result.messages.map((m) => m.id),
  );
  return {
    ...result,
    messages: result.messages.map((message) => ({
      ...message,
      attachments: files.get(message.id) ?? [],
    })),
  };
};

export const contentResponse = (file: {
  path: string;
  name: string;
  mime: string;
  size: number;
}) => {
  const stream = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
  const name = encodeURIComponent(file.name);
  return new Response(stream, {
    headers: {
      'content-type': file.mime,
      'content-length': String(file.size),
      'content-disposition': `${file.mime.startsWith('image/') ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
};

export function chatsRoutes<E extends Env>(api: Hono<E>, deps: RouteDeps): void {
  defineRoute(api, 'advisorMemory.get', deps, ({ read, params, services }) =>
    services.advisorMemory.read(read, params.key),
  );
  defineRoute(api, 'advisorMemory.save', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.advisorMemory.save(w, params.key, body.content_md, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.advisor', deps, ({ read, params, services }) =>
    withFiles(read, services, services.chats.advisor(read, params.key)),
  );
  defineRoute(api, 'chats.epic', deps, ({ read, params, services }) =>
    withFiles(read, services, services.chats.epic(read, params.id)),
  );
  defineRoute(api, 'chats.messages', deps, ({ read, params, query, services }) =>
    withFiles(
      read,
      services,
      services.chats.messages(read, params.id, query.before, query.cards_after),
    ),
  );
  defineRoute(api, 'chats.uploadAttachment', deps, async ({ mutate, params, staged, services }) => {
    const bytes =
      staged!.size <= CHAT_FILE_MAX_BYTES && staged!.original_name.toLowerCase().endsWith('.pdf')
        ? readFileSync(staged!.path)
        : null;
    const pdfRendition =
      bytes?.subarray(0, 5).toString() === '%PDF-' ? await extractPdfText(bytes) : null;
    const { result, mutation_id } = mutate((w) =>
      services.chatAttachments.upload(w, params.id, staged!, pdfRendition),
    );
    return { mutation_id, attachment: result };
  });
  defineRoute(api, 'chats.attachmentContent', deps, ({ read, params, services }) =>
    contentResponse(services.chatAttachments.content(read, params.id, params.attachmentId)),
  );
  defineRoute(api, 'chats.status', deps, ({ read, params, services }) =>
    services.chats.status(read, params.id),
  );
  defineRoute(api, 'chats.mentions', deps, ({ read, params, query, services }) =>
    services.chats.mentions(read, params.id, query.q),
  );
  defineRoute(api, 'chats.selectAgent', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.selectAgent(w, params.id, body.agent, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.markRead', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.markRead(w, params.id, body.message_id, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.send', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) =>
        services.chats.send(
          w,
          params.id,
          body.body,
          body.expected_version,
          body,
          body.attachment_ids ?? [],
          services.chatAttachments,
        ),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.deleteMessage', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) =>
        services.chats.deleteQueued(
          w,
          params.id,
          params.messageId,
          body.expected_version,
          services.chatAttachments,
        ),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.stop', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chats.stop(w, params.id, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.retry', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chatTurns.retry(w, params.id, params.turn, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
  defineRoute(api, 'chats.settings', deps, ({ read, params, services }) =>
    services.chatTurns.settings(read, params.key),
  );
  defineRoute(api, 'chats.weeklyCost', deps, ({ read, params, services }) =>
    services.chatTurns.weeklyCost(read, params.key),
  );
  defineRoute(api, 'chats.saveSettings', deps, ({ mutate, params, body, services }) => {
    const { result, mutation_id } = mutate(
      (w) => services.chatTurns.saveSettings(w, params.key, body, body.expected_version),
      body.idempotency_key,
    );
    return { mutation_id, ...result };
  });
}
