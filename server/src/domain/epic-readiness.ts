/**
 * An epic starts only when its tickets are ready (owner decision 58; BUILD_SPEC
 * §5.41).
 *
 * **Known gaps.** A ticket can carry up to six things implementation will
 * settle (`items.known_gaps`). Moving a Planning ticket with open gaps to Ready
 * needs the owner's approval: an agent's `set_status ready` is refused and
 * Docket asks the owner through the question form ("Approve moving GF-1 to
 * Ready with these gaps?"), and the owner can also approve on the item page.
 * Approval records an owner decision on the ticket listing the gaps and moves
 * it to Ready. Changing a gap, or moving the ticket back to Planning, clears
 * the approval. The implementer reads them in `get_context` and records how
 * each was settled with `update_item known_gaps`.
 *
 * Child claims follow the ticket's computed Build or Release phase. Existing
 * epic readiness details still surface unshaped tickets after work starts.
 */
import {
  GAP_APPROVE_OPTION,
  GAP_KEEP_OPTION,
  LIMITS,
  QUESTION_FORM,
  ToolError,
  type EpicReadiness,
  type KnownGaps,
  type QuestionForm,
  type Status,
  type UnshapedTicket,
  type WorkflowState,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { Config } from '../config.js';
import { evaluate } from './workflow/engine.js';
import { applyTransitions, engineWrites } from './workflow/transitions.js';
import { ownerManualStatusMove } from './workflow/transitions.js';
import type { ServiceDeps } from './contracts.js';
import { assertEpicPlanningReady, epicPlanningOf } from './epic-planning.js';
import { assertKnockOnsReady, assertNoCrossEpicTicketLinks } from './readiness.js';
import { newId } from './ids.js';
import {
  activeLead,
  assertCallerRun,
  callerName,
  leaseExpired,
  ms,
  requireItem,
  type ItemRow,
} from './model.js';
import { hasDeclared } from './shared-changes.js';
import { clearShaping, needsShapingOf } from './shaping.js';
import { readySnapshot } from './ready-acceptance.js';
import type { InverseOp, WriteContext } from './write.js';
import { canDeliverAnswer } from './questions/rights.js';
import { save } from './questions/answers.js';
import { ownQuestionInTheWay } from './questions/rules.js';
import { kindOf, type StoredQuestion } from './questions/state.js';
import { ownReach, storeQuestion } from './questions/store.js';
import { parseQuestionForm } from './question-form.js';
import type { OutdatedRequest } from './questions/retire.js';

// ---- Known gaps: storage ----

export interface StoredGap {
  gap: string;
  reason?: string | null;
  settlement_plan?: string | null;
  settled: string | null;
  settled_by?: string | null;
  settled_at?: string | null;
  added_by?: string | null;
  added_at?: string | null;
  approved?: { decision_id: string; at: string } | null;
}

export interface StoredGaps {
  gaps: StoredGap[];
  approved: { decision_id: string; at: string } | null;
}

/** The stored value, from the raw column (JSON text) or an already parsed one. */
export function storedGaps(raw: unknown): StoredGaps | null {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<StoredGaps>;
  if (!Array.isArray(v.gaps) || v.gaps.length === 0) return null;
  const approved = v.approved ?? null;
  // Old rows recorded approval once for the list. Keep that authority on each
  // original gap when a later append makes the list itself unapproved.
  return {
    gaps: v.gaps.map((g) => ({ ...g, approved: g.approved === undefined ? approved : g.approved })),
    approved,
  };
}

export const openGaps = (s: StoredGaps | null): StoredGap[] =>
  s ? s.gaps.filter((g) => !g.settled) : [];

/** An open point is an owner task only while the owner can approve it. */
export const canApproveOpenGaps = (status: Status): boolean => status === 'planning';

/** What `get_item`, `get_context` and the item page show; undefined when it names none. */
export function knownGapsView(raw: unknown): KnownGaps | undefined {
  const s = storedGaps(raw);
  if (!s) return undefined;
  return {
    gaps: s.gaps.map((g, i) => ({
      n: i + 1,
      gap: g.gap,
      reason: g.reason ?? null,
      settlement_plan: g.settlement_plan ?? null,
      settled: g.settled ?? null,
      approved: g.approved ?? null,
      added_by: g.added_by ?? null,
      added_at: g.added_at ?? null,
    })),
    open: openGaps(s).length,
    approved: s.approved,
  };
}

/** The item's stored gaps, read fresh. */
export function gapsOf(db: Db, id: string): StoredGaps | null {
  const row = db.sqlite.prepare('SELECT known_gaps FROM items WHERE id = ?').get(id) as
    { known_gaps: string | null } | undefined;
  return storedGaps(row?.known_gaps ?? null);
}

/** True when the owner's approval covers every open gap: nothing more to ask. */
export const gapsCleared = (s: StoredGaps | null) => openGaps(s).every((g) => !!g.approved);

const sameTexts = (a: readonly { gap: string }[], b: readonly { gap: string }[]) =>
  a.length === b.length && a.every((g, i) => g.gap === b[i]!.gap);

const UNSHAPED_STATUSES: readonly Status[] = ['inbox', 'planning'];

/**
 * `update_item known_gaps`: the new stored value. In Inbox or Planning the list
 * is replaced, and changing a gap clears the owner's approval. Past Planning
 * Ready permits settlement only. In progress and Review permit the lead or a
 * child run to append unapproved gaps with reasons and settlement plans.
 * Earlier entries remain immutable except for settlement.
 */
export function editGaps(
  w: WriteContext,
  item: Pick<ItemRow, 'id' | 'status'>,
  input: readonly {
    gap: string;
    reason?: string | undefined;
    settlement_plan?: string | undefined;
    settled?: string | undefined;
  }[],
): { value: StoredGaps | null; changed: boolean } {
  const before = gapsOf(w.db, item.id);
  const current = before?.gaps ?? [];
  const who = callerName(w.db, w.actor);
  const shaping = UNSHAPED_STATUSES.includes(item.status);
  const append =
    (item.status === 'progress' || item.status === 'review') &&
    input.length > current.length &&
    current.every((g, i) => g.gap === input[i]?.gap);
  const planningShapeKept =
    sameTexts(current, input) &&
    current.every(
      (g, i) =>
        (input[i]?.reason ?? g.reason ?? null) === (g.reason ?? null) &&
        (input[i]?.settlement_plan ?? g.settlement_plan ?? null) === (g.settlement_plan ?? null),
    );
  if (!shaping && !sameTexts(current, input) && !append) {
    throw new ToolError(
      'validation',
      item.status === 'ready'
        ? current.length === 0
          ? `${item.id} is ready, so it has no known gaps to add. To name gaps, move it back to Planning; moving it to Ready again then needs the owner's approval.`
          : `${item.id} is ready: keep the same ${current.length} gaps in order and change only settled. To add gaps, move it back to Planning.`
        : current.length === 0
          ? `${item.id} is ${item.status}; to add gaps, send new gaps with reason and settlement_plan from the live lead or a child run while in progress or review.`
          : `${item.id} is ${item.status}: send all ${current.length} existing gaps unchanged and in order (except settled), then add new gaps with reason and settlement_plan from the live lead or a child run while in progress or review.`,
      { details: { status: item.status, known_gaps: current.map((g) => g.gap) } },
    );
  }
  if (append) {
    const lead = activeLead(w.db, item.id);
    const actorRun = assertCallerRun(w.db, w.actor, w.now);
    if (
      !lead ||
      !actorRun ||
      actorRun.item_id !== item.id ||
      (w.actor.run_id !== lead.id && actorRun.parent_run_id !== lead.id)
    ) {
      throw new ToolError(
        'forbidden',
        `Only ${item.id}'s lead or its child run can append a known gap.`,
      );
    }
    if (leaseExpired(lead, w.now)) {
      throw new ToolError(
        'conflict',
        `${item.id}'s lead lease has expired; claim the lead again before appending a known gap.`,
      );
    }
    for (let i = current.length; i < input.length; i++) {
      const fresh = input[i]!;
      if (!fresh.reason?.trim() || !fresh.settlement_plan?.trim() || fresh.settled !== undefined) {
        throw new ToolError(
          'validation',
          `Appended known gap ${i + 1} needs a nonblank reason and settlement_plan and must start open (omit settled).`,
        );
      }
    }
  }
  const gaps = input.map((g, i): StoredGap => {
    const old = shaping ? current.find((c) => c.gap === g.gap) : current[i];
    if (
      !shaping &&
      old &&
      ((g.reason !== undefined && g.reason !== (old.reason ?? undefined)) ||
        (g.settlement_plan !== undefined &&
          g.settlement_plan !== (old.settlement_plan ?? undefined)))
    ) {
      throw new ToolError(
        'validation',
        `Existing known gap ${i + 1} is immutable except for settled.`,
      );
    }
    const settled = g.settled ?? old?.settled ?? null;
    const same = settled === (old?.settled ?? null);
    return {
      gap: g.gap,
      reason: g.reason ?? old?.reason ?? null,
      settlement_plan: g.settlement_plan ?? old?.settlement_plan ?? null,
      settled,
      settled_by: same ? (old?.settled_by ?? null) : settled ? who : null,
      settled_at: same ? (old?.settled_at ?? null) : settled ? w.now : null,
      added_by: old?.added_by ?? (append && i >= current.length ? who : null),
      added_at: old?.added_at ?? (append && i >= current.length ? w.now : null),
      approved: shaping && !planningShapeKept ? null : (old?.approved ?? null),
    };
  });
  const textsKept = shaping ? planningShapeKept : sameTexts(current, gaps);
  const value: StoredGaps | null =
    gaps.length === 0 ? null : { gaps, approved: textsKept ? (before?.approved ?? null) : null };
  const changed = JSON.stringify(value) !== JSON.stringify(before);
  return { value, changed };
}

// ---- Known gaps: asking the owner ----

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** The question Docket asks for a Planning ticket with open gaps (decision 47's form). */
export function gapsQuestion(
  item: Pick<ItemRow, 'id' | 'title'>,
  gaps: readonly string[],
  who: string,
): { text: string; form: QuestionForm } {
  const list = gaps.map((g, i) => `${i + 1}) ${g}`).join('; ');
  return {
    text: `Approve moving ${item.id} to Ready with these gaps?`,
    form: {
      context: clip(
        `${who} shaped ${item.id} “${item.title}” but left ${gaps.length === 1 ? 'one thing' : `${gaps.length} things`} to settle during implementation: ${list}.`,
        QUESTION_FORM.context,
      ),
      why_it_matters:
        'A ticket in Planning still has gaps, and its epic can’t start until every ticket is Ready. Approving lets this one count as Ready now, and the implementer settles each gap and records how.',
      options: [
        {
          label: GAP_APPROVE_OPTION,
          description: `Move ${item.id} to Ready now, with these gaps recorded as your decision on it.`,
          consequences:
            'Its epic can start. The implementer shapes each gap during the work and records how it was settled.',
          recommended: true,
        },
        {
          label: GAP_KEEP_OPTION,
          description: `Leave ${item.id} in Planning until someone shapes these gaps.`,
          consequences: 'Its epic can’t start until this ticket is Ready.',
        },
      ],
      recommendation_reason:
        'The agent that shaped it judged these gaps safe to settle during implementation.',
      details: null,
      ready_with_gaps: { gaps: [...gaps] },
    },
  };
}

/**
 * The run Docket's question would be bound to: the caller's lead on the item,
 * also when the caller named no run_id (`askAboutGaps`).
 */
function boundRun(w: WriteContext, id: string) {
  const lead = activeLead(w.db, id);
  return lead &&
    w.actor.kind === 'agent' &&
    lead.client === w.actor.client &&
    lead.session_id === w.actor.session_id
    ? lead
    : undefined;
}

/**
 * The question in the way of Docket's own about the gaps (DKT-654: with several
 * questions on, only its own one, found among several), whether it is that one,
 * and whether the caller has an answer to read first. The answer is read as the
 * run the question would be bound to, so a lead that left out run_id isn't
 * asked again after the owner said no.
 */
function questionState(w: WriteContext, deps: ServiceDeps, id: string) {
  const open = ownQuestionInTheWay(w, deps, id, 'known_gaps');
  const run = boundRun(w, id);
  const reader = run && !w.actor.run_id ? { ...w.actor, run_id: run.id } : w.actor;
  const unreadForCaller = (
    w.db.sqlite
      .prepare(
        `SELECT * FROM questions WHERE item_id = ? AND withdrawn_at IS NULL
         AND answered_at IS NOT NULL AND read_by_agent_at IS NULL`,
      )
      .all(id) as StoredQuestion[]
  ).some((question) =>
    canDeliverAnswer(
      w.db,
      reader,
      question,
      undefined,
      w.now,
      question.asking_session_id ? deps.liveSession?.(question.asking_session_id) : undefined,
      deps.config.liveWindowMs,
    ),
  );
  return {
    open,
    gapsAsked: !!open && kindOf(open) === 'known_gaps',
    unreadForCaller,
    /** The run to name when the caller left it out. */
    runId: run && !w.actor.run_id ? run.id : null,
  };
}

/**
 * The refusal of an agent's `set_status ready` on a Planning ticket with open,
 * unapproved gaps. The move rolls back, so the adapter writes
 * `recordRejection`: the question to the owner, unless one is already open.
 */
export class GapsRefusal extends ToolError {
  readonly recordRejection: (w: WriteContext) => void;
  constructor(
    w: WriteContext,
    deps: ServiceDeps,
    item: Pick<ItemRow, 'id' | 'type' | 'title' | 'project_key'>,
    gaps: StoredGaps,
  ) {
    const open = openGaps(gaps).map((g) => g.gap);
    const state = questionState(w, deps, item.id);
    const n = `${open.length} open known gap${open.length === 1 ? '' : 's'}`;
    const asks = !state.open && !state.unreadForCaller;
    const tail = state.gapsAsked
      ? `Docket already asked the owner to approve them; the answer arrives in get_item. Leave ${item.id} in Planning until then.`
      : state.unreadForCaller
        ? `Read the owner's waiting answer with get_item${state.runId ? ` (run_id "${state.runId}")` : ''} first, then try again.`
        : state.open
          ? `${item.id} has another open question; once the owner answers it, try again and Docket will ask about the gaps.`
          : `Docket asked the owner: “Approve moving ${item.id} to Ready with these gaps?” The answer arrives in get_item, and if they approve, ${item.id} moves to Ready. Until then leave it in Planning, or settle the gaps (update_item known_gaps) and try again.`;
    super(
      'forbidden',
      `${item.id} has ${n}, so moving it to Ready needs the owner's approval. ${tail}`,
      {
        details: {
          known_gaps: open,
          asked: asks || state.gapsAsked,
          ...(state.open ? { question_id: state.open.id } : {}),
          ask: 'the owner',
        },
      },
    );
    this.name = 'GapsRefusal';
    this.recordRejection = (w) => {
      if (!asks) return;
      askAboutGaps(w, deps, item, open);
    };
  }
}

/** Insert Docket's question for the gaps, as `ask_owner` would, for the caller. */
function askAboutGaps(
  w: WriteContext,
  deps: ServiceDeps,
  item: Pick<ItemRow, 'id' | 'type' | 'title' | 'project_key'>,
  gaps: readonly string[],
): void {
  const state = questionState(w, deps, item.id);
  if (state.open || state.unreadForCaller) return;
  const who = callerName(w.db, w.actor);
  const { text, form } = gapsQuestion(item, gaps, who);
  // The asking run or the exact no-claim MCP session (a planner usually has no run).
  const lead = boundRun(w, item.id);
  const runId = lead?.id ?? null;
  const id = newId('q', ms(w.now));
  storeQuestion(w, 'docket', {
    id,
    item_id: item.id,
    reach: ownReach(item),
    run_id: runId,
    asking_session_id: runId ? null : (w.actor.session_id ?? null),
    asking_client: runId ? null : w.actor.client,
    text,
    asked_by: who,
    answer: null,
    answered_at: null,
    read_by_agent_at: null,
    form: JSON.stringify(form),
    answer_choice: null,
  });
  if (runId && lead?.state === 'open') w.update('runs', runId, { state: 'needs_input' });
  w.event({
    type: 'question.asked',
    summary: `${who} asks: “${text}”`,
    item_id: item.id,
    project_key: item.project_key,
    data: { question_id: id, run_id: runId, known_gaps: gaps },
    objects: [{ kind: 'question', id }, ...(runId ? [{ kind: 'run' as const, id: runId }] : [])],
  });
}

/** Throw `GapsRefusal` when an agent's Planning → Ready move still needs the owner. */
export function assertGapsApproved(w: WriteContext, deps: ServiceDeps, item: ItemRow): void {
  const gaps = gapsOf(w.db, item.id);
  if (!gaps || gapsCleared(gaps)) return;
  throw new GapsRefusal(w, deps, item, gaps);
}

// ---- Known gaps: the owner's approval ----

/**
 * The owner approves a ticket's open gaps: an owner decision on the ticket
 * listing them, and `approved` on the stored value. With `move`, a Planning
 * ticket whose shared changes are declared also moves to Ready (the question);
 * on the item page the owner's status move does it. Every write carries
 * its inverse, so the owner's action is one undo.
 */
export function approveGaps(
  w: WriteContext,
  deps: ServiceDeps,
  item: ItemRow,
  opts: { via: 'question' | 'item_page'; note?: string | null; move: boolean },
): { decision_id: string; moved: boolean } {
  if (w.actor.kind !== 'owner') {
    throw new ToolError(
      'forbidden',
      'Only the owner can approve known gaps. To ask, use set_status ready.',
    );
  }
  const gaps = gapsOf(w.db, item.id);
  const open = openGaps(gaps);
  if (!gaps || open.length === 0) {
    throw new ToolError('validation', `${item.id} has no open known gaps to approve.`, {
      details: { known_gaps: [] },
    });
  }
  if (!canApproveOpenGaps(item.status)) {
    throw new ToolError(
      'validation',
      `${item.id} is ${item.status}; known gaps are approved when a Planning ticket moves to Ready.`,
      { details: { status: item.status } },
    );
  }
  const moved = opts.move && hasDeclared(w.db, item.id);
  if (moved) assertKnockOnsReady(w.db, [item]);
  const engineMove =
    moved && (item.type === 'Epic' || !!item.epic_id) && engineWrites(deps.config, 'planning');
  if (moved && item.type === 'Epic') assertEpicPlanningReady(w, item);
  const record = deps.services().decisions.publish(w, {
    project: item.project_key,
    scope: { kind: 'item', id: item.id },
    title: clip(`Ready with known gaps: ${item.id}`, LIMITS.decision_title),
    decision: clip(
      `Move ${item.id} to Ready with these known gaps, settled during implementation:\n${open.map((g) => `- ${g.gap}`).join('\n')}`,
      LIMITS.decision_md,
    ),
    ...(opts.note ? { rationale: clip(opts.note, LIMITS.rationale_md) } : {}),
  });
  const approved = { decision_id: record.id, at: w.now };
  const set: Record<string, unknown> = {
    known_gaps: { gaps: gaps.gaps.map((g) => (!g.settled ? { ...g, approved } : g)), approved },
  };
  if (moved) {
    Object.assign(set, clearShaping(w.db, item.id), readySnapshot(w, item.id));
  }
  const inverse: InverseOp[] =
    moved && !engineMove
      ? ownerManualStatusMove(w, item.id, 'ready', deps.config, set)
      : [w.update('items', item.id, set)];
  const how = opts.via === 'question' ? 'in your answer' : 'on the item page';
  const seq = w.event({
    type: moved && !engineMove ? 'item.status_changed' : 'item.updated',
    summary:
      moved && !engineMove
        ? `You approved ${item.id}'s ${open.length} known gap${open.length === 1 ? '' : 's'} ${how} and moved it from planning to ready`
        : `You approved ${item.id}'s ${open.length} known gap${open.length === 1 ? '' : 's'} ${how}`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      ...(moved && !engineMove
        ? { status: { old: 'planning', new: 'ready' } }
        : { fields: ['known_gaps'] }),
      known_gaps: { approved: record.id, gaps: open.map((g) => g.gap) },
    },
    inverse,
    objects: [{ kind: 'decision', id: record.id }],
  });
  if (engineMove) applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
  if (opts.via === 'item_page') answerGapsQuestion(w, deps, item);
  return { decision_id: record.id, moved };
}

/**
 * Approving on the item page answers Docket's open question about the gaps, so it
 * leaves Needs you. It is answered as any answer is (`answers.save`): its record,
 * its discussion and its run follow (DKT-654). The gaps are approved already, so
 * the answer approves nothing more.
 */
function answerGapsQuestion(w: WriteContext, deps: ServiceDeps, item: ItemRow): void {
  const state = questionState(w, deps, item.id);
  if (!state.open || !state.gapsAsked) return;
  save(
    w,
    deps,
    state.open,
    { option: GAP_APPROVE_OPTION, note: 'Approved on the item page.' },
    state.open.revision,
  );
}

/** DKT-658: the gaps the owner was asked about are still the open ones, in order. */
const sameGaps = (asked: readonly string[], open: readonly string[]) =>
  asked.length === open.length && asked.every((g, i) => g === open[i]);

/** DKT-658: what changed in the gaps of a request, and what they are now. */
function gapsChange(open: readonly string[]): Pick<OutdatedRequest, 'changed' | 'now'> {
  return {
    changed: 'the known gaps changed',
    now: open.length
      ? clip(`They are now: ${open.map((g, i) => `${i + 1}) ${g}`).join('; ')}.`, 1_500)
      : 'None is open now.',
  };
}

/**
 * DKT-658: Docket's open questions about `itemId`'s gaps that asked about other
 * open gaps than it has now, with what changed (`questions/retire.ts` retires
 * them). Approving, settling outside Planning and clearing an approval keep the
 * open list, so they retire nothing.
 */
export function outdatedGapsRequests(w: WriteContext, itemId: string): OutdatedRequest[] {
  const asked = w.db.sqlite
    .prepare(
      `SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL
       ORDER BY created_at, id`,
    )
    .all(itemId) as StoredQuestion[];
  const open = openGaps(gapsOf(w.db, itemId)).map((g) => g.gap);
  return asked.flatMap((question) => {
    const gaps = parseQuestionForm(question.form)?.ready_with_gaps?.gaps;
    if (!gaps || sameGaps(gaps, open)) return [];
    return [{ question, ...gapsChange(open) }];
  });
}

/**
 * The answer hook: picking "Approve with these gaps" on Docket's question
 * approves them, when the ticket is still in Planning with the same open gaps.
 * A question whose gaps changed is retired in the write that changed them
 * (DKT-658); should the gaps differ anyway, the answer is refused with what
 * changed, so it is never saved without effect.
 */
export function onGapsAnswer(
  w: WriteContext,
  deps: ServiceDeps,
  itemId: string,
  form: QuestionForm | null,
  choice: { option: string; note: string | null } | null,
): void {
  if (!form?.ready_with_gaps || choice?.option !== GAP_APPROVE_OPTION) return;
  const item = w.require('items', itemId) as unknown as ItemRow;
  const gaps = gapsOf(w.db, item.id);
  const open = openGaps(gaps).map((g) => g.gap);
  const asked = form.ready_with_gaps.gaps;
  if (!sameGaps(asked, open)) {
    const change = gapsChange(open);
    throw new ToolError(
      'conflict',
      `Docket can’t approve these gaps: ${change.changed} after you were asked. ${change.now} Nothing was saved. The agent asks again with the gaps as they are now.`,
      { details: { known_gaps: open } },
    );
  }
  if (item.status !== 'planning' || open.length === 0 || gaps?.approved) return;
  approveGaps(w, deps, item, { via: 'question', note: choice.note, move: true });
}

/** Moving back to Planning clears the approval: the next Ready needs it again. */
export function clearApproval(db: Db, id: string): Record<string, unknown> {
  const gaps = gapsOf(db, id);
  return gaps?.approved || gaps?.gaps.some((g) => g.approved)
    ? { known_gaps: { gaps: gaps.gaps.map((g) => ({ ...g, approved: null })), approved: null } }
    : {};
}

// ---- The epic start check ----

/** Each epic's non-archived Inbox and Planning tickets, by ID. */
export function unshapedByEpic(db: Db, epicIds?: readonly string[]): Map<string, UnshapedTicket[]> {
  const rows = db.sqlite
    .prepare(
      `SELECT id, title, status, epic_id, type, archived_at, shaping FROM items
       WHERE epic_id IS NOT NULL AND archived_at IS NULL AND status IN ('inbox', 'planning')
         AND type <> 'Epic'
         ${epicIds ? 'AND epic_id IN (SELECT value FROM json_each(?))' : ''}`,
    )
    .all(...(epicIds ? [JSON.stringify(epicIds)] : [])) as (UnshapedTicket & {
    epic_id: string;
    type: ItemRow['type'];
    archived_at: string | null;
    shaping: string | null;
  })[];
  // Decision 65: the ones waiting for a planner are marked.
  const shaping = needsShapingOf(db, rows);
  const out = new Map<string, UnshapedTicket[]>();
  for (const r of rows) {
    const list = out.get(r.epic_id) ?? [];
    list.push({
      id: r.id,
      title: r.title,
      status: r.status,
      ...(shaping.has(r.id) ? { needs_shaping: true as const } : {}),
    });
    out.set(r.epic_id, list);
  }
  for (const list of out.values()) list.sort((a, b) => compareKeys(a.id, b.id));
  return out;
}

/** GF-2 before GF-10. */
function compareKeys(a: string, b: string): number {
  const [pa, na] = splitKey(a);
  const [pb, nb] = splitKey(b);
  return pa.localeCompare(pb) || na - nb || a.localeCompare(b);
}
function splitKey(id: string): [string, number] {
  const m = /^(.*?)-(\d+)$/.exec(id);
  return m ? [m[1]!, Number(m[2])] : [id, 0];
}

const NOT_STARTED: readonly Status[] = ['inbox', 'planning', 'ready'];
const STARTED: readonly Status[] = ['progress', 'review'];

/** Not ready (before it starts) or started unshaped; null when every ticket is at least Ready. */
export function readinessOf(
  epic: { status: Status },
  unshaped: readonly UnshapedTicket[] | undefined,
): EpicReadiness | null {
  if (!unshaped || unshaped.length === 0) return null;
  if (NOT_STARTED.includes(epic.status)) return { state: 'not_ready', unshaped: [...unshaped] };
  if (STARTED.includes(epic.status)) return { state: 'started_unshaped', unshaped: [...unshaped] };
  return null;
}

/** One epic's readiness. */
export function epicReadiness(db: Db, epic: Pick<ItemRow, 'id' | 'type' | 'status'>) {
  if (epic.type !== 'Epic') return null;
  return readinessOf(epic, unshapedByEpic(db, [epic.id]).get(epic.id));
}

/** No ticket starts or resumes while its epic is Inbox or Planning. */
export function ticketBuildPhaseOpen(
  db: Db,
  ticket: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  config: Config,
  now: string,
): boolean {
  return (
    !!ticket.epic_id &&
    ['build', 'release'].includes(evaluate(db, ticket.id, now, { config }).phase)
  );
}

/** DKT-791: what Docket's runner puts before a refused claim's own words (dispatch-loop.mjs). */
export const CLAIM_REFUSED = 'Docket refused the claim: ';
/** DKT-791: after three failed starts Docket waits for one of these, whatever the refusal said. */
export const claimRetry = (id: string) =>
  `Then claim ${id}, or move it to Planning and back to Ready so Docket tries again.`;

/** DKT-791: why a ticket's workflow doesn't let it start, as claim_lead refuses it. */
export interface TicketStartRefusal {
  state: WorkflowState;
  next_action: string | null;
  message: string;
  details: {
    epic: string;
    epic_status: Status;
    ticket_type: ItemRow['type'];
    phase: WorkflowState['phase'];
    next_action: string | null;
  };
}

/**
 * DKT-791: the one workflow gate for a ticket's start. claim_lead, a resume and the dispatcher
 * all read it, so Docket never offers a worker a ticket its claim refuses. Null: it may start.
 */
export function ticketStartRefusal(
  db: Db,
  ticket: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  config?: Config,
  now?: string,
): TicketStartRefusal | null {
  if (!ticket.epic_id) return null;
  if (config?.engineWrites.length === 0) return null;
  const epic = requireItem(db, ticket.epic_id);
  const state = evaluate(db, ticket.id, now ?? new Date().toISOString(), { config });
  // A parked or active lead puts the ticket in Build even after its epic
  // returns to Planning. The lead alone cannot authorize further work.
  const beforeBuild = epic.status === 'planning' || epic.status === 'inbox';
  if (state.phase === 'release' || (state.phase === 'build' && !beforeBuild)) return null;
  const verificationReason =
    epic.status === 'planning'
      ? epicPlanningOf(db, epic, config)?.steps.find((step) => step.key === 'verification')?.reason
      : null;
  const parentBlocksBuild = beforeBuild && state.phase === 'build';
  const nextAction = parentBlocksBuild
    ? `Return epic ${epic.id} to Build first`
    : verificationReason?.startsWith('Readiness is stale:')
      ? verificationReason
      : state.next_action;
  return {
    state,
    next_action: nextAction,
    message: parentBlocksBuild
      ? `${ticket.id} cannot start while epic ${epic.id} is in ${epic.status}. ${nextAction}.`
      : `${ticket.id} cannot start while its workflow phase is ${state.phase}. ${nextAction ?? 'Read the epic workflow state.'}.`.replace(
          /\.\.$/,
          '.',
        ),
    details: {
      epic: epic.id,
      epic_status: epic.status,
      ticket_type: ticket.type,
      phase: state.phase,
      next_action: nextAction,
    },
  };
}

export function assertTicketStartAllowed(
  db: Db,
  ticket: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  config?: Config,
  now?: string,
): void {
  if (!ticket.epic_id) return;
  assertNoCrossEpicTicketLinks(db, ticket, 'work');
  const refusal = ticketStartRefusal(db, ticket, config, now);
  if (refusal) throw new ToolError('epic_not_ready', refusal.message, { details: refusal.details });
}
