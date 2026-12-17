/** Host-capability adapter for the durable chat turn queue. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { contentResponse } from './routes/chats.js';
import { z } from 'zod';
import type { Context, Hono } from 'hono';
import { chatPdfTextResponse, ToolError, validationError } from '@docket/shared';
import type { Runtime } from '../runtime.js';
import { SYSTEM_ACTOR, type WriteContext } from '../domain/write.js';
import { readContext } from '../domain/contracts.js';
import { errorResponse } from './app.js';
import { hostPromoteAuthorized } from './agent-promote.js';
import { errorBody } from './guards.js';
import { receiveMentionFiles } from '../domain/chat-mentions.js';
import { extractPdfText } from '../domain/pdf-text.js';

const id = z.string().regex(/^ct_[A-Za-z0-9]+$/);
const replayKey = z.string().min(1).max(100);
const claim = z.strictObject({ idempotency_key: replayKey });
const session = z.strictObject({
  mcp_session_id: z.string().min(1).max(128),
  agent_session_id: z.string().min(1).max(256),
  agent: z.string().min(1).max(100),
});
const output = z.strictObject({
  sequence: z.number().int().positive(),
  text: z.string().max(32768),
  kind: z.enum(['text', 'line']),
});
const usage = z.strictObject({
  used: z.number().nonnegative().optional(),
  size: z.number().nonnegative().optional(),
  input_tokens: z.number().nonnegative().optional(),
  output_tokens: z.number().nonnegative().optional(),
  cost: z
    .strictObject({ amount: z.number().nonnegative(), currency: z.string().length(3) })
    .nullable()
    .optional(),
  cost_usd: z.number().nonnegative().optional(),
});
const finish = z
  .strictObject({
    outcome: z.enum(['ok', 'usage_limit', 'signed_out', 'failed', 'interrupted']),
    idempotency_key: replayKey,
    agent: z.string().min(1).max(100).optional(),
    reset_at: z.iso.datetime().optional(),
    reason: z.string().max(300).optional(),
    usage: usage.nullable().optional(),
    cost_usd: z.number().nonnegative().nullable().optional(),
  })
  .refine((v) => v.outcome !== 'usage_limit' || (!!v.agent && !!v.reset_at), {
    message: 'usage_limit requires agent and reset_at',
  });
const heartbeat = z.strictObject({
  version: z.string().min(1).max(100),
  agents: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(100),
        state: z.string().min(1).max(50),
        reason: z.string().max(160).optional(),
        starts: z.boolean().optional(),
        signed_in: z.boolean().nullable().optional(),
        last_seen_at: z.iso.datetime().optional(),
        version: z.string().max(100).nullable().optional(),
        start: z.string().max(100).optional(),
        sign_in: z.string().max(160).optional(),
        project_key: z
          .string()
          .regex(/^[A-Z]{2,5}$/)
          .optional(),
      }),
    )
    .max(50),
});
const mentionFiles = z.strictObject({
  snapshot_id: z.string().uuid(),
  chunk_index: z.number().int().nonnegative(),
  paths: z.array(z.string().max(1000)).max(500),
  complete: z.boolean(),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw new Error('Missing body');
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 64 * 1024) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      chunks.push(next.value);
    }
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch (error) {
    if (error instanceof BodyTooLarge) throw error;
    throw new ToolError('validation', 'Send a JSON body.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw validationError(`${c.req.method} ${c.req.path}`, schema, parsed.error);
  return parsed.data;
}
class BodyTooLarge extends Error {}
function guard(runtime: Runtime, c: Context): Response | null {
  return hostPromoteAuthorized(runtime, c)
    ? null
    : c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
}
function lease(c: Context): string {
  const token = c.req.header('x-docket-turn-lease');
  if (!token || !/^[a-f0-9]{64}$/.test(token))
    throw new ToolError('forbidden', 'A current turn lease is required.');
  return token;
}
function leasedAttachment(runtime: Runtime, c: Context) {
  const turnId = id.parse(c.req.param('id'));
  const token = lease(c);
  const row = runtime.db.sqlite
    .prepare(
      'SELECT state, lease_until, lease_token_hash, retry_of, agent FROM chat_turns WHERE id = ?',
    )
    .get(turnId) as
    | {
        state: string;
        lease_until: string | null;
        lease_token_hash: string | null;
        retry_of: string | null;
        agent: string | null;
      }
    | undefined;
  if (
    !row ||
    row.state !== 'running' ||
    !row.lease_until ||
    row.lease_until <= runtime.clock().toISOString() ||
    row.lease_token_hash !== createHash('sha256').update(token).digest('hex') ||
    !row.agent
  )
    throw new ToolError('forbidden', 'A current lease for this turn is required.');
  const agent = row.agent;
  return runtime.services.chatAttachments.hostContent(
    readContext(runtime.db, SYSTEM_ACTOR, runtime.clock().toISOString()),
    turnId,
    row.retry_of,
    agent,
    c.req.param('attachmentId') ?? '',
  );
}
function write<T>(
  runtime: Runtime,
  operation: string,
  args: object,
  fn: (w: WriteContext) => T,
  idempotencyKey?: string,
): T {
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation, args, idempotencyKey }, fn).result;
}
async function handle(
  runtime: Runtime,
  c: Context,
  fn: () => Promise<unknown> | unknown,
): Promise<Response> {
  const refused = guard(runtime, c);
  if (refused) return refused;
  try {
    const result = await fn();
    return result instanceof Response ? result : c.json(result as object);
  } catch (error) {
    if (error instanceof BodyTooLarge)
      return c.json(errorBody('validation', 'Host request body is too large.'), 413);
    return errorResponse(c, error, runtime.log);
  }
}

export function agentChatsRoutes(app: Hono, runtime: Runtime): void {
  app.get('/agent/chats/turns/wait', (c) =>
    handle(runtime, c, () => {
      write(runtime, 'agent.chats.expire', {}, (w) => runtime.services.chatTurns.expire(w));
      return runtime.services.chatTurns.wait(
        readContext(runtime.db, SYSTEM_ACTOR, runtime.clock().toISOString()),
        c.req.query('after') ? id.parse(c.req.query('after')) : undefined,
      );
    }),
  );
  app.post('/agent/chats/turns/:id/claim', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, claim);
      return write(
        runtime,
        'agent.chats.claim',
        { id: turnId },
        (w) => {
          runtime.services.chatTurns.expire(w);
          const claim = runtime.services.chatTurns.claim(w, turnId);
          const retryOf = (
            w.db.sqlite.prepare('SELECT retry_of FROM chat_turns WHERE id = ?').get(turnId) as {
              retry_of: string | null;
            }
          ).retry_of;
          const files = runtime.services.chatAttachments.forTurn(w, turnId, retryOf, claim.agent);
          return {
            ...claim,
            owner_messages: claim.owner_messages?.map((message) => ({
              ...message,
              ...(files.has(message.id) ? { attachments: files.get(message.id)! } : {}),
            })),
          };
        },
        input.idempotency_key,
      );
    }),
  );
  app.get('/agent/chats/turns/:id/attachments/:attachmentId/content', (c) =>
    handle(runtime, c, () => contentResponse(leasedAttachment(runtime, c))),
  );
  app.get('/agent/chats/turns/:id/attachments/:attachmentId/text', (c) =>
    handle(runtime, c, async () => {
      const file = leasedAttachment(runtime, c);
      if (file.kind !== 'pdf') throw new ToolError('validation', 'This file is not a PDF.');
      let rendition = { text: file.pdf_text, reason: file.pdf_reason };
      if (rendition.text === null && rendition.reason === null) {
        // Legacy PDF or a timed-out upload: retry and retain a lasting result.
        rendition = await extractPdfText(readFileSync(file.path));
        leasedAttachment(runtime, c);
        if (rendition.reason !== 'reading the PDF took too long') {
          write(runtime, 'agent.chats.pdf-text', { id: file.id }, (w) => {
            w.update('chat_attachments', file.id, {
              pdf_text: rendition.text,
              pdf_reason: rendition.reason,
            });
            w.event({
              type: 'chat.updated',
              summary: 'Stored PDF text for a chat file',
              objects: [{ kind: 'chat', id: file.chat_id }],
            });
          });
        }
      }
      leasedAttachment(runtime, c);
      return chatPdfTextResponse.parse(rendition);
    }),
  );
  app.post('/agent/chats/turns/:id/session', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, session);
      const token = lease(c);
      return write(runtime, 'agent.chats.session', { id: turnId, input }, (w) =>
        runtime.services.chatTurns.session(w, turnId, input, token),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/mention-files', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, mentionFiles);
      const token = lease(c);
      return write(
        runtime,
        'agent.chats.mention-files',
        { id: turnId, snapshot_id: input.snapshot_id, chunk_index: input.chunk_index },
        (w) => receiveMentionFiles(w, turnId, token, input),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/renew', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const token = lease(c);
      return write(runtime, 'agent.chats.renew', { id: turnId }, (w) =>
        runtime.services.chatTurns.renew(w, turnId, token),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/output', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, output);
      const token = lease(c);
      return write(runtime, 'agent.chats.output', { id: turnId, sequence: input.sequence }, (w) =>
        runtime.services.chatTurns.output(w, turnId, input, token),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/finish', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, finish);
      const token = lease(c);
      const { idempotency_key, ...result } = input;
      return write(
        runtime,
        'agent.chats.finish',
        { id: turnId, result, lease_proof: createHash('sha256').update(token).digest('hex') },
        (w) => runtime.services.chatTurns.finish(w, turnId, result, token),
        idempotency_key,
      );
    }),
  );
  app.post('/agent/chats/runner-heartbeat', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, heartbeat);
      return write(
        runtime,
        'agent.chats.runner-heartbeat',
        { version: input.version, agents: input.agents.map((a) => a.name) },
        (w) => runtime.services.chatTurns.heartbeat(w, input.version, input.agents),
      );
    }),
  );
  app.get('/agent/chats/projects/:key/settings', (c) =>
    handle(runtime, c, () =>
      runtime.services.chatTurns.settings(
        readContext(runtime.db, SYSTEM_ACTOR, runtime.clock().toISOString()),
        c.req.param('key'),
      ),
    ),
  );
  app.get('/agent/chats/:chat_id/seed', (c) =>
    handle(runtime, c, () =>
      runtime.services.advisorMemory.seed(
        readContext(runtime.db, SYSTEM_ACTOR, runtime.clock().toISOString()),
        c.req.param('chat_id'),
      ),
    ),
  );
}
