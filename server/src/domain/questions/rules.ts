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
  findInternalRef,
  isAgreedRule,
  isRuleReach,
  type ActionGap,
  type OutcomeEntry,
  type OutcomeEntryInput,
  outcomesChangedNote,
  type QuestionForm,
  type QuestionKind,
  type QuestionReach,
} from '@docket/shared';
import { type In, type Out, type ReadContext, type ServiceDeps } from '../contracts.js';
import { callerName, requireItem, type ItemRow } from '../model.js';
import { parseQuestionForm } from '../question-form.js';
import { applicableGrants } from '../owner-grants.js';
import { agentStatus, seenByAgents } from '../decisions.js';
import { settledQuestion } from '../settled-question.js';
import { runningChatTurn, type InverseOp, type WriteContext } from '../write.js';
import { assertCurrent, assertNotRetired, quote, saved } from './answers.js';
import { end } from './discuss.js';
import { askedBy, callingRun, mayWithdraw, withdrawnBy, type QuestionCaller } from './rights.js';
import { factsOf, holding, kindOf, openOfForm, type StoredQuestion } from './state.js';
import { permissionHeld } from './permission.js';
import { ownReach } from './store.js';
import { withdrawQuestion } from './withdraw.js';

/** An item can hold several open questions. Off until DKT-663. */
export function several(deps: Pick<ServiceDeps, 'config'>): boolean {
  return deps.config.severalQuestions;
}

/**
 * The group a question asked now joins (DKT-660): the running chat turn of the
 * caller, only while several questions are on; null otherwise. `askOwner` stores
 * it in the `question.asked` event once, and the chat shows the questions that
 * share it as one card. A question without one keeps its own card for ever.
 */
export function askGroup(w: WriteContext, deps: Pick<ServiceDeps, 'config'>): string | null {
  return several(deps) ? (runningChatTurn(w.db, w.actor, w.now)?.id ?? null) : null;
}

/**
 * DKT-656: an answer from today's route names the version the owner read; an
 * older one is refused. With several questions on, an answer that names none
 * comes from a tab older than the questions it answers: refused, to reload.
 */
export function assertAnswerVersion(
  deps: Pick<ServiceDeps, 'config'>,
  question: StoredQuestion,
  version: number | undefined,
): void {
  assertNotRetired(question);
  if (version !== undefined) return assertCurrent(question, version);
  if (!several(deps)) return;
  throw new ToolError(
    'conflict',
    'This page is older than Docket. Reload it to answer; nothing was saved.',
    { current: { id: question.id, version: question.revision } },
  );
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
  // DKT-570: an answer's decision an agent may not see yet is no decision to it.
  const agent = r.actor.kind === 'agent';
  const decision = r.db.sqlite
    .prepare(
      `SELECT d.project_key, d.status, d.pauses_project, ${agentStatus('d')} AS agent_status
       FROM decision_records d WHERE d.id = ? AND (? OR ${seenByAgents('d')})`,
    )
    .get(id, agent ? 0 : 1) as
    | { project_key: string; status: string; pauses_project: number; agent_status: string }
    | undefined;
  const everywhere = ask.reach === 'all';
  // DKT-653, DKT-668: an agent names what is in force as agents see it (`agentStatus`).
  const active = (agent ? decision?.agent_status : decision?.status) === 'active';
  // DKT-653: an answer never replaces a pause; the owner lifts it (decision 53).
  if (active && decision!.pauses_project === 1)
    return refuse(
      'rule.replaces',
      'pauses a project',
      `${id} pauses ${decision!.project_key}. A pause is lifted with Resume, not replaced by a rule. Leave out rule.replaces, and ask the owner to resume ${decision!.project_key} if that is what you need.`,
    );
  if (active && (everywhere || decision!.project_key === item.project_key)) return id;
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

/**
 * The open question this one replaces (FR-006, FR-029): one of the same item that
 * nobody answered or closed, that the caller may withdraw, with what was agreed
 * when the owner discussed it. Several questions only; until then both fields are
 * refused as not available, as before.
 */
function replacedQuestion(
  r: ReadContext,
  deps: ServiceDeps,
  item: ItemRow,
  ask: Ask,
  by: QuestionCaller,
): StoredQuestion | null {
  if (!several(deps)) {
    for (const field of ['replaces', 'agreed'] as const)
      if (ask[field] !== undefined)
        refuse(
          field,
          'is not available yet',
          `${field} isn't available yet. Leave it out. To ask an open question in another way, withdraw it first with withdraw_decision (question_id, reason, run_id).`,
        );
    return null;
  }
  const id = ask.replaces;
  if (id === undefined) {
    if (ask.agreed !== undefined)
      refuse(
        'agreed',
        'needs replaces',
        'agreed lists what was agreed about the question this one replaces. Add replaces with the ID of that question, or leave agreed out.',
      );
    return null;
  }
  const old = r.db.sqlite.prepare('SELECT * FROM questions WHERE id = ?').get(id) as
    StoredQuestion | undefined;
  const no = (problem: string, message: string): never => {
    throw new ToolError('validation', message, {
      details: { ...(old ? { question_id: id } : {}), fields: { replaces: problem } },
    });
  };
  if (!old)
    return no(
      'names no question',
      `No open question ${id}. Use the ID that ask_owner or get_item gave you, or leave replaces out to ask a new question.`,
    );
  if (old.item_id !== item.id)
    no(
      'is on another item',
      `${id} is on ${old.item_id}, not ${item.id}. A question replaces only one of its own item: ask this one on ${old.item_id}, or leave replaces out.`,
    );
  if (old.withdrawn_at !== null)
    no(
      'is closed',
      `${id} was already withdrawn, so there is nothing to replace. Leave replaces out to ask the new question.`,
    );
  if (old.answered_at !== null)
    no(
      'is answered',
      `${id} was already answered. Read the answer with get_item; if a choice remains, ask a new question without replaces.`,
    );
  if (askedBy(kindOf(old)) === 'docket')
    no(
      'was asked by Docket',
      `Docket asked ${id} itself, and only the owner answers it. Leave replaces out.`,
    );
  if (!mayWithdraw(r, deps, by, old))
    throw new ToolError(
      'forbidden',
      `Only the run that asked ${id}, or the current lead of ${item.id} once that run has ended, can replace it. If it is out of date, have its coordinator withdraw it with withdraw_decision (question_id, reason, coordinator), then ask.`,
      { details: { question_id: id, fields: { replaces: 'may not be replaced by you' } } },
    );
  if (old.discussion_at !== null && !ask.agreed?.length)
    refuse(
      'agreed',
      'is required after a discussion',
      `The owner discussed ${id}. Add agreed: the list of what was agreed, one sentence each, so the owner sees what the talk changed.`,
    );
  (ask.agreed ?? []).forEach((line, i) => {
    const internal = findInternalRef(line);
    if (internal)
      refuse(
        `agreed[${i}]`,
        'plain words, no IDs, hashes, paths or links',
        `agreed[${i}] contains "${internal}". The owner reads it: say it in everyday words.`,
      );
  });
  return old;
}

/** When a rule question that `epic`'s agent may cite was answered: kept as a rule, and given. */
function agreedRule(
  r: ReadContext,
  epic: ItemRow,
  questionId: string,
  reach: 'project' | 'all',
): string | null {
  // DKT-570: an answer not given yet is no answer to an agent, so it reads as a made-up ID.
  const question = r.db.sqlite
    .prepare(
      `SELECT q.*, i.project_key FROM questions q JOIN items i ON i.id = q.item_id
       WHERE q.id = ? AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL
         AND q.read_by_agent_at IS NOT NULL`,
    )
    .get(questionId) as (StoredQuestion & { project_key: string }) | undefined;
  if (!question || kindOf(question) !== 'rule') return null;
  // An answer the owner limited to its epic set no rule (DKT-653).
  if ((question.answer_reach ?? question.reach) !== reach) return null;
  if (reach === 'project' && question.project_key !== epic.project_key) return null;
  return question.answered_at;
}

/**
 * One outcome to confirm, checked (DKT-648, FR-004): it applies to `epic` or one of
 * its tickets. A wider one is refused with "ask this as its own question", unless it
 * names a rule question the owner answered, given to the agent already; it is kept
 * with when that was decided, and shown apart.
 */
function checkedOutcome(
  r: ReadContext,
  epic: ItemRow,
  entry: OutcomeEntryInput,
  i: number,
): OutcomeEntry {
  const at = `form.outcomes[${i}]`;
  const outcome = `Outcome ${i + 1}`;
  const { text, reach, ticket, question } = entry;
  if (ticket !== undefined && reach !== 'ticket')
    refuse(
      `${at}.ticket`,
      'is only for reach "ticket"',
      `${outcome} has reach "${reach}" and names ${ticket}. Use reach "ticket" for an outcome of one ticket, or leave out ticket.`,
    );
  if (question !== undefined && !isRuleReach(reach))
    refuse(
      `${at}.question`,
      'is only for reach "project" or "all"',
      `${outcome} has reach "${reach}" and names a question. question is for a rule the owner answered in its own question, with reach "project" or "all"; leave it out here.`,
    );
  if (reach === 'epic') return { text, reach };
  if (reach === 'ticket') {
    if (ticket === undefined)
      refuse(
        `${at}.ticket`,
        'is required with reach "ticket"',
        `${outcome} is for one ticket: add ticket with the ID of a ticket of ${epic.id}, or use reach "epic".`,
      );
    const row = r.db.sqlite.prepare('SELECT type, epic_id FROM items WHERE id = ?').get(ticket) as
      { type: string; epic_id: string | null } | undefined;
    if (!row || row.type === 'Epic' || row.epic_id !== epic.id)
      refuse(
        `${at}.ticket`,
        'is not a ticket of this epic',
        `${outcome} names ${ticket}, which is not a ticket of ${epic.id}. An outcome applies to ${epic.id} or one of its tickets: name one of them, or ask this as its own question.`,
      );
    return { text, reach, ticket };
  }
  const where = reach === 'all' ? 'every project' : `all of ${epic.project_key}`;
  const instead = `An outcome applies to ${epic.id} or one of its tickets, so ask this as its own question (ask_owner with reach "${reach}" and rule), then list only the outcomes here.`;
  if (question === undefined)
    refuse(
      `${at}.reach`,
      'is wider than the epic',
      `${outcome} reaches ${where}. ${instead} If the owner already answered that rule in its own question, name that question in question.`,
    );
  const decidedAt = agreedRule(r, epic, question, reach);
  if (decidedAt === null)
    refuse(
      `${at}.question`,
      'names no rule question the owner answered',
      `${outcome} reaches ${where}, and its question names no rule for ${where} that the owner answered and you have read. ${instead}`,
    );
  return { text, reach, question, decided_at: decidedAt };
}

/**
 * The outcomes to confirm, each checked (`checkedOutcome`), with at least one for the
 * epic or a ticket. The old form, one text, applies to the epic and is returned as it
 * is (FR-034).
 */
export function outcomesToConfirm(
  r: ReadContext,
  epic: ItemRow,
  outcomes: string | readonly OutcomeEntryInput[],
): string | OutcomeEntry[] {
  if (typeof outcomes === 'string') return outcomes;
  const checked = outcomes.map((entry, i) => checkedOutcome(r, epic, entry, i));
  if (checked.every(isAgreedRule))
    refuse(
      'form.outcomes',
      'needs an outcome',
      `List at least one outcome for ${epic.id} or one of its tickets. Rules agreed on the way are only shown beside them.`,
    );
  return checked;
}

/**
 * The stored outcomes as they stand now: each checked again (`checkedOutcome`), from
 * what is stored now. One whose reach is no longer what the owner was asked about
 * comes with `changed`, in the owner's words, and its reach now: a rule the owner
 * narrowed to the epic since applies to the epic. Reads show these, and confirming
 * is refused while any has changed (DKT-648).
 */
export function outcomesNow(
  r: ReadContext,
  epic: ItemRow,
  outcomes: readonly OutcomeEntry[],
): OutcomeEntry[] {
  return outcomes.map((stored, i) => {
    const { text, reach, ticket, question: rule } = stored;
    const asked: OutcomeEntryInput = {
      text,
      reach,
      ...(ticket !== undefined ? { ticket } : {}),
      ...(rule !== undefined ? { question: rule } : {}),
    };
    try {
      const now = checkedOutcome(r, epic, asked, i);
      return now.decided_at === stored.decided_at ? now : { ...now, changed: CHANGED_ANSWER };
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      if (stored.reach === 'ticket')
        return { ...asked, changed: `${ticket} is no longer a ticket of ${epic.id}.` };
      const question = r.db.sqlite
        .prepare(
          'SELECT * FROM questions WHERE id = ? AND answered_at IS NOT NULL AND withdrawn_at IS NULL',
        )
        .get(rule) as StoredQuestion | undefined;
      if (question && kindOf(question) === 'rule' && question.answer_reach === 'epic')
        return {
          ...asked,
          reach: 'epic',
          changed:
            'You answered its rule question for this epic only, so it applies to this epic now.',
        };
      if (question && kindOf(question) === 'rule') return { ...asked, changed: CHANGED_ANSWER };
      return {
        ...asked,
        reach: 'epic',
        changed: 'Its rule question no longer sets a rule, so it applies to this epic now.',
      };
    }
  });
}
/** The choice that confirms the outcomes (`onPlanningAnswer`). */
export const CONFIRM_OUTCOMES = 'Confirm outcomes';
const CHANGED_ANSWER =
  'You changed your answer to its rule question after these outcomes were asked.';

/**
 * The form the owner reads for `question`: an outcomes form still to answer shows
 * its outcomes as they stand now (`outcomesNow`). Everything else is the form the
 * agent asked, its recommendation too.
 */
export function questionFormNow(
  r: ReadContext,
  question: Pick<StoredQuestion, 'form' | 'item_id'> & { answered_at?: string | null },
): QuestionForm | null {
  const form = parseQuestionForm(question.form);
  const planning = form?.form;
  if (
    !form ||
    (question.answered_at ?? null) !== null ||
    planning?.kind !== 'confirm_outcomes' ||
    typeof planning.outcomes === 'string'
  )
    return form;
  const epic = requireItem(r.db, question.item_id);
  return { ...form, form: { ...planning, outcomes: outcomesNow(r, epic, planning.outcomes) } };
}

/**
 * Why an answer to `question` other than Confirm outcomes goes back to the agent: what
 * changed since it asked (`outcomesChangedNote`), else empty. It goes first in the note.
 */
export function outcomesChangedReason(
  r: ReadContext,
  question: Pick<StoredQuestion, 'form' | 'item_id' | 'answered_at'>,
  option: string | undefined,
): string {
  if (option === undefined || option === CONFIRM_OUTCOMES) return '';
  const planning = questionFormNow(r, question)?.form;
  return planning?.kind === 'confirm_outcomes' ? outcomesChangedNote(planning.outcomes) : '';
}

/** What DKT-306 adds to the question, or a refusal that says what to change. */
function newFields(
  r: ReadContext,
  deps: ServiceDeps,
  item: ItemRow,
  ask: Ask,
  by: QuestionCaller,
): { fields: QuestionFields; replace: StoredQuestion | null } {
  // DKT-648: outcomes as a list come with several questions; the old form stays.
  if (
    !several(deps) &&
    ask.form?.kind === 'confirm_outcomes' &&
    typeof ask.form.outcomes !== 'string'
  )
    refuse(
      'form.outcomes',
      'is not available yet',
      "Outcomes as a list aren't available yet. Send them as one text in outcomes.",
    );
  const replace = replacedQuestion(r, deps, item, ask, by);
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
    fields: {
      reach,
      rule: ask.rule?.text ?? null,
      rule_replaces: replacedRule(r, item, ask),
      waits_for: waitsFor(r, deps, item, ask),
      replaces_id: replace?.id ?? null,
      agreed: replace && ask.agreed ? JSON.stringify(ask.agreed) : null,
    },
    replace,
  };
}

interface StoredForm {
  context?: string;
  why_it_matters?: string;
  options?: unknown;
  recommendation_reason?: string;
  details?: string | null;
  proposed_grant?: unknown;
  grant_versions?: string[] | null;
}

/** The options as they are stored. */
const storedOptions = (options: Ask['options']) =>
  options.map(({ label, description, consequences, recommended }) => ({
    label,
    description,
    consequences,
    ...(recommended ? { recommended: true } : {}),
  }));

/**
 * What the owner reads that differs from the open question, with several
 * questions on: the agent asked something else, so the open one isn't returned.
 */
function changedContent(
  w: WriteContext,
  item: ItemRow,
  open: StoredQuestion,
  form: StoredForm | null,
  ask: Ask,
): string | null {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // A permission is matched by its action, so its words can differ here.
  if (open.text !== ask.question) return 'question';
  if (!same(form?.context, ask.context)) return 'context';
  if (!same(form?.why_it_matters, ask.why_it_matters)) return 'why_it_matters';
  if (!same(form?.options, storedOptions(ask.options))) return 'options';
  if (!same(form?.recommendation_reason, ask.recommendation_reason)) return 'recommendation_reason';
  if (!same(form?.details ?? null, ask.details ?? null)) return 'details';
  if (
    ask.gap &&
    (!same(form?.proposed_grant, ask.proposed_grant) ||
      !same(form?.grant_versions, grantVersions(w, item.id, ask.gap)))
  )
    return 'proposed_grant';
  return null;
}

/**
 * How the open question differs from what was asked again: the field, or a
 * ticket to tie it to. An agent that left a field out said nothing about it, so
 * that is no difference.
 */
function changedField(
  w: WriteContext,
  deps: ServiceDeps,
  item: ItemRow,
  open: StoredQuestion,
  form: StoredForm | null,
  ask: Ask,
  fields: QuestionFields,
): { changed: string | null; tie: string | null } {
  const on = several(deps);
  let tie: string | null = null;
  const changed = (() => {
    if (ask.reach !== undefined && open.reach !== fields.reach) return 'reach';
    if (ask.rule && (open.rule !== fields.rule || open.rule_replaces !== fields.rule_replaces))
      return 'rule';
    if (ask.can_wait !== undefined && open.waits_for !== fields.waits_for) {
      // A ticket named on the second call is taken over (workplan, "What an agent asks twice").
      if (!on || fields.waits_for === WAITS_FOR_LATER) return 'can_wait';
      tie = fields.waits_for;
    }
    return on ? changedContent(w, item, open, form, ask) : null;
  })();
  return { changed, tie: changed ? null : tie };
}

/** The question asked again names a ticket: it waits for that one now (FR-005, FR-007). */
function tieTo(w: WriteContext, item: ItemRow, open: StoredQuestion, ticket: string) {
  const inverse = saved(w, open, { waits_for: ticket });
  w.event({
    type: 'question.wait_set',
    summary: `${callerName(w.db, w.actor)} says this question can wait for ${ticket}: ${quote(open.text, 200)}`,
    item_id: item.id,
    project_key: item.project_key,
    data: { question_id: open.id, waits_for: ticket, was: open.waits_for },
    objects: [{ kind: 'question', id: open.id }],
    inverse: [inverse],
  });
  return w.require('questions', open.id) as StoredQuestion;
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
  const { fields, replace } = newFields(w, deps, item, input, by);
  const openOnes = w.db.sqlite
    .prepare(
      'SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC',
    )
    .all(item.id) as StoredQuestion[];
  for (const open of openOnes) {
    if (open.id === replace?.id) continue;
    const oldForm = open.form
      ? (JSON.parse(open.form) as StoredForm & {
          gap?: { kind: 'non_action' } | ActionGap;
          proposed_grant?: typeof proposedGrant;
          grant_versions?: string[];
        })
      : null;
    const oldGap = oldForm?.gap;
    const currentAction = input.gap;
    // With several questions on, other limits are a change of the same question:
    // refused below with how to replace it, never a second one beside it.
    const sameAction =
      !!currentAction &&
      oldGap?.kind === 'action' &&
      oldGap.operation === currentAction.operation &&
      oldGap.target === currentAction.target &&
      oldGap.environment === currentAction.environment &&
      oldGap.role === currentAction.role &&
      oldGap.uncovered_field === currentAction.uncovered_field &&
      (several(deps) ||
        (JSON.stringify(oldForm?.proposed_grant) === JSON.stringify(proposedGrant) &&
          JSON.stringify(oldForm?.grant_versions) ===
            JSON.stringify(grantVersions(w, item.id, input.gap))));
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
      const { changed, tie } = changedField(w, deps, item, open, oldForm, input, fields);
      if (changed)
        throw new ToolError(
          'validation',
          `This question is open on ${item.id} already, with another ${changed}. ${
            !several(deps)
              ? 'Withdraw it with withdraw_decision (question_id, reason, run_id), then ask it again.'
              : mayWithdraw(w, deps, by, open)
                ? `To ask it this way instead, ask again with replaces: "${open.id}"${open.discussion_at ? ' and agreed' : ''}.`
                : 'Wait for the owner to answer it, or have its coordinator withdraw it with withdraw_decision (question_id, reason, coordinator), then ask again.'
          }`,
          { details: { question_id: open.id, fields: { [changed]: 'differs' } } },
        );
      return { kind: 'existing', question: tie ? tieTo(w, item, open, tie) : open };
    }
  }
  // With several questions on, only a second planning request is one too many.
  const inTheWay = several(deps)
    ? planningForm &&
      openOnes.find((open) => open.id !== replace?.id && PLANNING_REQUESTS.includes(kindOf(open)))
    : openOnes[0];
  // FR-025: outcomes aren't put to the owner while a question needed now is open.
  const needed =
    several(deps) && planningForm?.kind === 'confirm_outcomes' && !inTheWay
      ? holding(w, item.id).find(
          ({ question }) =>
            question.id !== replace?.id && !PLANNING_REQUESTS.includes(kindOf(question)),
        )?.question
      : undefined;
  if (needed) {
    throw new ToolError(
      'validation',
      `${item.id} has a question the owner must answer first: ${quote(needed.text)}. Ask for the outcomes once it is answered, or ask it again with can_wait if it can wait for a ticket.`,
      { details: { question_id: needed.id } },
    );
  }
  if (inTheWay) {
    const next = !mayWithdraw(w, deps, by, inTheWay)
      ? 'Wait for the owner to answer it, or have its coordinator withdraw it with withdraw_decision (question_id, reason, coordinator) if it is out of date.'
      : several(deps)
        ? `Wait for the owner to answer it, or ask again with replaces: "${inTheWay.id}" to ask it in another way.`
        : 'Wait for the owner to answer it, or withdraw it with withdraw_decision (question_id, reason, run_id) if it is out of date.';
    throw new ToolError(
      'validation',
      `${item.id} already has an open question: ${quote(inTheWay.text)}. ${next}`,
      { details: { question_id: inTheWay.id } },
    );
  }
  // A question that names what it replaces is meant to change it, so it reaches the owner.
  const names = several(deps) && (replace !== null || input.rule?.replaces !== undefined);
  const settled = planningForm || names ? null : settledQuestion(w.db, deps, item, input.question);
  if (settled) return { kind: 'settled', settled };
  return { kind: 'new', fields, replace };
}

/**
 * The question `by` was stored and replaces `old`: close `old`, in the same write
 * and so in the same mutation. The history names both: the new question stores
 * `replaces_id`, and the withdrawal of the old one says what replaced it. Its
 * discussion ends as replaced, with what was agreed, before the withdrawal could
 * end it as withdrawn. Returns what undoing restores beside the withdrawal's own
 * event.
 */
export function replaced(
  w: WriteContext,
  deps: ServiceDeps,
  old: StoredQuestion,
  by: string,
): InverseOp[] {
  const next = w.require('questions', by) as StoredQuestion;
  const agreed = next.agreed ? (JSON.parse(next.agreed) as string[]) : [];
  const ended = end(w, { kind: 'question', id: old.id }, { kind: 'replaced', by, agreed });
  const who = withdrawnBy(w, { run: callingRun(w) }, old);
  withdrawQuestion(w, deps, old, {
    by: who,
    reason: `Asked again as: ${next.text}`,
    // After a talk, the history says what was agreed (DKT-608).
    summary: `${who} replaced a question: ${quote(old.text, 200)} with ${quote(next.text, 200)}${agreed.length > 0 ? `. Agreed: ${quote(agreed.join(' '), 300)}` : ''}`,
    data: { run_id: old.run_id, replaced_by: by, ...(agreed.length > 0 ? { agreed } : {}) },
  });
  return ended;
}

/**
 * An open question or an unread answer keeps an existing permission from being
 * relied on: `permissionHeld` (permission.ts) by the switch. Without the config
 * (a direct call), the stricter rule of the switch off.
 */
export function holdsPermission(
  r: ReadContext,
  deps: Pick<ServiceDeps, 'config'> | undefined,
  itemId: string,
): boolean {
  return permissionHeld(r, deps ? several(deps) : false, itemId);
}

/**
 * The open question that keeps Docket from asking its own question of `kind`
 * (known gaps, scope) on `itemId`. With several questions on, only an open
 * question of the same kind: Docket asks beside the others. With them off, as
 * before, the newest open question of any kind.
 */
export function ownQuestionInTheWay(
  r: ReadContext,
  deps: Pick<ServiceDeps, 'config'> | undefined,
  itemId: string,
  kind: QuestionKind,
): StoredQuestion | null {
  // Without the config (a direct call), as with the switch off.
  if (deps && several(deps)) return openOfForm(r, itemId, kind);
  return (
    (r.db.sqlite
      .prepare(
        'SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1',
      )
      .get(itemId) as StoredQuestion | undefined) ?? null
  );
}
