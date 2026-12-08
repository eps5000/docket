/**
 * The owner's roadmap gestures (DKT-303; BUILD_SPEC §5.65): reorder a ranked
 * epic and promote an Inbox candidate in the one global order.
 *
 * Each gesture runs inside the caller's BEGIN IMMEDIATE write and rechecks
 * there: the actor is the owner's browser, the request's `expected_revision`
 * is current, and every ID is a live member (or, to promote, a candidate).
 * Anything else throws before a row changes, so a refusal is atomic and two
 * concurrent requests on one revision cannot both win.
 *
 * Placement is by one global neighbour (`before_id` or `after_id`), never a
 * partial list, so a project-filtered view cannot scramble hidden projects.
 * The rewrite moves the changed ranks above the current maximum first, so the
 * unique rank index never sees a collision, then writes their final ranks.
 *
 * One attributed `item.updated` event carries the usual
 * `roadmap: {before, after, revision, shifted_count}` and the Undo inverse.
 * A move to the epic's present position changes nothing: no event, the same
 * revision, and an `unchanged` result with no mutation to undo.
 *
 * Undo is the ordinary owner Undo route: it refuses unless this revision is
 * still current (write.ts), then applies row operations on `roadmap_entries`
 * alone: delete the rows this gesture moved or added, restore the moved ones
 * as they were, and advance the revision. The epic's item row (and so its
 * version) is never touched.
 */
import { ToolError, type RoadmapMutation, type RoadmapReorderInput } from '@docket/shared';
import type { RoadmapService, ServiceDeps } from './contracts.js';
import type { InverseOp, WriteContext } from './write.js';

interface Entry {
  epic_id: string;
  rank: number;
  promoted_inbox: number;
  committed_at: string;
  updated_at: string;
}

type Placement = Pick<
  RoadmapReorderInput,
  'expected_revision' | 'epic_id' | 'before_id' | 'after_id'
>;

/** Owner browser only, as Start planning: a script, an agent or an unknown way is refused. */
function assertOwnerBrowser(w: WriteContext): void {
  if (w.actor.kind !== 'owner' || w.actor.via?.via !== 'browser') {
    throw new ToolError(
      'forbidden',
      'Only the owner reorders or promotes roadmap epics, from the browser. A script or an agent can not.',
    );
  }
}

function entries(w: WriteContext): Entry[] {
  return w.db.sqlite
    .prepare(
      'SELECT epic_id, rank, promoted_inbox, committed_at, updated_at FROM roadmap_entries ORDER BY rank',
    )
    .all() as Entry[];
}

function revision(w: WriteContext): number {
  return (
    w.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
      revision: number;
    }
  ).revision;
}

function invalid(message: string, field: string): ToolError {
  return new ToolError('validation', message, { details: { field } });
}

/** Revision first: a stale order says so, with the current order to retry against. */
function checkRevision(w: WriteContext, expected: number, current: Entry[]): number {
  const now = revision(w);
  if (expected !== now) {
    throw new ToolError(
      'conflict',
      `The roadmap changed since you loaded it (now revision ${now}, you sent ${expected}). Reload the order and retry.`,
      { current: { revision: now, order: current.map((e) => e.epic_id) } },
    );
  }
  return now;
}

/** Exactly one anchor (or none, when `optional`), distinct from the epic and on the roadmap. */
function anchorOf(
  input: Placement,
  order: string[],
  optional: boolean,
): { id: string; side: 'before' | 'after' } | null {
  if (input.before_id !== undefined && input.after_id !== undefined) {
    throw invalid('Send one of before_id or after_id, not both.', 'before_id');
  }
  const id = input.before_id ?? input.after_id;
  const field = input.before_id !== undefined ? 'before_id' : 'after_id';
  if (id === undefined) {
    if (optional) return null;
    throw invalid('Send before_id or after_id: the ranked epic to place this one next to.', field);
  }
  if (id === input.epic_id) {
    throw invalid(`${id} can't be placed next to itself; choose a different neighbour.`, field);
  }
  if (!order.includes(id)) {
    throw invalid(
      `${id} isn't on the roadmap; place the epic next to a ranked epic. Reload the order and retry.`,
      field,
    );
  }
  return { id, side: input.before_id !== undefined ? 'before' : 'after' };
}

function epicRow(
  w: WriteContext,
  id: string,
): { type: string; status: string; archived_at: string | null; project_key: string } {
  const row = w.get('items', id) as
    { type: string; status: string; archived_at: string | null; project_key: string } | undefined;
  if (!row) throw invalid(`No epic ${id}. Check the ID and reload the roadmap.`, 'epic_id');
  if (row.type !== 'Epic')
    throw invalid(`${id} is not an epic; only epics are on the roadmap.`, 'epic_id');
  return row;
}

/** Rewrite every changed rank collision-free: lift the changed rows above max, then settle them. Returns the existing rows that moved. */
function rewrite(w: WriteContext, before: Entry[], next: string[], added?: Entry): string[] {
  const rankOf = new Map(before.map((e) => [e.epic_id, e.rank]));
  const changed = next
    .map((id, i) => ({ id, rank: i + 1 }))
    .filter((e) => rankOf.get(e.id) !== e.rank && e.id !== added?.epic_id);
  const lift = next.length + 1;
  const set = w.db.sqlite.prepare(
    'UPDATE roadmap_entries SET rank = ?, updated_at = ? WHERE epic_id = ?',
  );
  for (const e of changed) set.run(rankOf.get(e.id)! + lift, w.now, e.id);
  if (added) {
    w.db.sqlite
      .prepare(
        `INSERT INTO roadmap_entries (epic_id, rank, promoted_inbox, committed_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(added.epic_id, added.rank, added.promoted_inbox, added.committed_at, added.updated_at);
  }
  for (const e of changed) set.run(e.rank, w.now, e.id);
  w.db.sqlite.prepare('UPDATE roadmap_revision SET revision = revision + 1 WHERE id = 1').run();
  return changed.map((e) => e.id);
}

function place(order: string[], epicId: string, anchor: { id: string; side: string } | null) {
  const rest = order.filter((id) => id !== epicId);
  const at = anchor ? rest.indexOf(anchor.id) + (anchor.side === 'after' ? 1 : 0) : rest.length;
  return [...rest.slice(0, at), epicId, ...rest.slice(at)];
}

/**
 * Undo, as row operations on the roadmap tables only (applied newest first):
 * delete every row this gesture moved or added, restore the moved rows exactly
 * as they were (their old ranks are exactly the ones the deletes free), then
 * advance the revision. The write path's revision guard has already checked
 * the order is still the one this gesture left (revision `oldRevision + 1`),
 * so `oldRevision + 2` is one more step. No item row changes.
 */
function undoInverse(before: Entry[], moved: string[], added: string | null, oldRevision: number) {
  const touched = added ? [...moved, added] : moved;
  const restore: InverseOp[] = before
    .filter((e) => moved.includes(e.epic_id))
    .map((e) => ({ op: 'insert', table: 'roadmap_entries', row: { ...e } }));
  const remove: InverseOp[] = touched.map((id) => ({
    op: 'delete',
    table: 'roadmap_entries',
    id,
  }));
  const bump: InverseOp = {
    op: 'update',
    table: 'roadmap_revision',
    id: '1',
    set: { revision: oldRevision + 2 },
  };
  return [bump, ...restore, ...remove];
}

function record(
  w: WriteContext,
  epic: { project_key: string },
  epicId: string,
  before: Entry | null,
  after: Entry,
  oldRevision: number,
  current: Entry[],
  moved: string[],
  summary: string,
): void {
  const strip = (e: Entry) => ({
    rank: e.rank,
    promoted_inbox: e.promoted_inbox,
    committed_at: e.committed_at,
    updated_at: e.updated_at,
  });
  w.event({
    type: 'item.updated',
    item_id: epicId,
    project_key: epic.project_key,
    summary,
    data: {
      changed: { roadmap_rank: { old: before?.rank ?? null, new: after.rank } },
      fields: ['roadmap_rank'],
      roadmap: {
        before: before ? strip(before) : null,
        after: strip(after),
        revision: { old: oldRevision, new: oldRevision + 1 },
        // The rows besides this epic whose rank moved.
        shifted_count: moved.filter((id) => id !== epicId).length,
      },
    },
    inverse: undoInverse(current, moved, before ? null : epicId, oldRevision),
  });
}

function result(w: WriteContext, epicId: string): RoadmapMutation {
  const order = entries(w).map((e) => e.epic_id);
  return { epic_id: epicId, rank: order.indexOf(epicId) + 1, revision: revision(w), order };
}

export function createRoadmapService(_deps: ServiceDeps): RoadmapService {
  return {
    reorder(w, input) {
      assertOwnerBrowser(w);
      const current = entries(w);
      const oldRevision = checkRevision(w, input.expected_revision, current);
      const order = current.map((e) => e.epic_id);
      const epic = epicRow(w, input.epic_id);
      const before = current.find((e) => e.epic_id === input.epic_id);
      if (!before) {
        throw invalid(
          epic.status === 'inbox' && !epic.archived_at
            ? `${input.epic_id} is an Inbox candidate, not on the roadmap; promote it instead.`
            : `${input.epic_id} isn't on the roadmap (it is ${epic.archived_at ? 'archived' : epic.status}). Reload the order and retry.`,
          'epic_id',
        );
      }
      const anchor = anchorOf(input, order, false);
      const next = place(order, input.epic_id, anchor);
      // Already there: nothing changes, the revision stays, and there is nothing to undo.
      if (next.every((id, i) => order[i] === id)) {
        return { ...result(w, input.epic_id), unchanged: true };
      }
      const rank = next.indexOf(input.epic_id) + 1;
      const moved = rewrite(w, current, next);
      record(
        w,
        epic,
        input.epic_id,
        before,
        { ...before, rank, updated_at: w.now },
        oldRevision,
        current,
        moved,
        `Moved ${input.epic_id} on the roadmap from position ${before.rank} to ${rank}`,
      );
      return result(w, input.epic_id);
    },

    promote(w, input) {
      assertOwnerBrowser(w);
      const current = entries(w);
      const oldRevision = checkRevision(w, input.expected_revision, current);
      const order = current.map((e) => e.epic_id);
      const epic = epicRow(w, input.epic_id);
      if (order.includes(input.epic_id)) {
        throw invalid(`${input.epic_id} is already on the roadmap; move it instead.`, 'epic_id');
      }
      if (epic.status !== 'inbox' || epic.archived_at) {
        throw invalid(
          `${input.epic_id} can't be promoted: only an unarchived Inbox epic is a candidate (it is ${epic.archived_at ? 'archived' : epic.status}).`,
          'epic_id',
        );
      }
      const anchor = anchorOf(input, order, true);
      const next = place(order, input.epic_id, anchor);
      const rank = next.indexOf(input.epic_id) + 1;
      const added: Entry = {
        epic_id: input.epic_id,
        rank,
        promoted_inbox: 1,
        committed_at: w.now,
        updated_at: w.now,
      };
      const moved = rewrite(w, current, next, added);
      record(
        w,
        epic,
        input.epic_id,
        null,
        added,
        oldRevision,
        current,
        moved,
        `Added ${input.epic_id} to the roadmap at position ${rank}`,
      );
      return result(w, input.epic_id);
    },
  };
}
