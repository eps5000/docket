import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { latestPacketOf } from '../packets.js';
import { productionUpdateMode } from '../workflow-switches.js';
import { lastBuildClose } from './last-build-close.js';
import { reviewWorkOf } from './review-work.js';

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

/** An opted-in host deploy may continue after the epic closes on review acceptance. */
export function currentPromotionAcceptance(
  db: Db,
  epic: string,
  decisionId: string,
  _now: string,
  _config: Config,
  requireAgentMode = true,
): boolean {
  const item = db.sqlite
    .prepare('SELECT type, status, project_key, status_pin FROM items WHERE id = ?')
    .get(epic) as
    { type: string; status: string; project_key: string; status_pin: string | null } | undefined;
  if (item?.type !== 'Epic' || item.status === 'canceled' || item.status_pin) return false;
  if (requireAgentMode && productionUpdateMode(db, item.project_key) !== 'agents') return false;
  const packet = latestPacketOf(db, epic);
  if (!packet || packet.state !== 'decided') return false;
  const work = reviewWorkOf(db, epic, lastBuildClose(db, epic), {
    requiresBuild: true,
    packetOpen: false,
    packetOutdated: false,
  });
  if (!work.resolved || work.currentApprovals.length === 0) return false;
  const decision = db.sqlite
    .prepare(
      `SELECT 1 FROM review_decisions d JOIN packets p ON p.id = d.packet_id
       JOIN hr_items h ON h.id = d.hr_item_id
       WHERE d.id = ? AND p.item_id = ? AND d.kind = 'approve' AND h.state = 'approved'
         AND p.round = json_extract(h.last_decision, '$.round') LIMIT 1`,
    )
    .get(decisionId, epic);
  if (!decision) return false;
  return true;
}
