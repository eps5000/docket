/**
 * Human review items (BUILD_SPEC §5.5): the `humanReview` service.
 *
 * US3 (T091).
 * - Agents and the owner add items. While an item is `declared`, its author
 *   edits or removes it; the owner may also change agent-added items, but
 *   agents get `forbidden` on owner-added ones.
 * - Items in the current open packet (`ready`) are locked (`forbidden`).
 * - Items added while a packet is open stay `declared` and go into the next round.
 * - Re-declaring (spec resolution, B9): declaring the exact text of a
 *   `deferred` item on the same ticket re-declares that item (back to
 *   `declared`, its last decision kept) instead of adding a duplicate. This
 *   is how "a deferred item clears when the owner or an agent re-declares
 *   it and it later gets approved" (§5.6) happens.
 * - An item that was in an earlier packet round can be edited but not
 *   removed: removing it would delete that round's record (FR-054).
 *
 * DKT-60 (FR-106-FR-108; BUILD_SPEC §5.48; MCP_SPEC §5.17): review items stay put.
 * - An agent's remove or text edit is refused with `review_item_protected`
 *   when the item is its Release's accept item (`release_accept`), existed
 *   when its ticket moved to Ready (`set_at_ready`, from the
 *   `item.status_changed` events, so it holds for items declared before this
 *   rule), or was added by the owner (`owner_added`). Otherwise only its
 *   author may change it, matched by client and label (not the client alone).
 * - `move_to_check` files a pending `review_moves` row instead. The owner
 *   approves it (the item removed as the owner and the check added as a
 *   pending agent check, one undoable write), keeps it, or approves every
 *   listed pending move in a project at once. Never for the accept item.
 * - A Release has no automatic review item (DKT-146). An existing
 *   accept-or-defer item is marked `release_accept` by `ensureReleaseAccept`;
 *   only the owner can remove it, and startup does not bring it back.
 */
import {
  RELEASE_ACCEPT_TEXT,
  ToolError,
  type HrItemKind,
  type HumanReviewItem,
  type ReviewMoveRow,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { reviewChain, supersededReviewCopy } from './review-chain.js';
import type { HumanReviewService, ServiceDeps } from './contracts.js';
import { newId } from './ids.js';
import {
  addedBy,
  assertCallerRun,
  callerName,
  ms,
  requireItem,
  summaryOf,
  windowsOf,
  type ItemRow,
} from './model.js';
import type { InverseOp, WriteContext } from './write.js';
import { applyTransitions } from './workflow/transitions.js';
import { assertReviewDestinationHrCanRemove } from './review-transfer-guard.js';

export interface HrRow {
  id: string;
  item_id: string;
  position: number;
  text: string;
  state: 'declared' | 'ready' | 'approved' | 'deferred';
  added_by: string;
  last_decision: string | null;
  follow_up_item_id: string | null;
  move_proposal: string | null;
  /** DKT-60 FR-108: `release_accept` on a Release's accept item. */
  kind?: HrItemKind | null;
  must_pass_before_release: number;
  must_pass_reason: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface LastDecision {
  kind: 'approve' | 'changes' | 'defer';
  note: string | null;
  round: number;
  at: string;
  result_ref: string | null;
}

export function parseLastDecision(text: string | null): LastDecision | null {
  if (!text) return null;
  try {
    const last = JSON.parse(text) as Record<string, unknown>;
    return {
      kind: last.kind as LastDecision['kind'],
      note: (last.note as string | null | undefined) ?? null,
      round: Number(last.round ?? 0),
      at: String(last.at ?? ''),
      result_ref: (last.result_ref as string | null | undefined) ?? null,
    };
  } catch {
    return null;
  }
}

export function hrRows(db: Db, itemId: string): HrRow[] {
  return db.sqlite
    .prepare('SELECT * FROM hr_items WHERE item_id = ? ORDER BY position, id')
    .all(itemId) as HrRow[];
}

/** A human review item as agents and the owner see it (MCP_SPEC §4 HumanReviewItem). */
export function hrView(h: HrRow): HumanReviewItem {
  const proposal = h.move_proposal
    ? (JSON.parse(h.move_proposal) as {
        reason: string;
        destination_item_id: string;
        proposed_by: string;
      })
    : null;
  return {
    id: h.id,
    text: h.text,
    state: h.state,
    added_by: addedBy(h.added_by),
    added_by_client: h.added_by === 'owner' ? null : h.added_by.split(' · ')[0]!,
    locked: h.state === 'ready',
    version: h.version,
    last_decision: parseLastDecision(h.last_decision),
    follow_up_item_id: h.follow_up_item_id,
    must_pass_before_release: Boolean(h.must_pass_before_release),
    must_pass_reason: h.must_pass_reason,
    ...(proposal ? { move_proposal: proposal } : {}),
    ...(h.kind ? { kind: h.kind } : {}),
  };
}

export function hrList(db: Db, itemId: string): HumanReviewItem[] {
  const rows = hrRows(db, itemId);
  const moves = db.sqlite
    .prepare(
      `SELECT source_hr_item_id, source_item_id,
      destination_hr_item_id, destination_item_id, reason
    FROM review_item_transfers WHERE source_item_id = ? OR destination_item_id = ?`,
    )
    .all(itemId, itemId) as {
    source_hr_item_id: string;
    source_item_id: string;
    destination_hr_item_id: string;
    destination_item_id: string;
    reason: string;
  }[];
  return rows.map((h) => {
    const to = moves.find((move) => move.source_hr_item_id === h.id);
    const from = moves.filter((move) => move.destination_hr_item_id === h.id);
    const chain = to ? reviewChain(db, h.id) : null;
    const superseded = supersededReviewCopy(db, h);
    return {
      ...hrView(h),
      ...(chain?.lastMove
        ? {
            moved_to: {
              item_id: chain.leaf.item_id,
              hr_item_id: chain.leaf.id,
              reason: chain.lastMove.reason,
            },
          }
        : {}),
      ...(superseded
        ? {
            superseded: {
              current_home_id: superseded.currentHomeId,
              no_live_reason: superseded.noLiveReason,
            },
          }
        : {}),
      ...(from.length
        ? {
            moved_from: from.map((move) => ({
              item_id: move.source_item_id,
              hr_item_id: move.source_hr_item_id,
              reason: move.reason,
            })),
          }
        : {}),
    };
  });
}

const quote = (text: string) => `“${text.length > 60 ? `${text.slice(0, 59)}…` : text}”`;

function openForReview(item: ItemRow): void {
  if (item.status === 'done' || item.status === 'canceled') {
    throw new ToolError(
      'validation',
      `${item.id} is ${item.status}; human review can only be declared on open items. Reopen it first if it needs more work.`,
      { details: { status: item.status } },
    );
  }
}

function requireHr(w: WriteContext, itemId: string, hrId: string, expected?: number): HrRow {
  const row = w.get('hr_items', hrId) as HrRow | undefined;
  if (!row || row.item_id !== itemId) {
    throw new ToolError(
      'not_found',
      `No human review item ${hrId} on ${itemId}. Use an id from get_item.`,
    );
  }
  return w.checkVersion('hr_items', hrId, expected) as unknown as HrRow;
}

function lockedError(h: HrRow): ToolError {
  return new ToolError(
    'forbidden',
    `${h.id} is in the open packet and locked until the owner decides it. Declare a new item instead; it goes into the next round.`,
    { details: { state: h.state } },
  );
}

/** Approved and deferred items are decided; they aren't edited (only re-declared, by declaring their text). */
function decidedError(h: HrRow): ToolError {
  return new ToolError(
    'validation',
    `${h.id} is already ${h.state}; only declared items can be changed. Declare a new item if something else needs checking.`,
    { details: { state: h.state } },
  );
}

function hasHistory(w: WriteContext, hrId: string): boolean {
  return (
    w.db.sqlite.prepare('SELECT 1 FROM packet_items WHERE hr_item_id = ? LIMIT 1').get(hrId) !==
    undefined
  );
}

function historyError(h: HrRow): ToolError {
  return new ToolError(
    'validation',
    `${h.id} was in an earlier packet round, so removing it would erase that round's record. Edit its text instead.`,
  );
}

/**
 * Add items as `added_by` (or re-declare matching deferred ones). Returns
 * the IDs touched. Records one `human_review.declared` event.
 */
function addItems(
  w: WriteContext,
  item: ItemRow,
  texts: (string | { text: string; must_pass_reason: string })[],
  by: string,
): { ids: string[]; seq: number } {
  openForReview(item);
  const rows = hrRows(w.db, item.id);
  let position = rows.reduce((max, r) => Math.max(max, r.position), -1);
  const ops: InverseOp[] = [];
  const added: string[] = [];
  const redeclared: string[] = [];
  for (const raw of texts) {
    const text = (typeof raw === 'string' ? raw : raw.text).trim();
    const mustPassReason = typeof raw === 'string' ? null : raw.must_pass_reason.trim();
    const deferred = rows.find(
      (r) => r.state === 'deferred' && r.text.trim() === text && !redeclared.includes(r.id),
    );
    if (deferred) {
      const transfer = w.db.sqlite
        .prepare(
          'SELECT destination_item_id FROM review_item_transfers WHERE source_hr_item_id = ?',
        )
        .get(deferred.id) as { destination_item_id: string } | undefined;
      if (transfer && by !== 'owner')
        throw new ToolError(
          'review_item_protected',
          `${deferred.id} was moved by the owner to ${transfer.destination_item_id}. The agent cannot reopen it; ask the owner to add new review work if needed.`,
        );
      if (!transfer) {
        if (mustPassReason)
          throw new ToolError(
            'validation',
            `${deferred.id} was decided in an earlier round; declare a new Must pass item instead.`,
          );
        ops.push(w.update('hr_items', deferred.id, { state: 'declared' }));
        redeclared.push(deferred.id);
        continue;
      }
      // The owner's new request has the same words but a different identity.
    }
    const id = newId('hr', ms(w.now));
    position += 1;
    ops.push(
      w.insert('hr_items', {
        id,
        item_id: item.id,
        position,
        text,
        state: 'declared',
        added_by: by,
        must_pass_before_release: Boolean(mustPassReason),
        must_pass_reason: mustPassReason,
        version: 1,
      }),
    );
    added.push(id);
  }
  const who = by === 'owner' ? 'You' : by;
  const parts = [
    added.length > 0
      ? `declared ${added.length === 1 ? `human review ${quote((typeof texts[0] === 'string' ? texts[0] : texts[0]!.text).trim())}` : `${added.length} human review items`}`
      : null,
    redeclared.length > 0
      ? `re-declared ${redeclared.length} deferred item${redeclared.length === 1 ? '' : 's'}`
      : null,
  ].filter(Boolean);
  const seq = w.event({
    type: 'human_review.declared',
    summary: `${who} ${parts.join(' and ')} on ${item.id}`,
    item_id: item.id,
    project_key: item.project_key,
    data: { added, redeclared },
    inverse: ops,
  });
  return { ids: [...added, ...redeclared], seq };
}

function editText(w: WriteContext, item: ItemRow, h: HrRow, text: string, who: string): void {
  const inverse = w.update('hr_items', h.id, { text });
  w.event({
    type: 'human_review.updated',
    summary: `${who} edited human review ${quote(h.text)} on ${item.id}`,
    item_id: item.id,
    project_key: item.project_key,
    data: { hr_item_id: h.id, text: { old: h.text, new: text } },
    inverse: [inverse],
  });
}

export function removeItem(w: WriteContext, item: ItemRow, h: HrRow, who: string): number {
  assertReviewDestinationHrCanRemove(w.db, h.id);
  if (hasHistory(w, h.id)) throw historyError(h);
  // DKT-60 FR-107: a pending move of this item has nothing left to move; the card leaves.
  const ops: InverseOp[] = pendingMovesOf(w.db, h.id).map((m) =>
    w.update('review_moves', m.id, { state: 'kept', decided_at: w.now, hr_item_id: h.id }),
  );
  ops.push(w.remove('hr_items', h.id));
  return w.event({
    type: 'human_review.removed',
    summary: `${who} removed human review ${quote(h.text)} from ${item.id}`,
    item_id: item.id,
    project_key: item.project_key,
    data: { hr_item_id: h.id, text: h.text, ...(h.kind ? { kind: h.kind } : {}) },
    inverse: ops,
  });
}

// ---- Protection (DKT-60 FR-106) ----

export type ProtectedWhy = 'release_accept' | 'set_at_ready' | 'owner_added' | 'must_pass';

/**
 * Did `h`'s ticket move to Ready after `h` was declared (any Ready move, by
 * anyone)? Ordered by event sequence when the declaration has its event, so
 * two writes in the same millisecond still compare; by time otherwise (an
 * imported or seeded item).
 */
function readiedSinceDeclared(db: Db, h: HrRow): boolean {
  const declared = db.sqlite
    .prepare(
      `SELECT min(seq) AS seq FROM events WHERE item_id = ? AND type = 'human_review.declared'
         AND EXISTS (SELECT 1 FROM json_each(data, '$.added') WHERE value = ?)`,
    )
    .get(h.item_id, h.id) as { seq: number | null };
  const ready = `SELECT 1 FROM events WHERE item_id = ? AND type = 'item.status_changed'
      AND json_extract(data, '$.status.new') = 'ready'`;
  const row =
    declared.seq !== null
      ? db.sqlite.prepare(`${ready} AND seq > ? LIMIT 1`).get(h.item_id, declared.seq)
      : db.sqlite.prepare(`${ready} AND at >= ? LIMIT 1`).get(h.item_id, h.created_at);
  return row !== undefined;
}

/** Why an agent may not remove or reword `h`, or null when it may (subject to authorship). */
export function protectedWhy(db: Db, h: HrRow): ProtectedWhy | null {
  if (h.must_pass_before_release) return 'must_pass';
  if (h.kind === 'release_accept') return 'release_accept';
  if (h.added_by === 'owner') return 'owner_added';
  if (readiedSinceDeclared(db, h)) return 'set_at_ready';
  return null;
}

function protectedError(
  item: ItemRow,
  h: HrRow,
  why: ProtectedWhy,
  action: 'remove' | 'reword' | 'move',
): ToolError {
  const verb = action === 'reword' ? 'change' : action;
  const message =
    why === 'must_pass'
      ? `${h.id} on ${item.id} is marked Must pass before release, so an agent cannot ${verb}, reword or unmark it. Ask the owner to change the plan's mark.`
      : why === 'release_accept'
        ? `${h.id} on ${item.id} is the Release's accept-or-defer item, so only the owner can ${verb} it. Leave it for the owner to decide in this ticket's packet.`
        : `${h.id} on ${item.id} ${why === 'owner_added' ? 'was added by the owner' : 'was set when the ticket was readied'}, so only the owner can ${verb} it. To propose moving it, pass move_to_check with the agent check that replaces it.`;
  return new ToolError('review_item_protected', message, {
    details: {
      hr_item_id: h.id,
      why,
      ways_forward:
        why === 'must_pass' || why === 'release_accept'
          ? ['submit_packet', 'ask_owner']
          : ['move_to_check', 'ask_owner'],
    },
  });
}

// ---- Review moves (DKT-60 FR-107) ----

interface MoveRow {
  id: string;
  item_id: string;
  hr_item_id: string | null;
  step_text: string;
  check_text: string;
  reason: string;
  state: 'pending' | 'approved' | 'kept';
  requested_by: string;
  decided_at: string | null;
  check_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function pendingMovesOf(db: Db, hrId: string): MoveRow[] {
  return db.sqlite
    .prepare("SELECT * FROM review_moves WHERE hr_item_id = ? AND state = 'pending'")
    .all(hrId) as MoveRow[];
}

function moveView(
  m: MoveRow,
  item: Pick<ItemRow, 'project_key' | 'title'>,
  hr: { id: string; text: string } | null,
): ReviewMoveRow {
  return {
    id: m.id,
    project: item.project_key,
    item_id: m.item_id,
    item_title: item.title,
    hr_item_id: hr?.id ?? m.hr_item_id ?? '',
    step: hr?.text ?? m.step_text,
    check: m.check_text,
    reason: m.reason,
    state: m.state,
    requested_by: m.requested_by,
    requested_at: m.created_at,
    version: m.version,
  };
}

/**
 * The pending moves the owner's Needs you shows, oldest first: in live
 * projects, whose step still exists and can still be removed (declared).
 */
export function pendingReviewMoves(
  db: Db,
  scope: 'all' | string,
  itemIds?: readonly string[],
): ReviewMoveRow[] {
  if (itemIds?.length === 0) return [];
  const rows = db.sqlite
    .prepare(
      `SELECT m.*, i.project_key, i.title, h.text AS hr_text FROM review_moves m
       JOIN items i ON i.id = m.item_id
       JOIN projects p ON p.key = i.project_key AND p.deleted_at IS NULL
       JOIN hr_items h ON h.id = m.hr_item_id AND h.state = 'declared'
       WHERE m.state = 'pending' ${scope === 'all' ? '' : 'AND i.project_key = ?'}
       ${itemIds ? 'AND m.item_id IN (SELECT value FROM json_each(?))' : ''}
       ORDER BY m.created_at, m.id`,
    )
    .all(
      ...(scope === 'all' ? [] : [scope]),
      ...(itemIds ? [JSON.stringify(itemIds)] : []),
    ) as (MoveRow & {
    project_key: string;
    title: string;
    hr_text: string;
  })[];
  return rows.map((r) => moveView(r, r, { id: r.hr_item_id!, text: r.hr_text }));
}

/** File an agent's proposal to move `h` to an agent check (`update_human_review move_to_check`). */
function fileMove(
  w: WriteContext,
  item: ItemRow,
  h: HrRow,
  move: { check: string; reason: string },
): void {
  openForReview(item);
  if (h.state === 'ready') throw lockedError(h);
  if (h.state !== 'declared') throw decidedError(h);
  if (h.must_pass_before_release) throw protectedError(item, h, 'must_pass', 'move');
  if (hasHistory(w, h.id)) {
    throw new ToolError(
      'validation',
      `${h.id} was in an earlier packet round, so it stays on ${item.id} to keep that round's record. Submit it in the next packet instead.`,
    );
  }
  const pending = pendingMovesOf(w.db, h.id)[0];
  if (pending) {
    throw new ToolError(
      'conflict',
      `${h.id} already has a pending move (${pending.id}) waiting on the owner. Wait for their decision.`,
      { current: { move_id: pending.id, state: pending.state, check: pending.check_text } },
    );
  }
  const id = newId('rvm', ms(w.now));
  const who = callerName(w.db, w.actor);
  const check = move.check.trim();
  const inverse = w.insert('review_moves', {
    id,
    item_id: item.id,
    hr_item_id: h.id,
    step_text: h.text,
    check_text: check,
    reason: move.reason.trim(),
    state: 'pending',
    requested_by: who,
    version: 1,
  });
  w.event({
    type: 'review_move.filed',
    summary: `${who} asked the owner to move human review ${quote(h.text)} on ${item.id} to an agent check`,
    item_id: item.id,
    project_key: item.project_key,
    data: { move_id: id, hr_item_id: h.id, check, reason: move.reason.trim() },
    objects: [{ kind: 'review_move', id }],
    inverse: [inverse],
  });
}

function requireMove(w: WriteContext, moveId: string, expected?: number): MoveRow {
  if (!w.get('review_moves', moveId)) {
    throw new ToolError('not_found', `No review move ${moveId}. Reload Needs you.`);
  }
  return w.checkVersion('review_moves', moveId, expected) as unknown as MoveRow;
}

function settledError(m: MoveRow): ToolError {
  return new ToolError(
    'conflict',
    `That move was already ${m.state === 'approved' ? 'approved' : 'kept as review'}. Reload Needs you.`,
    { current: { move_id: m.id, state: m.state } },
  );
}

/**
 * Approve `m`, as the owner, in this write: the check is added as a pending
 * agent check, the move recorded as approved, then the item removed. The
 * events come in that order so undo (newest first) restores the item before
 * the move points at it again. Returns the check's ID.
 */
function approveMove(deps: ServiceDeps, w: WriteContext, m: MoveRow): string {
  const item = requireItem(w.db, m.item_id);
  const h = m.hr_item_id ? (w.get('hr_items', m.hr_item_id) as HrRow | undefined) : undefined;
  if (!h) {
    throw new ToolError(
      'conflict',
      `The review step “${m.step_text}” is no longer on ${item.id}. Keep as review to clear the card.`,
      { current: { move_id: m.id, state: m.state } },
    );
  }
  if (h.state === 'ready') throw lockedError(h);
  if (h.state !== 'declared') throw decidedError(h);
  if (h.must_pass_before_release) throw protectedError(item, h, 'must_pass', 'move');
  if (hasHistory(w, h.id)) throw historyError(h);
  const check = deps.services().checklist.ownerAddCheck(w, { id: item.id, text: m.check_text });
  const inverse = w.update('review_moves', m.id, {
    state: 'approved',
    decided_at: w.now,
    check_id: check.id,
    hr_item_id: h.id,
  });
  w.event({
    type: 'review_move.decided',
    summary: `You moved human review ${quote(h.text)} on ${item.id} to the agent check ${quote(m.check_text)}`,
    item_id: item.id,
    project_key: item.project_key,
    data: { move_id: m.id, decision: 'approve', hr_item_id: h.id, check_id: check.id },
    objects: [{ kind: 'review_move', id: m.id }],
    inverse: [inverse],
  });
  const seq = removeItem(w, item, h, 'You');
  if (deps.config.engineWrites.includes('build'))
    applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
  return check.id;
}

// ---- The Release accept item (DKT-60 FR-108) ----

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?:;,\s]+$/, '')
    .trim();

/** An item that already asks the owner to accept or defer: "Accept or defer …", "Owner accepts or defers …". */
const ACCEPT_OR_DEFER = /\baccepts?\b[^.]*?\bdefers?\b/i;

/** Did the owner remove this Release's accept item? Then Docket doesn't bring it back. */
function ownerRemovedAccept(db: Db, releaseId: string): boolean {
  return (
    db.sqlite
      .prepare(
        `SELECT 1 FROM events e WHERE e.item_id = ? AND e.type = 'human_review.removed'
           AND e.actor_kind = 'owner' AND json_extract(e.data, '$.kind') = 'release_accept'
           AND NOT EXISTS (SELECT 1 FROM events u WHERE json_extract(u.data, '$.undo_of') = e.mutation_id)
         LIMIT 1`,
      )
      .get(releaseId) !== undefined
  );
}

/**
 * Preserve protection for a Release's existing accept-or-defer item:
 * an existing item with the standard text is marked (the first by position),
 * or failing that the first that already asks the owner to accept or defer
 * (a Release's own wording, such as "Accept or defer the pilot Release after
 * DKT-9"), so a Release never carries two accept-or-defer items;
 * otherwise no review item is created. Nothing happens when it has one, or the owner
 * removed it. Returns what it did.
 */
export function ensureReleaseAccept(
  w: WriteContext,
  releaseId: string,
): 'had' | 'marked' | 'none' | 'owner_removed' {
  const rows = hrRows(w.db, releaseId);
  if (rows.some((r) => r.kind === 'release_accept')) return 'had';
  if (ownerRemovedAccept(w.db, releaseId)) return 'owner_removed';
  const item = requireItem(w.db, releaseId);
  const same =
    rows.find((r) => norm(r.text) === norm(RELEASE_ACCEPT_TEXT)) ??
    rows.find((r) => ACCEPT_OR_DEFER.test(r.text));
  if (same) {
    const inverse = w.update('hr_items', same.id, { kind: 'release_accept' });
    w.event({
      type: 'human_review.updated',
      summary: `Docket marked human review ${quote(same.text)} on ${item.id} as the Release's accept-or-defer item`,
      item_id: item.id,
      project_key: item.project_key,
      data: { hr_item_id: same.id, kind: 'release_accept' },
      inverse: [inverse],
    });
    return 'marked';
  }
  return 'none';
}

export function createHumanReviewService(deps: ServiceDeps): HumanReviewService {
  const windows = () => windowsOf(deps.config);
  const summary = (w: WriteContext, id: string) =>
    summaryOf({ db: w.db, windows: windows(), now: w.now }, id);

  return {
    declare(w, input) {
      assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      const { seq } = addItems(w, item, input.items, callerName(w.db, w.actor));
      if (deps.config.engineWrites.includes('build'))
        applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
      return hrList(w.db, item.id);
    },

    update(w, input) {
      assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      const h = requireHr(w, item.id, input.hr_item_id, input.expected_version);
      if (input.propose_later_work) {
        if (
          h.state !== 'deferred' ||
          h.follow_up_item_id ||
          w.db.sqlite
            .prepare('SELECT 1 FROM review_item_transfers WHERE source_hr_item_id = ?')
            .get(h.id)
        )
          throw new ToolError('validation', `${h.id} is not an earlier unplaced deferral.`);
        const target = requireItem(w.db, input.propose_later_work.destination_item_id);
        if (
          target.id === item.id ||
          target.project_key !== item.project_key ||
          target.type === 'Release' ||
          target.status === 'canceled' ||
          target.archived_at
        )
          throw new ToolError('validation', 'Choose an active ticket or epic in the same project.');
        const who = callerName(w.db, w.actor);
        const proposal = {
          reason: input.propose_later_work.reason.trim(),
          destination_item_id: target.id,
          proposed_by: who,
        };
        const inverse = w.update('hr_items', h.id, { move_proposal: JSON.stringify(proposal) });
        w.event({
          type: 'human_review.updated',
          summary: `${who} proposed moving ${h.id} to ${target.id}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { hr_item_id: h.id, destination_item_id: target.id, reason: proposal.reason },
          inverse: [inverse],
        });
        return hrList(w.db, item.id);
      }
      const action = input.move_to_check ? 'move' : input.remove ? 'remove' : 'reword';
      // DKT-60 FR-106, FR-107: the accept item never moves; anything else may be proposed.
      if (h.kind === 'release_accept') throw protectedError(item, h, 'release_accept', action);
      if (h.must_pass_before_release) throw protectedError(item, h, 'must_pass', action);
      if (input.move_to_check) {
        fileMove(w, item, h, input.move_to_check);
        return hrList(w.db, item.id);
      }
      const why = protectedWhy(w.db, h);
      if (why) throw protectedError(item, h, why, action);
      if (h.state === 'ready') throw lockedError(h);
      // DKT-60 FR-106: its author is the same client and label, not any session of that client.
      const who = callerName(w.db, w.actor);
      if (w.actor.kind === 'agent' && h.added_by !== who) {
        throw new ToolError(
          'forbidden',
          `${h.id} was declared by ${h.added_by}; only its author (the same client and label) or the owner can change it. To propose moving it, pass move_to_check.`,
          { details: { hr_item_id: h.id, author: h.added_by, ways_forward: ['move_to_check'] } },
        );
      }
      if (h.state !== 'declared') throw decidedError(h);
      if (input.remove) {
        const seq = removeItem(w, item, h, who);
        if (deps.config.engineWrites.includes('build'))
          applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
      } else editText(w, item, h, input.text!.trim(), who);
      return hrList(w.db, item.id);
    },

    ownerAdd(w, input) {
      const item = requireItem(w.db, input.id);
      const {
        ids: [id],
        seq,
      } = addItems(
        w,
        item,
        [
          input.must_pass_reason
            ? { text: input.text, must_pass_reason: input.must_pass_reason }
            : input.text,
        ],
        'owner',
      );
      if (deps.config.engineWrites.includes('build'))
        applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
      return hrView(w.require('hr_items', id!) as unknown as HrRow);
    },

    ownerUpdate(w, input) {
      const item = requireItem(w.db, input.id);
      const h = requireHr(w, item.id, input.hrId, input.expected_version);
      if (h.state === 'ready') throw lockedError(h);
      if (h.state !== 'declared') throw decidedError(h);
      if (input.must_pass_before_release !== undefined) {
        const reason = input.must_pass_before_release ? input.must_pass_reason!.trim() : null;
        const inverse = w.update('hr_items', h.id, {
          must_pass_before_release: input.must_pass_before_release,
          must_pass_reason: reason,
        });
        const closedMoves = input.must_pass_before_release ? pendingMovesOf(w.db, h.id) : [];
        const moveInverses = closedMoves.map((m) =>
          w.update('review_moves', m.id, { state: 'kept', decided_at: w.now }),
        );
        w.event({
          type: 'human_review.updated',
          summary: `You ${input.must_pass_before_release ? 'marked' : 'unmarked'} human review ${quote(h.text)} on ${item.id} ${input.must_pass_before_release ? 'Must pass before release' : 'as Must pass before release'}`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            hr_item_id: h.id,
            must_pass_before_release: input.must_pass_before_release,
            reason,
            closed_move_ids: closedMoves.map((m) => m.id),
          },
          inverse: [inverse, ...moveInverses],
        });
      } else editText(w, item, h, input.text!.trim(), 'You');
      return hrView(w.require('hr_items', h.id) as unknown as HrRow);
    },

    ownerRemove(w, input) {
      const item = requireItem(w.db, input.id);
      const h = requireHr(w, item.id, input.hrId, input.expected_version);
      if (h.state === 'ready') throw lockedError(h);
      if (h.state !== 'declared') throw decidedError(h);
      const seq = removeItem(w, item, h, 'You');
      if (deps.config.engineWrites.includes('build'))
        applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
    },

    decideMove(w, input) {
      const m = requireMove(w, input.moveId, input.expected_version);
      if (m.state !== 'pending') throw settledError(m);
      const item = requireItem(w.db, m.item_id);
      let checkId: string | null = null;
      if (input.decision === 'approve') {
        checkId = approveMove(deps, w, m);
      } else {
        const inverse = w.update('review_moves', m.id, { state: 'kept', decided_at: w.now });
        w.event({
          type: 'review_move.decided',
          summary: `You kept ${quote(m.step_text)} on ${item.id} as human review`,
          item_id: item.id,
          project_key: item.project_key,
          data: { move_id: m.id, decision: 'keep', hr_item_id: m.hr_item_id },
          objects: [{ kind: 'review_move', id: m.id }],
          inverse: [inverse],
        });
      }
      const after = w.require('review_moves', m.id) as unknown as MoveRow;
      return {
        move: moveView(after, item, m.hr_item_id ? { id: m.hr_item_id, text: m.step_text } : null),
        item: summary(w, item.id),
        check_id: checkId,
      };
    },

    approveAllMoves(w, input) {
      const approved: { move_id: string; item_id: string; check_id: string }[] = [];
      for (const moveId of [...new Set(input.move_ids)]) {
        const m = requireMove(w, moveId);
        const project = (requireItem(w.db, m.item_id) as ItemRow).project_key;
        if (project !== input.key) {
          throw new ToolError(
            'validation',
            `${moveId} is a move in ${project}, not ${input.key}. Reload Needs you.`,
            { details: { fields: { move_ids: `${moveId} is in ${project}` } } },
          );
        }
        // A card decided since the page loaded is already settled; approve the rest.
        if (m.state !== 'pending') continue;
        approved.push({ move_id: m.id, item_id: m.item_id, check_id: approveMove(deps, w, m) });
      }
      if (approved.length === 0) {
        throw new ToolError(
          'conflict',
          'Every one of those moves was already decided. Reload Needs you.',
        );
      }
      return { approved };
    },
  };
}
