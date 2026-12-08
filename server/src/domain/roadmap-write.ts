/**
 * The owner's roadmap writes (DKT-292 S1b, DKT-303; FR-001, FR-003;
 * BUILD_SPEC §5.65): reorder a ranked epic and promote an Inbox candidate.
 *
 * Everything happens inside the caller's one write transaction (BEGIN
 * IMMEDIATE): the owner actor is rechecked, the sent `expected_revision` is
 * compared with the stored `roadmap_revision`, every ID is validated against
 * the committed order, and only then are ranks rewritten. A refusal throws
 * before any row changes, so the write rolls back whole. Two writers at the
 * same revision cannot both win: the second finds the bumped revision.
 *
 * Placement names one global neighbour even under a project filter; the
 * server builds the full order, so hidden projects are never scrambled. Ranks
 * stay positive, unique and gap-free. A write changes no item status.
 *
 * Each write appends one owner event on the epic. Its `data.roadmap` carries
 * `{before, after, revision, shifted_count}` (as the lifecycle in write.ts
 * does), and its inverse restores every changed rank and the revision, so
 * Undo (applyUndo) goes back to the exact earlier order. Undo only runs while
 * the recorded revision is still current (`assertRoadmapUndoRevision`), which
 * is why the inverse puts the earlier revision back: successive Undos then
 * walk back through the order they made.
 */
import {
  ToolError,
  type RoadmapOrderEntry,
  type RoadmapPromoteBody,
  type RoadmapReorderBody,
} from '@docket/shared';
import type { RoadmapWriteResult, RoadmapWriteService, ServiceDeps } from './contracts.js';
import type { InverseOp, WriteContext } from './write.js';

/** Park rows above any real rank while ranks are rewritten, so the unique index never collides. */
const PARK = 1_000_000;

type Entry = { epic_id: string; rank: number };
type Anchors = { before_id?: string | undefined; after_id?: string | undefined };

function assertOwnerBrowser(w: WriteContext, what: string): void {
  if (w.actor.kind !== 'owner' || w.actor.via?.via !== 'browser') {
    throw new ToolError(
      'forbidden',
      `Only the owner ${what}, from the roadmap in the browser. A script, an agent or an MCP session can not.`,
    );
  }
}

function orderOf(w: WriteContext): Entry[] {
  return w.db.sqlite
    .prepare('SELECT epic_id, rank FROM roadmap_entries ORDER BY rank')
    .all() as Entry[];
}

const asOrder = (entries: Entry[]): RoadmapOrderEntry[] =>
  entries.map((e) => ({ epic_id: e.epic_id, rank: e.rank }));

function revisionOf(w: WriteContext): number {
  return (
    w.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
      revision: number;
    }
  ).revision;
}

function assertRevision(w: WriteContext, expected: number): number {
  const current = revisionOf(w);
  if (current !== expected) {
    throw new ToolError(
      'conflict',
      `The roadmap changed since you read it (now revision ${current}, you sent ${expected}). Reload it and try again.`,
      { current: { revision: current, order: asOrder(orderOf(w)) } },
    );
  }
  return current;
}

const invalid = (message: string, details: Record<string, unknown>) =>
  new ToolError('validation', message, { details });

/** The anchor must be a ranked epic; the answer is its place in `others`. */
function anchorIndex(others: Entry[], anchors: Anchors): number {
  const id = anchors.before_id ?? anchors.after_id;
  if (id === undefined) return others.length;
  const at = others.findIndex((e) => e.epic_id === id);
  if (at < 0)
    throw invalid(`${id} is not on the roadmap, so an epic can not be placed next to it.`, {
      field: anchors.before_id !== undefined ? 'before_id' : 'after_id',
    });
  return anchors.before_id !== undefined ? at : at + 1;
}

function epicRow(w: WriteContext, id: string) {
  return w.db.sqlite
    .prepare('SELECT id, project_key, type, status, archived_at FROM items WHERE id = ?')
    .get(id) as
    | {
        id: string;
        project_key: string;
        type: string;
        status: string;
        archived_at: string | null;
      }
    | undefined;
}

function bumpRevision(w: WriteContext, from: number): number {
  w.db.sqlite.prepare('UPDATE roadmap_revision SET revision = ? WHERE id = 1').run(from + 1);
  return from + 1;
}

const restoreRevision = (from: number): InverseOp => ({
  op: 'update',
  table: 'roadmap_revision',
  id: '1',
  set: { revision: from },
});

/** Stored order is the reverse of the order Undo applies the ops in. */
const storedInverse = (applied: InverseOp[]): InverseOp[] => [...applied].reverse();

export function createRoadmapWriteService(_deps: ServiceDeps): RoadmapWriteService {
  return {
    reorder(w, input: RoadmapReorderBody): RoadmapWriteResult {
      assertOwnerBrowser(w, 'reorders the roadmap');
      const revision = assertRevision(w, input.expected_revision);
      const order = orderOf(w);
      const moving = order.find((e) => e.epic_id === input.epic_id);
      if (!moving) {
        const row = epicRow(w, input.epic_id);
        throw invalid(
          row
            ? `${input.epic_id} is not a ranked epic (${row.type}, ${row.status}); only an epic on the roadmap can be reordered.`
            : `${input.epic_id} does not exist.`,
          { field: 'epic_id' },
        );
      }
      const others = order.filter((e) => e.epic_id !== input.epic_id);
      const at = anchorIndex(others, input);
      const next = [...others.slice(0, at), moving, ...others.slice(at)].map((e, i) => ({
        epic_id: e.epic_id,
        rank: i + 1,
      }));
      const changed = next.filter((e, i) => order[i]!.epic_id !== e.epic_id);
      if (changed.length === 0) return { revision, order: asOrder(order) };

      const was = new Map(order.map((e) => [e.epic_id, e.rank]));
      const sqlite = w.db.sqlite;
      const park = sqlite.prepare('UPDATE roadmap_entries SET rank = rank + ? WHERE epic_id = ?');
      const place = sqlite.prepare(
        'UPDATE roadmap_entries SET rank = ?, updated_at = ? WHERE epic_id = ?',
      );
      for (const e of changed) park.run(PARK, e.epic_id);
      for (const e of changed) place.run(e.rank, w.now, e.epic_id);
      const newRevision = bumpRevision(w, revision);

      const entry = (id: string) =>
        sqlite
          .prepare(
            'SELECT rank, promoted_inbox, committed_at, updated_at FROM roadmap_entries WHERE epic_id = ?',
          )
          .get(id) as Record<string, unknown>;
      const moved = entry(input.epic_id);
      const item = epicRow(w, input.epic_id)!;
      const applied: InverseOp[] = [
        ...changed.map((e) => ({
          op: 'update' as const,
          table: 'roadmap_entries',
          id: e.epic_id,
          set: { rank: PARK + was.get(e.epic_id)! },
        })),
        ...changed.map((e) => ({
          op: 'update' as const,
          table: 'roadmap_entries',
          id: e.epic_id,
          set: { rank: was.get(e.epic_id)! },
        })),
        restoreRevision(revision),
      ];
      w.event({
        type: 'item.updated',
        summary: `${input.epic_id} moved to roadmap rank ${moved.rank as number} (was ${was.get(input.epic_id)!})`,
        item_id: input.epic_id,
        project_key: item.project_key,
        data: {
          roadmap: {
            before: { ...moved, rank: was.get(input.epic_id)! },
            after: moved,
            revision: { old: revision, new: newRevision },
            shifted_count: changed.length - 1,
          },
        },
        inverse: storedInverse(applied),
      });
      return { revision: newRevision, order: asOrder(orderOf(w)) };
    },

    promote(w, input: RoadmapPromoteBody): RoadmapWriteResult {
      assertOwnerBrowser(w, 'promotes an Inbox epic');
      const revision = assertRevision(w, input.expected_revision);
      const order = orderOf(w);
      const row = epicRow(w, input.epic_id);
      if (!row) throw invalid(`${input.epic_id} does not exist.`, { field: 'epic_id' });
      if (order.some((e) => e.epic_id === input.epic_id))
        throw invalid(`${input.epic_id} is already on the roadmap; reorder it instead.`, {
          field: 'epic_id',
        });
      if (row.type !== 'Epic' || row.status !== 'inbox' || row.archived_at)
        throw invalid(
          `${input.epic_id} is not an Inbox candidate (${row.type}, ${row.status}${row.archived_at ? ', archived' : ''}); only an unarchived Inbox epic is promoted.`,
          { field: 'epic_id' },
        );
      const at = anchorIndex(order, input);
      const rank = at + 1;
      const sqlite = w.db.sqlite;
      const shifted = order.filter((e) => e.rank >= rank);
      const bump = sqlite.prepare(
        'UPDATE roadmap_entries SET rank = rank + 1, updated_at = ? WHERE epic_id = ?',
      );
      for (const e of [...shifted].reverse()) bump.run(w.now, e.epic_id);
      sqlite
        .prepare(
          `INSERT INTO roadmap_entries (epic_id, rank, promoted_inbox, committed_at, updated_at)
           VALUES (?, ?, 1, ?, ?)`,
        )
        .run(input.epic_id, rank, w.now, w.now);
      const newRevision = bumpRevision(w, revision);

      const applied: InverseOp[] = [
        { op: 'delete', table: 'roadmap_entries', id: input.epic_id },
        ...shifted.map((e) => ({
          op: 'update' as const,
          table: 'roadmap_entries',
          id: e.epic_id,
          set: { rank: e.rank },
        })),
        restoreRevision(revision),
      ];
      w.event({
        type: 'item.updated',
        summary: `${input.epic_id} promoted from Inbox to roadmap rank ${rank}`,
        item_id: input.epic_id,
        project_key: row.project_key,
        data: {
          roadmap: {
            before: null,
            after: {
              rank,
              promoted_inbox: 1,
              committed_at: w.now,
              updated_at: w.now,
            },
            revision: { old: revision, new: newRevision },
            shifted_count: shifted.length,
          },
        },
        inverse: storedInverse(applied),
      });
      return { revision: newRevision, order: asOrder(orderOf(w)) };
    },
  };
}
