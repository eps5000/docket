/**
 * What one answer window shows (DKT-306): the open questions of an epic and
 * its tickets, needed now first, then those that can wait, each group in the
 * order asked. DKT-651 reads it; DKT-653 adds what a rule affects and replaces,
 * and when *Only this epic* is offered; DKT-608 when *Let's discuss* is; DKT-668
 * that a saved answer can be changed; DKT-656 what changed while the owner was
 * reading; DKT-655 when *Answer later* is, and the tickets it offers.
 */
import {
  WAITS_FOR_LATER,
  isRuleReach,
  type ItemAnswer,
  type QuestionEntryItem,
  type QuestionSet,
  type SavedAnswer,
} from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { epicChatHosted } from '../epic-chat.js';
import { requireItem, type ItemRow } from '../model.js';
import { planningDocumentLinks } from '../planning-document-links.js';
import { formatNone, isNoneAnswer, parseQuestionChoice } from '../question-form.js';
import { affectedEpics, replacedBy } from './affected.js';
import { answerRefusal } from './answers.js';
import { nextReadyAt, unsent } from './delivery.js';
import { discussRefusal } from './discuss.js';
import { laterOf, laterTickets } from './later.js';
import { recommendRefusals } from './recommend.js';
import { questionFormNow, several } from './rules.js';
import { factsOf, kindOf, stateOf, type StoredQuestion } from './state.js';

/** A run in one of these states can still get its answer itself. */
const WORKING_RUNS: readonly string[] = ['open', 'needs_input', 'parked'];

/** How a saved "None of these" starts; what follows is the owner's own text. */
const NONE_NOTE = `${formatNone(undefined)} Note: `;

/** The owner's saved answer, or null. */
function savedAnswer(q: StoredQuestion): SavedAnswer | null {
  if (q.answered_at === null) return null;
  const none = isNoneAnswer(q.answer_choice);
  const text = q.answer ?? '';
  const choice = parseQuestionChoice(q.answer_choice);
  return {
    text,
    choice,
    none,
    // DKT-668: what the owner wrote, so a change starts from it.
    note: none
      ? text.startsWith(NONE_NOTE)
        ? text.slice(NONE_NOTE.length)
        : null
      : (choice?.note ?? null),
    reach: q.answer_reach ?? q.reach,
    answered_at: q.answered_at,
    given: q.read_by_agent_at !== null,
  };
}

/** How many answers the item page lists; older ones stay in Decisions. */
const ITEM_ANSWERS = 20;

/**
 * The owner's answers on this ticket or epic, newest first, each with whether
 * it can still be changed (DKT-668). Withdrawn answers aren't listed.
 */
export function itemAnswers(r: ReadContext, itemId: string): ItemAnswer[] {
  const rows = r.db.sqlite
    .prepare(
      `SELECT * FROM questions
        WHERE item_id = ? AND answered_at IS NOT NULL AND withdrawn_at IS NULL
        ORDER BY answered_at DESC, id DESC LIMIT ${ITEM_ANSWERS}`,
    )
    .all(itemId) as StoredQuestion[];
  return rows.map((q) => ({
    question_id: q.id,
    item_id: q.item_id,
    question: q.text,
    version: q.revision,
    answer: savedAnswer(q)!,
    can_change: answerRefusal(r, q) === null,
  }));
}

function entry(
  r: ReadContext,
  q: StoredQuestion & { item_title: string },
  documents: QuestionEntryItem['documents'],
  /** The set is an epic's; false for a ticket without one. */
  inEpic: boolean,
  project: string,
  /** Several questions are on: *Let's discuss* can be offered. */
  on: boolean,
  /** The epic's lead works in its Docket chat (`epicChatHosted`). */
  chat: () => boolean,
  /** *Answer later* (DKT-655): the set's epic and the tickets it offers. */
  later: { top: Pick<ItemRow, 'id' | 'type'>; tickets: QuestionSet['tickets'] },
): QuestionEntryItem {
  const sql = r.db.sqlite;
  // DKT-648: outcomes to confirm as they stand now.
  const form = questionFormNow(r, q);
  const kind = kindOf(q);
  const { state, reason } = stateOf(q, factsOf(r, q), r.now);
  const titleOf = (id: string) =>
    (sql.prepare('SELECT title FROM items WHERE id = ?').get(id) as { title: string } | undefined)
      ?.title ?? null;
  const asker = q.run_id
    ? (sql.prepare('SELECT state FROM runs WHERE id = ?').get(q.run_id) as
        { state: string } | undefined)
    : undefined;
  const refusal = answerRefusal(r, q);
  return {
    id: q.id,
    version: q.revision,
    item_id: q.item_id,
    item_title: q.item_title,
    kind,
    state,
    needed_reason: reason,
    text: q.text,
    form,
    ...(documents ? { documents } : {}),
    asked_by: q.asked_by,
    asked_at: q.created_at,
    asker_gone: !!asker && !WORKING_RUNS.includes(asker.state),
    reach: q.reach,
    rule: isRuleReach(q.reach)
      ? {
          text: q.rule ?? '',
          affected: affectedEpics(r, q.reach, project),
          replaces: replacedBy(r, q.rule_replaces),
        }
      : null,
    waits_for:
      q.waits_for === null
        ? null
        : q.waits_for === WAITS_FOR_LATER
          ? { item_id: null, title: null }
          : { item_id: q.waits_for, title: titleOf(q.waits_for) },
    discussion:
      q.discussion_at === null
        ? null
        : { started_at: q.discussion_at, text: q.discussion_text, chat: chat() },
    agreed: q.agreed ? (JSON.parse(q.agreed) as string[]) : [],
    replaces: q.replaces_id,
    answer: savedAnswer(q),
    closed:
      q.withdrawn_at === null
        ? null
        : {
            at: q.withdrawn_at,
            by: q.withdrawn_by ?? '',
            reason: q.withdrawn_reason ?? '',
            replaced_by:
              (
                sql.prepare('SELECT id FROM questions WHERE replaces_id = ?').get(q.id) as
                  { id: string } | undefined
              )?.id ?? null,
          },
    can: {
      answer: refusal === null,
      answer_refusal: refusal,
      // A rule can be limited to its epic; a permission never sets a rule (DKT-647).
      only_epic: refusal === null && kind === 'rule' && inEpic,
      // DKT-652: set for the whole window at once, in `questionSet`.
      recommendation: false,
      ...laterOf(r, q, state, on, later.top, later.tickets),
      discuss: on && discussRefusal(q) === null,
    },
  };
}

/**
 * The set of `itemId`'s epic, or of the ticket itself without one: its open
 * questions and, with several questions on, the saved answers that still wait
 * to be sent, so the last page lists every answer (DKT-652). `openOn`: also
 * this question of it, when it is answered (with its answer) or closed (with
 * why).
 */
export function questionSet(
  r: ReadContext,
  deps: ServiceDeps,
  itemId: string,
  openOn?: string,
): QuestionSet {
  const sql = r.db.sqlite;
  const item = requireItem(r.db, itemId);
  const top = item.type !== 'Epic' && item.epic_id ? requireItem(r.db, item.epic_id) : item;
  const on = several(deps);
  // A held answer is one `delivery.unsent` would send; Needs you counts the same ones.
  const rows = sql
    .prepare(
      `SELECT q.*, i.title AS item_title FROM questions q JOIN items i ON i.id = q.item_id
       WHERE (i.id = @top OR i.epic_id = @top)
         AND ((q.answered_at IS NULL AND q.withdrawn_at IS NULL) OR q.id = @openOn
           OR (@on = 1 AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL
             AND q.read_by_agent_at IS NULL AND q.answer_ready_at IS NULL))
       ORDER BY q.created_at, q.id`,
    )
    .all({ top: top.id, openOn: openOn ?? null, on: on ? 1 : 0 }) as (StoredQuestion & {
    item_title: string;
  })[];
  const documents = planningDocumentLinks(
    r.db,
    rows.map((q) => ({ itemId: q.item_id, questionId: q.id })),
  );
  // DKT-655: the tickets *Answer later* offers, by the same `stateOf` that says when one is next.
  const tickets = on ? laterTickets(r, top) : [];
  let hosted: boolean | undefined;
  const chat = () => (hosted ??= top.type === 'Epic' && epicChatHosted(r.db, top.id));
  const questions = rows.map((q) => {
    const links = documents.get(q.id);
    return entry(r, q, links && [...links], top.type === 'Epic', top.project_key, on, chat, {
      top,
      tickets,
    });
  });
  // DKT-652: the same test as the route that takes it, over the same questions.
  recommendRefusals(
    r,
    deps,
    rows.map((q, i) => ({ q, state: questions[i]!.state })),
  ).forEach((refusal, i) => {
    questions[i]!.can.recommendation = refusal === null;
  });
  const waiting = (q: QuestionEntryItem) => Number(q.state === 'waiting');
  return {
    item_id: top.id,
    title: top.title,
    project: top.project_key,
    questions: questions.sort((a, b) => waiting(a) - waiting(b)),
    tickets,
    can: { several: on, later: on, discuss: on },
    // What *Send* would send; Needs you's *Send these now* counts the same.
    unsent: on ? unsent(r, top.id).length : 0,
    next_ready_at: nextReadyAt(r, deps, top.id),
  };
}
