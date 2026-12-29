import { settleSilentStops } from '../domain/dispatches.js';
import { LOST_GRACE_MS } from '../domain/worker-supervision.js';
import { sweepInvestigators } from '../domain/notices/investigate.js';
/**
 * The sweeper (BUILD_SPEC §5.3, §5.4; tasks.md T072).
 *
 * - **Restart sweep,** once at boot before anything else writes (owner
 *   decision 41): open runs stay open, with their claim, workspace and
 *   `run_id`, and each lead's lease runs at least
 *   `DOCKET_RESTART_GRACE_MINUTES` from now. An agent's next call continues;
 *   one that never returns ends by lease expiry. A child run has no lease,
 *   so it gets a deadline the same distance away: any signal clears it, and
 *   a child still silent at it ends with `end_reason: service_restart`,
 *   without touching its parent. Runs are never shown as finished unless the
 *   agent finished them (FR-016).
 * - **Closed tickets** (DKT-783), every `sweepMs` and first: a lead run left open,
 *   waiting or parked on a Done or Canceled ticket ends (`finished`, or `interrupted`
 *   as `canceled`), so an expired one ends as closed rather than `lease_expired`.
 * - **Lease expiry,** every `sweepMs`: an expired lead run is `interrupted`
 *   (`lease_expired`) and its item goes back to Ready with its plan kept. A
 *   part lease past its stored expiry ends as `expired`, even with a parked
 *   holder, with one `lease.ended` naming the holder's coordinator (decision 48).
 * - **Pings,** every `pingMs` (60 s): each open run whose MCP session has
 *   an open `GET` stream is pinged; an answered ping is a *session* signal.
 *   A session without a stream can't be pinged, so its run can only show
 *   *reported* (BUILD_SPEC §5.4; verification V1).
 *
 * - **Recovery flags** (BUILD_SPEC §5.16), every `sweepMs`: parked runs
 *   keep their claim, so the lease sweep skips them (their lease is
 *   suspended), and the restart sweep leaves them parked. The sweep then
 *   notes, once each, the parked runs that became ready to resume, went
 *   unattended or were parked too long, and resources that became orphaned,
 *   in the service log. The Problems rows themselves are derived on read,
 *   like *stale*, so the owner and `recovery_report` see them whether or
 *   not a sweep has run.
 *
 * - **Coordinator parks** (owner decision 44), at boot and every `sweepMs`: a
 *   park past its deadline goes back to open on a restart-grace lease, before
 *   the lease sweep, so a live agent continues and a dead one ends by lease
 *   expiry. A deadline that passed while Docket was down is handled at boot.
 *
 * - **Overdue check-ins** (DKT-136; BUILD_SPEC §5.53), on the two-minute
 *   run-activity tick: one `run.check_in_overdue` per run and declared
 *   check-in that passed, which wakes the producer and the relay. The routed
 *   Problems themselves are derived on read.
 *
 * - **The drift check** (owner decision 30; BUILD_SPEC §5.19), at startup and
 *   every `DOCKET_DRIFT_CHECK_INTERVAL`: each push install's location is
 *   read (never written) and compared with its manifest; see
 *   `startDriftCheck` below.
 *
 * Displayed run state (live, reported, stale) is derived on every read from
 * the stored signals, so there is nothing to re-derive here beyond keeping
 * those signals and leases current.
 */
import { answerSchedule } from '../domain/questions/delivery.js';
import { readContext } from '../domain/contracts.js';
import { agingFrom, decisionHold, heldByOwner } from '../domain/decision-hold.js';
import { clearIdleConflicts, idleTickets } from '../domain/idle.js';
import { ms } from '../domain/model.js';
import { CLOSED_TICKET_RUNS_SQL, endClosedTicketRun } from '../domain/closed-ticket-runs.js';
import type { RunRow } from '../domain/model.js';
import { orphans, parkInfo } from '../domain/recovery-model.js';
import { clearWaitingDeadlines } from '../domain/requested-workers.js';
import {
  RADAR_DEBOUNCE_MS,
  RADAR_FIRST_MS,
  RADAR_INTERVAL_MS,
  RADAR_MIN_GAP_MS,
  radarProjects,
  radarTriggers,
  type RadarRunResult,
} from '../domain/radar.js';
import { hostGitPasses } from '../domain/host-git.js';
import { publishGithubMergeQueueHealth, publishGithubSyncHealth } from '../domain/sync.js';
import { planRunActivity } from '../domain/run-activity.js';
import {
  applyWaitCheck,
  hasWaitEvent,
  planWaitCheck,
  storeWaitBookkeeping,
} from '../domain/wait.js';
import {
  classifyLegacyOverlaps,
  clearHistoricalEpicChanges,
  expirePartLeases,
} from '../domain/shared-changes.js';
import { checkProjectWorktrees } from '../domain/worktree-check.js';
import { applyCheckInAlerts, planCheckInAlerts } from '../domain/check-ins.js';
import { OWNER_ACTOR, SYSTEM_ACTOR, type WriteContext } from '../domain/write.js';
import {
  clearSweepFailure,
  pruneRecoveredSweepFailures,
  recordSweepFailure,
  sweepFailureReason,
  type SweepPhase,
} from '../domain/sweep-failures.js';
import type { Runtime } from '../runtime.js';

export const SWEEP_MS = 15_000;
/** A stalled item cannot monopolize a pass after a long time offline. */
const SWEEP_ITEMS_PER_PHASE = 8;
const sweepCursors = new WeakMap<Runtime, Map<string, string>>();

function logItemFailure(runtime: Runtime, phase: SweepPhase, id: string, error: unknown): void {
  const reason = sweepFailureReason(error);
  try {
    const failure = recordSweepFailure(runtime.db, phase, id, runtime.clock().toISOString(), error);
    runtime.log(
      `sweeper: ${phase} ${id} ${failure?.item_id ?? 'unknown item'} cleanup failed: ${reason}`,
    );
  } catch {
    runtime.log(
      `sweeper: ${phase} ${id} cleanup failed: ${reason}; failure bookkeeping unavailable`,
    );
  }
}

function dueIds(
  runtime: Runtime,
  phase: string,
  query: string,
  limit = SWEEP_ITEMS_PER_PHASE,
): string[] {
  const cursors = sweepCursors.get(runtime) ?? new Map<string, string>();
  sweepCursors.set(runtime, cursors);
  let cursor = cursors.get(phase) ?? '';
  const select = runtime.db.sqlite.prepare(query);
  let rows = select.all(runtime.clock().toISOString(), cursor, limit) as {
    id: string;
  }[];
  if (rows.length === 0 && cursor) {
    cursor = '';
    rows = select.all(runtime.clock().toISOString(), cursor, limit) as {
      id: string;
    }[];
  }
  cursors.set(phase, rows.at(-1)?.id ?? cursor);
  return rows.map((row) => row.id);
}
/**
 * DKT-650: owner answers whose time has come go to their agents, and relays
 * that waited for another coordinator's attempt are written. As the owner,
 * because the installed relay counts only the owner's `question.relayed`. What
 * is due is worked out from what is stored, so a restart loses nothing.
 */
export function answersOnce(
  runtime: Runtime,
  schedule?: (deadline: number | null) => void,
): number {
  const read = readContext(runtime.db, SYSTEM_ACTOR, runtime.clock());
  const { due, nextDeadline } = answerSchedule(read);
  schedule?.(nextDeadline);
  if (!due) return 0;
  return runtime.write.run({ actor: OWNER_ACTOR, operation: 'questions.send-due', args: {} }, (w) =>
    runtime.services.questions.sendDue(w),
  ).result;
}

export const PING_MS = 60_000;
/** How long a ping may take before it doesn't count. */
export const PING_TIMEOUT_MS = 10_000;
/** B76: how often the radar looks for a new pass of git facts from the host helper. */
export const RADAR_FACTS_MS = 30_000;
/** Decision 42: how often parked and silent runs are checked for newer activity. */
export const RUN_ACTIVITY_MS = 120_000;
/** B52: after the listener is up, and after the radar's first pass has started. */
export const RUN_ACTIVITY_FIRST_MS = 30_000;

/**
 * At boot (decision 41): open runs keep their claim, with a lease of at least
 * the grace, or for a child a deadline to signal. A child whose deadline passed
 * while Docket was down ends first: another restart doesn't give it more time.
 */
export function restartSweep(runtime: Runtime): {
  kept: string[];
  ended: string[];
  /** Decision 44: coordinator parks whose deadline passed while Docket was down. */
  unparked: string[];
} {
  const ended: string[] = [];
  const unparked: string[] = [];
  // An older version gave a waiting request a deadline too; nobody could have kept it (DKT-686).
  clearWaitingDeadlines(runtime.db);
  // Boot handles every overdue record before the service opens; the recurring
  // pass uses its per-phase limit to protect request latency.
  for (const id of dueIds(
    runtime,
    'boot-children',
    `SELECT id FROM runs WHERE is_lead = 0 AND state IN ('open','needs_input')
     AND restart_deadline_at <= ? AND id > ? ORDER BY id LIMIT ?`,
    -1,
  )) {
    try {
      const result = runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'sweeper.restart-child', args: { id } },
        (w) => runtime.services.runs.endSilentChildren(w, id),
      ).result;
      ended.push(...result.ended);
      clearSweepFailure(runtime.db, 'children', id);
    } catch (error) {
      logItemFailure(runtime, 'children', id, error);
    }
  }
  for (const id of dueIds(
    runtime,
    'boot-parks',
    `SELECT r.id FROM runs r JOIN items i ON i.id = r.item_id
     WHERE r.state = 'parked' AND r.coordinator_park IS NOT NULL
       AND json_extract(r.coordinator_park,'$.until') <= ? AND r.id > ?
       AND i.project_key NOT IN (SELECT project_key FROM decision_records
         WHERE pauses_project = 1 AND status = 'active')
     ORDER BY r.id LIMIT ?`,
    -1,
  )) {
    try {
      const result = runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'sweeper.restart-park', args: { id } },
        (w) => runtime.services.runs.expireCoordinatorParks(w, id),
      ).result;
      unparked.push(...result.expired);
      clearSweepFailure(runtime.db, 'parks', id);
    } catch (error) {
      logItemFailure(runtime, 'parks', id, error);
    }
  }
  const { kept } = runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'sweeper.restart-keep', args: {} },
    (w) => runtime.services.runs.keepOpenRuns(w, { graceMs: runtime.config.restartGraceMs }),
  ).result;
  return { kept, ended, unparked };
}

/**
 * One sweep: expired leases (`interrupted`), and child runs silent past their
 * restart deadline (`children`). A sweep with nothing to end writes nothing.
 */
export function sweepOnce(runtime: Runtime): {
  interrupted: string[];
  children: string[];
  /** Decision 42: stories whose producer's hold ran out with no worker, back in Ready. */
  returned: string[];
  /** Decision 44: coordinator parks past their deadline, back on a short lease. */
  unparked: string[];
  /** Decision 48: part leases past their stored expiry, now ended. */
  part_leases: string[];
  /** DKT-783: lead runs left on Done or Canceled tickets, now ended. */
  closed: string[];
} {
  const result = {
    interrupted: [] as string[],
    children: [] as string[],
    returned: [] as string[],
    unparked: [] as string[],
    part_leases: [] as string[],
    closed: [] as string[],
  };
  const phase = (
    name: SweepPhase,
    query: string,
    collect: string[],
    apply: (w: WriteContext, id: string) => string[],
  ) => {
    let ids: string[];
    try {
      ids = dueIds(runtime, name, query);
    } catch {
      runtime.log(`sweeper: ${name} candidate lookup failed`);
      return;
    }
    for (const id of ids) {
      try {
        const committed = runtime.write.run(
          { actor: SYSTEM_ACTOR, operation: `sweeper.${name}`, args: { id } },
          (w) => apply(w, id),
        ).result;
        collect.push(...committed);
        clearSweepFailure(runtime.db, name, id);
      } catch (err) {
        logItemFailure(runtime, name, id, err);
      }
    }
  };
  // DKT-783: a closed ticket's leftover leads end first, whatever their lease or park.
  // `dueIds` passes the time first; this phase doesn't need it.
  phase(
    'closed',
    `${CLOSED_TICKET_RUNS_SQL} AND ? IS NOT NULL AND r.id > ? ORDER BY r.id LIMIT ?`,
    result.closed,
    (w, id) => endClosedTicketRun(w, id),
  );
  // A park receives a new lease before expired leads are considered. Each
  // candidate commits on its own, so an invalid item cannot roll back another.
  phase(
    'parks',
    `SELECT r.id FROM runs r JOIN items i ON i.id = r.item_id
     WHERE r.state = 'parked' AND r.coordinator_park IS NOT NULL
       AND json_extract(r.coordinator_park, '$.until') <= ? AND r.id > ?
       AND i.project_key NOT IN (SELECT project_key FROM decision_records
         WHERE pauses_project = 1 AND status = 'active')
     ORDER BY r.id LIMIT ?`,
    result.unparked,
    (w, id) => runtime.services.runs.expireCoordinatorParks(w, id).expired,
  );
  phase(
    'leases',
    `SELECT id FROM runs WHERE is_lead = 1 AND state IN ('open','needs_input')
     AND lease_expires_at IS NOT NULL AND lease_expires_at <= ? AND id > ?
     ORDER BY id LIMIT ?`,
    result.interrupted,
    (w, id) => runtime.services.runs.expireLeases(w, id).interrupted,
  );
  phase(
    'children',
    `SELECT id FROM runs WHERE is_lead = 0 AND state IN ('open','needs_input')
     AND restart_deadline_at IS NOT NULL AND restart_deadline_at <= ? AND id > ?
     ORDER BY id LIMIT ?`,
    result.children,
    (w, id) => runtime.services.runs.endSilentChildren(w, id).ended,
  );
  phase(
    'holds',
    `SELECT id FROM runs WHERE producer_hold_until IS NOT NULL
     AND producer_hold_until <= ? AND id > ? ORDER BY id LIMIT ?`,
    result.returned,
    (w, id) => runtime.services.runs.expireProducerHolds(w, id).returned,
  );
  phase(
    'parts',
    `SELECT l.id FROM part_leases l JOIN projects p ON p.key = l.project_key
     WHERE l.ended_at IS NULL AND l.expires_at <= ? AND l.id > ?
       AND p.deleted_at IS NULL ORDER BY l.id LIMIT ?`,
    result.part_leases,
    (w, id) => expirePartLeases(w, id).ended,
  );
  // Chat leases must expire even when the host runner is stopped.
  phase(
    'chat-turns',
    `SELECT id FROM chat_turns WHERE state = 'running' AND lease_until <= ?
     AND id > ? ORDER BY id LIMIT ?`,
    [],
    (w, id) => {
      runtime.services.chatTurns.expire(w, id);
      return [];
    },
  );
  runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'sweeper.stopped-workers', args: {} }, (w) =>
    settleSilentStops(w, LOST_GRACE_MS),
  );
  // Pending uploads and retained chat files use the same data-volume lifecycle as documents.
  runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'chat.attachments.sweep', args: {} }, (w) =>
    runtime.services.chatAttachments.sweep(w),
  );
  try {
    pruneRecoveredSweepFailures(runtime.db, runtime.clock().toISOString());
  } catch {
    runtime.log('sweeper: failure bookkeeping unavailable');
  }
  return result;
}

/**
 * Decision 62 (idle.ts): clear the radar findings and undecided overlaps open
 * against idle tickets, each with its reason. Finding none writes nothing.
 */
export function idleOnce(runtime: Runtime): { findings: string[]; overlaps: string[] } {
  const read = readContext(runtime.db, SYSTEM_ACTOR, runtime.clock());
  const idle = idleTickets(runtime.db, read.now);
  if (idle.size === 0) return { findings: [], overlaps: [] };
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'idle.check', args: {} }, (w) =>
    clearIdleConflicts(w),
  ).result;
}

/**
 * One activity check (decision 42; run-activity.ts): read git and events
 * outside any transaction, then store what changed. Finding nothing new writes
 * nothing. Returns the runs newly flagged.
 */
export async function runActivityOnce(runtime: Runtime, signal?: AbortSignal): Promise<string[]> {
  const findings = await planRunActivity(
    runtime.db,
    runtime.config,
    runtime.clock().toISOString(),
    signal,
  );
  if (signal?.aborted || findings.length === 0) return [];
  const known = findings.filter((f) => !f.raised);
  if (known.length > 0) {
    runtime.services.runs.refreshActivity(
      readContext(runtime.db, SYSTEM_ACTOR, runtime.clock()),
      known,
    );
  }
  const fresh = findings.filter((f) => f.raised);
  if (fresh.length === 0) return [];
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'run.activity', args: {} }, (w) =>
    runtime.services.runs.recordActivity(w, fresh),
  ).result.raised;
}

/**
 * Decision 45 (wait.ts): raise and clear the wait flags, and tell a coordinator
 * once when a parked run can resume. Database only, so slow git can't delay it.
 * Finding nothing new writes nothing.
 */
export function waitCheckOnce(runtime: Runtime): {
  raised: string[];
  cleared: string[];
  resumable: string[];
} {
  const all = planWaitCheck(runtime.db, runtime.clock().toISOString());
  // A flag's step or left-the-park time is bookkeeping: no event, so not a mutation.
  storeWaitBookkeeping(
    runtime.db,
    all.filter((c) => !hasWaitEvent(c)),
  );
  const changes = all.filter(hasWaitEvent);
  if (changes.length === 0) return { raised: [], cleared: [], resumable: [] };
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'run.wait', args: {} }, (w) =>
    applyWaitCheck(w, changes),
  ).result;
}

/**
 * DKT-136 (check-ins.ts): announce each overdue check-in once, so a producer
 * waiting on the change feed wakes within two minutes and the relay can point
 * the run's coordinator at it. Database only; finding nothing new writes nothing.
 */
export function checkInOnce(runtime: Runtime): string[] {
  const due = planCheckInAlerts(runtime.db, runtime.clock().toISOString(), runtime.config);
  if (due.length === 0) return [];
  return runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'run.check_in', args: {} }, (w) =>
    // Recheck inside the write: another tick may have announced it, or the run spoken since.
    applyCheckInAlerts(w, planCheckInAlerts(w.db, w.now, runtime.config)),
  ).result;
}

/**
 * Check parked and silent runs soon after startup and every two minutes, so a
 * flag shows within a few minutes (decision 42). Skips a tick still running.
 * The wait check (decision 45) runs on every tick, even while git is still busy.
 */
export function startRunActivity(
  runtime: Runtime,
  opts: { intervalMs?: number; firstMs?: number } = {},
): Sweeper {
  let stopped = false;
  let running: Promise<void> | null = null;
  const stopping = new AbortController();
  const tick = () => {
    if (stopped) return;
    try {
      const { raised, resumable } = waitCheckOnce(runtime);
      if (raised.length > 0) runtime.log(`wait check: flagged ${raised.join(', ')}`);
      if (resumable.length > 0) runtime.log(`wait check: can resume ${resumable.join(', ')}`);
    } catch (err) {
      runtime.log(`wait check: failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      const overdue = checkInOnce(runtime);
      if (overdue.length > 0) runtime.log(`check-ins: overdue ${overdue.join(', ')}`);
    } catch (err) {
      runtime.log(`check-ins: failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (running) return;
    running = runActivityOnce(runtime, stopping.signal)
      .then((raised) => {
        if (raised.length > 0) runtime.log(`run activity: flagged ${raised.join(', ')}`);
      })
      .catch((err: unknown) => {
        runtime.log(`run activity: failed: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        running = null;
      });
  };
  const first = setTimeout(tick, opts.firstMs ?? RUN_ACTIVITY_FIRST_MS);
  first.unref();
  const timer = setInterval(tick, opts.intervalMs ?? RUN_ACTIVITY_MS);
  timer.unref();
  return {
    stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      stopping.abort();
      return running ?? undefined;
    },
  };
}

/**
 * The recovery flags raised now (BUILD_SPEC §5.16), as `<kind>:<id>` keys:
 * `resume_ready:<run>`, `resume_unattended:<run>`, `parked_too_long:<run>`,
 * `orphaned:<resource>`. Read-only.
 */
export function recoveryFlags(runtime: Runtime): Map<string, string> {
  const { db, config } = runtime;
  const now = runtime.clock().toISOString();
  const flags = new Map<string, string>();
  for (const run of db.sqlite
    .prepare("SELECT * FROM runs WHERE state = 'parked'")
    .all() as RunRow[]) {
    const since = run.parked_at ?? run.updated_at;
    const info = parkInfo(db, run, now);
    if (info.resume_ready) {
      flags.set(`resume_ready:${run.id}`, `${run.item_id} (${run.id}) is ready to resume`);
      if (ms(now) - ms(info.ready_since!) >= config.resumeUnattendedMs)
        flags.set(
          `resume_unattended:${run.id}`,
          `${run.item_id} (${run.id}) is ready to resume, unattended`,
        );
    }
    // Decision 48: an owner's decision holds it, and aging restarts when the owner lifts it.
    const hold = decisionHold(db, run);
    if (!heldByOwner(hold) && ms(now) - ms(agingFrom(since, hold)) >= config.parkMaxMs)
      flags.set(`parked_too_long:${run.id}`, `${run.item_id} (${run.id}) is parked too long`);
  }
  for (const o of orphans(db, now, config.orphanAfterMs)) {
    flags.set(
      `orphaned:${o.resource.id}`,
      `${o.run.item_id} left ${o.resource.label} (${o.resource.id}) running`,
    );
  }
  return flags;
}

/** Log each recovery flag once, when it is first raised; returns the new ones. */
export function flagOnce(runtime: Runtime, seen: Set<string>): string[] {
  const flags = recoveryFlags(runtime);
  const raised = [...flags.keys()].filter((k) => !seen.has(k));
  for (const k of raised) runtime.log(`sweeper: ${flags.get(k)}`);
  for (const k of [...seen]) if (!flags.has(k)) seen.delete(k);
  for (const k of raised) seen.add(k);
  return raised;
}

/** Ping the open runs' sessions; each answered ping is a session signal. Returns the runs signalled. */
export async function pingOnce(runtime: Runtime, timeoutMs = PING_TIMEOUT_MS): Promise<string[]> {
  const sessions = runtime.services.runs.openRunSessions(
    readContext(runtime.db, SYSTEM_ACTOR, runtime.clock()),
  );
  const bySession = new Map<string, string[]>();
  for (const s of sessions)
    bySession.set(s.session_id, [...(bySession.get(s.session_id) ?? []), s.run_id]);
  const signalled: string[] = [];
  await Promise.all(
    [...bySession].map(async ([sessionId, runIds]) => {
      if (!runtime.mcp.hasStream(sessionId)) return;
      const answered = await runtime.mcp.ping(sessionId, timeoutMs);
      if (!answered) return;
      const read = readContext(runtime.db, SYSTEM_ACTOR, runtime.clock());
      for (const run_id of runIds) {
        runtime.services.runs.recordSignal(read, {
          run_id,
          kind: 'session',
          session_id: sessionId,
        });
        signalled.push(run_id);
      }
    }),
  );
  return signalled;
}

export interface Sweeper {
  /** Stops the job; a job with work in flight returns a promise for its end (B52). */
  stop(): void | Promise<void>;
}

/** Start the periodic lease sweep and pings. The restart sweep is separate (`restartSweep`, at boot). */
export function startSweeper(
  runtime: Runtime,
  opts: { sweepMs?: number; pingMs?: number } = {},
): Sweeper {
  const report = (what: string, err: unknown) =>
    runtime.log(`sweeper: ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
  const seen = new Set<string>();
  let stopped = false;
  let sweeping: Promise<void> | null = null;
  // Wake independently at the stored deadline, with the regular sweep as
  // recovery. Re-read on every wake: another answer may have
  // moved it, or Send these now or a competing sweep may have sent it.
  let answerTimer: NodeJS.Timeout | undefined;
  const checkAnswers = () => {
    if (stopped) return;
    try {
      const told = answersOnce(runtime, (deadline) => {
        clearTimeout(answerTimer);
        if (deadline === null) return;
        answerTimer = setTimeout(checkAnswers, Math.max(0, deadline - runtime.clock().getTime()));
        answerTimer.unref();
      });
      if (told > 0) runtime.log(`sweeper: owner answers went to ${told} items`);
    } catch (err) {
      report('owner answers', err);
    }
  };
  // Undo emits the original question.answered type and can restore a
  // deadline earlier than the next sweep, even just after a restart.
  // Defer the read/write until the committing call has returned.
  const onAnswerChange = (seqs: number[]) => {
    if (stopped) return;
    try {
      const changed = runtime.db.sqlite
        .prepare(
          `SELECT 1 FROM events WHERE seq IN (SELECT value FROM json_each(?))
           AND type = 'question.answered' LIMIT 1`,
        )
        .get(JSON.stringify(seqs));
      if (changed) queueMicrotask(checkAnswers);
    } catch (err) {
      report('answer change', err);
    }
  };
  runtime.bus.on('change', onAnswerChange);
  checkAnswers(); // Recover overdue and near-deadline batches at startup.
  const yieldToRequests = () => new Promise<void>((resolve) => setImmediate(resolve));
  const tick = () => {
    if (stopped || sweeping) return;
    try {
      runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'notice.limit', args: {} },
        sweepInvestigators,
      );
    } catch {
      runtime.log('Investigator check unavailable');
    }
    // Each phase finishes its own read or write transaction, then gives health
    // probes and ordinary reads a turn before the next recovery phase.
    sweeping = (async () => {
      try {
        const { interrupted, children, returned, unparked, part_leases } = sweepOnce(runtime);
        if (unparked.length > 0)
          runtime.log(`sweeper: coordinator park ran out for ${unparked.join(', ')}`);
        if (interrupted.length > 0)
          runtime.log(`sweeper: lease expired for ${interrupted.join(', ')}`);
        if (children.length > 0)
          runtime.log(`sweeper: no signal after the restart from ${children.join(', ')}`);
        if (returned.length > 0)
          runtime.log(`sweeper: producer hold ran out on ${returned.join(', ')}`);
        if (part_leases.length > 0)
          runtime.log(`sweeper: part lease expired: ${part_leases.join(', ')}`);
      } catch (err) {
        report('lease sweep', err);
      }
      await yieldToRequests();
      if (stopped) return;
      checkAnswers();
      await yieldToRequests();
      if (stopped) return;
      try {
        flagOnce(runtime, seen);
      } catch (err) {
        report('recovery flags', err);
      }
      await yieldToRequests();
      if (stopped) return;
      try {
        const { findings, overlaps } = idleOnce(runtime);
        if (findings.length + overlaps.length > 0)
          runtime.log(
            `sweeper: cleared ${findings.length + overlaps.length} conflicts with idle tickets`,
          );
      } catch (err) {
        report('idle check', err);
      }
      await yieldToRequests();
      if (stopped) return;
      try {
        publishGithubSyncHealth(runtime.write, runtime.clock().toISOString());
        publishGithubMergeQueueHealth(runtime.write, runtime.clock().toISOString());
      } catch (err) {
        report('GitHub sync health', err);
      }
    })().finally(() => {
      sweeping = null;
    });
  };
  const sweep = setInterval(tick, opts.sweepMs ?? SWEEP_MS);
  let pinging = false;
  const ping = setInterval(() => {
    if (pinging) return;
    pinging = true;
    pingOnce(runtime)
      .catch((err: unknown) => report('ping', err))
      .finally(() => {
        pinging = false;
      });
  }, opts.pingMs ?? PING_MS);
  sweep.unref();
  ping.unref();
  return {
    stop() {
      stopped = true;
      runtime.bus.off('change', onAnswerChange);
      clearTimeout(answerTimer);
      clearInterval(sweep);
      clearInterval(ping);
      return sweeping ?? undefined;
    },
  };
}

// ---- The scheduled drift check (owner decision 30; BUILD_SPEC §5.19; T161) ----

/**
 * One drift check: read every push install's location through B24's guarded
 * reader (outside any transaction; nothing is written there), then record
 * what changed in one write. A check that finds nothing new writes nothing.
 */
export async function driftCheckOnce(runtime: Runtime): Promise<{ drift_ids: string[] }> {
  const read = readContext(runtime.db, SYSTEM_ACTOR, runtime.clock());
  // Decision 56: updates the project has merged become its install.
  const landed = await runtime.services.installs.landedUpdates(read);
  if (landed.length > 0) {
    runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'installs.update_landed', args: { ids: landed } },
      (w) => runtime.services.installs.confirmLanded(w, { ids: landed }),
    );
  }
  const reports = await runtime.services.drift.checkPushInstalls(read);
  if (reports.length === 0) return { drift_ids: [] };
  return runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'drift.check', args: { reports } },
    (w) => runtime.services.drift.recordChecks(w, { reports }),
  ).result;
}

/**
 * Run the drift check at startup and every `DOCKET_DRIFT_CHECK_INTERVAL`
 * (default 15 min); off when the interval is `0` or `off`. Tests pass a
 * shorter `intervalMs`. A check still running when the next is due is
 * skipped, not stacked.
 */
export function startDriftCheck(
  runtime: Runtime,
  opts: { intervalMs?: number | null } = {},
): Sweeper {
  const interval =
    opts.intervalMs === undefined ? runtime.config.driftCheckIntervalMs : opts.intervalMs;
  if (!interval) return { stop() {} };
  let running = false;
  let stopped = false;
  const tick = () => {
    if (running || stopped) return;
    running = true;
    driftCheckOnce(runtime)
      .then(({ drift_ids }) => {
        if (drift_ids.length > 0) {
          runtime.log(`drift check: ${drift_ids.length} agent file change(s) outside Docket`);
        }
      })
      .catch((err: unknown) =>
        runtime.log(`drift check: failed: ${err instanceof Error ? err.message : String(err)}`),
      )
      .finally(() => {
        running = false;
      });
  };
  tick();
  const timer = setInterval(tick, interval);
  timer.unref();
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

// ---- The conflict radar (owner decision 36; BUILD_SPEC §5.21; T184) ----

/**
 * One radar run for a project (domain/radar.ts): plan (read the database and
 * trial-merge, outside any transaction), record the findings through the
 * write path, then stamp the run. A run that finds nothing new writes no
 * event. `actor` is the system for scheduled runs. During a run for the same
 * project, this joins it (B52).
 */
export function radarRunOnce(
  runtime: Runtime,
  project: string,
  actor = SYSTEM_ACTOR,
  signal?: AbortSignal,
): Promise<RadarRunResult> {
  return runtime.services.sharedChanges.runRadar(
    { key: project },
    {
      read: () => readContext(runtime.db, actor, runtime.clock()),
      record: (fn) => {
        const out = runtime.write.run(
          { actor, operation: 'radar.run', args: { key: project } },
          fn,
        );
        return { result: out.result, mutation_id: out.mutation_id };
      },
      signal,
    },
  );
}

/**
 * Decision 39, once at startup: open overlap questions from before it get the
 * new rule. DKT-468 first removes historical packet changes Docket attached to
 * epics and resolves their automatic overlaps. Owner-decided pairs stay put.
 */
export function classifyLegacyOverlapsOnce(runtime: Runtime): number {
  return runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'overlaps.classify', args: {} },
    (w) => {
      clearHistoricalEpicChanges(w, runtime.services.links);
      return classifyLegacyOverlaps(w, runtime.services.links);
    },
  ).result;
}

/**
 * Run the radar for every project with a repository soon after the listener
 * is up and every 15 minutes (BUILD_SPEC §5.21: at least every 15 minutes), and
 * for a project soon after one of its items reports a branch or a commit
 * (decision 39; debounced, and at most once per `minGapMs`). Tests pass shorter
 * times, or null to turn either off. A failing project is logged and skipped;
 * the others still run.
 *
 * B52: a pass takes the projects one at a time, a project never has two jobs,
 * and a report that lands during a job, or an item that changed during it,
 * gets another run afterwards. `stop` cancels the git in flight and waits.
 */
export function startRadar(
  runtime: Runtime,
  opts: {
    intervalMs?: number | null;
    debounceMs?: number | null;
    minGapMs?: number;
    firstMs?: number;
    /** B76: how often to look for a new pass from the host helper; null turns it off. */
    factsMs?: number | null;
  } = {},
): Sweeper {
  const interval = opts.intervalMs === undefined ? RADAR_INTERVAL_MS : opts.intervalMs;
  const debounce = opts.debounceMs === undefined ? RADAR_DEBOUNCE_MS : opts.debounceMs;
  const minGap = opts.minGapMs ?? RADAR_MIN_GAP_MS;
  if (!interval && !debounce) return { stop() {} };
  let stopped = false;
  const lastRun = new Map<string, number>();
  const pending = new Map<string, NodeJS.Timeout>();
  const stopping = new AbortController();
  /** The job in flight per project: its radar run, then its worktree check. */
  const jobs = new Map<string, Promise<void>>();
  /** Projects with a report since their job began: they run again after it. */
  const again = new Set<string>();
  const runProject = (key: string, reported: boolean): Promise<void> => {
    const live = jobs.get(key);
    if (live) {
      if (reported) again.add(key);
      return live;
    }
    lastRun.set(key, Date.now());
    const job = (async () => {
      try {
        const run = await radarRunOnce(runtime, key, SYSTEM_ACTOR, stopping.signal);
        // It joined a *Run radar now*, whose reads may predate this report.
        if ((reported && run.joined) || run.applied.discarded || run.applied.stale.length > 0) {
          again.add(key);
        }
        const unread = run.plan.unknown;
        if (unread.branches.length + unread.pairs.length + unread.items.length > 0) {
          runtime.log(
            `radar: ${key}: the helper's facts don't answer everything; those findings are unchanged`,
          );
        }
      } catch (err) {
        if (!stopped) {
          runtime.log(`radar: ${key} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (stopped) return;
      // Decision 41: what ended runs really left behind, from the helper's facts.
      try {
        await checkProjectWorktrees(
          runtime.db,
          runtime.config,
          key,
          runtime.clock().toISOString(),
          stopping.signal,
        );
      } catch (err) {
        if (!stopped) {
          runtime.log(
            `worktree check: ${key} failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    })().finally(() => {
      jobs.delete(key);
      if (again.delete(key)) schedule(key);
    });
    jobs.set(key, job);
    return job;
  };
  let passing = false;
  const tick = async () => {
    if (stopped || passing) return;
    passing = true;
    try {
      for (const key of radarProjects(runtime.db)) {
        if (stopped) break;
        await runProject(key, false);
      }
    } catch (err) {
      if (!stopped) {
        runtime.log(`radar: pass failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      passing = false;
    }
  };
  // Decision 39: run soon after a branch or commit is reported, at most once per `minGap`.
  const schedule = (key: string) => {
    if (stopped || pending.has(key)) return;
    const since = Date.now() - (lastRun.get(key) ?? 0);
    const timer = setTimeout(
      () => {
        pending.delete(key);
        if (!stopped) void runProject(key, true);
      },
      Math.max(debounce ?? 0, minGap - since),
    );
    timer.unref();
    pending.set(key, timer);
  };
  const onChange = (seqs: number[]) => {
    if (stopped || !debounce) return;
    try {
      for (const key of radarTriggers(runtime.db, seqs)) schedule(key);
    } catch (err) {
      runtime.log(`radar: trigger failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (debounce) runtime.bus.on('change', onChange);
  // B76: the radar judges from the helper's facts, so a new pass is worth a run soon.
  // What's there at startup is covered by the first scheduled pass.
  let passes = new Map<string, string>();
  try {
    passes = hostGitPasses(runtime.db);
  } catch {
    // A first look that fails just means the next one schedules everything it sees.
  }
  const factsMs = opts.factsMs === undefined ? RADAR_FACTS_MS : opts.factsMs;
  const watch =
    factsMs && debounce
      ? setInterval(() => {
          if (stopped) return;
          try {
            for (const [key, pass] of hostGitPasses(runtime.db)) {
              if (passes.get(key) === pass) continue;
              passes.set(key, pass);
              schedule(key);
            }
          } catch (err) {
            runtime.log(
              `radar: facts check failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }, factsMs)
      : null;
  watch?.unref();
  const first = interval ? setTimeout(() => void tick(), opts.firstMs ?? RADAR_FIRST_MS) : null;
  first?.unref();
  const timer = interval ? setInterval(() => void tick(), interval) : null;
  timer?.unref();
  return {
    stop() {
      stopped = true;
      if (first) clearTimeout(first);
      if (timer) clearInterval(timer);
      if (watch) clearInterval(watch);
      for (const t of pending.values()) clearTimeout(t);
      pending.clear();
      runtime.bus.off('change', onChange);
      stopping.abort();
      return Promise.allSettled(jobs.values()).then(() => undefined);
    },
  };
}
