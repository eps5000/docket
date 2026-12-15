import type { Db } from '../../db/client.js';

export interface ReviewWorkItem {
  id: string;
  text: string;
  state: 'declared' | 'ready' | 'approved' | 'deferred';
  follow_up_item_id: string | null;
  transfer_id: string | null;
  reviewed_at: string | null;
}

export interface ReviewWork {
  items: ReviewWorkItem[];
  /** Items the producer can actually include in submit_packet now. */
  eligible: ReviewWorkItem[];
  unplaced: ReviewWorkItem[];
  currentApprovals: ReviewWorkItem[];
  resolved: boolean;
  next: 'owner_packet' | 'producer_replace' | 'producer_packet' | 'owner_place' | null;
}

/** The single decision table for closing, packet selection and the next review action. */
export function reviewWork(
  items: ReviewWorkItem[],
  lastBuildAt: string | null,
  opts: { requiresBuild: boolean; packetOpen: boolean; packetOutdated: boolean },
): ReviewWork {
  const currentApprovals = items.filter(
    (item) =>
      item.state === 'approved' &&
      (!opts.requiresBuild ||
        (!!lastBuildAt && !!item.reviewed_at && item.reviewed_at >= lastBuildAt)),
  );
  const currentIds = new Set(currentApprovals.map((item) => item.id));
  const eligible = items.filter(
    (item) => item.state === 'declared' || (item.state === 'approved' && !currentIds.has(item.id)),
  );
  const unplaced = items.filter(
    (item) => item.state === 'deferred' && !item.transfer_id && !item.follow_up_item_id,
  );
  const resolved =
    items.length > 0 &&
    !opts.packetOpen &&
    (!opts.requiresBuild || !!lastBuildAt) &&
    items.every(
      (item) =>
        currentIds.has(item.id) ||
        (item.state === 'deferred' && (!!item.transfer_id || !!item.follow_up_item_id)),
    );
  const next = opts.packetOpen
    ? opts.packetOutdated
      ? 'producer_replace'
      : 'owner_packet'
    : eligible.length > 0
      ? 'producer_packet'
      : unplaced.length > 0
        ? 'owner_place'
        : null;
  return { items, eligible, unplaced, currentApprovals, resolved, next };
}

/** One item-scoped read; the pure table above is also used by fact snapshots. */
export function reviewWorkOf(
  db: Db,
  itemId: string,
  lastBuildAt: string | null,
  opts: { requiresBuild: boolean; packetOpen: boolean; packetOutdated: boolean },
): ReviewWork {
  const items = db.sqlite
    .prepare(
      `SELECT h.id, h.text, h.state, h.follow_up_item_id,
        p.created_at AS reviewed_at, t.id AS transfer_id
       FROM hr_items h
       LEFT JOIN packets p ON p.item_id = h.item_id
         AND p.round = json_extract(h.last_decision, '$.round')
       LEFT JOIN review_item_transfers t ON t.source_hr_item_id = h.id
       WHERE h.item_id = ? ORDER BY h.position, h.id`,
    )
    .all(itemId) as ReviewWorkItem[];
  return reviewWork(items, lastBuildAt, opts);
}
