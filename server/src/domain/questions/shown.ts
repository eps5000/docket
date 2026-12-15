/**
 * What an agent's read shows of an item's questions (DKT-649): `get_item`,
 * `get_context` and `recovery_report` all ask `questionsFor`, and only the
 * answers that are still in the finished reply (`answersIn`) are marked as given.
 */
import type { AgentQuestion, QuestionState } from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { choiceField } from '../question-form.js';
import { isReady, reachOf, readyAnswers, toldAnswer, unreadAnswers } from './delivery.js';
import { mayRead, type QuestionCaller } from './rights.js';
import { several } from './rules.js';
import { factsOf, openByUrgency, stateOf, type StoredQuestion } from './state.js';

const URGENCY: readonly QuestionState[] = ['needed', 'discussion', 'waiting'];

/**
 * DKT-608: what the owner wrote when they chose *Let's discuss*, for an agent
 * that may read the question; others learn only that it is discussed.
 */
const discussionOf = (q: StoredQuestion, readable: boolean) => ({
  started_at: q.discussion_at!,
  text: readable ? q.discussion_text : null,
});

/** The questions part of one agent read. */
export interface QuestionsShown {
  open_question: AgentQuestion | null;
  /** Only with more than one question. */
  questions?: AgentQuestion[];
}

/**
 * What `get_item`, `get_context` and `recovery_report` show of an item's
 * questions, and the answers the caller may have now (`ready`, by question).
 *
 * The list has the ready answers, the open questions by urgency, and the
 * answers that are for another agent, without what they say. `open_question` is
 * the most urgent open one; without any, an answer. With several questions off
 * there is no list: the oldest ready answer comes before the open question, one
 * per read (DKT-400).
 */
export function questionsFor(
  r: ReadContext,
  deps: ServiceDeps,
  itemId: string,
  caller: QuestionCaller,
): { shown: QuestionsShown; ready: string[] } {
  const unread = unreadAnswers(r, itemId);
  const open = openByUrgency(r, itemId);
  const view = (q: StoredQuestion, answer: boolean): AgentQuestion => ({
    id: q.id,
    text: q.text,
    asked_at: q.created_at,
    // A changed answer says so to an agent that had the old one (DKT-668).
    answer: answer ? (r.actor.kind === 'owner' ? q.answer : toldAnswer(r, q)) : null,
    answered_at: q.answered_at,
    ...choiceField(answer ? q.answer_choice : null),
  });
  if (r.actor.kind === 'owner') {
    // The owner may revisit the answer they wrote: the newest question, as it is.
    const newest = [...unread, ...open.map((o) => o.question)].sort(
      (a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
    )[0];
    return { shown: { open_question: newest ? view(newest, true) : null }, ready: [] };
  }
  const ready = readyAnswers(r, deps, itemId, caller).map((a) => a.question_id);
  const mine = unread.filter((q) => ready.includes(q.id));
  // DKT-650: an answer that isn't ready yet is still open for every agent.
  const saving = unread.filter((q) => !isReady(r, deps, q));
  const others = unread.filter((q) => !ready.includes(q.id) && !saving.includes(q));
  if (!several(deps)) {
    // Every saved answer is ready at once with the switch off.
    const one = mine[0] ?? open[0]?.question ?? others.at(-1);
    return { shown: { open_question: one ? view(one, ready.includes(one.id)) : null }, ready };
  }
  const entry = (q: StoredQuestion, state: QuestionState, answer = false) => {
    // A reach the owner made smaller is part of the answer.
    const reach = answer ? reachOf(q) : q.reach;
    return {
      ...view(q, answer),
      ...(reach ? { reach } : {}),
      state,
      ...(state === 'discussion' && q.discussion_at !== null
        ? { discussion: discussionOf(q, mayRead(r, deps, caller, q)) }
        : {}),
    };
  };
  const unanswered = (q: StoredQuestion) => ({ ...q, answered_at: null, answer: null });
  const stillOpen = [
    ...open,
    ...saving.map((q) => {
      const asked = unanswered(q);
      return { question: asked, state: stateOf(asked, factsOf(r, q), r.now).state };
    }),
  ].sort(
    (a, b) =>
      URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state) ||
      a.question.created_at.localeCompare(b.question.created_at) ||
      a.question.id.localeCompare(b.question.id),
  );
  const questions = [
    ...mine.map((q) => entry(q, 'answered', true)),
    ...stillOpen.map((o) => entry(o.question, o.state)),
    ...others.map((q) => entry(q, 'answered')),
  ];
  const urgent = questions.find((q) => q.state !== 'answered') ?? questions[0];
  if (!urgent) return { shown: { open_question: null }, ready };
  // Needed or answered is what a question is without a word about it.
  const { state, ...plain } = urgent;
  const open_question = ['needed', 'answered'].includes(state) ? plain : urgent;
  return {
    shown: { open_question, ...(questions.length > 1 ? { questions } : {}) },
    ready,
  };
}

/**
 * DKT-608: the discussed questions in this part of a finished reply. Their
 * agent counts as told (`markTold` checks that it may read them).
 */
export function discussionsIn(shown: {
  open_question?: AgentQuestion | null | undefined;
  questions?: AgentQuestion[] | undefined;
}): string[] {
  const seen = [...(shown.questions ?? []), ...(shown.open_question ? [shown.open_question] : [])];
  return [...new Set(seen.filter((q) => q.discussion !== undefined).map((q) => q.id))];
}

/**
 * The questions whose answer is in this part of a finished reply. Only these are
 * marked as given (`markDelivered`), so an answer that was left out stays unread.
 */
export function answersIn(shown: {
  open_question?: AgentQuestion | null | undefined;
  questions?: AgentQuestion[] | undefined;
}): string[] {
  const seen = [...(shown.questions ?? []), ...(shown.open_question ? [shown.open_question] : [])];
  return [...new Set(seen.filter((q) => q.answer !== null).map((q) => q.id))];
}
