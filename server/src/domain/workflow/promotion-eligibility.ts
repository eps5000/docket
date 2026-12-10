import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { latestPacketOf } from '../packets.js';
import { evaluate } from './engine.js';

/** An accepted packet must identify exactly one full commit before any host action. */
export function fullAcceptedCommit(
  db: Db,
  epic: string,
  packetCommit: string | null,
): string | null {
  const commit = packetCommit?.toLowerCase() ?? null;
  if (!commit) return null;
  if (/^[0-9a-f]{40}$/.test(commit)) return commit;
  if (!/^[0-9a-f]{7,39}$/.test(commit)) return null;
  const matches = db.sqlite
    .prepare(
      `SELECT DISTINCT lower(sha) AS sha FROM commits
       WHERE length(sha) = 40 AND lower(sha) LIKE ?
         AND (item_id = ? OR item_id IN (SELECT id FROM items WHERE epic_id = ?))`,
    )
    .all(`${commit}%`, epic, epic) as { sha: string }[];
  return matches.length === 1 ? matches[0]!.sha : null;
}

/** A host promotion is eligible only for the current owner-accepted Review round. */
export function currentPromotionAcceptance(
  db: Db,
  epic: string,
  decisionId: string,
  now: string,
  config: Config,
): boolean {
  const item = db.sqlite.prepare('SELECT type FROM items WHERE id = ?').get(epic) as
    { type: string } | undefined;
  if (item?.type !== 'Epic') return false;
  const packet = latestPacketOf(db, epic);
  if (!packet || packet.state !== 'decided') return false;
  const decision = db.sqlite
    .prepare("SELECT 1 FROM review_decisions WHERE id = ? AND packet_id = ? AND kind = 'approve'")
    .get(decisionId, packet.id);
  if (!decision) return false;
  const state = evaluate(db, epic, now, { config });
  // Grandfathered facts can still describe Review after a manual cancellation.
  // The stored state must agree with the engine before a host command is served.
  return (
    state.status === 'review' &&
    state.substatus === 'promoting' &&
    !state.flags.pinned &&
    !state.flags.disagrees
  );
}
