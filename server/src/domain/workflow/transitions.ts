import { ToolError, type Status } from '@docket/shared';
import type { Config } from '../../config.js';
import { openPartialExit } from '../exit-reports.js';
import { requireItem } from '../model.js';
import { onItemClosed } from '../shared-changes.js';
import type { WriteContext } from '../write.js';
import type { InverseOp } from '../write.js';
import { evaluate } from './engine.js';
import { evaluateFacts } from './engine.js';
import { computeFacts } from './facts.js';
import { definitionFor } from './definition-for.js';
import { withWorkflowStatusWrite } from './status-write-marker.js';
import {
  epicPlanningChildren,
  heldEpicPlanningChild,
  heldEpicPlanningChildAction,
  routinePlanningPin,
} from './epic-ready.js';
export { heldEpicPlanningChild, heldEpicPlanningChildAction } from './epic-ready.js';
import { resetPlanningApprovals } from './planning-approval.js';
import { midflightTicketOf } from '../midflight.js';
import { cutoverBlocksTransition } from './cutover.js';
import { assertEpicTicketKnockOnsReady, assertKnockOnsReady } from '../readiness.js';
import {
  acceptedNoTestGap,
  bugRegressionOf,
  assertBugRegressionDone,
  assertBugRegressionReady,
} from '../bug-regression.js';
import { storedGaps } from '../epic-readiness.js';
import {
  assertEpicTicketsEstimated,
  assertEstimated,
  baselineFields,
  estimateMissing,
} from '../estimate.js';

type Move = `${Status}->${Status}`;
type Group = Config['engineWrites'][number];

/** Moves the definition owns when their group is enabled. Manual cancellation,
 * a return to Planning, and standalone Ready remain available to agents. */
export const ENGINE_OWNED: ReadonlySet<Move> = new Set<Move>([
  'inbox->planning',
  'planning->ready',
  'ready->progress',
  'progress->review',
  'progress->done',
  'review->progress',
  'review->done',
]);

export function engineWrites(config: Config, group: Group): boolean {
  return config.engineWrites.includes(group);
}

/** The local API runs scripts with owner permissions. Its CSRF middleware
 * bounds and sanitizes the User-Agent, which is not proof of identity. */
export function statusPinBy({ actor }: WriteContext): string {
  if (actor.kind === 'agent') return actor.label ? `agent ${actor.label}` : 'an agent';
  if (actor.kind === 'system') return 'the system';
  return actor.via?.via === 'script'
    ? `a script (self-reported User-Agent: ${actor.via.agent})`
    : 'owner';
}

/** Decide a manual owner's pin against the definition after projecting the
 * requested stored status. Standalone Ready is itself an authority fact, so
 * comparing only with the pre-move Planning evaluation would pin a valid move. */
export function ownerStatusPinFields(
  w: WriteContext,
  id: string,
  to: Status,
  config: Config,
  group?: Group,
): {
  status_pin: Status | null;
  status_pin_at: string | null;
  status_pin_by: string | null;
} | null {
  if (config.engineWrites.length === 0 || (group && !engineWrites(config, group))) return null;
  const item = requireItem(w.db, id);
  const facts = computeFacts(w.db, id, w.now, { config });
  facts.owner_pin = false;
  facts.item_canceled = to === 'canceled';
  facts.item_done = to === 'done';
  facts.ticket_inbox = to === 'inbox';
  facts.standalone_ready = !item.epic_id && to === 'ready';
  facts.work_in_progress = to === 'progress';
  const computed = evaluateFacts(id, item.type, to, facts, {
    definition: definitionFor(w.db, item.project_key),
    epic: !!item.epic_id,
  });
  const pin = computed.status === to ? null : to;
  return {
    status_pin: pin,
    status_pin_at: pin ? w.now : null,
    status_pin_by: pin ? statusPinBy(w) : null,
  };
}

export function reconcileEpicReady(
  w: WriteContext,
  epicId: string,
  cause: { event_seq: number } | { reconcile_reason: 'startup' | 'periodic' },
  now: string,
  config: Config,
  options: { verifyReadyChildren?: boolean } = {},
) {
  const before = requireItem(w.db, epicId);
  const children = epicPlanningChildren(w.db, epicId);
  const result = applyTransitions(w, [epicId, ...children], cause, now, config);
  if (
    (before.status === 'planning' || options.verifyReadyChildren) &&
    requireItem(w.db, epicId).status === 'ready'
  ) {
    const left = children.filter((id) => requireItem(w.db, id).status === 'planning');
    if (left.length) {
      const reasons = left.map((id) => {
        const next = evaluate(w.db, id, now, { config }).next_action;
        return `${id}: ${next ?? 'check its Ready gates'}`;
      });
      throw new ToolError(
        'validation',
        `${epicId} cannot move to Ready while checked tickets remain in Planning: ${reasons.join('; ')}.`,
        { details: { tickets: left } },
      );
    }
  }
  return result;
}

/** Every owner route into Ready checks the same child gates before writing. */
export function assertEpicReadyChildren(
  w: WriteContext,
  epicId: string,
  options: { skipKnockOns?: boolean } = {},
): void {
  const held = heldEpicPlanningChild(w.db, epicId);
  if (held) throw new ToolError('validation', heldEpicPlanningChildAction(epicId, held));
  assertEpicTicketsEstimated(w.db, epicId);
  const children = epicPlanningChildren(w.db, epicId);
  for (const id of children) assertBugRegressionReady(w.db, id);
  if (!options.skipKnockOns)
    assertKnockOnsReady(
      w.db,
      children.map((id) => requireItem(w.db, id)),
    );
}

export function assertEngineOwnedStatusMove(
  w: WriteContext,
  itemId: string,
  to: Status,
  config: Config,
): void {
  const item = requireItem(w.db, itemId);
  // Preexisting Release tickets complete under their original gates (§4.7.8).
  if (
    w.actor.kind !== 'agent' ||
    item.type === 'Release' ||
    (item.type !== 'Epic' && !item.epic_id)
  )
    return;
  const move = `${item.status}->${to}` as Move;
  // A no-code Exploration may explicitly submit Done once the definition
  // already finds every delivery check satisfied. Code tickets retain engine
  // ownership of this move and their merged-PR/deploy gate.
  if (move === 'progress->done' && item.type === 'Exploration') {
    const facts = computeFacts(w.db, itemId, w.now, { config });
    if (
      facts.reached_review_env &&
      !facts.pr_merged &&
      evaluate(w.db, itemId, w.now, { config }).status === 'done'
    )
      return;
  }
  if (
    item.epic_id &&
    midflightTicketOf(w.db, item) &&
    (to === 'ready' || to === 'planning') &&
    engineWrites(config, 'build')
  ) {
    const workflow_state = evaluate(w.db, itemId, w.now, { config });
    throw new ToolError(
      'engine_owned',
      `The workflow engine owns ${itemId}'s move to ${to}. ${workflow_state.next_action ?? 'Read the current workflow state.'}.`.replace(
        /\.\.$/,
        '.',
      ),
      {
        details: { next_action: workflow_state.next_action, workflow_state },
      },
    );
  }
  const group: Group | null =
    item.type === 'Epic' && move === 'inbox->planning'
      ? 'planning'
      : to === 'ready'
        ? 'planning'
        : item.type !== 'Epic' && (to === 'progress' || to === 'review' || to === 'done')
          ? 'build'
          : to === 'progress' && item.status === 'ready'
            ? 'build'
            : to === 'review' || to === 'done' || (to === 'progress' && item.status === 'review')
              ? 'release'
              : null;
  if (!group || !engineWrites(config, group) || !ENGINE_OWNED.has(move)) return;
  const workflow_state = evaluate(w.db, itemId, w.now, { config });
  throw new ToolError(
    'engine_owned',
    `The workflow engine owns ${itemId}'s move to ${to}. ${workflow_state.next_action ?? 'Read the current workflow state.'}.`.replace(
      /\.\.$/,
      '.',
    ),
    { details: { next_action: workflow_state.next_action, workflow_state } },
  );
}

/** Reconcile a bounded set of items after the causal event in the caller's
 * BEGIN IMMEDIATE transaction. The epic must precede its Build tickets so the
 * ticket facts see the committed-in-transaction Ready status. */
export function applyTransitions(
  w: WriteContext,
  itemIds: readonly string[],
  cause:
    | {
        event_seq: number;
        release_reset?: boolean;
      }
    | { reconcile_reason: 'startup' | 'periodic' }
    | {
        manual: {
          id: string;
          to: Status;
          otherFields: Record<string, unknown>;
          overrideReason?: string;
          release_projection?: boolean;
        };
      },
  now: string,
  config?: Config,
): { moved: { id: string; from: Status; to: Status }[]; inverse?: InverseOp } {
  if ('manual' in cause) {
    const { id, to, otherFields, overrideReason, release_projection } = cause.manual;
    const item = requireItem(w.db, id);
    const from = item.status;
    if (overrideReason && w.actor.kind !== 'owner')
      throw new ToolError('forbidden', 'Only the owner may override the Bug regression gate.');
    const regression = bugRegressionOf(w.db, id);
    const approvedGap = acceptedNoTestGap(storedGaps(otherFields.known_gaps));
    const regressionOverride =
      to === 'ready' && !regression.ready && !approvedGap
        ? overrideReason
        : to === 'done' && !regression.done
          ? overrideReason
          : null;
    if (to === 'ready' && !release_projection && !regressionOverride && !approvedGap)
      assertBugRegressionReady(w.db, id);
    if (to === 'done' && !regressionOverride) assertBugRegressionDone(w.db, id);
    // DKT-365: a first Ready needs the estimate and keeps it as the baseline.
    const firstReady =
      to === 'ready' && !release_projection && (from === 'inbox' || from === 'planning');
    if (firstReady) assertEstimated(item);
    const closure =
      to === 'done' && from !== 'done'
        ? { closed_at: now, closed_by: w.actor.kind === 'owner' ? 'owner' : 'agent' }
        : from === 'done' && to !== 'done'
          ? { closed_at: null, closed_by: null }
          : {};
    const inverse = withWorkflowStatusWrite(w.db.sqlite, () =>
      w.update('items', id, {
        ...closure,
        ...(firstReady ? baselineFields(item) : {}),
        ...otherFields,
        status: to,
      }),
    );
    if (regressionOverride)
      w.event({
        type: 'item.regression_override',
        summary: `You overrode the Bug regression gate for ${id} at ${to}: ${regressionOverride}`,
        item_id: id,
        project_key: item.project_key,
        // The Done override remains a durable audit fact when its status move
        // is undone. Undo recognizes this event only alongside that move.
        data: {
          transition: to,
          reason: regressionOverride,
          ...(to === 'done' && w.actor.kind === 'owner' ? { undo_status_only: true } : {}),
        },
      });
    return { moved: [{ id, from, to }], inverse };
  }
  if (!config) throw new Error('Engine transition requires config');
  const moved: { id: string; from: Status; to: Status }[] = [];
  const registryCache: Parameters<typeof assertKnockOnsReady>[3] = new Map();
  for (const id of new Set(itemIds)) {
    let item = requireItem(w.db, id);
    if (item.type === 'Release') continue;
    if (item.status_pin && routinePlanningPin(w.db, item)) {
      const inverse = w.update('items', id, {
        status_pin: null,
        status_pin_at: null,
        status_pin_by: null,
      });
      w.event({
        type: 'item.updated',
        summary: `Workflow released the routine Planning pin on ${id}`,
        item_id: id,
        project_key: item.project_key,
        data: { fields: ['status_pin'], routine_planning: true },
        inverse: [inverse],
      });
      item = requireItem(w.db, id);
    }
    if (item.status_pin || item.status === 'canceled' || item.status === 'done') continue;
    const state = evaluate(w.db, id, now, {
      config,
      allow_release_reset:
        'release_reset' in cause &&
        cause.release_reset &&
        item.type === 'Epic' &&
        engineWrites(config, 'release'),
    });
    const to = state.status;
    const from = item.status;
    if (to === from) continue;
    // A legacy Planning cohort is not a request to return to Inbox (DKT-304).
    if (from === 'planning' && to === 'inbox') continue;
    if (cutoverBlocksTransition(w.db, id, from, to)) continue;
    const group: Group =
      item.epic_id && midflightTicketOf(w.db, item) && (to === 'ready' || to === 'planning')
        ? 'build'
        : (to === 'ready' && (from !== 'progress' || item.type === 'Epic')) || to === 'planning'
          ? 'planning'
          : item.type !== 'Epic'
            ? 'build'
            : to === 'progress' && from === 'ready'
              ? 'build'
              : 'release';
    if (!engineWrites(config, group)) continue;
    if (item.type === 'Bug' && to === 'ready' && !bugRegressionOf(w.db, id).ready) continue;
    if (item.type === 'Bug' && to === 'done' && !bugRegressionOf(w.db, id).done) continue;
    // recordExit already addressed run.finished_partly to the producer once
    // per exit sequence. Reconciliation must neither repeat it nor settle it.
    if (to === 'done' && item.type !== 'Epic' && openPartialExit(w.db, id)) continue;
    const firstReady = to === 'ready' && (from === 'inbox' || from === 'planning');
    // DKT-365: the epic's Ready refusal names these; a later one waits for its estimate.
    if (firstReady && estimateMissing(item)) continue;
    if (from === 'planning' && to === 'ready') {
      if (item.type === 'Epic') {
        if (heldEpicPlanningChild(w.db, id)) continue;
        assertEpicTicketKnockOnsReady(w.db, item.id, registryCache);
        assertEpicTicketsEstimated(w.db, item.id);
      } else assertKnockOnsReady(w.db, [item], 'ready', registryCache);
    }
    const inverse = withWorkflowStatusWrite(w.db.sqlite, () =>
      w.update('items', id, {
        status: to,
        ...(firstReady ? baselineFields(item) : {}),
        ...(to === 'done'
          ? { closed_at: now, closed_by: w.actor.kind === 'owner' ? 'owner' : 'agent' }
          : {}),
      }),
    );
    w.event({
      type: 'item.status_changed',
      summary: `Workflow moved ${id} from ${from} to ${to}`,
      item_id: id,
      project_key: item.project_key,
      data: {
        status: { old: from, new: to },
        engine: true,
        ...('event_seq' in cause ? { cause_event_seq: cause.event_seq } : {}),
        ...('reconcile_reason' in cause ? { reconcile_reason: cause.reconcile_reason } : {}),
      },
      inverse: [inverse],
    });
    if (to === 'done') onItemClosed(w, config, id, 'done');
    moved.push({ id, from, to });
  }
  return { moved };
}

/** Explicit owner moves and cancellation retain their caller's event and inverse. */
export function manualStatusMove(
  w: WriteContext,
  id: string,
  to: string,
  otherFields: Record<string, unknown> = {},
  overrideReason?: string,
): InverseOp {
  return applyTransitions(
    w,
    [id],
    { manual: { id, to: to as Status, otherFields, overrideReason } },
    w.now,
  ).inverse!;
}

/** A lead release temporarily projects Progress to Ready so the engine can
 * compute the post-release state. This projection is not a readiness request. */
export function releaseStatusProjection(
  w: WriteContext,
  id: string,
  otherFields: Record<string, unknown>,
): InverseOp {
  return applyTransitions(
    w,
    [id],
    { manual: { id, to: 'ready', otherFields, release_projection: true } },
    w.now,
  ).inverse!;
}

/** Apply an owner move and decide its pin against the resulting facts in the
 * same write transaction. This matters when the move also changes epic
 * membership or closes a run. */
export function ownerManualStatusMove(
  w: WriteContext,
  id: string,
  to: Status,
  config: Config,
  otherFields: Record<string, unknown> = {},
  group?: Group,
  overrideReason?: string,
): InverseOp[] {
  const before = requireItem(w.db, id);
  const from = before.status;
  if (before.type === 'Epic' && to === 'planning' && from !== 'inbox') {
    const inverse = resetPlanningApprovals(w, id);
    const moved = manualStatusMove(
      w,
      id,
      to,
      {
        ...otherFields,
        status_pin: null,
        status_pin_at: null,
        status_pin_by: null,
      },
      overrideReason,
    );
    return [...inverse, moved];
  }
  const moved = manualStatusMove(w, id, to, otherFields, overrideReason);
  if (from === 'inbox' && to === 'planning') return [moved];
  const pin = ownerStatusPinFields(w, id, to, config, group);
  const inverse = [moved];
  return pin ? [...inverse, w.update('items', id, pin)] : inverse;
}
