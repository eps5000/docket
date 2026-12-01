/**
 * DKT-136 (BUILD_SPEC §5.53): overdue check-ins go to the producer first.
 *
 * A run's declared check-in (DKT-134, `current-activity.ts`) that passes with
 * no word from the run is a coordination action, not an owner alert:
 *
 * - **Who acts.** The ticket's epic producer when it has been seen within
 *   `DOCKET_PRODUCER_GRACE`; else the run's coordinator (or the project's);
 *   else the owner at once, saying nobody is on it. A routed action reaches
 *   the owner only once it has stayed unresolved for the producer grace.
 * - **Investigate or Blocked.** A missed check-in alone is an investigation
 *   prompt (`check_in_overdue`). A missed handoff (`phase: 'handoff'`, the
 *   producer next) that nobody has acted on since it was declared is a
 *   confirmed missed pickup (`missed_pickup`): the ticket is Blocked until
 *   its triage owner acts. Any work on the ticket by another agent or the
 *   owner (a note, a claim, a status change) is the pickup, and clears it.
 * - **Clears by itself.** Both are derived on read from the run's current
 *   reading: a new signal, a revised check-in, an explicit handoff, a park or
 *   the run's end clears them, with nothing stored to go stale.
 * - **Delivery.** The two-minute check appends one `run.check_in_overdue`
 *   per run and check-in, which wakes a producer waiting on the change feed;
 *   the host relay points the run's coordinator at it. Docket records and
 *   relays only: it never contacts, restarts or releases an agent.
 */
import type { ActivityDeclaration } from '@docket/shared';
import type { Db } from '../db/client.js';
import { workEventSql } from './activity.js';
import { currentActivityOf } from './current-activity.js';
import { producerPresence } from './epic-producer.js';
import { leaseExpired, ms, utcTime, type RunRow, type RunWindows } from './model.js';
import { projectPause } from './project-pause.js';
import { waitCoordinator } from './wait.js';
import type { WriteContext } from './write.js';

/** Who acts on an overdue check-in, and why it reached the owner, if it did. */
export interface CheckInRoute {
  who: 'agent' | 'owner';
  /** The triage owner: the producer, a coordinator, or the owner. */
  actor: 'producer' | 'coordinator' | 'owner';
  /** The producer's or coordinator's name; null for the owner. */
  name: string | null;
  who_text: string;
  reached: string | null;
}

export interface CheckInRouteFacts {
  item: string;
  producer: { name: string; last_seen: string | null } | null;
  coordinator: string | null;
  /** When the action became due: the missed check-in, or when the run failed. */
  since: string;
  now: string;
  /** `DOCKET_PRODUCER_GRACE`: how long a producer may be silent, and an action stay unresolved. */
  graceMs: number;
}

const minutes = (msValue: number) => {
  const m = Math.max(1, Math.round(msValue / 60_000));
  return m < 120 ? `${m} minutes` : `${Math.round(m / 60)} hours`;
};

/**
 * The producer first, if it's present; then a coordinator; then the owner. A
 * missed pickup goes to the producer too: it is the one who missed it, and
 * the first to put it right. Failed work routes the same way (views.ts).
 */
export function checkInRoute(f: CheckInRouteFacts): CheckInRoute {
  const present = f.producer?.last_seen != null && ms(f.now) - ms(f.producer.last_seen) < f.graceMs;
  const unresolved =
    ms(f.now) - ms(f.since) >= f.graceMs
      ? `Not handled by an agent for ${minutes(f.graceMs)}`
      : null;
  if (present) {
    return {
      who: 'agent',
      actor: 'producer',
      name: f.producer!.name,
      who_text: `The producer (${f.producer!.name})`,
      reached: unresolved,
    };
  }
  if (f.coordinator) {
    return {
      who: 'agent',
      actor: 'coordinator',
      name: f.coordinator,
      who_text: `Your coordinator (${f.coordinator})`,
      reached: unresolved,
    };
  }
  const silent = f.producer
    ? `its producer ${f.producer.name} has been silent ${f.producer.last_seen ? `since ${utcTime(f.producer.last_seen, f.now)}` : 'since it was recorded'}, and no coordinator is named`
    : 'no producer or coordinator is on it';
  return {
    who: 'owner',
    actor: 'owner',
    name: null,
    who_text: `You (${silent})`,
    reached: `${f.item}: ${silent}`,
  };
}

export interface OverdueCheckIn {
  run: RunRow;
  project: string;
  declared: ActivityDeclaration;
  due_at: string;
  /** A handoff to the producer that nobody has acted on since it was declared. */
  pickup: boolean;
  route: CheckInRoute;
}

interface Config {
  liveWindowMs: number;
  staleAfterMs: number;
  producerGraceMs: number;
}

/**
 * Open lead runs whose declared check-in has passed with no word from them.
 * A paused project's runs are held by the owner and raise nothing (decision 53).
 */
export function overdueCheckIns(
  db: Db,
  now: string,
  config: Config,
  items?: ReadonlySet<string>,
): OverdueCheckIn[] {
  return checkInScan(db, now, config, items).overdue;
}

/**
 * One pass over the declared check-ins. `overdue`: as `overdueCheckIns`.
 * `calm`: runs that are quiet as declared, so their silence is no stale run
 * for the owner: a declared wait inside its check-in (CI may take longer
 * than `DOCKET_STALE_AFTER`), or a handoff someone has picked up. A check-in
 * never extends the lease, so a run that never speaks again still ends by
 * lease expiry, with the usual recovery.
 */
export function checkInScan(
  db: Db,
  now: string,
  config: Config,
  items?: ReadonlySet<string>,
): { overdue: OverdueCheckIn[]; calm: Set<string> } {
  const rows = db.sqlite
    .prepare(
      `SELECT r.*, i.project_key AS project_key, i.epic_id AS epic_id FROM runs r
       JOIN items i ON i.id = r.item_id JOIN projects p ON p.key = i.project_key
       WHERE r.is_lead = 1 AND r.state = 'open' AND r.activity_assertion IS NOT NULL
         AND p.deleted_at IS NULL
       ORDER BY r.created_at, r.id`,
    )
    .all() as (RunRow & { project_key: string; epic_id: string | null })[];
  const windows: RunWindows = {
    liveWindowMs: config.liveWindowMs,
    staleAfterMs: config.staleAfterMs,
  };
  const paused = new Map<string, boolean>();
  const pickedUp = db.sqlite.prepare(
    `SELECT 1 FROM events e WHERE e.item_id = ? AND e.at > ? AND coalesce(e.run_id, '') <> ?
       AND ${workEventSql('e')} LIMIT 1`,
  );
  const out: OverdueCheckIn[] = [];
  const calm = new Set<string>();
  for (const run of rows) {
    if (items && !items.has(run.item_id)) continue;
    if (leaseExpired(run, now)) continue;
    const reading = currentActivityOf(run, windows, now);
    if (reading.state === 'expected_wait') calm.add(run.id);
    if (reading.state !== 'overdue' || !reading.declared?.due_at) continue;
    if (!paused.has(run.project_key))
      paused.set(run.project_key, projectPause(db, run.project_key) !== null);
    if (paused.get(run.project_key)) continue;
    const declared = reading.declared;
    const due_at = declared.due_at!;
    // A handoff is the producer's to pick up: once anyone else works on the ticket, it has been.
    const handoff = declared.next_actor === 'producer';
    if (handoff && pickedUp.get(run.item_id, declared.at, run.id)) {
      calm.add(run.id);
      continue;
    }
    const pickup = handoff;
    const producer = run.epic_id ? producerPresence(db, run.epic_id, now) : null;
    out.push({
      run,
      project: run.project_key,
      declared,
      due_at,
      pickup,
      route: checkInRoute({
        item: run.item_id,
        producer,
        coordinator: waitCoordinator(db, run, run.project_key),
        since: due_at,
        now,
        graceMs: config.producerGraceMs,
      }),
    });
  }
  return { overdue: out, calm };
}

/** "ci check-in due 18:00 UTC (declared by dkt-136-implementer at 17:40 UTC)". */
export function checkInText(o: Pick<OverdueCheckIn, 'declared' | 'due_at'>, now: string): string {
  const d = o.declared;
  return `${d.phase} check-in due ${utcTime(o.due_at, now)} (declared by ${d.by}${d.source === 'coordinator' ? ', coordinator' : ''} at ${utcTime(d.at, now)})`;
}

/** The overdue check-ins not yet announced: one `run.check_in_overdue` per run and check-in. */
export function planCheckInAlerts(db: Db, now: string, config: Config): OverdueCheckIn[] {
  const announced = db.sqlite.prepare(
    `SELECT 1 FROM events WHERE type = 'run.check_in_overdue'
       AND json_extract(data, '$.run_id') = ? AND json_extract(data, '$.due_at') = ? LIMIT 1`,
  );
  return overdueCheckIns(db, now, config).filter((o) => !announced.get(o.run.id, o.due_at));
}

/** Append the events; the caller's write serializes them, and a replay finds them announced. */
export function applyCheckInAlerts(w: WriteContext, list: readonly OverdueCheckIn[]): string[] {
  const out: string[] = [];
  for (const o of list) {
    const { run, route } = o;
    const next = route.name ? `${route.actor} ${route.name}` : 'the owner';
    w.event({
      type: 'run.check_in_overdue',
      summary: `${run.item_id} ${o.pickup ? 'handoff not picked up' : 'missed its check-in'}: ${checkInText(o, w.now)}. Next: ${next}`,
      item_id: run.item_id,
      project_key: o.project,
      data: {
        run_id: run.id,
        label: run.label,
        client: run.client,
        phase: o.declared.phase,
        source: o.declared.source,
        declared_by: o.declared.by,
        declared_at: o.declared.at,
        due_at: o.due_at,
        pickup: o.pickup,
        route: { actor: route.actor, name: route.name },
      },
      objects: [{ kind: 'run', id: run.id }],
    });
    out.push(`${run.item_id}:${o.due_at}`);
  }
  return out;
}
