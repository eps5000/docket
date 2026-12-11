/**
 * DKT-408: a child cannot outlive its lead parent. Call this in the same write
 * transaction after every path that ends a lead, and once at startup for old
 * orphans. The active-state predicate makes replay harmless.
 */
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
