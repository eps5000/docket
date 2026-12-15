/**
 * The decision an answer writes (DKT-306, DKT-570): in the owner's name, where the
 * answer applies (`answer_reach`, else `reach`, else the item that asked),
 * linked both ways: `questions.decision_id` and `decision_records.question_id`.
 * "Every project" is `decision_records.all_projects`, on a project record.
 *
 * Planning approvals, scope choices, known gaps and permissions keep the record
 * they have today and get no second one (FR-021). An answer the owner limited to
 * the epic (DKT-653) goes on the epic and sets no rule; a rule's answer
 * supersedes the active decision its rule replaces. A changed answer's decision
 * replaces the old one (DKT-668): superseded when an agent had the old answer, so
 * agents follow it until the new one is given, else withdrawn, because no agent
 * ever saw it.
 *
 * Each runs in the transaction of the answer and returns what undoing restores.
 */
import { LIMITS, type DecisionPlace, type QuestionKind } from '@docket/shared';
import type { Db } from '../../db/client.js';
import type { ServiceDeps } from '../contracts.js';
import { requireItem, type ItemRow } from '../model.js';
import type { InverseOp, WriteContext } from '../write.js';
import { kindOf, type StoredQuestion } from './state.js';

/** These keep the record they have today (FR-021). */
const KEEP_THEIR_RECORD = [
  'outcomes',
  'approval',
  'scope',
  'known_gaps',
  'permission',
] as const satisfies readonly QuestionKind[];
const keepsItsRecord = (question: Pick<StoredQuestion, 'form' | 'reach'>) =>
  (KEEP_THEIR_RECORD as readonly QuestionKind[]).includes(kindOf(question));

/**
 * What the owner does instead of changing such an answer (FR-021): each keeps its
 * own way back. Docket's own questions (scope, known gaps) are among them.
 */
const WAY_BACK: Record<(typeof KEEP_THEIR_RECORD)[number], string> = {
  outcomes:
    'Confirmed outcomes can’t be changed here. To change them, move the epic back to Planning, and the agent asks you again.',
  approval:
    'A planning approval can’t be changed here. To take it back, move the epic back to Planning.',
  permission:
    'A permission can’t be changed here. To take it back, use Withdraw grant under Typed grants in the item’s Decisions; the agent asks again if it still needs it.',
  scope:
    'Docket asked this to settle the epic’s scope, so it can’t be changed here. Move the ticket into or out of the epic on its page instead.',
  known_gaps:
    'Docket asked this to accept known gaps, so it can’t be changed here. To decide again, move the epic back to Planning.',
};

/**
 * Why the owner can't change the saved answer to `question`; null when they can
 * (FR-013): any answer, while its item is open, except those that keep their
 * own record and way back (FR-021).
 */
export function changeRefusal(
  db: Db,
  question: Pick<StoredQuestion, 'item_id' | 'form' | 'reach' | 'withdrawn_at'>,
): string | null {
  if (question.withdrawn_at !== null)
    return 'This answer was withdrawn. It no longer counts, so it can’t be changed.';
  const kind = kindOf(question);
  if ((KEEP_THEIR_RECORD as readonly QuestionKind[]).includes(kind))
    return WAY_BACK[kind as (typeof KEEP_THEIR_RECORD)[number]];
  const item = requireItem(db, question.item_id);
  if (item.archived_at !== null || item.status === 'done' || item.status === 'canceled')
    return `${item.id} is closed, so its answers can’t be changed. Leave a note on it instead.`;
  return null;
}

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
 * it names is DKT-666's `replaces`. A decision that pauses its project is never
 * replaced: the owner lifts a pause with Resume (decision 53), and a replacement
 * would carry the answer's text as the pause's reason.
 */
function replacedDecision(w: WriteContext, question: StoredQuestion): string | undefined {
  if (kindOf(question) !== 'rule' || question.answer_reach !== null || !question.rule_replaces)
    return undefined;
  const old = w.get('decision_records', question.rule_replaces) as
    { status: string; pauses_project: number } | undefined;
  if (old?.status !== 'active') return undefined;
  if (old.pauses_project === 1) return undefined;
  return question.rule_replaces;
}

/** Write the decision of the answer as it is now, superseding `supersedes`. */
function write(
  w: WriteContext,
  deps: ServiceDeps,
  question: StoredQuestion,
  supersedes: string | undefined,
): InverseOp[] {
  const item = requireItem(w.db, question.item_id);
  const scope = placeOf(item, question);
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
    keepsItsRecord(question)
  )
    return [];
  return write(w, deps, question, replacedDecision(w, question));
}

interface DecisionRow {
  id: string;
  title: string;
  status: string;
  supersedes_id: string | null;
  question_id: string | null;
  project_key: string;
}

/**
 * The answer changed (FR-023): its new decision replaces the old one, which
 * stays readable. `before` is the question as it was, `after` with the new
 * answer. When an agent had the old answer, the new decision supersedes it, and
 * agents follow the old one until the new answer is given (DKT-653's
 * `heldOver`). When no agent had it, it is withdrawn in its own event, and what
 * it superseded is in force again first, so the new decision replaces that: the
 * decision of an answer the agent had, or the rule's old decision. An answer
 * from before DKT-570 has none, and gets its first.
 */
export function changed(
  w: WriteContext,
  deps: ServiceDeps,
  before: StoredQuestion,
  after: StoredQuestion,
): InverseOp[] {
  if (w.actor.kind !== 'owner' || keepsItsRecord(after)) return [];
  const old = before.decision_id
    ? (w.get('decision_records', before.decision_id) as DecisionRow | undefined)
    : undefined;
  if (old?.status === 'active' && before.read_by_agent_at !== null)
    return write(w, deps, after, old.id);
  if (old?.status === 'active') {
    const inverse = withdraw(w, old);
    w.event({
      type: 'decision.withdrawn',
      summary: `Owner changed the answer before an agent had it, so this decision was replaced: ${clip(old.title, 80)}`,
      item_id: before.item_id,
      project_key: old.project_key,
      data: {
        decision_id: old.id,
        reason: 'Its answer was changed before an agent had it.',
        status: { old: 'active', new: 'withdrawn' },
      },
      objects: [{ kind: 'decision', id: old.id }],
      inverse,
    });
    const earlier = old.supersedes_id
      ? (w.get('decision_records', old.supersedes_id) as DecisionRow | undefined)
      : undefined;
    if (earlier?.question_id === after.id && earlier.status === 'active')
      return write(w, deps, after, earlier.id);
  }
  return write(w, deps, after, replacedDecision(w, after));
}

/**
 * Withdraw `decision`, and put what it superseded back in force: no answer of it
 * reached an agent. Returns what undoing restores.
 */
function withdraw(
  w: WriteContext,
  decision: Pick<DecisionRow, 'id' | 'supersedes_id'>,
): InverseOp[] {
  const inverse = [w.update('decision_records', decision.id, { status: 'withdrawn' })];
  const old = decision.supersedes_id
    ? (w.get('decision_records', decision.supersedes_id) as { status: string } | undefined)
    : undefined;
  if (old?.status === 'superseded')
    inverse.push(w.update('decision_records', decision.supersedes_id!, { status: 'active' }));
  return inverse;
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
    { id: string; status: string; supersedes_id: string | null } | undefined;
  if (decision?.status !== 'active') return [];
  return withdraw(w, decision);
}
