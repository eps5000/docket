/**
 * DKT-365 (DKT-359 FR-001 to FR-003): a shaper's per-phase estimate, the Ready
 * gate for new Implementation and Bug tickets, and the baseline kept at the
 * first Ready. BUILD_SPEC "Estimates" holds the rules.
 */
import {
  ESTIMATE_LIMITS,
  ESTIMATE_PHASES,
  ToolError,
  type Estimate,
  type EstimateHours,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { ItemRow } from './model.js';

/** The ticket types the gate applies to. */
export const ESTIMATED_TYPES: ReadonlySet<string> = new Set(['Implementation', 'Bug']);

type EstimateRow = Pick<ItemRow, 'id' | 'type'> & {
  estimate?: unknown;
  estimate_set_by?: string | null;
  estimate_set_at?: string | null;
  estimate_baseline?: unknown;
  estimate_gate?: number | boolean;
};

/** Refuse hours outside 0-40 or off the quarter-hour steps, naming the rule. */
export function checkEstimate(value: EstimateHours): EstimateHours {
  const bad = ESTIMATE_PHASES.filter((phase) => {
    const hours = value[phase];
    return (
      !Number.isFinite(hours) ||
      hours < 0 ||
      hours > ESTIMATE_LIMITS.max_hours ||
      !Number.isInteger(hours / ESTIMATE_LIMITS.step)
    );
  });
  if (bad.length === 0) return { build: value.build, review: value.review, land: value.land };
  throw new ToolError(
    'validation',
    `Give each estimate phase 0-${ESTIMATE_LIMITS.max_hours} hours in ${ESTIMATE_LIMITS.step} steps.`,
    {
      details: {
        fields: Object.fromEntries(bad.map((phase) => [`estimate.${phase}`, '0-40 in 0.25 steps'])),
      },
    },
  );
}

export function hoursOf(raw: unknown): EstimateHours | null {
  if (raw === null || raw === undefined) return null;
  const value = (typeof raw === 'string' ? JSON.parse(raw) : raw) as EstimateHours;
  return { build: value.build, review: value.review, land: value.land };
}

/** The read view, or undefined when no estimate was ever set. */
export function estimateView(row: EstimateRow): Estimate | undefined {
  const current = hoursOf(row.estimate);
  if (!current) return undefined;
  return {
    ...current,
    set_by: row.estimate_set_by ?? null,
    set_at: row.estimate_set_at ?? null,
    baseline: hoursOf(row.estimate_baseline),
  };
}

/** Whether Ready would refuse this ticket for a missing estimate. */
export function estimateMissing(row: EstimateRow): boolean {
  return ESTIMATED_TYPES.has(row.type) && !!row.estimate_gate && hoursOf(row.estimate) === null;
}

/** The workflow fact: an Inbox or Planning ticket whose Ready the gate would refuse. */
export function estimateBlocksReady(row: EstimateRow & { status: string }): boolean {
  return (row.status === 'inbox' || row.status === 'planning') && estimateMissing(row);
}

function refusal(subject: string, ids: readonly string[]): ToolError {
  return new ToolError(
    'validation',
    `${subject}Set estimate {build, review, land} in hours on ${ids.join(', ')} with update_item, then move to Ready.`,
    { details: { reason: 'estimate_missing', tickets: [...ids] } },
  );
}

/** FR-002: the first Ready of a gated Implementation or Bug ticket needs an estimate. */
export function assertEstimated(row: EstimateRow): void {
  if (estimateMissing(row)) throw refusal('', [row.id]);
}

/** The epic's Inbox and Planning tickets that Ready would refuse for a missing estimate. */
export function unestimatedTickets(db: Db, epicId: string): string[] {
  const rows = db.sqlite
    .prepare(
      `SELECT id, type, estimate, estimate_gate FROM items
       WHERE epic_id = ? AND archived_at IS NULL AND status IN ('inbox', 'planning')
         AND estimate_gate = 1 AND estimate IS NULL ORDER BY id`,
    )
    .all(epicId) as EstimateRow[];
  return rows.filter(estimateMissing).map((row) => row.id);
}

/** An epic's Ready moves its tickets to Ready, so it names the unestimated ones first. */
export function assertEpicTicketsEstimated(db: Db, epicId: string): void {
  const ids = unestimatedTickets(db, epicId);
  if (ids.length) throw refusal(`${epicId} moves its tickets to Ready. `, ids);
}

/** FR-003: the fields that keep the estimate in force at the first Ready. */
export function baselineFields(row: EstimateRow): { estimate_baseline?: string } {
  if (row.estimate_baseline !== null && row.estimate_baseline !== undefined) return {};
  const current = hoursOf(row.estimate);
  return current ? { estimate_baseline: JSON.stringify(current) } : {};
}
