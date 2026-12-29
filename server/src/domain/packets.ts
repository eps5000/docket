/**
 * Packets, rounds, staleness and deferred reviews (BUILD_SPEC §5.6): the `packets` service.
 *
 * US3 (T092).
 * - `submit_packet` is refused when a packet is already open unless an epic
 *   Build ticket closed after that round was sent and Build is finished again.
 *   In that case it atomically withdraws the stale round as replaced and
 *   submits a new one. It is also refused when the item is not In progress,
 *   it is blocked, nothing is declared (close it with
 *   set_status instead), or an agent check is `fail` and no gap mentions it
 *   (by the check's id or its text). It snapshots every declared item (or
 *   the given subset) into a new round, sets them `ready`, stores the
 *   commit (recording it with report_commit if it isn't yet), how,
 *   checked, gaps and attachments, moves the item to Review, and hashes the
 *   canonical JSON (`pkt-` + the first 4 hex characters).
 * - Staleness is derived on read (views.openPackets): an open packet is out
 *   of date once a commit with another SHA is reported after it, on the
 *   item or, for an epic-level packet, on any child. `markStale` reports
 *   which open packets a new commit made stale and records `packet.stale`
 *   the first time.
 * - *Ask for a fresh packet* withdraws the packet, puts its `ready` items
 *   back to `declared`, returns the item to In progress, and leaves the
 *   agent an owner note. It is undoable.
 * - DKT-60 FR-115: a Design or Exploration ticket, or a Release whose epic
 *   changed no code (no commit on the epic or any of its tickets), may hand
 *   off `built_from_documents: [{ name, version }]` instead of a commit. Each
 *   names a document version on the ticket, its epic or (for a Release)
 *   another ticket in the epic; the packet stores them, with no commit, and
 *   the packet screen lists them. A commit reported later marks it out of
 *   date, as for any packet.
 */
import { createHash } from 'node:crypto';
import { ToolError, findInternalRef, parseSwitches, type ReviewResponse } from '@docket/shared';
import type { Db } from '../db/client.js';
import type { PacketsService, ServiceDeps } from './contracts.js';
import { hrRows } from './human-review.js';
import { reviewChain } from './review-chain.js';
import { newId } from './ids.js';
import {
  BlockIndex,
  assertCallerRun,
  callerName,
  checkRows,
  ms,
  requireItem,
  summaryOf,
  windowsOf,
  type ItemRow,
} from './model.js';
import { deferredOf, openPackets, scoped } from './views.js';
import { designHold } from './design-review.js';
import { declaredKeys, endLeasesOf, raiseHold, settleUndeclared } from './shared-changes.js';
import { canonicalJson, type Actor, type InverseOp } from './write.js';
import { assertExplorationFinish, assertReleaseClear, gatedEpicOf } from './release.js';
import { addReportedBranch } from './radar.js';
import { evaluate } from './workflow/engine.js';
import { manualStatusMove, ownerManualStatusMove } from './workflow/transitions.js';
import {
  applyTransitions,
  assertEngineOwnedStatusMove,
  engineWrites,
} from './workflow/transitions.js';
import { releaseTicketOf } from './release.js';
import { assertDefinitionReleaseClear } from './workflow/release-refusal.js';
import { lastBuildClose } from './workflow/last-build-close.js';
import { reviewWorkOf } from './workflow/review-work.js';
import { end as endDiscussion, markPacketsTold } from './questions/discuss.js';
import {
  openPacketTalk,
  packetTalk,
  packetTalkWhere,
  talkConflictCurrent,
  withoutTalk,
  type PacketTalk,
} from './packet-talk.js';
import { leadsReviewedItem } from './questions/rights.js';
import { epicChatHosted } from './epic-chat.js';
import { submissionProposals, storeProposals, waiverView } from './packet-check-waivers.js';

export interface PacketRow {
  id: string;
  item_id: string;
  round: number;
  content_hash: string;
  built_from_commit: string | null;
  estimate: string | null;
  how: string | null;
  checked: string | null;
  gaps: string | null;
  created_by: string;
  state: 'open' | 'decided' | 'withdrawn';
  /** Decision 36: JSON arrays as reported or held; null when absent. */
  changed_files?: string | null;
  branch?: string | null;
  held_undeclared?: string | null;
  /** Decision 48: a split moved acceptance criteria after it was built. */
  criteria_changed_at?: string | null;
  /** DKT-60 FR-115: JSON `[{name, version, document_version_id}]`, or null for a commit packet. */
  built_from_documents?: string | null;
  /** DKT-657: what was agreed before it. Its talk is read through packet-talk.ts only. */
  agreed?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface DecisionRow {
  id: string;
  packet_id: string;
  hr_item_id: string;
  kind: 'approve' | 'changes' | 'defer';
  note: string | null;
  into: 'checklist' | 'bug' | null;
  follow: 'ticket' | 'none' | null;
  result_ref: string | null;
  decided_at: string;
}

export const displayId = (contentHash: string) => `pkt-${contentHash.slice(0, 4)}`;
export const sameSha = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length > 0 && y.length > 0 && (x.startsWith(y) || y.startsWith(x));
};
export const short = (sha: string | null) => (sha ?? '').slice(0, 7);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const json = <T>(text: string | null, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/**
 * The one packet reader: whole rows, each without its talk (packet-talk.ts reads
 * that). `tail` is the rest of the statement after `FROM packets`.
 */
function selectPackets(db: Db, tail: string, ...params: unknown[]): PacketRow[] {
  const rows = db.sqlite.prepare(`SELECT * FROM packets ${tail}`).all(...params) as PacketRow[];
  return rows.map(withoutTalk);
}

export function packetRows(db: Db, itemId: string): PacketRow[] {
  return selectPackets(db, 'WHERE item_id = ? ORDER BY round', itemId);
}

/** The workflow needs only the newest round, via packets_item_round. */
export function latestPacketOf(db: Db, itemId: string): PacketRow | undefined {
  return selectPackets(db, 'WHERE item_id = ? ORDER BY round DESC LIMIT 1', itemId)[0];
}

/** A reviewed build changed after its packet. The packet's decision remains
 * historical, but approved review items need another round for the new work. */
export function reviewedBugClosedSincePacket(
  db: Db,
  epicId: string,
  packet: PacketRow | undefined,
  epicStatus: string,
): boolean {
  return (
    epicStatus !== 'done' &&
    !!packet &&
    !!db.sqlite
      .prepare("SELECT 1 FROM hr_items WHERE item_id = ? AND state != 'deferred' LIMIT 1")
      .get(epicId) &&
    (lastBuildClose(db, epicId) ?? '') > packet.created_at
  );
}

export function openPacketOf(db: Db, itemId: string): PacketRow | undefined {
  return selectPackets(db, "WHERE item_id = ? AND state = 'open'", itemId)[0];
}

export function decisionsOf(db: Db, packetId: string): DecisionRow[] {
  return db.sqlite
    .prepare('SELECT * FROM review_decisions WHERE packet_id = ? ORDER BY created_at, id')
    .all(packetId) as DecisionRow[];
}

function packetItems(db: Db, packetId: string) {
  return db.sqlite
    .prepare(
      `SELECT pi.hr_item_id, pi.text_snapshot, h.state, h.kind,
        h.must_pass_before_release, h.must_pass_reason FROM packet_items pi
       JOIN hr_items h ON h.id = pi.hr_item_id
       WHERE pi.packet_id = ? ORDER BY h.position, pi.id`,
    )
    .all(packetId) as {
    hr_item_id: string;
    text_snapshot: string;
    state: 'declared' | 'ready' | 'approved' | 'deferred';
    kind: 'release_accept' | null;
    must_pass_before_release: number;
    must_pass_reason: string | null;
  }[];
}

/** A round's outcome on the packet screen's round buttons. */
export function roundOutcome(
  state: PacketRow['state'],
  decisions: Pick<DecisionRow, 'kind'>[],
): 'sent_back' | 'approved' | 'closed_with_deferred' | null {
  if (state !== 'decided' || decisions.length === 0) return null;
  if (decisions.some((d) => d.kind === 'changes')) return 'sent_back';
  if (decisions.some((d) => d.kind === 'defer')) return 'closed_with_deferred';
  return 'approved';
}

/**
 * Where an approval's note was kept (owner decision 35): `item`, or the scope
 * of the owner decision it became (its `result_ref`); null without a note.
 */
export function keepOf(db: Db, d: DecisionRow): 'item' | 'epic' | 'project' | null {
  if (d.kind !== 'approve' || !d.note) return null;
  if (!d.result_ref) return 'item';
  const row = db.sqlite
    .prepare('SELECT scope_kind FROM decision_records WHERE id = ?')
    .get(d.result_ref) as { scope_kind: 'epic' | 'project' } | undefined;
  return row?.scope_kind ?? 'item';
}

/** What a decision produced, as the packet screen says it ("→ bug RCP-30"). */
export function resultText(
  d: DecisionRow,
  keep: 'item' | 'epic' | 'project' | null = null,
  buildFinding = false,
): string | null {
  if (d.kind === 'changes') {
    if (buildFinding) return `→ implementation ticket ${d.result_ref}`;
    return d.into === 'bug' ? `→ bug ${d.result_ref ?? ''}`.trim() : '→ checklist item';
  }
  if (d.kind === 'defer' && d.result_ref) return `→ test ticket ${d.result_ref}`;
  if (keep === 'epic') return '→ decision for the epic’s future tickets';
  if (keep === 'project') return '→ decision for all the project’s work';
  return null;
}

/** A decision as the packet screen shows it. */
function verdictView(db: Db, d: DecisionRow, buildFindingIds: ReadonlySet<string>) {
  const keep = keepOf(db, d);
  const move = db.sqlite
    .prepare(
      `SELECT destination_item_id, destination_hr_item_id, reason
    FROM review_item_transfers WHERE source_hr_item_id = ?`,
    )
    .get(d.hr_item_id) as
    { destination_item_id: string; destination_hr_item_id: string; reason: string } | undefined;
  const chain = move ? reviewChain(db, d.hr_item_id) : null;
  const currentMove = chain?.lastMove;
  return {
    kind: d.kind,
    note: d.note,
    into: d.into,
    follow: d.follow,
    keep,
    decision_id: keep === 'epic' || keep === 'project' ? d.result_ref : null,
    result_ref: currentMove
      ? `→ moved to ${chain!.leaf.item_id}`
      : resultText(d, keep, !!d.result_ref && buildFindingIds.has(d.result_ref)),
    ...(currentMove
      ? {
          moved_to: {
            item_id: chain!.leaf.item_id,
            hr_item_id: chain!.leaf.id,
            reason: currentMove.reason,
          },
        }
      : {}),
    decided_at: d.decided_at,
  };
}

/** Does a known gap explain this failing check? It names the check's id, or quotes its text. */
function gapMentions(gaps: string[], check: { id: string; text: string }): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[.!?:;,\s]+$/, '')
      .trim();
  const text = norm(check.text);
  return gaps.some((g) => {
    const gap = norm(g);
    return gap.includes(check.id.toLowerCase()) || (text.length > 0 && gap.includes(text));
  });
}

// ---- Commitless packets (DKT-60 FR-115) ----

export interface PacketDocument {
  name: string;
  version: number;
  document_version_id: string;
}

const article = (type: string) => (/^[AEIOU]/.test(type) ? 'an' : 'a');

/** Commits on the epic or any of its tickets: then its Release changed code. */
export function epicCommitCount(db: Db, epicId: string): number {
  return (
    db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM commits
         WHERE item_id = ? OR item_id IN (SELECT id FROM items WHERE epic_id = ?)`,
      )
      .get(epicId, epicId) as { n: number }
  ).n;
}

/** Refuse `built_from_documents` unless the item has no code to build from. */
function assertCommitless(db: Db, item: ItemRow): void {
  if (item.type === 'Design' || item.type === 'Exploration') return;
  const releaseEpic = gatedEpicOf(db, item);
  if (releaseEpic) {
    const n = epicCommitCount(db, releaseEpic);
    if (n === 0) return;
    throw new ToolError(
      'validation',
      `${item.id} releases epic ${releaseEpic}, which changed code (${plural(n, 'commit')} reported), so its packet is built from a commit: pass built_from_commit.`,
      { details: { reason: 'documents_not_allowed', type: item.type, commits: n } },
    );
  }
  throw new ToolError(
    'validation',
    `${item.id} is ${article(item.type)} ${item.type} ticket, so its packet is built from a commit: pass built_from_commit. Only Design and Exploration tickets, and a Release whose epic changed no code, hand off built_from_documents.`,
    { details: { reason: 'documents_not_allowed', type: item.type } },
  );
}

/**
 * Resolve each `{ name, version }` to a document version on the item, then
 * its epic, then (for a Release) another ticket in the epic.
 */
function resolveDocuments(
  db: Db,
  item: ItemRow,
  docs: readonly { name: string; version: number }[],
): PacketDocument[] {
  if (docs.length === 0) {
    throw new ToolError(
      'validation',
      'built_from_documents is empty. Name each document version the owner reviews, as { name, version }.',
      { details: { fields: { built_from_documents: 'at least one document' } } },
    );
  }
  const near = [item.id, ...(item.epic_id ? [item.epic_id] : [])];
  const others =
    (item.type === 'Release' || item.type === 'Epic') && (item.epic_id || item.type === 'Epic')
      ? (
          db.sqlite
            .prepare('SELECT id FROM items WHERE epic_id = ? AND id != ?')
            .all(item.type === 'Epic' ? item.id : item.epic_id, item.id) as { id: string }[]
        ).map((r) => r.id)
      : [];
  const where = JSON.stringify([...near, ...others]);
  const find = db.sqlite.prepare(
    `SELECT v.id, d.item_id, v.version_no FROM documents d JOIN document_versions v ON v.document_id = d.id
     WHERE d.name = ? AND d.item_id IN (SELECT value FROM json_each(?))`,
  );
  const out: PacketDocument[] = [];
  for (const doc of docs) {
    const name = doc.name.trim();
    if (out.some((o) => o.name === name && o.version === doc.version)) continue;
    const rows = find.all(name, where) as { id: string; item_id: string; version_no: number }[];
    const exact = rows.filter((r) => r.version_no === doc.version);
    const pick =
      near.map((id) => exact.find((r) => r.item_id === id)).find((r) => r !== undefined) ??
      (exact.length === 1 ? exact[0] : undefined);
    if (!pick) {
      if (exact.length > 1) {
        throw new ToolError(
          'validation',
          `Several tickets in epic ${item.epic_id} have ${name} v${doc.version} (${[...new Set(exact.map((r) => r.item_id))].join(', ')}). Attach the one the owner reviews to ${item.id} with put_document, and name that.`,
          { details: { fields: { built_from_documents: `${name} is ambiguous` } } },
        );
      }
      const versions = [...new Set(rows.map((r) => r.version_no))].sort((a, b) => a - b);
      throw new ToolError(
        'not_found',
        versions.length > 0
          ? `${name} has no version ${doc.version} (it has ${versions.map((v) => `v${v}`).join(', ')}). Name a version that exists.`
          : `No document ${name} on ${item.id}${item.epic_id ? ` or epic ${item.epic_id}` : ''}. Upload it with put_document first.`,
        { details: { name, version: doc.version } },
      );
    }
    out.push({ name, version: doc.version, document_version_id: pick.id });
  }
  return out;
}

// ---- A review the owner discusses (DKT-657) ----

/** What a refusal while the owner discusses a review tells the agent to do. */
export const discussedWayOut = (talk: Pick<PacketTalk, 'packet_id'>) =>
  `Talk with the owner, then submit a new packet with agreed (what you agreed, one sentence each), or withdraw this one with withdraw_decision (packet_id ${talk.packet_id}, reason).`;

/**
 * While the owner discusses its review, no agent moves the item: nothing closes
 * or goes on because of the talk (FR-029). Throws the refusal, saying why and
 * what to do.
 */
export function assertNotDiscussed(db: Db, itemId: string, to: string): void {
  const talk = openPacketTalk(db, itemId);
  if (!talk) return;
  throw new ToolError(
    'conflict',
    `${itemId} can't move to ${to}: the owner is discussing its review (round ${talk.round}) and hasn't decided it. ${discussedWayOut(talk)}`,
    {
      current: talkConflictCurrent(talk),
      details: { reason: 'in_discussion', packet_id: talk.packet_id },
    },
  );
}

/**
 * `agreed` on submit_packet: only after a talk about the open packet, then
 * required, by the run that answers for the review, in plain words.
 */
function assertAgreed(
  w: { db: Db; actor: Actor; now: string },
  item: ItemRow,
  discussed: PacketTalk | null,
  agreed: readonly string[] | undefined,
): string[] {
  const refuse = (problem: string, message: string): never => {
    throw new ToolError('validation', message, { details: { fields: { agreed: problem } } });
  };
  if (!discussed) {
    if (agreed !== undefined)
      refuse(
        'needs a discussed packet',
        `agreed lists what you agreed with the owner after they discussed the open packet, and nobody is discussing one on ${item.id}. Leave agreed out.`,
      );
    return [];
  }
  if (!leadsReviewedItem(w.db, w.actor, item.id, w.now))
    throw new ToolError(
      'forbidden',
      `Only the lead of ${item.id}, or of its epic when ${item.id} has none, sends the review again after the owner's talk.`,
      { details: { packet_id: discussed.packet_id } },
    );
  if (!agreed?.length)
    refuse(
      'is required after a discussion',
      `The owner is discussing round ${discussed.round} of ${item.id}. Talk first, then submit again with agreed: what you agreed, one sentence each, so the owner sees what the talk changed. Or withdraw it with withdraw_decision (packet_id ${discussed.packet_id}, reason).`,
    );
  agreed!.forEach((line, i) => {
    const internal = findInternalRef(line);
    if (internal)
      refuse(
        `agreed[${i}]: plain words, no IDs, hashes, paths or links`,
        `agreed[${i}] contains "${internal}". The owner reads it: say it in everyday words.`,
      );
  });
  return [...agreed!];
}

// ---- Cursors (opaque to agents) ----

const encodeCursor = (offset: number) =>
  Buffer.from(JSON.stringify({ o: offset })).toString('base64url');

function decodeCursor(cursor: string): number {
  try {
    const o = (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown }).o;
    if (typeof o === 'number' && Number.isInteger(o) && o >= 0) return o;
  } catch {
    // Falls through to the error.
  }
  throw new ToolError(
    'validation',
    'That cursor is not valid here. Pass next_cursor from the previous page, or leave it out.',
    { details: { fields: { cursor: 'not a cursor from this list' } } },
  );
}

/**
 * What a packet says about shared changes (decision 36; BUILD_SPEC §5.21
 * Hand-off): the changed files and branch as reported, whether it is held for
 * undeclared parts (and the hold to decide), and "Changed files not
 * reported" when an item with declarations handed off without them.
 */
function sharedOf(db: Db, itemId: string, packet: PacketRow) {
  const held = packet.held_undeclared ? (JSON.parse(packet.held_undeclared) as string[]) : null;
  const hold = held
    ? (db.sqlite
        .prepare("SELECT id FROM undeclared_holds WHERE packet_id = ? AND state = 'open'")
        .get(packet.id) as { id: string } | undefined)
    : undefined;
  const files = packet.changed_files ? (JSON.parse(packet.changed_files) as string[]) : null;
  return {
    changed_files: files,
    branch: packet.branch ?? null,
    held_undeclared: held,
    hold_id: hold?.id ?? null,
    not_reported: files === null && declaredKeys(db, itemId).length > 0,
  };
}

export function createPacketsService(deps: ServiceDeps): PacketsService {
  const windows = () => windowsOf(deps.config);

  function assertVerifyTarget(db: Db, item: ItemRow, first: string | undefined): void {
    const target = first?.match(/^(?:1\.\s*)?Verify target:\s*(.+)$/i)?.[1]?.trim();
    const release = item.type === 'Release' || gatedEpicOf(db, item) !== null;
    const urlText = target?.match(/https?:\/\/[^\s)]+/i)?.[0]?.replace(/[.,;]+$/, '');
    let url: URL | null = null;
    try {
      if (urlText) url = new URL(urlText);
    } catch {
      // Invalid URLs are missing targets, not server errors.
    }
    const documentTarget = target && /^document\s+\S+\s+v\d+\b/i.test(target);
    if (!target || (!url && !documentTarget) || (release && !url)) {
      throw new ToolError(
        'validation',
        `The first packet step must name a verify target${release ? ' in the project review environment' : ' URL or document version'}. Start how[0] with "Verify target:".`,
        { details: { fields: { how: 'first step has no verify target' } } },
      );
    }
    if (url) {
      const productionHosts = new Set([
        ...deps.config.allowedHosts.map((host) => host.toLowerCase()),
        `127.0.0.1:${deps.config.port}`,
        `localhost:${deps.config.port}`,
      ]);
      if (productionHosts.has(url.host.toLowerCase())) {
        throw new ToolError(
          'validation',
          `The packet verify target is production (${url.origin}). Stage the candidate in the project's review environment and name that URL instead.`,
          { details: { fields: { how: 'production URL is not a verify target' } } },
        );
      }
      // The workflow engine treats an unset switch as "merge". Packets keep
      // the legacy Docket target until the project explicitly names one.
      const workflow = release
        ? (db.sqlite
            .prepare(
              'SELECT content_md FROM project_workflows WHERE project_key = ? ORDER BY version_no DESC LIMIT 1',
            )
            .get(item.project_key) as { content_md: string } | undefined)
        : undefined;
      const reviewEnv = release ? parseSwitches(workflow?.content_md ?? null).review_env : null;
      const requiredName =
        reviewEnv?.source === 'notes' && reviewEnv.value !== 'merge'
          ? reviewEnv.value
          : 'docket-dev';
      const targetWithoutUrl = (urlText ? target.replace(urlText, ' ') : target)
        .replace(/\s+/g, ' ')
        .toLowerCase();
      const escapedName = requiredName
        .replace(/\s+/g, ' ')
        .toLowerCase()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const namePattern = new RegExp(
        `(?:^|[^\\p{L}\\p{N}_-])${escapedName}(?=$|[^\\p{L}\\p{N}_-])`,
        'u',
      );
      if (release && (!namePattern.test(targetWithoutUrl) || !/\bversion\s+\S+/i.test(target))) {
        throw new ToolError(
          'validation',
          `The Release packet first step must name ${requiredName}, its URL and the candidate version.`,
          { details: { fields: { how: 'missing configured review environment or version' } } },
        );
      }
    }
  }

  /** Commits on the item, and on its children when it's an epic (an epic-level packet). */
  function commitsFor(db: Db, item: ItemRow): { sha: string; reported_at: string }[] {
    return db.sqlite
      .prepare(
        `SELECT sha, reported_at FROM commits
         WHERE item_id = ? OR item_id IN (SELECT id FROM items WHERE epic_id = ?)`,
      )
      .all(item.id, item.type === 'Epic' ? item.id : '') as { sha: string; reported_at: string }[];
  }

  return {
    submit(w, input) {
      assertCallerRun(w.db, w.actor, w.now);
      const item = requireItem(w.db, input.id);
      if (item.type === 'Epic' && item.status === 'done') {
        throw new ToolError(
          'validation',
          `${item.id} is already Done. Finished work cannot be sent for owner review again.`,
          {
            details: { reason: 'item_done' },
          },
        );
      }
      // DKT-60 FR-115: work with no code hands off the document versions it is.
      if (input.built_from_documents !== undefined) assertCommitless(w.db, item);
      const open = openPacketOf(w.db, item.id);
      // DKT-657: after the owner discussed the open packet, a new one lists what was agreed.
      const discussed = open ? packetTalk(w.db, open.id) : null;
      const agreed = assertAgreed(w, item, discussed, input.agreed);
      const packetId = newId('pkt', ms(w.now));
      let replacedRound: number | null = null;
      if (open) {
        const newerBuild =
          item.type === 'Epic' && reviewedBugClosedSincePacket(w.db, item.id, open, item.status);
        const unfinishedBuild = !!w.db.sqlite
          .prepare(
            `SELECT 1 FROM items WHERE epic_id = ? AND type NOT IN ('Epic', 'Release')
           AND archived_at IS NULL AND status NOT IN ('done', 'canceled') LIMIT 1`,
          )
          .get(item.id);
        if ((!newerBuild && !discussed) || unfinishedBuild) {
          throw new ToolError(
            'validation',
            `A packet is already open on ${item.id} (round ${open.round}, ${displayId(open.content_hash)}). ${unfinishedBuild ? 'Finish the open Build ticket first.' : "Wait for the owner's decision; read it with get_review."}`,
            { details: { reason: 'packet_open', packet_id: open.id, round: open.round } },
          );
        }
        if (!discussed) replacedRound = open.round;
        const ops: InverseOp[] = discussed
          ? endDiscussion(
              w,
              { kind: 'packet', id: open.id },
              { kind: 'replaced', by: packetId, agreed },
            )
          : [];
        ops.push(w.update('packets', open.id, { state: 'withdrawn' }));
        for (const h of hrRows(w.db, item.id).filter((row) => row.state === 'ready'))
          ops.push(w.update('hr_items', h.id, { state: 'declared' }));
        w.event({
          type: 'packet.withdrawn',
          summary: discussed
            ? `${callerName(w.db, w.actor)} replaced packet round ${open.round} on ${item.id} after your talk. Agreed: ${agreed.join(' ')}`
            : `${callerName(w.db, w.actor)} replaced packet round ${open.round} on ${item.id} because Build changed`,
          item_id: item.id,
          project_key: item.project_key,
          data: {
            packet_id: open.id,
            round: open.round,
            reason: 'replaced',
            ...(discussed ? { replaced_by: packetId, agreed } : {}),
          },
          inverse: ops,
          objects: [{ kind: 'packet', id: open.id }],
        });
      }
      const builtInRelease =
        item.type === 'Epic' &&
        !releaseTicketOf(w.db, item.id) &&
        engineWrites(deps.config, 'release');
      if (
        builtInRelease &&
        input.built_from_commit &&
        !/^[0-9a-f]{40}$/i.test(input.built_from_commit)
      ) {
        throw new ToolError(
          'validation',
          'A code-release Epic packet needs the full 40-character reviewed commit SHA before owner acceptance.',
          { details: { fields: { built_from_commit: 'full_40_hex_required' } } },
        );
      }
      const reviewSubstatus =
        builtInRelease || item.status === 'review'
          ? evaluate(w.db, item.id, w.now, { config: deps.config }).substatus
          : null;
      if (
        builtInRelease
          ? !['release_checks', 'fixing_findings', 'building'].includes(reviewSubstatus!)
          : item.status !== 'progress' &&
            !(item.status === 'review' && reviewSubstatus === 'checkpoint' && !open) &&
            !(item.status === 'review' && discussed)
      ) {
        throw new ToolError(
          'validation',
          `${item.id} is ${item.status}; packets are submitted from In progress. Claim it with claim_lead first.`,
          { details: { reason: 'status', status: item.status } },
        );
      }
      // The definition owns an epic's release; legacy Release tickets keep
      // their original refusal while completing that phase.
      if (item.type === 'Epic' && engineWrites(deps.config, 'release'))
        assertDefinitionReleaseClear(w.db, deps.config, item, w.now, 'review');
      else assertReleaseClear(w.db, deps.config, item, 'review');
      // Decision 67: an Exploration's packet is its findings, linked to the tickets using them.
      assertExplorationFinish(w.db, item, input.how.join('\n'));
      const block = new BlockIndex(w.db).state(item.id);
      if (block.blocked) {
        throw new ToolError(
          'validation',
          `${item.id} is blocked by ${block.blocked_by.join(', ')}, so it can't go to review yet. Submit once they clear.`,
          { details: { reason: 'blocked', blocked_by: block.blocked_by } },
        );
      }
      const all = hrRows(w.db, item.id);
      const work = reviewWorkOf(
        w.db,
        item.id,
        builtInRelease ? lastBuildClose(w.db, item.id) : null,
        {
          requiresBuild: builtInRelease,
          packetOpen: false,
          packetOutdated: false,
        },
      );
      const eligible = all.filter((h) => work.eligible.some((candidate) => candidate.id === h.id));
      if (eligible.length === 0) {
        let next = 'Close it with set_status "done" instead.';
        if (item.type === 'Epic') {
          if (engineWrites(deps.config, 'release'))
            next =
              'Pass an agent check with evidence from the review environment or a disposable instance; finish remaining release checks so the engine closes it.';
        } else {
          // Use the same guard as set_status, including its Release and Exploration exceptions.
          try {
            assertEngineOwnedStatusMove(w, item.id, 'done', deps.config);
          } catch (error) {
            if (!(error instanceof ToolError) || error.code !== 'engine_owned') throw error;
            next =
              'Complete the remaining Build checks and delivery gates so the engine closes it. Follow workflow_state.next_action.';
          }
        }
        throw new ToolError(
          'validation',
          `${item.id} has no declared human review items, so there is nothing for the owner to verify. ${next}`,
          { details: { reason: 'nothing_declared' } },
        );
      }
      assertVerifyTarget(w.db, item, input.how[0]);
      let chosen = eligible;
      if (input.hr_item_ids) {
        chosen = [];
        for (const id of [...new Set(input.hr_item_ids)]) {
          const h = all.find((x) => x.id === id);
          if (!h) {
            throw new ToolError(
              'validation',
              `Unknown human review item ${id} on ${item.id}. Use an id from get_item.`,
              { details: { fields: { hr_item_ids: 'unknown id' }, unknown_id: id } },
            );
          }
          if (!eligible.some((candidate) => candidate.id === h.id)) {
            throw new ToolError(
              'validation',
              `${id} is ${h.state}; only declared items or approved items needing re-review go into a packet. Leave it out of hr_item_ids.`,
              { details: { fields: { hr_item_ids: `${id} is ${h.state}` } } },
            );
          }
          chosen.push(h);
        }
      }
      if (chosen.length === 0) {
        throw new ToolError(
          'validation',
          `${item.id} has no declared review items for this packet. A move to named later work stays decided after Build changes; complete the remaining release checks.`,
          { details: { reason: 'nothing_chosen' } },
        );
      }
      const gaps = input.gaps ?? [];
      const failing = checkRows(w.db, item.id).filter(
        (c) => c.state === 'fail' && !gapMentions(gaps, c),
      );
      if (failing.length > 0) {
        const c = failing[0]!;
        throw new ToolError(
          'validation',
          `Check ${c.id} “${c.text}” is failing and no known gap explains it. Fix it, or add a gap that names the check.`,
          { details: { reason: 'failing_check', checks: failing.map((f) => f.id) } },
        );
      }
      const attachments = (input.attachments ?? []).map((a) => {
        const doc = w.db.sqlite
          .prepare(
            `SELECT v.id, d.item_id, d.name FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ?`,
          )
          .get(a.document_version_id) as
          { id: string; item_id: string | null; name: string } | undefined;
        if (!doc) {
          throw new ToolError(
            'not_found',
            `No document version ${a.document_version_id}. Upload it with put_document first.`,
          );
        }
        if (doc.item_id !== item.id) {
          throw new ToolError(
            'validation',
            `${a.document_version_id} (${doc.name}) belongs to ${doc.item_id ?? 'a project'}, not ${item.id}. Upload attachments to this item with put_document.`,
            { details: { fields: { attachments: 'not on this item' } } },
          );
        }
        return { document_version_id: doc.id, caption: a.caption ?? null };
      });
      const documents = input.built_from_documents
        ? resolveDocuments(w.db, item, input.built_from_documents)
        : null;

      // The commit it was built from, recorded if this is the first we hear of it.
      const sha = input.built_from_commit?.toLowerCase() ?? null;
      if (sha && !commitsFor(w.db, item).some((c) => sameSha(c.sha, sha))) {
        deps.services().evidence.reportCommit(w, { id: item.id, sha, pushed: false });
      }

      const round =
        (
          w.db.sqlite
            .prepare('SELECT coalesce(max(round), 0) AS n FROM packets WHERE item_id = ?')
            .get(item.id) as { n: number }
        ).n + 1;
      const failedCheckProposals = builtInRelease
        ? submissionProposals(w.db, item.id, gaps, input.failed_check_proposals ?? [])
        : [];
      if (!builtInRelease && input.failed_check_proposals?.length)
        throw new ToolError(
          'validation',
          'Failed-check proposals belong only to a built-in Epic release.',
        );
      const snapshot = {
        item: item.id,
        round,
        built_from_commit: sha,
        ...(documents ? { built_from_documents: documents } : {}),
        estimate: input.estimate,
        items: chosen.map((h) => ({ hr_item_id: h.id, text: h.text })),
        how: input.how,
        checked: input.checked,
        gaps,
        ...(builtInRelease ? { failed_check_proposals: failedCheckProposals } : {}),
        attachments,
      };
      const contentHash = createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
      const who = callerName(w.db, w.actor);
      w.insert('packets', {
        id: packetId,
        item_id: item.id,
        round,
        content_hash: contentHash,
        built_from_commit: sha,
        built_from_documents: documents,
        estimate: input.estimate,
        how: input.how,
        checked: input.checked,
        gaps,
        created_by: who,
        state: 'open',
        // Decision 36: stored as reported, then mapped through the parts' paths below.
        changed_files: input.changed_files ?? null,
        branch: input.branch ?? null,
        ...(discussed ? { agreed: JSON.stringify(agreed) } : {}),
        version: 1,
      });
      if (failedCheckProposals.length)
        storeProposals(
          w,
          {
            id: packetId,
            item_id: item.id,
            content_hash: contentHash,
            state: 'open',
            created_at: w.now,
            gaps: JSON.stringify(gaps),
          },
          failedCheckProposals,
        );
      // B41: the hand-off's branch joins the item's reported branches.
      addReportedBranch(w, item.id, input.branch);
      for (const h of chosen) {
        w.insert('packet_items', {
          id: newId('pki', ms(w.now)),
          packet_id: packetId,
          hr_item_id: h.id,
          text_snapshot: h.text,
        });
        w.update('hr_items', h.id, { state: 'ready' });
      }
      for (const a of attachments) {
        w.insert('packet_attachments', {
          id: newId('pka', ms(w.now)),
          packet_id: packetId,
          document_version_id: a.document_version_id,
          caption: a.caption,
        });
      }
      const display = displayId(contentHash);
      const packetSeq = w.event({
        type: 'packet.submitted',
        summary: `${who} handed off packet round ${round} (${display}) on ${item.id}: ${plural(chosen.length, 'thing')} to verify, about ${input.estimate}${replacedRound === null ? '' : `; replaces round ${replacedRound} because Build changed`}${discussed ? `; after your talk about round ${discussed.round}` : ''}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          packet_id: packetId,
          round,
          content_hash: contentHash,
          built_from_commit: sha,
          ...(documents ? { built_from_documents: documents } : {}),
          hr_item_ids: chosen.map((h) => h.id),
          ...(builtInRelease
            ? { failed_check_proposals: failedCheckProposals.map((p) => p.check_id) }
            : {}),
          ...(replacedRound === null ? {} : { replaces_round: replacedRound }),
        },
        objects: [{ kind: 'packet', id: packetId }],
      });
      if (builtInRelease)
        applyTransitions(w, [item.id], { event_seq: packetSeq }, w.now, deps.config);
      else if (!(discussed && item.status === 'review')) {
        // A packet after a talk replaces one in Review: the item is there already (DKT-657).
        if (w.actor.kind === 'owner') ownerManualStatusMove(w, item.id, 'review', deps.config);
        else manualStatusMove(w, item.id, 'review');
        w.event({
          type: 'item.status_changed',
          summary: `${who} moved ${item.id} from progress to review`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'progress', new: 'review' }, packet_id: packetId },
        });
      }
      // Decisions 36 and 39 (FR-162, FR-181): a ticket's undeclared parts get the three
      // questions. An epic's changed_files are evidence of its completed Build tickets,
      // never pending changes by the epic (DKT-468). A hand-off ends the item's leases.
      const held = settleUndeclared(w, deps.services().links, item, input.changed_files ?? []);
      if (held.parts.length > 0) {
        w.update('packets', packetId, { held_undeclared: held.parts });
        raiseHold(w, item, {
          via: 'submit_packet',
          packet_id: packetId,
          parts: held.parts,
          files: held.files,
        });
      }
      endLeasesOf(w, item.id, 'handed_off');
      // Decision 39: an unapproved change to an approved design keeps the review gate closed.
      const heldDesign = designHold(w.db, item.id);
      return {
        packet_id: packetId,
        round,
        display_id: display,
        item: summaryOf({ db: w.db, windows: windows(), now: w.now }, item.id),
        ...(held.parts.length > 0 ? { held_undeclared: held.parts } : {}),
        ...(heldDesign ? { held_design: heldDesign } : {}),
      };
    },

    getReview(r, input) {
      const item = requireItem(r.db, input.id);
      const stale = openPackets(r.db, [item.id]).get(item.id);
      // DKT-657: the open round the owner discusses; its words go to the run that answers for it.
      const discussed = openPacketTalk(r.db, item.id);
      const answers = !!discussed && leadsReviewedItem(r.db, r.actor, item.id, r.now);
      if (discussed && answers) markPacketsTold(r, [discussed]);
      return {
        rounds: packetRows(r.db, item.id).map((p) => {
          const decisions = decisionsOf(r.db, p.id);
          const agreed = json<string[]>(p.agreed ?? null, []);
          const byHr = new Map(decisions.map((d) => [d.hr_item_id, d]));
          return {
            packet_id: p.id,
            round: p.round,
            state: p.state,
            stale: p.state === 'open' && stale?.id === p.id && stale.stale,
            built_from_commit: p.built_from_commit ?? '',
            submitted_at: p.created_at,
            decided_at:
              decisions.length > 0
                ? decisions.map((d) => d.decided_at).sort((a, b) => b.localeCompare(a))[0]!
                : null,
            ...(discussed?.packet_id === p.id
              ? {
                  discussion: {
                    started_at: discussed.started_at,
                    text: answers ? discussed.text : null,
                  },
                }
              : {}),
            ...(agreed.length > 0 ? { agreed } : {}),
            items: packetItems(r.db, p.id).map((pi) => {
              const d = byHr.get(pi.hr_item_id);
              return {
                hr_item_id: pi.hr_item_id,
                text: pi.text_snapshot,
                decision: d
                  ? {
                      kind: d.kind,
                      note: d.note,
                      into: d.into,
                      follow: d.follow,
                      result_ref: d.result_ref,
                    }
                  : null,
              };
            }),
          };
        }),
      };
    },

    deferredReviews(r, input) {
      if (input.project) {
        const project = r.db.sqlite
          .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
          .get(input.project);
        if (!project) {
          throw new ToolError(
            'not_found',
            `No project ${input.project}. Check the key with list_projects.`,
          );
        }
      }
      const rows = deferredOf(scoped(r, windows(), input.project ?? 'all')).rows;
      const offset = input.cursor ? decodeCursor(input.cursor) : 0;
      const limit = input.limit;
      return {
        items: rows.slice(offset, offset + limit),
        next_cursor: offset + limit < rows.length ? encodeCursor(offset + limit) : null,
      };
    },

    screen(r, input): ReviewResponse {
      const { db } = r;
      const item = requireItem(db, input.id);
      const rounds = packetRows(db, item.id);
      if (rounds.length === 0) {
        throw new ToolError(
          'not_found',
          `No handoff packet on ${item.id} yet. It appears here when the agent submits one.`,
        );
      }
      const packet =
        input.round === undefined ? rounds.at(-1)! : rounds.find((p) => p.round === input.round);
      if (!packet) {
        throw new ToolError(
          'not_found',
          `${item.id} has no round ${input.round}; it has ${plural(rounds.length, 'round')}.`,
        );
      }

      // "Ready for you": every open packet in a live project, oldest first.
      const queueRows = db.sqlite
        .prepare(
          `SELECT p.item_id, i.title, i.type, p.round, p.estimate, ${packetTalkWhere(db, 'p')} AS discussed
           FROM packets p
           JOIN items i ON i.id = p.item_id JOIN projects pr ON pr.key = i.project_key
           WHERE p.state = 'open' AND pr.deleted_at IS NULL
           ORDER BY p.created_at, p.item_id`,
        )
        .all() as {
        item_id: string;
        title: string;
        type: string;
        round: number;
        estimate: string | null;
        /** DKT-657: 1 while the owner discusses it. */
        discussed: number;
      }[];
      const ownerQueue = queueRows.filter(
        (q) =>
          q.type !== 'Epic' ||
          evaluate(db, q.item_id, r.now, { config: deps.config }).next_owner === 'owner',
      );
      const open = openPackets(db, [...new Set([...ownerQueue.map((q) => q.item_id), item.id])]);

      const decisions = decisionsOf(db, packet.id);
      const byHr = new Map(decisions.map((d) => [d.hr_item_id, d]));
      const releaseEngine =
        item.type === 'Epic' &&
        !releaseTicketOf(db, item.id) &&
        engineWrites(deps.config, 'release');
      const buildFindingIds = new Set(
        decisions.some((d) => d.kind === 'changes' && d.into === 'checklist')
          ? (
              db.sqlite
                .prepare(
                  `SELECT i.id FROM review_decisions d JOIN items i ON i.id = d.result_ref
               WHERE d.packet_id = ? AND d.kind = 'changes' AND d."into" = 'checklist'
                 AND i.type = 'Implementation'`,
                )
                .all(packet.id) as { id: string }[]
            ).map((row) => row.id)
          : [],
      );
      const attachments = db.sqlite
        .prepare(
          `SELECT pa.document_version_id, d.name, v.mime, pa.caption FROM packet_attachments pa
           JOIN document_versions v ON v.id = pa.document_version_id
           JOIN documents d ON d.id = v.document_id
           WHERE pa.packet_id = ? ORDER BY pa.created_at, pa.id`,
        )
        .all(packet.id) as {
        document_version_id: string;
        name: string;
        mime: string;
        caption: string | null;
      }[];
      const submittedEvent = db.sqlite
        .prepare(
          `SELECT json_extract(data, '$.replaces_round') AS replaces_round FROM events
           WHERE item_id = ? AND type = 'packet.submitted'
             AND json_extract(data, '$.packet_id') = ? ORDER BY seq DESC LIMIT 1`,
        )
        .get(item.id, packet.id) as { replaces_round: number | null } | undefined;
      const withdrawnEvent = db.sqlite
        .prepare(
          `SELECT json_extract(data, '$.reason') AS reason, json_extract(data, '$.text') AS text,
                  json_extract(data, '$.replaced_by') AS replaced_by
           FROM events WHERE item_id = ? AND type = 'packet.withdrawn'
             AND json_extract(data, '$.packet_id') = ? ORDER BY seq DESC LIMIT 1`,
        )
        .get(item.id, packet.id) as
        { reason: string | null; text: string | null; replaced_by: string | null } | undefined;
      const agreed = json<string[]>(packet.agreed ?? null, []);
      const talk = packetTalk(db, packet.id);
      const index = new BlockIndex(db);
      return {
        item: summaryOf({ db, windows: windows(), now: r.now, index }, item.id),
        release_engine: releaseEngine,
        queue: ownerQueue.map((q) => ({
          item_id: q.item_id,
          title: q.title,
          round: q.round,
          estimate: q.estimate ?? '',
          stale: open.get(q.item_id)?.stale ?? false,
          ...(q.discussed ? { discussed: true } : {}),
        })),
        rounds: rounds.map((p) => ({
          round: p.round,
          state: p.state,
          outcome: roundOutcome(p.state, decisionsOf(db, p.id)),
        })),
        packet: {
          packet_id: packet.id,
          display_id: displayId(packet.content_hash),
          round: packet.round,
          state: packet.state,
          stale: packet.state === 'open' && (open.get(item.id)?.stale ?? false),
          criteria_changed: packet.state === 'open' && !!open.get(item.id)?.criteria_changed,
          built_from_commit: packet.built_from_commit ?? '',
          ...(packet.built_from_documents
            ? { built_from_documents: json<PacketDocument[]>(packet.built_from_documents, []) }
            : {}),
          estimate: packet.estimate ?? '',
          created_by: packet.created_by,
          created_at: packet.created_at,
          ...(submittedEvent?.replaces_round == null
            ? {}
            : { replaces_round: submittedEvent.replaces_round }),
          ...(withdrawnEvent?.reason === 'replaced' || withdrawnEvent?.reason === 'fresh_packet'
            ? {
                // DKT-657: only a round sent again after a talk names the round that replaced it.
                withdrawn_reason:
                  withdrawnEvent.reason === 'replaced' && withdrawnEvent.replaced_by
                    ? ('after_talk' as const)
                    : withdrawnEvent.reason,
              }
            : {}),
          // DKT-657: its agent withdrew it after a talk, saying why.
          ...(withdrawnEvent?.reason === 'withdrawn' && packet.state === 'withdrawn'
            ? { withdrawn_reason: 'withdrawn' as const, withdrawn_text: withdrawnEvent.text ?? '' }
            : {}),
          version: packet.version,
          ...(talk
            ? {
                discussion: {
                  started_at: talk.started_at,
                  text: talk.text,
                  chat: epicChatHosted(db, item.type === 'Epic' ? item.id : (item.epic_id ?? '')),
                },
              }
            : {}),
          ...(agreed.length > 0 ? { agreed } : {}),
          items: packetItems(db, packet.id).map((pi) => {
            const d = byHr.get(pi.hr_item_id);
            return {
              hr_item_id: pi.hr_item_id,
              text: pi.text_snapshot,
              state: pi.state,
              ...(pi.kind ? { kind: pi.kind } : {}),
              ...(pi.must_pass_before_release
                ? {
                    must_pass_before_release: true,
                    must_pass_reason: pi.must_pass_reason,
                  }
                : {}),
              decision: d ? verdictView(db, d, buildFindingIds) : null,
            };
          }),
          how: json<string[]>(packet.how, []),
          checked: json<ReviewResponse['packet']['checked']>(packet.checked, []),
          gaps: json<string[]>(packet.gaps, []),
          ...(releaseEngine ? { failed_check_waivers: waiverView(db, packet) } : {}),
          attachments,
          shared: sharedOf(db, item.id, packet),
        },
        unblocks: index.unblocks(item.id),
      };
    },

    refresh(w, input) {
      const item = requireItem(w.db, input.id);
      const packet = w.get('packets', input.packet_id) as PacketRow | undefined;
      if (!packet || packet.item_id !== item.id) {
        throw new ToolError('not_found', `No packet ${input.packet_id} on ${item.id}.`);
      }
      if (packet.state !== 'open') {
        throw new ToolError(
          'conflict',
          `Round ${packet.round} on ${item.id} is already ${packet.state}; there is no open packet to refresh.`,
          { current: { state: packet.state, round: packet.round } },
        );
      }
      const buildChanged =
        item.type === 'Epic' && reviewedBugClosedSincePacket(w.db, item.id, packet, item.status);
      // DKT-657: asking for a fresh packet ends a talk about this one, as a decision does.
      const ops: InverseOp[] = endDiscussion(
        w,
        { kind: 'packet', id: packet.id },
        { kind: 'withdrawn', reason: 'fresh packet' },
      );
      ops.push(w.update('packets', packet.id, { state: 'withdrawn' }));
      const back = hrRows(w.db, item.id).filter((h) => h.state === 'ready');
      for (const h of back) ops.push(w.update('hr_items', h.id, { state: 'declared' }));
      const withdrawalSeq = w.event({
        type: 'packet.withdrawn',
        summary: `You asked for a fresh packet on ${item.id}: round ${packet.round} withdrawn`,
        item_id: item.id,
        project_key: item.project_key,
        data: { packet_id: packet.id, round: packet.round, reason: 'fresh_packet' },
        inverse: ops,
        objects: [{ kind: 'packet', id: packet.id }],
      });
      const builtInRelease =
        item.type === 'Epic' &&
        !releaseTicketOf(w.db, item.id) &&
        engineWrites(deps.config, 'release');
      if (builtInRelease)
        applyTransitions(
          w,
          [item.id],
          { event_seq: withdrawalSeq, release_reset: true },
          w.now,
          deps.config,
        );
      else if (item.status === 'review') {
        const inverse =
          w.actor.kind === 'owner'
            ? ownerManualStatusMove(w, item.id, 'progress', deps.config)
            : [manualStatusMove(w, item.id, 'progress')];
        w.event({
          type: 'item.status_changed',
          summary: `You moved ${item.id} from review to progress for a fresh packet`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'review', new: 'progress' } },
          inverse,
        });
      }
      const text = packet.criteria_changed_at
        ? 'Please submit a fresh packet; this ticket was split, so its acceptance criteria changed.'
        : buildChanged
          ? `Please submit a fresh packet; Build work finished after round ${packet.round} was sent.`
          : `Please submit a fresh packet; code changed after ${short(packet.built_from_commit)}.`;
      const noteId = newId('note', ms(w.now));
      const noteInverse = w.insert('owner_notes', { id: noteId, item_id: item.id, text });
      w.event({
        type: 'owner_note.added',
        summary: `You left a note: ${text}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { note_id: noteId, text },
        inverse: [noteInverse],
      });
      return summaryOf({ db: w.db, windows: windows(), now: w.now }, item.id);
    },

    withdraw(w, input) {
      const packet = w.get('packets', input.packet_id) as PacketRow | undefined;
      if (!packet)
        throw new ToolError(
          'not_found',
          `No packet ${input.packet_id}. Use the packet_id from the notice or get_review.`,
        );
      const item = requireItem(w.db, packet.item_id);
      if (packet.state !== 'open')
        throw new ToolError(
          'conflict',
          `Round ${packet.round} on ${item.id} is already ${packet.state}; there is no open review to withdraw.`,
          { current: { state: packet.state, round: packet.round } },
        );
      if (!packetTalk(w.db, packet.id))
        throw new ToolError(
          'validation',
          `The owner isn't discussing round ${packet.round} on ${item.id}, so it stays with them. Wait for their decision; read it with get_review.`,
          { details: { reason: 'not_discussed', packet_id: packet.id } },
        );
      if (!leadsReviewedItem(w.db, w.actor, item.id, w.now))
        throw new ToolError(
          'forbidden',
          `Only the lead of ${item.id}, or of its epic when ${item.id} has none, can withdraw its review.`,
          { details: { packet_id: packet.id } },
        );
      const reason = input.reason.trim();
      const ops: InverseOp[] = endDiscussion(
        w,
        { kind: 'packet', id: packet.id },
        { kind: 'withdrawn', reason },
      );
      ops.push(w.update('packets', packet.id, { state: 'withdrawn' }));
      for (const h of hrRows(w.db, item.id).filter((row) => row.state === 'ready'))
        ops.push(w.update('hr_items', h.id, { state: 'declared' }));
      const who = callerName(w.db, w.actor);
      const seq = w.event({
        type: 'packet.withdrawn',
        summary: `${who} withdrew review round ${packet.round} on ${item.id} after your talk: ${reason}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { packet_id: packet.id, round: packet.round, reason: 'withdrawn', text: reason },
        inverse: ops,
        objects: [{ kind: 'packet', id: packet.id }],
      });
      const builtInRelease =
        item.type === 'Epic' &&
        !releaseTicketOf(w.db, item.id) &&
        engineWrites(deps.config, 'release');
      if (builtInRelease)
        applyTransitions(w, [item.id], { event_seq: seq, release_reset: true }, w.now, deps.config);
      else if (item.status === 'review') {
        const inverse = [manualStatusMove(w, item.id, 'progress')];
        w.event({
          type: 'item.status_changed',
          summary: `${who} moved ${item.id} from review to progress after withdrawing its review`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'review', new: 'progress' } },
          inverse,
        });
      }
      return summaryOf({ db: w.db, windows: windows(), now: w.now }, item.id);
    },

    markStale(w, input) {
      const item = requireItem(w.db, input.item_id);
      const sha = input.sha.toLowerCase();
      const candidates = selectPackets(
        w.db,
        `WHERE state = 'open' AND (item_id = ? OR (item_id = ? AND item_id IN
           (SELECT id FROM items WHERE type = 'Epic')))`,
        item.id,
        item.epic_id ?? '',
      );
      const who = callerName(w.db, w.actor);
      const out: { item_id: string; packet_id: string; round: number }[] = [];
      for (const p of candidates) {
        const built = p.built_from_commit ?? '';
        if (sameSha(sha, built)) continue;
        out.push({ item_id: p.item_id, packet_id: p.id, round: p.round });
        // Already out of date from an earlier commit? Then it was recorded then.
        const owner = requireItem(w.db, p.item_id);
        const earlier = commitsFor(w.db, owner).some(
          (c) =>
            c.sha.toLowerCase() !== sha &&
            ms(c.reported_at) > ms(p.created_at) &&
            !sameSha(c.sha, built),
        );
        if (earlier) continue;
        w.event({
          type: 'packet.stale',
          summary: `Packet round ${p.round} on ${p.item_id} is out of date: ${who} reported ${short(sha)}${item.id !== p.item_id ? ` on ${item.id}` : ''} after it was built from ${built ? short(built) : 'documents'}`,
          item_id: p.item_id,
          project_key: owner.project_key,
          data: { packet_id: p.id, round: p.round, sha, built_from_commit: built },
          objects: [{ kind: 'packet', id: p.id }],
        });
      }
      return out;
    },
  };
}
