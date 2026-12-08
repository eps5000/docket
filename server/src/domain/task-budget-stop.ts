import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ToolError, taskContractSchema, type TaskContract } from '@docket/shared';
import type { Db } from '../db/client.js';
import type { ReadContext, ServiceDeps, WriteContext } from './contracts.js';
import { observeTaskUsage, type TaskUsageObservation } from './usage.js';

export type BudgetState = 'within_budget' | 'warning' | 'stop' | 'unknown';
export interface BudgetDecision {
  state: BudgetState;
  reason: string;
  limits: {
    fresh_input: number;
    cached_input: number;
    output: number;
    active_ms: number;
    warning_multiplier: number;
    hard_multiplier: number;
  };
}

/** Contract policy values, or the explicit pilot defaults when no calibration is recorded. */
export function evaluateTaskBudget(
  budget: {
    fresh_input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
    active_minutes: number;
    warning_multiplier?: number;
    hard_multiplier?: number;
  },
  sample: TaskUsageObservation,
  activeElapsedMs: number | null = null,
): BudgetDecision {
  const warningMultiplier = budget.warning_multiplier ?? 0.8;
  const hardMultiplier = budget.hard_multiplier ?? 1.5;
  const limits = {
    fresh_input: budget.fresh_input_tokens,
    cached_input: budget.cached_input_tokens,
    output: budget.output_tokens,
    active_ms: budget.active_minutes * 60_000,
    warning_multiplier: warningMultiplier,
    hard_multiplier: hardMultiplier,
  };
  if (!Number.isFinite(warningMultiplier) || warningMultiplier <= 0 || warningMultiplier > 1)
    throw new Error('Warning multiplier must be above 0 and at most 1.');
  if (!Number.isFinite(hardMultiplier) || hardMultiplier < 1 || hardMultiplier > 4)
    throw new Error('Hard multiplier must be between 1 and 4.');
  if (
    sample.status !== 'complete' ||
    sample.observed_at === null ||
    sample.source_age_ms === null ||
    sample.fresh_input === null ||
    sample.cached_input === null ||
    sample.output === null ||
    sample.turns === null ||
    sample.collection_lag_ms === null
  )
    return { state: 'unknown', reason: `usage_${sample.status}`, limits };
  const counters = [
    ['fresh_input', sample.fresh_input],
    ['cached_input', sample.cached_input],
    ['output', sample.output],
  ] as const;
  if (counters.some(([, value]) => !Number.isSafeInteger(value) || value < 0))
    return { state: 'unknown', reason: 'invalid_counters', limits };
  for (const [name, value] of counters) {
    const allowance = limits[name];
    if ((allowance === 0 && value > 0) || (allowance > 0 && value >= allowance * hardMultiplier))
      return { state: 'stop', reason: `${name}_hard_limit`, limits };
  }
  if (activeElapsedMs !== null) {
    if (!Number.isSafeInteger(activeElapsedMs) || activeElapsedMs < 0)
      return { state: 'unknown', reason: 'invalid_active_elapsed', limits };
    if (activeElapsedMs >= limits.active_ms)
      return { state: 'stop', reason: 'active_time_cap', limits };
  } else if (sample.elapsed_ms !== null && sample.elapsed_ms >= limits.active_ms) {
    // Wall time includes parked intervals. It can disprove "below cap" but cannot prove active work.
    return { state: 'unknown', reason: 'active_time_unmeasured', limits };
  }
  if (
    counters.some(
      ([name, value]) => limits[name] > 0 && value >= limits[name] * warningMultiplier,
    ) ||
    (activeElapsedMs !== null && activeElapsedMs >= limits.active_ms * warningMultiplier)
  )
    return { state: 'warning', reason: 'near_limit', limits };
  return { state: 'within_budget', reason: 'measured_below_limits', limits };
}

type Run = {
  id: string;
  item_id: string;
  state: string;
  external: string | null;
  orchestrator: string | null;
  workspace: string | null;
  item_type: string;
  epic_id: string | null;
  status_pin: string | null;
  status_pin_by: string | null;
};
const parse = (value: string | null): Record<string, unknown> => {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export interface TaskBudgetSnapshot {
  state: BudgetState | 'ended' | 'stopped';
  reason: string;
  run_id: string;
  item_id: string | null;
  dispatch_id: string | null;
  orca_run_id: string | null;
  orca_task_id: string | null;
  orca_session_id: string | null;
  path: string | null;
  contract_document_version_id: string | null;
  contract_id: string | null;
  contract_version: number | null;
  model_tier: string | null;
  sample: TaskUsageObservation | null;
  limits: BudgetDecision['limits'] | null;
  next_actor: 'producer' | 'worker';
}

const evidenceRef = z.string().url().max(300);
const pilotBase = {
  task_class: z.string().regex(/^[a-z][a-z0-9-]{1,79}$/),
  reason: z.string().trim().min(20).max(500),
};
const modelPilot = z
  .strictObject({
    ...pilotBase,
    kind: z.literal('model_escalation_pilot'),
    baseline_ref: evidenceRef,
    candidate_ref: evidenceRef,
    quality: z.literal('same_or_better'),
    metric: z.enum(['total_time_ms', 'total_cost_tokens']),
    baseline_value: z.number().positive(),
    candidate_value: z.number().positive(),
  })
  .refine((p) => p.baseline_ref !== p.candidate_ref && p.candidate_value < p.baseline_value);
const modelPairing = z
  .strictObject({
    ...pilotBase,
    kind: z.literal('model_pilot_pairing'),
    arm: z.literal('B'),
    pilot_task_id: z.string().min(1).max(80),
    contract_document_version_id: z.string().regex(/^dv_[A-Za-z0-9_-]+$/),
    contract_ref: evidenceRef,
    baseline_ref: evidenceRef,
    candidate_ref: evidenceRef,
  })
  .refine(
    (p) =>
      p.baseline_ref !== p.candidate_ref &&
      p.contract_ref !== p.baseline_ref &&
      p.contract_ref !== p.candidate_ref,
  );
const budgetPilot = z
  .strictObject({
    ...pilotBase,
    kind: z.literal('budget_calibration_pilot'),
    successful_ref: evidenceRef,
    stopped_ref: evidenceRef,
    collector_lag_ms: z.number().int().nonnegative(),
    false_stop_rate: z.number().min(0).max(1),
    warning_multiplier: z.number().gt(0).max(1),
    hard_multiplier: z.number().min(1).max(4),
  })
  .refine((p) => p.successful_ref !== p.stopped_ref);
type PilotKind = 'model_escalation_pilot' | 'model_pilot_pairing' | 'budget_calibration_pilot';

/** Split chains are item-indexed; uncertain or excessive ancestry cannot grant a pilot tier. */
function hasBudgetStopInSplitAncestry(db: Db, sourceId: string): boolean {
  const read = db.sqlite.prepare(
    `SELECT i.split_from,
       EXISTS (
         SELECT 1 FROM events e
         JOIN runs r ON r.id = json_extract(e.data, '$.run_id')
         WHERE e.item_id = i.id AND e.type = 'run.ended' AND e.actor_kind = 'system'
           AND (e.summary LIKE 'Lead run finished: Budget stop:%'
             OR e.summary LIKE 'Child run % finished: Budget stop:%')
           AND r.item_id = i.id
       ) AS budget_stopped
     FROM items i WHERE i.id = ?`,
  );
  const seen = new Set<string>();
  let itemId: string | null = sourceId;
  for (let depth = 0; itemId !== null && depth < 32; depth++) {
    if (seen.has(itemId)) return true;
    seen.add(itemId);
    const row = read.get(itemId) as
      { split_from: string | null; budget_stopped: number } | undefined;
    if (!row || row.budget_stopped === 1) return true;
    itemId = row.split_from;
  }
  return itemId !== null;
}

/** A typed pilot record for this task class, with source-run provenance for agents. */
export function taskDecisionRecorded(
  db: Db,
  itemId: string,
  decisionId: string,
  kind: PilotKind,
  taskClass: string,
  multipliers?: { warning_multiplier: number; hard_multiplier: number },
  contractVersionId?: string,
): boolean {
  const row = db.sqlite
    .prepare(
      `SELECT d.decision_md, d.authority, i.split_from,
         CASE WHEN d.authority = 'agent' AND d.scope_kind = 'epic' AND d.scope_id = i.epic_id
           AND d.provenance = 'agent' AND EXISTS (
             SELECT 1 FROM events e JOIN runs source_run ON source_run.id = e.run_id
             LEFT JOIN items pilot ON pilot.id = source_run.item_id
             WHERE e.item_id = d.scope_id AND e.type = 'decision.published'
               AND e.actor_kind = 'agent'
               AND json_extract(e.data, '$.decision_id') = d.id
               AND e.project_key = i.project_key
               AND source_run.is_lead = 1
               AND ((source_run.item_id = i.epic_id AND source_run.label = epic.producer)
                 OR (source_run.item_id = d.building_ticket_id
                   AND pilot.epic_id = i.epic_id AND pilot.type IN ('Implementation', 'Bug')))
           ) THEN 1 ELSE 0 END AS agent_pilot_provenance
       FROM decision_records d JOIN items i ON i.id = ?
       JOIN items epic ON epic.id = i.epic_id
     WHERE d.id = ? AND d.status = 'active'
       AND d.project_key = i.project_key
       AND ((d.scope_kind = 'item' AND d.scope_id = i.id)
         OR (d.scope_kind = 'epic' AND d.scope_id = i.epic_id))`,
    )
    .get(itemId, decisionId) as
    | {
        decision_md: string;
        authority: 'owner' | 'agent';
        split_from: string | null;
        agent_pilot_provenance: number;
      }
    | undefined;
  if (!row) return false;
  if (row.authority !== 'owner' && row.agent_pilot_provenance !== 1) return false;
  try {
    const value: unknown = JSON.parse(row.decision_md);
    if (kind === 'model_escalation_pilot') {
      const parsed = modelPilot.safeParse(value);
      return parsed.success && parsed.data.task_class === taskClass;
    }
    if (kind === 'model_pilot_pairing') {
      // The system-authored stop event, not agent-writable run.external, governs
      // every ancestor of a replacement. Unknown ancestry refuses the pairing.
      if (row.split_from !== null && hasBudgetStopInSplitAncestry(db, row.split_from)) return false;
      const parsed = modelPairing.safeParse(value);
      return (
        parsed.success &&
        parsed.data.task_class === taskClass &&
        parsed.data.pilot_task_id === itemId &&
        parsed.data.contract_document_version_id === contractVersionId
      );
    }
    const parsed = budgetPilot.safeParse(value);
    return (
      parsed.success &&
      parsed.data.task_class === taskClass &&
      multipliers !== undefined &&
      parsed.data.warning_multiplier === multipliers.warning_multiplier &&
      parsed.data.hard_multiplier === multipliers.hard_multiplier
    );
  } catch {
    return false;
  }
}

/** Resolve an arm B pairing after the frozen contract document exists. */
export function pilotPairingRecorded(
  db: Db,
  itemId: string,
  taskClass: string,
  contractVersionId: string,
): boolean {
  const candidates = db.sqlite
    .prepare(
      `SELECT d.id FROM items i JOIN decision_records d ON d.project_key = i.project_key
       WHERE i.id = ? AND d.status = 'active'
         AND ((d.scope_kind = 'item' AND d.scope_id = i.id)
           OR (d.scope_kind = 'epic' AND d.scope_id = i.epic_id))
         AND CASE WHEN json_valid(d.decision_md)
           THEN json_extract(d.decision_md, '$.contract_document_version_id') END = ?
       LIMIT 21`,
    )
    .all(itemId, contractVersionId) as { id: string }[];
  if (candidates.length > 20) return false;
  return candidates.some((row) =>
    taskDecisionRecorded(
      db,
      itemId,
      row.id,
      'model_pilot_pairing',
      taskClass,
      undefined,
      contractVersionId,
    ),
  );
}

function taskContract(
  db: Db,
  docsRoot: string,
  run: Run,
): { contract: TaskContract; versionId: string } | null {
  const versionId = (
    parse(run.external).docket_task as { contract_document_version_id?: unknown } | undefined
  )?.contract_document_version_id;
  if (typeof versionId !== 'string') return null;
  const row = db.sqlite
    .prepare(
      'SELECT v.path, v.size, d.kind FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ? AND d.item_id = ?',
    )
    .get(versionId, run.item_id) as { path: string; size: number; kind: string } | undefined;
  if (!row || row.kind !== 'other' || row.size > 16_384) return null;
  try {
    const parsed = taskContractSchema.safeParse(
      JSON.parse(readFileSync(join(docsRoot, row.path), 'utf8')),
    );
    return parsed.success &&
      parsed.data.task_id === run.item_id &&
      parsed.data.parent_slice === run.epic_id &&
      (!parsed.data.budget.policy_decision_id ||
        taskDecisionRecorded(
          db,
          run.item_id,
          parsed.data.budget.policy_decision_id,
          'budget_calibration_pilot',
          parsed.data.task_class!,
          {
            warning_multiplier: parsed.data.budget.warning_multiplier ?? 0.8,
            hard_multiplier: parsed.data.budget.hard_multiplier ?? 1.5,
          },
        ))
      ? { contract: parsed.data, versionId }
      : null;
  } catch {
    return null;
  }
}

function snapshot(
  db: Db,
  docsRoot: string,
  runId: string,
  now: string,
  requireHostCustody = true,
): TaskBudgetSnapshot {
  const run = db.sqlite
    .prepare(
      `SELECT r.id, r.item_id, r.state, r.external, r.orchestrator, r.workspace,
      i.type AS item_type, i.epic_id, i.status_pin, i.status_pin_by
      FROM runs r JOIN items i ON i.id = r.item_id WHERE r.id = ?`,
    )
    .get(runId) as Run | undefined;
  if (!run) throw new ToolError('not_found', `No run ${runId}. Check the exact run ID.`);
  const external = parse(run.external);
  const orchestrator = parse(run.orchestrator);
  const workspace = parse(run.workspace);
  const contract = taskContract(db, docsRoot, run);
  const orcaRunId = typeof orchestrator.run_id === 'string' ? orchestrator.run_id : null;
  const orcaTaskId = typeof orchestrator.task_id === 'string' ? orchestrator.task_id : null;
  const knownOrcaTaskId =
    orchestrator.name === 'orca' && /^task_[A-Za-z0-9_-]{1,96}$/.test(orcaTaskId ?? '')
      ? orcaTaskId
      : null;
  const orcaSessionId =
    typeof orchestrator.worker_session_id === 'string' ? orchestrator.worker_session_id : null;
  const exactOrcaIdentity =
    orchestrator.name === 'orca' &&
    /^ctx_[A-Za-z0-9_-]{1,96}$/.test(String(orchestrator.dispatch_id ?? '')) &&
    /^run_[A-Za-z0-9_-]{1,96}$/.test(orcaRunId ?? '') &&
    knownOrcaTaskId !== null &&
    /^[A-Za-z][A-Za-z0-9:_-]{1,127}$/.test(orcaSessionId ?? '');
  const base = {
    run_id: run.id,
    item_id: run.item_id,
    dispatch_id: exactOrcaIdentity ? String(orchestrator.dispatch_id) : null,
    orca_run_id: exactOrcaIdentity ? orcaRunId : null,
    orca_task_id: knownOrcaTaskId,
    orca_session_id: exactOrcaIdentity ? orcaSessionId : null,
    path: typeof workspace.path === 'string' ? workspace.path : null,
    contract_document_version_id: contract?.versionId ?? null,
    contract_id: contract?.contract.contract_id ?? null,
    contract_version: contract?.contract.version ?? null,
    model_tier: contract?.contract.model_tier ?? null,
  };
  if (external.docket_budget_stop)
    return {
      ...base,
      state: 'stopped',
      reason: 'budget_stop_recorded',
      sample: null,
      limits: null,
      next_actor: 'producer',
    };
  if (
    run.state !== 'open' &&
    (requireHostCustody || !['needs_input', 'parked'].includes(run.state))
  )
    return {
      ...base,
      state:
        run.state === 'finished' || run.state === 'failed' || run.state === 'interrupted'
          ? 'ended'
          : 'unknown',
      reason: `run_${run.state}`,
      sample: null,
      limits: null,
      next_actor: 'producer',
    };
  if (!['Implementation', 'Bug'].includes(run.item_type) || !run.epic_id)
    return {
      ...base,
      state: 'unknown',
      reason: 'task_ineligible',
      sample: null,
      limits: null,
      next_actor: 'producer',
    };
  if (run.status_pin !== null || run.status_pin_by !== null)
    return {
      ...base,
      state: 'unknown',
      reason: 'owner_pin',
      sample: null,
      limits: null,
      next_actor: 'producer',
    };
  if (!contract || (requireHostCustody && !exactOrcaIdentity) || !base.path)
    return {
      ...base,
      state: 'unknown',
      reason: 'task_or_custody_unattributed',
      sample: null,
      limits: null,
      next_actor: 'producer',
    };
  const sample = observeTaskUsage(db, { run_id: run.id, now });
  const decision = evaluateTaskBudget(contract.contract.budget, sample, null);
  return {
    ...base,
    ...decision,
    sample,
    next_actor: decision.state === 'stop' || decision.state === 'unknown' ? 'producer' : 'worker',
  };
}

/** Indexed exact-run reads only; the host adapter must also prove Orca Dispatch custody. */
export function createTaskBudgetStopService(deps: ServiceDeps) {
  function recordStop(
    w: WriteContext,
    current: TaskBudgetSnapshot,
    source: 'docket' | 'host',
    latencyMs: number | null,
  ): TaskBudgetSnapshot {
    const run = w.db.sqlite
      .prepare('SELECT external FROM runs WHERE id = ?')
      .get(current.run_id) as { external: string | null };
    const counts = current.sample!;
    const marker = {
      item_id: current.item_id,
      task_id: current.orca_task_id ?? current.contract_id,
      contract_document_version_id: current.contract_document_version_id,
      contract_id: current.contract_id,
      contract_version: current.contract_version,
      model_tier: current.model_tier,
      dispatch_id: current.dispatch_id,
      orca_run_id: current.orca_run_id,
      orca_task_id: current.orca_task_id,
      orca_session_id: current.orca_session_id,
      stop_request_id: `budget-stop-${current.run_id}`,
      stop_latency_ms: latencyMs,
      source,
    };
    w.update('runs', current.run_id, {
      external: { ...parse(run.external), docket_budget_stop: marker },
    });
    const custody =
      source === 'host' && current.dispatch_id
        ? `Dispatch ${current.dispatch_id} fenced.`
        : 'Docket run ended; host session stop is unverified.';
    deps.services().runs.finish(w, {
      run_id: current.run_id,
      result: 'finished',
      summary: `Budget stop: ${current.reason}; ${custody}`,
      exit: {
        outcome: 'partial',
        left: [
          {
            text: 'Task outcome remains unfinished after budget stop.',
            why: `${current.reason} at ${counts.observed_at}; fresh ${counts.fresh_input}, cached ${counts.cached_input}, output ${counts.output}, turns ${counts.turns}.`,
            needs:
              'Producer re-slices the outcome under a new contract ID and session before work continues.',
          },
        ],
      },
    });
    deps.services().evidence.addNote(w, {
      id: current.item_id!,
      to: 'producer',
      text: `Budget stop ${current.run_id} (${current.contract_id} v${current.contract_version}): ${current.reason}; fresh ${counts.fresh_input}, cached ${counts.cached_input}, output ${counts.output}, turns ${counts.turns}; coverage ${counts.status} at ${counts.observed_at}, age ${counts.source_age_ms} ms, lag ${counts.collection_lag_ms} ms; host stop latency ${latencyMs === null ? 'unmeasured' : `${latencyMs} ms`}. ${custody} Branch/worktree retained. Re-slice the unfinished outcome under a new contract ID and session before continuing.`,
    });
    return snapshot(w.db, deps.config.paths.docs, current.run_id, w.now);
  }
  return {
    observe(read: ReadContext, runId: string): TaskBudgetSnapshot {
      return snapshot(read.db, deps.config.paths.docs, runId, read.now);
    },
    /** Called by each usage ingestion, after its pass and turn rows commit. */
    stopFromUsage(w: WriteContext): {
      stopped: number;
      evaluated: { run_id: string; reason: string }[];
    } {
      const pass = w.db.sqlite
        .prepare("SELECT value FROM settings WHERE key = 'usage_helper_pass'")
        .get() as { value: string } | undefined;
      const coverage = parse(pass?.value ?? null);
      if (coverage.state !== 'complete' || coverage.backlog_files !== 0)
        return { stopped: 0, evaluated: [] };
      // A complete pass settles one indexed batch. A later changed sample
      // reopens its run's slot; incomplete passes leave the slot pending.
      const candidates = w.db.sqlite.prepare(
        "SELECT run_id FROM usage_budget_pending WHERE state = 'pending' ORDER BY run_id LIMIT 128",
      );
      let stopped = 0;
      const evaluated: { run_id: string; reason: string }[] = [];
      for (const candidate of candidates.all() as { run_id: string }[]) {
        const current = snapshot(w.db, deps.config.paths.docs, candidate.run_id, w.now, false);
        if (current.state === 'stop') {
          recordStop(w, current, 'docket', null);
          stopped++;
        }
        evaluated.push({
          run_id: candidate.run_id,
          reason: current.state === 'stop' ? 'budget_stop_recorded' : current.reason,
        });
      }
      return { stopped, evaluated };
    },
    /** Telemetry queue bookkeeping runs outside the event-bearing stop mutation. */
    clearBudgetPending(
      read: ReadContext,
      decisions: readonly { run_id: string; reason: string }[],
    ): void {
      if (decisions.length === 0) return;
      const settle = read.db.sqlite.prepare(
        "UPDATE usage_budget_pending SET state = 'released', reason = ? WHERE run_id = ? AND state = 'pending'",
      );
      read.db.sqlite
        .transaction(() => {
          for (const decision of decisions) settle.run(decision.reason, decision.run_id);
        })
        .immediate();
    },
    stop(
      w: WriteContext,
      input: {
        runId: string;
        dispatch_id: string;
        contract_document_version_id: string;
        observed_at: string;
        stop_request_id: string;
        stop_latency_ms: number;
      },
    ): TaskBudgetSnapshot {
      const current = snapshot(w.db, deps.config.paths.docs, input.runId, w.now);
      if (current.state === 'stopped') return current;
      if (
        current.state !== 'stop' ||
        current.dispatch_id !== input.dispatch_id ||
        current.contract_document_version_id !== input.contract_document_version_id ||
        current.sample?.observed_at !== input.observed_at ||
        input.stop_request_id !== `budget-stop-${input.runId}`
      )
        throw new ToolError(
          'conflict',
          'The exact live task and fresh over-budget sample changed. Re-read custody and usage before deciding the stop.',
        );
      return recordStop(w, current, 'host', input.stop_latency_ms);
    },
  };
}
