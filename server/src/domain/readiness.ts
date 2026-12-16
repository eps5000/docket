/**
 * The readiness gate before Ready (DKT-60 FR-303, FR-304, FR-305, FR-307;
 * guardrails.md G3a, G3b and G3c's triage fix; BUILD_SPEC §5.49).
 *
 * - **Who may move to Ready.** The Workflow notes' `Ready authority` switch
 *   (`workflow-switches.ts`). With `owner`, and for a project with no notes,
 *   an agent's move from Planning to Ready is refused with `ready_owner_only`.
 * - **The readiness result.** `add_note { readiness, tickets? }` records a
 *   check: one `readiness_results` row per ticket at its current version. On
 *   an epic, `tickets` names the tickets it covered and the note stays the
 *   readable summary. A result needs a label (the call's, else its run's),
 *   because an unlabelled one can't be told apart from the creator.
 * - **The check.** With `producer` or `planners`, an agent's move needs the
 *   ticket's newest result to be `pass`, recorded after the ticket's last
 *   change to outcome, acceptance, type, known gaps or shared declaration,
 *   by a label other than both its creator's and the mover's. New events also
 *   compare session fingerprints so relabelling the same session cannot pass.
 *   Otherwise `readiness_unchecked` with `why`. Docket checks that the result
 *   exists, is current and comes from someone else, never what it says. No switch
 *   turns it off; the owner's moves are never checked.
 * - **Rule changes (DKT-661, FR-027).** A ticket that changes workflow rules or
 *   agent instructions needs, in a pass's text, the owner rule that covers it
 *   or why none is needed (`readiness-rules.ts`); the list is in the reply.
 * - **Mid-flight creates.** An agent's ticket created (or split, or batch
 *   created) with `status: 'planning'` into an epic that has started is
 *   stored in Inbox for triage, so a producer can't skip triage by creating
 *   straight into Planning (`midflight.ts` defines "started").
 */
import {
  ToolError,
  type KnockOnResult,
  type ReadinessResult,
  type ReadinessWhy,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { normaliseLabel, sessionFingerprint } from './epic-producer.js';
import { newId } from './ids.js';
import { crossEpicTicketLinksForTicket } from './links.js';
import { epicStartedAt, midflightTicketOf } from './midflight.js';
import type { ScopeReason } from '@docket/shared';
import { getRun, ms, requireItem, type ItemRow } from './model.js';
import { resolveSwitches } from './workflow-switches.js';
import { computedKnockOns, hasDeclared } from './shared-changes.js';
import type { RegisteredTarget } from './knock-on-matching.js';
import type { WriteContext } from './write.js';
import { missingHostInstallSteps } from './owner-step-requirements.js';
import { checkRuleChanges, type RuleChangeAnswer } from './readiness-rules.js';

/** What the reply says when a mid-flight agent create is stored in Inbox. */
export const MIDFLIGHT_INBOX_NOTE = 'added mid-flight: stored in Inbox for triage';

/** The caller's agent label: the call's, else its run's; null for the owner or an unlabelled agent. */
export function callerLabel(db: Db, actor: WriteContext['actor']): string | null {
  if (actor.kind !== 'agent') return null;
  if (actor.label && actor.label.trim() !== '') return actor.label;
  if (!actor.run_id) return null;
  const run = db.sqlite.prepare('SELECT label FROM runs WHERE id = ?').get(actor.run_id) as
    { label: string | null } | undefined;
  return run?.label && run.label.trim() !== '' ? run.label : null;
}

const invalid = (field: string, message: string, why: string): ToolError =>
  new ToolError('validation', message, { details: { fields: { [field]: why } } });

/**
 * FR-305: validate an `add_note` readiness result before its note is written.
 * Returns the label and the tickets to record, or null for a plain note.
 */
export function readinessTargets(
  w: WriteContext,
  item: ItemRow,
  input: {
    readiness?: ReadinessResult | undefined;
    tickets?: string[] | undefined;
    text?: string | undefined;
  },
): {
  result: ReadinessResult;
  label: string;
  tickets: ItemRow[];
  /** DKT-661: the rule changes a pass answered, stored with its note. */
  rule_changes: RuleChangeAnswer[];
} | null {
  const invalidHere = (field: string, message: string, why: string) => {
    return invalid(field, message, why);
  };
  if (input.readiness === undefined) {
    if (input.tickets !== undefined)
      throw invalidHere(
        'tickets',
        'Omit tickets for a handoff note. Only a read-only readiness verifier passes tickets with readiness: pass or gaps.',
        'omit tickets, or add readiness: pass or gaps after verification',
      );
    return null;
  }
  const label = callerLabel(w.db, w.actor);
  if (!label) {
    throw invalidHere(
      'readiness',
      "A readiness result needs a label, so Docket can tell it isn't the ticket's creator. Record it with your run's run_id.",
      'needs a label',
    );
  }
  if (w.actor.session_id && w.actor.run_id) {
    const run = getRun(w.db, w.actor.run_id);
    if (!run || run.session_id !== w.actor.session_id) {
      throw invalidHere(
        'readiness',
        'Record the readiness result from the session that owns its run.',
        'run belongs to another session',
      );
    }
  }
  if (item.type === 'Epic' && input.tickets?.length && w.actor.run_id && w.actor.session_id) {
    const run = getRun(w.db, w.actor.run_id);
    const parent = run?.parent_run_id ? getRun(w.db, run.parent_run_id) : null;
    if (
      !run ||
      run.is_lead ||
      run.item_id !== item.id ||
      !parent ||
      parent.session_id === w.actor.session_id
    ) {
      throw invalidHere(
        'readiness',
        'An epic readiness result needs a verifier child run in a different session from its producer lead.',
        'needs an independent verifier session',
      );
    }
  }
  if (input.tickets === undefined || input.tickets.length === 0) {
    if (input.tickets !== undefined)
      throw invalidHere('tickets', 'Name at least one ticket, or leave tickets out.', 'empty');
    if (input.readiness === 'pass' && item.type !== 'Epic') {
      assertNoCrossEpicTicketLinks(w.db, item);
      assertDeclarations(w.db, [item]);
      assertKnockOnsReady(w.db, [item], 'readiness');
    }
    return {
      result: input.readiness,
      label: label.slice(0, 40),
      tickets: [item],
      rule_changes: checkRuleChanges(w, item, input.readiness, [item], input.text ?? ''),
    };
  }
  if (item.type !== 'Epic') {
    throw invalidHere(
      'tickets',
      `${item.id} isn't an epic. Record the result on the ticket itself, without tickets.`,
      'epic notes only',
    );
  }
  const tickets: ItemRow[] = [];
  for (const id of [...new Set(input.tickets)]) {
    const t = requireItem(w.db, id);
    if (t.epic_id !== item.id) {
      throw invalidHere(
        'tickets',
        `${t.id} isn't in ${item.id}. Name only ${item.id}'s tickets, or record ${t.id}'s result on it.`,
        `${t.id} is outside the epic`,
      );
    }
    tickets.push(t);
  }
  if (input.readiness === 'pass') {
    for (const ticket of tickets) assertNoCrossEpicTicketLinks(w.db, ticket);
    assertDeclarations(w.db, tickets);
    assertKnockOnsReady(w.db, tickets, 'readiness');
  }
  return {
    result: input.readiness,
    label: label.slice(0, 40),
    tickets,
    rule_changes: checkRuleChanges(w, item, input.readiness, tickets, input.text ?? ''),
  };
}

/** Validate a T6 scope result independently of the ordinary readiness check. */
export function scopeTarget(
  w: WriteContext,
  item: ItemRow,
  input: { scope?: 'pass' | 'fail'; scope_reasons?: ScopeReason[] },
): {
  result: 'pass' | 'fail';
  reasons: ScopeReason[];
  label: string;
  checkerSession: string;
} | null {
  if (!input.scope) {
    if (input.scope_reasons !== undefined)
      throw invalid('scope_reasons', 'scope_reasons needs scope: pass or fail.', 'scope missing');
    return null;
  }
  if (!item.epic_id || !midflightTicketOf(w.db, item) || item.type === 'Bug')
    throw invalid(
      'scope',
      'Scope results belong to non-Bug tickets added during Build.',
      'not eligible',
    );
  const midflight = item as ItemRow & {
    midflight_reason?: string | null;
    midflight_note?: string | null;
  };
  if (!midflight.midflight_reason || !midflight.midflight_note)
    throw invalid(
      'scope',
      'Record the mid-build triage reason and note before checking scope.',
      'triage required',
    );
  const label = callerLabel(w.db, w.actor);
  if (!label || !w.actor.session_id || w.actor.kind !== 'agent')
    throw invalid(
      'scope',
      'An independent agent session and label are required for scope.',
      'verifier required',
    );
  const creator = w.db.sqlite
    .prepare(
      `SELECT coalesce(e.label, (SELECT r.label FROM runs r WHERE r.id = e.run_id)) AS label,
      json_extract(e.data, '$.creator_session') AS session
     FROM events e WHERE e.item_id = ? AND e.type = 'item.created' ORDER BY e.seq LIMIT 1`,
    )
    .get(item.id) as { label: string | null; session: string | null } | undefined;
  if (
    creator &&
    (normaliseLabel(creator.label ?? '') === normaliseLabel(label) ||
      creator.session === sessionFingerprint(w.actor.session_id))
  )
    throw invalid('scope', 'The ticket creator cannot record its scope result.', 'same_actor');
  const reasons = input.scope_reasons ?? [];
  if (new Set(reasons).size !== reasons.length)
    throw invalid('scope_reasons', 'Each scope reason appears once.', 'duplicate');
  if (
    input.scope === 'fail' &&
    !reasons.some((reason) => reason === 'letter' || reason === 'spirit')
  )
    throw invalid(
      'scope_reasons',
      'A scope fail must identify a letter or spirit violation.',
      'letter or spirit required',
    );
  return {
    result: input.scope,
    reasons,
    label,
    checkerSession: sessionFingerprint(w.actor.session_id),
  };
}

/** Read only the named tickets (at most 100), never the events history. */
function assertDeclarations(db: Db, tickets: ItemRow[]): void {
  const undeclared = tickets.filter((t) => !hasDeclared(db, t.id)).map((t) => t.id);
  if (undeclared.length === 0) return;
  throw new ToolError(
    'validation',
    `Cannot record readiness: pass: shared changes are not declared for ${undeclared.join(', ')}. Call declare_shared_changes for each ticket (or declare none), then check again.`,
    { details: { undeclared_tickets: undeclared } },
  );
}

/** Use B's catalog and alias semantics while treating absent packet files as
 * expected during Planning. The packet's unknown_files state applies at hand-off. */
export function knockOnsForReadiness(
  db: Db,
  ticket: ItemRow,
  registryCache?: Map<string, RegisteredTarget[]>,
): KnockOnResult {
  return computedKnockOns(db, ticket, true, registryCache);
}

/** Every caller runs within its mutation's BEGIN IMMEDIATE transaction. */
export function assertKnockOnsReady(
  db: Db,
  tickets: ItemRow[],
  action: 'readiness' | 'ready' = 'ready',
  registryCache = new Map<string, RegisteredTarget[]>(),
  ownerCanOverride = false,
): void {
  const checks = tickets.map((ticket) => {
    const check = knockOnsForReadiness(db, ticket, registryCache);
    return { ticket: ticket.id, check, missing: check.missing };
  });
  const blocked = checks.filter(({ missing }) => missing.length > 0);
  if (blocked.length) {
    const named = blocked.map(
      ({ ticket, missing }) =>
        `${ticket}: ${missing
          .slice(0, 3)
          .map((row) => row.required)
          .join(', ')}`,
    );
    throw new ToolError(
      action === 'readiness' ? 'validation' : 'not_declared',
      `Missing computed knock-ons block ${action === 'readiness' ? 'readiness: pass' : 'Ready'} for ${named.join('; ')}. Add those required parts to the named tickets with declare_shared_changes, then check again.`,
      { details: { knock_on_tickets: checks } },
    );
  }
  const ownerStepsMissing = tickets.flatMap((ticket) =>
    missingHostInstallSteps(db, ticket).map((target) => ({ ticket: ticket.id, target })),
  );
  if (ownerStepsMissing.length) {
    const next =
      action === 'readiness'
        ? 'Declare each host-install owner step on its ticket first, then check again.'
        : ownerCanOverride
          ? 'Declare the owner steps on each ticket first, or give a reason to override Ready.'
          : 'Declare the owner steps on each ticket first.';
    throw new ToolError(
      action === 'readiness' ? 'validation' : 'not_declared',
      `Missing owner step for ${ownerStepsMissing.map(({ ticket, target }) => `${ticket}: ${target}`).join('; ')}. ${next}`,
      { details: { owner_steps_missing: ownerStepsMissing } },
    );
  }
}

export function assertEpicTicketKnockOnsReady(
  db: Db,
  epicId: string,
  registryCache?: Map<string, RegisteredTarget[]>,
): void {
  const tickets = db.sqlite
    .prepare(
      "SELECT * FROM items WHERE epic_id = ? AND type <> 'Release' AND status IN ('inbox', 'planning', 'ready') AND archived_at IS NULL ORDER BY id",
    )
    .all(epicId) as ItemRow[];
  assertKnockOnsReady(db, tickets, 'ready', registryCache);
}

/** FR-305: one result per ticket at its current version, pointing at the note. */
export function recordReadiness(
  w: WriteContext,
  note: { item: ItemRow; seq: number },
  targets: { result: ReadinessResult; label: string; tickets: ItemRow[] },
): void {
  for (const t of targets.tickets) {
    if (targets.result === 'pass') assertNoCrossEpicTicketLinks(w.db, t);
    w.insert('readiness_results', {
      id: newId('rdy', ms(w.now)),
      item_id: t.id,
      result: targets.result,
      label: targets.label,
      client: w.actor.client ?? 'unknown',
      run_id: w.actor.run_id ?? null,
      item_version: t.version,
      note_item_id: note.item.id,
      note_event_seq: note.seq,
    });
  }
}

export function assertNoCrossEpicTicketLinks(
  db: Db,
  ticket: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  action: 'readiness' | 'work' = 'readiness',
): void {
  if (!ticket.epic_id || ticket.type === 'Epic') return;
  const link = crossEpicTicketLinksForTicket(db, ticket.id)[0];
  if (!link) return;
  throw new ToolError(
    'validation',
    `${ticket.id} has a cross-epic ticket dependency (link ${link.link_id}): ${link.from} in ${link.from_epic} blocks ${link.to} in ${link.to_epic}. Link the epics instead, or move the tickets into the same epic; ${action === 'readiness' ? 'record readiness: gaps' : 'do not claim or start this ticket'} until fixed.`,
    { details: { link_id: link.link_id, from_epic: link.from_epic, to_epic: link.to_epic } },
  );
}

interface LatestResult {
  result: ReadinessResult;
  label: string;
  created_at: string;
  note_event_seq: number | null;
  checker_session: string | null;
}

/** An agent event's label: the call's, else its run's. */
const LABEL_OF = `coalesce(e.label, (SELECT r.label FROM runs r WHERE r.id = e.run_id))`;

/**
 * Keep this list aligned with the ticket fields in the independent readiness
 * check (skills/docket-planner/references/readiness-check.md). The verifier
 * reads the ticket's scope, review placement, links and size. Status, claims,
 * notes and scheduling bookkeeping do not change that shaped ticket.
 */
const READINESS_ITEM_FIELDS = [
  'title',
  'description_md',
  'outcome_md',
  'acceptance',
  'type',
  'epic_id',
  'known_gaps',
  'effort',
  'rollout',
] as const;
const READINESS_CHANGE_EVENTS = [
  'shared.declared',
  'checks.updated',
  'check.updated',
  'human_review.declared',
  'human_review.updated',
  'human_review.removed',
] as const;

/** Only planning forms, a withdrawn Ready-with-gaps request and planning documents change a check. */
export const READINESS_PLANNING_CHANGE_SQL = `(
  (e.type = 'document.added' AND json_extract(e.data, '$.kind') = 'planning'
    AND coalesce(json_extract(e.data, '$.readiness_shape_change'), 1) = 1)
  OR (e.type IN ('question.asked', 'question.answered', 'question.withdrawn') AND EXISTS (
    SELECT 1 FROM questions q
    WHERE q.id = json_extract(e.data, '$.question_id')
      AND CASE WHEN json_valid(q.form) THEN (
        json_extract(q.form, '$.form.kind') IN ('confirm_outcomes', 'approve_planning_set')
        OR (e.type = 'question.withdrawn' AND json_type(q.form, '$.ready_with_gaps') = 'object')
      ) ELSE 0 END
  ))
)`;

/** The events_item index bounds this lookup to one ticket's history. */
export const SHAPE_CHANGE_SQL = `SELECT max(e.seq) AS seq FROM events e WHERE e.item_id = ? AND (
         e.type IN (${READINESS_CHANGE_EVENTS.map((type) => `'${type}'`).join(', ')})
         OR ${READINESS_PLANNING_CHANGE_SQL}
         OR (e.type IN ('link.added', 'link.removed')
             AND json_extract(e.data, '$.type') = 'blocks')
         OR (e.type = 'link.updated' AND EXISTS (
              SELECT 1 FROM links l
              WHERE l.id = json_extract(e.data, '$.link_id') AND l.type = 'blocks'))
         OR (e.type = 'item.updated' AND (
              ${READINESS_ITEM_FIELDS.map((field) => `json_extract(e.data, '$.changed.${field}') IS NOT NULL`).join('\n           OR ')}))
         OR (e.type = 'item.split' AND json_array_length(json_extract(e.data, '$.moved')) > 0))`;

export function lastShapeChange(db: Db, itemId: string): number {
  const row = db.sqlite
    .prepare('SELECT last_shape_change_seq AS seq FROM workflow_event_summary WHERE item_id = ?')
    .get(itemId) as { seq: number } | undefined;
  return row?.seq ?? 0;
}

/**
 * FR-303, FR-304: an agent's move of `item` from Planning to Ready. Throws
 * `ready_owner_only` or `readiness_unchecked`; the owner is never checked.
 */
export function assertReadyAllowed(w: WriteContext, item: ItemRow): void {
  if (w.actor.kind !== 'agent') return;
  if (item.type === 'Epic' || item.epic_id) return;
  assertNoCrossEpicTicketLinks(w.db, item);
  const sw = resolveSwitches(w.db, item.project_key);
  const authority = sw.ready_authority.value;
  if (authority === 'owner') {
    throw new ToolError(
      'ready_owner_only',
      `Only the owner moves tickets to Ready in ${item.project_key}. Leave ${item.id} in Planning and add a note that it's ready for review; it shows in the owner's Planning queue.`,
      {
        details: {
          authority,
          source: sw.ready_authority.source,
          ways_forward: ['add_note', 'ask_owner'],
        },
      },
    );
  }
  const latest = w.db.sqlite
    .prepare(
      `SELECT rr.result, rr.label, rr.created_at, rr.note_event_seq,
              json_extract(e.data, '$.readiness_session') AS checker_session
       FROM readiness_results rr LEFT JOIN events e ON e.seq = rr.note_event_seq
       WHERE rr.item_id = ? ORDER BY coalesce(rr.note_event_seq, 0) DESC, rr.created_at DESC, rr.id DESC LIMIT 1`,
    )
    .get(item.id) as LatestResult | undefined;
  const why = whyUnchecked(w, item, latest);
  if (!why) return;
  throw new ToolError(
    'readiness_unchecked',
    `${item.id} has no passing readiness check by someone other than its creator since it last changed. Have a read-only verifier check it and record add_note with readiness: pass, then move it.`,
    {
      details: {
        latest: latest ? { by: latest.label, at: latest.created_at, result: latest.result } : null,
        why,
        authority,
      },
    },
  );
}

function whyUnchecked(
  w: WriteContext,
  item: ItemRow,
  latest: LatestResult | undefined,
): ReadinessWhy | null {
  if (!latest) return 'missing';
  if (latest.result !== 'pass') return 'gaps';
  if ((latest.note_event_seq ?? 0) <= lastShapeChange(w.db, item.id)) return 'stale';
  const creator = w.db.sqlite
    .prepare(
      `SELECT ${LABEL_OF} AS label,
              json_extract(e.data, '$.creator_session') AS creator_session
       FROM events e WHERE e.item_id = ? AND e.type = 'item.created'
         AND e.actor_kind = 'agent' ORDER BY e.seq LIMIT 1`,
    )
    .get(item.id) as { label: string | null; creator_session: string | null } | undefined;
  const mover = callerLabel(w.db, w.actor);
  const checker = normaliseLabel(latest.label);
  for (const other of [creator?.label ?? null, mover]) {
    if (other && normaliseLabel(other) === checker) return 'same_actor';
  }
  // Older results without session provenance need a fresh check. A data
  // rewrite cannot establish which session supplied the earlier result.
  if (!latest.checker_session) return 'missing';
  if (
    latest.checker_session &&
    (latest.checker_session === creator?.creator_session ||
      (w.actor.session_id && latest.checker_session === sessionFingerprint(w.actor.session_id)))
  )
    return 'same_actor';
  return null;
}

/**
 * FR-307: the status an agent's new ticket is stored with. `planning` into an
 * epic that has started becomes `inbox`, with the reply's note; anything else
 * is kept. The owner's creates are never changed.
 */
export function midflightStatus(
  w: WriteContext,
  epicId: string | null | undefined,
  status: 'inbox' | 'planning' | undefined,
): 'inbox' | 'planning' {
  const wanted = status ?? 'inbox';
  if (wanted !== 'planning' || w.actor.kind !== 'agent' || !epicId) return wanted;
  if (epicStartedAt(w.db, epicId) === null) return wanted;
  w.warn(MIDFLIGHT_INBOX_NOTE);
  return 'inbox';
}
