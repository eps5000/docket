import { NOTICE_REASONS, type NoticeRecord } from '@docket/shared';
import type { ReadContext } from '../contracts.js';

type Investigation = NonNullable<NoticeRecord['investigation']>;
type Request = {
  id: string;
  run_id: string;
  state: string;
  started: number;
  stopped: number;
  owner: string | null;
};

// Mirror the DKT-597 sweep thresholds. The integration test observes both
// sides at the threshold without changing the investigator's write path.
const limit = 1_000_000;
const cycle = 300_000;

function request({ db }: ReadContext, bug: string) {
  const rows = db.sqlite
    .prepare(
      `
 SELECT d.id,d.run_id,d.state,d.stopped_by_owner_at owner,
 EXISTS(SELECT 1 FROM worker_sessions s WHERE s.dispatch_id=d.id AND s.acp_session_id IS NOT NULL) started,
 (d.end_reason IS 'investigator_limit' OR EXISTS(
 SELECT 1 FROM events e WHERE e.item_id=d.item_id AND e.type='worker.updated'
 AND e.actor_kind='system' AND json_extract(e.data,'$.investigator_stop')=d.id)) stopped
 FROM dispatches d JOIN runs r ON r.id=d.run_id AND r.item_id=d.item_id
 WHERE d.item_id=? AND d.role='investigator' AND d.requested_by='docket'
 AND r.is_lead=0 AND r.parent_run_id IS NULL AND EXISTS(
 SELECT 1 FROM events e WHERE e.item_id=d.item_id AND e.type='worker.updated'
 AND e.actor_kind='system' AND json_extract(e.data,'$.investigator.dispatch_id')=d.id
 AND json_extract(e.data,'$.investigator.run_id')=d.run_id) LIMIT 2`,
    )
    .all(bug) as Request[];
  return rows.length === 1 ? rows[0] : undefined;
}

function status(
  state: NoticeRecord['investigation_state'],
  worker: Request,
): Investigation['status'] {
  if (state === 'pending' || state === 'running' || state === 'done') return state;
  if (state !== 'failed') return 'unavailable';
  if (worker.stopped || (worker.started && worker.owner)) return 'stopped';
  if (!worker.started)
    return worker.state === 'ended' || worker.state === 'lost' ? 'never_started' : 'unavailable';
  return worker.state === 'lost' ? 'lost' : 'failed';
}

function answer({ db }: ReadContext, bug: string, run: string): Investigation['answer'] {
  const note = db.sqlite
    .prepare(
      `SELECT json_extract(data,'$.text') body FROM events
 WHERE item_id=? AND run_id=? AND actor_kind='agent' AND type='note.added'
 ORDER BY seq DESC LIMIT 1`,
    )
    .get(bug, run) as { body: unknown } | undefined;
  if (!note) return null;
  if (typeof note.body !== 'string') return 'unavailable';
  const body = note.body.trim();
  if (!body) return 'empty';
  return (
    NOTICE_REASONS.find(
      (key) =>
        key === body ||
        (key === 'limit_faster_than_work'
          ? 'limit faster than the work'
          : key.replaceAll('_', ' ')) === body,
    ) ?? 'unavailable'
  );
}

function tokens({ db, now }: ReadContext, id: string, live: boolean) {
  try {
    const slots = db.sqlite
      .prepare(
        `SELECT fresh_input,cached_input,cache_write,output,ambiguous_fresh_input,
 ambiguous_cached_input,ambiguous_cache_write,ambiguous_output,ambiguous_responses,updated_at
 FROM usage_slots WHERE session_id IN (
 SELECT acp_session_id FROM worker_sessions WHERE dispatch_id=@id
 UNION SELECT mcp_session_id FROM worker_sessions WHERE dispatch_id=@id)`,
      )
      .all({ id }) as Record<string, unknown>[];
    let last = 0,
      total = 0;
    for (const { updated_at, ...counts } of slots) {
      if (typeof updated_at !== 'string') return null;
      last = Math.max(last, Date.parse(updated_at));
      for (const [key, count] of Object.entries(counts)) {
        if (
          typeof count !== 'number' ||
          !Number.isSafeInteger(count) ||
          count < 0 ||
          (key.startsWith('ambiguous') && count > 0)
        )
          return null;
        total += count;
      }
    }
    return Number.isSafeInteger(total) && last && (!live || Date.parse(now) - last < cycle)
      ? total
      : null;
  } catch {
    return null;
  }
}

// Only the structured DKT-594 filing key can identify the placed ticket.
// A repeat shares the originating bug, never a project inferred from UI scope.
function placedTicket({ db }: ReadContext, bug: string) {
  const rows = db.sqlite
    .prepare(
      `SELECT i.project_key project, json_extract(f.value,'$.bug_cause') cause
 FROM items i JOIN notices n ON n.bug_item_id=i.id JOIN json_each(n.findings_json) f
 WHERE i.id=? AND json_extract(f.value,'$.bug_cause') IS NOT NULL LIMIT 2`,
    )
    .all(bug) as { project: string; cause: string }[];
  const row = rows[0];
  if (!row || rows.length !== 1) return;
  let key: unknown;
  try {
    key = JSON.parse(row.cause);
  } catch {
    return;
  }
  if (
    !Array.isArray(key) ||
    key.length !== 4 ||
    key[0] !== row.project ||
    key[1] !== 'not_clear' ||
    key[2] !== 'ticket' ||
    typeof key[3] !== 'string' ||
    !bug.startsWith(row.project + '-')
  )
    return;
  const number = Number(key[3].slice(row.project.length + 1));
  if (Number.isSafeInteger(number) && number > 0 && key[3] === row.project + '-' + number)
    return number;
}

export function withInvestigation(r: ReadContext, n: NoticeRecord): NoticeRecord {
  if (n.investigation_state === 'not_needed' || (!n.bug_id && !n.investigation_state)) return n;
  const worker = n.bug_id && request(r, n.bug_id);
  if (!worker || !n.bug_id)
    return { ...n, investigation: { status: 'unavailable', answer: null, used: null, limit } };
  const phase = status(n.investigation_state, worker);
  const ticket = n.numbers?.share !== undefined ? placedTicket(r, n.bug_id) : undefined;

  return {
    ...n,
    ...(ticket !== undefined ? { numbers: { ...n.numbers, ticket } } : {}),
    investigation: {
      status: phase,
      answer: answer(r, n.bug_id, worker.run_id),
      used: worker.started
        ? tokens(r, worker.id, phase === 'running' || phase === 'pending')
        : null,
      limit,
    },
  };
}
