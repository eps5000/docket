/**
 * Planning on the epic (DKT-151 T1, DKT-153; BUILD_SPEC §5.51; shared
 * epic-planning.ts has the rules in words).
 *
 * Storage, no migration: the request lives in the epic's `type_info`
 * (`planning_request: { by, at, note, picked_up_by, picked_up_at,
 * withdrawn_at }`). One request at a time: a new one replaces a withdrawn or
 * picked-up one, and Activity keeps the history.
 *
 * - `request` (the owner's browser only; an agent credential never reaches
 *   `/api`, and a script is `forbidden`): an Inbox or Planning epic with no
 *   lead and no request waiting. Inbox moves to Planning in the same write.
 *   Undoable: the event carries the inverse.
 * - `withdraw` (the owner's browser only): a request nobody picked up.
 * - `pickUp` (the claim path, runs.ts): a `claim_lead` on the epic marks a
 *   waiting request picked up by the claim's label.
 *
 * Docket starts, schedules or messages no agent here (constitution I).
 */
import {
  ToolError,
  type EpicPlanning,
  type EpicPlanningState,
  type EpicReadinessResult,
  type ItemSummary,
  type PlanningRequest,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { EpicPlanningService, ServiceDeps } from './contracts.js';
import { activeLead, requireItem, summaryOf, windowsOf, type ItemRow } from './model.js';
import { lastShapeChange } from './readiness.js';
import { typeInfoOf, type StoredPlanningRequest, type TypeInfo } from './ticket-types.js';
import type { InverseOp, WriteContext } from './write.js';

const PLANNABLE = new Set(['inbox', 'planning']);
const AT_LEAST_READY = ['ready', 'progress', 'review', 'done'];

/** The stored request, withdrawn or not; null when the epic never had one. */
function storedRequest(row: Pick<ItemRow, 'type_info'>): StoredPlanningRequest | null {
  return typeInfoOf(row.type_info ?? null)?.planning_request ?? null;
}

/** The request as agents and the page read it: null when there is none or it was withdrawn. */
export function planningRequestOf(
  row: Pick<ItemRow, 'type' | 'type_info'>,
): PlanningRequest | null {
  if (row.type !== 'Epic') return null;
  const stored = storedRequest(row);
  if (!stored || stored.withdrawn_at) return null;
  return {
    by: 'owner',
    at: stored.at,
    note: stored.note ?? null,
    picked_up_by: stored.picked_up_by ?? null,
    picked_up_at: stored.picked_up_at ?? null,
  };
}

/** A request that waits for a producer: not withdrawn and not picked up. */
const waiting = (r: StoredPlanningRequest | null): boolean =>
  !!r && !r.withdrawn_at && !r.picked_up_by;

/** The request, for coordinators, while its epic is still Inbox or Planning. */
export function openPlanningRequestOf(
  row: Pick<ItemRow, 'type' | 'type_info' | 'status' | 'archived_at'>,
): PlanningRequest | null {
  if (row.archived_at || !PLANNABLE.has(row.status)) return null;
  return planningRequestOf(row);
}

function writeRequest(w: WriteContext, item: ItemRow, request: StoredPlanningRequest): InverseOp {
  const info: TypeInfo = {
    ...(typeInfoOf(item.type_info ?? null) ?? {}),
    planning_request: request,
  };
  return w.update('items', item.id, { type_info: info });
}

/** The owner's browser only, as updater.ts: a script, an agent or an unknown way is refused. */
function assertOwnerBrowser(w: WriteContext, what: string): void {
  if (w.actor.kind !== 'owner' || w.actor.via?.via !== 'browser') {
    throw new ToolError(
      'forbidden',
      `Only the owner ${what}, with the button on the epic page. A script or an agent can not.`,
    );
  }
}

function requireEpic(w: WriteContext, id: string, expectedVersion: number): ItemRow {
  const item = requireItem(w.db, id);
  if (item.type !== 'Epic') {
    throw new ToolError('validation', `${item.id} is a ${item.type}; only an epic is planned.`, {
      details: { type: item.type },
    });
  }
  if (item.version !== expectedVersion) {
    throw new ToolError(
      'conflict',
      `${item.id} changed since you opened it (v${expectedVersion}, now v${item.version}). Reload and try again.`,
      { details: { expected_version: expectedVersion, version: item.version } },
    );
  }
  return item;
}

/**
 * The pickup, inside a `claim_lead` on an epic: a waiting request is marked
 * picked up by the claim's label. Returns whether it was.
 */
export function pickUpPlanningRequest(
  w: WriteContext,
  item: ItemRow,
  label: string | null,
): boolean {
  if (item.type !== 'Epic') return false;
  const current = requireItem(w.db, item.id);
  const stored = storedRequest(current);
  if (!stored || !waiting(stored)) return false;
  writeRequest(w, current, {
    ...stored,
    picked_up_by: label ?? w.actor.client ?? 'agent',
    picked_up_at: w.now,
  });
  return true;
}

/** The latest readiness result recorded on the epic, with the versions it checked. */
function latestReadiness(db: Db, epic: string): EpicReadinessResult | null {
  const last = db.sqlite
    .prepare(
      `SELECT note_event_seq, created_at FROM readiness_results
       WHERE note_item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epic) as { note_event_seq: number | null; created_at: string } | undefined;
  if (!last) return null;
  const rows = db.sqlite
    .prepare(
      `SELECT r.item_id, r.item_version, r.result, r.label, r.created_at, r.note_event_seq
       FROM readiness_results r
       WHERE r.note_item_id = ? AND ${last.note_event_seq === null ? 'r.note_event_seq IS NULL AND r.created_at = ?' : 'r.note_event_seq = ?'}
       ORDER BY CAST(substr(r.item_id, instr(r.item_id, '-') + 1) AS INTEGER)`,
    )
    .all(epic, last.note_event_seq ?? last.created_at) as {
    item_id: string;
    item_version: number;
    result: 'pass' | 'gaps';
    label: string;
    created_at: string;
    note_event_seq: number | null;
  }[];
  const first = rows[0];
  if (!first) return null;
  return {
    result: rows.some((r) => r.result === 'gaps') ? 'gaps' : 'pass',
    label: first.label,
    at: first.created_at,
    tickets: rows.map((r) => ({
      id: r.item_id,
      version: r.item_version,
      // The readiness gate's rule: nothing it reads changed after the result.
      current: (r.note_event_seq ?? 0) > lastShapeChange(db, r.item_id),
    })),
  };
}

/** `epic_planning` on an epic's item detail; undefined for any other item or a canceled epic. */
export function epicPlanningOf(db: Db, row: ItemRow): EpicPlanning | undefined {
  if (row.type !== 'Epic' || row.status === 'canceled') return undefined;
  const request = planningRequestOf(row);
  const plannable = PLANNABLE.has(row.status) && !row.archived_at;
  const lead = !!activeLead(db, row.id);
  const docs = (
    db.sqlite
      .prepare(`SELECT count(*) AS n FROM documents WHERE item_id = ? AND kind = 'planning'`)
      .get(row.id) as { n: number }
  ).n;
  const counts = db.sqlite
    .prepare(
      `SELECT count(*) AS total,
              coalesce(sum(CASE WHEN status IN (${AT_LEAST_READY.map(() => '?').join(', ')}) THEN 1 ELSE 0 END), 0) AS ready
       FROM items WHERE epic_id = ? AND archived_at IS NULL AND status <> 'canceled'`,
    )
    .get(...AT_LEAST_READY, row.id) as { total: number; ready: number };
  const waits = !!request && request.picked_up_by === null;
  const state: EpicPlanningState = !plannable
    ? 'planned'
    : waits && !lead
      ? 'requested'
      : lead || docs > 0 || !!request
        ? 'planning'
        : 'unplanned';
  return {
    state,
    request,
    can_request: plannable && !lead && !waits,
    readiness: latestReadiness(db, row.id),
    tickets: { ready: counts.ready, total: counts.total },
  };
}

/** Requests coordinators should see: epics still Inbox or Planning, waiting ones first. */
export function planningRequestedRows(
  db: Db,
  project: string,
): { id: string; title: string; request: PlanningRequest }[] {
  const rows = db.sqlite
    .prepare(
      `SELECT * FROM items WHERE project_key = ? AND type = 'Epic' AND archived_at IS NULL
         AND status IN ('inbox', 'planning')
         AND json_extract(type_info, '$.planning_request') IS NOT NULL
         AND json_extract(type_info, '$.planning_request.withdrawn_at') IS NULL`,
    )
    .all(project) as ItemRow[];
  return rows
    .map((row) => ({ row, request: planningRequestOf(row)! }))
    .filter((x) => x.request)
    .sort(
      (a, b) =>
        Number(a.request.picked_up_by !== null) - Number(b.request.picked_up_by !== null) ||
        a.row.priority - b.row.priority ||
        a.request.at.localeCompare(b.request.at),
    )
    .map(({ row, request }) => ({ id: row.id, title: row.title, request }));
}

export function createEpicPlanningService(deps: ServiceDeps): EpicPlanningService {
  const summary = (w: WriteContext, id: string): ItemSummary =>
    summaryOf({ db: w.db, windows: windowsOf(deps.config), now: w.now }, id);

  return {
    request(w, input) {
      assertOwnerBrowser(w, 'starts planning');
      const item = requireEpic(w, input.id, input.expected_version);
      if (item.archived_at || !PLANNABLE.has(item.status)) {
        throw new ToolError(
          'validation',
          `${item.id} is ${item.status}${item.archived_at ? ' and archived' : ''}; planning is requested for an Inbox or Planning epic.`,
          { details: { status: item.status, allowed: ['inbox', 'planning'] } },
        );
      }
      const lead = activeLead(w.db, item.id);
      if (lead) {
        throw new ToolError(
          'conflict',
          `${item.id} already has a lead (${lead.label ?? lead.client}); it is being planned.`,
          { details: { run_id: lead.id, label: lead.label } },
        );
      }
      if (waiting(storedRequest(item))) {
        throw new ToolError(
          'conflict',
          `Planning ${item.id} is already requested and waits for a producer. Withdraw it first.`,
        );
      }
      const note = input.note?.trim() ? input.note.trim() : null;
      const move = item.status === 'inbox';
      // Each event carries the inverse of its own change, so undo reverses both.
      if (move) {
        w.event({
          type: 'item.status_changed',
          summary: `${item.id} moved from inbox to planning: you started planning`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'inbox', new: 'planning' } },
          inverse: [w.update('items', item.id, { status: 'planning' })],
        });
      }
      const inverse = writeRequest(w, item, {
        by: 'owner',
        at: w.now,
        note,
        picked_up_by: null,
        picked_up_at: null,
        withdrawn_at: null,
      });
      w.event({
        type: 'epic.planning_requested',
        summary: `You started planning ${item.id}: waiting for a producer${note ? ` (note: ${note})` : ''}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { note, ...(move ? { status: { old: 'inbox', new: 'planning' } } : {}) },
        inverse: [inverse],
      });
      return summary(w, item.id);
    },

    withdraw(w, input) {
      assertOwnerBrowser(w, 'withdraws a planning request');
      const item = requireEpic(w, input.id, input.expected_version);
      const stored = storedRequest(item);
      if (!stored || !waiting(stored)) {
        throw new ToolError(
          'conflict',
          stored?.picked_up_by && !stored.withdrawn_at
            ? `${stored.picked_up_by} already picked up planning ${item.id}. Hand the epic off from its page instead.`
            : `${item.id} has no planning request waiting.`,
        );
      }
      const inverse = writeRequest(w, item, { ...stored, withdrawn_at: w.now });
      w.event({
        type: 'epic.planning_request_withdrawn',
        summary: `You withdrew the planning request on ${item.id}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { requested_at: stored.at },
        inverse: [inverse],
      });
      return summary(w, item.id);
    },
  };
}
