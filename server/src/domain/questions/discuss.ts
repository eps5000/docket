/**
 * *Let's discuss* (DKT-306), on a question or a review packet: it stops being
 * counted, still holds its work, and only ends in an answer, a new request
 * that lists what was agreed, or a withdrawal. DKT-608 fills it for questions
 * (also outcomes and planning approvals), DKT-657 for packets.
 *
 * A request is in discussion while `discussion_at` is set and it is open.
 * `discussion_text` keeps what the owner wrote, also after the talk ended.
 * The agent learns of it through the event (its waits and its Docket chat
 * wake on it), through its reads, which show the words only to an agent that
 * may read the question (`questionsFor`, `rights.mayRead`), and once through a
 * notice on its next mutating call (`tellDiscussions`, `discussion_told_at`).
 */
import { ToolError, type DiscussRequest } from '@docket/shared';
import type { Db } from '../../db/client.js';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import type { InverseOp, WriteContext } from '../write.js';
import { getRun, requireItem } from '../model.js';
import { waitsForOwner } from './delivery.js';
import {
  askedBy,
  leadsAskingItem,
  leadsReviewedItem,
  mayRead,
  type QuestionCaller,
} from './rights.js';
import { DISCUSSION_QUIET_MS, kindOf, type StoredQuestion } from './state.js';
import { severalOn } from './switch.js';

/** How a discussion ends. A talk by itself never ends it. */
export type DiscussionEnd =
  | { kind: 'answered' }
  /** The agent asked again; `by` is the new question or packet. */
  | { kind: 'replaced'; by: string; agreed: readonly string[] }
  | { kind: 'withdrawn'; reason: string };

/**
 * Why `q` can't be discussed now, or null when it can: an open question an
 * agent asked, not discussed yet. Docket's own questions (scope, known gaps)
 * have no agent to talk to and can't be asked again (DKT-666).
 */
export function discussRefusal(
  q: Pick<StoredQuestion, 'withdrawn_at' | 'answered_at' | 'discussion_at' | 'form' | 'reach'>,
): string | null {
  // The same words as `answers.answerRefusal`; that module imports this one.
  if (q.withdrawn_at !== null) return 'This question was withdrawn. It no longer needs an answer.';
  if (q.answered_at !== null) return 'You already answered this question.';
  if (q.discussion_at !== null) return 'You are already discussing this question.';
  if (askedBy(kindOf(q)) === 'docket')
    return 'Docket asked this question itself, so there is nobody to discuss it with. Answer it.';
  return null;
}

/**
 * The owner chose *Let's discuss*. `text`: what the owner wrote, or null. The
 * question stops counting and its run stops waiting for an answer, because its
 * agent has to talk now; the question still holds its work (`holding`). It
 * can't be undone: only an answer, a replacement or a withdrawal ends it.
 */
export function start(
  w: WriteContext,
  deps: ServiceDeps,
  request: DiscussRequest,
  text: string | null,
): void {
  if (!deps.services().questions.several())
    throw new ToolError(
      'unavailable',
      'Discussing a question is not available yet. Nothing was changed.',
    );
  if (request.kind === 'packet') return startPacket(w, request.id, text);
  const q = w.require('questions', request.id) as StoredQuestion;
  const refusal = discussRefusal(q);
  if (refusal) throw new ToolError('conflict', `${refusal} Nothing was changed.`);
  // A new version, so a window that read the question before sees that it changed.
  w.update('questions', q.id, {
    discussion_at: w.now,
    discussion_text: text,
    discussion_told_at: null,
    revision: q.revision + 1,
  });
  // Its agent has to talk now, not wait: the run goes on unless another needed question holds it.
  const run = q.run_id ? getRun(w.db, q.run_id) : undefined;
  if (run?.state === 'needs_input' && !waitsForOwner(w, run.id))
    w.update('runs', run.id, { state: 'open' });
  const item = w.require('items', q.item_id) as { project_key: string };
  w.event({
    type: 'question.discussion_started',
    // No words of the owner here: an event is read more widely than the question.
    summary: `You asked to discuss ${q.asked_by}'s question: “${q.text.length > 200 ? `${q.text.slice(0, 199)}…` : q.text}”`,
    item_id: q.item_id,
    project_key: item.project_key,
    data: { question_id: q.id, run_id: q.run_id, with_text: text !== null },
    objects: [
      { kind: 'question', id: q.id },
      ...(q.run_id ? [{ kind: 'run' as const, id: q.run_id }] : []),
    ],
    // A talk can't be taken back; the owner can still answer after all.
    inverse: null,
  });
}

/** A review packet as a discussion reads it (DKT-657). */
export interface DiscussedPacket {
  id: string;
  item_id: string;
  round: number;
  state: 'open' | 'decided' | 'withdrawn';
  discussion_at: string | null;
  discussion_text: string | null;
  discussion_told_at: string | null;
}

/** Why the review `p` can't be discussed now, or null when it can: open, not discussed yet. */
export function packetDiscussRefusal(
  p: Pick<DiscussedPacket, 'state' | 'discussion_at'>,
): string | null {
  if (p.state === 'withdrawn') return 'This review was withdrawn. It no longer needs a decision.';
  if (p.state === 'decided') return 'You already decided this review.';
  if (p.discussion_at !== null) return 'You are already discussing this review.';
  return null;
}

/**
 * *Let's discuss* on a review (DKT-657): the packet stays open, so it still holds
 * its ticket or release and its items stay undecided; it only stops counting.
 * Nothing about the item moves. As on a question, it can't be undone.
 */
function startPacket(w: WriteContext, id: string, text: string | null): void {
  const p = w.require('packets', id) as unknown as DiscussedPacket;
  const refusal = packetDiscussRefusal(p);
  if (refusal) throw new ToolError('conflict', `${refusal} Nothing was changed.`);
  // `version` rises with the write, so a page that read the review before sees that it changed.
  w.update('packets', p.id, {
    discussion_at: w.now,
    discussion_text: text,
    discussion_told_at: null,
  });
  const item = requireItem(w.db, p.item_id);
  w.event({
    type: 'packet.discussion_started',
    // No words of the owner here: an event is read more widely than the review.
    summary: `You asked to discuss the review of ${item.id} (round ${p.round}): “${item.title.length > 200 ? `${item.title.slice(0, 199)}…` : item.title}”`,
    item_id: item.id,
    project_key: item.project_key,
    data: { packet_id: p.id, round: p.round, with_text: text !== null },
    objects: [{ kind: 'packet', id: p.id }],
    inverse: null,
  });
}

/**
 * Does nothing when the request isn't being discussed. Returns what undoing
 * restores, so Undo of an answer brings the discussion back. Takes no `deps`:
 * closing an item has none to give. What the owner wrote stays stored.
 */
export function end(w: WriteContext, request: DiscussRequest, _how: DiscussionEnd): InverseOp[] {
  const table = request.kind === 'question' ? 'questions' : 'packets';
  const row = w.get(table, request.id) as { discussion_at: string | null } | undefined;
  if (!row || row.discussion_at === null) return [];
  return [w.update(table, request.id, { discussion_at: null, discussion_told_at: null })];
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** What a mutating call tells the agent when the owner chose *Let's discuss* (DKT-608). */
export function discussionNotice(
  q: Pick<StoredQuestion, 'text' | 'item_id' | 'discussion_text'>,
): string {
  // All the owner wrote: it is what the agent has to talk about.
  const words = q.discussion_text ? ` They wrote: “${q.discussion_text}”.` : '';
  return (
    `The owner wants to talk about your question “${clip(q.text, 200)}” on ${q.item_id}.${words}` +
    " Talk in the epic's chat if you have one, then ask again with replaces and agreed, or withdraw it with a reason."
  );
}

/**
 * Only the run that leads the asking item now (following takeovers) is told,
 * and only when it may read the question. Any other run, a former lead
 * included, sees the discussion in its reads but leaves the mark alone.
 */
function mayTell(
  r: ReadContext,
  deps: ServiceDeps,
  caller: QuestionCaller,
  q: StoredQuestion,
): boolean {
  return leadsAskingItem(r.db, r.actor, q, r.now) && mayRead(r, deps, caller, q);
}

/** The discussions this caller may read and wasn't told of yet: the items of its run and their tickets. */
function untold(r: ReadContext, deps: ServiceDeps, caller: QuestionCaller): StoredQuestion[] {
  const run = caller.run;
  if (!run || !severalOn(r.db)) return [];
  const rows = r.db.sqlite
    .prepare(
      `SELECT q.* FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.discussion_at IS NOT NULL AND q.discussion_told_at IS NULL
         AND q.answered_at IS NULL AND q.withdrawn_at IS NULL
         AND (q.run_id = ? OR i.id = ? OR i.epic_id = ?)
       ORDER BY q.discussion_at, q.id`,
    )
    .all(run.id, run.item_id, run.item_id) as StoredQuestion[];
  return rows.filter((q) => mayTell(r, deps, caller, q));
}

/**
 * Mark these discussions as told, each once, to a caller that may read them.
 * Bookkeeping, not an event, as an answer given (`delivery.give`).
 */
export function markTold(
  r: ReadContext,
  deps: ServiceDeps,
  ids: readonly string[],
  caller: QuestionCaller,
): void {
  const sql = r.db.sqlite;
  const get = sql.prepare(
    `SELECT * FROM questions WHERE id = ? AND discussion_at IS NOT NULL
     AND discussion_told_at IS NULL AND answered_at IS NULL AND withdrawn_at IS NULL`,
  );
  const mark = sql.prepare('UPDATE questions SET discussion_told_at = ? WHERE id = ?');
  for (const id of ids) {
    const q = get.get(id) as StoredQuestion | undefined;
    if (q && mayTell(r, deps, caller, q)) mark.run(r.now, q.id);
  }
}

/** What a mutating call tells the agent when the owner chose *Let's discuss* on its review (DKT-657). */
export function packetDiscussionNotice(
  p: Pick<DiscussedPacket, 'id' | 'item_id' | 'round' | 'discussion_text'>,
): string {
  const words = p.discussion_text ? ` They wrote: “${p.discussion_text}”.` : '';
  return (
    `The owner wants to talk about the review of ${p.item_id} (round ${p.round}) before deciding it.${words}` +
    ` Talk in the epic's chat if you have one, then submit a new packet with agreed, or withdraw this one with withdraw_decision (packet_id ${p.id}, reason).`
  );
}

/**
 * The open reviews under discussion that this caller answers for
 * (`rights.leadsReviewedItem`) and wasn't told of: of its run's item and that
 * item's tickets.
 */
function untoldPackets(r: ReadContext, caller: QuestionCaller): DiscussedPacket[] {
  const run = caller.run;
  if (!run || !severalOn(r.db)) return [];
  return (
    r.db.sqlite
      .prepare(
        `SELECT p.id, p.item_id, p.round, p.state, p.discussion_at, p.discussion_text,
                p.discussion_told_at
         FROM packets p JOIN items i ON i.id = p.item_id
         WHERE p.state = 'open' AND p.discussion_at IS NOT NULL AND p.discussion_told_at IS NULL
           AND (i.id = ? OR i.epic_id = ?)
         ORDER BY p.discussion_at, p.id`,
      )
      .all(run.item_id, run.item_id) as DiscussedPacket[]
  ).filter((p) => leadsReviewedItem(r.db, r.actor, p.item_id, r.now));
}

/** Mark these reviews' discussions as told, each once, to the run that answers for them. */
export function markPacketsTold(r: ReadContext, ids: readonly string[]): void {
  const sql = r.db.sqlite;
  const get = sql.prepare(
    `SELECT item_id FROM packets WHERE id = ? AND state = 'open'
     AND discussion_at IS NOT NULL AND discussion_told_at IS NULL`,
  );
  const mark = sql.prepare('UPDATE packets SET discussion_told_at = ? WHERE id = ?');
  for (const id of ids) {
    const p = get.get(id) as { item_id: string } | undefined;
    if (p && leadsReviewedItem(r.db, r.actor, p.item_id, r.now)) mark.run(r.now, id);
  }
}

/**
 * The notices for the discussions this caller wasn't told of, questions and
 * reviews, marked told. A mutating call adds them to its `warnings`, so a
 * heartbeat is enough.
 */
export function tellDiscussions(
  r: ReadContext,
  deps: ServiceDeps,
  caller: QuestionCaller,
): string[] {
  const due = untold(r, deps, caller);
  const reviews = untoldPackets(r, caller);
  if (due.length > 0)
    markTold(
      r,
      deps,
      due.map((q) => q.id),
      caller,
    );
  if (reviews.length > 0)
    markPacketsTold(
      r,
      reviews.map((p) => p.id),
    );
  return [...due.map(discussionNotice), ...reviews.map(packetDiscussionNotice)];
}

/** A discussion nothing ended for a day (FR-029). */
export interface QuietDiscussion {
  question: StoredQuestion;
  /** When it became quiet: a day after the owner asked to talk. */
  quiet_since: string;
}

/**
 * The open questions of these items that the owner asked to discuss a day ago
 * or more, oldest first. Worked out when read; nothing is scheduled. With
 * several questions off a stored discussion is ignored, as everywhere.
 */
export function quietDiscussions(
  r: { db: Db; now: string },
  itemIds: readonly string[],
): QuietDiscussion[] {
  if (itemIds.length === 0 || !severalOn(r.db)) return [];
  const before = new Date(Date.parse(r.now) - DISCUSSION_QUIET_MS).toISOString();
  return (
    r.db.sqlite
      .prepare(
        `SELECT * FROM questions WHERE answered_at IS NULL AND withdrawn_at IS NULL
         AND discussion_at IS NOT NULL AND discussion_at <= ?
         AND item_id IN (SELECT value FROM json_each(?))
         ORDER BY discussion_at, id`,
      )
      .all(before, JSON.stringify(itemIds)) as StoredQuestion[]
  ).map((question) => ({
    question,
    quiet_since: new Date(Date.parse(question.discussion_at!) + DISCUSSION_QUIET_MS).toISOString(),
  }));
}
