/** DKT-802: immutable failed-check proposals and explicit owner decisions. */
import { createHash } from 'node:crypto';
import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import { newId } from './ids.js';
import type { CheckRow } from './model.js';
import type { PacketRow } from './packets.js';
import { canonicalJson, type WriteContext } from './write.js';
import { lastBuildClose } from './workflow/last-build-close.js';

type Packet = Pick<PacketRow, 'id' | 'item_id' | 'content_hash' | 'state' | 'created_at' | 'gaps'> &
  Partial<Pick<PacketRow, 'built_from_commit' | 'criteria_changed_at'>>;
type Check = Pick<CheckRow, 'id' | 'item_id' | 'text' | 'state' | 'evidence'> & { version: number };
export type Proposal = {
  check_id: string;
  check_text: string;
  check_version: number;
  fail_evidence: string;
  gap_index: number;
  gap_text: string;
};
type Stored = Proposal & {
  id: string;
  packet_id: string;
  packet_content_hash: string;
  proposal_hash: string;
  source: 'submitted';
};
type Decision = {
  decision: 'confirm' | 'decline' | 'withdraw';
  at: string;
  actor: string;
  version: number;
};

const hash = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const gapsOf = (packet: Packet): string[] => {
  try {
    const gaps: unknown = JSON.parse(packet.gaps ?? '[]');
    return Array.isArray(gaps) && gaps.every((g) => typeof g === 'string')
      ? (gaps as string[])
      : [];
  } catch {
    return [];
  }
};
const checkOf = (db: Db, id: string): Check | undefined =>
  db.sqlite
    .prepare('SELECT id, item_id, text, version, state, evidence FROM agent_checks WHERE id = ?')
    .get(id) as Check | undefined;
const named = (gap: string, id: string) =>
  new RegExp(`(^|[^A-Za-z0-9_])${id}([^A-Za-z0-9_]|$)`, 'i').test(gap);
const latestPacket = (db: Db, itemId: string): Packet | undefined =>
  db.sqlite
    .prepare(
      'SELECT id, item_id, content_hash, state, created_at, gaps, built_from_commit, criteria_changed_at FROM packets WHERE item_id = ? ORDER BY round DESC LIMIT 1',
    )
    .get(itemId) as Packet | undefined;
function stale(db: Db, packet: Packet): boolean {
  if (packet.criteria_changed_at || (lastBuildClose(db, packet.item_id) ?? '') > packet.created_at)
    return true;
  const built = (packet.built_from_commit ?? '').toLowerCase();
  const newer = db.sqlite
    .prepare(
      `SELECT c.sha FROM commits c JOIN items i ON i.id = c.item_id
    WHERE (c.item_id = ? OR i.epic_id = ?) AND c.reported_at > ?`,
    )
    .all(packet.item_id, packet.item_id, packet.created_at) as { sha: string }[];
  return newer.some(
    (c) => !c.sha.toLowerCase().startsWith(built) && !built.startsWith(c.sha.toLowerCase()),
  );
}

export function proposalDigest(packetHash: string, proposals: Proposal[]): string {
  return hash({
    packet_hash: packetHash,
    proposals: proposals
      .map((p) => ({
        check_id: p.check_id,
        check_text: p.check_text,
        check_version: p.check_version,
        fail_evidence: p.fail_evidence,
        gap_index: p.gap_index,
        gap_text: p.gap_text,
      }))
      .sort((a, b) => a.check_id.localeCompare(b.check_id)),
  });
}

export function submissionProposals(
  db: Db,
  itemId: string,
  gaps: string[],
  input: readonly { check_id: string; gap_index: number }[],
): Proposal[] {
  const seen = new Set<string>();
  return input.map(({ check_id, gap_index }) => {
    if (seen.has(check_id))
      throw new ToolError('validation', `Failed check ${check_id} is proposed twice.`);
    seen.add(check_id);
    const check = checkOf(db, check_id);
    const gap = gaps[gap_index];
    if (
      !check ||
      check.item_id !== itemId ||
      check.state !== 'fail' ||
      !check.evidence?.trim() ||
      !gap ||
      !named(gap, check_id)
    )
      throw new ToolError(
        'validation',
        `Proposal for ${check_id} needs that exact failing check, nonblank measured evidence, and a selected gap naming its ID.`,
      );
    return {
      check_id,
      check_text: check.text,
      check_version: check.version,
      fail_evidence: check.evidence,
      gap_index,
      gap_text: gap,
    };
  });
}

export function storeProposals(w: WriteContext, packet: Packet, proposals: Proposal[]): void {
  const digest = proposalDigest(packet.content_hash, proposals);
  for (const p of proposals)
    w.insert('packet_check_waivers', {
      id: newId('pcw', Date.parse(w.now)),
      packet_id: packet.id,
      packet_content_hash: packet.content_hash,
      proposal_hash: digest,
      ...p,
      source: 'submitted',
    });
}

function stored(db: Db, packetId: string): Stored[] {
  return db.sqlite
    .prepare('SELECT * FROM packet_check_waivers WHERE packet_id = ? ORDER BY check_id')
    .all(packetId) as Stored[];
}

export function packetFullyApproved(db: Db, packet: Packet): boolean {
  if (
    packet.state !== 'decided' ||
    latestPacket(db, packet.item_id)?.id !== packet.id ||
    stale(db, packet)
  )
    return false;
  const items = (
    db.sqlite
      .prepare('SELECT count(*) AS n FROM packet_items WHERE packet_id = ?')
      .get(packet.id) as { n: number }
  ).n;
  const decisions = db.sqlite
    .prepare('SELECT kind FROM review_decisions WHERE packet_id = ?')
    .all(packet.id) as { kind: string }[];
  return items > 0 && decisions.length === items && decisions.every((d) => d.kind === 'approve');
}

function valid(db: Db, packet: Packet, p: Proposal & { packet_content_hash?: string }): boolean {
  const check = checkOf(db, p.check_id);
  return (
    p.packet_content_hash !== '' &&
    (!p.packet_content_hash || p.packet_content_hash === packet.content_hash) &&
    !!check &&
    check.item_id === packet.item_id &&
    check.state === 'fail' &&
    check.version === p.check_version &&
    check.text === p.check_text &&
    check.evidence === p.fail_evidence &&
    !!check.evidence.trim() &&
    gapsOf(packet)[p.gap_index] === p.gap_text &&
    named(p.gap_text, p.check_id)
  );
}

function decisions(
  db: Db,
  packet: Packet,
  digest: string,
): { version: number; byCheck: Map<string, Decision> } {
  const rows = db.sqlite
    .prepare(
      `SELECT e.at, e.actor_kind, e.data FROM events e
    WHERE e.type = 'review.failed_check_waiver_decided' AND json_extract(e.data, '$.packet_id') = ?
      AND NOT EXISTS (SELECT 1 FROM events u WHERE json_extract(u.data, '$.undo_of') = e.mutation_id)
    ORDER BY e.seq`,
    )
    .all(packet.id) as { at: string; actor_kind: string; data: string }[];
  const byCheck = new Map<string, Decision>();
  let version = 0;
  for (const row of rows) {
    const data = JSON.parse(row.data) as {
      packet_content_hash: string;
      proposal_hash: string;
      version: number;
      decision: Decision['decision'];
      check_ids: string[];
    };
    if (
      row.actor_kind !== 'owner' ||
      data.packet_content_hash !== packet.content_hash ||
      data.proposal_hash !== digest
    )
      continue;
    version = data.version;
    for (const id of data.check_ids)
      byCheck.set(id, { decision: data.decision, at: row.at, actor: 'owner', version });
  }
  return { version, byCheck };
}

export function waiverView(db: Db, packet: Packet) {
  const rows = stored(db, packet.id);
  const digest = proposalDigest(packet.content_hash, rows);
  const token = rows[0]?.proposal_hash ?? digest;
  const history = decisions(db, packet, digest);
  const current = packetFullyApproved(db, packet);
  return {
    token,
    decision_version: history.version,
    current,
    checks: rows.map((p) => ({
      ...p,
      valid: token === digest && valid(db, packet, p),
      consent: history.byCheck.get(p.check_id)?.decision ?? ('pending' as const),
      decided_at: history.byCheck.get(p.check_id)?.at ?? null,
      decided_by: history.byCheck.get(p.check_id)?.actor ?? null,
    })),
  };
}

export function acceptedFailedCheckIds(db: Db, epicId: string): ReadonlySet<string> {
  const packet = latestPacket(db, epicId);
  if (!packet || !packetFullyApproved(db, packet)) return new Set();
  const rows = stored(db, packet.id);
  const digest = proposalDigest(packet.content_hash, rows);
  if (rows.some((p) => p.packet_content_hash !== packet.content_hash || p.proposal_hash !== digest))
    return new Set();
  const { byCheck } = decisions(db, packet, digest);
  return new Set(
    rows
      .filter((p) => valid(db, packet, p) && byCheck.get(p.check_id)?.decision === 'confirm')
      .map((p) => p.check_id),
  );
}

export function decideFailedChecks(
  w: WriteContext,
  itemId: string,
  input: {
    packet_id: string;
    token: string;
    expected_decision_version: number;
    check_ids: string[];
    decision: Decision['decision'];
  },
): number {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner decides failed-check waivers.');
  const packet = latestPacket(w.db, itemId);
  if (!packet || packet.id !== input.packet_id || packet.state !== 'decided' || stale(w.db, packet))
    throw new ToolError('conflict', 'This release packet is no longer current. Reload the review.');
  if (!packetFullyApproved(w.db, packet))
    throw new ToolError('conflict', 'The latest packet needs all human review items approved.');
  const view = waiverView(w.db, packet);
  if (
    !input.token ||
    input.token !== view.token ||
    input.expected_decision_version !== view.decision_version
  )
    throw new ToolError(
      'conflict',
      'The failed-check snapshot or owner decision changed. Reload before deciding.',
    );
  if (!input.check_ids.length || new Set(input.check_ids).size !== input.check_ids.length)
    throw new ToolError('validation', 'Select each failed check once.');
  if (!stored(w.db, packet.id).length)
    throw new ToolError('conflict', 'This packet has no stored failed-check proposals.');
  const selected = input.check_ids.map((id) => view.checks.find((p) => p.check_id === id));
  if (selected.some((p) => !p || !p.valid))
    throw new ToolError(
      'conflict',
      'A selected failed check changed or was not proposed in this packet. Reload.',
    );
  if (input.decision === 'withdraw' && selected.some((p) => p!.consent !== 'confirm'))
    throw new ToolError(
      'conflict',
      'Only a currently accepted failed check can be withdrawn. Reload.',
    );
  if (input.decision === 'confirm' && selected.some((p) => p!.consent === 'confirm'))
    throw new ToolError(
      'conflict',
      'This failed check is already accepted. Reload before another decision.',
    );
  return w.event({
    type: 'review.failed_check_waiver_decided',
    item_id: itemId,
    summary: `You ${input.decision === 'confirm' ? 'accepted' : input.decision === 'decline' ? 'declined' : 'withdrew'} ${input.check_ids.length} measured failed release ${input.check_ids.length === 1 ? 'check' : 'checks'} on ${itemId}.`,
    data: {
      packet_id: packet.id,
      packet_content_hash: packet.content_hash,
      proposal_hash: view.token,
      check_ids: input.check_ids,
      decision: input.decision,
      version: view.decision_version + 1,
      checks: selected.map((p) => ({
        id: p!.check_id,
        version: p!.check_version,
        evidence: p!.fail_evidence,
        gap: p!.gap_text,
      })),
    },
  });
}
