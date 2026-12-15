/**
 * The decision an answer writes (DKT-306, DKT-570): in the owner's name, where the
 * answer applies (`answer_reach`, else `reach`, else the item that asked),
 * linked both ways: `questions.decision_id` and `decision_records.question_id`.
 * "Every project" is `decision_records.all_projects`, on a project record.
 *
 * Planning approvals, scope choices, known gaps and permissions keep the record
 * they have today and get no second one (FR-021). An answer the owner limited to
 * the epic (DKT-653) goes on the epic and sets no rule; a rule's answer
 * supersedes the active decision its rule replaces. DKT-668 replaces the
 * decision of a changed answer.
 *
 * Each runs in the transaction of the answer and returns what undoing restores.
 */
import { LIMITS, type DecisionPlace, type QuestionKind } from '@docket/shared';
import { notImplemented, type ServiceDeps } from '../contracts.js';
import { requireItem, type ItemRow } from '../model.js';
import type { InverseOp, WriteContext } from '../write.js';
import { kindOf, type StoredQuestion } from './state.js';

/** These keep the record they have today (FR-021). */
const KEEP_THEIR_RECORD: readonly QuestionKind[] = [
  'outcomes',
  'approval',
  'scope',
  'known_gaps',
  'permission',
];

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** Where the answer applies; without a recorded reach, the item that asked. */
function placeOf(item: ItemRow, question: StoredQuestion): { kind: DecisionPlace; id?: string } {
  const own =
    item.type === 'Epic'
      ? { kind: 'epic' as const, id: item.id }
      : { kind: 'item' as const, id: item.id };
  switch (question.answer_reach ?? question.reach) {
    case 'all':
      return { kind: 'all' };
    case 'project':
      return { kind: 'project' };
    case 'epic': {
      const epic = item.type === 'Epic' ? item.id : item.epic_id;
      return epic ? { kind: 'epic', id: epic } : own;
    }
    default:
      return own;
  }
}

/**
 * The question, the rule it sets and the answer as stored, which says the choice
 * and the note. An answer limited to the epic sets no rule, so it has no `Rule:`.
 */
function textOf(question: StoredQuestion): string {
  // Plain labels: the decision pages show this text as it is, not as Markdown.
  const parts = [`Question: ${question.text}`];
  if (question.rule && question.answer_reach === null) parts.push(`Rule: ${question.rule}`);
  parts.push(`Answer: ${question.answer ?? ''}`);
  return clip(parts.join('\n'), LIMITS.decision_md);
}

/**
 * The decision a rule's answer supersedes (DKT-653): the one its rule names,
 * when it is still active now. The window told the owner "It replaces: …", so
 * the answer's decision supersedes it in the same write, as `publish_decision`
 * does. *Only this epic* makes no rule and supersedes nothing; a rule question
 * it names is DKT-666's `replaces`. A decision that pauses its project is left
 * as it is for a rule for every project: its replacement must be the project's
 * own (decision 53).
 */
function replacedDecision(
  w: WriteContext,
  question: StoredQuestion,
  place: DecisionPlace,
): string | undefined {
  if (kindOf(question) !== 'rule' || question.answer_reach !== null || !question.rule_replaces)
    return undefined;
  const old = w.get('decision_records', question.rule_replaces) as
    { status: string; pauses_project: number } | undefined;
  if (old?.status !== 'active') return undefined;
  if (old.pauses_project === 1 && place !== 'project') return undefined;
  return question.rule_replaces;
}

/** The first answer was saved: write its decision. */
export function answered(
  w: WriteContext,
  deps: ServiceDeps,
  question: StoredQuestion,
): InverseOp[] {
  if (
    w.actor.kind !== 'owner' ||
    question.answered_at === null ||
    question.decision_id !== null ||
    KEEP_THEIR_RECORD.includes(kindOf(question))
  )
    return [];
  const item = requireItem(w.db, question.item_id);
  const scope = placeOf(item, question);
  const supersedes = replacedDecision(w, question, scope.kind);
  const decision = deps.services().decisions.publish(
    w,
    {
      project: item.project_key,
      scope,
      title: clip(question.text.trim(), LIMITS.decision_title),
      decision: textOf(question),
      ...(supersedes ? { supersedes } : {}),
    },
    { questionId: question.id },
  );
  return [w.update('questions', question.id, { decision_id: decision.id })];
}

/** The answer changed: its new decision replaces the old one, which stays readable. */
export function changed(
  _w: WriteContext,
  _deps: ServiceDeps,
  _question: StoredQuestion,
): InverseOp[] {
  return notImplemented('questions.changed')();
}

/**
 * The answer was undone. Undo takes its decision back with the answer's own
 * change, so this only withdraws one that is still active.
 */
export function undone(w: WriteContext, deps: ServiceDeps, question: StoredQuestion): InverseOp[] {
  const left = w.db.sqlite
    .prepare(`SELECT id FROM decision_records WHERE question_id = ? AND status = 'active'`)
    .all(question.id) as { id: string }[];
  for (const { id } of left)
    deps.services().decisions.withdraw(w, { decision_id: id, reason: 'Its answer was undone.' });
  return [];
}

/**
 * The owner withdrew the answer before an agent read it: its decision is
 * withdrawn in the same event, and a decision it superseded (DKT-653) is in
 * force again, as agents still see it. Returns that event's inverse. An agent
 * that closes a moot answer leaves the owner's decision as it is.
 */
export function withdrawn(w: WriteContext, question: StoredQuestion): InverseOp[] {
  if (w.actor.kind !== 'owner' || !question.decision_id) return [];
  const decision = w.get('decision_records', question.decision_id) as
    { status: string; supersedes_id: string | null } | undefined;
  if (decision?.status !== 'active') return [];
  const inverse = [w.update('decision_records', question.decision_id, { status: 'withdrawn' })];
  const old = decision.supersedes_id
    ? (w.get('decision_records', decision.supersedes_id) as { status: string } | undefined)
    : undefined;
  if (old?.status === 'superseded')
    inverse.push(w.update('decision_records', decision.supersedes_id!, { status: 'active' }));
  return inverse;
}
