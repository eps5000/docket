import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolError, taskContractSchema, type TaskContract } from '@docket/shared';
import type { Db } from '../db/client.js';
import type { ReadContext, ServiceDeps, WriteContext } from './contracts.js';
import { observeTaskUsage, type TaskUsageObservation } from './usage.js';

export type BudgetState = 'within_budget' | 'warning' | 'stop' | 'unknown';
export interface BudgetDecision {
  state: BudgetState;
  reason: string;
  limits: { fresh_input: number; cached_input: number; output: number; active_ms: number };
}

/** The provisional pilot bounds are explicit; a later policy can pass a measured multiplier. */
export function evaluateTaskBudget(
  budget: {
    fresh_input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
    active_minutes: number;
    hard_multiplier?: number;
  },
  sample: TaskUsageObservation,
  activeElapsedMs: number | null = null,
  hardMultiplier = 1.5,
): BudgetDecision {
  const limits = {
    fresh_input: budget.fresh_input_tokens,
    cached_input: budget.cached_input_tokens,
    output: budget.output_tokens,
    active_ms: budget.active_minutes * 60_000,
  };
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
    counters.some(([name, value]) => limits[name] > 0 && value >= limits[name] * 0.8) ||
    (activeElapsedMs !== null && activeElapsedMs >= limits.active_ms * 0.8)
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
  path: string | null;
  contract_document_version_id: string | null;
  contract_id: string | null;
  contract_version: number | null;
  model_tier: string | null;
  sample: TaskUsageObservation | null;
  limits: BudgetDecision['limits'] | null;
  next_actor: 'producer' | 'worker';
}

/** An indexed, active owner decision scoped to this ticket or its epic. */
export function taskDecisionRecorded(db: Db, itemId: string, decisionId: string): boolean {
  return !!db.sqlite
    .prepare(
      `SELECT 1 FROM decision_records d JOIN items i ON i.id = ?
     WHERE d.id = ? AND d.status = 'active' AND d.authority = 'owner'
       AND d.project_key = i.project_key
       AND ((d.scope_kind = 'item' AND d.scope_id = i.id)
         OR (d.scope_kind = 'epic' AND d.scope_id = i.epic_id))`,
    )
    .get(itemId, decisionId);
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
      (!parsed.data.budget.policy_decision_id ||
        taskDecisionRecorded(db, run.item_id, parsed.data.budget.policy_decision_id))
      ? { contract: parsed.data, versionId }
      : null;
  } catch {
    return null;
  }
}

function snapshot(db: Db, docsRoot: string, runId: string, now: string): TaskBudgetSnapshot {
  const run = db.sqlite
    .prepare('SELECT id, item_id, state, external, orchestrator, workspace FROM runs WHERE id = ?')
    .get(runId) as Run | undefined;
  if (!run) throw new ToolError('not_found', `No run ${runId}. Check the exact run ID.`);
  const external = parse(run.external);
  const orchestrator = parse(run.orchestrator);
  const workspace = parse(run.workspace);
  const contract = taskContract(db, docsRoot, run);
  const base = {
    run_id: run.id,
    item_id: run.item_id,
    dispatch_id: typeof orchestrator.dispatch_id === 'string' ? orchestrator.dispatch_id : null,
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
  if (run.state !== 'open')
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
  if (!contract || !base.dispatch_id || !base.path)
    return {
      ...base,
      state: 'unknown',
      reason: 'task_or_custody_unattributed',
      sample: null,
      limits: null,
      next_actor: 'producer',
    };
  const sample = observeTaskUsage(db, { run_id: run.id, now });
  const decision = evaluateTaskBudget(
    contract.contract.budget,
    sample,
    null,
    contract.contract.budget.hard_multiplier ?? 1.5,
  );
  return {
    ...base,
    ...decision,
    sample,
    next_actor: decision.state === 'stop' || decision.state === 'unknown' ? 'producer' : 'worker',
  };
}

/** Indexed exact-run reads only; the host adapter must also prove Orca Dispatch custody. */
export function createTaskBudgetStopService(deps: ServiceDeps) {
  return {
    observe(read: ReadContext, runId: string): TaskBudgetSnapshot {
      return snapshot(read.db, deps.config.paths.docs, runId, read.now);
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
      const run = w.db.sqlite
        .prepare('SELECT external FROM runs WHERE id = ?')
        .get(input.runId) as { external: string | null };
      const marker = {
        contract_document_version_id: input.contract_document_version_id,
        contract_id: current.contract_id,
        contract_version: current.contract_version,
        model_tier: current.model_tier,
        dispatch_id: input.dispatch_id,
        stop_request_id: input.stop_request_id,
        stop_latency_ms: input.stop_latency_ms,
      };
      w.update('runs', input.runId, {
        external: { ...parse(run.external), docket_budget_stop: marker },
      });
      const counts = current.sample!;
      const reason = current.reason;
      deps.services().runs.finish(w, {
        run_id: input.runId,
        result: 'finished',
        summary: `Budget stop: ${reason}; Dispatch ${input.dispatch_id} fenced.`,
        exit: {
          outcome: 'partial',
          left: [
            {
              text: 'Task outcome remains unfinished after budget stop.',
              why: `${reason} at ${counts.observed_at}; fresh ${counts.fresh_input}, cached ${counts.cached_input}, output ${counts.output}, turns ${counts.turns}.`,
              needs: 'Producer re-slices the outcome into a new contract and fresh session.',
            },
          ],
        },
      });
      deps.services().evidence.addNote(w, {
        id: current.item_id!,
        to: 'producer',
        text: `Budget stop ${input.runId}: ${reason}; fresh ${counts.fresh_input}, cached ${counts.cached_input}, output ${counts.output}, turns ${counts.turns}; coverage ${counts.status} at ${counts.observed_at}, age ${counts.source_age_ms} ms, lag ${counts.collection_lag_ms} ms; stop latency ${input.stop_latency_ms} ms. Dispatch ${input.dispatch_id} fenced; branch/worktree retained. Re-slice unfinished outcome, version the contract, and start a fresh session before any model change.`,
      });
      return snapshot(w.db, deps.config.paths.docs, input.runId, w.now);
    },
  };
}
