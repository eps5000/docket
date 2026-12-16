/**
 * The one place that reads and writes a review packet's discussion state
 * (*Let's discuss*, DKT-657): `packets.discussion_at`, `discussion_text` and
 * `discussion_told_at`. Every read answers "not discussed" while several
 * questions are off, so a talk stored while the switch was on holds nothing,
 * ends no wait and tells nobody after it goes off; back on, it counts again.
 * Waits, wakes, finishing refusals, the review read, the notice and Needs you
 * all ask here. `tests/unit/dkt657-packet-talk-guard.test.ts` fails when any
 * other server file reads those columns off a packet.
 */
import type { Db } from '../db/client.js';
import type { InverseOp, WriteContext } from './write.js';
import { severalOn } from './questions/switch.js';

/** A review the owner is discussing. */
export interface PacketTalk {
  packet_id: string;
  item_id: string;
  round: number;
  started_at: string;
  /** What the owner wrote; null when they wrote nothing. */
  text: string | null;
  /** When the run that answers for the review was told; null until then. */
  told_at: string | null;
}

const COLUMNS = `p.id AS packet_id, p.item_id, p.round, p.discussion_at AS started_at,
  p.discussion_text AS text, p.discussion_told_at AS told_at`;
/** An open packet whose talk is stored. Only ever used behind `severalOn`. */
const TALKING = "p.state = 'open' AND p.discussion_at IS NOT NULL";

/** The talk on this packet, or null: not open, not discussed, or several questions off. */
export function packetTalk(db: Db, packetId: string): PacketTalk | null {
  if (!severalOn(db)) return null;
  const talk = db.sqlite
    .prepare(`SELECT ${COLUMNS} FROM packets p WHERE p.id = ? AND ${TALKING}`)
    .get(packetId) as PacketTalk | undefined;
  return talk ?? null;
}

/** The talk on this item's open packet, or null. */
export function openPacketTalk(db: Db, itemId: string): PacketTalk | null {
  if (!severalOn(db)) return null;
  const talk = db.sqlite
    .prepare(`SELECT ${COLUMNS} FROM packets p WHERE p.item_id = ? AND ${TALKING}`)
    .get(itemId) as PacketTalk | undefined;
  return talk ?? null;
}

/** Every talk on an open packet, oldest first (Needs you). */
export function allPacketTalks(db: Db): PacketTalk[] {
  if (!severalOn(db)) return [];
  return db.sqlite
    .prepare(`SELECT ${COLUMNS} FROM packets p WHERE ${TALKING} ORDER BY p.discussion_at, p.id`)
    .all() as PacketTalk[];
}

/**
 * A whole packet row without its talk: the packet reader (`packets.ts`) passes
 * every row through this before it leaves, so no caller gets the columns.
 */
export function withoutTalk<T extends object>(row: T): T {
  const rest = { ...row } as Record<string, unknown>;
  delete rest.discussion_at;
  delete rest.discussion_text;
  delete rest.discussion_told_at;
  return rest as T;
}

/** What a refusal while the owner discusses a review reports as `current`. */
export const talkConflictCurrent = (talk: PacketTalk) => ({
  packet_id: talk.packet_id,
  round: talk.round,
  discussion_at: talk.started_at,
});

/** The packet the owner wants to discuss, as starting a talk needs it. */
export function packetForTalk(
  w: WriteContext,
  packetId: string,
): { id: string; item_id: string; round: number; state: string } {
  const { id, item_id, round, state } = w.require('packets', packetId) as unknown as {
    id: string;
    item_id: string;
    round: number;
    state: string;
  };
  return { id, item_id, round, state };
}

/** Talks nobody was told of yet, on this item or its tickets, oldest first. */
export function untoldPacketTalks(db: Db, itemId: string): PacketTalk[] {
  if (!severalOn(db)) return [];
  return db.sqlite
    .prepare(
      `SELECT ${COLUMNS} FROM packets p JOIN items i ON i.id = p.item_id
       WHERE ${TALKING} AND p.discussion_told_at IS NULL AND (i.id = ? OR i.epic_id = ?)
       ORDER BY p.discussion_at, p.id`,
    )
    .all(itemId, itemId) as PacketTalk[];
}

/**
 * A SQL condition on packets aliased `alias`: open and discussed. Always false
 * while several questions are off.
 */
export function packetTalkWhere(db: Db, alias: string): string {
  if (!/^[a-z_]+$/.test(alias)) throw new Error(`Bad alias ${alias}`);
  return severalOn(db) ? TALKING.replace(/\bp\./g, `${alias}.`) : '0';
}

/** Mark this talk told, once. The caller checks who answers for it. */
export function markPacketTalkTold(db: Db, packetId: string, now: string): boolean {
  const talk = packetTalk(db, packetId);
  if (!talk || talk.told_at !== null) return false;
  db.sqlite.prepare('UPDATE packets SET discussion_told_at = ? WHERE id = ?').run(now, packetId);
  return true;
}

/** Why this packet can't be discussed now, or null when it can: open, not discussed yet. */
export function packetTalkRefusal(db: Db, p: { id: string; state: string }): string | null {
  if (p.state === 'withdrawn') return 'This review was withdrawn. It no longer needs a decision.';
  if (p.state === 'decided') return 'You already decided this review.';
  if (packetTalk(db, p.id)) return 'You are already discussing this review.';
  return null;
}

/** Start the talk: the owner's words, nobody told yet. `version` rises with the write. */
export function startPacketTalk(w: WriteContext, packetId: string, text: string | null): void {
  w.update('packets', packetId, {
    discussion_at: w.now,
    discussion_text: text,
    discussion_told_at: null,
  });
}

/**
 * End the talk, keeping the owner's words. It clears whatever is stored, with
 * the switch off too: a decided or replaced review must not come back as
 * discussed when it is turned on again. Returns what undoing restores.
 */
export function endPacketTalk(w: WriteContext, packetId: string): InverseOp[] {
  const stored = w.get('packets', packetId) as { discussion_at: string | null } | undefined;
  if (!stored || stored.discussion_at === null) return [];
  return [w.update('packets', packetId, { discussion_at: null, discussion_told_at: null })];
}
