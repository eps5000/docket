/**
 * Lead claims, leases, runs and signals (BUILD_SPEC §5.3, §5.4): the `runs` service.
 *
 * US1 (T071) implements claims, release, child runs, heartbeats, finishing,
 * signals and lease expiry. US11 (T099) adds recovery (BUILD_SPEC §5.16):
 * claim and start record the workspace, orchestrator, `external` and the
 * brief (an immutable `brief` document version); heartbeats patch the
 * workspace and declare or release resources; `park_run` suspends the lease
 * and any later call resumes it (the MCP signal hook calls `resume`);
 * `finish_run` warns about unreleased resources and unpushed commits.
 *
 * US6 (T120) adds the owner's *Release lead claim* and *Return to Ready*.
 * Both are undoable, and undo restores the item's status, never the run
 * (BUILD_SPEC §5.1, §5.3). Ending a lead on the owner's behalf is
 * `endLeadForOwner`, which US7's owner cancel reuses with `canceled`.
 */
import { OWNER_STOP_NOTE, OWNER_STOPPED, ownerStopped } from './owner-stop.js';
import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  RESOURCE_KIND_LABELS,
  ToolError,
  activityText,
  COORDINATOR_PARK,
  jsonBytes,
  LIMITS,
  taskContractSchema,
  type ActivityDeclaration,
  type ActivityPhase,
  type ItemSummary,
  type OrchestratorRef,
  type ResourceKind,
  type RunStatusUpdate,
  type SignalKind,
  type WaitingOn,
} from '@docket/shared';
import {
  readContext,
  type In,
  type Out,
  type ReceiptContext,
  type InstructionReportInput,
  type RunSignalInput,
  type ResumePurpose,
  type RunsService,
  type ServiceDeps,
} from './contracts.js';
import { newId } from './ids.js';
import { eligibleBug } from './notices/investigate.js';
import { dispatchState, planDispatch } from './dispatcher.js';
import {
  assertRequestBound,
  checkoutOf,
  clearWaitingDeadlines,
  endRequestedRun,
  requestedBrief,
  requestedRole,
} from './requested-workers.js';
import {
  parkInfo,
  parseJson,
  sameSha,
  storedWorkspace,
  unpushedCount,
  type StoredWorkspace,
} from './recovery-model.js';
import {
  activeLead,
  actorName,
  assertCallerRun,
  callerName,
  coordinatorParkOf,
  currentSteps,
  displayRunState,
  getRun,
  isRunOpen,
  OPEN_STORED_SQL,
  isoPlus,
  leaseExpired,
  ms,
  requireItem,
  runEndedError,
  summaryOf,
  utcTime,
  windowsOf,
  type ItemRow,
  type RunRow,
} from './model.js';
import { evaluate } from './workflow/engine.js';
import { openPendingScopeQuestion } from './workflow/scope.js';
import { finishWithoutPr } from './workflow/facts.js';
import {
  assertNotPaused,
  pausedParkNote,
  projectPause,
  projectPausedError,
} from './project-pause.js';
import { assertTicketStartAllowed, ticketBuildPhaseOpen } from './epic-readiness.js';
import { assertNoCrossEpicTicketLinks } from './readiness.js';
import { unclaimedParentEpics } from './parent-claims.js';
import { pickUpPlanningRequest } from './epic-planning.js';
import { ownerActionForWait, personWaitNextStep } from './person-wait.js';
import { WaitReader } from './wait.js';
import { resumesWaiting } from './questions/delivery.js';
import { waitingFor } from './questions/state.js';
import { openPacketOf } from './packets.js';
import { assertDesignCleared } from './design-review.js';
import {
  checkProducerClaim,
  epicProducer,
  normaliseLabel,
  setProducerGraceMs,
} from './epic-producer.js';
import {
  assertStaleTriageAllowed,
  canLeadReviewEpic,
  hostCanRecoverEpic,
  isClaimantRecordedProducer,
  returnsToReadyOnRelease,
  takeOver,
  takeOverForEpicClaim,
} from './claim-takeover.js';
import { settleClaim } from './shared-changes.js';
import type { InverseOp, WriteContext } from './write.js';
import { claimBranchHint } from './project-git.js';
import { endChildrenForParent } from './run-children.js';
import { runAdmission } from './run-admission.js';
import { closedTicketEnd, closedTicketSummary } from './closed-ticket-runs.js';
import { matchesRunResumeDigest, runResumeDigest } from '../run-resume.js';
import { renderTaskHandoff, taskHandoffOf } from './task-handoff.js';
import { pilotPairingRecorded, taskDecisionRecorded } from './task-budget-stop.js';
import {
  LEASE_EXPIRED_SUMMARY,
  checkExit,
  endedSummary,
  leftOf,
  recordExit,
} from './exit-reports.js';
import { addReportedBranch } from './radar.js';
import {
  applyTransitions,
  manualStatusMove,
  ownerStatusPinFields,
  statusPinBy,
  releaseStatusProjection,
} from './workflow/transitions.js';
import {
  producerHold,
  namesCoordinator,
  storedActivity,
  type ActivityFinding,
} from './run-activity.js';

/**
 * End an item's active lead on the owner's behalf: *Release lead claim*
 * (`owner_released`) or the owner's cancel (`canceled`, US7). The run
 * becomes `interrupted` with that `end_reason`, so B10's recovery views
 * count it as an interruption (`recovery_report`, Problems, Workspaces),
 * and a `claim.released` event names it in `data.run_id` (when it ended,
 * for those views). The run's next call gets `conflict` (§5.3).
 *
 * The run is not part of the owner's undo: undo restores the item's
 * status, not the run (BUILD_SPEC §5.1). A regular release's inverse only
 * touches the item; its caller moves the item with a status event. An Epic
 * handoff keeps the Epic's lifecycle status and is not undoable.
 *
 * Returns the run it ended, or undefined when the item has no lead. Active
 * children end in the same write when their parent lead ends.
 */
export function endLeadForOwner(
  w: WriteContext,
  item: { id: string; project_key: string },
  endReason: 'owner_released' | 'canceled' | 'released',
  opts: { handoffEpic?: boolean; reason?: string } = {},
): RunRow | undefined {
  const lead = activeLead(w.db, item.id);
  if (!lead) return undefined;
  w.update('runs', lead.id, {
    state: 'interrupted',
    end_reason: endReason,
    // Decision 61: the run's line says how it ended.
    summary:
      endReason === 'released'
        ? `Ended: lost worker released (${opts.reason ?? 'runner evidence'})`
        : endReason === 'owner_released'
          ? 'Ended: the owner released the lead claim'
          : `Ended: ${item.id} was canceled`,
  });
  const holder = actorName({ kind: 'agent', client: lead.client, label: lead.label });
  const touchItem: InverseOp = { op: 'update', table: 'items', id: item.id, set: {} };
  w.event({
    type: 'claim.released',
    summary:
      endReason === 'released'
        ? `${holder}’s lead claim on ${item.id} was released: ${opts.reason ?? 'runner evidence'}`
        : endReason === 'owner_released'
          ? opts.handoffEpic
            ? `You handed ${item.id} from ${holder} to its next producer; the epic keeps its status and plan${opts.reason ? ` (${opts.reason})` : ''}`
            : `You released ${holder}’s lead claim on ${item.id}; its run is interrupted and the plan kept`
          : `${holder}’s lead run on ${item.id} was interrupted: you canceled the item`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      run_id: lead.id,
      end_reason: endReason,
      from: lead.state,
      ...(opts.handoffEpic ? { handoff: true } : {}),
      ...(opts.reason ? { reason: opts.reason } : {}),
    },
    objects: [{ kind: 'run', id: lead.id }],
    inverse: opts.handoffEpic ? null : [touchItem],
  });
  endChildrenForParent(w, lead.id);
  return lead;
}

/** DKT-413: use the same lead-end and status projection as owner release, but
 * attribute a proven lost worker to the runner's evidence, never the owner. */
export function releaseLostWorkerLead(
  w: WriteContext,
  item: { id: string; project_key: string; status: string },
  runId: string,
  evidence: string,
  config: Config,
): boolean {
  if (w.actor.kind !== 'system')
    throw new ToolError('forbidden', 'Only Docket can release a lost worker.');
  const holder = activeLead(w.db, item.id);
  if (!holder || holder.id !== runId) return false;
  const lead = endLeadForOwner(w, item, 'released', { reason: evidence });
  if (!lead) return false;
  if (returnsToReadyOnRelease(requireItem(w.db, item.id))) {
    const inverse = releaseStatusProjection(w, item.id, {
      status_pin: null,
      status_pin_at: null,
      status_pin_by: null,
    });
    const statusSeq = w.event({
      type: 'item.status_changed',
      summary: `${item.id} moved from progress to ready: lost worker released (${evidence})`,
      item_id: item.id,
      project_key: item.project_key,
      data: { status: { old: 'progress', new: 'ready' }, run_id: lead.id },
      inverse: [inverse],
    });
    if (config.engineWrites.includes('build'))
      applyTransitions(w, [item.id], { event_seq: statusSeq }, w.now, config);
  } else w.update('items', item.id, {});
  return true;
}

/** A Back to Planning reset fences every unfinished child on the item. */
export function endChildrenForPlanningReset(
  w: WriteContext,
  item: { id: string; project_key: string },
): void {
  const children = w.db.sqlite
    .prepare(
      `SELECT * FROM runs WHERE item_id = ? AND is_lead = 0 AND state IN ${OPEN_STORED_SQL} ORDER BY created_at, id`,
    )
    .all(item.id) as RunRow[];
  for (const child of children) {
    w.update('runs', child.id, {
      state: 'interrupted',
      end_reason: 'owner_released',
      summary: 'Ended: the owner moved the item back to Planning',
    });
    w.event({
      type: 'run.ended',
      summary: `Child run ${child.label ?? child.id} interrupted: ${item.id} moved back to Planning`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        run_id: child.id,
        parent_run_id: child.parent_run_id,
        end_reason: 'owner_released',
        is_lead: false,
        reason: 'back_to_planning',
        from: child.state,
      },
      objects: [{ kind: 'run', id: child.id }],
      // Undo restores the item's status, never an ended child run.
      inverse: [{ op: 'update', table: 'items', id: item.id, set: {} }],
    });
  }
}

/**
 * A refused claim (§5.3). The refusal is recorded as a `claim.rejected`
 * event the owner sees, but this error rolls the claim's transaction back,
 * so the adapter records it in a write of its own with `recordRejection`
 * (never under the caller's idempotency key: a retry must be refused again).
 */
export class ClaimConflict extends ToolError {
  readonly recordRejection: (w: WriteContext) => void;
  constructor(message: string, current: unknown, record: (w: WriteContext) => void) {
    super('conflict', message, { current });
    this.name = 'ClaimConflict';
    this.recordRejection = record;
  }
}

/** Decision 61: what a lead's finish or release without an exit report is told. */
export const NO_EXIT_WARNING =
  'No exit report: pass exit, complete or partial with what is left, so your producer knows how this ended';

const exitShape = (
  exit: { outcome: 'complete' | 'partial' } | undefined,
  left: { text: string }[],
): { outcome: 'complete' | 'partial'; left: { text: string }[] } | null =>
  exit ? { outcome: exit.outcome, left } : null;

export function createRunsService(deps: ServiceDeps): RunsService {
  const windows = () => windowsOf(deps.config);
  const summary = (w: { db: WriteContext['db']; now: string }, id: string): ItemSummary =>
    summaryOf({ db: w.db, windows: windows(), now: w.now }, id);

  /** End a run: a terminal state, its end reason, and the claim it held goes with it. */
  function endRun(
    w: WriteContext,
    run: RunRow,
    state: 'finished' | 'failed' | 'interrupted',
    endReason: NonNullable<RunRow['end_reason']>,
    extra: { summary?: string; error?: string; producer_hold_until?: string } = {},
  ): void {
    w.update('runs', run.id, { state, end_reason: endReason, ...extra });
  }

  /** Move an item, appending `item.status_changed`. */
  function moveItem(
    w: WriteContext,
    itemId: string,
    project: string,
    from: string,
    to: string,
    why: string,
  ) {
    manualStatusMove(w, itemId, to);
    w.event({
      type: 'item.status_changed',
      summary: `${itemId} moved from ${from} to ${to}: ${why}`,
      item_id: itemId,
      project_key: project,
      data: { status: { old: from, new: to } },
    });
  }

  /** Decision 42: how long a story waits for its producer's next worker. */
  setProducerGraceMs(deps.config.producerGraceMs);
  const holdUntil = (now: string) => isoPlus(now, deps.config.producerGraceMs);

  /**
   * The sweeper's (and a late claim's) lease expiry: run interrupted, item
   * back to Ready. A worker under a producer leaves the story held for that
   * producer's next worker (decision 42), unless the owner is sending it back.
   */
  function expire(w: WriteContext, run: RunRow, opts: { toReady?: boolean } = {}): void {
    const item = requireItem(w.db, run.item_id);
    const hold = !!run.producer && !opts.toReady && item.status === 'progress';
    endRun(w, run, 'interrupted', 'lease_expired', {
      summary: LEASE_EXPIRED_SUMMARY,
      ...(hold ? { producer_hold_until: holdUntil(w.now) } : {}),
    });
    const lead = actorName({ kind: 'agent', client: run.client, label: run.label });
    const releasedSeq = w.event({
      type: 'claim.released',
      summary: hold
        ? `Lease expired on ${item.id} (${lead}); ${run.producer} keeps the story for its next worker`
        : `Lease expired on ${item.id} (${lead}); the run is interrupted and the plan kept`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        run_id: run.id,
        end_reason: 'lease_expired',
        ...(hold ? { producer: run.producer, handoff: true } : {}),
      },
      objects: [{ kind: 'run', id: run.id }],
    });
    endChildrenForParent(w, run.id);
    if (item.status === 'progress' && !hold) {
      if (!returnsToReadyOnRelease(item)) w.update('items', item.id, {});
      else {
        const buildWriter = deps.config.engineWrites.includes('build');
        const inverse = releaseStatusProjection(w, item.id, {
          status_pin: null,
          status_pin_at: null,
          status_pin_by: null,
        });
        const statusSeq = w.event({
          type: 'item.status_changed',
          summary: buildWriter
            ? `Workflow moved ${item.id} from progress to ready after its lease expired`
            : `${item.id} moved from progress to ready: lease expired`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            status: { old: 'progress', new: 'ready' },
            ...(buildWriter ? { engine: true, cause_event_seq: releasedSeq } : {}),
          },
          inverse: [inverse],
        });
        if (buildWriter && !opts.toReady)
          applyTransitions(w, [item.id], { event_seq: statusSeq }, w.now, deps.config);
      }
    }
  }

  /** Who a run's status update names: the run's recorded orchestrator, or a registered one. */
  function assertCoordinator(
    w: WriteContext,
    item: { id: string; project_key: string },
    run: RunRow,
    name: string,
  ): void {
    if (namesCoordinator(w.db, item.project_key, run, name)) return;
    throw new ToolError(
      'forbidden',
      `${name} isn't ${item.id}'s coordinator. Only the run's recorded orchestrator, or a coordinator the owner registered for ${item.project_key} in Settings, can update its status.`,
      { details: { coordinator: name } },
    );
  }

  /**
   * A heartbeat's step and `external` checks, before anything is written: a
   * heartbeat's resources and declared activity (DKT-134) commit first, so a
   * refused heartbeat must refuse before them. Returns the merged `external`.
   */
  function checkHeartbeatPatch(
    db: WriteContext['db'],
    run: RunRow,
    input: { current_step_id?: string; external?: Record<string, unknown> },
  ): Record<string, unknown> | null {
    if (input.current_step_id) {
      const step = db.sqlite
        .prepare('SELECT item_id FROM work_steps WHERE id = ?')
        .get(input.current_step_id) as { item_id: string } | undefined;
      if (!step || step.item_id !== run.item_id) {
        throw new ToolError(
          'validation',
          `${input.current_step_id} is not a work step on ${run.item_id}. Use a step id from get_item.`,
          { details: { current_step_id: input.current_step_id } },
        );
      }
    }
    // `external` merges by namespace; the result must still fit (MCP_SPEC §3).
    let external: Record<string, unknown> | null = null;
    if (input.external) {
      if (Object.hasOwn(input.external, 'docket_task'))
        throw new ToolError(
          'validation',
          'docket_task is fixed at claim or start. Omit it from heartbeat; start a fresh task run for changed facts.',
        );
      external = {
        ...(parseJson<Record<string, unknown>>(run.external) ?? {}),
        ...input.external,
      };
      if (jsonBytes(external) > LIMITS.external_bytes) {
        throw new ToolError(
          'validation',
          `external would be ${jsonBytes(external)} bytes of JSON with your changes; the limit is ${LIMITS.external_bytes}. Send less, or replace a namespace.`,
          { details: { fields: { external: `at most ${LIMITS.external_bytes} bytes` } } },
        );
      }
    }
    return external;
  }

  /**
   * DKT-134 (BUILD_SPEC §5.51): record a declared phase and check-in. It writes
   * the run's latest declaration and appends `run.activity_declared`; it never
   * touches the run's signal, lease or state, so a declared wait proves nothing
   * about liveness and parks nothing.
   */
  function declareActivity(
    w: WriteContext,
    run: RunRow,
    item: { id: string; project_key: string },
    input: { phase: ActivityPhase; check_in_minutes?: number },
    by: { source: ActivityDeclaration['source']; name: string },
  ): void {
    const due_at =
      input.check_in_minutes !== undefined ? isoPlus(w.now, input.check_in_minutes * 60_000) : null;
    // A check-in never extends the lease, so it has to come before the lease runs out.
    if (
      due_at &&
      run.state !== 'parked' &&
      run.lease_expires_at &&
      ms(due_at) > ms(run.lease_expires_at)
    ) {
      throw new ToolError(
        'validation',
        `A check-in at ${utcTime(due_at, w.now)} is after this run's lease ends (${utcTime(run.lease_expires_at, w.now)}); a check-in never extends the lease. Pass fewer check_in_minutes.`,
        {
          details: {
            check_in_minutes: input.check_in_minutes,
            lease_expires_at: run.lease_expires_at,
          },
        },
      );
    }
    const declaration: ActivityDeclaration = {
      phase: input.phase,
      source: by.source,
      by: by.name,
      client: w.actor.client ?? null,
      // Provenance: the run's own MCP session, or a report (another session, or a coordinator).
      own_session:
        by.source === 'worker' && !!w.actor.session_id && w.actor.session_id === run.session_id,
      at: w.now,
      due_at,
      next_actor:
        input.phase === 'handoff' ? 'producer' : input.phase === 'review' ? 'reviewer' : 'worker',
    };
    w.update('runs', run.id, { activity_assertion: declaration });
    const holder = actorName({ kind: 'agent', client: run.client, label: run.label });
    w.event({
      type: 'run.activity_declared',
      summary: `${by.source === 'coordinator' ? `${by.name} (coordinator) says ${holder} is` : `${by.name}:`} ${input.phase}${due_at ? ` · check-in by ${utcTime(due_at, w.now)}` : ''}`,
      item_id: item.id,
      project_key: item.project_key,
      data: { run_id: run.id, ...declaration },
      objects: [{ kind: 'run', id: run.id }],
    });
  }

  /** The run a finding was read for, unless it has moved on since: the check reads outside a transaction. */
  function currentForActivity(db: WriteContext['db'], f: ActivityFinding): RunRow | null {
    const run = getRun(db, f.run_id);
    if (!run || run.state !== f.state) return null;
    if (run.state === 'parked') {
      const since = storedActivity(run)?.since ?? run.parked_at ?? run.updated_at;
      return since === f.baseline ? run : null;
    }
    return ms(run.last_signal_at) > ms(f.baseline) ? null : run;
  }

  /** `waiting_on.items` must exist and not name the run's own item. */
  function checkWaiting(w: WriteContext, item: { id: string }, waiting: WaitingOn): void {
    if (waiting.wake && !waiting.orchestrator) {
      throw new ToolError(
        'validation',
        'A wake event belongs to a coordinator wait. Set waiting_on.orchestrator.',
      );
    }
    if (
      waiting.wake?.source_item &&
      !w.db.sqlite
        .prepare(
          'SELECT 1 FROM items i JOIN projects p ON p.key = i.project_key WHERE i.id = ? AND p.deleted_at IS NULL',
        )
        .get(waiting.wake.source_item)
    ) {
      throw new ToolError('validation', `Unknown wake source item ${waiting.wake.source_item}.`);
    }
    const unknown = (waiting.items ?? []).filter(
      (id) =>
        id === item.id ||
        !w.db.sqlite
          .prepare(
            'SELECT 1 FROM items i JOIN projects p ON p.key = i.project_key WHERE i.id = ? AND p.deleted_at IS NULL',
          )
          .get(id),
    );
    if (unknown.length > 0) {
      throw new ToolError(
        'validation',
        unknown.includes(item.id)
          ? `A run can't wait on its own item ${item.id}. Name the items you are waiting for.`
          : `Unknown item ${unknown.join(', ')} in waiting_on.items. Check the IDs with search_items.`,
        { details: { fields: { 'waiting_on.items': 'unknown item' }, items: unknown } },
      );
    }
  }

  /**
   * Parked → running. `by` is a coordinator resuming it (decision 42), who is
   * named as themselves; otherwise the run's own later call resumed it. A
   * coordinator ending their own time-limited park (decision 44) hands back the
   * short lease expiry would, so ending it early can't stretch a dead run's claim.
   */
  function resumeRun(
    w: WriteContext,
    run: RunRow,
    by?: RunStatusUpdate,
    purpose: ResumePurpose = 'work',
  ): void {
    const item = requireItem(w.db, run.item_id);
    // Exits relinquish work. A heartbeat resumes work unless it only reports
    // on a Done ticket awaiting the DKT-783 sweep.
    const resumesWork = purpose === 'work' || (purpose === 'heartbeat' && item.status !== 'done');
    if (item.type !== 'Epic' && resumesWork)
      assertTicketStartAllowed(w.db, item, deps.config, w.now);
    // DKT-650: only a question needed now makes it wait.
    const asked = resumesWaiting(w, deps, run.id);
    const since = run.parked_at ?? run.updated_at;
    const ready = parkInfo(w.db, run, w.now).resume_ready;
    w.update('runs', run.id, {
      state: asked ? 'needs_input' : 'open',
      parked_reason: null,
      waiting_on: null,
      parked_at: null,
      lease_expires_at:
        run.is_lead === 1
          ? isoPlus(
              w.now,
              by && activeCoordinatorPark(run) ? deps.config.restartGraceMs : deps.config.leaseMs,
            )
          : null,
      park_activity: null,
      status_update: by ?? null,
      coordinator_park: null,
      // Decision 61: working again, so neither the park's line nor its exit report holds.
      summary: null,
      exit_report: null,
    });
    const who = by ? `${by.by} (coordinator)` : callerName(w.db, { ...w.actor, run_id: run.id });
    const whose = by
      ? ` ${actorName({ kind: 'agent', client: run.client, label: run.label })}`
      : '';
    w.event({
      type: 'run.resumed',
      summary: `${who} resumed${whose} after ${durationText(ms(w.now) - ms(since))} parked${ready ? '' : ' (before what it waited on cleared)'}`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        run_id: run.id,
        parked_at: since,
        reason: run.parked_reason,
        waiting_on: parseJson<WaitingOn>(run.waiting_on),
        resume_ready: ready,
        ...(by ? { updated_by: by.by, client: by.client } : {}),
      },
      objects: [{ kind: 'run', id: run.id }],
    });
  }

  /** Decision 44: the coordinator's park holding this run, if any (not one that ran out). */
  function activeCoordinatorPark(run: RunRow) {
    const park = coordinatorParkOf(run);
    return run.state === 'parked' && park && !park.ended_at ? park : null;
  }

  /**
   * Decision 44: the deadline passed. The run goes back to `open` (`needs_input`
   * with a question still open) on a restart-grace lease, so a live agent's next
   * call continues and a dead one loses its claim through `lease_expired`. The
   * claim is never released here. An activity flag stays for the coordinator.
   */
  function endCoordinatorPark(w: WriteContext, run: RunRow): void {
    const park = activeCoordinatorPark(run)!;
    const item = requireItem(w.db, run.item_id);
    // DKT-650/DKT-654: the same rule as a resume.
    const asked = resumesWaiting(w, deps, run.id);
    const stored = parseJson<Record<string, unknown>>(run.coordinator_park)!;
    const activity = storedActivity(run);
    const ready = parkInfo(w.db, run, w.now).resume_ready;
    const leaseUntil = isoPlus(w.now, deps.config.restartGraceMs);
    w.update('runs', run.id, {
      state: asked ? 'needs_input' : 'open',
      parked_reason: null,
      waiting_on: null,
      parked_at: null,
      lease_expires_at: leaseUntil,
      park_activity: activity?.flag ? activity : null,
      coordinator_park: { ...stored, ended_at: w.now },
      // Decision 61: not the line from before the park.
      summary: `${park.by}'s park ran out; waiting for the run to call`,
    });
    const holder = actorName({ kind: 'agent', client: run.client, label: run.label });
    w.event({
      type: 'run.park_expired',
      summary: `${park.by}'s park on ${item.id} ran out. ${holder} has until ${utcTime(leaseUntil, w.now)} to call, or its lease ends`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        run_id: run.id,
        parked_by: park.by,
        until: park.until,
        reason: run.parked_reason,
        waiting_on: parseJson<WaitingOn>(run.waiting_on),
        resume_ready: ready,
        lease_expires_at: leaseUntil,
      },
      objects: [{ kind: 'run', id: run.id }],
    });
  }

  /**
   * Decision 44: park the lead for a limited time, or renew a coordinator's
   * park. The run's own park has no limit and stays its own, so it can't be
   * converted. A deadline over a limit is refused, never clamped.
   */
  function parkForCoordinator(
    w: WriteContext,
    item: { id: string; project_key: string },
    run: RunRow,
    input: In<'update_run_status'> & { park_minutes: number },
    stamp: RunStatusUpdate,
  ): string {
    const renewing = !!activeCoordinatorPark(run);
    if (run.state === 'parked' && !renewing) {
      throw new ToolError(
        'validation',
        `${item.id}'s lead run parked itself, so its park has no time limit and stays its own. Change its reason or waiting_on, or resume it.`,
        { details: { fields: { park_minutes: 'the run parked itself' } } },
      );
    }
    if (!renewing && (input.park_reason === undefined || input.waiting_on === undefined)) {
      throw new ToolError(
        'validation',
        `Parking ${item.id}'s lead run needs park_reason and waiting_on, so it's clear what it waits for.`,
        {
          details: {
            fields: {
              ...(input.park_reason === undefined ? { park_reason: 'required to park' } : {}),
              ...(input.waiting_on === undefined ? { waiting_on: 'required to park' } : {}),
            },
          },
        },
      );
    }
    const until = isoPlus(w.now, input.park_minutes * 60_000);
    const totalMs = COORDINATOR_PARK.total_minutes * 60_000;
    if (ms(until) - ms(run.last_signal_at) > totalMs) {
      const left = Math.floor((totalMs - (ms(w.now) - ms(run.last_signal_at))) / 60_000);
      throw new ToolError(
        'validation',
        left >= 1
          ? `${item.id}'s lead run can be parked for at most ${left} more minutes: a coordinator's parks end within ${COORDINATOR_PARK.total_minutes / 60} hours of the run's last own signal.`
          : `${item.id}'s lead run hasn't signalled for ${COORDINATOR_PARK.total_minutes / 60} hours, so it can't be parked again. It has to call in, or its lease ends the run.`,
        {
          details: {
            fields: { park_minutes: `at most ${Math.max(left, 0)}` },
            last_signal_at: run.last_signal_at,
          },
        },
      );
    }
    const waiting = input.waiting_on ?? parseJson<WaitingOn>(run.waiting_on) ?? {};
    const reason = input.park_reason ?? run.parked_reason ?? '';
    w.update('runs', run.id, {
      state: 'parked',
      parked_reason: reason,
      waiting_on: waiting,
      parked_at: renewing && run.parked_at ? run.parked_at : w.now,
      lease_expires_at: null,
      restart_deadline_at: null,
      // Only a new park starts a baseline: renewing must not hide drift (BUILD_SPEC §5.25).
      ...(renewing ? {} : { park_activity: { since: w.now, flag: null } }),
      status_update: stamp,
      coordinator_park: { by: stamp.by, client: stamp.client, at: w.now, until },
      ...(input.current_action !== undefined ? { summary: input.current_action } : {}),
    });
    const holder = actorName({ kind: 'agent', client: run.client, label: run.label });
    const on = waitingText(waiting);
    const data = {
      run_id: run.id,
      reason,
      waiting_on: waiting,
      parked_by: stamp.by,
      client: stamp.client,
      until,
    };
    if (renewing) {
      w.event({
        type: 'run.status_updated',
        summary: `${stamp.by} (coordinator) renewed the park on ${holder} on ${item.id} until ${utcTime(until, w.now)}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { ...data, updated_by: stamp.by, renewed: true },
        objects: [{ kind: 'run', id: run.id }],
      });
    } else {
      w.event({
        type: 'run.parked',
        summary: `${stamp.by} (coordinator) parked ${holder} until ${utcTime(until, w.now)}${on ? `, waiting on ${on}` : ''}: ${reason}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { ...data, from: run.state },
        objects: [{ kind: 'run', id: run.id }],
      });
    }
    return until;
  }

  /** Record a signal on an open run (§5.4); a lead's lease runs LEASE from now. Not an event. */
  function signal(r: ReceiptContext, runId: string, kind: SignalKind): void {
    const run = getRun(r.db, runId);
    // Ended runs stay ended; parked runs resume through US11; an expired lease is not revived.
    if (!run || (run.state !== 'open' && run.state !== 'needs_input') || leaseExpired(run, r.now))
      return;
    r.db.sqlite
      .prepare(
        `UPDATE runs SET last_signal_at = ?, last_signal_kind = ?,
           lease_expires_at = CASE WHEN is_lead = 1 THEN ? ELSE lease_expires_at END,
           restart_deadline_at = NULL,
           park_activity = NULL,
           coordinator_park = NULL
         WHERE id = ? AND state IN ('open', 'needs_input')`,
      )
      .run(r.now, kind, isoPlus(r.now, deps.config.leaseMs), runId);
    // An agent tool call is durable Docket activity for worker supervision.
    // The sweeper's session ping is a system signal and must not overwrite it.
    if (r.actor.kind === 'agent')
      r.db.sqlite
        .prepare(
          `UPDATE dispatches SET last_write_at = ?
           WHERE run_id = ? AND state IN ('starting','working','waiting','stalled','ending')
             AND (last_write_at IS NULL OR last_write_at < ?)`,
        )
        .run(r.now, runId, r.now);
  }

  /** Finishing with things left behind succeeds, but says so (MCP_SPEC §5.4). */
  function finishWarnings(w: WriteContext, run: RunRow, input: { exit?: unknown }): string[] {
    const warnings: string[] = [];
    // Decision 61: every implementer exit says how it finished.
    if (run.is_lead === 1 && !input.exit) warnings.push(NO_EXIT_WARNING);
    const left = unreleasedOf(w.db, run.id);
    if (left.length > 0) {
      warnings.push(
        `${left.length} ${left.length === 1 ? 'resource' : 'resources'} still declared: ${left.map((x) => x.label).join(', ')}`,
      );
    }
    const ws = storedWorkspace(run);
    if (ws?.head_sha && (!ws.pushed_sha || !sameSha(ws.head_sha, ws.pushed_sha))) {
      const n = unpushedCount(w.db, [run.id], ws.head_sha, ws.pushed_sha) ?? 1;
      warnings.push(`${n} ${n === 1 ? 'commit' : 'commits'} not pushed`);
    }
    return warnings;
  }

  function requireRun(db: WriteContext['db'], runId: string): RunRow {
    const run = getRun(db, runId);
    if (!run) {
      throw new ToolError(
        'not_found',
        `No run ${runId}. Use the run_id claim_lead or start_run gave you.`,
      );
    }
    return run;
  }

  /** Only the agent that holds a run may end it (FR-027). */
  function assertOwnRun(w: { actor: WriteContext['actor'] }, run: RunRow): void {
    if (w.actor.kind === 'agent' && w.actor.client !== run.client) {
      const holder = actorName({ kind: 'agent', client: run.client, label: run.label });
      throw new ToolError(
        'forbidden',
        `Run ${run.id} belongs to ${holder}; only that agent can end it. Leave it, or ask the owner to release it.`,
      );
    }
  }

  // ---- Recovery fields (BUILD_SPEC §5.16; MCP_SPEC §3) ----

  type RecoveryFields = Pick<
    In<'claim_lead'>,
    'workspace' | 'orchestrator' | 'brief' | 'brief_document_version_id' | 'external'
  > & { branch?: string };

  /**
   * A brief passed as text: an immutable `brief` document on the item,
   * `brief-<run_id>.md`, stored byte for byte so a restart re-sends it
   * unchanged. The bytes go to the docs volume first, under a new path that
   * nothing overwrites; a rolled-back claim leaves only an unreferenced file.
   */
  function storeBrief(
    w: WriteContext,
    item: { id: string; project_key: string },
    runId: string,
    brief: string,
  ): string {
    const at = ms(w.now);
    const docId = newId('doc', at);
    const versionId = newId('dv', at);
    const name = `brief-${runId}.md`;
    const bytes = Buffer.from(brief, 'utf8');
    const path = `${item.project_key}/${docId}/v1/${name}`;
    const full = join(deps.config.paths.docs, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes, { flag: 'wx' });
    w.insert('documents', {
      id: docId,
      project_key: item.project_key,
      item_id: item.id,
      name,
      kind: 'brief',
    });
    w.insert('document_versions', {
      id: versionId,
      document_id: docId,
      version_no: 1,
      mime: 'text/markdown',
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      path,
      created_by: callerName(w.db, w.actor),
    });
    w.event({
      type: 'document.added',
      summary: `Brief for run ${runId} stored (${name}, ${bytes.length} bytes)`,
      item_id: item.id,
      project_key: item.project_key,
      data: { document_id: docId, document_version_id: versionId, kind: 'brief', run_id: runId },
      objects: [{ kind: 'document', id: docId }],
    });
    return versionId;
  }

  /** An existing document version as the brief: it must be on this item (or its project). */
  function checkBrief(
    w: WriteContext,
    item: { id: string; project_key: string },
    versionId: string,
  ): string {
    const doc = w.db.sqlite
      .prepare(
        'SELECT d.item_id, d.project_key FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ?',
      )
      .get(versionId) as { item_id: string | null; project_key: string } | undefined;
    const ok =
      !!doc &&
      (doc.item_id === item.id || (doc.item_id === null && doc.project_key === item.project_key));
    if (!ok) {
      throw new ToolError(
        'validation',
        `No document version ${versionId} on ${item.id}. Pass the brief as text, or the brief_document_version_id a run of ${item.id} was given.`,
        {
          details: { fields: { brief_document_version_id: 'not a document version on this item' } },
        },
      );
    }
    return versionId;
  }

  /** Check an existing brief before anything is written; returns a function that stores the fields. */
  function recoveryColumns(
    w: WriteContext,
    item: ItemRow,
    input: RecoveryFields,
  ): (runId: string) => Record<string, unknown> {
    const task = taskHandoffOf(input.external);
    let taskBrief: string | null = null;
    if (task) {
      const document = w.db.sqlite
        .prepare(
          `SELECT d.item_id, d.kind, v.path, v.size FROM document_versions v
         JOIN documents d ON d.id = v.document_id WHERE v.id = ?
           AND v.version_no = (SELECT max(latest.version_no) FROM document_versions latest
                               WHERE latest.document_id = d.id)`,
        )
        .get(task.contract_document_version_id) as
        { item_id: string | null; kind: string; path: string; size: number } | undefined;
      if (
        !document ||
        document.item_id !== item.id ||
        document.kind !== 'other' ||
        document.size > 16_384
      )
        throw new ToolError(
          'validation',
          'Task contract must name the current bounded document version on this item. Put the current contract document on the ticket and dispatch with its latest document_version_id.',
        );
      let source: unknown;
      try {
        source = JSON.parse(readFileSync(join(deps.config.paths.docs, document.path), 'utf8'));
      } catch {
        throw new ToolError(
          'validation',
          'Task contract document is missing or is not JSON. Repair the current ticket document before dispatch.',
        );
      }
      const parsed = taskContractSchema.safeParse(source);
      if (!parsed.success)
        throw new ToolError(
          'validation',
          'Task contract document does not satisfy the versioned task contract. Correct and version the document before dispatch.',
        );
      const contract = parsed.data;
      const stopped = w.db.sqlite
        .prepare(
          `SELECT 1 FROM runs WHERE item_id = ?
           AND json_type(external, '$.docket_budget_stop') IS NOT NULL
           AND (json_extract(external, '$.docket_budget_stop.contract_id') = ?
             OR (json_extract(external, '$.docket_budget_stop.task_id') IS NOT NULL
               AND json_extract(external, '$.docket_budget_stop.task_id') = ?)
             OR (json_extract(external, '$.docket_budget_stop.orca_task_id') IS NOT NULL
               AND json_extract(external, '$.docket_budget_stop.orca_task_id') = ?))
           LIMIT 1`,
        )
        .get(
          item.id,
          contract.contract_id,
          input.orchestrator?.task_id ?? null,
          input.orchestrator?.task_id ?? null,
        );
      if (stopped)
        throw new ToolError(
          'conflict',
          'This task or contract was budget-stopped. Re-slice the unfinished outcome under a new task ID and contract before claiming.',
        );
      if (
        !['Implementation', 'Bug'].includes(item.type) ||
        !item.epic_id ||
        contract.parent_slice !== item.epic_id
      )
        throw new ToolError(
          'validation',
          'Task dispatch requires an Implementation or Bug Build ticket and its exact parent epic.',
        );
      if (
        contract.budget.policy_decision_id &&
        !taskDecisionRecorded(
          w.db,
          item.id,
          contract.budget.policy_decision_id,
          'budget_calibration_pilot',
          contract.task_class!,
          {
            warning_multiplier: contract.budget.warning_multiplier ?? 0.8,
            hard_multiplier: contract.budget.hard_multiplier ?? 1.5,
          },
        )
      )
        throw new ToolError(
          'validation',
          'The measured budget multiplier needs an active Docket decision on this ticket or epic. Record the pilot result before dispatch.',
        );
      // Economy is the default. A trial binds to the frozen document version;
      // every other tier raise names the measured paired result.
      if (
        contract.model_tier !== 'economy' &&
        (!contract.task_class ||
          (contract.trial_arm === 'B'
            ? !pilotPairingRecorded(
                w.db,
                item.id,
                contract.task_class,
                task.contract_document_version_id,
              )
            : !contract.model_escalation_decision_id ||
              !taskDecisionRecorded(
                w.db,
                item.id,
                contract.model_escalation_decision_id,
                'model_escalation_pilot',
                contract.task_class,
              )))
      )
        throw new ToolError(
          'conflict',
          'A task contract above the economy tier needs paired model evidence or an arm B pairing for this exact pilot ticket and contract version.',
        );
      if (contract.task_id !== item.id || !contract.workspace.base_sha)
        throw new ToolError(
          'validation',
          'Task contract must name this item and an exact base SHA. Version the corrected contract before dispatch.',
        );
      // A producer may create a new document instead of versioning the old name.
      // Bound the item-indexed write-path read; uncertain history holds dispatch.
      const versions = w.db.sqlite
        .prepare(
          `SELECT v.id, v.path, v.size FROM documents d
         JOIN document_versions v ON v.document_id = d.id
         WHERE d.item_id = ? AND d.kind = 'other' LIMIT 129`,
        )
        .all(item.id) as { id: string; path: string; size: number }[];
      if (versions.length > 128)
        throw new ToolError(
          'validation',
          'Too many ticket document versions to establish the current task contract. Consolidate the contract history before dispatch.',
        );
      for (const version of versions) {
        if (version.id === task.contract_document_version_id || version.size > 16_384) continue;
        let candidate: unknown;
        try {
          candidate = JSON.parse(readFileSync(join(deps.config.paths.docs, version.path), 'utf8'));
        } catch {
          continue; // Only valid task-contract documents can supersede this one.
        }
        const other = taskContractSchema.safeParse(candidate);
        if (
          other.success &&
          other.data.task_id === contract.task_id &&
          other.data.contract_id === contract.contract_id &&
          other.data.version > contract.version
        )
          throw new ToolError(
            'validation',
            'A newer version of this task contract exists on the ticket. Dispatch with that document_version_id.',
          );
      }
      if (input.brief !== undefined || input.brief_document_version_id !== undefined)
        throw new ToolError(
          'validation',
          'A task handoff generates its own immutable brief. Omit brief and brief_document_version_id and dispatch again.',
        );
      if (!w.actor.session_id)
        throw new ToolError(
          'validation',
          'A task dispatch requires a fresh MCP session. Start a new worker session and dispatch there.',
        );
      if (
        input.workspace?.branch !== contract.workspace.branch ||
        input.workspace?.base_sha !== contract.workspace.base_sha ||
        (input.branch !== undefined && input.branch !== contract.workspace.branch)
      )
        throw new ToolError(
          'validation',
          'Task handoff branch and base must match the claimed workspace. Refresh the exact checkout facts and dispatch again.',
        );
      const allowed = new Set(contract.allowed_files.map((file) => file.path.toLowerCase()));
      if (task.changed_files.some((file) => !allowed.has(file.toLowerCase())))
        throw new ToolError(
          'validation',
          'Task handoff changed_files must be in contract.allowed_files. Correct the handoff or version the contract before dispatch.',
        );
      taskBrief = renderTaskHandoff(task, contract);
      const priorSession = w.db.sqlite
        .prepare(
          `SELECT id FROM runs WHERE session_id = ?
         AND json_type(external, '$.docket_task') IS NOT NULL LIMIT 1`,
        )
        .get(w.actor.session_id);
      if (priorSession)
        throw new ToolError(
          'conflict',
          'This MCP session already held a task. Start a fresh session and dispatch the next implementation or fix task there.',
        );
      const reported = w.db.sqlite
        .prepare(
          `SELECT sha FROM commits WHERE item_id = ? AND branch = ? AND pushed = 1
         ORDER BY reported_at DESC, id DESC LIMIT 1`,
        )
        .get(item.id, contract.workspace.branch) as { sha: string } | undefined;
      if (reported && reported.sha.toLowerCase() !== task.head_sha)
        throw new ToolError(
          'conflict',
          'The task head differs from the latest pushed commit Docket knows for this branch. Refresh the handoff from exact branch evidence.',
        );
    }
    if (input.brief_document_version_id) checkBrief(w, item, input.brief_document_version_id);
    return (runId) => ({
      workspace: input.workspace
        ? { ...input.workspace, ...(task ? { head_sha: task.head_sha } : {}), updated_at: w.now }
        : null,
      orchestrator: input.orchestrator ?? null,
      external: input.external ?? null,
      brief_document_version_id:
        taskBrief || input.brief !== undefined
          ? storeBrief(w, item, runId, taskBrief ?? input.brief!)
          : (input.brief_document_version_id ?? null),
    });
  }

  /** One task writer per ticket, whether the active holder is a lead or child. */
  function assertTaskSlot(w: WriteContext, itemId: string): void {
    const holder = w.db.sqlite
      .prepare(
        `SELECT is_lead FROM runs WHERE item_id = ?
       AND state IN ('open', 'needs_input', 'parked')
       AND json_type(external, '$.docket_task') IS NOT NULL LIMIT 1`,
      )
      .get(itemId) as { is_lead: number } | undefined;
    if (holder)
      throw new ToolError(
        'conflict',
        holder.is_lead
          ? 'The live lead already holds a task on this ticket. Finish or release that task-bound lead before dispatching another task.'
          : 'A task child on this ticket is still in custody. Finish or interrupt it before dispatching a successor.',
      );
  }

  /** Unreleased resources of a run, oldest first. */
  function unreleasedOf(db: WriteContext['db'], runId: string) {
    return db.sqlite
      .prepare(
        'SELECT id, label FROM run_resources WHERE run_id = ? AND released_at IS NULL ORDER BY started_at, id',
      )
      .all(runId) as { id: string; label: string }[];
  }

  /** What `waiting_on` says, for event summaries: `RCP-12, RCP-13`, `the coordinator`. */
  function waitingText(waiting: WaitingOn): string {
    const parts: string[] = [];
    if (waiting.items?.length) parts.push(waiting.items.join(', '));
    if (waiting.orchestrator) parts.push('the coordinator');
    if (waiting.person) parts.push('a person');
    if (waiting.until) parts.push(`until ${utcTime(waiting.until, waiting.until)}`);
    return parts.join(', ');
  }

  function admit(w: WriteContext, item: ItemRow, role: NonNullable<In<'start_run'>['dispatch']>) {
    const state = dispatchState(w.db, deps.config, w.now);
    state.tickets = [
      {
        id: item.id,
        project: item.project_key,
        epic: item.type === 'Epic' ? item.id : item.epic_id,
        title: item.title,
        role: role,
        priority: item.priority,
        unlocks: 0,
        created_at: item.created_at,
        parts: [],
      },
    ];
    const plan = planDispatch(state);
    const requested = plan.starts[0];
    if (!requested)
      throw new ToolError(
        'conflict',
        `Worker request waits: ${plan.waits[0]?.reason ?? 'no free slot'}. Retry when admission clears.`,
      );
    return requested;
  }
  function createRun(
    w: WriteContext,
    item: ItemRow,
    input: Omit<In<'start_run'>, 'parent_run_id'>,
    parent: RunRow | null,
    requested: ReturnType<typeof admit> | undefined,
    triage: boolean,
    resumeToken?: string,
  ) {
    const project = requested
      ? (w.db.sqlite
          .prepare('SELECT main_branch FROM projects WHERE key = ?')
          .get(item.project_key) as { main_branch: string } | undefined)
      : undefined;
    const workerWorkspace = requested
      ? {
          path: input.workspace?.path ?? 'assigned by runner',
          branch: input.workspace?.branch ?? 'assigned by runner',
          base_ref: input.workspace?.base_ref ?? `origin/${project?.main_branch ?? 'main'}`,
          ...(input.head_sha ? { head_sha: input.head_sha } : {}),
        }
      : undefined;
    const runId = newId('run', ms(w.now));
    const brief = requested
      ? requestedBrief(
          w.db,
          {
            item_id: item.id,
            role: input.dispatch!,
            run_id: runId,
            requested_by: parent ? 'producer' : 'docket',
          },
          workerWorkspace!,
        )
      : undefined;
    const recovery = recoveryColumns(
      w,
      item,
      requested
        ? {
            ...input,
            workspace: workerWorkspace,
            brief,
          }
        : input,
    );
    const label = input.agent_label ?? null;
    const columns = recovery(runId);
    w.insert('runs', {
      id: runId,
      item_id: item.id,
      parent_run_id: parent?.id ?? null,
      client: w.actor.client ?? w.actor.kind,
      label,
      session_id: w.actor.session_id ?? null,
      resume_token_digest: resumeToken ? runResumeDigest(runId, resumeToken) : null,
      is_lead: false,
      state: 'open',
      last_signal_at: w.now,
      last_signal_kind: 'report',
      lease_expires_at: null,
      ...columns,
      ...(triage ? { external: JSON.stringify({ docket_triage: true }) } : {}),
    });
    w.event({
      type: 'run.started',
      summary: !parent
        ? `Docket requested an investigator on ${item.id}`
        : `Child run ${label ?? runId} started under ${parent.label ?? parent.id}`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        run_id: runId,
        parent_run_id: parent?.id ?? null,
        // What a restart asks for again (DKT-686).
        ...(workerWorkspace ? { request: checkoutOf(JSON.stringify(workerWorkspace)) } : {}),
      },
      objects: [{ kind: 'run', id: runId }],
    });
    if (requested) {
      const dispatchId = newId('dp', ms(w.now));
      w.insert('dispatches', {
        id: dispatchId,
        project_key: item.project_key,
        item_id: item.id,
        role: requested.role,
        run_id: runId,
        machine_id: requested.machine_id,
        box_name: null,
        agent: requested.agent,
        model: null,
        state: 'queued',
        reason: requested.reason,
        brief_document_version_id: columns.brief_document_version_id,
        requested_by: parent ? 'producer' : 'docket',
        restarts: 0,
        created_at: w.now,
        ended_at: null,
        end_reason: null,
        version: 1,
      });
      w.event({
        type: 'worker.updated',
        summary: `Requested ${requested.role} worker queued`,
        item_id: item.id,
        project_key: item.project_key,
        objects: [{ kind: 'dispatch', id: dispatchId }],
        data: {
          ...(!parent ? { investigator: { run_id: runId, dispatch_id: dispatchId } } : {}),
          dispatch: { id: dispatchId, item_id: item.id, role: requested.role, state: 'queued' },
        },
      });
    }
    return { run_id: runId };
  }
  return {
    requestInvestigator(w, bugId) {
      const item = requireItem(w.db, bugId);
      if (w.actor.kind !== 'system' || eligibleBug(w) !== bugId)
        throw new ToolError('forbidden', 'Only Docket can request an investigator on an open bug.');
      createRun(
        w,
        item,
        { id: bugId, dispatch: 'investigator' },
        null,
        admit(w, item, 'investigator'),
        false,
      );
    },
    recoverSession(
      w,
      input: In<'recover_run_session'>,
      nextResumeDigest?: string,
    ): Out<'recover_run_session'> {
      const deny = () => {
        throw new ToolError('forbidden', 'Session recovery proof does not match this active run.');
      };
      const run = getRun(w.db, input.target_run_id);
      const next = w.actor.session_id;
      if (
        !run ||
        !isRunOpen(run.state) ||
        leaseExpired(run, w.now) ||
        !next ||
        next === input.previous_session_id
      )
        deny();
      const active = run!;
      const item = requireItem(w.db, active.item_id);
      if (input.resume_token !== undefined) {
        if (
          input.role !== 'implementer' ||
          !matchesRunResumeDigest(active.id, input.resume_token, active.resume_token_digest) ||
          w.actor.client !== active.client ||
          (input.agent_label ?? null) !== active.label ||
          input.dispatch_id !== undefined
        )
          deny();
        // A lost reply after commit is confirmed with the client-persisted next
        // token. Confirming the same session does not rotate or emit another event.
        if (active.session_id === next && !input.next_resume_token) {
          return { target_run_id: active.id, role: input.role, recovered: true };
        }
        if (!nextResumeDigest || !input.next_resume_token || active.session_id === next) deny();
        const changed = w.db.sqlite
          .prepare(
            'UPDATE runs SET session_id = ?, resume_token_digest = ? WHERE id = ? AND session_id IS ? AND resume_token_digest = ?',
          )
          .run(next, nextResumeDigest, active.id, active.session_id, active.resume_token_digest);
        if (changed.changes !== 1) deny();
      } else if (input.role === 'implementer') {
        if (
          active.resume_token_digest !== null ||
          active.session_id !== input.previous_session_id ||
          w.actor.client !== active.client ||
          (input.agent_label ?? null) !== active.label ||
          input.dispatch_id !== undefined
        )
          deny();
        w.db.sqlite
          .prepare(
            'UPDATE runs SET session_id = ?, resume_token_digest = ? WHERE id = ? AND session_id = ?',
          )
          .run(next, nextResumeDigest ?? null, active.id, input.previous_session_id);
      } else {
        const coordinator = parseJson<
          OrchestratorRef & { session_id?: string; session_client?: string }
        >(active.orchestrator);
        if (
          !coordinator ||
          !coordinator.dispatch_id ||
          coordinator.session_id !== input.previous_session_id ||
          !coordinator.session_client ||
          coordinator.session_client !== w.actor.client ||
          coordinator.name !== input.agent_label ||
          coordinator.dispatch_id !== input.dispatch_id
        )
          deny();
        w.db.sqlite
          .prepare('UPDATE runs SET orchestrator = ? WHERE id = ? AND orchestrator = ?')
          .run(
            JSON.stringify({ ...coordinator, session_id: next }),
            active.id,
            active.orchestrator,
          );
      }
      // Never put either private session ID in an event or an undo inverse.
      // Recovery changes no lease, signal, state, or park disposition.
      w.event({
        type: 'run.status_updated',
        summary: `${input.role} MCP session recovered for ${active.id}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { run_id: active.id, role: input.role, session_recovered: true },
        objects: [{ kind: 'run', id: active.id }],
      });
      return { target_run_id: active.id, role: input.role, recovered: true };
    },
    claim(w, input: In<'claim_lead'>, resumeToken?: string): Out<'claim_lead'> {
      const item = requireItem(w.db, input.id);
      if (item.type !== 'Epic') assertNoCrossEpicTicketLinks(w.db, item, 'work');
      // Decision 53: no new claim in a paused project, including on In progress with no lead.
      assertNotPaused(w.db, item.project_key);
      const reviewEpic =
        item.type === 'Epic' && item.status === 'review' && !!openPacketOf(w.db, item.id);
      if (reviewEpic && !canLeadReviewEpic(w, item, input.agent_label ?? w.actor.label ?? null)) {
        throw new ToolError(
          'forbidden',
          `${item.id} is in Review. Ask the recorded producer to claim it from their connection.`,
        );
      }
      const lead = activeLead(w.db, item.id);
      if (lead && leaseExpired(lead, w.now)) {
        // The lease ran out before the sweeper got to it: end it now, then claim.
        expire(w, lead);
      } else if (lead) {
        const claimantLabel = input.agent_label ?? w.actor.label ?? null;
        if (
          item.type === 'Epic' &&
          lead.state === 'parked' &&
          w.actor.kind === 'agent' &&
          isClaimantRecordedProducer(w, item.id, claimantLabel, w.actor.session_id ?? null)
        ) {
          takeOverForEpicClaim(w, item, lead, claimantLabel, {
            takeoverAfterMs: deps.config.takeoverAfterMs,
            summary: (id) => summary(w, id),
          });
        } else {
          const holder = actorName({ kind: 'agent', client: lead.client, label: lead.label });
          const current = {
            lead_client: lead.client,
            lead_label: lead.label,
            run_id: lead.id,
            last_signal_at: lead.last_signal_at,
            lease_expires_at: lead.lease_expires_at,
          };
          const lease = lead.lease_expires_at
            ? ` (lease until ${utcTime(lead.lease_expires_at, w.now)})`
            : '';
          const next = hostCanRecoverEpic(w, item, lead)
            ? `${lead.workspace ? '' : 'The lead recorded no workspace. '}Ask the host coordinator to run node tools/docket-lead-release.mjs ${item.id} after the silence window, then retry.`
            : 'Pick another item.';
          throw new ClaimConflict(
            `${item.id} is led by ${holder}${lease}. ${next}`,
            current,
            (rw) => {
              rw.event({
                type: 'claim.rejected',
                summary: `Lead claim by ${callerName(rw.db, rw.actor)} rejected (lease held by ${holder})`,
                item_id: item.id,
                project_key: item.project_key,
                data: { conflict: current },
              });
            },
          );
        }
      }

      // Decision 42: between workers, the story is its producer's. One active lead still holds.
      const hold = producerHold(w.db, item.id);
      // Only an explicit epic appointment can stand in for an omitted name.
      const claimantProducer = input.producer ?? (hold?.recorded ? hold.producer : null);
      if (
        hold &&
        (!claimantProducer || normaliseLabel(hold.producer) !== normaliseLabel(claimantProducer))
      ) {
        const current = {
          producer: hold.producer,
          hold_until: hold.until,
          last_worker: hold.last_worker,
        };
        throw new ClaimConflict(
          `${item.id} is held by producer ${hold.producer} for its next worker (until ${utcTime(hold.until, w.now)}). Pick another item.`,
          current,
          (rw) => {
            rw.event({
              type: 'claim.rejected',
              summary: `Lead claim by ${callerName(rw.db, rw.actor)} rejected (held by producer ${hold.producer})`,
              item_id: item.id,
              project_key: item.project_key,
              data: { conflict: current },
            });
          },
        );
      }

      // DKT-60 FR-113, FR-114: the producer of an open epic doesn't lead its project's tickets
      // (unless solo mode is on); a claim from a recorded producer's session is flagged.
      const producerSession = checkProducerClaim(w, item, input);

      // Decision 39: an unapproved change to an approved design pauses this item, at any claim.
      assertDesignCleared(w.db, item, 'claim');
      if (item.epic_id) assertTicketStartAllowed(w.db, item, deps.config, w.now);
      const status = requireItem(w.db, item.id).status;
      const phaseBuild = ticketBuildPhaseOpen(w.db, item, deps.config, w.now);
      // Ticket work may begin while its epic remains unstarted. The first
      // ticket starts the parent only when its full start gate passes below.
      if (status === 'ready' || phaseBuild) {
        const deps2 = summary(w, item.id);
        if (deps2.blocked) {
          throw new ToolError(
            'validation',
            `${item.id} is blocked by ${deps2.blocked_by.join(', ')}. Pick another item from search_items "ready_to_start".`,
            { details: { blocked_by: deps2.blocked_by } },
          );
        }
        // Decisions 36 and 39 (FR-160, FR-179): overlaps that can safely run together let the
        // claim go on; the rest refuse it, sequenced by Docket or asked of the owner.
        settleClaim(w, deps.services().links, item);
      } else if (
        !reviewEpic &&
        status !== 'progress' &&
        !(status === 'planning' && !item.epic_id)
      ) {
        throw new ToolError(
          'validation',
          `${item.id} is ${status}; only senior-most Planning items, Ready items, or In progress items with no lead can be claimed. Pick one from search_items "ready_to_start" or "resumable".`,
          {
            details: {
              status,
              allowed: !item.epic_id ? ['planning', 'ready', 'progress'] : ['ready', 'progress'],
            },
          },
        );
      }

      // DKT-654 (FR-024): a question that waits for this ticket holds it until answered.
      const waits = item.type === 'Epic' ? undefined : waitingFor(w, item.id)[0];
      if (waits) {
        throw new ToolError(
          'validation',
          `${item.id} waits for the owner's answer to question ${waits.id}: “${waits.text}” It can start once the owner answers it. Pick another item from search_items "ready_to_start".`,
          { details: { question_id: waits.id } },
        );
      }

      if (item.epic_id) {
        // Keep the existing epic readiness gate first: a claimed Planning epic
        // still cannot start a child ticket.
        const parent = requireItem(w.db, item.epic_id);
        if (unclaimedParentEpics(w.db, [item.id]).has(item.id)) {
          throw new ToolError(
            'validation',
            `${item.id} can't be claimed until parent epic ${parent.id} has a held lead claim. Ask the producer to claim ${parent.id} first, then have an implementer claim this ticket after its existing start gates pass.`,
            {
              details: { epic: parent.id, epic_status: parent.status, parent_claim_required: true },
            },
          );
        }
      }

      // DKT-687: a start the owner stopped before its claim reached Docket doesn't claim.
      if (
        input.orchestrator?.dispatch_id &&
        w.db.sqlite
          .prepare('SELECT 1 FROM dispatches WHERE id = ? AND stopped_by_owner_at IS NOT NULL')
          .get(input.orchestrator.dispatch_id)
      )
        throw new ToolError('conflict', `${OWNER_STOPPED}: this worker can't claim ${item.id}.`);
      if (w.actor.kind === 'agent' && item.type !== 'Epic') {
        const admission = runAdmission(w.db, deps.config, item.project_key, item.epic_id);
        if (item.epic_id && admission.active_epic >= admission.per_epic) {
          const from = admission.source === 'workflow_notes' ? 'the Workflow notes' : 'config';
          throw new ToolError(
            'conflict',
            `${item.epic_id} already has ${admission.active_epic} active runs (cap ${admission.per_epic}, from ${from}). Keep this ticket queued; it can start when a run parks or finishes.`,
            { details: { admission } },
          );
        }
        if (input.orchestrator?.dispatch_id && admission.active_global >= admission.global) {
          const scope = admission.global_source === 'settings' ? 'for this project' : 'globally';
          const from = admission.global_source === 'settings' ? 'Settings' : 'config';
          throw new ToolError(
            'conflict',
            `Orca worker admission is full (${admission.active_global}/${admission.global} ${scope}, from ${from}). Keep this dispatch queued; it can start when a run parks or finishes.`,
            { details: { admission } },
          );
        }
      }

      if (taskHandoffOf(input.external)) assertTaskSlot(w, item.id);
      const recovery = recoveryColumns(w, item, input);
      const runId = newId('run', ms(w.now));
      const label = input.agent_label ?? w.actor.label ?? null;
      const leaseUntil = isoPlus(w.now, deps.config.leaseMs);
      const columns = recovery(runId);
      // Decision 36: the branch the work is on, for the conflict radar (radar.ts reads it
      // from the workspace, or from this claim's event when no workspace was reported).
      if (input.branch && columns.workspace) {
        columns.workspace = { ...(columns.workspace as object), branch: input.branch };
      }
      w.insert('runs', {
        id: runId,
        item_id: item.id,
        parent_run_id: null,
        client: w.actor.client ?? w.actor.kind,
        label,
        session_id: w.actor.session_id ?? null,
        resume_token_digest: resumeToken ? runResumeDigest(runId, resumeToken) : null,
        is_lead: true,
        state: 'open',
        last_signal_at: w.now,
        // Conservative until the adapter classifies the claiming call (§5.4).
        last_signal_kind: 'report',
        lease_expires_at: leaseUntil,
        producer: hold?.producer ?? claimantProducer,
        ...columns,
      });
      // The hold has done its job: this worker now leads the story.
      if (hold) {
        w.db.sqlite
          .prepare(
            'UPDATE runs SET producer_hold_until = NULL WHERE item_id = ? AND producer_hold_until IS NOT NULL',
          )
          .run(item.id);
      }
      // DKT-153: a producer's claim on the epic picks up the owner's planning request.
      const pickedUp = pickUpPlanningRequest(w, item, label);
      const who = actorName({ kind: 'agent', client: w.actor.client, label });
      const minutes = Math.round(deps.config.leaseMs / 60_000);
      const granted = `${
        hold
          ? `${who} took over from ${hold.last_worker} under producer ${hold.producer} (${minutes} min lease)`
          : status === 'ready' || status === 'planning'
            ? `${who} claimed lead (${minutes} min lease)`
            : `${who} claimed lead to resume (${minutes} min lease)`
      }${pickedUp ? ', picking up your planning request' : ''}`;
      const claimSeq = w.event({
        type: 'claim.granted',
        summary: producerSession
          ? `${granted}, from ${producerSession.epic}'s producer session (${producerSession.producer})`
          : granted,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          run_id: runId,
          lease_expires_at: leaseUntil,
          resumed: status === 'progress',
          ...(input.branch ? { branch: input.branch } : {}),
          ...(claimantProducer ? { producer: hold?.producer ?? claimantProducer } : {}),
          ...(hold ? { handoff: true, from_run_id: hold.run_id } : {}),
          ...(pickedUp ? { planning_request_picked_up: true } : {}),
          ...(producerSession
            ? { producer_session: true, producer_session_epic: producerSession.epic }
            : {}),
        },
        objects: [{ kind: 'run', id: runId }],
      });
      // B41: the claim's branch (or its workspace's) joins the item's reported branches.
      addReportedBranch(w, item.id, input.branch ?? input.workspace?.branch);
      const parentReady = item.epic_id && requireItem(w.db, item.epic_id).status === 'ready';
      if (item.type !== 'Epic' && (status === 'ready' || parentReady || phaseBuild)) {
        const { moved } = applyTransitions(
          w,
          item.epic_id ? [item.epic_id, item.id] : [item.id],
          { event_seq: claimSeq },
          w.now,
          deps.config,
        );
        // A resumed child still needs its version bumped when its status did
        // not change. Its claim may nevertheless start a Ready parent.
        if (status !== 'ready' && !moved.some((move) => move.id === item.id))
          w.update('items', item.id, {});
      } else w.update('items', item.id, {});
      // Decision 30: the installed docket-check report, stored on the run in this
      // write; it raises or updates drift against its install's manifest.
      if (input.instructions) {
        deps.services().drift.recordReport(w, {
          source: 'agent',
          run_id: runId,
          ...(input.instructions.install_id ? { install_id: input.instructions.install_id } : {}),
          project: item.project_key,
          ...(input.workspace?.path ? { location: input.workspace.path } : {}),
          // The adapter may have withheld secret-looking text (`withheld: 'secret'`).
          files: input.instructions.files as InstructionReportInput['files'],
        });
      }
      // Resume the oldest still-current scope failure once its producer can receive it.
      if (item.type === 'Epic') openPendingScopeQuestion(w, item.id, deps.config);
      const hint = claimBranchHint(w.db, item, input.branch ?? input.workspace?.branch);
      // Decision 56: an install that's behind hears how to take the update.
      const update = input.instructions?.install_id
        ? deps.services().installs.updateNoticeFor(w, {
            project: item.project_key,
            reported: input.instructions.install_id,
          })
        : null;
      return {
        run_id: runId,
        item: summary(w, item.id),
        lease_expires_at: leaseUntil,
        ...(hint ? { branch_hint: hint } : {}),
        ...(update ? { agent_files_update: update } : {}),
      };
    },

    release(w, input) {
      // DKT-158: the epic's producer ends a stale holder's run, when Docket judges it safe.
      if (input.take_over) {
        return takeOver(w, input, {
          takeoverAfterMs: deps.config.takeoverAfterMs,
          summary: (id) => summary(w, id),
        });
      }
      const item = requireItem(w.db, input.id);
      const run = requireRun(w.db, input.run_id);
      if (run.item_id !== item.id) {
        throw new ToolError(
          'validation',
          `Run ${run.id} is on ${run.item_id}, not ${item.id}. Pass the run that leads ${item.id}.`,
        );
      }
      assertOwnRun(w, run);
      // DKT-687: the owner stopped it; the claim stays until a message wakes it or the owner acts.
      if (w.actor.kind !== 'owner' && ownerStopped(w.db, run.id))
        throw new ToolError('conflict', `${OWNER_STOP_NOTE} The ticket stays claimed.`);
      if (!run.is_lead) {
        throw new ToolError(
          'validation',
          `Run ${run.id} is a child run, not the lead. End it with finish_run.`,
        );
      }
      if (!isRunOpen(run.state) || leaseExpired(run, w.now)) throw runEndedError(w.db, run, w.now);
      checkExit(w.db, input.exit);
      // Decision 42: a worker under a producer hands the story on; the producer gives it up.
      const handoff = !!run.producer && !input.release_story && item.status === 'progress';
      const left = leftOf(input.exit);
      if (
        item.type === 'Epic' &&
        evaluate(w.db, item.id, w.now, { config: deps.config }).phase === 'release'
      ) {
        for (const step of currentSteps(w.db, item.id).filter(
          (candidate) => candidate.state === 'current',
        )) {
          const holder = run.label ?? callerName(w.db, w.actor);
          const note = `${holder} left this step current when releasing the epic lead after Build.`;
          w.update('work_steps', step.id, {
            state: 'blocked',
            state_by: holder,
            state_at: w.now,
          });
          w.event({
            type: 'step.updated',
            summary: `${step.text} → blocked: ${note}`,
            item_id: item.id,
            project_key: item.project_key,
            data: { step_id: step.id, state: { old: 'current', new: 'blocked' }, note },
          });
        }
      }
      endRun(w, run, 'interrupted', 'released', {
        // Decision 61: the run's line is how it ended, never what it was doing before.
        summary: endedSummary(`Released: ${input.reason}`, exitShape(input.exit, left)),
        ...(handoff ? { producer_hold_until: holdUntil(w.now) } : {}),
      });
      const releasedSeq = w.event({
        type: 'claim.released',
        summary: handoff
          ? `${callerName(w.db, w.actor)} handed ${item.id} back to producer ${run.producer}: ${input.reason}`
          : `${callerName(w.db, w.actor)} released the lead on ${item.id}: ${input.reason}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          run_id: run.id,
          end_reason: 'released',
          reason: input.reason,
          ...(run.producer ? { producer: run.producer, handoff } : {}),
        },
        objects: [{ kind: 'run', id: run.id }],
      });
      endChildrenForParent(w, run.id);
      if (input.exit) {
        recordExit(w, run, item, { outcome: input.exit.outcome, left }, 'release', releasedSeq);
      }
      if (handoff) w.update('items', item.id, {});
      else if (item.status === 'progress') {
        if (!returnsToReadyOnRelease(item)) w.update('items', item.id, {});
        else if (deps.config.engineWrites.includes('build')) {
          // Project away the working-status fact after the lead ends. The
          // engine then chooses Ready, Progress or Done from the remaining
          // evidence; releasing a claim is not an owner status override.
          const inverse = releaseStatusProjection(w, item.id, {
            status_pin: null,
            status_pin_at: null,
            status_pin_by: null,
          });
          const statusSeq = w.event({
            type: 'item.status_changed',
            summary: `${item.id} moved from progress to ready: lead released`,
            item_id: item.id,
            project_key: item.project_key,
            data: { status: { old: 'progress', new: 'ready' }, run_id: run.id },
            inverse: [inverse],
          });
          applyTransitions(w, [item.id], { event_seq: statusSeq }, w.now, deps.config);
        } else moveItem(w, item.id, item.project_key, 'progress', 'ready', 'lead released');
      } else w.update('items', item.id, {});
      return summary(w, item.id);
    },

    ownerRelease(w, input) {
      const item = w.checkVersion('items', input.id, input.expected_version) as unknown as ItemRow;
      requireItem(w.db, item.id);
      if (item.type === 'Epic') {
        throw new ToolError(
          'validation',
          `Use the Epic handoff action for ${item.id}; releasing it to Ready could block the next producer.`,
        );
      }
      const lead = endLeadForOwner(w, item, 'owner_released');
      if (!lead) {
        throw new ToolError(
          'conflict',
          `${item.id} has no lead claim to release; it may have ended already. Showing the latest.`,
          { current: summary(w, item.id) },
        );
      }
      if (item.status === 'progress') {
        const inverse = releaseStatusProjection(w, item.id, {
          status_pin: null,
          status_pin_at: null,
          status_pin_by: null,
        });
        const statusSeq = w.event({
          type: 'item.status_changed',
          summary: `${item.id} moved from progress to ready: lead claim released by you${input.reason ? ` (${input.reason})` : ''}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'progress', new: 'ready' }, run_id: lead.id },
          inverse: [inverse],
        });
        if (deps.config.engineWrites.includes('build'))
          applyTransitions(w, [item.id], { event_seq: statusSeq }, w.now, deps.config);
      }
      return summary(w, item.id);
    },

    ownerHandoffEpic(w, input) {
      const item = w.checkVersion('items', input.id, input.expected_version) as unknown as ItemRow;
      requireItem(w.db, item.id);
      if (
        item.type !== 'Epic' ||
        !['planning', 'ready', 'progress', 'review'].includes(item.status)
      ) {
        throw new ToolError(
          'validation',
          `${item.id} cannot be handed off. Choose an epic in Planning, Ready, In progress or Review.`,
        );
      }
      const lead = endLeadForOwner(w, item, 'owner_released', {
        handoffEpic: true,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      if (!lead) {
        throw new ToolError(
          'conflict',
          `${item.id} has no lead claim to hand off; reload to see the latest.`,
          {
            current: summary(w, item.id),
          },
        );
      }
      // Preserve the epic's lifecycle stage: a planning handoff must not start it,
      // and moving a started epic to Ready would rerun the start gate.
      w.update('items', item.id, {});
      return summary(w, item.id);
    },

    returnToReady(w, input) {
      const item = w.checkVersion('items', input.id, input.expected_version) as unknown as ItemRow;
      requireItem(w.db, item.id);
      const lead = activeLead(w.db, item.id);
      if (lead && !leaseExpired(lead, w.now)) {
        const holder = actorName({ kind: 'agent', client: lead.client, label: lead.label });
        throw new ToolError(
          'validation',
          `${holder} leads ${item.id}. Release the lead claim instead, or wait for the run to end.`,
          { details: { run_id: lead.id } },
        );
      }
      if (item.status !== 'progress') {
        throw new ToolError(
          'validation',
          `${item.id} is ${item.status}; only In progress items with no lead can return to Ready.`,
          { details: { status: item.status, allowed: ['progress'] } },
        );
      }
      // A lease that ran out before the sweeper got to it: end it as such first.
      const buildWriter = deps.config.engineWrites.includes('build');
      // Pin before expiring a late lead: the release event itself can otherwise
      // complete a fully evidenced ticket before this owner override is stored.
      const provisionalPinInverse =
        lead && buildWriter
          ? w.update('items', item.id, {
              status_pin: 'ready',
              status_pin_at: w.now,
              status_pin_by: statusPinBy(w),
            })
          : null;
      if (lead) expire(w, lead, { toReady: true });
      if (!lead || buildWriter) {
        const inverse = manualStatusMove(w, item.id, 'ready', {
          ...ownerStatusPinFields(w, item.id, 'ready', deps.config, 'build'),
        });
        w.event({
          type: 'item.status_changed',
          summary: `You moved ${item.id} from progress to ready: ${input.reason ?? 'returned to Ready'}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'progress', new: 'ready' }, reason: input.reason ?? null },
          inverse: provisionalPinInverse ? [provisionalPinInverse, inverse] : [inverse],
        });
      }
      return summary(w, item.id);
    },

    startRun(w, input, resumeToken?: string) {
      const callerRun = assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      if (input.dispatch && (item.archived_at || ['done', 'canceled'].includes(item.status)))
        throw new ToolError(
          'validation',
          `${item.id} is ${item.archived_at ? 'archived' : item.status}; request a worker on an open item.`,
        );
      if (item.type !== 'Epic' && !input.dispatch)
        assertTicketStartAllowed(w.db, item, deps.config, w.now);
      const parent = getRun(w.db, input.parent_run_id);
      const triage = input.triage === true;
      if (input.dispatch && triage)
        throw new ToolError('validation', 'Request a worker or stale-lead triage, not both.');
      if (triage) {
        if (
          input.external ||
          input.orchestrator ||
          input.workspace ||
          input.brief ||
          input.brief_document_version_id
        )
          throw new ToolError(
            'validation',
            'A stale-lead triage run takes only its parent, label and triage flag.',
          );
        if (
          !parent ||
          parent.item_id !== item.id ||
          parent.is_lead !== 1 ||
          !isRunOpen(parent.state) ||
          activeLead(w.db, item.id)?.id !== parent.id
        )
          throw new ToolError('validation', 'Triage needs the existing lead run on this item.');
        const sessionGone =
          !!parent.session_id &&
          !!deps.liveSession &&
          !deps.liveSession(parent.session_id)?.stream_open;
        assertStaleTriageAllowed(w, item, parent, deps.config.takeoverAfterMs, sessionGone);
      }
      const epicProducerName =
        input.dispatch && item.epic_id ? epicProducer(w.db, item.epic_id)?.name : undefined;
      const epicLeadRequest =
        !!input.dispatch &&
        !!parent &&
        !!item.epic_id &&
        parent.item_id === item.epic_id &&
        !!parent.label &&
        !!epicProducerName &&
        normaliseLabel(parent.label) === normaliseLabel(epicProducerName);
      if (
        !parent ||
        (parent.item_id !== item.id && !epicLeadRequest) ||
        parent.is_lead !== 1 ||
        !isRunOpen(parent.state) ||
        (leaseExpired(parent, w.now) && !triage)
      ) {
        throw new ToolError(
          'validation',
          `${input.parent_run_id} is not an open lead run on ${item.id}. Pass the run_id your claim_lead on ${item.id} returned.`,
          { details: { parent_run_id: input.parent_run_id } },
        );
      }
      let requested: ReturnType<typeof planDispatch>['starts'][number] | undefined;
      if (input.dispatch) {
        if (callerRun && callerRun.id !== parent.id)
          throw new ToolError(
            'forbidden',
            `Caller run ${callerRun.id} is not parent lead ${parent.id}. Request the worker from the parent run.`,
          );
        if (
          parent.session_id !== w.actor.session_id ||
          !parent.session_id ||
          activeLead(w.db, parent.item_id)?.id !== parent.id
        )
          throw new ToolError(
            'forbidden',
            `You do not lead ${item.id}. Ask its current lead to request the worker.`,
          );
        if (input.dispatch === 'reviewer' && !input.head_sha)
          throw new ToolError(
            'validation',
            'Reviewer needs head_sha: pass the exact 40-character commit SHA.',
          );
        if (input.head_sha && input.dispatch !== 'reviewer')
          throw new ToolError('validation', 'head_sha is only for a reviewer request.');
        if (input.brief || input.brief_document_version_id)
          throw new ToolError(
            'validation',
            'Docket composes the requested worker brief. Omit brief fields.',
          );
        const duplicate = w.db.sqlite
          .prepare(
            "SELECT id FROM dispatches WHERE item_id = ? AND role = ? AND state NOT IN ('ended','lost') ORDER BY created_at LIMIT 1",
          )
          .get(item.id, input.dispatch) as { id: string } | undefined;
        if (duplicate)
          throw new ToolError(
            'conflict',
            `${input.dispatch} worker already has open dispatch ${duplicate.id} on ${item.id}.`,
          );
        requested = admit(w, item, input.dispatch);
      }
      if (taskHandoffOf(input.external) && parent.session_id === w.actor.session_id)
        throw new ToolError(
          'validation',
          'A task child run must start in a fresh MCP session, separate from its lead. Start a new worker session before dispatch.',
        );
      if (taskHandoffOf(input.external)) assertTaskSlot(w, item.id);
      // Decision 53: an open run may carry on; a parked one starts nothing new while paused.
      if (parent.state === 'parked') assertNotPaused(w.db, item.project_key);
      return createRun(w, item, input, parent, requested, triage, resumeToken);
    },

    heartbeat(r, input) {
      const run = getRun(r.db, input.run_id);
      if (!run)
        throw new ToolError(
          'not_found',
          `No run ${input.run_id}. Use the run_id claim_lead or start_run gave you.`,
        );
      if (!isRunOpen(run.state) || leaseExpired(run, r.now)) throw runEndedError(r.db, run, r.now);
      if (!run.is_lead) assertRequestBound(r.db, run.id);
      const external = checkHeartbeatPatch(r.db, run, input);
      r.db.sqlite
        .transaction(() => {
          if (input.current_step_id !== undefined || input.note !== undefined) {
            r.db.sqlite
              .prepare(
                'UPDATE runs SET current_step_id = coalesce(?, current_step_id), summary = coalesce(?, summary) WHERE id = ?',
              )
              .run(input.current_step_id ?? null, input.note ?? null, run.id);
          }
          // Decision 42: the run's own words replace a coordinator's.
          if (input.note !== undefined) {
            r.db.sqlite.prepare('UPDATE runs SET status_update = NULL WHERE id = ?').run(run.id);
          }
          // The workspace patch: what you leave out stays as it is (§5.16).
          if (input.workspace) {
            const current = getRun(r.db, run.id)!;
            const ws: StoredWorkspace = {
              ...(storedWorkspace(current) ?? {}),
              ...input.workspace,
              updated_at: r.now,
            };
            r.db.sqlite
              .prepare('UPDATE runs SET workspace = ? WHERE id = ?')
              .run(JSON.stringify(ws), run.id);
          }
          if (external) {
            r.db.sqlite
              .prepare('UPDATE runs SET external = ? WHERE id = ?')
              .run(JSON.stringify(external), run.id);
          }
          // The MCP signal hook has already recorded this call; another adapter's call can't prove a session.
          const fresh = getRun(r.db, run.id)!;
          // A child inside its restart window must clear its deadline even in the same instant.
          if (ms(fresh.last_signal_at) < ms(r.now) || fresh.restart_deadline_at !== null) {
            signal(r, run.id, 'report');
          }
        })
        .immediate();
      const after = getRun(r.db, run.id)!;
      return {
        run_state: displayRunState(after, windows(), r.now),
        lease_expires_at: after.lease_expires_at,
        resources: unreleasedOf(r.db, run.id),
      };
    },

    declareActivity(w, input) {
      const run = requireRun(w.db, input.run_id);
      assertOwnRun(w, run);
      if (!isRunOpen(run.state) || leaseExpired(run, w.now)) throw runEndedError(w.db, run, w.now);
      // The heartbeat's own checks first, so a refused heartbeat declares nothing.
      checkHeartbeatPatch(w.db, run, input);
      const item = requireItem(w.db, run.item_id);
      declareActivity(w, run, item, input, { source: 'worker', name: callerName(w.db, w.actor) });
      return {};
    },

    updateResources(w, input) {
      const run = requireRun(w.db, input.run_id);
      assertOwnRun(w, run);
      if (!isRunOpen(run.state) || leaseExpired(run, w.now)) throw runEndedError(w.db, run, w.now);
      const item = requireItem(w.db, run.item_id);
      const who = callerName(w.db, w.actor);
      const declared: { id: string; kind: ResourceKind; label: string }[] = [];
      for (const r of input.resources_started ?? []) {
        const id = newId('rsc', ms(w.now));
        w.insert('run_resources', {
          id,
          run_id: run.id,
          kind: r.kind,
          label: r.label,
          locator: r.locator,
          started_at: w.now,
        });
        declared.push({ id, kind: r.kind, label: r.label });
      }
      if (declared.length > 0) {
        w.event({
          type: 'resource.declared',
          summary: `${who} declared ${declared.map((d) => `${RESOURCE_KIND_LABELS[d.kind]} “${d.label}”`).join(', ')}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { run_id: run.id, resources: declared },
          objects: [{ kind: 'run', id: run.id }],
        });
      }
      const released: { id: string; label: string; run_id: string }[] = [];
      for (const rel of input.resources_released ?? []) {
        const row = w.get('run_resources', rel.resource_id) as
          { id: string; run_id: string; label: string; released_at: string | null } | undefined;
        if (!row) {
          throw new ToolError(
            'not_found',
            `No resource ${rel.resource_id}. Use an rsc_ ID that heartbeat or get_item returned.`,
          );
        }
        const owner = getRun(w.db, row.run_id)!;
        // A later run of the same item may release an earlier run's resources (§5.16).
        if (owner.item_id !== item.id) {
          throw new ToolError(
            'forbidden',
            `${row.id} was started for ${owner.item_id}, not ${item.id}. Only a run of ${owner.item_id}, or the owner, can release it.`,
          );
        }
        if (row.released_at) continue; // Already released: nothing to do.
        w.update('run_resources', row.id, {
          released_at: w.now,
          released_by: who,
          release_note: rel.note ?? null,
        });
        released.push({ id: row.id, label: row.label, run_id: row.run_id });
      }
      if (released.length > 0) {
        const others = [...new Set(released.map((x) => x.run_id))].filter((id) => id !== run.id);
        w.event({
          type: 'resource.released',
          summary: `${who} released ${released.map((x) => `“${x.label}”`).join(', ')}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { run_id: run.id, resources: released },
          objects: [
            { kind: 'run', id: run.id },
            ...others.map((id) => ({ kind: 'run' as const, id })),
          ],
        });
      }
      return { resources: unreleasedOf(w.db, run.id) };
    },

    finish(w, input) {
      const run = requireRun(w.db, input.run_id);
      assertOwnRun(w, run);
      // DKT-783: its ticket closed first and ended the run; the finish is still the run's own.
      const closed = closedTicketEnd(w, run);
      if (closed) {
        // Recorded once: the run still shows the close's line until its own finish.
        if (getRun(w.db, run.id)!.summary === closedTicketSummary(closed.item)) {
          checkExit(w.db, input.exit);
          const leftItems = leftOf(input.exit);
          w.update('runs', run.id, {
            summary: endedSummary(input.summary, exitShape(input.exit, leftItems)),
            ...(input.error !== undefined ? { error: input.error } : {}),
          });
          w.event({
            type: 'run.status_updated',
            summary: `${actorName({ kind: 'agent', client: run.client, label: run.label })} recorded its finish on ${closed.item.id} after the ticket closed: ${input.summary}`,
            item_id: closed.item.id,
            project_key: closed.item.project_key,
            data: { run_id: run.id, finish_recorded: true },
            objects: [{ kind: 'run', id: run.id }],
          });
          if (input.exit)
            recordExit(
              w,
              run,
              closed.item,
              { outcome: input.exit.outcome, left: leftItems },
              'finish',
              closed.seq,
            );
        }
        const out: Out<'finish_run'> & { warnings?: string[] } = {
          run_state: getRun(w.db, run.id)!.state as 'finished' | 'interrupted',
          ended_by: 'ticket_closed',
        };
        const warnings = finishWarnings(w, run, input);
        if (warnings.length > 0) out.warnings = warnings;
        return out;
      }
      // DKT-687: as release_lead, finish_run can't end a run the owner stopped.
      if (w.actor.kind !== 'owner' && ownerStopped(w.db, run.id))
        throw new ToolError(
          'conflict',
          `${OWNER_STOPPED}: the run stays parked until the owner's Start or a message wakes it.`,
        );
      if (!isRunOpen(run.state) || leaseExpired(run, w.now)) throw runEndedError(w.db, run, w.now);
      const item = requireItem(w.db, run.item_id);
      checkExit(w.db, input.exit);
      const ending =
        // System budget stops already record their own producer handoff.
        w.actor.kind === 'agent' &&
        input.result === 'finished' &&
        deps.config.engineWrites.includes('build')
          ? finishWithoutPr(w.db, item, run, w.now)
          : null;
      // A producer hold is for a handoff, not a ticket returned to the dispatch queue.
      const keep = !ending && run.is_lead === 1 && !!run.producer && item.status === 'progress';
      const missing =
        item.type === 'Implementation' || item.type === 'Bug'
          ? 'No pull request.'
          : 'The required output is incomplete.';
      const notice =
        ending && ending.disposition !== 'closes'
          ? `${missing} “${input.summary}” ${ending.action}`
          : null;
      const leftItems = leftOf(input.exit);
      endRun(w, run, input.result, input.result, {
        summary: endedSummary(input.summary, exitShape(input.exit, leftItems)),
        ...(input.error !== undefined ? { error: input.error } : {}),
        ...(keep ? { producer_hold_until: holdUntil(w.now) } : {}),
      });
      const endedSeq = w.event({
        type: 'run.ended',
        summary: notice
          ? `${item.id} — ${notice}`
          : `${run.is_lead ? 'Lead run' : `Child run ${run.label ?? run.id}`} ${input.result}: ${input.summary}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          run_id: run.id,
          end_reason: input.result,
          ...(ending ? { ticket_ending: ending } : {}),
          is_lead: run.is_lead === 1,
          ...(input.exit ? { exit: input.exit.outcome } : {}),
        },
        objects: [{ kind: 'run', id: run.id }],
      });
      // The ending event wakes a hosted producer synchronously. Otherwise leave one
      // addressed digest note in this same transaction, never a second chat wake.
      if (
        notice &&
        !w.db.sqlite.prepare('SELECT 1 FROM chat_wakes WHERE event_cursor=?').get(endedSeq)
      ) {
        w.event({
          type: 'producer_note.added',
          item_id: item.id,
          project_key: item.project_key,
          summary: notice,
          data: { text: notice, to: 'producer', run_id: run.id, ending_seq: endedSeq },
        });
      }
      endChildrenForParent(w, run.id);
      if (input.exit) {
        recordExit(
          w,
          run,
          item,
          { outcome: input.exit.outcome, left: leftItems },
          'finish',
          endedSeq,
        );
      }
      if (deps.config.engineWrites.includes('build'))
        applyTransitions(w, [item.id], { event_seq: endedSeq }, w.now, deps.config);
      const warnings = finishWarnings(w, run, input);
      // The output schema allows `warnings` on every mutation (mutationOutput); the adapter passes it on.
      const out: Out<'finish_run'> & { warnings?: string[] } = { run_state: input.result };
      if (warnings.length > 0) out.warnings = warnings;
      return out;
    },

    park(w, input) {
      const run = requireRun(w.db, input.run_id);
      assertOwnRun(w, run);
      if (!isRunOpen(run.state) || leaseExpired(run, w.now)) throw runEndedError(w.db, run, w.now);
      const item = requireItem(w.db, run.item_id);
      const waiting: WaitingOn = input.waiting_on ?? {};
      checkWaiting(w, item, waiting);
      if (waiting.person) {
        // Use the completed Needs You routing, including its stale-evidence and
        // question-authority rules. A free-standing question or packet is not proof.
        const actions = deps.services().views.ownerActionsForItems(
          readContext(w.db, w.actor, w.now),
          [item.id, item.epic_id].filter((id): id is string => id !== null),
        );
        if (!ownerActionForWait(actions, item.id, item.epic_id)) {
          const next = personWaitNextStep(w.db, item, undefined, deps.config);
          throw new ToolError(
            'validation',
            `Cannot park ${item.id} waiting on a person: Needs You has no pending owner action for ${item.id}${item.epic_id ? ` or ${item.epic_id}` : ''}. Next: ${next} If another item or the coordinator actually holds this run, name that in waiting_on instead.`,
            { details: { next_step: next, owner_action_pending: false } },
          );
        }
      }
      checkExit(w.db, input.exit);
      // Parking again updates what it waits on; it has been parked since the first time.
      const parkedAt = run.state === 'parked' && run.parked_at ? run.parked_at : w.now;
      // DKT-687: the owner's stop keeps its reason and empty wait; the agent's words are in the event.
      const stopped = ownerStopped(w.db, run.id);
      w.update('runs', run.id, {
        state: 'parked',
        parked_reason: stopped ? OWNER_STOPPED : input.reason,
        waiting_on: stopped ? {} : waiting,
        parked_at: parkedAt,
        // The lease is suspended: a parked run keeps its claim and never expires (§5.16).
        lease_expires_at: null,
        restart_deadline_at: null,
        // Decision 42: what happens from now on is activity since this park.
        park_activity: { since: w.now, flag: null },
        status_update: null,
        // Decision 44: the run's own park replaces a coordinator's limit, and is its own word.
        coordinator_park: null,
        ...(coordinatorParkOf(run) ? { last_signal_at: w.now } : {}),
        // Decision 61: the line from before the park no longer holds; a new park has no exit yet.
        summary: null,
        exit_report: null,
      });
      const on = waitingText(waiting);
      const parkedSeq = w.event({
        type: 'run.parked',
        summary: `${callerName(w.db, { ...w.actor, run_id: run.id })} parked${on ? `, waiting on ${on}` : ''}: ${input.reason}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { run_id: run.id, reason: input.reason, waiting_on: waiting, from: run.state },
        objects: [{ kind: 'run', id: run.id }],
      });
      if (input.exit) {
        const left = leftOf(input.exit);
        recordExit(w, run, item, { outcome: input.exit.outcome, left }, 'park', parkedSeq);
      }
      const parked = getRun(w.db, run.id)!;
      const info = parkInfo(w.db, parked, w.now);
      return {
        run_state: 'parked' as const,
        resume_ready: info.resume_ready,
        // Decision 45: what it waits for, who can move that, and how it resumes.
        wait: new WaitReader(w.db, w.now).card(parked),
      };
    },

    resume(w, input) {
      const run = getRun(w.db, input.run_id);
      if (!run || run.state !== 'parked') return { resumed: false };
      // Decision 53: a write on a parked run records the work; the run stays parked.
      if (projectPause(w.db, requireItem(w.db, run.item_id).project_key)) {
        return { resumed: false };
      }
      resumeRun(w, run, undefined, input.purpose);
      return { resumed: true };
    },

    pausedParkNote(r, runId) {
      const run = getRun(r.db, runId);
      if (run?.state !== 'parked') return null;
      if (ownerStopped(r.db, run.id)) return OWNER_STOP_NOTE;
      const project = requireItem(r.db, run.item_id).project_key;
      return projectPause(r.db, project) ? pausedParkNote(project) : null;
    },

    updateStatus(w, input) {
      const item = requireItem(w.db, input.id);
      const lead = activeLead(w.db, item.id);
      if (!lead) {
        throw new ToolError(
          'validation',
          `${item.id} has no active lead run to update. Check it with get_item.`,
          { details: { id: item.id } },
        );
      }
      assertCoordinator(w, item, lead, input.coordinator);
      if (leaseExpired(lead, w.now)) throw runEndedError(w.db, lead, w.now);
      if (input.dispatch_observation) {
        const observation = input.dispatch_observation;
        const recorded = parseJson<OrchestratorRef>(lead.orchestrator);
        if (
          observation.claimed_run !== lead.id ||
          !recorded?.name ||
          (recorded.dispatch_id !== observation.dispatch_id && observation.state !== 'live')
        ) {
          throw new ToolError(
            'validation',
            'The observation must name this claimed run and its recorded dispatch. A verified live handoff may name a new dispatch.',
          );
        }
        if (recorded.dispatch_id !== observation.dispatch_id) {
          w.update('runs', lead.id, {
            orchestrator: { ...recorded, dispatch_id: observation.dispatch_id },
          });
        }
        w.update('runs', lead.id, {
          dispatch_observation: {
            dispatch_id: observation.dispatch_id,
            state: observation.state,
            by: input.coordinator,
            at: w.now,
          },
        });
        w.event({
          type: 'run.status_updated',
          summary: `${input.coordinator} reported Orca ${observation.state} for ${item.id}'s claimed run`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            run_id: lead.id,
            dispatch_id: observation.dispatch_id,
            dispatch_state: observation.state,
            updated_by: input.coordinator,
          },
          objects: [{ kind: 'run', id: lead.id }],
        });
      }
      // Decision 53: only the owner's Resume project restarts work here.
      const pause = projectPause(w.db, item.project_key);
      if (pause && input.resume) throw projectPausedError(item.project_key, pause);
      // Decision 44: a deadline that passed before the sweep is over, whatever this call does.
      const due = activeCoordinatorPark(lead);
      if (due && !pause && !input.resume && ms(due.until) <= ms(w.now)) {
        endCoordinatorPark(w, lead);
      }
      const run = getRun(w.db, lead.id)!;
      const parkFields = input.park_reason !== undefined || input.waiting_on !== undefined;
      if (
        (input.resume || (parkFields && input.park_minutes === undefined)) &&
        run.state !== 'parked'
      ) {
        throw new ToolError(
          'validation',
          `${item.id}'s lead run isn't parked, so it has no park to change or resume. To park it, pass park_minutes with park_reason and waiting_on.`,
          { details: { run_state: run.state } },
        );
      }
      if (input.waiting_on) checkWaiting(w, item, input.waiting_on);
      const stamp: RunStatusUpdate = {
        by: input.coordinator,
        client: w.actor.client ?? null,
        at: w.now,
      };
      let parkedUntil: string | undefined;
      if (input.park_minutes !== undefined) {
        parkedUntil = parkForCoordinator(
          w,
          item,
          run,
          { ...input, park_minutes: input.park_minutes },
          stamp,
        );
      } else if (input.resume) {
        resumeRun(w, run, stamp);
        if (input.current_action !== undefined) {
          w.update('runs', run.id, { summary: input.current_action });
        }
      } else if (input.current_action !== undefined || parkFields) {
        w.update('runs', run.id, {
          ...(input.current_action !== undefined ? { summary: input.current_action } : {}),
          ...(input.park_reason !== undefined ? { parked_reason: input.park_reason } : {}),
          ...(input.waiting_on !== undefined ? { waiting_on: input.waiting_on } : {}),
          status_update: stamp,
          // What the coordinator has seen no longer counts as new.
          park_activity: run.state === 'parked' ? { since: w.now, flag: null } : null,
        });
        const changed = [
          input.current_action !== undefined ? `doing: ${input.current_action}` : null,
          input.park_reason !== undefined ? `park reason: ${input.park_reason}` : null,
          input.waiting_on !== undefined
            ? `waiting on ${waitingText(input.waiting_on) || 'nothing named'}`
            : null,
        ].filter(Boolean);
        const holder = actorName({ kind: 'agent', client: run.client, label: run.label });
        w.event({
          type: 'run.status_updated',
          summary: `${input.coordinator} (coordinator) updated ${holder}'s status on ${item.id}: ${changed.join('; ')}`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            run_id: run.id,
            updated_by: input.coordinator,
            client: stamp.client,
            ...(input.current_action !== undefined ? { current_action: input.current_action } : {}),
            ...(input.park_reason !== undefined ? { park_reason: input.park_reason } : {}),
            ...(input.waiting_on !== undefined ? { waiting_on: input.waiting_on } : {}),
          },
          objects: [{ kind: 'run', id: run.id }],
        });
      }
      if (input.phase !== undefined) {
        declareActivity(
          w,
          getRun(w.db, run.id)!,
          item,
          { ...input, phase: input.phase },
          {
            source: 'coordinator',
            name: input.coordinator,
          },
        );
      }
      const after = getRun(w.db, run.id)!;
      const held = activeCoordinatorPark(after);
      parkedUntil ??= held?.until;
      return {
        id: item.id,
        run_state: displayRunState(after, windows(), w.now),
        updated_by: input.coordinator,
        resume_ready: parkInfo(w.db, after, w.now).resume_ready,
        ...(parkedUntil ? { parked_until: parkedUntil } : {}),
      };
    },

    expireCoordinatorParks(w, runId?: string) {
      const due = w.db.sqlite
        .prepare(
          // Decision 53: a paused project's parks wait; they end at the first sweep after it resumes.
          `SELECT r.* FROM runs r JOIN items i ON i.id = r.item_id
           WHERE r.state = 'parked' AND r.coordinator_park IS NOT NULL
             AND json_extract(r.coordinator_park, '$.until') <= ?
             AND (? IS NULL OR r.id = ?)
             AND i.project_key NOT IN (
               SELECT project_key FROM decision_records
               WHERE pauses_project = 1 AND status = 'active'
             )
           ORDER BY json_extract(r.coordinator_park, '$.until'), r.id`,
        )
        .all(w.now, runId ?? null, runId ?? null) as RunRow[];
      for (const run of due) endCoordinatorPark(w, run);
      return { expired: due.map((r) => r.id) };
    },

    refreshActivity(r, findings) {
      const store = r.db.sqlite.prepare('UPDATE runs SET park_activity = ? WHERE id = ?');
      r.db.sqlite
        .transaction(() => {
          for (const f of findings) {
            const run = currentForActivity(r.db, f);
            // Only a raised flag's counts: raising one is an event, through the write path.
            if (run && storedActivity(run)?.flag) {
              store.run(JSON.stringify({ since: f.baseline, flag: f.activity }), run.id);
            }
          }
        })
        .immediate();
    },

    recordActivity(w, findings) {
      const store = w.db.sqlite.prepare('UPDATE runs SET park_activity = ? WHERE id = ?');
      const raised: string[] = [];
      for (const f of findings) {
        const run = currentForActivity(w.db, f);
        if (!run || storedActivity(run)?.flag) continue;
        store.run(JSON.stringify({ since: f.baseline, flag: f.activity }), run.id);
        const item = requireItem(w.db, run.item_id);
        const holder = actorName({ kind: 'agent', client: run.client, label: run.label });
        w.event({
          type: 'run.activity',
          summary:
            f.activity.kind === 'since_parked'
              ? `${item.id} may be out of date: ${activityText(f.activity)} (${holder} is parked)`
              : `${item.id}: ${activityText(f.activity)}. ${holder} hasn't reported, so its session may not have Docket`,
          item_id: item.id,
          project_key: item.project_key,
          data: { run_id: run.id, activity: f.activity, resume_ready: f.resume_ready },
          objects: [{ kind: 'run', id: run.id }],
        });
        raised.push(run.id);
      }
      return { raised };
    },

    expireProducerHolds(w, runId?: string) {
      const due = w.db.sqlite
        .prepare(
          `SELECT * FROM runs WHERE producer_hold_until IS NOT NULL AND producer_hold_until <= ?
           AND (? IS NULL OR id = ?)
           ORDER BY producer_hold_until, id`,
        )
        .all(w.now, runId ?? null, runId ?? null) as RunRow[];
      const clear = w.db.sqlite.prepare('UPDATE runs SET producer_hold_until = NULL WHERE id = ?');
      const returned: string[] = [];
      for (const run of due) {
        clear.run(run.id);
        const item = requireItem(w.db, run.item_id);
        if (item.status !== 'progress' || activeLead(w.db, item.id)) {
          w.event({
            type: 'run.status_updated',
            summary: `Expired producer hold cleared on ${item.id}; its status or lead already changed`,
            item_id: item.id,
            project_key: item.project_key,
            data: { producer_hold: { old: run.producer_hold_until, new: null } },
          });
          continue;
        }
        const buildWriter = deps.config.engineWrites.includes('build');
        const seq = w.event({
          type: 'claim.released',
          summary: `Producer hold expired on ${item.id} with no replacement worker`,
          item_id: item.id,
          project_key: item.project_key,
          data: { run_id: run.id, end_reason: 'producer_hold_expired' },
          objects: [{ kind: 'run', id: run.id }],
        });
        if (!returnsToReadyOnRelease(item)) {
          w.update('items', item.id, {});
          continue;
        }
        const inverse = releaseStatusProjection(w, item.id, {
          status_pin: null,
          status_pin_at: null,
          status_pin_by: null,
        });
        const statusSeq = w.event({
          type: 'item.status_changed',
          summary: buildWriter
            ? `Workflow moved ${item.id} from progress to ready after its producer hold expired`
            : `${item.id} moved from progress to ready: producer ${run.producer}'s hold ran out with no worker on it`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            status: { old: 'progress', new: 'ready' },
            ...(buildWriter ? { engine: true, cause_event_seq: seq } : {}),
          },
          inverse: [inverse],
        });
        if (buildWriter)
          applyTransitions(w, [item.id], { event_seq: statusSeq }, w.now, deps.config);
        returned.push(item.id);
      }
      return { returned };
    },

    recordSignal(r, input: RunSignalInput) {
      r.db.sqlite.transaction(() => signal(r, input.run_id, input.kind)).immediate();
    },

    expireLeases(w, runId?: string) {
      const due = w.db.sqlite
        .prepare(
          `SELECT * FROM runs WHERE is_lead = 1 AND state IN ('open', 'needs_input')
             AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
             AND (? IS NULL OR id = ?) ORDER BY lease_expires_at, id`,
        )
        .all(w.now, runId ?? null, runId ?? null) as RunRow[];
      for (const run of due) expire(w, run);
      return { interrupted: due.map((r) => r.id) };
    },

    keepOpenRuns(w, input) {
      const open = w.db.sqlite
        .prepare(
          "SELECT * FROM runs WHERE state IN ('open', 'needs_input') ORDER BY created_at, id",
        )
        .all() as RunRow[];
      if (open.length === 0) return { kept: [] };
      const until = isoPlus(w.now, input.graceMs);
      // Like a signal, these are bookkeeping: no version bump and no event per run.
      const extend = w.db.sqlite.prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?');
      const deadline = w.db.sqlite.prepare('UPDATE runs SET restart_deadline_at = ? WHERE id = ?');
      for (const run of open) {
        if (run.is_lead !== 1) {
          // Another restart inside the window doesn't move a child's deadline.
          if (run.restart_deadline_at === null) deadline.run(until, run.id);
        } else if (run.lease_expires_at === null || ms(run.lease_expires_at) < ms(until)) {
          extend.run(until, run.id);
        }
      }
      clearWaitingDeadlines(w.db);
      const n = open.length;
      w.event({
        type: 'service.restarted',
        summary: `Docket restarted and kept ${n} open ${n === 1 ? 'run' : 'runs'}. Each agent's next call continues; a run that doesn't return ends when its time runs out.`,
        data: { runs_kept: n, grace_ms: input.graceMs, lease_at_least_until: until },
      });
      return { kept: open.map((r) => r.id) };
    },

    endSilentChildren(w, runId?: string) {
      const due = w.db.sqlite
        .prepare(
          `SELECT * FROM runs WHERE is_lead = 0 AND state IN ('open', 'needs_input')
             AND restart_deadline_at IS NOT NULL AND restart_deadline_at <= ?
             AND (? IS NULL OR id = ?)
           ORDER BY restart_deadline_at, id`,
        )
        .all(w.now, runId ?? null, runId ?? null) as RunRow[];
      for (const run of due) {
        const item = requireItem(w.db, run.item_id);
        const role = requestedRole(w.db, run.id);
        // Its producer learns what it asked for, and what to do next.
        if (role) {
          const worker = { role, item_id: item.id, project_key: item.project_key, run_id: run.id };
          endRequestedRun(w, worker, 'no signal after the Docket restart', {
            endReason: 'service_restart',
          });
          continue;
        }
        w.update('runs', run.id, {
          state: 'interrupted',
          end_reason: 'service_restart',
          restart_deadline_at: null,
          summary: 'Ended: no signal after the Docket restart',
        });
        w.event({
          type: 'run.ended',
          summary: `Child run ${run.label ?? run.id} interrupted: no signal after the Docket restart`,
          item_id: item.id,
          project_key: item.project_key,
          data: { run_id: run.id, end_reason: 'service_restart', is_lead: false },
          objects: [{ kind: 'run', id: run.id }],
        });
      }
      return { ended: due.map((r) => r.id) };
    },

    openRunSessions(r) {
      return r.db.sqlite
        .prepare(
          "SELECT id AS run_id, session_id FROM runs WHERE state IN ('open', 'needs_input') AND session_id IS NOT NULL ORDER BY created_at, id",
        )
        .all() as { run_id: string; session_id: string }[];
    },
  };
}

/** `40s`, `47m`, `3h`, `2d`: how long a run was parked, for the Activity line. */
function durationText(msValue: number): string {
  const sec = Math.max(0, Math.round(msValue / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}
