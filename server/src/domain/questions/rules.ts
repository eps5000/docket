/**
 * What a new question must have, and the switch for several questions
 * (DKT-306). This is the only file that reads `severalQuestions`; only files in
 * this directory and `api/routes/questions.ts` may call `several`
 * (dkt306-switched-off.test.ts holds both). DKT-663 removes the switch.
 */
import { ToolError, type QuestionKind, type QuestionReach } from '@docket/shared';
import {
  notImplemented,
  type In,
  type Out,
  type ReadContext,
  type ServiceDeps,
} from '../contracts.js';
import type { ItemRow } from '../model.js';
import { applicableGrants } from '../owner-grants.js';
import { settledQuestion } from '../settled-question.js';
import type { InverseOp, WriteContext } from '../write.js';
import { quote } from './answers.js';
import type { QuestionCaller } from './rights.js';
import { factsOf, kindOf, mostUrgent, stateOf, type StoredQuestion } from './state.js';

/** An item can hold several open questions. Off until DKT-663. */
export function several(deps: Pick<ServiceDeps, 'config'>): boolean {
  return deps.config.severalQuestions;
}

export interface AcceptInput {
  item: ItemRow;
  /**
   * The whole call, so a rule can look at more than the question's text. Its form
   * and proposed permission are checked already and are what will be stored.
   */
  ask: In<'ask_owner'>;
  by: QuestionCaller;
}

/** The fields DKT-306 adds to a stored question; `agreed` is JSON text. */
export type QuestionFields = Pick<
  StoredQuestion,
  'reach' | 'rule' | 'rule_replaces' | 'waits_for' | 'replaces_id' | 'agreed'
> & { reach: QuestionReach | null };

/** What happens with a question. A refusal is a thrown `ToolError` that names the field to fix. */
export type AcceptedQuestion =
  /** Store it with these fields; `replace` is the question it closes. */
  | { kind: 'new'; fields: QuestionFields; replace: StoredQuestion | null }
  /** The same question is open already. */
  | { kind: 'existing'; question: StoredQuestion }
  /** Already decided, with the decision. */
  | { kind: 'settled'; settled: NonNullable<Out<'ask_owner'>['settled']> };

/** An epic has at most one of these open (workplan.md, "The one planning request"). */
const PLANNING_REQUESTS: readonly QuestionKind[] = ['outcomes', 'approval'];

/** The permissions that apply when it is asked; another set makes it another question. */
export function grantVersions(
  w: WriteContext,
  itemId: string,
  gap: In<'ask_owner'>['gap'],
): string[] | null {
  return gap.kind === 'action'
    ? applicableGrants({ db: w.db, actor: w.actor, now: w.now }, itemId)
        .map((grant) => `${grant.id}:${grant.version}`)
        .sort()
    : null;
}

export function acceptQuestion(
  w: WriteContext,
  deps: ServiceDeps,
  { item, ask: input, by }: AcceptInput,
): AcceptedQuestion {
  const runId = by.run?.id ?? null;
  const askingSessionId = w.actor.kind === 'agent' ? w.actor.session_id : null;
  const planningForm = input.form;
  const proposedGrant = input.proposed_grant;
  const openOnes = w.db.sqlite
    .prepare(
      'SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC',
    )
    .all(item.id) as StoredQuestion[];
  for (const open of openOnes) {
    const oldForm = open.form
      ? (JSON.parse(open.form) as {
          gap?: typeof input.gap;
          proposed_grant?: typeof proposedGrant;
          grant_versions?: string[];
        })
      : null;
    const oldGap = oldForm?.gap;
    const currentAction = input.gap.kind === 'action' ? input.gap : null;
    const sameAction =
      !!currentAction &&
      oldGap?.kind === 'action' &&
      oldGap.operation === currentAction.operation &&
      oldGap.target === currentAction.target &&
      oldGap.environment === currentAction.environment &&
      oldGap.role === currentAction.role &&
      oldGap.uncovered_field === currentAction.uncovered_field &&
      JSON.stringify(oldForm?.proposed_grant) === JSON.stringify(proposedGrant) &&
      JSON.stringify(oldForm?.grant_versions) ===
        JSON.stringify(grantVersions(w, item.id, input.gap));
    const sameNonAction =
      input.gap.kind === 'non_action' &&
      open.text === input.question &&
      JSON.stringify(oldGap) === JSON.stringify(input.gap) &&
      JSON.stringify((oldForm as { form?: unknown } | null)?.form) === JSON.stringify(planningForm);
    if (
      open.run_id === runId &&
      (runId !== null ||
        (open.asking_session_id === askingSessionId && open.asking_client === w.actor.client)) &&
      (sameAction || sameNonAction)
    ) {
      return { kind: 'existing', question: open };
    }
  }
  // With several questions on, only a second planning request is one too many.
  const inTheWay = several(deps)
    ? planningForm && openOnes.find((open) => PLANNING_REQUESTS.includes(kindOf(open)))
    : openOnes[0];
  if (inTheWay) {
    throw new ToolError(
      'validation',
      `${item.id} already has an open question: ${quote(inTheWay.text)}. Wait for the answer in get_item (open_question), or if it is out of date, retract it with withdraw_decision (question_id, reason).`,
      { details: { question_id: inTheWay.id } },
    );
  }
  // An answer the agent hasn't read yet would never be delivered once a newer question
  // takes its place in get_item, so it must be read first (gate review of B13).
  const unread = w.db.sqlite
    .prepare(
      'SELECT id FROM questions WHERE item_id = ? AND answered_at IS NOT NULL AND read_by_agent_at IS NULL ORDER BY created_at DESC LIMIT 1',
    )
    .get(item.id) as { id: string } | undefined;
  if (unread) {
    throw new ToolError(
      'validation',
      `${item.id} has an answer you haven't read. Call get_item first.`,
      { details: { question_id: unread.id } },
    );
  }
  const settled = planningForm ? null : settledQuestion(w.db, deps, item, input.question);
  if (settled) return { kind: 'settled', settled };
  return {
    kind: 'new',
    fields: {
      reach: null,
      rule: null,
      rule_replaces: null,
      waits_for: null,
      replaces_id: null,
      agreed: null,
    },
    replace: null,
  };
}

/**
 * The question `by` was stored and replaces `old`: close `old`. Its discussion,
 * if any, ends right after this. Returns what undoing restores. DKT-666 fills it.
 */
export function replaced(
  _w: WriteContext,
  _deps: ServiceDeps,
  _old: StoredQuestion,
  _by: string,
): InverseOp[] {
  return notImplemented('questions.replaced')();
}

/**
 * An open question or an unread answer keeps an existing permission from being
 * relied on. With the switch on, a question that can wait doesn't. With it off
 * every open question does, also one that was stored while it was on.
 */
export function holdsPermission(r: ReadContext, deps: ServiceDeps, itemId: string): boolean {
  const open = mostUrgent(r, itemId);
  if (open && (!several(deps) || stateOf(open, factsOf(r, open), r.now).state !== 'waiting'))
    return true;
  const unread = r.db.sqlite
    .prepare(
      'SELECT id FROM questions WHERE item_id = ? AND withdrawn_at IS NULL AND answered_at IS NOT NULL AND read_by_agent_at IS NULL LIMIT 1',
    )
    .get(itemId) as { id: string } | undefined;
  return unread !== undefined;
}
