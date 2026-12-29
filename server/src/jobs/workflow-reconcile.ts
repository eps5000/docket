/** DKT-291: reconcile definition and outside-fact changes without a new item event.
 * Each tick reads one primary-key page. A startup cycle begins immediately;
 * later cycles catch facts that changed without an item write. */
import { ToolError, type Status } from '@docket/shared';
import type { Runtime } from '../runtime.js';
import { evaluate, readyRefusalAction } from '../domain/workflow/engine.js';
import { applyTransitions, reconcileEpicReady } from '../domain/workflow/transitions.js';
import { routinePlanningPin } from '../domain/workflow/epic-ready.js';
import { requireItem } from '../domain/model.js';
import { SYSTEM_ACTOR } from '../domain/write.js';

export const WORKFLOW_RECONCILE_BATCH = 25;
export const WORKFLOW_RECONCILE_TICK_MS = 15_000;
export const WORKFLOW_RECONCILE_RESCAN_MS = 300_000;

type Move = { id: string; from: Status; to: Status };

export function reconcileWorkflowBatch(
  runtime: Runtime,
  opts: { after: string; limit: number; reason?: 'startup' | 'periodic' },
): { after: string; scanned: number; moved: Move[]; complete: boolean } {
  const limit = Math.max(1, Math.min(WORKFLOW_RECONCILE_BATCH, Math.floor(opts.limit)));
  const rows = runtime.db.sqlite
    .prepare(
      "SELECT id FROM items WHERE id > ? AND status NOT IN ('done', 'canceled') AND (status_pin IS NULL OR (status_pin = 'planning' AND status_pin_by = 'owner')) ORDER BY id LIMIT ?",
    )
    .all(opts.after, limit) as { id: string }[];
  const moved: Move[] = [];
  for (const { id } of rows) {
    try {
      // Reads stay pure. A mismatch is re-evaluated under the write lock below.
      const state = evaluate(runtime.db, id, runtime.clock().toISOString(), {
        config: runtime.config,
      });
      const item = requireItem(runtime.db, id);
      const routine = routinePlanningPin(runtime.db, item);
      if (
        (!state.flags.disagrees && !routine) ||
        (state.flags.pinned && !routine) ||
        state.flags.grandfathered
      )
        continue;
      const result = runtime.write.run(
        {
          actor: SYSTEM_ACTOR,
          operation: 'workflow.reconcile',
          args: { id, reason: opts.reason ?? 'periodic' },
        },
        (w) =>
          item.type === 'Epic'
            ? reconcileEpicReady(
                w,
                id,
                { reconcile_reason: opts.reason ?? 'periodic' },
                w.now,
                runtime.config,
              )
            : applyTransitions(
                w,
                [id],
                { reconcile_reason: opts.reason ?? 'periodic' },
                w.now,
                runtime.config,
              ),
      ).result;
      moved.push(...result.moved);
    } catch (error) {
      // One malformed candidate cannot strand every item behind it. The next
      // periodic cycle revisits the same item after the source is corrected.
      const reason = error instanceof ToolError ? error.code : 'unexpected_error';
      runtime.log(`Workflow reconciliation skipped ${id}: ${reason}.`);
      try {
        recordSkip(runtime, id, reason, readyRefusalAction(error));
      } catch {
        runtime.log(`Could not record workflow skip for ${id}.`);
      }
    }
  }
  return {
    after: rows.at(-1)?.id ?? opts.after,
    scanned: rows.length,
    moved,
    complete: rows.length < limit,
  };
}

// The refused move rolled back. Use a separate write and check under the
// lock so overlapping scans cannot post the same remedy twice.
function recordSkip(runtime: Runtime, id: string, reason: string, action: string | null): void {
  const text =
    action ??
    `Producer: investigate the failed workflow move on ${id} (${reason}) and correct the source before the next automatic retry.`;
  runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'workflow.reconcileSkipped', args: { id, reason } },
    (w) => {
      const known = w.db.sqlite
        .prepare(
          `SELECT 1 FROM events WHERE item_id=? AND type='producer_note.added'
 AND json_extract(data,'$.reconcile_skip')=? AND summary=? LIMIT 1`,
        )
        .get(id, reason, text);
      if (known) return;
      const item = requireItem(w.db, id);
      w.event({
        type: 'producer_note.added',
        item_id: id,
        project_key: item.project_key,
        summary: text,
        data: { text, to: 'producer', reconcile_skip: reason },
      });
    },
  );
}

export function startWorkflowReconciler(
  runtime: Runtime,
  opts: { batchSize?: number; tickMs?: number; rescanMs?: number } = {},
): { stop(): void } {
  // The sample dataset is a frozen acceptance fixture with intentionally
  // historical statuses. Keep its narrated states stable for UI tests and demos.
  if (runtime.config.seed === 'sample') return { stop: () => {} };
  let after = '';
  let reason: 'startup' | 'periodic' = 'startup';
  let nextCycleAt = 0;
  const tick = () => {
    if (Date.now() < nextCycleAt) return;
    try {
      const result = reconcileWorkflowBatch(runtime, {
        after,
        limit: opts.batchSize ?? WORKFLOW_RECONCILE_BATCH,
        reason,
      });
      if (result.complete) {
        after = '';
        reason = 'periodic';
        nextCycleAt = Date.now() + (opts.rescanMs ?? WORKFLOW_RECONCILE_RESCAN_MS);
      } else {
        after = result.after;
      }
    } catch {
      // Keep the cursor on failure, so the same bounded page is retried.
      runtime.log('Workflow reconciliation batch failed; retaining its cursor.');
    }
  };
  tick();
  const timer = setInterval(tick, opts.tickMs ?? WORKFLOW_RECONCILE_TICK_MS);
  return { stop: () => clearInterval(timer) };
}
