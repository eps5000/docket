/**
 * *Let's discuss* (DKT-306), on a question or a review packet: it stops being
 * counted, still holds its work, and only ends in an answer, a new request
 * that lists what was agreed, or a withdrawal. DKT-608 fills it for questions
 * (also outcomes and planning approvals), DKT-657 for packets.
 *
 * A request is in discussion while `discussion_at` is set and it is open.
 * `discussion_text` keeps what the owner wrote, also after the talk ended.
 * The agent learns of it through the event (its waits and its Docket chat
 * wake on it) and through its reads, which show the words only to an agent
 * that may read the question (`questionsFor`, `rights.mayRead`).
 */
import { ToolError, type DiscussRequest } from '@docket/shared';
import type { Db } from '../../db/client.js';
import type { ServiceDeps } from '../contracts.js';
import type { InverseOp, WriteContext } from '../write.js';
import { getRun } from '../model.js';
import { waitsForOwner } from './delivery.js';
import { askedBy } from './rights.js';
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
  if (request.kind === 'packet')
    throw new ToolError(
      'unavailable',
      'Discussing a review is not available yet. Nothing was changed.',
    );
  const q = w.require('questions', request.id) as StoredQuestion;
  const refusal = discussRefusal(q);
  if (refusal) throw new ToolError('conflict', `${refusal} Nothing was changed.`);
  // A new version, so a window that read the question before sees that it changed.
  w.update('questions', q.id, {
    discussion_at: w.now,
    discussion_text: text,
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

/**
 * Does nothing when the request isn't being discussed. Returns what undoing
 * restores, so Undo of an answer brings the discussion back. Takes no `deps`:
 * closing an item has none to give. What the owner wrote stays stored.
 */
export function end(w: WriteContext, request: DiscussRequest, _how: DiscussionEnd): InverseOp[] {
  const table = request.kind === 'question' ? 'questions' : 'packets';
  const row = w.get(table, request.id) as { discussion_at: string | null } | undefined;
  if (!row || row.discussion_at === null) return [];
  return [w.update(table, request.id, { discussion_at: null })];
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
