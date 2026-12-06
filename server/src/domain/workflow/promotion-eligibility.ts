import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { latestPacketOf } from '../packets.js';
import { evaluate } from './engine.js';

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
