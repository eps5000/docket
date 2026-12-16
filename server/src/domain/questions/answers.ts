/**
 * Saving an answer (DKT-306): the first one, a changed one, or one narrowed to
 * this epic; also as *None of these* (DKT-651) and as *Only this epic*
 * (DKT-653). Changing (DKT-668) works while the item is open, except for the
 * answers that keep their own way back (`records.changeRefusal`). `undo` takes
 * the owner's last save back as their Undo does.
 */
import {
  ToolError,
  formatChoice,
  withChangeNote,
  type QuestionChoice,
  type QuestionKind,
  type SaveAnswerInput,
} from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { onGapsAnswer } from '../epic-readiness.js';
import { requireItem, type ItemRow } from '../model.js';
import { confirmGrant } from '../owner-grants.js';
import { choiceField, formatNone, parseQuestionForm, type NoneAnswer } from '../question-form.js';
import { onPlanningAnswer } from '../workflow/planning-approval.js';
import { onScopeAnswer, openPendingScopeQuestion } from '../workflow/scope.js';
import type { InverseOp, Row, WriteContext } from '../write.js';
import { answerIn, changeUndone, changedFrom, sendsAtOnce } from './delivery.js';
import { end } from './discuss.js';
import * as records from './records.js';
import { isRetired } from './retire.js';
import { outcomesChangedReason, several } from './rules.js';
import { kindOf, type StoredQuestion } from './state.js';

/**
 * Store a changed answer or question and raise its `revision`, the version the
 * owner's window sends back. Only this function raises it, so being sent to an
 * agent, read or relayed never makes the owner's open window out of date.
 * Undoing raises it again rather than going back, so a window that still shows
 * the undone answer can't match a later one.
 */
export function saved(
  w: WriteContext,
  question: Pick<StoredQuestion, 'id' | 'revision'>,
  set: Row,
): InverseOp {
  const inverse = w.update('questions', question.id, { ...set, revision: question.revision + 1 });
  return inverse.op === 'update'
    ? { ...inverse, set: { ...inverse.set, revision: question.revision + 2 } }
    : inverse;
}

/**
 * DKT-658: refuse anything sent to a request Docket retired with what changed,
 * before any other check, so no route says less (a version the page read is
 * older, or none was named).
 */
export function assertNotRetired(question: StoredQuestion): void {
  if (isRetired(question))
    throw new ToolError('conflict', retiredRefusal(question), { current: questionView(question) });
}

/** Refuse a window that read an older `version` (`revision`), with the question as it is now. */
export function assertCurrent(question: StoredQuestion, version: number): void {
  assertNotRetired(question);
  if (question.revision === version) return;
  throw new ToolError(
    'conflict',
    'This question changed while you read it. Your text is kept; nothing was saved.',
    {
      current: {
        id: question.id,
        version: question.revision,
        text: question.text,
        answer: question.answer,
        answered_at: question.answered_at,
        withdrawn_reason: question.withdrawn_reason,
      },
    },
  );
}

export interface SaveResult {
  kind: 'first' | 'changed' | 'narrowed';
  /** The question with the saved answer. */
  question: StoredQuestion;
  /** What *Undo* restores. */
  inverse: InverseOp[];
}

export const quote = (text: string, max = 80) =>
  `“${text.length > max ? `${text.slice(0, max - 1)}…` : text}”`;

export const questionView = (q: StoredQuestion) => ({
  id: q.id,
  text: q.text,
  asked_at: q.created_at,
  answer: q.answer,
  answered_at: q.answered_at,
  ...choiceField(q.answer_choice),
});

/**
 * DKT-658: why an answer to a request Docket retired is refused: who withdrew
 * it and what changed. Every save route says it (`save`, `recommend`).
 */
export function retiredRefusal(q: Pick<StoredQuestion, 'withdrawn_reason'>): string {
  return `Docket withdrew this request: ${q.withdrawn_reason ?? ''} Nothing was saved.`;
}

/**
 * Why the owner can't save an answer to `q`, or change the saved one; null when
 * they can. The window shows it.
 */
export function answerRefusal(r: Pick<ReadContext, 'db'>, q: StoredQuestion): string | null {
  if (q.answered_at !== null) return records.changeRefusal(r.db, q);
  if (isRetired(q)) return retiredRefusal(q);
  if (q.withdrawn_at !== null) return 'This question was withdrawn. It no longer needs an answer.';
  return null;
}

/** The other kinds need one of their own choices, because something happens with it. */
const TAKES_NONE: readonly QuestionKind[] = ['plain', 'rule'];

/**
 * Decision 47: what the owner's answer stores. A picked option is stored both
 * as a choice and as readable text, so text-only clients see it too. "None of
 * these" is no choice: it is stored with a mark of its own (`none`), and its
 * text says that nothing was chosen, with what the owner wrote.
 */
function resolveAnswer(
  q: StoredQuestion,
  input: {
    text?: string | undefined;
    option?: string | undefined;
    note?: string | undefined;
    none?: true | undefined;
  },
): { answer: string; choice: QuestionChoice | null; none?: NoneAnswer } {
  if (input.none) {
    if (!parseQuestionForm(q.form)?.options.length || !TAKES_NONE.includes(kindOf(q)))
      throw new ToolError(
        'validation',
        '“None of these” isn’t an answer to this question. Pick one of its choices or write your own answer.',
        { details: { fields: { none: 'only on an ordinary question with choices' } } },
      );
    return { answer: formatNone(input.text), choice: null, none: { none: true } };
  }
  if ((input.text === undefined) === (input.option === undefined)) {
    throw new ToolError('validation', 'Pick one of the options or write an answer.', {
      details: { fields: { text: 'pass text or option (one of the two)' } },
    });
  }
  if (input.text !== undefined) {
    if (input.note !== undefined) {
      throw new ToolError('validation', 'A note goes with a picked option. Put it in the answer.', {
        details: { fields: { note: 'only with option' } },
      });
    }
    return { answer: input.text, choice: null };
  }
  const options = parseQuestionForm(q.form)?.options ?? [];
  const picked = options.find((o) => o.label === input.option);
  if (!picked) {
    throw new ToolError(
      'validation',
      options.length > 0
        ? `“${input.option}” isn't one of this question's options. Reload and pick again.`
        : 'This question has no options. Write an answer instead.',
      { details: { fields: { option: 'not an option of this question' } } },
    );
  }
  const choice: QuestionChoice = {
    option: picked.label,
    recommended: picked.recommended === true,
    note: input.note ?? null,
  };
  return { answer: formatChoice(choice), choice };
}

/**
 * A rule is answered with one of its choices: its own words go in the note or
 * in *None of these*, so nothing is saved without a choice (FR-010). With
 * several questions switched off, today's dialog keeps its *Something else*. *Only this
 * epic* is the one smaller reach the owner can pick (FR-002, FR-003): on a rule
 * of an epic or one of its tickets, never on a permission or a plain question.
 * Returns the reach to store, or null when the question's reach holds.
 */
function narrowedReach(
  deps: ServiceDeps,
  q: StoredQuestion,
  item: ItemRow,
  input: Pick<SaveAnswerInput, 'reach' | 'option' | 'none'>,
): 'epic' | null {
  const rule = kindOf(q) === 'rule';
  const choices = parseQuestionForm(q.form)?.options.length ?? 0;
  if (rule && several(deps) && choices > 0 && input.option === undefined && !input.none)
    throw new ToolError(
      'validation',
      'This question sets a rule, so it needs one of its choices or “None of these”. Put your own words in the note.',
      { details: { fields: { option: 'pick a choice or none' } } },
    );
  if (input.reach === undefined) return null;
  const problem = !rule
    ? 'only on a question that sets a rule'
    : item.type !== 'Epic' && !item.epic_id
      ? 'only on a ticket in an epic'
      : null;
  if (problem)
    throw new ToolError(
      'validation',
      rule
        ? `“Only this epic” needs an epic, and ${item.id} has none. Answer it for the reach it asks. Nothing was saved.`
        : '“Only this epic” is only for a question that sets a rule. Answer it without reach. Nothing was saved.',
      { details: { fields: { reach: problem } } },
    );
  return input.reach;
}

/**
 * Save the owner's answer to `question`. `version` is the one the owner read
 * (`revision`); another one is refused as a `conflict` with the question as it
 * is now, and nothing is stored.
 */
export function save(
  w: WriteContext,
  deps: ServiceDeps,
  q: StoredQuestion,
  input: Omit<SaveAnswerInput, 'expected_version'>,
  version: number,
): SaveResult {
  assertCurrent(q, version);
  const item = requireItem(w.db, q.item_id);
  if (q.withdrawn_at !== null) {
    throw new ToolError(
      'conflict',
      // DKT-658: a retired request says what changed, in full.
      isRetired(q)
        ? retiredRefusal(q)
        : `This question was withdrawn: ${quote(q.withdrawn_reason ?? '', 200)} It no longer needs an answer.`,
      { current: questionView(q) },
    );
  }
  if (q.answered_at !== null) return change(w, deps, q, item, input);
  const narrowed = narrowedReach(deps, q, item, input);
  // DKT-648: outcomes that changed since the agent asked go back with why, before the owner's words.
  const reason = outcomesChangedReason(w, q, input.option);
  const said = reason ? { ...input, note: withChangeNote(reason, input.note ?? '') } : input;
  const { answer, choice, none } = resolveAnswer(q, said);
  const stored = choice ?? none;
  const questionForm = parseQuestionForm(q.form);
  const proposal = questionForm?.proposed_grant;
  const approving = proposal && choice?.option === proposal.approve_option;
  if ((approving && !input.grant) || (!approving && input.grant)) {
    throw new ToolError(
      'validation',
      approving
        ? 'Approval omitted the typed grant; reload this page, review the grant fields, and send the answer again.'
        : 'Only the proposed approval option can confirm a typed grant.',
    );
  }
  const inverse = saved(w, q, {
    answer,
    answer_choice: stored ? JSON.stringify(stored) : null,
    answered_at: w.now,
    ...(narrowed ? { answer_reach: narrowed } : {}),
  });
  const approvalInverses = onPlanningAnswer(
    w,
    deps,
    item.id,
    q.id,
    parseQuestionForm(q.form)?.form,
    choice,
  );
  // Decided before the answer counts: whether it goes now or waits for *Send* (DKT-650).
  const held = !sendsAtOnce(w, deps, q);
  const undoable = [
    inverse,
    ...approvalInverses,
    ...end(w, { kind: 'question', id: q.id }, { kind: 'answered' }),
    ...records.answered(w, deps, w.require('questions', q.id) as StoredQuestion),
  ];
  const answerSeq = w.event({
    type: 'question.answered',
    summary: narrowed
      ? `You answered ${q.asked_by}'s question for this epic only, so it sets no rule.`
      : `You answered ${q.asked_by}'s question.`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      question_id: q.id,
      run_id: q.run_id,
      ...(narrowed ? { reach: narrowed } : {}),
      ...(held ? { held: true } : {}),
    },
    objects: [{ kind: 'question', id: q.id }],
    inverse: undoable,
  });
  if (approving && input.grant) {
    confirmGrant(w, {
      ...input.grant,
      source_event_seq: answerSeq,
      source_version: 1,
      source_ref: q.id,
      source_kind: 'answer',
    });
  }
  const scopeDecision = questionForm?.scope_decision;
  if (scopeDecision)
    onScopeAnswer(
      w,
      deps,
      item.id,
      q.id,
      scopeDecision.ticket_id,
      choice?.option ?? null,
      choice?.note ?? null,
      answerSeq,
    );
  const kept = answerIn(w, deps, w.require('questions', q.id) as StoredQuestion);
  // Decision 58: "Approve with these gaps" on Docket's question approves them.
  onGapsAnswer(w, deps, item.id, parseQuestionForm(q.form), choice);
  if (item.type === 'Epic' && deps.config.engineWrites.includes('build'))
    openPendingScopeQuestion(w, item.id, deps.config);
  return {
    kind: narrowed ? 'narrowed' : 'first',
    question: w.require('questions', q.id) as StoredQuestion,
    inverse: [...undoable, ...kept],
  };
}

/**
 * Change the saved answer (FR-013). Before an agent has it, the new one simply
 * replaces it: the agent only ever gets the new one. After, it is the agent's
 * to read again, and its read says "changed" with the answer it had
 * (`changedFrom`); it goes as a new answer does, so the coordinator gets a new
 * relay (DKT-650). The decision follows (`records.changed`, FR-023).
 */
function change(
  w: WriteContext,
  deps: ServiceDeps,
  q: StoredQuestion,
  item: ItemRow,
  input: Omit<SaveAnswerInput, 'expected_version'>,
): SaveResult {
  const refusal = records.changeRefusal(w.db, q);
  if (refusal) throw new ToolError('forbidden', refusal, { current: questionView(q) });
  if (input.grant)
    throw new ToolError(
      'validation',
      'Only the proposed approval option can confirm a typed grant.',
    );
  const narrowed = narrowedReach(deps, q, item, input);
  const { answer, choice, none } = resolveAnswer(q, input);
  const stored = choice ?? none;
  const answerChoice = stored ? JSON.stringify(stored) : null;
  if (answer === q.answer && answerChoice === q.answer_choice && narrowed === q.answer_reach)
    throw new ToolError('validation', 'That is already your answer. Nothing was changed.', {
      details: { fields: { answer: 'the same as the saved one' } },
    });
  const given = q.read_by_agent_at !== null;
  // What the agent has: the answer it read, or what an earlier change still owes it.
  const from = given ? q.answer : changedFrom(w, q);
  const sent = !given && q.answer_ready_at !== null;
  const held = !sent && !sendsAtOnce(w, deps, q);
  const inverse = saved(w, q, {
    answer,
    answer_choice: answerChoice,
    answered_at: w.now,
    answer_reach: narrowed,
    // The agent had it: it reads it again, and it goes like a new answer, with a new relay.
    ...(given ? { read_by_agent_at: null, answer_ready_at: null, relay_id: null } : {}),
  });
  const after = w.require('questions', q.id) as StoredQuestion;
  const undoable = [inverse, ...records.changed(w, deps, q, after)];
  w.event({
    type: 'question.answered',
    summary: given
      ? `You changed your answer to ${q.asked_by}'s question. The agent is told.`
      : `You changed your answer to ${q.asked_by}'s question.`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      question_id: q.id,
      run_id: q.run_id,
      changed: true,
      ...(from !== null ? { changed_from: from } : {}),
      ...(narrowed ? { reach: narrowed } : {}),
      ...(held ? { held: true } : {}),
    },
    objects: [{ kind: 'question', id: q.id }],
    inverse: undoable,
  });
  const kept = answerIn(w, deps, w.require('questions', q.id) as StoredQuestion);
  return {
    kind: 'changed',
    question: w.require('questions', q.id) as StoredQuestion,
    inverse: [...undoable, ...kept],
  };
}

/**
 * *Undo* took back what the owner did in `mutationId`: for each answer in it,
 * its decision and its relay follow. Undo itself already restored the question.
 * A changed answer is as it was, with its decision (DKT-668): only a relay the
 * change made goes.
 */
export function answersUndone(w: WriteContext, deps: ServiceDeps, mutationId: string): void {
  const undone = w.db.sqlite
    .prepare(
      `SELECT q.*, json_extract(e.data, '$.changed') AS changed FROM events e
       JOIN questions q ON q.id = json_extract(e.data, '$.question_id')
       WHERE e.mutation_id = ? AND e.type = 'question.answered' ORDER BY e.seq`,
    )
    .all(mutationId) as (StoredQuestion & { changed: number | null })[];
  for (const { changed, ...question } of undone) {
    if (changed) {
      changeUndone(w, mutationId);
      continue;
    }
    records.undone(w, deps, question);
    answerIn(w, deps, question);
  }
}

/**
 * Take the owner's last save of this answer back, the first one or a change,
 * with its decision and its place in a relay: what their *Undo* takes back,
 * under the same rules (no agent read it, nothing changed it since, within the
 * minute). `version` is the one the owner read.
 */
export function undo(
  w: WriteContext,
  deps: ServiceDeps,
  question: StoredQuestion,
  version: number,
): Pick<SaveResult, 'question'> {
  assertCurrent(question, version);
  const last = w.db.sqlite
    .prepare(
      `SELECT e.mutation_id FROM events e
       WHERE e.item_id = ? AND e.type = 'question.answered' AND e.actor_kind = 'owner'
         AND json_extract(e.data, '$.question_id') = ?
       ORDER BY e.seq DESC LIMIT 1`,
    )
    .get(question.item_id, question.id) as { mutation_id: string } | undefined;
  if (!last || question.answered_at === null)
    throw new ToolError('conflict', 'There is no answer to take back here.', {
      current: questionView(question),
    });
  deps.services().undo.undo(w, { mutation_id: last.mutation_id });
  return { question: w.require('questions', question.id) as StoredQuestion };
}
