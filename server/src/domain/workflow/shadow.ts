import type { Problem, WorkflowState } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { assertEpicReady } from '../epic-readiness.js';
import { planningSubstatusOf } from '../epic-planning.js';
import { requireItem } from '../model.js';
import { releaseGates } from '../release.js';

export interface ShadowMismatch {
  field: 'planning_substatus' | 'epic_start' | 'release_gate';
  legacy: string;
  engine: string;
}

const LEGACY_PLANNING_STEP = {
  spec: 'shaping',
  plan: 'shaping',
  breakdown: 'breakdown',
  verification: 'verify',
  awaiting_owner_ready: 'awaiting_approval',
} as const;

/** Compare only gates the old code actually decided for this item. */
export function shadowCompare(
  db: Db,
  itemId: string,
  _now: string,
  state: WorkflowState,
  opts: { config?: Config } = {},
): ShadowMismatch | null {
  const item = requireItem(db, itemId);
  const grandfathered =
    item.type === 'Epic'
      ? !!db.sqlite.prepare('SELECT 1 FROM workflow_grandfathered WHERE epic_id = ?').get(itemId)
      : !!item.epic_id &&
        !!db.sqlite
          .prepare('SELECT 1 FROM workflow_grandfathered WHERE epic_id = ?')
          .get(item.epic_id);
  if (grandfathered) return null;
  if (item.type === 'Epic' && item.status === 'planning') {
    const planning = planningSubstatusOf(db, item);
    if (planning) {
      const mapped = LEGACY_PLANNING_STEP[planning.stage];
      if (mapped !== state.substatus)
        return { field: 'planning_substatus', legacy: mapped, engine: state.substatus };
    }
  }
  if (item.type === 'Epic' && item.status === 'ready') {
    let legacy = 'claimable';
    try {
      assertEpicReady(db, item);
    } catch {
      legacy = 'blocked';
    }
    const engine = state.status === 'ready' ? 'claimable' : 'blocked';
    if (legacy !== engine) return { field: 'epic_start', legacy, engine };
  }
  if (
    opts.config &&
    (item.type === 'Release' || (item.type === 'Epic' && ['review', 'done'].includes(item.status)))
  ) {
    const legacy = releaseGates(db, opts.config, item).length === 0 ? 'clear' : 'blocked';
    const engine = state.status === 'done' ? 'clear' : 'blocked';
    if (legacy !== engine) return { field: 'release_gate', legacy, engine };
  }
  return null;
}

/** Durable, per-item deduplication. Identical reads do not write again. */
export function recordShadowMismatch(
  db: Db,
  itemId: string,
  project: string,
  now: string,
  mismatch: ShadowMismatch | null,
): void {
  const current = db.sqlite
    .prepare('SELECT field, legacy, engine FROM workflow_shadow_mismatches WHERE item_id = ?')
    .get(itemId) as ShadowMismatch | undefined;
  if (!mismatch) {
    if (current)
      db.sqlite.prepare('DELETE FROM workflow_shadow_mismatches WHERE item_id = ?').run(itemId);
    return;
  }
  if (
    current &&
    current.field === mismatch.field &&
    current.legacy === mismatch.legacy &&
    current.engine === mismatch.engine
  )
    return;
  db.sqlite
    .prepare(
      `INSERT INTO workflow_shadow_mismatches (item_id, project_key, field, legacy, engine, observed_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_id) DO UPDATE SET field = excluded.field, legacy = excluded.legacy,
       engine = excluded.engine, observed_at = excluded.observed_at`,
    )
    .run(itemId, project, mismatch.field, mismatch.legacy, mismatch.engine, now);
}

/** The diagnostics counter counts unique affected items, never raw read volume. */
export function shadowDiagnosticCount(db: Db): number {
  return (
    db.sqlite.prepare('SELECT count(*) AS n FROM workflow_shadow_mismatches').get() as { n: number }
  ).n;
}

/** Non-owner Problems for the producer or current lead to reconcile. */
export function shadowProblems(db: Db, project: string): Problem[] {
  const rows = db.sqlite
    .prepare(
      `SELECT s.item_id, s.field, s.legacy, s.engine, s.observed_at, i.title
     FROM workflow_shadow_mismatches s JOIN items i ON i.id = s.item_id
     WHERE s.project_key = ? ORDER BY s.item_id`,
    )
    .all(project) as {
    item_id: string;
    field: string;
    legacy: string;
    engine: string;
    observed_at: string;
    title: string;
  }[];
  return rows.map((row) => ({
    id: `workflow_shadow_mismatch:${row.item_id}`,
    kind: 'workflow_shadow_mismatch',
    item_id: row.item_id,
    title: row.title,
    reason: `Workflow ${row.field} disagrees on ${row.item_id}`,
    related: [],
    link_id: null,
    run_id: null,
    resource_ids: [],
    explanation: {
      what: `Legacy ${row.field} is ${row.legacy}; computed workflow is ${row.engine}.`,
      fix: 'The producer should reconcile the item data or report an engine defect.',
      who: 'agent',
      who_text: `The producer or lead of ${row.item_id}`,
    },
    reached_you: null,
    observed_at: row.observed_at,
  }));
}
