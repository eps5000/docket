/**
 * Planning on the epic (DKT-151 T1, DKT-153; BUILD_SPEC §5.52; shared
 * epic-planning.ts has the rules in words).
 *
 * Storage, no migration: the request lives in the epic's `type_info`
 * (`planning_request: { by, at, note, picked_up_by, picked_up_at,
 * withdrawn_at }`). One request at a time: a new one replaces a withdrawn or
 * picked-up one, and Activity keeps the history.
 *
 * - `request` (the owner's browser only; an agent credential never reaches
 *   `/api`, and a script is `forbidden`): an Inbox or Planning epic with no
 *   lead and no request waiting. Inbox moves to Planning in the same write.
 *   Undoable: the event carries the inverse.
 * - `withdraw` (the owner's browser only): a request nobody picked up.
 * - `pickUp` (the claim path, runs.ts): a `claim_lead` on the epic marks a
 *   waiting request picked up by the claim's label.
 *
 * Docket starts, schedules or messages no agent here (constitution I).
 */
import {
  ToolError,
  type EpicPlanning,
  type EpicPlanningStep,
  type EpicPlanningState,
  type EpicReadinessResult,
  type ItemSummary,
  type PlanningRequest,
  type QuestionKind,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { EpicPlanningService, ServiceDeps } from './contracts.js';
import { activeLead, requireItem, summaryOf, windowsOf, type ItemRow } from './model.js';
import {
  assertEpicTicketKnockOnsReady,
  lastShapeChange,
  READINESS_PLANNING_CHANGE_SQL,
} from './readiness.js';
import { applyTransitions, engineWrites } from './workflow/transitions.js';
import { ownerManualStatusMove } from './workflow/transitions.js';
import { crossEpicTicketLinksForTicket } from './links.js';
import { shapingMissing } from './shaping.js';
import {
  planningApprovalFacts,
  usesLegacyPlanningBridge,
  type PlanningApprovalFacts,
} from './workflow/planning-approval.js';
import { typeInfoOf, type StoredPlanningRequest, type TypeInfo } from './ticket-types.js';
import { latestScopeChange, scopeChangeLabel } from './workflow/scope-currency.js';
import type { InverseOp, WriteContext } from './write.js';
import { queueTurn } from './chat-turns.js';
import { cancelQueuedPlanningTurn } from './chat-leads.js';
import {
  holding,
  kindOf,
  untied,
  type QuestionRead,
  type StoredQuestion,
} from './questions/state.js';

const PLANNABLE = new Set(['inbox', 'planning']);
const AT_LEAST_READY = ['ready', 'progress', 'review', 'done'];

/** The substantive cursor behind a planning-form answer, shared with migration coverage. */
export const readinessPlanningFallbackSql = () => `${READINESS_PLANNING_CHANGE_SQL}
  AND NOT (e.type = 'question.answered' AND EXISTS (
    SELECT 1 FROM questions q WHERE q.id = json_extract(e.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN json_extract(q.form, '$.form.kind') ELSE NULL END
        IN ('approve_planning_set', 'confirm_outcomes')))`;

/** The stored request, withdrawn or not; null when the epic never had one. */
function storedRequest(row: Pick<ItemRow, 'type_info'>): StoredPlanningRequest | null {
  return typeInfoOf(row.type_info ?? null)?.planning_request ?? null;
}

/** The request as agents and the page read it: null when there is none or it was withdrawn. */
export function planningRequestOf(
  row: Pick<ItemRow, 'type' | 'type_info'>,
): PlanningRequest | null {
  if (row.type !== 'Epic') return null;
  const stored = storedRequest(row);
  if (!stored || stored.withdrawn_at) return null;
  return {
    by: 'owner',
    at: stored.at,
    note: stored.note ?? null,
    picked_up_by: stored.picked_up_by ?? null,
    picked_up_at: stored.picked_up_at ?? null,
  };
}

/** A request that waits for a producer: not withdrawn and not picked up. */
const waiting = (r: StoredPlanningRequest | null): boolean =>
  !!r && !r.withdrawn_at && !r.picked_up_by;

/** The request, for coordinators, while its epic is still Inbox or Planning. */
export function openPlanningRequestOf(
  row: Pick<ItemRow, 'type' | 'type_info' | 'status' | 'archived_at'>,
): PlanningRequest | null {
  if (row.archived_at || !PLANNABLE.has(row.status)) return null;
  return planningRequestOf(row);
}

function writeRequest(w: WriteContext, item: ItemRow, request: StoredPlanningRequest): InverseOp {
  const info: TypeInfo = {
    ...(typeInfoOf(item.type_info ?? null) ?? {}),
    planning_request: request,
  };
  return w.update('items', item.id, { type_info: info });
}

/** The owner's browser only, as updater.ts: a script, an agent or an unknown way is refused. */
function assertOwnerBrowser(w: WriteContext, what: string): void {
  if (w.actor.kind !== 'owner' || w.actor.via?.via !== 'browser') {
    throw new ToolError(
      'forbidden',
      `Only the owner ${what}, with the button on the epic page. A script or an agent can not.`,
    );
  }
}

function requireEpic(w: WriteContext, id: string, expectedVersion: number): ItemRow {
  const item = requireItem(w.db, id);
  if (item.type !== 'Epic') {
    throw new ToolError('validation', `${item.id} is a ${item.type}; only an epic is planned.`, {
      details: { type: item.type },
    });
  }
  if (item.version !== expectedVersion) {
    throw new ToolError(
      'conflict',
      `${item.id} changed since you opened it (v${expectedVersion}, now v${item.version}). Reload and try again.`,
      { details: { expected_version: expectedVersion, version: item.version } },
    );
  }
  return item;
}

/**
 * The pickup, inside a `claim_lead` on an epic: a waiting request is marked
 * picked up by the claim's label. Returns whether it was.
 */
export function pickUpPlanningRequest(
  w: WriteContext,
  item: ItemRow,
  label: string | null,
): boolean {
  if (item.type !== 'Epic') return false;
  const current = requireItem(w.db, item.id);
  const stored = storedRequest(current);
  if (!stored || !waiting(stored)) return false;
  writeRequest(w, current, {
    ...stored,
    picked_up_by: label ?? w.actor.client ?? 'agent',
    picked_up_at: w.now,
  });
  return true;
}

/** The latest readiness result recorded on the epic, with the versions it checked. */
export function latestReadiness(db: Db, epic: string): EpicReadinessResult | null {
  const last = db.sqlite
    .prepare(
      `SELECT note_event_seq, created_at FROM readiness_results
       WHERE note_item_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epic) as { note_event_seq: number | null; created_at: string } | undefined;
  if (!last) return null;
  const rows = db.sqlite
    .prepare(
      `SELECT r.item_id, r.item_version, r.result, r.label, r.created_at, r.note_event_seq
       FROM readiness_results r
       WHERE r.note_item_id = ? AND ${last.note_event_seq === null ? 'r.note_event_seq IS NULL AND r.created_at = ?' : 'r.note_event_seq = ?'}
       ORDER BY CAST(substr(r.item_id, instr(r.item_id, '-') + 1) AS INTEGER)`,
    )
    .all(epic, last.note_event_seq ?? last.created_at) as {
    item_id: string;
    item_version: number;
    result: 'pass' | 'gaps';
    label: string;
    created_at: string;
    note_event_seq: number | null;
  }[];
  const first = rows[0];
  if (!first) return null;
  return {
    result: rows.some((r) => r.result === 'gaps') ? 'gaps' : 'pass',
    label: first.label,
    at: first.created_at,
    tickets: rows.map((r) => ({
      id: r.item_id,
      version: r.item_version,
      // The readiness gate's rule: nothing it reads changed after the result.
      current:
        (r.note_event_seq ?? 0) > lastShapeChange(db, r.item_id) &&
        crossEpicTicketLinksForTicket(db, r.item_id).length === 0,
    })),
  };
}

const PLANNING_TITLES = {
  clarified_spec: 'Clarified spec',
  technical_plan: 'Technical plan',
  ticket_breakdown: 'Ticket breakdown',
  verification: 'Verification',
} as const;

const PLANNING_FORMS: readonly QuestionKind[] = ['outcomes', 'approval'];

/** What to do about questions that still wait for a ticket that doesn't exist (FR-005). */
function untiedReason(later: readonly StoredQuestion[]): string {
  const first = later[0]!;
  const more = later.length > 1 ? ` and ${later.length - 1} more` : '';
  return `A question still waits for a later ticket: “${first.text}” (${first.id})${more}. Before the epic can become Ready, tie it to a ticket (ask it again with can_wait set to that ticket) or have the owner answer it.`;
}

/** Four fixed steps, derived afresh from the epic's documents, questions, tickets and check. */
export function planningStepsOf(
  db: Db,
  epic: Pick<ItemRow, 'id'> & { status?: string },
  approval: PlanningApprovalFacts = planningApprovalFacts(db, epic.id),
  legacyBridge = !approval.has_rows && usesLegacyPlanningBridge(db, epic.id),
  enginePlanning = false,
  /** A read that keeps its question facts (DKT-756), with its database and time. */
  questionRead?: QuestionRead,
): EpicPlanningStep[] {
  const docs = db.sqlite
    .prepare(
      `SELECT d.name, v.version_no FROM documents d
       JOIN document_versions v ON v.document_id = d.id
       WHERE d.item_id = ? AND d.kind = 'planning' AND d.name IN ('spec.md', 'plan.md')
         AND v.version_no = (SELECT max(version_no) FROM document_versions WHERE document_id = d.id)`,
    )
    .all(epic.id) as { name: string; version_no: number }[];
  const spec = docs.find((d) => d.name === 'spec.md');
  const plan = docs.find((d) => d.name === 'plan.md');
  // DKT-654 (FR-025): only a question that holds the epic counts, so one that
  // can wait lets planning go on. An ordinary question holds planning only while
  // this epic is in Inbox or Planning; planning forms hold the steps at every status.
  const held = holding(questionRead ?? { db, now: new Date().toISOString() }, epic.id);
  const status =
    epic.status ??
    (db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic.id) as { status: string })
      .status;
  const questions = {
    open_count: held.length,
    blocking_count: held.filter(
      ({ question }) => PLANNABLE.has(status) || PLANNING_FORMS.includes(kindOf(question)),
    ).length,
  };
  const blockingQuestions = questions.blocking_count;
  // FR-005: a question that waits for "later" is tied to a ticket or answered before
  // Ready; past Planning, `assertEpicPlanningReady` no longer runs.
  const later = PLANNABLE.has(status) ? untied({ db }, epic.id) : [];
  const tickets = db.sqlite
    .prepare(
      `SELECT id, title, status, version FROM items WHERE epic_id = ?
       AND archived_at IS NULL AND status <> 'canceled' AND type <> 'Epic'
       ORDER BY id`,
    )
    .all(epic.id) as { id: string; title: string; status: string; version: number }[];
  const missing = tickets.map((t) => ({ ticket: t, parts: shapingMissing(db, t.id) }));
  const unshaped = missing.filter(({ ticket, parts }) => ticket.status === 'inbox' || parts.length);
  const undeclared = missing.filter(({ parts }) => parts.includes('shared_changes'));
  const notReady = tickets.filter((t) => t.status === 'inbox' || t.status === 'planning');
  const approvalRequired = enginePlanning || approval.has_rows || !legacyBridge;
  const approvedPlan = !approvalRequired || approval.approval_current;
  const breakdownDone =
    !!plan && approvedPlan && tickets.length > 0 && unshaped.length === 0 && later.length === 0;
  const readiness = latestReadiness(db, epic.id);
  const noteSeq =
    (
      db.sqlite
        .prepare(`SELECT max(note_event_seq) AS seq FROM readiness_results WHERE note_item_id = ?`)
        .get(epic.id) as { seq: number | null }
    ).seq ?? 0;
  // Planning-form answers confirm the already checked plan. Ordinary questions
  // do not advance the stored planning cursor, including when withdrawn.
  const planningChange = db.sqlite
    .prepare(
      `SELECT s.last_planning_change_seq AS seq, e.type, d.name AS document_name,
              CASE WHEN json_valid(q.form) THEN json_extract(q.form, '$.form.kind') ELSE NULL END AS form_kind
       FROM workflow_event_summary s
       LEFT JOIN events e ON e.seq = s.last_planning_change_seq
       LEFT JOIN documents d ON d.id = json_extract(e.data, '$.document_id')
       LEFT JOIN questions q ON q.id = json_extract(e.data, '$.question_id')
       WHERE s.item_id = ?`,
    )
    .get(epic.id) as
    | { seq: number; type: string | null; document_name: string | null; form_kind: string | null }
    | undefined;
  const approvalAnswer =
    planningChange?.type === 'question.answered' &&
    ['approve_planning_set', 'confirm_outcomes'].includes(planningChange.form_kind ?? '');
  // The stored cursor includes planning-form answers. Only when it points to one,
  // look behind it for a substantive planning change since this pass. The
  // item/type/sequence index bounds the fallback to the current epic.
  const earlierChange = approvalAnswer
    ? (db.sqlite
        .prepare(
          `SELECT max(e.seq) AS seq, e.type, d.name AS document_name
           FROM events e INDEXED BY events_item_type_seq
           LEFT JOIN documents d ON d.id = json_extract(e.data, '$.document_id')
           WHERE e.item_id = ? AND e.type IN ('document.added', 'question.asked', 'question.answered', 'question.withdrawn')
             AND e.seq > ? AND ${readinessPlanningFallbackSql()}`,
        )
        .get(epic.id, noteSeq) as {
        seq: number | null;
        type: string | null;
        document_name: string | null;
      })
    : null;
  const effectiveChange = approvalAnswer ? earlierChange : planningChange;
  const planningChangeSeq = effectiveChange?.seq ?? 0;
  const checker = db.sqlite
    .prepare(
      `SELECT child.item_id, child.is_lead, child.session_id AS checker_session,
              parent.session_id AS producer_session
       FROM readiness_results result
       LEFT JOIN runs child ON child.id = result.run_id
       LEFT JOIN runs parent ON parent.id = child.parent_run_id
       WHERE result.note_item_id = ? ORDER BY coalesce(result.note_event_seq, 0) DESC,
         result.created_at DESC, result.id DESC LIMIT 1`,
    )
    .get(epic.id) as
    | {
        item_id: string | null;
        is_lead: number | null;
        checker_session: string | null;
        producer_session: string | null;
      }
    | undefined;
  const independent =
    checker?.item_id === epic.id &&
    checker.is_lead === 0 &&
    !!checker.checker_session &&
    !!checker.producer_session &&
    checker.checker_session !== checker.producer_session;
  const coversAll =
    readiness?.result === 'pass' &&
    readiness.tickets.length === tickets.length &&
    tickets.every((t) => readiness.tickets.some((r) => r.id === t.id && r.current));
  const verificationDone =
    !!spec &&
    blockingQuestions === 0 &&
    breakdownDone &&
    !!readiness &&
    coversAll &&
    independent &&
    noteSeq > planningChangeSeq &&
    // The planning writer readies shaped tickets with the epic. The legacy
    // manual writer still requires their Ready moves before verification.
    (enginePlanning || notReady.length === 0);
  const staleTicket =
    readiness?.result === 'pass'
      ? tickets.find(
          (ticket) =>
            !readiness.tickets.some((checked) => checked.id === ticket.id && checked.current),
        )
      : undefined;
  const scopeCause = staleTicket ? latestScopeChange(db, staleTicket.id, null, noteSeq) : null;
  const verificationReason = !spec
    ? 'Write spec.md before verification.'
    : blockingQuestions > 0
      ? `Resolve ${blockingQuestions} open owner question${blockingQuestions === 1 ? '' : 's'} before verification.`
      : !breakdownDone
        ? 'Finish the ticket breakdown before verification.'
        : !enginePlanning && notReady.length > 0
          ? `Move these shaped tickets to Ready, then verify again: ${notReady.map((ticket) => ticket.id).join(', ')}.`
          : !readiness
            ? 'Ask an independent verifier to record a readiness pass for every current ticket and planning document.'
            : readiness.result === 'gaps'
              ? `Resolve the gaps found by ${readiness.label}, then ask for another readiness pass.`
              : !independent
                ? 'Ask a verifier in a different session from the producer to record the readiness pass.'
                : readiness.tickets.length !== tickets.length ||
                    readiness.tickets.some((ticket) => !ticket.current)
                  ? `Readiness is stale: ${
                      scopeCause
                        ? `${staleTicket?.id} ${scopeChangeLabel(scopeCause)} changed at ${scopeCause.at}`
                        : `ticket scope or content changed after the pass (${
                            tickets
                              .filter(
                                (ticket) =>
                                  !readiness.tickets.some(
                                    (checked) => checked.id === ticket.id && checked.current,
                                  ),
                              )
                              .map((ticket) => ticket.id)
                              .join(', ') || 'a removed ticket'
                          })`
                    }. Ask an independent verifier to check every current ticket again.`
                  : noteSeq <= planningChangeSeq
                    ? `Readiness is stale: ${effectiveChange?.type === 'document.added' ? `${effectiveChange.document_name ?? 'a planning document'} changed` : 'a planning question changed'} after the pass. Ask an independent verifier to check the current plan again.`
                    : 'Ask an independent verifier to check every current ticket and planning document again.';
  const facts = [
    {
      key: 'clarified_spec',
      done:
        !!spec &&
        blockingQuestions === 0 &&
        (!approvalRequired || approval.owner_outcomes_confirmed),
      blocked: blockingQuestions > 0,
      reason: !spec
        ? 'Write spec.md.'
        : blockingQuestions > 0
          ? `Resolve ${blockingQuestions} open owner question${blockingQuestions === 1 ? '' : 's'} before continuing.`
          : approvalRequired && !approval.owner_outcomes_confirmed
            ? 'Ask the owner to confirm the outcomes.'
            : null,
      evidence: spec
        ? `spec.md v${spec.version_no}; ${questions.open_count === 0 ? 'no open owner questions' : `${questions.open_count} open owner question${questions.open_count === 1 ? '' : 's'}`}`
        : 'spec.md is missing',
    },
    {
      key: 'technical_plan',
      done: !!plan && approvedPlan,
      blocked: false,
      reason: !plan
        ? 'Write plan.md.'
        : !approvedPlan
          ? 'Ask the owner to approve the current planning set.'
          : null,
      evidence: plan
        ? `plan.md v${plan.version_no}${approvedPlan ? '' : '; owner approval needed'}`
        : 'plan.md is missing',
    },
    {
      key: 'ticket_breakdown',
      done: breakdownDone,
      blocked: false,
      reason: breakdownDone
        ? null
        : !plan
          ? 'Write plan.md first.'
          : !approvedPlan
            ? 'Get owner approval of the current planning set first.'
            : tickets.length === 0
              ? 'Create and shape at least one ticket.'
              : unshaped.length === 0 && later[0]
                ? untiedReason(later)
                : `Shape ${unshaped.map(({ ticket }) => ticket.id).join(', ')}${undeclared.length ? `; declare shared changes for ${undeclared.map(({ ticket }) => ticket.id).join(', ')}` : ''}.`,
      evidence: !plan
        ? 'Waiting for plan.md'
        : tickets.length === 0
          ? 'No tickets yet'
          : unshaped.length === 0 && later.length
            ? `${later.length} question${later.length === 1 ? ' waits' : 's wait'} for a later ticket`
            : unshaped.length
              ? `${tickets.length} tickets; unshaped: ${unshaped.map(({ ticket }) => ticket.id).join(', ')}${undeclared.length ? `; undeclared: ${undeclared.map(({ ticket }) => ticket.id).join(', ')}` : ''}`
              : `${tickets.length} shaped ticket${tickets.length === 1 ? '' : 's'}`,
    },
    {
      key: 'verification',
      done: verificationDone,
      blocked: !!readiness && !verificationDone,
      reason: verificationDone ? null : verificationReason,
      evidence: !readiness
        ? 'No readiness check recorded'
        : verificationDone
          ? `Passed by ${readiness.label} for all ${tickets.length} current tickets`
          : readiness.result === 'gaps'
            ? `Gaps found by ${readiness.label}`
            : !enginePlanning && notReady.length
              ? `Tickets not Ready: ${notReady.map((t) => t.id).join(', ')}`
              : 'Readiness pass needs an independent verifier and must cover every current ticket and document',
    },
  ] as const;
  const first = facts.findIndex((f) => !f.done);
  const active = db.sqlite
    .prepare(
      `SELECT label, client FROM runs WHERE item_id = ? AND is_lead = 0
       AND state IN ('open', 'needs_input', 'parked') ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(epic.id) as { label: string | null; client: string } | undefined;
  return facts.map((f, i) => ({
    key: f.key,
    title: PLANNING_TITLES[f.key],
    state: f.done ? 'done' : i === first ? (f.blocked ? 'blocked' : 'current') : 'todo',
    evidence: f.evidence,
    reason: f.reason,
    by: i === first ? (active?.label ?? active?.client ?? null) : null,
  }));
}

/** The owner cannot Ready an epic until its four computed planning steps pass. */
export function assertEpicPlanningReady(
  w: WriteContext,
  epic: ItemRow,
  options: { skipKnockOns?: boolean; enginePlanning?: boolean } = {},
): void {
  // FR-005: said first, whatever else is still open, because only this needs the owner or a tie.
  const later = untied(w, epic.id);
  if (later.length > 0)
    throw new ToolError('validation', `${epic.id} cannot move to Ready: ${untiedReason(later)}`, {
      details: { question_id: later[0]!.id, waits_for: 'later' },
    });
  const approval = planningApprovalFacts(w.db, epic.id);
  const steps = planningStepsOf(
    w.db,
    epic,
    approval,
    !approval.has_rows && usesLegacyPlanningBridge(w.db, epic.id),
    options.enginePlanning ?? false,
  );
  const incomplete = steps.find((step) => step.state !== 'done');
  if (!incomplete) {
    if (!options.skipKnockOns) assertEpicTicketKnockOnsReady(w.db, epic.id);
    return;
  }
  const unready = w.db.sqlite
    .prepare(
      `SELECT id, status FROM items WHERE epic_id = ? AND archived_at IS NULL
       AND status IN ('inbox', 'planning') ORDER BY id`,
    )
    .all(epic.id) as { id: string; status: string }[];
  const reason = incomplete.reason ?? `${incomplete.title} is incomplete (${incomplete.evidence})`;
  throw new ToolError(
    'validation',
    `${epic.id} cannot move to Ready: ${reason.replace(/\.$/, '')}${unready.length ? `. Tickets still in Inbox or Planning: ${unready.map((t) => `${t.id} (${t.status})`).join(', ')}.` : '.'}`,
    {
      details: {
        step: incomplete.key,
        evidence: incomplete.evidence,
        unready_tickets: unready,
      },
    },
  );
}

/** The last Planning-to-Ready transition freezes what the owner approved. */
function completedPlanningSteps(
  db: Db,
  epic: string,
): { steps: EpicPlanningStep[]; readiness: EpicReadinessResult } | null {
  const ready = db.sqlite
    .prepare(
      `SELECT seq FROM events WHERE item_id = ? AND type = 'item.status_changed'
       AND json_extract(data, '$.status.old') = 'planning'
       AND json_extract(data, '$.status.new') = 'ready' ORDER BY seq DESC LIMIT 1`,
    )
    .get(epic) as { seq: number } | undefined;
  if (!ready) return null;
  const passSeq = db.sqlite
    .prepare(
      `SELECT max(note_event_seq) AS seq FROM readiness_results
       WHERE note_item_id = ? AND result = 'pass' AND note_event_seq < ?`,
    )
    .get(epic, ready.seq) as { seq: number | null };
  if (passSeq.seq === null) return null;
  const pass = db.sqlite
    .prepare(
      `SELECT item_id, item_version, label, run_id, created_at FROM readiness_results
       WHERE note_item_id = ? AND note_event_seq = ?
       ORDER BY CAST(substr(item_id, instr(item_id, '-') + 1) AS INTEGER)`,
    )
    .all(epic, passSeq.seq) as {
    item_id: string;
    item_version: number;
    label: string;
    run_id: string | null;
    created_at: string;
  }[];
  const first = pass[0];
  if (!first) return null;
  const documents = db.sqlite
    .prepare(
      `SELECT d.name, max(v.version_no) AS version_no FROM events e INDEXED BY events_item_type_seq
       JOIN document_versions v ON v.id = json_extract(e.data, '$.document_version_id')
       JOIN documents d ON d.id = v.document_id
       WHERE e.item_id = ? AND e.type = 'document.added' AND e.seq < ?
         AND d.kind = 'planning' AND d.name IN ('spec.md', 'plan.md') GROUP BY d.name`,
    )
    .all(epic, ready.seq) as { name: string; version_no: number }[];
  const version = (name: string) => {
    const doc = documents.find((entry) => entry.name === name);
    return doc ? `${name} v${doc.version_no}` : `${name} at Ready`;
  };
  const evidence = [
    `${version('spec.md')}; clarified at Ready`,
    `${version('plan.md')}; recorded at Ready`,
    `${pass.length} shaped ticket${pass.length === 1 ? '' : 's'} at Ready`,
    `Passed by ${first.label} · ${first.run_id ?? 'run unavailable'} · ${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).format(new Date(first.created_at))} · ${pass.length} ticket version${pass.length === 1 ? '' : 's'} checked`,
  ];
  return {
    steps: (Object.entries(PLANNING_TITLES) as [EpicPlanningStep['key'], string][]).map(
      ([key, title], index) => ({
        key,
        title,
        state: 'done',
        evidence: evidence[index]!,
        reason: null,
        by: null,
      }),
    ),
    readiness: {
      result: 'pass',
      label: first.label,
      at: first.created_at,
      tickets: pass.map((ticket) => ({
        id: ticket.item_id,
        version: ticket.item_version,
        current:
          passSeq.seq! > lastShapeChange(db, ticket.item_id) &&
          crossEpicTicketLinksForTicket(db, ticket.item_id).length === 0,
      })),
    },
  };
}

/** `epic_planning` on an epic's item detail; undefined for any other item or a canceled epic. */
export function epicPlanningOf(
  db: Db,
  row: ItemRow,
  config?: ServiceDeps['config'],
): EpicPlanning | undefined {
  if (row.type !== 'Epic' || row.status === 'canceled') return undefined;
  const request = planningRequestOf(row);
  const plannable = PLANNABLE.has(row.status) && !row.archived_at;
  const lead = !!activeLead(db, row.id);
  const docs = (
    db.sqlite
      .prepare(`SELECT count(*) AS n FROM documents WHERE item_id = ? AND kind = 'planning'`)
      .get(row.id) as { n: number }
  ).n;
  const counts = db.sqlite
    .prepare(
      `SELECT count(*) AS total,
              coalesce(sum(CASE WHEN status IN (${AT_LEAST_READY.map(() => '?').join(', ')}) THEN 1 ELSE 0 END), 0) AS ready
       FROM items WHERE epic_id = ? AND archived_at IS NULL AND status <> 'canceled'`,
    )
    .get(...AT_LEAST_READY, row.id) as { total: number; ready: number };
  const waits = !!request && request.picked_up_by === null;
  const state: EpicPlanningState = !plannable
    ? 'planned'
    : waits && !lead
      ? 'requested'
      : lead || docs > 0 || !!request
        ? 'planning'
        : 'unplanned';
  const approval = planningApprovalFacts(db, row.id);
  const legacyBridge = !approval.has_rows && usesLegacyPlanningBridge(db, row.id);
  const completed = !PLANNABLE.has(row.status) ? completedPlanningSteps(db, row.id) : null;
  const steps =
    completed?.steps ??
    planningStepsOf(
      db,
      row,
      approval,
      legacyBridge,
      !legacyBridge || !!config?.engineWrites.includes('planning'),
    );
  return {
    state,
    request,
    can_request: plannable && !lead && !waits,
    readiness: completed?.readiness ?? latestReadiness(db, row.id),
    steps,
    tickets: { ready: counts.ready, total: counts.total },
  };
}

/** Requests coordinators should see: epics still Inbox or Planning, waiting ones first. */
export function planningRequestedRows(
  db: Db,
  project: string,
): { id: string; title: string; request: PlanningRequest }[] {
  const rows = db.sqlite
    .prepare(
      `SELECT * FROM items WHERE project_key = ? AND type = 'Epic' AND archived_at IS NULL
         AND status IN ('inbox', 'planning')
         AND json_extract(type_info, '$.planning_request') IS NOT NULL
         AND json_extract(type_info, '$.planning_request.withdrawn_at') IS NULL`,
    )
    .all(project) as ItemRow[];
  return rows
    .map((row) => ({ row, request: planningRequestOf(row)! }))
    .filter((x) => x.request)
    .sort(
      (a, b) =>
        Number(a.request.picked_up_by !== null) - Number(b.request.picked_up_by !== null) ||
        a.row.priority - b.row.priority ||
        a.request.at.localeCompare(b.request.at),
    )
    .map(({ row, request }) => ({ id: row.id, title: row.title, request }));
}

export function createEpicPlanningService(deps: ServiceDeps): EpicPlanningService {
  const summary = (w: WriteContext, id: string): ItemSummary =>
    summaryOf({ db: w.db, windows: windowsOf(deps.config), now: w.now }, id);

  return {
    request(w, input) {
      assertOwnerBrowser(w, 'starts planning');
      const item = requireEpic(w, input.id, input.expected_version);
      if (item.archived_at || !PLANNABLE.has(item.status)) {
        throw new ToolError(
          'validation',
          `${item.id} is ${item.status}${item.archived_at ? ' and archived' : ''}; planning is requested for an Inbox or Planning epic.`,
          { details: { status: item.status, allowed: ['inbox', 'planning'] } },
        );
      }
      const lead = activeLead(w.db, item.id);
      if (lead) {
        throw new ToolError(
          'conflict',
          `${item.id} already has a lead (${lead.label ?? lead.client}); it is being planned.`,
          { details: { run_id: lead.id, label: lead.label } },
        );
      }
      if (waiting(storedRequest(item))) {
        throw new ToolError(
          'conflict',
          `Planning ${item.id} is already requested and waits for a producer. Withdraw it first.`,
        );
      }
      const note = input.note?.trim() ? input.note.trim() : null;
      const move = item.status === 'inbox';
      const enginePlanning = engineWrites(deps.config, 'planning');
      // Each event carries the inverse of its own change, so undo reverses both.
      if (move && !enginePlanning) {
        w.event({
          type: 'item.status_changed',
          summary: `${item.id} moved from inbox to planning: you started planning`,
          item_id: item.id,
          project_key: item.project_key,
          data: { status: { old: 'inbox', new: 'planning' } },
          inverse: ownerManualStatusMove(w, item.id, 'planning', deps.config),
        });
      }
      const inverse = writeRequest(w, item, {
        by: 'owner',
        at: w.now,
        note,
        picked_up_by: null,
        picked_up_at: null,
        withdrawn_at: null,
      });
      const seq = w.event({
        type: 'epic.planning_requested',
        summary: `You started planning ${item.id}: waiting for a producer${note ? ` (note: ${note})` : ''}`,
        item_id: item.id,
        project_key: item.project_key,
        data: {
          note,
          ...(move && !enginePlanning ? { status: { old: 'inbox', new: 'planning' } } : {}),
        },
        inverse: [inverse],
      });
      if (move && enginePlanning)
        applyTransitions(w, [item.id], { event_seq: seq }, w.now, deps.config);
      // A configured chat queues even when its host runner is offline. Projects
      // without a chosen chat agent retain the existing planning request flow.
      const chatAgent = w.db.sqlite
        .prepare('SELECT agent FROM chat_settings WHERE project_key = ?')
        .get(item.project_key) as { agent: string | null } | undefined;
      if (chatAgent?.agent)
        queueTurn(w, `ch_e_${item.id}`, { type: 'planning_request' }, { undoable: true });
      return summary(w, item.id);
    },

    withdraw(w, input) {
      assertOwnerBrowser(w, 'withdraws a planning request');
      const item = requireEpic(w, input.id, input.expected_version);
      const stored = storedRequest(item);
      if (!stored || !waiting(stored)) {
        throw new ToolError(
          'conflict',
          stored?.picked_up_by && !stored.withdrawn_at
            ? `${stored.picked_up_by} already picked up planning ${item.id}. Hand the epic off from its page instead.`
            : `${item.id} has no planning request waiting.`,
        );
      }
      const inverse = writeRequest(w, item, { ...stored, withdrawn_at: w.now });
      w.event({
        type: 'epic.planning_request_withdrawn',
        summary: `You withdrew the planning request on ${item.id}`,
        item_id: item.id,
        project_key: item.project_key,
        data: { requested_at: stored.at },
        inverse: [inverse],
      });
      cancelQueuedPlanningTurn(w, item.id);
      return summary(w, item.id);
    },
  };
}
