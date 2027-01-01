/** Host-capability routes for Docket's worker runner. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Context, Hono } from 'hono';
import {
  BOX_NAME,
  BOX_PRESET_HEADER,
  BOX_PRESET_LIMITS,
  ToolError,
  WORKTREE_KEPT,
  boxPresetList,
  validationError,
  type BoxPreset,
} from '@docket/shared';
import type { Runtime } from '../runtime.js';
import { dispatchesService, type RunnerCan } from '../domain/dispatches.js';
import { reportStrays } from '../domain/worker-cost.js';
import { recordAgentLimit } from '../domain/agent-limits.js';
import { readContext } from '../domain/contracts.js';
import { SYSTEM_ACTOR, type WriteContext } from '../domain/write.js';
import { errorResponse } from './app.js';
import { hostPromoteAuthorized } from './agent-promote.js';
import { errorBody } from './guards.js';

const id = z.string().regex(/^dp_[A-Za-z0-9_]+$/);
const replayKey = z.string().min(1).max(100);
const time = z.iso.datetime();
const claim = z.strictObject({
  idempotency_key: replayKey,
  runner_id: z.string().min(1).max(100),
  machine_id: z.string().min(1).max(100).optional(),
});
const requeue = z.strictObject({
  idempotency_key: replayKey,
  reason: z.string().trim().min(1).max(300),
});
const state = z.strictObject({
  idempotency_key: replayKey,
  state: z.enum(['starting', 'working', 'waiting', 'parked', 'stalled', 'ending']),
  reason: z.string().max(300).optional(),
  observed_at: time.optional(),
});
const output = z.strictObject({
  idempotency_key: replayKey,
  sequence: z.number().int().positive(),
  text: z.string().max(65536),
  observed_at: time.optional(),
});
const session = z.strictObject({
  idempotency_key: replayKey,
  agent: z.string().min(1).max(100),
  model: z.string().max(100).nullable().optional(),
  acp_session_id: z.string().min(1).max(256),
  mcp_session_id: z.string().max(128).nullable().optional(),
  run_id: z.string().nullable().optional(),
  agent_label: z.string().min(1).max(100).optional(),
  workspace: z.strictObject({ path: z.string().min(1).max(1000) }).optional(),
  resume_token_digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
/** DKT-447: an agent's usage limit, as its ACP adapter said it. */
const agentLimit = z.strictObject({
  idempotency_key: replayKey,
  agent: z.string().min(1).max(100),
  reset_at: time,
  observed_at: time.optional(),
});
const end = z.strictObject({
  idempotency_key: replayKey,
  outcome: z.enum(['ended', 'failed', 'interrupted']),
  reason: z.string().min(1).max(300),
  observed_at: time.optional(),
  usage: z
    .strictObject({
      input_tokens: z.number().nonnegative().optional(),
      output_tokens: z.number().nonnegative().optional(),
      total_tokens: z.number().nonnegative().optional(),
      cost_usd: z.number().nonnegative().optional(),
    })
    .nullable()
    .optional(),
  cost_usd: z.number().nonnegative().nullable().optional(),
  counts_for: z.literal('ticket').optional(),
});
const machine = z.strictObject({
  id: z.string().min(1).max(100),
  state: z.enum(['ready', 'unavailable', 'unknown']),
  /** DKT-757: why its check found the machine not working, stored on the machine row. */
  reason: z.string().trim().min(1).max(300).optional(),
  facts: z.strictObject({
    free_memory_mb: z.number().nonnegative().optional(),
    load: z.number().nonnegative().optional(),
    version: z.string().max(100).optional(),
  }),
});
const worker = z.strictObject({
  dispatch_id: id,
  lease_token: z.string().regex(/^[a-f0-9]{64}$/),
  process_state: z.enum(['alive', 'exited', 'unreachable']),
  turn_state: z.enum(['running', 'idle', 'parked']),
  last_output: z.string().max(65536).optional(),
  last_output_at: time.optional(),
  last_write_at: time.optional(),
});
const heartbeat = z.strictObject({
  idempotency_key: replayKey,
  runner_id: z.string().min(1).max(100),
  machines: z
    .array(
      machine.refine((m) => m.reason === undefined || m.state !== 'ready', {
        message: 'A machine that works has no reason.',
        path: ['reason'],
      }),
    )
    .max(100),
  workers: z.array(worker).max(100),
});
const box = z.strictObject({
  idempotency_key: replayKey,
  dispatch_id: id,
  lease_token: z.string().regex(/^[a-f0-9]{64}$/),
  // DKT-527: 'prepared' says that a remote worktree is on the box; it changes no box state.
  event: z.enum(['created', 'reachable', 'setup', 'prepared', 'deleted', 'failed']),
  box_name: z.string().min(1).max(200),
  provider: z.string().min(1).max(100),
  observed_at: time.optional(),
  box_hours: z
    .number()
    .finite()
    .nonnegative()
    .max(24 * 365)
    .optional(),
});
/** DKT-527: what the sweep sends. Only Docket-named boxes; the runner never sends another name. */
const boxNameOnly = z.string().regex(BOX_NAME);
const strayReport = z.strictObject({
  idempotency_key: replayKey.optional(),
  machine_id: z.string().min(1).max(100),
  provider: z.string().min(1).max(100),
  count: z.number().int().nonnegative(),
});
const boxLookup = z.strictObject({
  idempotency_key: replayKey.optional(),
  runner_id: z.string().min(1).max(100),
  names: z.array(boxNameOnly).min(1).max(100),
});
const boxGone = z.strictObject({
  idempotency_key: replayKey,
  dispatch_id: id,
  box_name: boxNameOnly,
  provider: z.string().min(1).max(100),
  observed_at: time.optional(),
});
const boxFinding = z.strictObject({
  idempotency_key: replayKey,
  dispatch_id: id,
  box_name: boxNameOnly,
  provider: z.string().min(1).max(100),
  finding: z.enum(['work_not_on_origin', 'work_unreadable', 'delete_failed']),
});
/** DKT-775: an SSH worker's remote worktree: prepared under the lease, then kept or removed. */
const worktreeReport = z.strictObject({
  idempotency_key: replayKey,
  dispatch_id: id,
  runner_id: z.string().min(1).max(100),
});
const worktreeEvent = z.discriminatedUnion('event', [
  worktreeReport.extend({
    event: z.literal('prepared'),
    lease_token: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  worktreeReport.extend({ event: z.literal('kept'), reason: z.enum(WORKTREE_KEPT) }),
  worktreeReport.extend({ event: z.literal('removed') }),
]);
const worktreeLookup = z.strictObject({
  idempotency_key: replayKey.optional(),
  runner_id: z.string().min(1).max(100),
  dispatch_ids: z.array(id).min(1).max(100),
});
const messageQuery = z.strictObject({ ack: z.string().max(4000).optional() });
const waitQuery = z.strictObject({});
const proof = (token: string) => createHash('sha256').update(token).digest('hex');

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
      if (size > 128 * 1024) {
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
function lease(c: Context): string {
  const value = c.req.header('x-docket-dispatch-lease');
  if (!value || !/^[a-f0-9]{64}$/.test(value))
    throw new ToolError('forbidden', 'A current dispatch lease is required.');
  return value;
}
/** DKT-700: dispatch IDs to pass over. Anything that isn't one is left out, never refused. */
const skips = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .slice(0, 20)
    .map((one) => one.trim())
    .filter((one) => /^dp_[A-Za-z0-9_]{1,64}$/.test(one));
/**
 * DKT-451: the projects whose GitHub token the runner holds. Keys only, at most 50; anything else
 * is left out, never refused. No header (an older runner) is undefined: unknown, not "none".
 */
const githubTokens = (value: string | undefined) =>
  value === undefined
    ? undefined
    : [
        ...new Set(
          value
            .split(',')
            .map((one) => one.trim())
            .filter((one) => /^[A-Z]{2,5}$/.test(one)),
        ),
      ]
        .slice(0, 50)
        .sort();
// DKT-765: accept a complete status snapshot or leave the last fact alone.
const providerStatus = z.record(
  z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,39}$/)
    .refine((name) => !/^(con|prn|aux|nul|com[0-9]|lpt[0-9]|constructor)$/.test(name)),
  z.strictObject({ saved_at: z.iso.datetime({ precision: 3 }), accepted: z.boolean().optional() }),
);
function providerKeys(value: string | undefined): RunnerCan['providerKeys'] {
  if (!value || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    return providerStatus.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
  } catch {
    return undefined;
  }
}

/**
 * DKT-787: the runner's box presets. No header (an older runner) is undefined: Docket keeps what it
 * had. A header over its bound, or not base64url JSON of a list, is ignored the same way, never
 * refused; a list keeps the presets that parse (allow-listed keys only), at most ten.
 */
function boxPresets(value: string | undefined): BoxPreset[] | undefined {
  if (value === undefined || value.length > BOX_PRESET_LIMITS.header_chars) return undefined;
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return undefined;
  try {
    const list: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return Array.isArray(list) ? boxPresetList(list) : undefined;
  } catch {
    return undefined;
  }
}
/**
 * An older runner can't bind a requested worker's run (DKT-531) or run a box (DKT-563), so it is
 * never offered one. The first header is compared as a whole, so boxes have their own.
 */
const runnerCan = (c: Context): RunnerCan => ({
  bindsRuns: c.req.header('x-docket-runner-can') === 'requested-workers',
  runsBoxes: c.req.header('x-docket-runner-boxes') === 'yes',
  skips: skips(c.req.header('x-docket-runner-skip')),
  providerKeys: providerKeys(c.req.header('x-docket-runner-provider-keys')),
  githubTokens: githubTokens(c.req.header('x-docket-runner-github-tokens')),
  boxPresets: boxPresets(c.req.header(BOX_PRESET_HEADER)),
});
function write<T>(
  runtime: Runtime,
  operation: string,
  args: object,
  fn: (w: WriteContext) => T,
  key?: string,
): T {
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation, args, idempotencyKey: key }, fn)
    .result;
}
async function handle(
  runtime: Runtime,
  c: Context,
  fn: () => Promise<unknown> | unknown,
): Promise<Response> {
  if (!hostPromoteAuthorized(runtime, c))
    return c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
  try {
    return c.json((await fn()) as object);
  } catch (error) {
    if (error instanceof BodyTooLarge)
      return c.json(errorBody('validation', 'Host request body is too large.'), 413);
    return errorResponse(c, error, runtime.log);
  }
}

export function agentWorkersRoutes(app: Hono, runtime: Runtime): void {
  const r = () => readContext(runtime.db, SYSTEM_ACTOR, runtime.clock().toISOString());
  app.get('/agent/dispatches/wait', (c) =>
    handle(runtime, c, () => {
      const parsed = waitQuery.safeParse(c.req.query());
      if (!parsed.success)
        throw validationError(`${c.req.method} ${c.req.path}`, waitQuery, parsed.error);
      return dispatchesService.wait(r(), runnerCan(c));
    }),
  );
  app.post('/agent/dispatches/:id/claim', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, claim);
      return write(
        runtime,
        'agent.dispatches.claim',
        { id: dispatchId, runner_id: input.runner_id },
        (w) =>
          dispatchesService.claim(
            w,
            dispatchId,
            input.runner_id,
            input.idempotency_key,
            runtime.config.hostReceiptKey!,
            runtime.secrets.instanceId(),
            runnerCan(c),
            input.machine_id,
          ),
      );
    }),
  );
  app.post('/agent/dispatches/:id/requeue', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, requeue);
      const token = lease(c);
      return write(
        runtime,
        'agent.dispatches.requeue',
        { id: dispatchId, lease_proof: proof(token), payload_hash: proof(JSON.stringify(input)) },
        (w) => dispatchesService.requeue(w, dispatchId, token, input.reason),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/dispatches/:id/state', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, state);
      const token = lease(c);
      return write(
        runtime,
        'agent.dispatches.state',
        { id: dispatchId, lease_proof: proof(token), payload_hash: proof(JSON.stringify(input)) },
        (w) =>
          dispatchesService.state(
            w,
            dispatchId,
            token,
            input.state,
            input.reason,
            input.observed_at,
          ),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/dispatches/:id/output', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, output);
      const token = lease(c);
      return write(
        runtime,
        'agent.dispatches.output',
        {
          id: dispatchId,
          sequence: input.sequence,
          lease_proof: proof(token),
          payload_hash: proof(JSON.stringify(input)),
        },
        (w) =>
          dispatchesService.output(
            w,
            dispatchId,
            token,
            input.sequence,
            input.text,
            input.observed_at,
          ),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/dispatches/:id/session', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, session);
      const token = lease(c);
      return write(
        runtime,
        'agent.dispatches.session',
        {
          id: dispatchId,
          agent: input.agent,
          lease_proof: proof(token),
          payload_hash: proof(JSON.stringify(input)),
        },
        (w) =>
          dispatchesService.session(w, dispatchId, token, input, {
            config: runtime.config,
            live: (sessionId) => {
              const found = runtime.mcp.session(sessionId);
              return (
                found && { client: found.client, stream_open: runtime.mcp.hasStream(sessionId) }
              );
            },
          }),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/dispatches/:id/limit', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, agentLimit);
      const token = lease(c);
      return write(
        runtime,
        'agent.dispatches.limit',
        { id: dispatchId, lease_proof: proof(token), payload_hash: proof(JSON.stringify(input)) },
        (w) => recordAgentLimit(w, dispatchId, token, input),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/dispatches/:id/end', (c) =>
    handle(runtime, c, async () => {
      const dispatchId = id.parse(c.req.param('id'));
      const input = await body(c, end);
      const token = lease(c);
      return write(
        runtime,
        'agent.dispatches.end',
        { id: dispatchId, lease_proof: proof(token), payload_hash: proof(JSON.stringify(input)) },
        (w) => dispatchesService.end(w, dispatchId, token, input),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/workers/heartbeat', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, heartbeat);
      return write(
        runtime,
        'agent.workers.heartbeat',
        {
          runner_id: input.runner_id,
          machines: input.machines.map((m) => m.id),
          workers: input.workers.map((w) => w.dispatch_id),
          payload_hash: proof(JSON.stringify(input)),
        },
        (w) => dispatchesService.heartbeat(w, input, runnerCan(c)),
        input.idempotency_key,
      );
    }),
  );
  // DKT-757: the machines to check while no worker runs there. It reads; it writes nothing.
  app.get('/agent/workers/machines', (c) =>
    handle(runtime, c, () => dispatchesService.checkMachines(r())),
  );
  app.get('/agent/dispatches/:id/messages', (c) =>
    handle(runtime, c, () => {
      const dispatchId = id.parse(c.req.param('id'));
      const token = lease(c);
      const parsed = messageQuery.safeParse(c.req.query());
      if (!parsed.success)
        throw validationError(`${c.req.method} ${c.req.path}`, messageQuery, parsed.error);
      const ack = parsed.data.ack?.split(',').filter(Boolean) ?? [];
      if (ack.length > 50 || ack.some((value) => !/^(?:msg|wm)_[A-Za-z0-9_]+$/.test(value)))
        throw new ToolError('validation', 'Acknowledge at most 50 message IDs.');
      return ack.length
        ? write(runtime, 'agent.dispatches.messages.ack', { id: dispatchId, ack }, (w) =>
            dispatchesService.acknowledge(w, dispatchId, token, ack),
          )
        : dispatchesService.messages(r(), dispatchId, token);
    }),
  );
  app.post('/agent/boxes/events', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, box);
      return write(
        runtime,
        'agent.boxes.events',
        {
          id: input.dispatch_id,
          lease_proof: proof(input.lease_token),
          payload_hash: proof(JSON.stringify(input)),
        },
        (w) =>
          dispatchesService.boxEvent(
            w,
            input.dispatch_id,
            input.lease_token,
            input,
            runtime.secrets.instanceId(),
          ),
        input.idempotency_key,
      );
    }),
  );
  // DKT-775: an SSH worker's worktree. "prepared" needs the lease; the rest come after the end.
  app.post('/agent/worktrees/events', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, worktreeEvent);
      return write(
        runtime,
        'agent.worktrees.events',
        { id: input.dispatch_id, payload_hash: proof(JSON.stringify(input)) },
        (w) => dispatchesService.worktreeEvent(w, input),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/worktrees/lookup', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, worktreeLookup);
      return dispatchesService.worktreeLookup(r(), input.runner_id, input.dispatch_ids);
    }),
  );
  // DKT-527: the sweep's routes. None needs a lease: they read, or act only on ended dispatches.
  app.get('/agent/boxes/machines', (c) =>
    handle(runtime, c, () => dispatchesService.boxMachines(r(), runtime.secrets.instanceId())),
  );
  app.post('/agent/boxes/strays', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, strayReport);
      const machine = runtime.db.sqlite
        .prepare(
          "SELECT 1 FROM worker_machines WHERE id=? AND kind='box' AND json_extract(config_json,'$.provider')=?",
        )
        .get(input.machine_id, input.provider);
      if (!machine) throw new ToolError('validation', 'Report the listed machine and provider.');
      reportStrays(runtime.db, input.machine_id, input.provider, input.count);
      return { ok: true };
    }),
  );
  app.post('/agent/boxes/lookup', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, boxLookup);
      return dispatchesService.boxLookup(
        r(),
        runtime.secrets.instanceId(),
        input.runner_id,
        input.names,
      );
    }),
  );
  app.post('/agent/boxes/deleted', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, boxGone);
      return write(
        runtime,
        'agent.boxes.deleted',
        { id: input.dispatch_id, payload_hash: proof(JSON.stringify(input)) },
        (w) => dispatchesService.boxGone(w, input, runtime.secrets.instanceId()),
        input.idempotency_key,
      );
    }),
  );
  app.post('/agent/boxes/findings', (c) =>
    handle(runtime, c, async () => {
      const input = await body(c, boxFinding);
      return write(
        runtime,
        'agent.boxes.findings',
        { id: input.dispatch_id, payload_hash: proof(JSON.stringify(input)) },
        (w) => dispatchesService.boxFinding(w, input, runtime.secrets.instanceId()),
        input.idempotency_key,
      );
    }),
  );
}
