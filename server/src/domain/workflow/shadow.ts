import type { Problem, WorkflowState } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { assertEpicReady } from '../epic-readiness.js';
import { planningSubstatusOf } from '../epic-planning.js';
import { requireItem } from '../model.js';
import { releaseGates, type FailedGate } from '../release.js';
import { computeFacts, type FactSet } from './facts.js';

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

/** Compare only legacy release gates with equivalent engine facts. */
export function compareReleaseGateFacts(
  failed: readonly FailedGate[],
  facts: FactSet,
  hasBuildTickets = true,
): ShadowMismatch | null {
  // The engine's aggregate requires a ticket; an empty epic has no comparable
  // T3 completion fact. It also includes Bugs, unlike the old open_tickets gate.
  if (hasBuildTickets) {
    const legacyClear = !failed.some(
      (row) => row.gate === 'open_tickets' || row.gate === 'open_bugs',
    );
    if (legacyClear !== facts.all_build_tickets_done)
      return {
        field: 'release_gate',
        legacy: `open_tickets_and_bugs:${legacyClear ? 'clear' : 'blocked'}`,
        engine: `all_build_tickets_done:${facts.all_build_tickets_done ? 'clear' : 'blocked'}`,
      };
  }
  const pairs = [
    ['open_bugs', 'open_bugs_none'],
    ['midflight_unclassified', 'midflight_reasons_set'],
    ['resources_remaining', 'resources_cleared'],
    ['postmortem_incomplete', 'postmortem_recorded'],
  ] as const;
  for (const [gate, fact] of pairs) {
    const legacyClear = !failed.some((row) => row.gate === gate);
    const engineClear = facts[fact];
    if (legacyClear !== engineClear)
      return {
        field: 'release_gate',
        legacy: `${gate}:${legacyClear ? 'clear' : 'blocked'}`,
        engine: `${fact}:${engineClear ? 'clear' : 'blocked'}`,
      };
  }
  // Unsettled gaps and checklist rows have no T3 engine fact to compare.
  return null;
}

/** Compare only gates the old code actually decided for this item. */
export function shadowCompare(
  db: Db,
  itemId: string,
  now: string,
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
    const epicId = item.type === 'Release' ? item.epic_id : item.id;
    if (!epicId) return null;
    return compareReleaseGateFacts(
      releaseGates(db, opts.config, item),
      computeFacts(db, epicId, now, { config: opts.config }),
      !!db.sqlite
        .prepare(
          "SELECT 1 FROM items WHERE epic_id = ? AND archived_at IS NULL AND type NOT IN ('Epic', 'Release') LIMIT 1",
        )
        .get(epicId),
    );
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
