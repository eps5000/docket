/** Merge evidence shared by packet acceptance and later ticket close. */
import type { Db } from '../db/client.js';
import { BlockIndex } from './model.js';

export function linkedCodePacketAwaitsMerge(
  db: Db,
  itemId: string,
  codePacket: boolean,
  index?: BlockIndex,
): boolean {
  if (!codePacket) return false;
  const linked =
    !!db.sqlite
      .prepare("SELECT 1 FROM artifacts WHERE item_id = ? AND kind = 'pr' LIMIT 1")
      .get(itemId) ||
    !!db.sqlite
      .prepare("SELECT 1 FROM github_pr_links WHERE item_id = ? AND kind = 'primary' LIMIT 1")
      .get(itemId);
  return linked && !(index ?? new BlockIndex(db)).hasMergedPr(itemId);
}

export function decidedPacketAwaitsMerge(db: Db, itemId: string): boolean {
  const packet = db.sqlite
    .prepare(
      "SELECT built_from_commit FROM packets WHERE item_id = ? AND state = 'decided' ORDER BY round DESC LIMIT 1",
    )
    .get(itemId) as { built_from_commit: string | null } | undefined;
  return linkedCodePacketAwaitsMerge(db, itemId, packet?.built_from_commit != null);
}
