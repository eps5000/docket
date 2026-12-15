import { ToolError, type ScopeReason, type Status } from '@docket/shared';
import { newId } from '../ids.js';
import { activeLead, ms, requireItem } from '../model.js';
import type { Config } from '../../config.js';
import type { Row, WriteContext } from '../write.js';
import type { ServiceDeps } from '../contracts.js';
import { applyTransitions, ownerManualStatusMove } from './transitions.js';
import { onItemClosed } from '../shared-changes.js';
import { parseQuestionForm } from '../question-form.js';
import type { StoredQuestion } from '../questions/state.js';
import { ownReach, storeQuestion } from '../questions/store.js';
import { withdrawQuestion } from '../questions/withdraw.js';
import {
  SCOPE_CONTENT_EVENT_SQL,
  SCOPE_DESIGN_EVENT_SQL,
  scopeChangeSeq,
} from './scope-currency.js';

/** A failed letter/spirit check has one current epic question, never one per retry. */
export function openScopeQuestion(w: WriteContext, ticketId: string, reasons: ScopeReason[]): void {
  const ticket = requireItem(w.db, ticketId);
  if (!ticket.epic_id) throw new ToolError('conflict', 'The ticket is no longer in an epic.');
  const epic = requireItem(w.db, ticket.epic_id);
  if (epic.status !== 'progress' && epic.status !== 'review') return;
  const open = w.db.sqlite
    .prepare(
      `SELECT id, form FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL LIMIT 1`,
    )
    .get(epic.id) as { id: string; form: string | null } | undefined;
  if (open) {
    const current = parseQuestionForm(open.form);
    if (current?.scope_decision?.ticket_id === ticketId) return;
    return; // Keep the failed result; route its question when this one is answered.
  }
  const lead = activeLead(w.db, epic.id);
  if (!lead)
    throw new ToolError(
      'conflict',
      `${epic.id} needs its producer lead to route the scope answer.`,
    );
  const id = newId('q', ms(w.now));
  const form = {
    context: `${ticket.id} was added while ${epic.id} was being built and failed the approved scope test.`,
    why_it_matters: 'Only the owner can change the approved deliverable.',
    options: [
      {
        label: 'Add',
        description: 'Include this ticket in the epic.',
        consequences:
          'The ticket becomes Ready and the next citing spec and plan versions are approved.',
      },
      {
        label: 'Defer',
        description: 'Move this ticket to later planning.',
        consequences: 'The ticket leaves this epic and returns to Inbox.',
      },
      {
        label: 'Drop',
        description: 'Do not build this ticket.',
        consequences: 'The ticket is canceled with your note as the reason.',
      },
    ],
    recommendation_reason:
      'The verifier found an approved scope boundary; the owner chooses whether to change it.',
    details: null,
    scope_decision: { ticket_id: ticketId, reasons },
  };
  const inverse = storeQuestion(w, 'docket', {
    id,
    item_id: epic.id,
    reach: ownReach(epic),
    run_id: lead.id,
    asking_session_id: null,
    asking_client: null,
    text: `Should ${ticket.id} be added, deferred or dropped?`,
    asked_by: 'Docket',
    answer: null,
    answered_at: null,
    read_by_agent_at: null,
    form: JSON.stringify(form),
    answer_choice: null,
    mid_epic_cause: 'planning_gap',
  });
  w.event({
    type: 'question.asked',
    summary: `Docket asks for a scope choice on ${ticket.id}`,
    item_id: epic.id,
    project_key: epic.project_key,
    data: { question_id: id, ticket_id: ticket.id, mid_epic_cause: 'planning_gap' },
    inverse: [inverse],
    objects: [{ kind: 'question', id }],
  });
}

/** One epic owner question is open at a time. Queue the oldest still-current scope failure. */
export function openPendingScopeQuestion(w: WriteContext, epicId: string): void {
  const epic = requireItem(w.db, epicId);
  if (epic.status !== 'progress' && epic.status !== 'review') return;
  const open = w.db.sqlite
    .prepare(
      'SELECT 1 FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL LIMIT 1',
    )
    .get(epicId);
  if (open) return;
  const pending = w.db.sqlite
    .prepare(
      `SELECT s.item_id, s.reasons_json FROM scope_results s
     JOIN items t ON t.id = s.item_id
     WHERE t.epic_id = ? AND t.status NOT IN ('done', 'canceled') AND s.id = (
       SELECT latest.id FROM scope_results latest WHERE latest.item_id = t.id
       ORDER BY latest.note_event_seq DESC LIMIT 1
     ) AND s.result = 'fail' AND s.owner_choice IS NULL
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.item_id = s.item_id
         AND e.seq > s.note_event_seq AND ${SCOPE_CONTENT_EVENT_SQL})
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.item_id = t.epic_id
         AND e.seq > s.note_event_seq AND ${SCOPE_DESIGN_EVENT_SQL})
       AND NOT EXISTS (
         SELECT 1 FROM questions q WHERE q.item_id = ? AND q.withdrawn_at IS NOT NULL
           AND CASE WHEN json_valid(q.form)
             THEN json_extract(q.form, '$.scope_decision.ticket_id') END = t.id
           AND CASE WHEN json_valid(q.form)
             THEN json_extract(q.form, '$.scope_decision.withdrawn_through_seq') END >= s.note_event_seq
       )
     ORDER BY s.note_event_seq LIMIT 1`,
    )
    .get(epicId, epicId) as { item_id: string; reasons_json: string } | undefined;
  if (pending)
    openScopeQuestion(w, pending.item_id, JSON.parse(pending.reasons_json) as ScopeReason[]);
}

/** Keep a withdrawn failure out of the queue until a newer verifier result exists. */
export function scopeWithdrawalForm(w: WriteContext, raw: string | null): string | null {
  const scope = parseQuestionForm(raw)?.scope_decision;
  if (!scope || !raw) return raw;
  const latest = w.db.sqlite
    .prepare(
      'SELECT note_event_seq FROM scope_results WHERE item_id = ? ORDER BY note_event_seq DESC LIMIT 1',
    )
    .get(scope.ticket_id) as { note_event_seq: number | null } | undefined;
  if (!latest?.note_event_seq) return raw;
  return JSON.stringify({
    ...JSON.parse(raw),
    scope_decision: { ...scope, withdrawn_through_seq: latest.note_event_seq },
  });
}

function withdrawOpenScopeQuestion(
  w: WriteContext,
  config: Config,
  epicId: string,
  ticketId: string | null,
  reason: string,
): boolean {
  const open = w.db.sqlite
    .prepare(
      'SELECT * FROM questions WHERE item_id = ? AND answered_at IS NULL AND withdrawn_at IS NULL LIMIT 1',
    )
    .get(epicId) as StoredQuestion | undefined;
  const scope = parseQuestionForm(open?.form)?.scope_decision;
  if (!open || !scope || (ticketId && scope.ticket_id !== ticketId)) return false;
  withdrawQuestion(w, { config }, open, {
    by: 'Docket',
    reason,
    form: scopeWithdrawalForm(w, open.form),
    summary: `Docket withdrew the stale scope question for ${scope.ticket_id}: ${reason}`,
    data: { ticket_id: scope.ticket_id },
  });
  return true;
}

/** A corrected pass retires the old owner choice before it can be answered. */
export function withdrawScopeQuestionAfterPass(
  w: WriteContext,
  config: Config,
  ticketId: string,
): void {
  const ticket = requireItem(w.db, ticketId);
  if (!ticket.epic_id) return;
  if (
    withdrawOpenScopeQuestion(
      w,
      config,
      ticket.epic_id,
      ticketId,
      'A newer independent scope check passed for this ticket.',
    )
  )
    openPendingScopeQuestion(w, ticket.epic_id);
}

/** Shared write-path hook for cancellation, completion, epic moves and undo. */
export function retireScopeQuestionOnItemExit(
  w: WriteContext,
  config: Config,
  before: Row,
  set: Row,
): void {
  const id = before.id;
  const oldEpic = before.epic_id;
  if (typeof id !== 'string') return;
  const status = typeof set.status === 'string' ? set.status : before.status;
  const epic = before.type === 'Epic';
  const closed = status === 'canceled' || status === 'done';
  const moved = !epic && typeof oldEpic === 'string' && 'epic_id' in set && set.epic_id !== oldEpic;
  if (!closed && !moved) return;
  const epicId = epic ? id : oldEpic;
  if (typeof epicId !== 'string') return;
  const reason = epic
    ? 'The epic is no longer being built.'
    : moved
      ? 'The ticket left this epic.'
      : 'The ticket was closed.';
  if (
    withdrawOpenScopeQuestion(w, config, epicId, epic ? null : id, reason) &&
    config.engineWrites.includes('build')
  )
    openPendingScopeQuestion(w, epicId);
}

/** Apply the owner's exact choice on the existing answer route. */
export function onScopeAnswer(
  w: WriteContext,
  deps: ServiceDeps,
  epicId: string,
  questionId: string,
  ticketId: string,
  option: string | null,
  note: string | null,
  answerSeq: number,
): void {
  if (w.actor.kind !== 'owner')
    throw new ToolError('forbidden', 'Only the owner can answer scope.');
  const choice = option?.toLowerCase();
  if (choice !== 'add' && choice !== 'defer' && choice !== 'drop')
    throw new ToolError('validation', 'Pick Add, Defer or Drop for this scope question.');
  if (choice === 'drop' && !note?.trim())
    throw new ToolError('validation', 'Give a note explaining why the ticket is dropped.');
  const ticket = requireItem(w.db, ticketId);
  if (ticket.epic_id !== epicId)
    throw new ToolError('conflict', 'The scope ticket moved to another epic. Reload the question.');
  const result = w.db.sqlite
    .prepare(
      'SELECT id, result, owner_choice, note_event_seq FROM scope_results WHERE item_id = ? ORDER BY note_event_seq DESC LIMIT 1',
    )
    .get(ticketId) as
    { id: string; result: string; owner_choice: string | null; note_event_seq: number } | undefined;
  if (!result || result.result !== 'fail' || result.owner_choice)
    throw new ToolError(
      'conflict',
      'The scope result changed. Verify this ticket again before answering.',
    );
  if (result.note_event_seq <= scopeChangeSeq(w.db, ticketId, ticket.epic_id))
    throw new ToolError(
      'conflict',
      'The ticket changed after its scope check. Verify it again before answering.',
    );
  const decision = deps.services().decisions.publish(w, {
    project: ticket.project_key,
    scope: { kind: choice === 'add' ? 'epic' : 'item', id: choice === 'add' ? epicId : ticketId },
    title: `Owner scope choice for ${ticketId}`,
    decision: `Owner chose ${choice} for ${ticketId} after scope question ${questionId}.${note ? ` Reason: ${note}` : ''}`,
  });
  const inverse = w.update('scope_results', result.id, {
    owner_choice: choice,
    owner_decision_id: decision.id,
  });
  const approval =
    choice === 'add'
      ? (w.db.sqlite
          .prepare(
            `SELECT documents_json FROM planning_approvals WHERE epic_id = ? AND kind = 'set'
     AND approved_at IS NOT NULL AND invalidated_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`,
          )
          .get(epicId) as { documents_json: string } | undefined)
      : undefined;
  const approvalInverse = approval
    ? w.insert('planning_approvals', {
        id: newId('pap', ms(w.now)),
        epic_id: epicId,
        kind: 'set',
        question_id: questionId,
        documents_json: approval.documents_json,
        decision_id: decision.id,
        approved_at: w.now,
        invalidated_at: null,
        invalidated_reason: null,
      })
    : null;
  w.event({
    type: 'item.updated',
    summary: `You chose ${choice} for ${ticketId}`,
    item_id: ticketId,
    project_key: ticket.project_key,
    data: { scope_choice: choice, question_id: questionId, decision_id: decision.id },
    inverse: approvalInverse ? [inverse, approvalInverse] : [inverse],
  });
  if (choice === 'add') {
    applyTransitions(w, [ticketId], { event_seq: answerSeq }, w.now, deps.config);
    return;
  }
  const set =
    choice === 'defer'
      ? { epic_id: null, status: 'inbox' }
      : { status: 'canceled', closed_by: 'owner', closed_at: w.now };
  const { status, ...otherFields } = set;
  const moved = ownerManualStatusMove(w, ticketId, status as Status, deps.config, otherFields);
  w.event({
    type: 'item.status_changed',
    summary:
      choice === 'defer' ? `You deferred ${ticketId} to Inbox` : `You dropped ${ticketId}: ${note}`,
    item_id: ticketId,
    project_key: ticket.project_key,
    data: {
      status: { old: ticket.status, new: status },
      scope_choice: choice,
      decision_id: decision.id,
      reason: note,
    },
    inverse: moved,
  });
  if (choice === 'drop') onItemClosed(w, deps.config, ticketId, 'canceled');
}
