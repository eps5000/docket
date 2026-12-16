/**
 * *Answer later* (DKT-306; DKT-655): the owner puts a question that is needed
 * now off until a ticket of its epic that hasn't started. It then waits for
 * that ticket, as a question an agent asked with `can_wait` does: `waits_for`
 * is the one waiting mechanism, and `stateOf` (state.ts) says when the ticket
 * is next and the question is needed again, with the reason. Nothing is
 * scheduled.
 *
 * Which tickets can be picked is worked out by the same `stateOf`: a ticket of
 * the epic that hasn't started and isn't next yet, so the question really
 * leaves the count. The window offers those (`laterTickets`) and the write
 * checks them again.
 */
import {
  ToolError,
  WAITS_FOR_LATER,
  type QuestionEntryItem,
  type QuestionKind,
  type QuestionNeededReason,
  type QuestionSet,
  type QuestionState,
} from '@docket/shared';
import type { ServiceDeps } from '../contracts.js';
import { getRun, requireItem, type ItemRow } from '../model.js';
import type { InverseOp, WriteContext } from '../write.js';
import { quote, saved } from './answers.js';
import { waitsForOwner } from './delivery.js';
import { askedBy } from './rights.js';
import { factsOf, kindOf, stateOf, type QuestionRead, type StoredQuestion } from './state.js';

/** The kinds that can wait for a ticket: an agent's question, not a planning request (FR-025). */
const LATER_KINDS: readonly QuestionKind[] = ['plain', 'rule', 'permission'];

/** A ticket's status before anyone started it. */
const NOT_STARTED = ['inbox', 'planning', 'ready'] as const;

const NOTHING = 'Nothing was changed.';

/** The epic a question's item belongs to, or the item itself without one. */
function topOf(r: Pick<QuestionRead, 'db'>, itemId: string): ItemRow {
  const item = requireItem(r.db, itemId);
  return item.type !== 'Epic' && item.epic_id ? requireItem(r.db, item.epic_id) : item;
}

/** A question of the epic that waits for `ticketId` would wait now: the ticket isn't next. */
function couldWait(r: QuestionRead, epicId: string, ticketId: string): boolean {
  const asIf = {
    withdrawn_at: null,
    answered_at: null,
    answer_ready_at: null,
    discussion_at: null,
    waits_for: ticketId,
  };
  return (
    stateOf(asIf, factsOf(r, { item_id: epicId, waits_for: ticketId }), r.now).state === 'waiting'
  );
}

/**
 * The tickets a question of `top` can be put off until: in the epic, not
 * archived, not started, and not next yet by the epic's graph. Empty for a
 * ticket without an epic.
 */
export function laterTickets(
  r: QuestionRead,
  top: Pick<ItemRow, 'id' | 'type'>,
): QuestionSet['tickets'] {
  if (top.type !== 'Epic') return [];
  const tickets = r.db.sqlite
    .prepare(
      `SELECT id AS item_id, title FROM items
       WHERE epic_id = ? AND type <> 'Epic' AND archived_at IS NULL
         AND status IN (SELECT value FROM json_each(?))
       ORDER BY created_at, id`,
    )
    .all(top.id, JSON.stringify(NOT_STARTED)) as QuestionSet['tickets'];
  return tickets.filter((t) => couldWait(r, top.id, t.item_id));
}

/**
 * A question tied to a ticket, by the owner (*Answer later*) or by the agent
 * (`can_wait`), stays tied to it: putting it off until a later ticket would let
 * the first go on without its answer. "later" (planning only) is no ticket, so
 * such a question can be put off once planning is over. One rule for the offer
 * and the write.
 */
const tiedToTicket = (q: Pick<StoredQuestion, 'waits_for'>): boolean =>
  q.waits_for !== null && q.waits_for !== WAITS_FOR_LATER;

/** What became of the ticket a question needed again waits for. */
const TIED_TICKET: Partial<Record<QuestionNeededReason, string>> = {
  ticket_next: 'is next now',
  ticket_unblocked: 'is next now',
  ticket_started: 'has started',
  ticket_done: 'is done',
  ticket_canceled: 'was canceled',
  ticket_left_epic: 'is no longer a ticket of this epic',
};

/**
 * *Answer later* is offered for `q`: several questions are on, it is open, not
 * discussed, needed now, a kind that can wait, and not tied to a ticket.
 */
export function laterOffered(
  q: Pick<
    StoredQuestion,
    'answered_at' | 'withdrawn_at' | 'discussion_at' | 'form' | 'reach' | 'waits_for'
  >,
  state: QuestionState,
  on: boolean,
): boolean {
  return (
    on &&
    q.answered_at === null &&
    q.withdrawn_at === null &&
    q.discussion_at === null &&
    state === 'needed' &&
    LATER_KINDS.includes(kindOf(q)) &&
    !tiedToTicket(q)
  );
}

/**
 * Why *Answer later* isn't possible for an offered question, or null when a
 * ticket can be picked. `tickets`: the set's `laterTickets`.
 */
export function laterRefusal(
  r: Pick<QuestionRead, 'db'>,
  q: Pick<StoredQuestion, 'item_id'>,
  top: Pick<ItemRow, 'id' | 'type'>,
  tickets: QuestionSet['tickets'],
): string | null {
  if (tickets.some((t) => t.item_id !== q.item_id)) return null;
  if (top.type !== 'Epic')
    return 'Answer later isn’t possible: this ticket has no epic, so no later ticket can wait for the answer.';
  const any = r.db.sqlite
    .prepare("SELECT 1 FROM items WHERE epic_id = ? AND type <> 'Epic' AND archived_at IS NULL")
    .get(top.id);
  return any
    ? 'Answer later isn’t possible: every ticket of this epic has started or is next already.'
    : 'Answer later isn’t possible: this epic has no tickets yet.';
}

/** Why `q` can't be put off until `ticketId`, or null when it can. */
function putOffRefusal(
  w: WriteContext,
  q: StoredQuestion,
  ticketId: string,
): { code: 'conflict' | 'not_found'; message: string } | null {
  const conflict = (message: string) => ({
    code: 'conflict' as const,
    message: `${message} ${NOTHING}`,
  });
  if (q.withdrawn_at !== null)
    return conflict('This question was withdrawn. It no longer needs an answer.');
  if (q.answered_at !== null) return conflict('You already answered this question.');
  if (q.discussion_at !== null)
    return conflict(
      'You are discussing this question, so it can’t wait for a ticket. Answer it, or let the agent ask again.',
    );
  const kind = kindOf(q);
  if (!LATER_KINDS.includes(kind))
    return conflict(
      askedBy(kind) === 'docket'
        ? 'Docket asked this question itself, so it can’t wait for a ticket. Answer it now.'
        : 'A planning request can’t wait for a ticket: planning goes on only after it. Answer it now.',
    );
  const status = stateOf(q, factsOf(w, q), w.now);
  if (status.state !== 'needed')
    return conflict(
      q.waits_for === WAITS_FOR_LATER
        ? 'This question already waits until planning is over. Answer it whenever you like.'
        : `This question already waits for ${q.waits_for}. Answer it whenever you like.`,
    );
  if (tiedToTicket(q))
    return conflict(
      `This waits for ${q.waits_for}, which ${(status.reason && TIED_TICKET[status.reason]) ?? 'is next now'}. Answer it now.`,
    );
  const top = topOf(w, q.item_id);
  if (top.type !== 'Epic')
    return conflict(
      'This ticket has no epic, so no later ticket can wait for the answer. Answer it now.',
    );
  const ticket = w.db.sqlite
    .prepare('SELECT id, type, status, epic_id, archived_at FROM items WHERE id = ?')
    .get(ticketId) as
    Pick<ItemRow, 'id' | 'type' | 'status' | 'epic_id' | 'archived_at'> | undefined;
  if (!ticket)
    return {
      code: 'not_found',
      message: `No ticket ${ticketId}. Pick a ticket of ${top.id} that hasn’t started. ${NOTHING}`,
    };
  if (ticket.type === 'Epic' || ticket.epic_id !== top.id)
    return conflict(
      `${ticketId} is not a ticket of ${top.id}. Pick one of its tickets that hasn’t started.`,
    );
  const over =
    ticket.archived_at !== null
      ? 'is archived'
      : ticket.status === 'done'
        ? 'is done'
        : ticket.status === 'canceled'
          ? 'was canceled'
          : (NOT_STARTED as readonly string[]).includes(ticket.status)
            ? null
            : 'has started';
  if (over)
    return conflict(
      `${ticketId} ${over}, so it can’t wait for this answer. Pick a ticket that hasn’t started, or answer it now.`,
    );
  if (ticket.id === q.item_id)
    return conflict(
      `This question is on ${ticketId} itself, so ${ticketId} needs it now. Pick a later ticket.`,
    );
  if (!couldWait(w, top.id, ticketId))
    return conflict(
      `${ticketId} is next already, so this answer would be needed again at once. Pick a later ticket, or answer it now.`,
    );
  return null;
}

/**
 * The owner chose *Answer later* with `ticketId`: the question waits for it
 * (`waits_for`, through `saved`, which raises the version), so it leaves the
 * count and holds only that ticket. Its run goes on unless another needed
 * question holds it, and `question.wait_set` tells the agent: its waits end
 * and its epic's chat wakes. Undo restores both. It is still open, so the owner
 * can answer it at any time.
 */
export function putOff(
  w: WriteContext,
  deps: ServiceDeps,
  question: StoredQuestion,
  ticketId: string,
): void {
  if (!deps.services().questions.several())
    throw new ToolError('unavailable', `Answer later is not available yet. ${NOTHING}`);
  const refusal = putOffRefusal(w, question, ticketId);
  if (refusal) throw new ToolError(refusal.code, refusal.message);
  const inverse: InverseOp[] = [saved(w, question, { waits_for: ticketId })];
  const run = question.run_id ? getRun(w.db, question.run_id) : undefined;
  if (run?.state === 'needs_input' && !waitsForOwner(w, run.id))
    inverse.push(w.update('runs', run.id, { state: 'open' }));
  const item = requireItem(w.db, question.item_id);
  const ticket = requireItem(w.db, ticketId);
  w.event({
    type: 'question.wait_set',
    summary: `You put off ${question.asked_by}'s question until ${ticket.id} ${ticket.title} is next: ${quote(question.text, 200)}`,
    item_id: question.item_id,
    project_key: item.project_key,
    data: { question_id: question.id, waits_for: ticketId, was: question.waits_for, by: 'owner' },
    objects: [
      { kind: 'question', id: question.id },
      ...(run ? [{ kind: 'run' as const, id: run.id }] : []),
    ],
    inverse,
  });
}

/** What the window's entry says about *Answer later* (`can.later`, `can.later_refusal`). */
export function laterOf(
  r: Pick<QuestionRead, 'db'>,
  q: StoredQuestion,
  state: QuestionState,
  on: boolean,
  top: Pick<ItemRow, 'id' | 'type'>,
  tickets: QuestionSet['tickets'],
): Pick<QuestionEntryItem['can'], 'later' | 'later_refusal'> {
  const later = laterOffered(q, state, on);
  return { later, later_refusal: later ? laterRefusal(r, q, top, tickets) : null };
}
