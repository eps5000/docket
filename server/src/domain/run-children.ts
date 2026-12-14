/**
 * DKT-408: a child cannot outlive its lead parent. Call this in the same write
 * transaction after every path that ends a lead, and once at startup for old
 * orphans. The active-state predicate makes replay harmless.
 */
import { settleBoxStart } from './provider-health.js';
import { claimedRunSql } from './requested-workers.js';
import type { WriteContext } from './write.js';

type Parent = { id: string; is_lead: number; state: string; end_reason: string | null };
type Child = {
  id: string;
  item_id: string;
  project_key: string;
  label: string | null;
  state: string;
};

const TERMINAL_STATES = new Set(['finished', 'failed', 'interrupted']);
const ACTIVE_STATES = "('open', 'needs_input', 'parked')";

/**
 * Until its session is opened, a requested worker's slot belongs to its precreated child run:
 * nobody else could end the dispatch if its runner never comes back (DKT-686).
 */
export function endQueuedDispatchForRun(w: WriteContext, runId: string, reason: string): void {
  const rows = w.db.sqlite
    .prepare(
      `SELECT d.* FROM dispatches d WHERE d.run_id = ? AND d.requested_by = 'producer'
       AND d.state NOT IN ('ended','lost') AND ${claimedRunSql('d')} IS NULL`,
    )
    .all(runId) as (Parameters<typeof settleBoxStart>[1] & {
    item_id: string;
    project_key: string;
    lease_until: string | null;
  })[];
  for (const row of rows) {
    w.update('dispatches', row.id, {
      state: 'ended',
      ended_at: w.now,
      end_reason: reason,
      reason: `Run ended: ${reason}`,
      lease_until: row.lease_until && w.now,
      ...settleBoxStart(w, row, 'other'),
    });
    w.event({
      type: 'worker.updated',
      summary: 'Requested worker dispatch ended with its run',
      item_id: row.item_id,
      project_key: row.project_key,
      objects: [{ kind: 'dispatch', id: row.id }],
      data: { dispatch: { id: row.id, item_id: row.item_id, state: 'ended' } },
      ...(w.actor.kind === 'owner'
        ? {
            inverse: [{ op: 'update' as const, table: 'items' as const, id: row.item_id, set: {} }],
          }
        : {}),
    });
  }
}

/** A closed item cannot retain an unled child or an old queued request. */
export function endRequestedChildrenForItem(
  w: WriteContext,
  item: { id: string; project_key: string },
  reason: string,
): void {
  const children = w.db.sqlite
    .prepare(
      `SELECT DISTINCT r.id, r.label, r.state FROM runs r JOIN dispatches d ON d.run_id = r.id
       WHERE r.item_id = ? AND r.is_lead = 0 AND r.state IN ${ACTIVE_STATES}
         AND d.requested_by = 'producer' AND d.state = 'queued' ORDER BY r.created_at, r.id`,
    )
    .all(item.id) as { id: string; label: string | null; state: string }[];
  for (const child of children) {
    w.update('runs', child.id, {
      state: 'interrupted',
      end_reason: reason,
      summary: `Ended: ${item.id} closed`,
    });
    w.event({
      type: 'run.ended',
      summary: `Child run ${child.label ?? child.id} interrupted: ${item.id} closed`,
      item_id: item.id,
      project_key: item.project_key,
      data: { run_id: child.id, end_reason: reason, is_lead: false, from: child.state },
      objects: [{ kind: 'run', id: child.id }],
      ...(w.actor.kind === 'owner'
        ? { inverse: [{ op: 'update' as const, table: 'items' as const, id: item.id, set: {} }] }
        : {}),
    });
  }
  const orphans = w.db.sqlite
    .prepare(
      "SELECT run_id FROM dispatches WHERE item_id = ? AND requested_by = 'producer' AND state = 'queued' AND run_id IS NOT NULL",
    )
    .all(item.id) as { run_id: string }[];
  for (const orphan of orphans) endQueuedDispatchForRun(w, orphan.run_id, reason);
}

export function endChildrenForParent(
  w: WriteContext,
  parentRunId: string,
  { repair = false }: { repair?: boolean } = {},
): string[] {
  const parent = w.db.sqlite
    .prepare('SELECT id, is_lead, state, end_reason FROM runs WHERE id = ?')
    .get(parentRunId) as Parent | undefined;
  if (!parent || parent.is_lead !== 1 || !TERMINAL_STATES.has(parent.state)) return [];
  const children = w.db.sqlite
    .prepare(
      `SELECT child.id, child.item_id, item.project_key, child.label, child.state
       FROM runs child JOIN items item ON item.id = child.item_id
       WHERE child.parent_run_id = ? AND child.state IN ${ACTIVE_STATES}
       ORDER BY child.created_at, child.id`,
    )
    .all(parentRunId) as Child[];
  const childEndReason =
    parent.end_reason === 'owner_released' || parent.end_reason === 'canceled'
      ? parent.end_reason
      : 'released';
  for (const child of children) {
    w.update('runs', child.id, {
      state: 'interrupted',
      end_reason: childEndReason,
      summary: `Ended: parent run ${parent.id} ended (${parent.end_reason ?? 'reason unknown'})`,
    });
    w.event({
      type: 'run.ended',
      summary: `Child run ${child.label ?? child.id} interrupted because parent run ${parent.id} ended${repair ? ' (startup repair)' : ''}`,
      item_id: child.item_id,
      project_key: child.project_key,
      data: {
        run_id: child.id,
        parent_run_id: parent.id,
        parent_end_reason: parent.end_reason,
        end_reason: childEndReason,
        is_lead: false,
        from: child.state,
        ...(repair ? { repair: true } : {}),
      },
      objects: [
        { kind: 'run', id: child.id },
        { kind: 'run', id: parent.id },
      ],
      // An owner's Undo restores the item status, never a run. Keep the
      // child-end event eligible for that status-only Undo.
      ...(w.actor.kind === 'owner'
        ? {
            inverse: [
              { op: 'update' as const, table: 'items' as const, id: child.item_id, set: {} },
            ],
          }
        : {}),
    });
  }
  return children.map((child) => child.id);
}

/** Repair already orphaned children through Docket's write path on app startup. */
export function repairOrphanedChildren(w: WriteContext): string[] {
  const parents = w.db.sqlite
    .prepare(
      `SELECT DISTINCT parent.id
       FROM runs parent JOIN runs child ON child.parent_run_id = parent.id
       WHERE parent.is_lead = 1 AND parent.state IN ('finished', 'failed', 'interrupted')
         AND child.state IN ${ACTIVE_STATES}
       ORDER BY parent.id`,
    )
    .all() as { id: string }[];
  return parents.flatMap((parent) => endChildrenForParent(w, parent.id, { repair: true }));
}
