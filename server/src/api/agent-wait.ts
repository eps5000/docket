/**
 * `GET /agent/changes/wait` (owner decision 40; MCP_SPEC §5.2): a long-poll
 * on the change feed for the installed `docket-wait` script. The Host and
 * Origin guards and the trust mode's auth are the same as `/mcp` (app.ts).
 *
 * It answers as soon as a matching event exists, or at `timeout_s` with no
 * events and the same cursor. `format=text` is what the script reads, so it
 * needs no JSON parser: `changed cursor=813 events=2` (or `timeout …`), then
 * one line per event. During shutdown it answers 503, and the script retries.
 */
import type { Context } from 'hono';
import { z } from 'zod';
import {
  LIMITS,
  ToolError,
  eventTypeSchema,
  itemId,
  projectKey,
  truncate,
  type EventRow,
} from '@docket/shared';
import { readContext } from '../domain/contracts.js';
import type { Actor } from '../domain/write.js';
import type { Runtime } from '../runtime.js';
import { errorBody } from './guards.js';

/** The default page: enough for one wake-up; the next wait returns the rest at once. */
const DEFAULT_EVENTS = 20;
const SYSTEM: Actor = { kind: 'system', client: null, label: null, session_id: null, run_id: null };

const query = z.strictObject({
  until_production: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  since_commit: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  until_decision: itemId.optional(),
  decision_ref: z.string().min(1).max(80).optional(),
  run: z
    .string()
    .regex(/^run_[A-Za-z0-9_-]{1,96}$/)
    .optional(),
  cursor: z
    .string()
    .regex(/^\d{1,15}$/, { error: 'Expected a change cursor.' })
    .optional(),
  project: projectKey.optional(),
  item_id: itemId.optional(),
  types: z
    .string()
    .transform((v) => v.split(',').map((t) => t.trim()))
    .pipe(z.array(eventTypeSchema).min(1))
    .optional(),
  timeout_s: z.coerce.number().int().min(0).max(LIMITS.changes_wait_route_s).default(60),
  limit: z.coerce.number().int().min(1).max(LIMITS.changes_max).default(DEFAULT_EVENTS),
  format: z.enum(['json', 'text']).default('json'),
});

/** `812 GF-3 review.decided Changes requested`: one line, whatever the summary holds. */
export const waitEventLine = (e: EventRow): string =>
  [e.cursor, e.item_id ?? '-', e.type, truncate(e.summary, 100)].filter(Boolean).join(' ');

export async function changesWait(runtime: Runtime, c: Context): Promise<Response> {
  const parsed = query.safeParse(c.req.query());
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const field = first?.path.join('.') || 'query';
    return c.json(errorBody('validation', `${field}: ${first?.message ?? 'invalid'}`), 400);
  }
  const { cursor, project, item_id, types, timeout_s, limit, format } = parsed.data;
  const fail = (err: ToolError) => {
    if (format === 'text' && err.details?.kind === 'cursor_gap') {
      return c.text(
        `validation kind=cursor_gap cursor=${err.details.cursor} pruned_through_seq=${err.details.pruned_through_seq} cutover_seq=${err.details.cutover_seq} latest_cursor=${err.details.latest_cursor}\n`,
        400,
      );
    }
    return c.json(
      errorBody(err.code, err.message, err.details),
      err.code === 'unavailable' ? 503 : err.code === 'forbidden' ? 403 : 400,
    );
  };
  if (parsed.data.until_production || parsed.data.until_decision) {
    if (cursor || project || item_id || types) {
      return c.json(
        errorBody('validation', 'A conditional wait cannot filter change events.'),
        400,
      );
    }
    try {
      const result = await runtime.services.search.waitForCondition(
        runtime,
        { ...parsed.data, session_id: c.req.header('mcp-session-id') },
        timeout_s * 1000,
        c.req.raw.signal,
      );
      if (result.condition_status === 'closed') {
        c.header('Retry-After', '1');
        return c.json(errorBody('unavailable', 'Docket is restarting. Try again.'), 503);
      }
      if (result.condition_status === 'aborted') return c.body(null, 204);
      c.header('Cache-Control', 'no-store');
      if (format === 'text') {
        const detail = result.server_commit
          ? `server_commit=${result.server_commit} linear_main=${result.linear_main}`
          : `decision_ref=${result.decision_ref}`;
        return c.text(`${result.condition_status} ${detail}\n`);
      }
      return c.json({ status: result.condition_status, ...result });
    } catch (err) {
      if (err instanceof ToolError) return fail(err);
      throw err;
    }
  }
  if (parsed.data.since_commit || parsed.data.decision_ref || parsed.data.run)
    return c.json(errorBody('validation', 'A wait condition is required.'), 400);
  const read = () => readContext(runtime.db, SYSTEM, runtime.clock());
  const filter = { project, item_id, types };
  // Without a cursor, wait for what happens from now on.
  let from: string;
  try {
    const page = runtime.services.search.getChanges(read(), { ...filter, cursor, limit: 1 });
    from = cursor ?? page.next_cursor!;
  } catch (err) {
    if (err instanceof ToolError) return fail(err);
    throw err;
  }

  const waited = await runtime.changes.wait({
    ...filter,
    cursor: Number(from),
    timeoutMs: timeout_s * 1000,
    signal: c.req.raw.signal,
  });
  // A retention pass can prune while the request is waiting, including on timeout.
  try {
    runtime.services.search.getChanges(read(), { ...filter, cursor: from, limit: 1 });
  } catch (err) {
    if (err instanceof ToolError) return fail(err);
    throw err;
  }
  if (waited.status === 'closed') {
    c.header('Retry-After', '1');
    return c.json(errorBody('unavailable', 'Docket is restarting. Try again.'), 503);
  }
  if (waited.status === 'aborted') return c.body(null, 204);

  let events: EventRow[] = [];
  let next = String(waited.cursor);
  if (waited.status === 'changed') {
    try {
      const page = runtime.services.search.getChanges(read(), {
        ...filter,
        cursor: next,
        limit,
      });
      events = page.events;
      next = page.next_cursor ?? next;
    } catch (err) {
      if (err instanceof ToolError) return fail(err);
      throw err;
    }
  }
  const status = events.length > 0 ? 'changed' : 'timeout';
  c.header('Cache-Control', 'no-store');
  if (format === 'text') {
    const head = `${status} cursor=${next} events=${events.length}`;
    return c.text(`${[head, ...events.map(waitEventLine)].join('\n')}\n`);
  }
  return c.json({ status, next_cursor: next, events });
}
