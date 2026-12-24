import type { usage_slots } from '../../db/schema.js';
import type { Db } from '../../db/client.js';
import type { ReadContext, Services, WriteContext } from '../contracts.js';
import { SYSTEM_ACTOR, WritePath } from '../write.js';
import { dispatchesService } from '../dispatches.js';
import { INVESTIGATOR_LIMIT, endRequestedRun } from '../requested-workers.js';

const DAY = 24 * 60 * 60_000;
const WRITE_DOWN_MS = 10 * 60_000;
// The usage source runs every five minutes. No new reading for a full
// upload cycle is unavailable, even if a previous total was below budget.
const UPLOAD_CYCLE_MS = 5 * 60_000;
const LIMIT = 1_000_000;
const REQUEST = `e.type='worker.updated' AND e.actor_kind='system' AND e.item_id=d.item_id
 AND json_extract(e.data,'$.investigator.dispatch_id')=d.id
 AND json_extract(e.data,'$.investigator.run_id')=d.run_id`;
const OWN = `d.role='investigator' AND d.requested_by='docket' AND EXISTS(SELECT 1 FROM events e WHERE ${REQUEST})`;

export function investigatorSessions(db: Db) {
  const rows = db.sqlite
    .prepare(
      `SELECT s.acp_session_id,s.mcp_session_id FROM dispatches d JOIN worker_sessions s ON s.dispatch_id=d.id WHERE ${OWN}`,
    )
    .all() as { acp_session_id: string | null; mcp_session_id: string | null }[];
  return new Set(
    rows.flatMap((s) => [s.acp_session_id, s.mcp_session_id]).filter((id): id is string => !!id),
  );
}

type Worker = {
  id: string;
  run_id: string;
  item_id: string;
  project_key: string;
  state: string;
  run_state: string;
  started: string | null;
  asked: string | null;
  stopped_by_owner_at: string | null;
  end_outcome: string | null;
};
function requests(db: Db) {
  return db.sqlite
    .prepare(
      `SELECT d.id,d.run_id,d.item_id,d.project_key,d.state,d.stopped_by_owner_at,d.end_outcome,r.state run_state,
 (SELECT min(started_at) FROM worker_sessions s WHERE s.dispatch_id=d.id AND s.acp_session_id IS NOT NULL) started,
 (SELECT min(a.at) FROM events a WHERE a.item_id=d.item_id AND a.type='worker.updated' AND a.actor_kind='system' AND json_extract(a.data,'$.investigator_ask')=d.id) asked
 FROM dispatches d JOIN runs r ON r.id=d.run_id AND r.item_id=d.item_id AND r.is_lead=0 AND r.parent_run_id IS NULL
 WHERE ${OWN} ORDER BY d.created_at,d.id`,
    )
    .all() as Worker[];
}
function mark(w: WriteContext, worker: Worker, state: string) {
  const rows = w.db.sqlite
    .prepare('SELECT id FROM notices WHERE bug_item_id=? AND investigation_state<>? ORDER BY id')
    .pluck()
    .all(worker.item_id, state) as string[];
  for (const id of rows) {
    w.update('notices', id, { investigation_state: state });
    w.event({
      type: 'project.updated',
      summary: 'Usage investigation ' + state,
      item_id: worker.item_id,
      project_key: worker.project_key,
      data: { notice_id: id, investigation_state: state },
    });
  }
}
function sync(w: WriteContext) {
  const workers = requests(w.db);
  for (const worker of workers) {
    const terminal =
      ['ended', 'lost'].includes(worker.state) ||
      !['open', 'needs_input', 'parked'].includes(worker.run_state);
    mark(
      w,
      worker,
      terminal
        ? worker.run_state === 'finished'
          ? 'done'
          : 'failed'
        : worker.started
          ? 'running'
          : 'pending',
    );
  }
  return workers;
}

// Global rolling window. The same predicate protects the internal run entry point.
export function eligibleBug(w: WriteContext) {
  const candidate = w.db.sqlite
    .prepare(
      `SELECT i.id FROM notices n JOIN items i ON i.id=n.bug_item_id
 JOIN worker_settings s ON s.project_key=i.project_key AND s.started_by='docket'
 WHERE n.kind='unexpected' AND n.reason_code='not_clear' AND n.investigation_state='not_needed'
 AND NOT EXISTS(SELECT 1 FROM events e WHERE e.item_id=i.id AND e.actor_kind='system' AND e.type='worker.updated' AND json_extract(e.data,'$.investigator.dispatch_id') IS NOT NULL)
 AND i.type='Bug' AND i.status NOT IN ('done','canceled') AND i.archived_at IS NULL
 ORDER BY n.started_at,n.id LIMIT 1`,
    )
    .pluck()
    .get() as string | undefined;
  if (!candidate) return;
  const busy = w.db.sqlite
    .prepare(
      `SELECT 1 FROM dispatches d WHERE d.role='investigator'
 AND (d.state NOT IN ('ended','lost') OR EXISTS(SELECT 1 FROM worker_sessions s WHERE s.dispatch_id=d.id AND s.acp_session_id IS NOT NULL AND s.started_at>?)) LIMIT 1`,
    )
    .get(new Date(Date.parse(w.now) - DAY).toISOString());
  return busy ? undefined : candidate;
}

export function scheduleInvestigation(r: ReadContext, services: Services) {
  setImmediate(() => {
    try {
      new WritePath({ db: r.db, clock: () => new Date(r.now) }).run(
        { actor: SYSTEM_ACTOR, operation: 'notice.investigate', args: {} },
        (w) => {
          sync(w);
          const candidate = eligibleBug(w);
          if (!candidate) return;
          services.runs.requestInvestigator(w, candidate);
          sync(w);
        },
      );
    } catch {
      // Admission and filing are independent. Retry on the next pass.
    }
  });
}
function active(worker: Worker) {
  return (
    !!worker.started &&
    !worker.stopped_by_owner_at &&
    !worker.end_outcome &&
    ['starting', 'working', 'waiting', 'stalled', 'parked'].includes(worker.state) &&
    ['open', 'needs_input', 'parked'].includes(worker.run_state)
  );
}
function reading(w: WriteContext, worker: Worker) {
  try {
    const rows = w.db.sqlite
      .prepare(
        `SELECT u.fresh_input,u.cached_input,u.cache_write,u.output,u.ambiguous_fresh_input,u.ambiguous_cached_input,u.ambiguous_cache_write,u.ambiguous_output,u.ambiguous_responses,u.updated_at
 FROM usage_slots u WHERE u.session_id IN (
 SELECT acp_session_id FROM worker_sessions WHERE dispatch_id=@id
 UNION SELECT mcp_session_id FROM worker_sessions WHERE dispatch_id=@id)`,
      )
      .all({ id: worker.id }) as (Pick<
      typeof usage_slots.$inferSelect,
      'fresh_input' | 'cached_input' | 'cache_write' | 'output' | 'updated_at'
    > &
      Record<string, unknown>)[];
    let tokens = 0,
      last = 0;
    for (const row of rows) {
      const { updated_at, ...metrics } = row;
      if (
        Object.entries(metrics).some(
          ([key, value]) =>
            typeof value !== 'number' ||
            !Number.isSafeInteger(value) ||
            value < 0 ||
            (key.startsWith('ambiguous') && value > 0),
        )
      )
        return null;
      tokens += row.fresh_input + row.cached_input + row.cache_write + row.output;
      last = Math.max(last, Date.parse(updated_at));
    }
    return Number.isSafeInteger(tokens) && last && Date.parse(w.now) - last < UPLOAD_CYCLE_MS
      ? tokens
      : null;
  } catch {
    // A failed read follows the same grace period as a missing observation.
    return null;
  }
}
export function stopInvestigator(w: WriteContext, id: string, runId: string) {
  if (w.actor.kind !== 'system') return false;
  const worker = requests(w.db).find((d) => d.id === id && d.run_id === runId);
  if (
    !worker ||
    !active(worker) ||
    !worker.asked ||
    !(Date.parse(w.now) - Date.parse(worker.asked) >= WRITE_DOWN_MS)
  )
    return false;
  const reason = INVESTIGATOR_LIMIT;
  endRequestedRun(w, { ...worker, role: 'investigator' }, reason);
  w.update('dispatches', id, { state: 'ending', end_reason: reason, reason });
  w.event({
    type: 'worker.updated',
    summary: 'Docket stopped the investigator at its limit',
    item_id: worker.item_id,
    project_key: worker.project_key,
    objects: [{ kind: 'dispatch', id }],
    data: { investigator_stop: id, run_id: runId },
  });
  mark(w, worker, 'failed');
  return true;
}
export function sweepInvestigators(w: WriteContext) {
  if (w.actor.kind !== 'system') return;
  for (const worker of sync(w)) {
    if (!active(worker)) continue;
    if (worker.asked) {
      stopInvestigator(w, worker.id, worker.run_id);
      continue;
    }
    const tokens = reading(w, worker);
    if (
      tokens === null
        ? Date.parse(w.now) - Date.parse(worker.started!) < UPLOAD_CYCLE_MS
        : tokens < LIMIT
    )
      continue;
    const message = dispatchesService.queueMessage(
      w,
      worker.item_id,
      'Write down what you have on the bug now. Docket will stop this investigation in 10 minutes.',
      'docket',
      worker.id,
    );
    w.event({
      type: 'worker.updated',
      summary: 'Docket asked the investigator to record its findings',
      item_id: worker.item_id,
      project_key: worker.project_key,
      objects: [{ kind: 'dispatch', id: worker.id }],
      data: { investigator_ask: worker.id, message_id: message.message_id },
    });
  }
}
