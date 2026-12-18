/**
 * The owner's packet decisions and deferred follow-ups (BUILD_SPEC §5.6): the `reviewDecisions` service.
 *
 * US3 (T093). One atomic call per packet, always by the owner, with a
 * verdict for every `ready` item in it:
 * - approve → `approved`; it carries forward to later rounds.
 * - changes (note required) → back to `declared` with the note, and either
 *   a work step on the ticket (`from_review`, added by the owner, so an
 *   agent's plan keeps it) or a Bug in Ready with the ticket's project,
 *   epic and priority, titled with the note (≤ 70 characters), linked by
 *   `relates`.
 * - approve with a note (owner decision 35): the note is stored on the
 *   verdict and posted as an owner note ("Approved with a note: …") for
 *   the item's agent. With `keep=epic` (the item needs an epic) or
 *   `keep=project`, it also becomes an owner decision in that scope (title
 *   from the note, ≤ 120 characters cut at a word; rationale "From your
 *   review of <ITEM>, round <n>: <finding>"), so agents on future tickets
 *   get it through get_context and get_item. Same transaction: undo reverts
 *   it with the rest.
 * - defer (note optional) → `deferred`; with `follow=ticket`, a Task in
 *   Inbox titled "Verify: …" (the text ≤ 60 characters) carrying a
 *   `declared` copy of the item, linked by `relates`.
 * - Outcome: any changes → In progress. Otherwise Done (closed by the
 *   owner), except that the Done gate still holds: if items declared after
 *   the packet are undecided, or an epic still has open children, the item
 *   goes back to In progress instead (the prototype's "still to come").
 *
 * Every row change returns its inverse, and each event stores the inverses
 * of the changes made since the previous event, so the owner's Undo reverts
 * everything: statuses, steps, Bugs and follow-ups.
 */
import {
  LIMITS,
  RELEASE_GATE_LABELS,
  TEXT_LIMITS,
  ToolError,
  type ItemSummary,
  type ReviewKeep,
} from '@docket/shared';
import type { ReviewDecisionsService, ServiceDeps } from './contracts.js';
import type { Db } from '../db/client.js';
import { createArchiveService } from './archive.js';
import { hrRows, parseLastDecision, removeItem, type HrRow } from './human-review.js';
import { reviewChain, supersededReviewCopy } from './review-chain.js';
import { allocateItemId, newId } from './ids.js';
import {
  BlockIndex,
  activeLead,
  currentSteps,
  ms,
  planVersion,
  requireItem,
  summaryOf,
  windowsOf,
  type ItemRow,
} from './model.js';
import { epicCommitCount, openPacketOf } from './packets.js';
import { linkedCodePacketAwaitsMerge } from './review-merge.js';
import { designHold } from './design-review.js';
import { openPartialExit } from './exit-reports.js';
import { onItemClosed } from './shared-changes.js';
import { closeEpicWithRelease, gatedEpicOf, releaseGates, releaseTicketOf } from './release.js';
import { applyTransitions, engineWrites } from './workflow/transitions.js';
import { ownerManualStatusMove } from './workflow/transitions.js';
import type { EventInput, InverseOp, WriteContext } from './write.js';
import { ESTIMATED_TYPES } from './estimate.js';
import { fullAcceptedCommit } from './workflow/promotion-eligibility.js';
import { endChildrenForParent } from './run-children.js';
import { productionUpdateMode } from './workflow-switches.js';
import { lastBuildClose } from './workflow/last-build-close.js';
import { reviewWorkOf } from './workflow/review-work.js';
import { decideFailedChecks, hasSubmittedFailedCheckProposals } from './packet-check-waivers.js';
import { end as endDiscussion } from './questions/discuss.js';

const BUG_TITLE_MAX = 70;
const VERIFY_TEXT_MAX = 60;
/** The owner note an approval's note posts (owner decision 35). */
export const APPROVED_NOTE_PREFIX = 'Approved with a note: ';

/** `text` cut to `max` characters, the last one an ellipsis when cut. */
export function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

export const bugTitle = (note: string) => truncate(note, BUG_TITLE_MAX);

/**
 * A kept note's decision title (owner decision 35): the note on one line,
 * at most `LIMITS.decision_title` (120) characters, cut at a word boundary
 * with an ellipsis when it's longer.
 */
export function noteTitle(note: string, max: number = LIMITS.decision_title): string {
  const flat = note.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const room = flat.slice(0, max - 1);
  const cut = room.lastIndexOf(' ');
  return `${(cut > 0 ? room.slice(0, cut) : room).replace(/[\s.,;:!?-]+$/, '')}…`;
}

/** `text` at most `max` characters, keeping its line breaks; an ellipsis when cut. */
const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
export const verifyTitle = (text: string) => `Verify: ${truncate(text, VERIFY_TEXT_MAX)}`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The only safe automatic cancel is the still-untouched ticket this move created. */
function untouchedCreatedReviewHome(
  db: Db,
  itemId: string,
  hrId: string,
  sourceItemId: string,
  sourceHrId: string,
): boolean {
  const item = db.sqlite
    .prepare('SELECT status, version, archived_at, from_review FROM items WHERE id = ?')
    .get(itemId) as
    | { status: string; version: number; archived_at: string | null; from_review: string | null }
    | undefined;
  if (!item || item.status !== 'inbox' || item.archived_at) return false;
  try {
    const origin = JSON.parse(item.from_review ?? '') as { item_id?: string; hr_item_id?: string };
    if (origin.item_id !== sourceItemId || origin.hr_item_id !== sourceHrId) return false;
  } catch {
    return false;
  }
  const events = db.sqlite
    .prepare(
      `SELECT type, summary, mutation_id, inverse,
              json_extract(data, '$.undo_of') AS undo_of
       FROM events WHERE item_id = ? ORDER BY seq`,
    )
    .all(itemId) as {
    type: string;
    summary: string;
    mutation_id: string;
    inverse: string | null;
    undo_of: string | null;
  }[];
  if (events[0]?.type !== 'item.created' || events[1]?.type !== 'link.added') return false;
  // Undo keeps both the original events and their "Undid:" counterparts. A fully
  // reversed edit is no longer a touch; version increases twice for each item update.
  const later = events.slice(2);
  const originalIds = new Set(later.filter((e) => !e.undo_of).map((e) => e.mutation_id));
  let expectedVersion = 1;
  for (const mutationId of originalIds) {
    const originals = later.filter((e) => e.mutation_id === mutationId);
    const reversals = later.filter((e) => e.undo_of === mutationId);
    const signatures = originals.map((e) => `${e.type}\0${e.summary}`).sort();
    const undone = reversals.map((e) => `${e.type}\0${e.summary.replace(/^Undid: /, '')}`).sort();
    if (signatures.length !== undone.length || signatures.some((sig, i) => sig !== undone[i]))
      return false;
    try {
      for (const event of originals) {
        const inverses = JSON.parse(event.inverse ?? '[]') as InverseOp[];
        expectedVersion +=
          2 *
          inverses.filter((op) => op.op === 'update' && op.table === 'items' && op.id === itemId)
            .length;
      }
    } catch {
      return false;
    }
  }
  if (later.some((e) => e.undo_of && !originalIds.has(e.undo_of))) return false;
  if (item.version !== expectedVersion) return false;
  const reviews = db.sqlite.prepare('SELECT id FROM hr_items WHERE item_id = ?').all(itemId) as {
    id: string;
  }[];
  if (reviews.length !== 1 || reviews[0]?.id !== hrId) return false;
  const links = db.sqlite
    .prepare('SELECT from_id, to_id, type FROM links WHERE from_id = ? OR to_id = ?')
    .all(itemId, itemId) as { from_id: string; to_id: string; type: string }[];
  if (
    links.length !== 1 ||
    links[0]?.from_id !== sourceItemId ||
    links[0]?.to_id !== itemId ||
    links[0]?.type !== 'relates'
  )
    return false;
  for (const table of [
    'owner_notes',
    'agent_checks',
    'work_steps',
    'packets',
    'runs',
    'documents',
    'artifacts',
    'commits',
    'item_labels',
    'review_moves',
  ]) {
    if (db.sqlite.prepare(`SELECT 1 FROM ${table} WHERE item_id = ? LIMIT 1`).get(itemId))
      return false;
  }
  if (
    db.sqlite
      .prepare("SELECT 1 FROM decision_records WHERE scope_kind = 'item' AND scope_id = ? LIMIT 1")
      .get(itemId)
  )
    return false;
  return true;
}

/** Collects inverses; each event takes the ones recorded since the last. */
class Journal {
  private ops: InverseOp[] = [];
  constructor(private readonly w: WriteContext) {}
  add(op: InverseOp): void {
    this.ops.push(op);
  }
  event(input: Omit<EventInput, 'inverse'>): number {
    if (this.ops.length === 0) throw new Error(`event ${input.type} has no inverse to record`);
    const seq = this.w.event({ ...input, inverse: this.ops });
    this.ops = [];
    return seq;
  }
}

export function createReviewDecisionsService(deps: ServiceDeps): ReviewDecisionsService {
  const windows = () => windowsOf(deps.config);

  /** Consent cannot be minted while another release gate is open. Measured FAIL rows
   * are the only checklist entries the owner may separately accept. */
  function assertWaiverContext(w: WriteContext, item: ItemRow, settlingPartialRunId?: string) {
    const failedIds = new Set(
      (
        w.db.sqlite
          .prepare(
            "SELECT id FROM agent_checks WHERE item_id = ? AND state = 'fail' AND length(trim(evidence)) > 0",
          )
          .all(item.id) as { id: string }[]
      ).map((c) => c.id),
    );
    const gates = releaseGates(w.db, deps.config, item, settlingPartialRunId, 'done', failedIds);
    const other = gates.flatMap((gate) => (gate.gate === 'checklist' ? gate.items : [gate.gate]));
    if (other.length)
      throw new ToolError(
        'release_gates',
        `Resolve other release gates before accepting failed checks: ${other.join('; ')}.`,
      );
  }

  /** Accept only the owner-approved part of a resolved Epic review, once per approved decision. */
  function acceptResolvedEpic(w: WriteContext, j: Journal, item: ItemRow): number | null {
    if (
      item.type !== 'Epic' ||
      releaseTicketOf(w.db, item.id) ||
      !engineWrites(deps.config, 'release')
    )
      return null;
    const lastBuildAt = lastBuildClose(w.db, item.id);
    const work = reviewWorkOf(w.db, item.id, lastBuildAt, {
      requiresBuild: true,
      packetOpen: false,
      packetOutdated: false,
    });
    if (!work.resolved || work.currentApprovals.length === 0) return null;
    const approval = w.db.sqlite
      .prepare(
        `SELECT d.id, p.id AS packet_id, p.built_from_commit
         FROM review_decisions d JOIN packets p ON p.id = d.packet_id
         JOIN hr_items h ON h.id = d.hr_item_id
         WHERE p.item_id = ? AND d.kind = 'approve' AND h.state = 'approved'
           AND p.round = json_extract(h.last_decision, '$.round')
           AND p.created_at >= ?
         ORDER BY d.decided_at DESC, d.id DESC LIMIT 1`,
      )
      .get(item.id, lastBuildAt) as
      { id: string; packet_id: string; built_from_commit: string | null } | undefined;
    if (!approval) return null;
    // An accepting decision emits one live signal. A later decision after new
    // Build work may accept again; Undo leaves history but revokes its signal.
    const already = w.db.sqlite
      .prepare(
        `SELECT 1 FROM events e
         WHERE e.item_id = ? AND e.type = 'epic.release_accepted'
           AND json_extract(e.data, '$.accept_decision_id') = ?
           AND NOT EXISTS (SELECT 1 FROM events u
             WHERE json_extract(u.data, '$.undo_of') = e.mutation_id)
         LIMIT 1`,
      )
      .get(item.id, approval.id);
    if (already) return null;
    const agentUpdates = productionUpdateMode(w.db, item.project_key) === 'agents';
    const acceptedCommit = agentUpdates
      ? fullAcceptedCommit(w.db, item.id, approval.built_from_commit)
      : null;
    const codeRelease = approval.built_from_commit !== null || epicCommitCount(w.db, item.id) > 0;
    if (agentUpdates && codeRelease && !acceptedCommit)
      throw new ToolError(
        'validation',
        'This code-release Epic packet has no unique full reviewed commit SHA. Submit a fresh packet with the full 40-character SHA before approving the release.',
        { details: { reason: 'accepted_commit_unresolved' } },
      );
    if (agentUpdates)
      j.add(
        w.insert('release_promotions', {
          id: newId('pro', ms(w.now)),
          epic_id: item.id,
          project_key: item.project_key,
          accept_decision_id: approval.id,
          state: 'running',
          step: null,
          log_tail: null,
        }),
      );
    else j.add(w.update('packets', approval.packet_id, { state: 'decided' }));
    const moved = w.db.sqlite
      .prepare(
        `SELECT t.source_hr_item_id AS hr_item_id, t.destination_item_id AS item_id,
          t.destination_hr_item_id AS destination_hr_item_id, t.reason
         FROM review_item_transfers t WHERE t.source_item_id = ? ORDER BY t.source_hr_item_id`,
      )
      .all(item.id) as {
      hr_item_id: string;
      item_id: string;
      destination_hr_item_id: string;
      reason: string;
    }[];
    return j.event({
      type: 'epic.release_accepted',
      summary: moved.length
        ? `You accepted the verified review work of ${item.id}; ${moved.length} moved item${moved.length === 1 ? ' was' : 's were'} not verified here`
        : `You accepted the release of ${item.id}`,
      item_id: item.id,
      project_key: item.project_key,
      data: {
        epic: item.id,
        accept_decision_id: approval.id,
        code_release: codeRelease,
        production_updates: agentUpdates ? 'agents' : 'owner',
        ...(acceptedCommit ? { accepted_commit: acceptedCommit } : {}),
        ...(moved.length ? { moved } : {}),
      },
    });
  }

  /** A new item from a review decision: the parent's project, epic and priority. */
  function createFromReview(
    w: WriteContext,
    j: Journal,
    parent: ItemRow,
    opts: {
      type: 'Bug' | 'Implementation';
      status: 'ready' | 'planning' | 'inbox';
      title: string;
      description: string;
      fromReview: { item_id: string; round: number; hr_item_id: string };
      buildFinding?: boolean;
      /** The human review item the new Task carries (a deferred item's copy). */
      carry?: string;
      summary: (id: string) => string;
    },
  ): string {
    const id = allocateItemId(w.db.sqlite, parent.project_key);
    const epic =
      parent.type === 'Epic'
        ? (opts.type === 'Bug' || opts.buildFinding) &&
          engineWrites(deps.config, 'release') &&
          !releaseTicketOf(w.db, parent.id)
          ? parent.id
          : null
        : opts.type === 'Implementation' && opts.status === 'inbox' && !!opts.carry
          ? null // A moved review is separate later work, never a new gate on the source epic.
          : parent.epic_id;
    j.add(
      w.insert('items', {
        id,
        project_key: parent.project_key,
        type: opts.type,
        title: opts.title,
        description_md: opts.description,
        outcome_md: '',
        status: opts.status,
        regression_gate: opts.type === 'Bug',
        estimate_gate: ESTIMATED_TYPES.has(opts.type),
        priority: parent.priority,
        epic_id: epic,
        from_review: opts.fromReview,
        ...(opts.type === 'Bug' && parent.type === 'Epic' && epic
          ? {
              midflight_reason: 'defect' as const,
              midflight_note: `Owner release-review Bug finding from ${parent.id}, round ${opts.fromReview.round}.`,
            }
          : {}),
        imported: false,
      }),
    );
    if (opts.carry) {
      j.add(
        w.insert('hr_items', {
          id: newId('hr', ms(w.now)),
          item_id: id,
          position: 0,
          text: opts.carry,
          state: 'declared',
          added_by: 'owner',
          version: 1,
        }),
      );
    }
    j.event({
      type: 'item.created',
      summary: opts.summary(id),
      item_id: id,
      project_key: parent.project_key,
      data: { status: opts.status, from_review: opts.fromReview },
      objects: [{ kind: 'item', id: parent.id }],
    });
    const linkId = newId('lnk', ms(w.now));
    j.add(
      w.insert('links', {
        id: linkId,
        from_id: parent.id,
        to_id: id,
        type: 'relates',
        created_by: 'owner',
      }),
    );
    j.event({
      type: 'link.added',
      summary: `${parent.id} relates to ${id}`,
      item_id: id,
      project_key: parent.project_key,
      data: { link_id: linkId, from: parent.id, to: id, type: 'relates' },
      objects: [
        { kind: 'item', id: parent.id },
        { kind: 'link', id: linkId },
      ],
    });
    return id;
  }

  /** A test ticket for a deferred item: a Task in Inbox carrying a declared copy. */
  function followUpTicket(
    w: WriteContext,
    j: Journal,
    parent: ItemRow,
    h: HrRow,
    round: number,
    reason: string,
  ): string {
    return createFromReview(w, j, parent, {
      type: 'Implementation',
      status: 'inbox',
      title: verifyTitle(h.text),
      description: `Moved from the human review of ${parent.id} (round ${round}): not verified here.\n\nReason: ${reason}\n\n> ${h.text}`,
      fromReview: { item_id: parent.id, round, hr_item_id: h.id },
      carry: h.text,
      summary: (id) => `You created test ticket ${id} for a deferred review item of ${parent.id}`,
    });
  }

  function destinationForMove(
    w: WriteContext,
    j: Journal,
    parent: ItemRow,
    h: HrRow,
    round: number,
    move: {
      reason: string;
      destination: { create_ticket: true } | { item_id: string; covered_by_hr_item_id?: string };
    },
    created: { id: string; kind: 'bug' | 'test_ticket' | 'implementation' }[],
  ): { itemId: string; hrId: string } {
    if ('create_ticket' in move.destination) {
      const itemId = followUpTicket(w, j, parent, h, round, move.reason);
      const carried = hrRows(w.db, itemId)[0];
      if (!carried) throw new Error(`Moved item ${h.id} was not carried to ${itemId}`);
      created.push({ id: itemId, kind: 'test_ticket' });
      return { itemId, hrId: carried.id };
    }
    const target = requireItem(w.db, move.destination.item_id);
    if (
      target.id === parent.id ||
      target.project_key !== parent.project_key ||
      target.type === 'Release'
    )
      throw new ToolError(
        'validation',
        'Choose another ticket or epic in the same project for this review item.',
      );
    if (target.status === 'canceled' || target.archived_at)
      throw new ToolError(
        'validation',
        `${target.id} is canceled or archived; choose active later work.`,
      );
    const existing = hrRows(w.db, target.id);
    let hrId = move.destination.covered_by_hr_item_id;
    if (hrId) {
      const covered = existing.find((row) => row.id === hrId);
      if (!covered)
        throw new ToolError('validation', `${hrId} is not a review item on ${target.id}.`);
      if (covered.state === 'deferred')
        throw new ToolError(
          'validation',
          `${hrId} on ${target.id} is deferred or moved, so it cannot already cover this work. Choose an undecided or approved review item.`,
        );
    } else {
      if (target.status === 'done')
        throw new ToolError(
          'validation',
          `${target.id} is Done; choose the review item that already covers this work or an open destination.`,
        );
      hrId = newId('hr', ms(w.now));
      j.add(
        w.insert('hr_items', {
          id: hrId,
          item_id: target.id,
          position: existing.reduce((max, row) => Math.max(max, row.position), -1) + 1,
          text: h.text,
          state: 'declared',
          added_by: 'owner',
          version: 1,
        }),
      );
      j.event({
        type: 'human_review.declared',
        summary: `You added review work from ${parent.id} to ${target.id}`,
        item_id: target.id,
        project_key: target.project_key,
        data: { hr_item_id: hrId, from_review: h.id },
      });
    }
    if (
      !w.db.sqlite
        .prepare("SELECT 1 FROM links WHERE from_id = ? AND to_id = ? AND type = 'relates'")
        .get(parent.id, target.id)
    ) {
      const linkId = newId('lnk', ms(w.now));
      j.add(
        w.insert('links', {
          id: linkId,
          from_id: parent.id,
          to_id: target.id,
          type: 'relates',
          created_by: 'owner',
        }),
      );
      j.event({
        type: 'link.added',
        summary: `${parent.id} relates to ${target.id}`,
        item_id: parent.id,
        project_key: parent.project_key,
        data: { link_id: linkId, from: parent.id, to: target.id, type: 'relates' },
      });
    }
    return { itemId: target.id, hrId: hrId! };
  }

  return {
    decide(w, input, allowFailedChecks = false) {
      if (w.actor.kind !== 'owner') {
        throw new ToolError('forbidden', 'Only the owner decides a handoff packet.');
      }
      const hasConsentFields =
        input.accepted_failed_check_ids !== undefined ||
        input.waiver_token !== undefined ||
        input.expected_waiver_decision_version !== undefined;
      if (
        hasConsentFields !== allowFailedChecks ||
        (allowFailedChecks && !input.accepted_failed_check_ids?.length)
      )
        throw new ToolError(
          'validation',
          'Failed-check consent needs the separately confirmed owner decision action.',
        );
      const item = w.checkVersion('items', input.id) as unknown as ItemRow;
      requireItem(w.db, item.id);
      const packet = openPacketOf(w.db, item.id);
      if (!packet) {
        throw new ToolError(
          'conflict',
          `${item.id} has no open packet; it was already decided or withdrawn. Reload to see the latest.`,
        );
      }
      if (allowFailedChecks && !hasSubmittedFailedCheckProposals(w.db, packet.id))
        throw new ToolError(
          'conflict',
          'This open packet has no submitted failed-check proposals. Decide the review first; any legacy addendum is a separate owner action.',
        );
      // Decision 36 (FR-162): a packet held for undeclared shared changes keeps its review
      // gate closed until the owner decides the hold.
      if (packet.held_undeclared) {
        const parts = JSON.parse(packet.held_undeclared) as string[];
        throw new ToolError(
          'conflict',
          `Round ${packet.round} of ${item.id} is held: it changed shared parts it didn't declare (${parts.join(', ')}). Decide that first: Add to the declaration, or Send back.`,
          { details: { held_undeclared: parts } },
        );
      }
      // Decision 39: so does a packet whose item has an unapproved change to an approved design.
      if (designHold(w.db, item.id)) {
        throw new ToolError(
          'conflict',
          `${item.id} changes an approved design. Approve the design change or send it back before deciding this packet.`,
          { details: { design_review: designHold(w.db, item.id)!.review_id } },
        );
      }
      if (packet.round !== input.round) {
        throw new ToolError(
          'conflict',
          `Round ${input.round} is not the open packet on ${item.id}; round ${packet.round} is. Reload to see the latest.`,
          { current: { round: packet.round } },
        );
      }
      const inPacket = new Set(
        (
          w.db.sqlite
            .prepare('SELECT hr_item_id FROM packet_items WHERE packet_id = ?')
            .all(packet.id) as { hr_item_id: string }[]
        ).map((r) => r.hr_item_id),
      );
      const rows = hrRows(w.db, item.id);
      const ready = rows.filter((h) => h.state === 'ready' && inPacket.has(h.id));
      const byId = new Map(input.verdicts.map((v) => [v.hr_item_id, v]));
      if (byId.size !== input.verdicts.length) {
        throw new ToolError('validation', 'Each item takes one verdict; one is listed twice.', {
          details: { fields: { verdicts: 'duplicate hr_item_id' } },
        });
      }
      const extra = input.verdicts.filter((v) => !ready.some((h) => h.id === v.hr_item_id));
      if (extra.length > 0) {
        throw new ToolError(
          'validation',
          `${extra.map((v) => v.hr_item_id).join(', ')} ${extra.length === 1 ? 'is' : 'are'} not in round ${packet.round} of ${item.id}. Decide only the items in the packet.`,
          { details: { fields: { verdicts: 'unknown item' } } },
        );
      }
      const missing = ready.filter((h) => !byId.has(h.id));
      if (missing.length > 0) {
        throw new ToolError(
          'validation',
          `Decide every item first: ${plural(missing.length, 'item has', 'items have')} no verdict (${missing.map((h) => h.id).join(', ')}).`,
          { details: { fields: { verdicts: 'every ready item needs a verdict' } } },
        );
      }
      for (const v of input.verdicts) {
        if (v.kind === 'defer' && (!v.move || !v.move.reason.trim() || v.follow !== undefined))
          throw new ToolError(
            'validation',
            'Reload this page to use Move to later work with a reason and a named ticket or epic.',
            { details: { fields: { move: 'reason and destination required' } } },
          );
        if (v.kind === 'changes' && !(v.note ?? '').trim()) {
          throw new ToolError(
            'validation',
            `Say what needs to change on ${v.hr_item_id} so the agent can fix it: a note is required.`,
            { details: { fields: { note: 'required for changes' } } },
          );
        }
        const keep = v.kind === 'approve' ? (v.keep ?? 'item') : null;
        if (keep && keep !== 'item' && !(v.note ?? '').trim()) {
          throw new ToolError(
            'validation',
            `Write the note to keep for later on ${v.hr_item_id}, or keep nothing.`,
            { details: { fields: { note: `required to keep a note for the ${keep}` } } },
          );
        }
        if (keep === 'epic' && !item.epic_id) {
          throw new ToolError(
            'validation',
            `${item.id} has no epic, so the note on ${v.hr_item_id} can't be kept for the epic's future tickets. Keep it for this ticket or the whole project.`,
            { details: { fields: { keep: 'the item has no epic' } } },
          );
        }
      }

      const blockedBefore = new BlockIndex(w.db);
      const dependents = (blockedBefore.dependents.get(item.id) ?? []).map((l) => l.to_id);
      const wasBlocked = new Set(dependents.filter((d) => blockedBefore.state(d).blocked));

      const j = new Journal(w);
      const created: { id: string; kind: 'bug' | 'test_ticket' | 'implementation' }[] = [];
      const counts = { approve: 0, changes: 0, defer: 0 };
      let stepsAdded = 0;
      /** Notes on approvals (owner decision 35), posted once the verdicts are recorded. */
      const notes: {
        h: HrRow;
        note: string;
        keep: ReviewKeep;
        decisionId: string | null;
      }[] = [];

      for (const h of ready) {
        const v = byId.get(h.id)!;
        if (v.kind === 'defer' && h.must_pass_before_release)
          throw new ToolError(
            'validation',
            `${h.id} is marked Must pass before release and cannot move to later work.`,
          );
        if (v.kind === 'defer' && h.kind === 'release_accept')
          throw new ToolError(
            'validation',
            'This release acceptance must pass before release and cannot move.',
          );
        counts[v.kind] += 1;
        const note = v.note?.trim() || null;
        let resultRef: string | null = null;
        let state: HrRow['state'] = 'approved';
        if (v.kind === 'changes') {
          state = 'declared';
          if (v.into === 'bug') {
            resultRef = createFromReview(w, j, item, {
              type: 'Bug',
              status: 'planning',
              title: bugTitle(note!),
              description: `${note!}\n\nFrom your human review of ${item.id}, round ${packet.round}:\n\n> ${h.text}`,
              fromReview: { item_id: item.id, round: packet.round, hr_item_id: h.id },
              summary: (id) =>
                `You created bug ${id} from your review of ${item.id}: ${bugTitle(note!)}`,
            });
            created.push({ id: resultRef, kind: 'bug' });
          } else if (
            item.type === 'Epic' &&
            engineWrites(deps.config, 'release') &&
            !releaseTicketOf(w.db, item.id)
          ) {
            resultRef = createFromReview(w, j, item, {
              type: 'Implementation',
              status: 'inbox',
              buildFinding: true,
              title: truncate(note!, VERIFY_TEXT_MAX),
              description: `${note!}\n\nNew scope from your review of ${item.id}, round ${packet.round}:\n\n> ${h.text}`,
              fromReview: { item_id: item.id, round: packet.round, hr_item_id: h.id },
              summary: (id) => `You created Build finding ${id} from your review of ${item.id}`,
            });
            created.push({ id: resultRef, kind: 'implementation' });
          } else {
            const steps = currentSteps(w.db, item.id);
            resultRef = newId('wst', ms(w.now));
            j.add(
              w.insert('work_steps', {
                id: resultRef,
                item_id: item.id,
                plan_version_no: planVersion(w.db, item.id),
                position: steps.reduce((max, s) => Math.max(max, s.position), -1) + 1,
                text: note!,
                state: 'todo',
                added_by: 'owner',
                from_review: { item_id: item.id, round: packet.round, hr_item_id: h.id },
              }),
            );
            stepsAdded += 1;
          }
        } else if (v.kind === 'defer') {
          state = 'deferred';
          const destination = destinationForMove(w, j, item, h, packet.round, v.move!, created);
          resultRef = destination.itemId;
        } else if (note) {
          const keep = v.keep ?? 'item';
          const decisionId = keep === 'item' ? null : newId('dec', ms(w.now));
          resultRef = decisionId;
          notes.push({ h, note, keep, decisionId });
        }
        const reviewDecisionId = newId('rd', ms(w.now));
        j.add(
          w.insert('review_decisions', {
            id: reviewDecisionId,
            packet_id: packet.id,
            hr_item_id: h.id,
            kind: v.kind,
            note,
            into: v.kind === 'changes' ? (v.into ?? 'checklist') : null,
            follow:
              v.kind === 'defer'
                ? 'create_ticket' in v.move!.destination
                  ? 'ticket'
                  : 'none'
                : null,
            result_ref: resultRef,
            decided_at: w.now,
          }),
        );
        if (v.kind === 'defer') {
          const destinationHr =
            'create_ticket' in v.move!.destination
              ? hrRows(w.db, resultRef!)[0]!.id
              : (v.move!.destination.covered_by_hr_item_id ?? hrRows(w.db, resultRef!).at(-1)!.id);
          j.add(
            w.insert('review_item_transfers', {
              id: newId('rtr', ms(w.now)),
              source_hr_item_id: h.id,
              source_item_id: item.id,
              source_decision_id: reviewDecisionId,
              destination_item_id: resultRef!,
              destination_hr_item_id: destinationHr,
              reason: v.move!.reason.trim(),
              moved_by: 'owner',
              moved_at: w.now,
            }),
          );
        }
        j.add(
          w.update('hr_items', h.id, {
            state,
            last_decision: {
              kind: v.kind,
              note,
              round: packet.round,
              at: w.now,
              result_ref: resultRef,
            },
            ...(v.kind === 'defer' && resultRef ? { follow_up_item_id: resultRef } : {}),
          }),
        );
      }
      // DKT-657: the owner decided after all; a talk about this review ends here.
      for (const op of endDiscussion(w, { kind: 'packet', id: packet.id }, { kind: 'answered' }))
        j.add(op);
      j.add(w.update('packets', packet.id, { state: 'decided' }));

      // The outcome, with the Done gate (§5.1) still in force.
      const anyChanges = counts.changes > 0;
      const stillDeclared = hrRows(w.db, item.id).filter(
        (h) => h.state === 'declared' || h.state === 'ready',
      );
      const openChildren =
        item.type === 'Epic'
          ? (
              w.db.sqlite
                .prepare(
                  "SELECT id FROM items WHERE epic_id = ? AND status NOT IN ('done', 'canceled')",
                )
                .all(item.id) as { id: string }[]
            ).map((r) => r.id)
          : [];
      // A single partial exit assigned back to this Release can be waiting solely for this
      // owner packet. A fully approved packet is the resolving action; bind the settlement
      // to that exact run so a different ticket's unfinished work remains a gate.
      const partial =
        gatedEpicOf(w.db, item) !== null &&
        ready.length > 0 &&
        counts.approve === ready.length &&
        stillDeclared.length === 0
          ? openPartialExit(w.db, item.id)
          : null;
      const settlingPartialRunId =
        partial?.exit.left.length === 1 && partial.exit.left[0]?.item === item.id
          ? partial.run.id
          : undefined;
      const builtInRelease =
        item.type === 'Epic' &&
        !releaseTicketOf(w.db, item.id) &&
        engineWrites(deps.config, 'release');
      // The engine evaluates Epic facts after this event. Legacy Release
      // tickets still complete with their original gate contract.
      const gates = builtInRelease
        ? []
        : releaseGates(w.db, deps.config, item, settlingPartialRunId);
      const releaseHold = gates.length > 0 ? gates : null;
      // A code packet with a linked PR stays open until the same merged-PR evidence
      // used by dependency links is recorded. Document-only packets keep their path.
      const awaitingMerge = linkedCodePacketAwaitsMerge(
        w.db,
        item.id,
        packet.built_from_commit !== null,
        blockedBefore,
      );
      const outcome: 'progress' | 'done' =
        builtInRelease ||
        anyChanges ||
        stillDeclared.length > 0 ||
        openChildren.length > 0 ||
        releaseHold ||
        awaitingMerge
          ? 'progress'
          : 'done';

      const kept = notes.filter((n) => n.decisionId !== null);
      const parts = [
        counts.approve
          ? `${counts.approve} approved${notes.length ? ` (${notes.length} with a note)` : ''}`
          : null,
        counts.changes ? `${counts.changes} need${counts.changes === 1 ? 's' : ''} changes` : null,
        counts.defer ? `${counts.defer} deferred, not verified` : null,
      ].filter(Boolean);
      const extraNote = stepsAdded ? ` (${plural(stepsAdded, 'checklist item')} added)` : '';
      const moved = w.db.sqlite
        .prepare(
          `SELECT t.source_hr_item_id AS hr_item_id, t.destination_item_id AS item_id,
            t.reason FROM review_item_transfers t
          WHERE t.source_item_id = ? AND t.source_hr_item_id IN
            (SELECT pi.hr_item_id FROM packet_items pi WHERE pi.packet_id = ?)
          ORDER BY t.source_hr_item_id`,
        )
        .all(item.id, packet.id) as { hr_item_id: string; item_id: string; reason: string }[];
      const noVerifiedProduction =
        builtInRelease &&
        counts.approve === 0 &&
        counts.defer === ready.length &&
        productionUpdateMode(w.db, item.project_key) === 'agents';
      const reviewSeq = j.event({
        type: 'review.decided',
        summary: `You reviewed round ${packet.round} of ${item.id}: ${parts.join(', ')}${extraNote}${noVerifiedProduction ? '; nothing was put into production because nothing was verified here' : ''}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          packet_id: packet.id,
          round: packet.round,
          verdicts: input.verdicts.map((v) => ({ hr_item_id: v.hr_item_id, kind: v.kind })),
          created,
          ...(moved.length ? { moved } : {}),
          ...(noVerifiedProduction ? { production_update: 'none_not_verified_here' } : {}),
          outcome,
          ...(settlingPartialRunId ? { settles_partial_exit: settlingPartialRunId } : {}),
          ...(kept.length
            ? {
                kept: kept.map((n) => ({
                  decision_id: n.decisionId,
                  scope: n.keep,
                  hr_item_id: n.h.id,
                })),
              }
            : {}),
        },
        objects: [
          { kind: 'packet', id: packet.id },
          ...created.map((c) => ({ kind: 'item' as const, id: c.id })),
          ...kept.map((n) => ({ kind: 'decision' as const, id: n.decisionId! })),
        ],
      });

      if (input.accepted_failed_check_ids?.length) {
        if (!builtInRelease || counts.approve !== ready.length || stillDeclared.length)
          throw new ToolError(
            'validation',
            'Approve every review item before accepting failed release checks.',
          );
        assertWaiverContext(w, item, settlingPartialRunId);
        decideFailedChecks(w, item.id, {
          packet_id: packet.id,
          token: input.waiver_token ?? '',
          expected_decision_version: input.expected_waiver_decision_version ?? -1,
          check_ids: input.accepted_failed_check_ids,
          decision: 'confirm',
        });
      }

      // Notes on approvals (owner decision 35): an owner note for the item's
      // agent, and, kept for the epic or project, an owner decision there.
      for (const n of notes) {
        const text = clip(`${APPROVED_NOTE_PREFIX}${n.note}`, TEXT_LIMITS.note);
        const noteId = newId('note', ms(w.now));
        j.add(w.insert('owner_notes', { id: noteId, item_id: item.id, text }));
        j.event({
          type: 'owner_note.added',
          summary: `You approved with a note: ${n.note}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { note_id: noteId, text, hr_item_id: n.h.id, round: packet.round },
        });
        if (!n.decisionId) continue;
        const scopeId = n.keep === 'epic' ? item.epic_id : null;
        const title = noteTitle(n.note);
        j.add(
          w.insert('decision_records', {
            id: n.decisionId,
            project_key: item.project_key,
            scope_kind: n.keep,
            scope_id: scopeId,
            title,
            decision_md: clip(n.note, LIMITS.decision_md),
            rationale_md: clip(
              `From your review of ${item.id}, round ${packet.round}: ${n.h.text}`,
              LIMITS.rationale_md,
            ),
            authority: 'owner',
            author: 'owner',
            status: 'active',
            supersedes_id: null,
            confirmed_at: null,
            version: 1,
          }),
        );
        j.event({
          type: 'decision.published',
          summary: `Owner recorded a decision from the review of ${item.id}: ${truncate(title, 80)}`,
          // Epic records log on the epic, project records on the project (§5.14).
          item_id: scopeId,
          project_key: item.project_key,
          data: {
            decision_id: n.decisionId,
            authority: 'owner',
            scope: { kind: n.keep, id: scopeId },
            from_review: { item_id: item.id, round: packet.round, hr_item_id: n.h.id },
          },
          objects: [
            { kind: 'decision', id: n.decisionId },
            { kind: 'item', id: item.id },
          ],
        });
      }

      const transitionSeq = acceptResolvedEpic(w, j, item) ?? reviewSeq;
      const from = item.status;
      if (outcome === 'done' && !builtInRelease) {
        const lead = activeLead(w.db, item.id);
        if (lead) {
          j.add(
            w.update('runs', lead.id, {
              state: 'finished',
              end_reason: 'finished',
              summary: 'Finished: the owner approved the review',
            }),
          );
          j.event({
            type: 'run.ended',
            summary: `Lead run finished: you closed ${item.id}`,
            item_id: item.id,
            project_key: item.project_key,
            data: { run_id: lead.id, end_reason: 'finished' },
            objects: [{ kind: 'run', id: lead.id }],
          });
          endChildrenForParent(w, lead.id);
        }
        for (const op of ownerManualStatusMove(
          w,
          item.id,
          'done',
          deps.config,
          {
            closed_by: 'owner',
            closed_at: w.now,
          },
          undefined,
          input.override_reason,
        ))
          j.add(op);
        // Decision 36: Done ends the item's leases and its overlaps (not part of the undo).
        onItemClosed(w, deps.config, item.id, 'done');
      } else if (from !== 'progress' && !builtInRelease) {
        for (const op of ownerManualStatusMove(w, item.id, 'progress', deps.config)) j.add(op);
      }
      if (from !== outcome && !builtInRelease) {
        const why =
          outcome === 'done'
            ? counts.defer
              ? ` after your review (${plural(counts.defer, 'item')} moved to later work, not verified here)`
              : ' after your review'
            : anyChanges
              ? ': sent back'
              : stillDeclared.length > 0
                ? `: ${plural(stillDeclared.length, 'newer review item')} still to come`
                : releaseHold && openChildren.length === 0
                  ? `: ${item.type === 'Epic' ? 'it releases on itself' : `it's the Release of ${item.epic_id ?? ''}`} and ${releaseHold.map((g) => RELEASE_GATE_LABELS[g.gate].toLowerCase()).join('; ')} ${releaseHold.length === 1 ? 'fails' : 'fail'}`
                  : awaitingMerge
                    ? ': waiting for its PR to merge'
                    : `: ${openChildren.join(', ')} still open`;
        j.event({
          type: 'item.status_changed',
          summary: `You moved ${item.id} from ${from} to ${outcome}${why}`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: from, new: outcome }, packet_id: packet.id },
        });
      }

      // Decision 67: the epic closes with its Release.
      if (outcome === 'done' && !builtInRelease)
        for (const op of closeEpicWithRelease(w, item, deps.config)) j.add(op);
      if (builtInRelease)
        applyTransitions(w, [item.id], { event_seq: transitionSeq }, w.now, deps.config);
      const after = new BlockIndex(w.db);
      const unblocked = [...wasBlocked].filter((d) => !after.state(d).blocked);
      return {
        outcome,
        item: summaryOf({ db: w.db, windows: windows(), now: w.now, index: after }, item.id),
        created,
        unblocked,
      };
    },

    failedCheckWaivers(w, input) {
      if (w.actor.kind !== 'owner')
        throw new ToolError('forbidden', 'Only the owner decides failed release checks.');
      const item = requireItem(w.db, input.id);
      if (
        item.type !== 'Epic' ||
        releaseTicketOf(w.db, item.id) ||
        !engineWrites(deps.config, 'release')
      )
        throw new ToolError(
          'validation',
          'Failed-check consent belongs to a built-in Epic release.',
        );
      if (item.status === 'done')
        throw new ToolError(
          'conflict',
          'This release is already Done; its decided packet is historical.',
        );
      assertWaiverContext(w, item);
      const decisionSeq = decideFailedChecks(w, item.id, input);
      applyTransitions(w, [item.id], { event_seq: decisionSeq }, w.now, deps.config);
      return summaryOf({ db: w.db, windows: windows(), now: w.now }, item.id);
    },

    createFollowUp(
      w,
      input,
    ): ItemSummary & { moved_live_copy?: { from_item_id: string; to_item_id: string } } {
      if (w.actor.kind !== 'owner') {
        throw new ToolError(
          'forbidden',
          'Only the owner creates test tickets from the deferred list.',
        );
      }
      const requested = w.get('hr_items', input.hr_item_id) as HrRow | undefined;
      if (!requested) {
        throw new ToolError('not_found', `No human review item ${input.hr_item_id}.`);
      }
      const superseded = supersededReviewCopy(w.db, requested);
      if (superseded) {
        throw new ToolError(
          'conflict',
          superseded.currentHomeId
            ? `${requested.id} is a superseded copy. Its review work is now at ${superseded.currentHomeId}; choose a new home from the current chain instead.`
            : `${requested.id} is a superseded copy. ${superseded.noLiveReason ?? 'There is no live review copy to move.'}`,
        );
      }
      const chain = reviewChain(w.db, requested.id);
      const leafOpenRound =
        chain.nodes.length > 1
          ? (w.db.sqlite
              .prepare(
                `SELECT p.round FROM packet_items pi JOIN packets p ON p.id = pi.packet_id
             WHERE pi.hr_item_id = ? AND p.state = 'open' LIMIT 1`,
              )
              .get(chain.leaf.id) as { round: number } | undefined)
          : undefined;
      if (leafOpenRound)
        throw new ToolError(
          'conflict',
          `${chain.leaf.id} on ${chain.leaf.item_id} is in open review round ${leafOpenRound.round}. Decide or withdraw that packet before choosing another home.`,
        );
      if (chain.nodes.length > 1 && chain.leaf.state === 'approved')
        throw new ToolError(
          'conflict',
          `${chain.leaf.id} was verified on ${chain.leaf.item_id} and needs no new home.`,
        );
      if (chain.nodes.length > 1 && chain.leaf.state === 'deferred') {
        const leaf = w.get('hr_items', chain.leaf.id) as HrRow | undefined;
        throw new ToolError(
          'conflict',
          leaf?.follow_up_item_id
            ? `${chain.leaf.id} on ${chain.leaf.item_id} has later work at ${leaf.follow_up_item_id}. Use Move on ${chain.leaf.item_id} to choose a new home for that review item.`
            : `${requested.id} has no live review copy after ${chain.leaf.item_id}. Reload and repair its review link before choosing another home.`,
        );
      }
      const h =
        chain.nodes.length > 2
          ? (w.get('hr_items', chain.leafSource!.id) as HrRow | undefined)
          : requested;
      if (!h)
        throw new ToolError(
          'conflict',
          `Review item ${chain.leafSource!.id} disappeared. Reload the page.`,
        );
      const parent = requireItem(w.db, h.item_id);
      if (h.state !== 'deferred') {
        throw new ToolError(
          'validation',
          `${h.id} is ${h.state}, not deferred; only deferred items get a test ticket.`,
          { details: { state: h.state } },
        );
      }
      if (!input.move?.reason?.trim() || !input.move.destination)
        throw new ToolError(
          'validation',
          'Reload this page to move the review to named later work with a reason.',
        );
      if (h.kind === 'release_accept')
        throw new ToolError(
          'validation',
          'This release acceptance must pass before release and cannot move.',
        );
      const prior = w.db.sqlite
        .prepare(
          'SELECT id, destination_item_id, destination_hr_item_id FROM review_item_transfers WHERE source_hr_item_id = ?',
        )
        .get(h.id) as
        { id: string; destination_item_id: string; destination_hr_item_id: string } | undefined;
      if (prior && !input.replace_existing)
        throw new ToolError(
          'conflict',
          `${h.id} is already at ${prior.destination_item_id}. Reload to see it, or choose a new home explicitly.`,
        );
      const legacyHome = !prior ? h.follow_up_item_id : null;
      if (legacyHome && !input.replace_existing)
        throw new ToolError(
          'conflict',
          `${h.id} is already at ${legacyHome}. Reload to see it, or choose a new home explicitly.`,
        );
      if (!prior && !legacyHome && input.replace_existing)
        throw new ToolError(
          'conflict',
          `${h.id} has no earlier home to replace. Reload this page.`,
        );
      if (
        prior &&
        'item_id' in input.move.destination &&
        prior.destination_item_id === input.move.destination.item_id
      )
        throw new ToolError(
          'conflict',
          `${h.id} is already at ${prior.destination_item_id}; choose a new home.`,
        );
      if (
        legacyHome &&
        'item_id' in input.move.destination &&
        legacyHome === input.move.destination.item_id
      )
        throw new ToolError('conflict', `${h.id} is already at ${legacyHome}; choose a new home.`);
      const last = parseLastDecision(h.last_decision);
      const round = last?.round ?? 0;
      const j = new Journal(w);
      const destination = destinationForMove(w, j, parent, h, round, input.move, []);
      j.add(
        w.update('hr_items', h.id, {
          follow_up_item_id: destination.itemId,
        }),
      );
      const decision = w.db.sqlite
        .prepare(
          `SELECT rd.id FROM review_decisions rd JOIN packets p ON p.id = rd.packet_id
           WHERE rd.hr_item_id = ? AND rd.kind = 'defer' ORDER BY p.round DESC LIMIT 1`,
        )
        .get(h.id) as { id: string } | undefined;
      if (prior) {
        j.add(
          w.update('review_item_transfers', prior.id, {
            destination_item_id: destination.itemId,
            destination_hr_item_id: destination.hrId,
            reason: input.move.reason.trim(),
            moved_by: 'owner',
            moved_at: w.now,
          }),
        );
      } else {
        j.add(
          w.insert('review_item_transfers', {
            id: newId('rtr', ms(w.now)),
            source_hr_item_id: h.id,
            source_item_id: parent.id,
            source_decision_id: decision?.id ?? null,
            destination_item_id: destination.itemId,
            destination_hr_item_id: destination.hrId,
            reason: input.move.reason.trim(),
            moved_by: 'owner',
            moved_at: w.now,
          }),
        );
      }
      const oldHomeId = prior?.destination_item_id ?? legacyHome;
      const oldHrId =
        prior?.destination_hr_item_id ??
        (legacyHome
          ? (
              w.db.sqlite
                .prepare(
                  `SELECT copy.id FROM hr_items copy JOIN items home ON home.id = copy.item_id
             WHERE home.id = ? AND json_extract(home.from_review, '$.hr_item_id') = ?
             ORDER BY copy.position LIMIT 1`,
                )
                .get(legacyHome, h.id) as { id: string } | undefined
            )?.id
          : undefined);
      const seq = j.event({
        type: 'human_review.updated',
        summary: oldHomeId
          ? `You moved the live copy on ${oldHomeId} to ${destination.itemId} for review item ${requested.id}; it was not verified there`
          : `You moved a deferred review item of ${parent.id} to ${destination.itemId}; it was not verified here`,
        item_id: requested.item_id,
        project_key: parent.project_key,
        data: {
          hr_item_id: h.id,
          requested_hr_item_id: requested.id,
          destination_item_id: destination.itemId,
          destination_hr_item_id: destination.hrId,
          reason: input.move.reason.trim(),
        },
        objects: [
          ...(oldHomeId ? [{ kind: 'item' as const, id: oldHomeId }] : []),
          { kind: 'item', id: destination.itemId },
        ],
      });
      if (oldHomeId && oldHrId) {
        const declaredCopy = w.db.sqlite
          .prepare(
            `SELECT 1 FROM events WHERE item_id = ? AND type = 'human_review.declared'
             AND json_extract(data, '$.from_review') = ?
             AND json_extract(data, '$.hr_item_id') = ? LIMIT 1`,
          )
          .get(oldHomeId, h.id, oldHrId);
        const createdCopy = w.db.sqlite
          .prepare(
            `SELECT 1 FROM items WHERE id = ?
             AND json_extract(from_review, '$.hr_item_id') = ? LIMIT 1`,
          )
          .get(oldHomeId, h.id);
        if (declaredCopy || createdCopy) {
          const old = w.get('hr_items', oldHrId) as HrRow | undefined;
          const inOpenPacket =
            old &&
            (w.db.sqlite
              .prepare(
                `SELECT p.round FROM packet_items pi JOIN packets p ON p.id = pi.packet_id
               WHERE pi.hr_item_id = ? AND p.state = 'open' LIMIT 1`,
              )
              .get(old.id) as { round: number } | undefined);
          if (inOpenPacket) {
            throw new ToolError(
              'conflict',
              `${old!.id} on ${oldHomeId} is in open review round ${inOpenPacket.round}. Decide or withdraw that packet before choosing another home for ${h.id}.`,
            );
          }
          if (old?.state === 'approved') {
            throw new ToolError(
              'conflict',
              `${old.id} was verified on ${oldHomeId} and needs no new home.`,
            );
          }
          if (old?.must_pass_before_release) {
            throw new ToolError(
              'conflict',
              `Remove the Must pass mark on ${old.id} on ${oldHomeId} first, then choose a new home for ${h.id}.`,
            );
          }
          if (old?.state === 'declared' || old?.state === 'ready') {
            const history = w.db.sqlite
              .prepare('SELECT 1 FROM packet_items WHERE hr_item_id = ? LIMIT 1')
              .get(old.id);
            if (!history) {
              const cancelEmptyHome = untouchedCreatedReviewHome(
                w.db,
                oldHomeId,
                old.id,
                parent.id,
                h.id,
              );
              const incoming = w.db.sqlite
                .prepare(
                  `SELECT t.id, t.source_hr_item_id, t.source_item_id,
                          source.state AS source_state
                   FROM review_item_transfers t
                   JOIN hr_items source ON source.id = t.source_hr_item_id
                   WHERE t.destination_hr_item_id = ?`,
                )
                .all(old.id) as {
                id: string;
                source_hr_item_id: string;
                source_item_id: string;
                source_state: string;
              }[];
              for (const row of incoming) {
                const supersededSource = supersededReviewCopy(w.db, {
                  id: row.source_hr_item_id,
                  item_id: row.source_item_id,
                  state: row.source_state,
                });
                if (supersededSource?.currentHomeId !== destination.itemId) continue;
                j.add(
                  w.update('review_item_transfers', row.id, {
                    destination_item_id: destination.itemId,
                    destination_hr_item_id: destination.hrId,
                    reason: input.move.reason.trim(),
                    moved_by: 'owner',
                    moved_at: w.now,
                  }),
                );
                j.event({
                  type: 'human_review.updated',
                  summary: `Review copy ${row.source_hr_item_id} on ${row.source_item_id} now points to ${destination.itemId}`,
                  item_id: row.source_item_id,
                  project_key: parent.project_key,
                  data: {
                    hr_item_id: row.source_hr_item_id,
                    repointed_sources: [row.source_hr_item_id],
                    destination_item_id: destination.itemId,
                  },
                  objects: [{ kind: 'item', id: destination.itemId }],
                });
              }
              removeItem(w, requireItem(w.db, oldHomeId), old, 'You');
              if (cancelEmptyHome)
                createArchiveService(deps).cancel(w, {
                  id: oldHomeId,
                  expected_version: requireItem(w.db, oldHomeId).version,
                  reason: `Review work moved to ${destination.itemId}`,
                });
            } else {
              j.add(
                w.update('hr_items', old.id, {
                  state: 'deferred',
                  follow_up_item_id: destination.itemId,
                }),
              );
              j.add(
                w.insert('review_item_transfers', {
                  id: newId('rtr', ms(w.now)),
                  source_hr_item_id: old.id,
                  source_item_id: oldHomeId,
                  source_decision_id: null,
                  destination_item_id: destination.itemId,
                  destination_hr_item_id: destination.hrId,
                  reason: input.move.reason.trim(),
                  moved_by: 'owner',
                  moved_at: w.now,
                }),
              );
              j.event({
                type: 'human_review.updated',
                summary: `You superseded the unverified copy ${old.id} on ${oldHomeId}; its work is now at ${destination.itemId}`,
                item_id: oldHomeId,
                project_key: parent.project_key,
                data: { hr_item_id: old.id, source_hr_item_id: h.id, moved_to: destination.itemId },
              });
            }
          }
        }
      }
      const acceptanceSeq = acceptResolvedEpic(w, j, parent);
      applyTransitions(w, [parent.id], { event_seq: acceptanceSeq ?? seq }, w.now, deps.config);
      return {
        ...summaryOf({ db: w.db, windows: windows(), now: w.now }, destination.itemId),
        ...(oldHomeId
          ? { moved_live_copy: { from_item_id: oldHomeId, to_item_id: destination.itemId } }
          : {}),
      };
    },
  };
}
