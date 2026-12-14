/**
 * What a new question must have, and the switch for several questions
 * (DKT-306). This is the only file that reads `severalQuestions`; only files in
 * this directory and `api/routes/questions.ts` may call `several`
 * (dkt306-switched-off.test.ts holds both). DKT-663 removes the switch.
 */
import {
  NONE_OF_THESE,
  ToolError,
  WAITS_FOR_LATER,
  isRuleReach,
  type ActionGap,
  type QuestionKind,
  type QuestionReach,
} from '@docket/shared';
import {
  notImplemented,
  type In,
  type Out,
  type ReadContext,
  type ServiceDeps,
} from '../contracts.js';
import { requireItem, type ItemRow } from '../model.js';
import { applicableGrants } from '../owner-grants.js';
import { settledQuestion } from '../settled-question.js';
import type { InverseOp, WriteContext } from '../write.js';
import { quote } from './answers.js';
import { mayWithdraw, type QuestionCaller } from './rights.js';
import { factsOf, kindOf, mostUrgent, openOfForm, stateOf, type StoredQuestion } from './state.js';
import { ownReach } from './store.js';

/** An item can hold several open questions. Off until DKT-663. */
export function several(deps: Pick<ServiceDeps, 'config'>): boolean {
  return deps.config.severalQuestions;
}

type Ask = Omit<In<'ask_owner'>, 'gap'> & { gap?: ActionGap | undefined };

export interface AcceptInput {
  item: ItemRow;
  /**
   * The whole call, so a rule can look at more than the question's text. Its form
   * and proposed permission are checked already and are what will be stored. `gap`
   * is there only on a permission question.
   */
  ask: Ask;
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
  gap: ActionGap | undefined,
): string[] | null {
  return gap
    ? applicableGrants({ db: w.db, actor: w.actor, now: w.now }, itemId)
        .map((grant) => `${grant.id}:${grant.version}`)
        .sort()
    : null;
}

/** A refusal that names the field to change and what to write there. */
function refuse(field: string, problem: string, message: string): never {
  throw new ToolError('validation', message, { details: { fields: { [field]: problem } } });
}

/** How far the answer applies, and the rule it sets (FR-002, FR-003). */
function reachOf(deps: ServiceDeps, item: ItemRow, ask: Ask): QuestionReach | null {
  const { reach, rule } = ask;
  const own = ownReach(item);
  // An agent that gives a rule knows the field, so leaving the reach out is a mistake.
  if (reach === undefined && !several(deps) && !rule) return null;
  const askedFor = ask.form ? 'planning request' : ask.gap ? 'permission' : null;
  if (askedFor && (reach !== own || rule))
    refuse(
      reach === own ? 'rule' : 'reach',
      reach === own ? `is not for a ${askedFor}` : `must be "${own}"`,
      `A ${askedFor} is only about ${item.id}: set reach to "${own}" and leave out rule. If the owner must also decide something wider, ask that as a question of its own.`,
    );
  if (reach === undefined) {
    const epicId = own === 'epic' ? item.id : item.epic_id;
    const here = [
      ...(own === 'ticket' ? [`"ticket" (only ${item.id})`] : []),
      ...(epicId ? [`"epic" (${epicId} and its tickets)`] : []),
    ].join(', ');
    return refuse(
      'reach',
      'is required',
      `Add reach: how far the owner's answer applies. Use ${here}, "project" (all of ${item.project_key}) or "all" (every project). "project" and "all" set a rule and also need rule: { text }.`,
    );
  }
  if (reach === 'ticket' && own === 'epic')
    refuse(
      'reach',
      'is not for an epic',
      `${item.id} is an epic, not a ticket. Use "epic" as reach.`,
    );
  if (reach === 'epic' && own === 'ticket' && !item.epic_id)
    refuse(
      'reach',
      'needs an epic',
      `${item.id} is in no epic. Use "ticket" as reach, or "project" with the rule it sets.`,
    );
  if (isRuleReach(reach) && !rule)
    refuse(
      'rule',
      `is required with reach "${reach}"`,
      `An answer with reach "${reach}" sets a rule, and the owner must see it. Add rule: { text } with the rule in one sentence. If the answer is only for this work, use ${own === 'epic' || !item.epic_id ? `"${own}"` : '"ticket" or "epic"'} as reach.`,
    );
  if (!isRuleReach(reach) && rule)
    refuse(
      'reach',
      'must be "project" or "all" with a rule',
      `An answer with reach "${reach}" sets no rule. Set reach to "project" or "all" if it is a rule, or leave out rule if it isn't.`,
    );
  return reach;
}

/** What the rule replaces: a decision that counts, or a rule question that is still open. */
function replacedRule(r: ReadContext, item: ItemRow, ask: Ask): string | null {
  const id = ask.rule?.replaces;
  if (id === undefined) return null;
  const decision = r.db.sqlite
    .prepare('SELECT project_key, status FROM decision_records WHERE id = ?')
    .get(id) as { project_key: string; status: string } | undefined;
  const everywhere = ask.reach === 'all';
  if (decision?.status === 'active' && (everywhere || decision.project_key === item.project_key))
    return id;
  const question = r.db.sqlite
    .prepare(
      'SELECT q.*, i.project_key FROM questions q JOIN items i ON i.id = q.item_id WHERE q.id = ? AND q.answered_at IS NULL AND q.withdrawn_at IS NULL',
    )
    .get(id) as (StoredQuestion & { project_key: string }) | undefined;
  if (
    question &&
    kindOf(question) === 'rule' &&
    (everywhere || question.project_key === item.project_key)
  )
    return id;
  return refuse(
    'rule.replaces',
    'names no active decision or open rule question',
    `rule.replaces names ${id}, which is ${everywhere ? 'no active decision' : `no active decision of ${item.project_key}`} and no open question about a rule. Use the ID from list_decisions, or leave it out if the rule is new.`,
  );
}

/** The ticket that needs the answer, so the question can wait for it (FR-005). */
function waitsFor(r: ReadContext, deps: ServiceDeps, item: ItemRow, ask: Ask): string | null {
  const target = ask.can_wait;
  if (target === undefined) return null;
  const no = (problem: string, message: string) => refuse('can_wait', problem, message);
  if (!several(deps))
    return no(
      'is not available yet',
      "can_wait isn't available yet. Leave it out, and ask when the work needs the answer.",
    );
  if (ask.form)
    return no(
      'is not for a planning request',
      "A planning request can't wait: planning goes on only after it. Leave out can_wait.",
    );
  if (target === WAITS_FOR_LATER) {
    if (factsOf(r, { item_id: item.id, waits_for: null }).planning) return target;
    return no(
      'is "later" only during planning',
      `can_wait: "later" is only for planning, before the tickets exist. Name the ticket that needs the answer, or leave can_wait out.`,
    );
  }
  if (target === item.id)
    return no(
      'is the ticket the question is on',
      `This question is on ${target} itself, so it is needed now: leave can_wait out. To let it wait, name a later ticket of the epic.`,
    );
  const exists = r.db.sqlite.prepare('SELECT 1 FROM items WHERE id = ?').get(target);
  if (!exists)
    return no(
      'is not a ticket',
      `No ticket ${target}. Name a ticket of this epic that needs the answer.`,
    );
  const ticket = requireItem(r.db, target);
  if (ticket.type === 'Epic')
    return no(
      'is an epic',
      `${target} is an epic. Name the ticket of this epic that needs the answer.`,
    );
  const epicId = item.type === 'Epic' ? item.id : item.epic_id;
  if (!epicId)
    return no(
      'needs an epic',
      `${item.id} has no epic, so its question can't wait for ${target}. Leave can_wait out, or ask it on ${target}.`,
    );
  if (ticket.epic_id !== epicId)
    return no(
      'is not in this epic',
      `${target} is in ${ticket.epic_id ? `another epic, ${ticket.epic_id}` : 'no epic'}. Name a ticket of ${epicId}, or leave can_wait out.`,
    );
  const over = ['done', 'canceled'].includes(ticket.status)
    ? ticket.status
    : ticket.archived_at
      ? 'archived'
      : null;
  if (over)
    return no(
      `is ${over}`,
      `${target} is ${over}, so nothing waits for this answer there. Name a ticket of ${epicId} that still needs it, or leave can_wait out.`,
    );
  return target;
}

/** "None of these" in any case, spacing or punctuation. */
const bare = (label: string) =>
  label
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** What DKT-306 adds to the question, or a refusal that says what to change. */
function newFields(r: ReadContext, deps: ServiceDeps, item: ItemRow, ask: Ask): QuestionFields {
  // DKT-666 makes these two work.
  for (const field of ['replaces', 'agreed'] as const)
    if (ask[field] !== undefined)
      refuse(
        field,
        'is not available yet',
        `${field} isn't available yet. Leave it out. To ask an open question in another way, withdraw it first with withdraw_decision (question_id, reason, run_id).`,
      );
  const reach = reachOf(deps, item, ask);
  if (several(deps)) {
    const taken = ask.options.findIndex((option) => bare(option.label) === bare(NONE_OF_THESE));
    if (taken >= 0)
      refuse(
        `options[${taken}].label`,
        'is reserved',
        `options[${taken}].label: the owner can always answer "${NONE_OF_THESE}", so no option can have that name. Give this option another name that says what happens, or leave it out.`,
      );
  }
  return {
    reach,
    rule: ask.rule?.text ?? null,
    rule_replaces: replacedRule(r, item, ask),
    waits_for: waitsFor(r, deps, item, ask),
    replaces_id: null,
    agreed: null,
  };
}

/**
 * The field in which the open question differs from what was asked again. An
 * agent that left a field out said nothing about it, so that is no difference.
 */
function changedField(open: StoredQuestion, ask: Ask, fields: QuestionFields): string | null {
  if (ask.reach !== undefined && open.reach !== fields.reach) return 'reach';
  if (ask.rule && (open.rule !== fields.rule || open.rule_replaces !== fields.rule_replaces))
    return 'rule';
  if (ask.can_wait !== undefined && open.waits_for !== fields.waits_for) return 'can_wait';
  return null;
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
  const fields = newFields(w, deps, item, input);
  const openOnes = w.db.sqlite
    .prepare(
      'SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC',
    )
    .all(item.id) as StoredQuestion[];
  for (const open of openOnes) {
    const oldForm = open.form
      ? (JSON.parse(open.form) as {
          gap?: { kind: 'non_action' } | ActionGap;
          proposed_grant?: typeof proposedGrant;
          grant_versions?: string[];
        })
      : null;
    const oldGap = oldForm?.gap;
    const currentAction = input.gap;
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
    // Without a gap nothing asks for permission, and the open one doesn't either.
    const sameNonAction =
      !currentAction &&
      oldGap?.kind !== 'action' &&
      open.text === input.question &&
      JSON.stringify((oldForm as { form?: unknown } | null)?.form) === JSON.stringify(planningForm);
    if (
      open.run_id === runId &&
      (runId !== null ||
        (open.asking_session_id === askingSessionId && open.asking_client === w.actor.client)) &&
      (sameAction || sameNonAction)
    ) {
      const changed = changedField(open, input, fields);
      if (changed)
        throw new ToolError(
          'validation',
          `This question is open on ${item.id} already, with another ${changed}. Withdraw it with withdraw_decision (question_id, reason, run_id), then ask it again.`,
          { details: { question_id: open.id, fields: { [changed]: 'differs' } } },
        );
      return { kind: 'existing', question: open };
    }
  }
  // With several questions on, only a second planning request is one too many.
  const inTheWay = several(deps)
    ? planningForm && openOnes.find((open) => PLANNING_REQUESTS.includes(kindOf(open)))
    : openOnes[0];
  if (inTheWay) {
    const next = mayWithdraw(w, deps, by, inTheWay)
      ? 'Wait for the owner to answer it, or withdraw it with withdraw_decision (question_id, reason, run_id) if it is out of date.'
      : 'Wait for the owner to answer it, or have its coordinator withdraw it with withdraw_decision (question_id, reason, coordinator) if it is out of date.';
    throw new ToolError(
      'validation',
      `${item.id} already has an open question: ${quote(inTheWay.text)}. ${next}`,
      { details: { question_id: inTheWay.id } },
    );
  }
  const settled = planningForm ? null : settledQuestion(w.db, deps, item, input.question);
  if (settled) return { kind: 'settled', settled };
  return { kind: 'new', fields, replace: null };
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
 * relied on. With the switch on, a question that can wait doesn't, unless it asks
 * for a permission itself. With it off every open question does, also one that was
 * stored while it was on.
 */
export function holdsPermission(r: ReadContext, deps: ServiceDeps, itemId: string): boolean {
  const open = mostUrgent(r, itemId);
  if (open && (!several(deps) || stateOf(open, factsOf(r, open), r.now).state !== 'waiting'))
    return true;
  if (openOfForm(r, itemId, 'permission')) return true;
  const unread = r.db.sqlite
    .prepare(
      'SELECT id FROM questions WHERE item_id = ? AND withdrawn_at IS NULL AND answered_at IS NOT NULL AND read_by_agent_at IS NULL LIMIT 1',
    )
    .get(itemId) as { id: string } | undefined;
  return unread !== undefined;
}
