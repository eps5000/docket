/** Host-capability adapter for the durable chat turn queue. */
import { z } from 'zod';
import type { Context, Hono } from 'hono';
import { ToolError, validationError } from '@docket/shared';
import type { Runtime } from '../runtime.js';
import { SYSTEM_ACTOR, type WriteContext } from '../domain/write.js';
import { readContext } from '../domain/contracts.js';
import { errorResponse } from './app.js';
import { hostPromoteAuthorized } from './agent-promote.js';
import { errorBody } from './guards.js';

const id = z.string().regex(/^ct_[A-Za-z0-9]+$/);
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
    agent: z.string().min(1).max(100).optional(),
    reset_at: z.iso.datetime().optional(),
    reason: z.string().max(300).optional(),
    usage: usage.nullable().optional(),
    cost_usd: z.number().nonnegative().nullable().optional(),
  })
  .refine((v) => v.outcome !== 'usage_limit' || !!v.agent, {
    message: 'usage_limit requires agent',
  });
const heartbeat = z.strictObject({
  version: z.string().min(1).max(100),
  agents: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(100),
        state: z.string().min(1).max(50),
        version: z.string().max(100).optional(),
        start: z.string().max(100).optional(),
        sign_in: z.string().max(100).optional(),
      }),
    )
    .max(50),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ToolError('validation', 'Send a JSON body.');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw validationError(`${c.req.method} ${c.req.path}`, schema, parsed.error);
  return parsed.data;
}
function guard(runtime: Runtime, c: Context): Response | null {
  return hostPromoteAuthorized(runtime, c)
    ? null
    : c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
}
function write<T>(
  runtime: Runtime,
  operation: string,
  args: object,
  fn: (w: WriteContext) => T,
): T {
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation, args }, fn).result;
}
async function handle(
  runtime: Runtime,
  c: Context,
  fn: () => Promise<unknown> | unknown,
): Promise<Response> {
  const refused = guard(runtime, c);
  if (refused) return refused;
  try {
    return c.json((await fn()) as object);
  } catch (error) {
    return errorResponse(c, error, runtime.log);
  }
}

export function agentChatsRoutes(app: Hono, runtime: Runtime): void {
  app.get('/agent/chats/turns/wait', (c) =>
    handle(runtime, c, () => {
      write(runtime, 'agent.chats.expire', {}, (w) => runtime.services.chatTurns.expire(w));
      return runtime.services.chatTurns.wait(
        readContext(runtime.db, SYSTEM_ACTOR, runtime.clock().toISOString()),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/claim', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      await body(c, z.strictObject({}));
      return write(runtime, 'agent.chats.claim', { id: turnId }, (w) => {
        runtime.services.chatTurns.expire(w);
        return runtime.services.chatTurns.claim(w, turnId);
      });
    }),
  );
  app.post('/agent/chats/turns/:id/session', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, session);
      return write(runtime, 'agent.chats.session', { id: turnId, input }, (w) =>
        runtime.services.chatTurns.session(w, turnId, input),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/output', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, output);
      return write(runtime, 'agent.chats.output', { id: turnId, sequence: input.sequence }, (w) =>
        runtime.services.chatTurns.output(w, turnId, input),
      );
    }),
  );
  app.post('/agent/chats/turns/:id/finish', (c) =>
    handle(runtime, c, async () => {
      const turnId = id.parse(c.req.param('id'));
      const input = await body(c, finish);
      return write(runtime, 'agent.chats.finish', { id: turnId, outcome: input.outcome }, (w) =>
        runtime.services.chatTurns.finish(w, turnId, input),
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
  // DKT-431 supplies the role-specific seed pack. Its absence is a documented runner fallback.
  app.get('/agent/chats/:chat_id/seed', (c) =>
    handle(runtime, c, () => {
      throw new ToolError('not_found', 'Chat seed pack is not available yet.');
    }),
  );
}
