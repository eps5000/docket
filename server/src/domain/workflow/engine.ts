import {
  BLOCKING_FACT_LABELS,
  ToolError,
  DOCKET_DEFAULT,
  EPIC_CLEAR_PIN_LABEL,
  TICKET_CLEAR_PIN_LABEL,
  type FactExpr,
  type NextActionRule,
  type NextOwnerRule,
  type WorkflowDefinition,
  type WorkflowState,
} from '@docket/shared';
import type { Status } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import {
  activeLead,
  BlockIndex,
  checkRows,
  currentSteps,
  requireItem,
  type ItemRow,
} from '../model.js';
import { unclaimedParentEpics } from '../parent-claims.js';
import { unestimatedTickets } from '../estimate.js';
import { latestReadiness } from '../epic-planning.js';
import { epicSharedChangesOf } from '../shared-changes.js';
import { assertEpicTicketKnockOnsReady } from '../readiness.js';
import { obsoleteProductionSmoke } from '../production-check.js';
import { openPartialExit } from '../exit-reports.js';
import { declaredOwnerSteps } from '../owner-step-requirements.js';
import { acceptedFailedReleaseCheckIds, releaseGates } from '../release.js';
import { definitionFor } from './definition-for.js';
import { computeFacts, type FactSet, type PrFactSource, type TicketFactSnapshot } from './facts.js';
import { planningOwnerWaits } from './planning-approval.js';
import { latestScopeChange, scopeChangeLabel } from './scope-currency.js';
import { stateSeqs, tokenFor } from './token.js';
import {
  heldEpicPlanningChild,
  heldEpicPlanningChildAction,
  routinePlanningPin,
} from './epic-ready.js';
import { holding, type QuestionFactsCache } from '../questions/state.js';
import { lastBuildClose } from './last-build-close.js';
import { reviewWorkOf, type ReviewWork } from './review-work.js';

type Step =
  | WorkflowDefinition['epic'][number]
  | WorkflowDefinition['ticket'][number]
  | WorkflowDefinition['release'][number];

export function matches(expr: FactExpr, facts: FactSet): boolean {
  if (typeof expr === 'string') return facts[expr];
  if ('all' in expr) return expr.all.every((part) => matches(part, facts));
  if ('any' in expr) return expr.any.some((part) => matches(part, facts));
  return !matches(expr.not, facts);
}

function ownerFor(
  rule: NextOwnerRule,
  facts: FactSet,
  dynamicOwner: WorkflowState['next_owner'],
): WorkflowState['next_owner'] {
  if (rule === null || typeof rule === 'string') return rule;
  if ('if' in rule) return ownerFor(facts[rule.if] ? rule.then : rule.else, facts, dynamicOwner);
  return dynamicOwner ?? (rule.from === 'epic' ? 'planner' : 'implementer');
}

function actionFor(
  rule: NextActionRule,
  facts: FactSet,
): { text: string; pending_steps: { kind: string; label: string; satisfied_by: string }[] } | null {
  if (rule === null) return null;
  if (typeof rule === 'string') return { text: rule, pending_steps: [] };
  if ('if' in rule) return actionFor(facts[rule.if] ? rule.then : rule.else, facts);
  return rule;
}

export interface EvaluateOptions {
  config?: Config;
  snapshot?: TicketFactSnapshot;
  /** The first actor who can clear a blocker, named park, or parent hold. */
  dynamic_owner?: WorkflowState['next_owner'];
  epic?: boolean;
  owner_waits?: number;
  problems?: number;
  definition?: WorkflowDefinition;
  owner_cache?: Map<string, WorkflowState['next_owner']>;
  token_seq?: number;
  /** A packet withdrawal explicitly reopens Release checks for this write. */
  allow_release_reset?: boolean;
  /** A Progress epic previously entered Review and cannot return to planning. */
  review_history?: boolean;
  /** The read's question facts (DKT-756): each question's are worked out once per read. */
  question_facts?: QuestionFactsCache;
}

function estimateAction(ticket: string): string {
  return `Planner: set the missing build, review and land estimate in hours on ${ticket} with update_item.`;
}

/** Only Ready refusals with a known remedy are suitable for an item note. */
export function readyRefusalAction(error: unknown): string | null {
  if (!(error instanceof ToolError)) return null;
  if (error.code === 'not_declared') return `Planner: ${error.message}`;
  const tickets = error.details?.tickets;
  if (
    error.details?.reason === 'estimate_missing' &&
    Array.isArray(tickets) &&
    typeof tickets[0] === 'string'
  )
    return estimateAction(tickets[0]);
  return null;
}

// Read the same prerequisites as the Ready writer. These are instructions,
// never extra transition gates or a change to the computed status.
function planningAction(db: Db, id: string, state: WorkflowState): string | null {
  if (state.substatus === 'verify') {
    const check = latestReadiness(db, id);
    if (check?.result === 'gaps') {
      const current = check.tickets.filter((ticket) => ticket.current);
      if (current.length)
        return `Planner: resolve the verifier's gaps on ${current.map((t) => t.id).join(', ')}, then ask for another readiness check.`;
    }
  }
  if (state.substatus === 'breakdown' || state.substatus === 'approved') {
    const missing = epicSharedChangesOf(db, id).undeclared.tickets[0];
    if (missing)
      return `Planner: record the missing shared changes with declare_shared_changes ${missing} (or none).`;
  }
  if (state.substatus === 'approved') {
    try {
      assertEpicTicketKnockOnsReady(db, id);
    } catch (error) {
      const next = readyRefusalAction(error);
      if (!next) throw error;
      return next;
    }
  }
  const missing = unestimatedTickets(db, id)[0];
  return missing ? estimateAction(missing) : null;
}

function checkAction(db: Db, id: string, rows: TicketFactSnapshot['checks']): string {
  // Match agent_checks_evidenced, including its legacy smoke prefix exclusion.
  const checks = (rows ?? checkRows(db, id)).filter((row) => !/^production smoke/i.test(row.text));
  if (!checks.length)
    return `Implementer: add the missing acceptance checks for ${id} with set_checks and record evidence.`;
  const incomplete = checks.find((c) => c.state !== 'pass' && c.state !== 'skipped');
  if (incomplete)
    return `Implementer: complete check "${incomplete.text}" on ${id} and record evidence.`;
  const missing = checks.find((c) => !c.evidence?.trim());
  if (missing) return `Implementer: record evidence for check "${missing.text}" on ${id}.`;
  return `Implementer: record a passing check with evidence for ${id}.`;
}

/** Pure definition evaluator. It never alters stored status. */
export function evaluateFacts(
  id: string,
  type: string,
  storedStatus: Status,
  facts: FactSet,
  opts: EvaluateOptions = {},
): WorkflowState {
  const definition = opts.definition ?? DOCKET_DEFAULT;
  const steps =
    type === 'Epic'
      ? definition.epic
      : type === 'Release'
        ? definition.release
        : opts.epic
          ? definition.ticket
          : definition.standalone;
  let index = steps.findIndex((step) => matches(step.when, facts));
  if (index < 0) index = steps.length - 1;
  const planningFallback = ['planning', 'inbox'].includes(steps[index]?.phase ?? '');
  // A historical Done item can lack today's delivery facts. Its stored close
  // still outranks a Planning fallback; missing evidence remains visible in
  // the facts instead of reassigning the closed item to a planner.
  if (storedStatus === 'done' && planningFallback) {
    const done = steps.findLastIndex((step) => step.status === 'done');
    if (done >= 0) index = done;
  }
  // Started epics keep their Build floor even when planning checks go stale.
  // A deliberate restart stores Planning. Fresh re-approval with only
  // pre-approval claims still computes Ready (DKT-312).
  if (
    type === 'Epic' &&
    (facts.grandfathered ||
      (storedStatus === 'progress' && planningFallback) ||
      storedStatus === 'review' ||
      opts.review_history)
  ) {
    const reviewReset =
      storedStatus === 'review' &&
      (!facts.release_packet_sent ||
        (facts.all_build_tickets_done &&
          facts.owner_accepted &&
          !facts.release_checklist_complete) ||
        (!facts.no_undecided_human_review && !facts.release_packet_sent) ||
        facts.owner_scope_findings_open ||
        (facts.review_bug_closed_since_packet &&
          (!facts.release_packet_sent || !facts.all_build_tickets_done)) ||
        ((!facts.release_unsettled_none || !facts.midflight_reasons_set) &&
          !facts.release_packet_sent) ||
        opts.allow_release_reset);
    const floor =
      storedStatus === 'done'
        ? 'postmortem_pending'
        : storedStatus === 'review'
          ? reviewReset
            ? 'building'
            : 'owner_review'
          : storedStatus === 'progress'
            ? 'building'
            : storedStatus === 'ready'
              ? 'approved'
              : null;
    if (floor) {
      const floorIndex = steps.findIndex((step) => step.substatus === floor);
      if (index > floorIndex) index = floorIndex;
    }
  }
  const step = steps[index]! as Step;
  const next_owner = ownerFor(step.next_owner, facts, opts.dynamic_owner ?? null);
  const blocking = [
    ...(step.blocking?.present ?? []).filter((fact) => facts[fact]),
    ...(step.blocking?.missing ?? []).filter((fact) => !facts[fact]),
  ];
  const action = actionFor(step.next_action, facts);
  const next_action =
    action?.text
      ?.replaceAll('{id}', id)
      .replaceAll(
        '{blocking}',
        blocking.length
          ? blocking.map((fact) => BLOCKING_FACT_LABELS[fact]).join(', ')
          : 'no blocking facts',
      ) ?? null;
  const disagrees = step.status !== storedStatus;
  const pastPlanning =
    step.phase === 'build' ||
    step.phase === 'release' ||
    (step.phase === 'closed' &&
      (facts.planning_set_submitted ||
        facts.any_build_ticket_claimed ||
        facts.release_packet_sent));
  return {
    phase: step.phase,
    status: step.status,
    substatus: step.substatus,
    next_owner,
    next_action,
    pending_steps:
      action?.pending_steps.map((pending) => ({ ...pending, actor: next_owner })) ?? [],
    blocking,
    flags: {
      owner_waits: opts.owner_waits ?? 0,
      problems: opts.problems ?? 0,
      pinned: facts.owner_pin,
      disagrees,
      grandfathered: type === 'Epic' && facts.grandfathered,
      planning_historical:
        type === 'Epic' && storedStatus !== 'planning' && (facts.grandfathered || pastPlanning),
      planning_legacy:
        type === 'Epic' && (facts.grandfathered || (pastPlanning && !facts.planning_set_submitted)),
    },
    definition: { id: definition.id, version: definition.version },
    token: '',
  };
}

export function evaluate(
  db: Db,
  itemId: string,
  now: string,
  opts: Pick<
    EvaluateOptions,
    | 'config'
    | 'snapshot'
    | 'definition'
    | 'owner_cache'
    | 'token_seq'
    | 'allow_release_reset'
    | 'question_facts'
  > = {},
): WorkflowState {
  const item = opts.snapshot?.item ?? requireItem(db, itemId);
  const definition = opts.definition ?? definitionFor(db, item.project_key);
  const prSource: { value: PrFactSource } = { value: 'unknown' };
  const openPr: { value?: string } = {};
  const lastBuild: { value: string | null } = { value: null };
  const reviewWorkResult: { value: ReviewWork | null } = { value: null };
  const reviewHistory = { value: false };
  const openBuild = { value: false };
  const facts =
    opts.snapshot?.facts ??
    computeFacts(db, itemId, now, {
      config: opts.config,
      pr_source: prSource,
      open_pr: openPr,
      last_build_close: lastBuild,
      review_work: reviewWorkResult,
      review_history: reviewHistory,
      open_build: openBuild,
      question_facts: opts.question_facts,
    });
  const questions = { db, now, questionFacts: opts.question_facts };
  const closed = item.status === 'done' || item.status === 'canceled';
  const question_waits = closed
    ? 0
    : (opts.snapshot?.owner_waits ?? holding(questions, itemId).length);
  const owner_waits = closed
    ? 0
    : item.type === 'Epic'
      ? Math.max(question_waits, planningOwnerWaits(db, itemId))
      : question_waits;
  let state = evaluateFacts(itemId, item.type, item.status, facts, {
    definition,
    epic: !!item.epic_id,
    owner_waits,
    allow_release_reset: opts.allow_release_reset,
    review_history: reviewHistory.value,
  });
  if (
    item.type === 'Epic' &&
    state.substatus === 'owner_review' &&
    facts.release_packet_sent &&
    !facts.all_build_tickets_done
  ) {
    const openBuild = db.sqlite
      .prepare(
        `SELECT id, type, title FROM items WHERE epic_id = ?
         AND type NOT IN ('Epic', 'Release') AND status NOT IN ('done', 'canceled')
         AND archived_at IS NULL ORDER BY created_at, id LIMIT 1`,
      )
      .get(itemId) as { id: string; type: string; title: string } | undefined;
    if (openBuild) {
      state.next_owner = 'implementer';
      state.next_action = `Implementer: finish open ${openBuild.type} ${openBuild.id} "${openBuild.title}" before the epic review can finish.`;
    }
  }
  let specificReleaseAction = false;
  let placementAction: string | null = null;
  const releaseReviewWork = () =>
    (reviewWorkResult.value ??= reviewWorkOf(
      db,
      itemId,
      opts.snapshot ? lastBuildClose(db, itemId) : lastBuild.value,
      {
        requiresBuild: true,
        packetOpen: facts.open_current_packet,
        packetOutdated: facts.review_bug_closed_since_packet,
      },
    ));
  let unplaced: { id: string; text: string }[] | undefined;
  const unplacedReviewCount = () =>
    opts.snapshot?.unplaced_review_count ??
    (unplaced ??= db.sqlite
      .prepare(
        `SELECT h.id, h.text FROM hr_items h
        WHERE h.item_id = ? AND h.state = 'deferred' AND h.follow_up_item_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id)
        ORDER BY h.position, h.id`,
      )
      .all(itemId) as { id: string; text: string }[]).length;
  // Both Release and an out-of-date open round use this ordered hold list.
  // A packet may be replaced only after none of these producer actions remain.
  let releaseHoldAction: string | null | undefined;
  const firstReleaseHoldAction = (): string | null => {
    if (releaseHoldAction !== undefined) return releaseHoldAction;
    const acceptedReview =
      facts.review_resolved ||
      (facts.checkpoint_named &&
        !!db.sqlite
          .prepare(
            `SELECT 1 FROM review_decisions d
             JOIN packets p ON p.id = d.packet_id
             WHERE p.item_id = ? AND d.kind = 'approve' LIMIT 1`,
          )
          .get(itemId));
    const checks = checkRows(db, itemId).filter(
      (row) =>
        !obsoleteProductionSmoke(row.text) &&
        (!facts.checkpoint_named || acceptedReview || !row.after_review),
    );
    const steps = currentSteps(db, itemId).filter(
      (row) => row.state !== 'done' && row.state !== 'skipped',
    );
    const failed =
      !facts.release_unsettled_none || !facts.midflight_reasons_set
        ? releaseGates(db, opts.config, { id: itemId, epic_id: null, type: 'Epic' })
        : [];
    const unsettled = failed.find((gate) => gate.gate === 'unsettled');
    const midflight = failed.find((gate) => gate.gate === 'midflight_unclassified');
    const acceptedFailed = checks.some((row) => row.state === 'fail')
      ? acceptedFailedReleaseCheckIds(db, itemId)
      : new Set<string>();
    const unfinished = checks.find(
      (row) =>
        row.state !== 'pass' &&
        row.state !== 'skipped' &&
        !(row.state === 'fail' && row.evidence?.trim() && acceptedFailed.has(row.id)),
    );
    const withoutEvidence = checks.find((row) => row.state === 'pass' && !row.evidence?.trim());
    const lastBuildAt = checks.some((row) => row.state === 'pass' && !!row.evidence?.trim())
      ? opts.snapshot
        ? lastBuildClose(db, itemId)
        : lastBuild.value
      : null;
    const stale =
      !facts.checkpoint_named &&
      !facts.release_checklist_complete &&
      checks.find(
        (row) =>
          row.state === 'pass' &&
          !!row.evidence?.trim() &&
          (!row.pass_evidence_at || !lastBuildAt || row.pass_evidence_at < lastBuildAt),
      );
    if (unsettled) {
      const affected = unsettled.items.flatMap((id) => {
        const exit = openPartialExit(db, id);
        return exit?.exit.left.map((line) => line.item ?? id) ?? [id];
      });
      releaseHoldAction = `Producer: settle the known gap or partial exit affecting ${[...new Set(affected)].join(', ')} and record how it was resolved before closing ${itemId}.`;
    } else if (midflight)
      releaseHoldAction = `Producer: record the mid-flight reason for ${midflight.items.join(', ')} before closing ${itemId}.`;
    else if (steps.length)
      releaseHoldAction = `Producer: complete work steps ${steps.map((step) => `"${step.text}"`).join('; ')} for ${itemId}, and record their results.`;
    else if (unfinished)
      releaseHoldAction = `Producer: complete review-environment check "${unfinished.text}" for ${itemId} and record the result.`;
    else if (withoutEvidence)
      releaseHoldAction = `Producer: record review-environment evidence for passed check "${withoutEvidence.text}" on ${itemId}.`;
    else if (stale)
      releaseHoldAction = `Producer: record fresh evidence after Build for check "${stale.text}" on ${itemId}; re-send its pass with evidence.`;
    else releaseHoldAction = null;
    return releaseHoldAction;
  };
  if (item.type === 'Epic' && state.substatus === 'release_checks') {
    const defaultAction = state.next_action;
    const work = releaseReviewWork();
    unplaced = work.unplaced;
    state.next_owner = 'producer';
    const holdAction = firstReleaseHoldAction();
    if (holdAction) state.next_action = holdAction;
    else if (
      item.status !== 'done' &&
      facts.checkpoint_named &&
      facts.all_build_tickets_done &&
      !facts.release_packet_sent &&
      facts.release_review_checklist_complete &&
      unplacedReviewCount() > 0
    ) {
      state.next_owner = 'owner';
      const count = unplacedReviewCount();
      state.next_action =
        placementAction = `Owner: move the ${count} deferred review ${count === 1 ? 'item' : 'items'} on ${itemId} to named later work with a reason; nothing was verified here.`;
    } else if (work.next === 'producer_replace') {
      const open = db.sqlite
        .prepare("SELECT round FROM packets WHERE item_id = ? AND state = 'open' LIMIT 1")
        .get(itemId) as { round: number } | undefined;
      state.next_action = `Producer: replace out-of-date round ${open?.round ?? '?'} by sending a fresh review packet for ${itemId}; Build changed after it was sent.`;
    } else if (work.next === 'producer_packet') {
      const next = work.eligible[0]!;
      state.next_action = `Producer: review again what changed in Build and send a fresh review packet for ${next.state === 'approved' ? 'out-of-date approved' : 'declared'} item "${next.text}" (${next.id}) on ${itemId}; the owner then decides it.`;
    } else if (!facts.checkpoint_named && !facts.release_checklist_complete)
      state.next_action = `Producer: record a passed review-environment or disposable-instance check with evidence after the last Build ticket for ${itemId}.`;
    specificReleaseAction = state.next_action !== defaultAction;
  }
  if (
    item.type !== 'Epic' &&
    item.status !== 'done' &&
    state.substatus === 'checkpoint' &&
    !facts.open_current_packet &&
    facts.reached_review_env &&
    facts.agent_checks_evidenced &&
    unplacedReviewCount() > 0
  ) {
    state.next_owner = 'owner';
    const count = unplacedReviewCount();
    state.next_action =
      placementAction = `Owner: move the ${count} deferred review ${count === 1 ? 'item' : 'items'} on ${itemId} to named later work with a reason; nothing was verified here.`;
  }
  if (
    item.type !== 'Epic' &&
    item.status !== 'done' &&
    state.substatus === 'checkpoint' &&
    !facts.open_current_packet &&
    state.next_action !== placementAction
  ) {
    const next = opts.snapshot
      ? opts.snapshot.first_declared_review
      : reviewWorkOf(db, itemId, null, {
          requiresBuild: false,
          packetOpen: false,
          packetOutdated: false,
        }).eligible[0];
    if (next) {
      state.next_owner = 'producer';
      state.next_action = `Producer: send a fresh review packet for declared item "${next.text}" (${next.id}) on ${itemId}; the owner then decides it.`;
    }
  }
  if (
    item.type === 'Epic' &&
    !closed &&
    facts.review_bug_closed_since_packet &&
    facts.all_build_tickets_done
  ) {
    const packet = db.sqlite
      .prepare(
        "SELECT round FROM packets WHERE item_id = ? AND state = 'open' ORDER BY round DESC LIMIT 1",
      )
      .get(itemId) as { round: number } | undefined;
    if (packet && state.substatus !== 'building') {
      state.next_owner = 'producer';
      state.next_action =
        firstReleaseHoldAction() ??
        `Producer: replace out-of-date round ${packet.round} by sending a fresh review packet for ${itemId}; Build changed after it was sent.`;
    }
  }
  if (item.type === 'Epic' && !facts.all_build_tickets_done && state.substatus === 'building') {
    const open = opts.snapshot
      ? db.sqlite
          .prepare(
            `SELECT 1 FROM items WHERE epic_id = ? AND type NOT IN ('Epic', 'Release')
             AND archived_at IS NULL AND status NOT IN ('done', 'canceled') LIMIT 1`,
          )
          .get(itemId)
      : openBuild.value;
    if (!open) {
      state.next_owner = 'producer';
      state.next_action = `Producer: cancel the epic or add work for ${itemId}; no Build ticket is Done.`;
    }
  }
  if (item.type === 'Epic' && !closed && facts.owner_question_open) {
    // DKT-654: the first question that holds the epic, needed before discussed.
    const question = holding(questions, itemId)[0]?.question;
    if (question) {
      if (
        !state.next_action ||
        state.next_owner === null ||
        (state.substatus === 'release_checks' && !specificReleaseAction) ||
        state.next_action === placementAction
      ) {
        state.next_owner = 'owner';
        state.next_action = `Owner: answer the open question "${question.text}" on ${itemId}.`;
      } else if (state.next_owner !== 'owner') {
        state.next_action += ` An owner question is also open: "${question.text}".`;
      }
    }
  }
  if (item.type === 'Epic' && state.substatus === 'release_checks' && state.pending_steps?.length) {
    const pendingKinds = new Set(state.pending_steps.map((step) => step.kind));
    // Ordinary Epic reads already loaded the full item above. A page snapshot
    // contains only selected columns, so that path needs the full row.
    const ownerItem = opts.snapshot ? requireItem(db, itemId) : (item as ItemRow);
    const ownerStep = declaredOwnerSteps(ownerItem).find(
      (step) =>
        (step.kind === 'release_review' || step.kind === 'owner_decision') &&
        step.target !== 'production_smoke' &&
        pendingKinds.has(step.target),
    );
    if (ownerStep) state.owner_step = ownerStep;
  }
  state.token = tokenFor(
    itemId,
    definition.version,
    opts.token_seq ?? stateSeqs(db, [itemId]).get(itemId) ?? 0,
  );
  if (['shaped', 'waiting_on_dependency', 'parked'].includes(state.substatus)) {
    let dynamic_owner: WorkflowState['next_owner'] = null;
    if (state.substatus === 'shaped' && item.epic_id) {
      if (opts.owner_cache?.has(item.epic_id)) dynamic_owner = opts.owner_cache.get(item.epic_id)!;
      else {
        const epic = requireItem(db, item.epic_id);
        dynamic_owner = evaluateFacts(
          epic.id,
          epic.type,
          epic.status,
          computeFacts(db, epic.id, now, {
            config: opts.config,
            question_facts: opts.question_facts,
          }),
          { definition: definitionFor(db, epic.project_key) },
        ).next_owner;
        opts.owner_cache?.set(item.epic_id, dynamic_owner);
      }
    } else if (state.substatus === 'waiting_on_dependency') {
      const blockerId =
        opts.snapshot?.blocker_id ??
        new BlockIndex(db, itemId, now).state(itemId, now).blocked_by[0];
      if (blockerId) {
        if (opts.owner_cache?.has(blockerId)) dynamic_owner = opts.owner_cache.get(blockerId)!;
        else {
          const blocker = opts.snapshot?.blocker_snapshot?.item ?? requireItem(db, blockerId);
          const blockerFacts =
            opts.snapshot?.blocker_snapshot?.facts ??
            computeFacts(db, blockerId, now, {
              config: opts.config,
              question_facts: opts.question_facts,
            });
          dynamic_owner = evaluateFacts(blocker.id, blocker.type, blocker.status, blockerFacts, {
            definition:
              blocker.project_key === item.project_key
                ? definition
                : definitionFor(db, blocker.project_key),
            epic: !!blocker.epic_id,
          }).next_owner;
          opts.owner_cache?.set(blockerId, dynamic_owner);
        }
      }
    } else if (state.substatus === 'parked') {
      if (opts.snapshot?.parked_owner) dynamic_owner = opts.snapshot.parked_owner;
      else {
        const waiting = activeLead(db, itemId)?.waiting_on;
        let park: { person?: boolean; orchestrator?: boolean } | null = null;
        try {
          park = typeof waiting === 'string' ? JSON.parse(waiting) : (waiting ?? null);
        } catch {
          // An old malformed park record keeps the implementer as the actor.
        }
        dynamic_owner = park?.person ? 'owner' : park?.orchestrator ? 'coordinator' : 'implementer';
      }
    }
    state = evaluateFacts(itemId, item.type, item.status, facts, {
      definition,
      epic: !!item.epic_id,
      owner_waits,
      dynamic_owner,
    });
  }
  if (
    !closed &&
    item.epic_id &&
    (state.substatus === 'claimable' || (item.type === 'Release' && state.status === 'ready')) &&
    (opts.snapshot?.parent_unclaimed ?? unclaimedParentEpics(db, [itemId]).has(itemId))
  ) {
    state.next_owner = 'producer';
    state.next_action = `Producer: claim ${item.epic_id} first. ${itemId} needs a held parent lead before it can start.`;
  }
  if (
    item.type === 'Epic' &&
    item.status === 'planning' &&
    ['breakdown', 'verify', 'approved'].includes(state.substatus)
  ) {
    const action = planningAction(db, itemId, state);
    if (action) {
      state.next_owner = 'planner';
      state.next_action = action;
    }
  }
  if (
    item.type === 'Epic' &&
    state.substatus === 'approved' &&
    state.next_owner === 'implementer' &&
    !activeLead(db, itemId)
  ) {
    state.next_owner = 'producer';
    state.next_action = `Producer: claim ${itemId} before dispatching a Build ticket.`;
  }
  if (
    !closed &&
    facts.pr_merged &&
    !facts.agent_checks_evidenced &&
    state.substatus === 'reaching_review_env'
  ) {
    state.next_owner = 'implementer';
    state.next_action = checkAction(db, itemId, opts.snapshot?.checks);
  }
  const openPrIdentity = opts.snapshot?.open_pr ?? openPr.value;
  if (facts.pr_open && openPrIdentity && state.next_action) {
    state.next_action =
      state.substatus === 'in_merge'
        ? `Review and merge or close PR ${openPrIdentity} for ${itemId}`
        : `${state.next_action}. PR ${openPrIdentity} is still open`;
  }
  state.flags.problems = opts.snapshot?.problems ?? 0;
  if (state.substatus === 'scope_check') {
    const scope = db.sqlite
      .prepare(
        'SELECT result, owner_choice, note_event_seq FROM scope_results WHERE item_id = ? ORDER BY note_event_seq DESC LIMIT 1',
      )
      .get(itemId) as
      { result: string; owner_choice: string | null; note_event_seq: number } | undefined;
    if (scope?.result === 'pass' || scope?.owner_choice === 'add') {
      const change = latestScopeChange(db, itemId, item.epic_id, scope.note_event_seq);
      if (change)
        state.next_action = `Scope pass voided by a change to ${scopeChangeLabel(change)} at ${change.at}; re-check scope for ${itemId}`;
    }
  }
  if (item.type === 'Epic' && item.status === 'planning' && state.status === 'ready') {
    const held = heldEpicPlanningChild(db, item.id);
    if (held) {
      state.next_owner = 'owner';
      state.next_action = heldEpicPlanningChildAction(item.id, held);
    }
  }
  const pinnedItem = facts.owner_pin
    ? opts.snapshot
      ? requireItem(db, itemId)
      : (item as ItemRow)
    : null;
  if (pinnedItem?.status_pin && routinePlanningPin(db, pinnedItem)) state.flags.pinned = false;
  else if (pinnedItem?.status_pin) {
    const by =
      pinnedItem.status_pin_by === 'owner'
        ? 'the owner'
        : (pinnedItem.status_pin_by ?? 'the owner');
    const at = item.status === 'planning' ? 'in Planning' : `at ${item.status}`;
    const control = item.type === 'Epic' ? EPIC_CLEAR_PIN_LABEL : TICKET_CLEAR_PIN_LABEL;
    const held = `${item.id} is held ${at} by ${by}. Use ${control} on ${item.id} to release the hold.`;
    state.next_action = state.flags.disagrees
      ? `Owner: ${held}`
      : `${state.next_action ?? ''} ${held}`.trim();
    if (state.flags.disagrees) state.next_owner = 'owner';
  }
  if (item.type !== 'Epic' && item.type !== 'Release')
    state.pr_fact_source = opts.snapshot?.pr_fact_source ?? prSource.value;
  if (
    placementAction &&
    state.next_owner === 'owner' &&
    state.next_action?.startsWith(placementAction)
  )
    state.next_reason = 'review_placement';
  return state;
}

const PAGE_STATEMENT_LIMIT = 256;
const pageStatements = new WeakMap<Db, Map<string, ReturnType<Db['sqlite']['prepare']>>>();

/** Reuse prepared statements while evaluating bounded pages on one database. */
export function workflowPageDb(db: Db): Db {
  let prepared = pageStatements.get(db);
  if (!prepared) {
    prepared = new Map();
    pageStatements.set(db, prepared);
  }
  const sqlite = new Proxy(db.sqlite, {
    get(target, property) {
      if (property === 'prepare')
        return (query: string) => {
          let statement = prepared.get(query);
          if (!statement) {
            statement = target.prepare(query);
            if (prepared.size >= PAGE_STATEMENT_LIMIT)
              prepared.delete(prepared.keys().next().value!);
            prepared.set(query, statement);
          }
          return statement;
        };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...db, sqlite };
}
