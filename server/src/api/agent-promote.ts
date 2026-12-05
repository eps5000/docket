/** Host-only promotion read and receipt. The capability is the same one used by docket-sync. */
import { z } from 'zod';
import type { Context } from 'hono';
import { ToolError, parseSwitches } from '@docket/shared';
import { hostCapabilityConfigured } from '../domain/resource-cleanup.js';
import { requireItem } from '../domain/model.js';
import { latestPacketOf } from '../domain/packets.js';
import { SYSTEM_ACTOR, type WriteContext } from '../domain/write.js';
import { evaluate } from '../domain/workflow/engine.js';
import { applyTransitions } from '../domain/workflow/transitions.js';
import type { Db } from '../db/client.js';
import type { Runtime } from '../runtime.js';
import { errorResponse } from './app.js';
import { errorBody, safeEqual } from './guards.js';

const request = z.strictObject({
  epic: z.string().min(1).max(80),
  accept_decision_id: z.string().startsWith('rd_').max(80),
});
const configRequest = z.strictObject({
  epic: z.string().min(1).max(80),
  event_cursor: z.string().regex(/^\d{1,15}$/),
});
const receipt = request.extend({
  ok: z.boolean(),
  step: z.enum(['promote', 'smoke']),
  log_tail: z.string().max(500),
});
type Receipt = z.infer<typeof receipt>;
type Promotion = {
  id: string;
  epic_id: string;
  project_key: string;
  accept_decision_id: string;
  state: 'running' | 'promoted' | 'failed' | 'passed';
  step: 'promote' | 'smoke' | null;
  log_tail: string | null;
};

/** The owner decision must still be the latest packet's live release acceptance. */
function currentAcceptance(
  db: Db,
  runtime: Runtime,
  epic: string,
  decisionId: string,
  now: string,
): boolean {
  const item = db.sqlite
    .prepare('SELECT type, status, status_pin FROM items WHERE id = ?')
    .get(epic) as { type: string; status: string; status_pin: string | null } | undefined;
  if (!item || item.type !== 'Epic' || item.status !== 'review' || item.status_pin !== null)
    return false;
  const packet = latestPacketOf(db, epic);
  if (!packet || packet.state !== 'decided') return false;
  const decision = db.sqlite
    .prepare("SELECT 1 FROM review_decisions WHERE id = ? AND packet_id = ? AND kind = 'approve'")
    .get(decisionId, packet.id);
  if (!decision) return false;
  const state = evaluate(db, epic, now, { config: runtime.config });
  return state.status === 'review' && state.substatus === 'promoting' && !state.flags.pinned;
}

export function hostPromoteAuthorized(runtime: Runtime, c: Context): boolean {
  if (c.req.header('authorization') || c.req.header('mcp-session-id')) return false;
  const supplied = c.req.header('x-docket-host-capability');
  const expected = runtime.config.hostReceiptKey;
  return hostCapabilityConfigured(expected) && !!supplied && safeEqual(supplied, expected.trim());
}

/** Only a current owner acceptance can supply commands. A failed attempt has no restart path. */
export function promoteConfig(runtime: Runtime, c: Context): Response {
  if (!hostPromoteAuthorized(runtime, c))
    return c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
  const parsed = configRequest.safeParse(c.req.query());
  if (!parsed.success) return c.json(errorBody('validation', 'Supply epic and event cursor.'), 400);
  const event = runtime.db.sqlite
    .prepare('SELECT item_id, type, actor_kind, data FROM events WHERE seq = ?')
    .get(Number(parsed.data.event_cursor)) as
    { item_id: string | null; type: string; actor_kind: string; data: string } | undefined;
  if (
    !event ||
    event.item_id !== parsed.data.epic ||
    event.type !== 'epic.release_accepted' ||
    event.actor_kind !== 'owner'
  )
    return c.json(errorBody('not_found', 'No owner acceptance matches this event.'), 404);
  let eventDecisionId: string;
  try {
    const data = z
      .object({ epic: z.string(), accept_decision_id: z.string() })
      .parse(JSON.parse(event.data));
    if (data.epic !== parsed.data.epic) throw new Error('Mismatched epic');
    eventDecisionId = data.accept_decision_id;
  } catch {
    return c.json(errorBody('not_found', 'No owner acceptance matches this event.'), 404);
  }
  const row = runtime.db.sqlite
    .prepare('SELECT * FROM release_promotions WHERE epic_id = ? AND accept_decision_id = ?')
    .get(parsed.data.epic, eventDecisionId) as Promotion | undefined;
  if (!row) return c.json(errorBody('not_found', 'No owner acceptance matches this event.'), 404);
  if (
    !currentAcceptance(
      runtime.db,
      runtime,
      row.epic_id,
      row.accept_decision_id,
      runtime.clock().toISOString(),
    )
  )
    return c.json({
      epic: row.epic_id,
      accept_decision_id: row.accept_decision_id,
      state: 'stale',
      review_env: 'merge',
      promote_command: null,
      smoke_command: null,
    });
  const notes = runtime.db.sqlite
    .prepare(
      'SELECT content_md FROM project_workflows WHERE project_key = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(row.project_key) as { content_md: string } | undefined;
  const switches = parseSwitches(notes?.content_md ?? null);
  return c.json({
    epic: row.epic_id,
    accept_decision_id: row.accept_decision_id,
    state: row.state,
    review_env: switches.review_env.value,
    promote_command: row.state === 'running' ? switches.promote_command.value : null,
    smoke_command:
      row.state === 'running' || row.state === 'promoted' ? switches.smoke_command.value : null,
  });
}

function record(w: WriteContext, runtime: Runtime, input: Receipt) {
  const item = requireItem(w.db, input.epic);
  if (item.type !== 'Epic') throw new ToolError('validation', 'Promotion is only for an epic.');
  const row = w.db.sqlite
    .prepare('SELECT * FROM release_promotions WHERE epic_id = ? AND accept_decision_id = ?')
    .get(input.epic, input.accept_decision_id) as Promotion | undefined;
  if (!row || row.project_key !== item.project_key)
    throw new ToolError('not_found', 'No owner acceptance matches this promotion.');
  const next = input.ok ? (input.step === 'promote' ? 'promoted' : 'passed') : 'failed';
  if (row.state === next && row.step === input.step && row.log_tail === input.log_tail)
    return { state: row.state, replayed: true };
  if (!currentAcceptance(w.db, runtime, input.epic, input.accept_decision_id, w.now))
    throw new ToolError(
      'conflict',
      'This owner acceptance is no longer the current Review promotion.',
    );
  if (
    (input.step === 'promote' && row.state !== 'running') ||
    (input.step === 'smoke' && row.state !== 'promoted')
  )
    throw new ToolError(
      'conflict',
      'This promotion step is already settled; a host runner cannot retry it.',
    );
  const inverse = w.update('release_promotions', row.id, {
    state: next,
    step: input.step,
    log_tail: input.log_tail,
  });
  const seq = w.event({
    type: 'item.updated',
    summary: `Host reported ${input.step} ${input.ok ? 'passed' : 'failed'} for ${item.id}`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      promotion: { accept_decision_id: input.accept_decision_id, step: input.step, ok: input.ok },
    },
    inverse: [inverse],
  });
  applyTransitions(w, [item.id], { event_seq: seq }, w.now, runtime.config);
  return { state: next, replayed: false };
}

export async function promoteResult(runtime: Runtime, c: Context): Promise<Response> {
  if (!hostPromoteAuthorized(runtime, c))
    return c.json(errorBody('forbidden', 'Host capability is unavailable or invalid.'), 403);
  try {
    const parsed = receipt.safeParse(await c.req.json());
    if (!parsed.success)
      return c.json(errorBody('validation', 'Supply a bounded promotion result.'), 400);
    const output = runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'agent.promote-result', args: parsed.data },
      (w) => record(w, runtime, parsed.data),
    );
    return c.json(output.result);
  } catch (error) {
    return errorResponse(c, error, runtime.log);
  }
}
