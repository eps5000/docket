/**
 * DKT-701: the cloud boxes that workers left behind, from Docket's own record, and the owner's
 * "This box is gone". Only this Docket's boxes (DKT-750, by DKT-789's ownBox): another instance's
 * box is never shown and never changed. The words are the page's (`web/src/routes/agents/leftBoxes.ts`).
 * DKT-793: another instance's boxes are only named (`otherBoxes`), never counted or changed.
 */
import { BOX_INSTANCE, ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { ownBox } from './box-instance.js';
import { dispatchesService } from './dispatches.js';
import { boxWork } from './views.js';
import type { WriteContext } from './write.js';

/**
 * The decision core's notices (`NOTICE_TEXT` in box-state.mjs), which the runner puts first in a
 * parked report's reason. Each means that the runner keeps the box (a test compares the two).
 */
export const BOX_NOTICES = {
  kept: 'Box kept: work may not be on origin',
  cant_delete: 'Box cannot be deleted after one hour',
  cant_list: 'Box listing unreadable for more than one hour',
  record_unknown: 'Box record not understood; box and slot kept',
} as const;
type Notice = keyof typeof BOX_NOTICES;
/** A normal park needs some minutes for its push turn and the delete. */
const PARKED_GRACE_MS = 15 * 60_000;

const LEFT_SQL = `
  SELECT d.id, d.item_id, i.title, d.project_key,
         CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END AS epic,
         d.state, d.ended_at, d.updated_at, d.reason, d.run_id, d.requested_by, d.box_name,
         d.box_finding, r.parked_at,
         json_extract(b.resolved_settings_json,'$.auto_delete_min') AS auto_delete_min,
         coalesce(b.provider, json_extract(m.config_json, '$.provider')) AS provider,
         coalesce(b.hourly_price_usd, m.hourly_price_usd) AS price,
         CASE WHEN b.provider IS NULL OR b.provider = json_extract(m.config_json, '$.provider')
              THEN m.name END AS provider_name
  FROM dispatches d JOIN items i ON i.id = d.item_id
  LEFT JOIN worker_boxes b ON b.dispatch_id = d.id AND b.ended_at IS NULL
  LEFT JOIN worker_machines m ON m.id = d.machine_id
  LEFT JOIN runs r ON r.id = d.run_id
  WHERE d.box_name IS NOT NULL AND coalesce(d.box_state, '') <> 'deleted'
    AND d.state IN ('ended','lost','parked') AND docket_own_box(d.box_name, d.id)
    AND (? IS NULL OR d.project_key = ?)
  ORDER BY coalesce(d.ended_at, r.parked_at, d.updated_at), d.id`;
type LeftRow = {
  id: string;
  item_id: string;
  title: string;
  project_key: string;
  epic: string | null;
  state: 'ended' | 'lost' | 'parked';
  ended_at: string | null;
  updated_at: string | null;
  reason: string | null;
  run_id: string | null;
  requested_by: string;
  box_name: string;
  box_finding: 'work_not_on_origin' | 'work_unreadable' | 'delete_failed' | null;
  parked_at: string | null;
  provider: string | null;
  price: number | null;
  auto_delete_min: number | 'never' | null;
  provider_name: string | null;
};

function deleteAt(since: string, minutes: LeftRow['auto_delete_min']) {
  if (typeof minutes !== 'number') return null;
  const date = new Date(Date.parse(since) + minutes * 60000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const noticeOf = (reason: string | null): Notice | null =>
  (Object.keys(BOX_NOTICES) as Notice[]).find((key) => reason?.startsWith(BOX_NOTICES[key])) ??
  null;

/** A parked worker's box is left behind once its runner said it keeps it, or 15 minutes on. */
export const parkedLeft = (reason: string | null, since: string, now: string) =>
  !!noticeOf(reason) || Date.parse(now) - Date.parse(since) >= PARKED_GRACE_MS;

/**
 * Each box whose worker ended, was lost or is parked and that isn't reported deleted. A parked
 * worker's box shows after 15 minutes, or at once when the runner said it keeps it. Nothing here
 * reads a runner's answer, so the lines show while the runner is off.
 */
export function leftBoxes(db: Db, now: string, project?: string) {
  const rows = db.sqlite.prepare(LEFT_SQL).all(project ?? null, project ?? null) as LeftRow[];
  return rows.flatMap((row) => {
    const notice = row.state === 'parked' ? noticeOf(row.reason) : null;
    const since = (row.state === 'parked' ? row.parked_at : row.ended_at) ?? row.updated_at ?? now;
    if (row.state === 'parked' && !parkedLeft(row.reason, since, now)) return [];
    return [
      {
        dispatch_id: row.id,
        item_id: row.item_id,
        title: row.title,
        project: row.project_key,
        epic: row.epic,
        state: row.state,
        since,
        work: boxWork(db, row),
        box_name: row.box_name,
        provider: row.provider,
        provider_name: row.provider_name,
        hourly_price_usd: row.price,
        provider_delete_at: deleteAt(since, row.auto_delete_min),
        finding: row.box_finding,
        notice,
      },
    ];
  });
}

/**
 * DKT-793: the boxes that this Docket can't own (DKT-789's rule) and that aren't reported deleted,
 * of a worker that ended, was lost or is parked, at once: no runner here deletes them. Another
 * instance's, such as production's in docket-dev after a restage, or a restored production's own
 * from before the restore without its instance-id; or named before instances. Read only: they hold
 * no slot, cost or cap, and nothing here changes them.
 */
const OTHER_SQL = `
  SELECT d.id AS dispatch_id, d.item_id, i.title, d.project_key AS project, d.state,
         coalesce(d.ended_at, r.parked_at, d.updated_at) AS since, d.box_name,
         coalesce(b.provider, json_extract(m.config_json, '$.provider')) AS provider,
         CASE WHEN b.provider IS NULL OR b.provider = json_extract(m.config_json, '$.provider')
              THEN m.name END AS provider_name,
         coalesce(b.hourly_price_usd, m.hourly_price_usd) AS hourly_price_usd
  FROM dispatches d JOIN items i ON i.id = d.item_id
  LEFT JOIN worker_boxes b ON b.dispatch_id = d.id AND b.ended_at IS NULL
  LEFT JOIN worker_machines m ON m.id = d.machine_id
  LEFT JOIN runs r ON r.id = d.run_id
  WHERE d.box_name IS NOT NULL AND coalesce(d.box_state, '') <> 'deleted'
    AND d.state IN ('ended','lost','parked') AND NOT docket_own_box(d.box_name, d.id)
    AND (? IS NULL OR d.project_key = ?)
  ORDER BY since, d.id`;
type OtherRow = {
  dispatch_id: string;
  item_id: string;
  title: string;
  project: string;
  state: 'ended' | 'lost' | 'parked';
  since: string;
  box_name: string;
  provider: string | null;
  provider_name: string | null;
  hourly_price_usd: number | null;
};

export function otherBoxes(db: Db, project?: string) {
  const rows = db.sqlite.prepare(OTHER_SQL).all(project ?? null, project ?? null) as OtherRow[];
  return rows.map((row) => {
    // `docket-<instance>-…` (DKT-750); a name from before instances carries none.
    const instance = row.box_name.slice(7, 15);
    return {
      ...row,
      instance: BOX_INSTANCE.test(instance) && row.box_name[15] === '-' ? instance : null,
    };
  });
}

/**
 * The owner's "This box is gone": DKT-527's own function, without a lease, so that box state,
 * slot, hours and cost, the finding and the register entry clear in one write. Docket can't check
 * the provider; the page's confirm says so. Refused while the dispatch still works.
 */
export function ownerBoxGone(w: WriteContext, id: string, instance: string) {
  const row = w.db.sqlite
    .prepare(
      `SELECT d.item_id, d.state, d.box_name, d.box_state,
              coalesce(b.provider, json_extract(m.config_json, '$.provider')) AS provider
       FROM dispatches d LEFT JOIN worker_boxes b ON b.dispatch_id = d.id AND b.ended_at IS NULL
       LEFT JOIN worker_machines m ON m.id = d.machine_id WHERE d.id = ?`,
    )
    .get(id) as
    | {
        item_id: string;
        state: string;
        box_name: string | null;
        box_state: string | null;
        provider: string | null;
      }
    | undefined;
  if (!row) throw new ToolError('not_found', 'No dispatch has that ID.');
  if (!row.box_name || !row.provider)
    throw new ToolError('conflict', `${row.item_id}'s worker has no cloud box to clear.`);
  if (!ownBox(row.box_name, id, instance))
    throw new ToolError(
      'conflict',
      'This box belongs to another Docket, which this one never changes.',
    );
  const answer = { dispatch_id: id, box_state: 'deleted' as const };
  if (row.box_state === 'deleted') return answer;
  if (!['ended', 'lost'].includes(row.state))
    throw new ToolError(
      'conflict',
      `${row.item_id}'s worker still holds this box. Clear it only once its worker has ended.`,
    );
  dispatchesService.boxGone(
    w,
    { dispatch_id: id, box_name: row.box_name, provider: row.provider, observed_at: w.now },
    instance,
    'The owner said the box is gone',
  );
  return answer;
}
