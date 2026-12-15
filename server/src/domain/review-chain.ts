import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';

type ReviewNode = { id: string; item_id: string; state: string };
type Transfer = {
  source_hr_item_id: string;
  destination_hr_item_id: string;
  destination_item_id: string;
  reason: string;
};

export type ReviewChain = {
  nodes: ReviewNode[];
  lastMove: Transfer | null;
  /** The deferred item whose current destination is the leaf. */
  leafSource: ReviewNode | null;
  leaf: ReviewNode;
};

/** Follow stored review-item identities, not matching text or ticket titles. */
export function reviewChain(db: Db, hrId: string): ReviewChain {
  const node = db.sqlite.prepare('SELECT id, item_id, state FROM hr_items WHERE id = ?');
  const transfer = db.sqlite.prepare(
    `SELECT source_hr_item_id, destination_hr_item_id, destination_item_id, reason
     FROM review_item_transfers WHERE source_hr_item_id = ?`,
  );
  const first = node.get(hrId) as ReviewNode | undefined;
  if (!first)
    throw new ToolError('not_found', `Review item ${hrId} no longer exists. Reload the page.`);
  const nodes = [first];
  const visited = new Set([hrId]);
  let lastMove: Transfer | null = null;
  for (;;) {
    const next = transfer.get(nodes.at(-1)!.id) as Transfer | undefined;
    if (!next) break;
    if (visited.has(next.destination_hr_item_id))
      throw new ToolError(
        'conflict',
        `The move chain from ${hrId} loops at ${next.destination_hr_item_id}. Reload the page and ask for the review link to be repaired.`,
      );
    const destination = node.get(next.destination_hr_item_id) as ReviewNode | undefined;
    if (!destination || destination.item_id !== next.destination_item_id)
      throw new ToolError(
        'conflict',
        `The move chain from ${hrId} has no review copy at ${next.destination_item_id}. Reload the page and ask for the review link to be repaired.`,
      );
    visited.add(destination.id);
    nodes.push(destination);
    lastMove = next;
  }
  return {
    nodes,
    lastMove,
    leafSource: nodes.length > 1 ? nodes.at(-2)! : null,
    leaf: nodes.at(-1)!,
  };
}

/** A generated copy is superseded only when its original transfer no longer points to it. */
export function supersededReviewCopy(
  db: Db,
  h: ReviewNode,
): { currentHomeId: string | null; noLiveReason: string | null } | null {
  if (h.state !== 'deferred') return null;
  const created = db.sqlite.prepare('SELECT from_review FROM items WHERE id = ?').get(h.item_id) as
    { from_review: string | null } | undefined;
  let origin: string | null = null;
  if (created?.from_review) {
    try {
      const carried = db.sqlite
        .prepare('SELECT id FROM hr_items WHERE item_id = ? ORDER BY position, id LIMIT 1')
        .get(h.item_id) as { id: string } | undefined;
      if (carried?.id === h.id)
        origin = (JSON.parse(created.from_review) as { hr_item_id?: string }).hr_item_id ?? null;
    } catch {
      // Older rows may not have a parseable origin; the declaration event remains authoritative.
    }
  }
  if (!origin) {
    const declaration = db.sqlite
      .prepare(
        `SELECT json_extract(data, '$.from_review') AS source_id FROM events
         WHERE item_id = ? AND type = 'human_review.declared'
           AND json_extract(data, '$.hr_item_id') = ?
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(h.item_id, h.id) as { source_id: string | null } | undefined;
    origin = declaration?.source_id ?? null;
  }
  if (!origin) return null;
  const current = db.sqlite
    .prepare('SELECT destination_hr_item_id FROM review_item_transfers WHERE source_hr_item_id = ?')
    .get(origin) as { destination_hr_item_id: string } | undefined;
  if (!current || current.destination_hr_item_id === h.id) return null;
  try {
    const chain = reviewChain(db, origin);
    if (chain.leaf.state === 'declared' || chain.leaf.state === 'ready')
      return { currentHomeId: chain.leaf.item_id, noLiveReason: null };
    if (chain.leaf.state === 'approved')
      return { currentHomeId: null, noLiveReason: `Verified at ${chain.leaf.item_id}.` };
    return {
      currentHomeId: null,
      noLiveReason: `No current review copy is linked from ${origin}.`,
    };
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    return {
      currentHomeId: null,
      noLiveReason: `The current review home cannot be found. Reload and ask for the link to be repaired.`,
    };
  }
}
