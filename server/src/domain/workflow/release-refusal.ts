import { RELEASE_DIRECT_CLEAR, ToolError } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import type { ItemRow } from '../model.js';
import { assertEpicTriaged } from '../midflight.js';
import { releaseGates, releaseGatesError } from '../release.js';
import { evaluate, matches } from './engine.js';
import { computeFacts } from './facts.js';

/** Preserve the named refusal for direct requests, while the definition owns
 * the decision. The old gate list supplies details only when a fact fails. */
export function assertDefinitionReleaseClear(
  db: Db,
  config: Config,
  item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  now: string,
  to: 'review' | 'done',
  allowPendingStepOverride = false,
): void {
  const facts = computeFacts(db, item.id, now, { config });
  const pending =
    to === 'done' && item.type === 'Epic' && !allowPendingStepOverride
      ? (evaluate(db, item.id, now, { config }).pending_steps ?? [])
      : [];
  const pendingText = pending
    .map((step) => `${step.label} — ${step.satisfied_by.replace(/\.$/, '')}`)
    .join('; ');
  const clear =
    matches(RELEASE_DIRECT_CLEAR, facts) &&
    (to === 'done' || facts.all_build_tickets_done) &&
    (to === 'review' || facts.release_checklist_complete);
  if (clear) {
    if (pending.length > 0)
      throw new ToolError('release_gates', `${item.id} cannot move to Done yet: ${pendingText}.`, {
        details: { pending_steps: pending },
      });
    return;
  }
  // Preserve the established triage refusal, including ticket types, while
  // the definition remains the authority for whether Done is allowed.
  if (to === 'done' && item.type === 'Epic') assertEpicTriaged(db, item);
  if (to === 'done' && item.type === 'Epic') {
    const state = evaluate(db, item.id, now, { config });
    if (state.substatus === 'release_checks' && state.next_action?.includes('check "'))
      throw new ToolError(
        'release_gates',
        `${item.id} cannot move to Done yet: ${state.next_action}`,
        {
          details: { reason: 'release_check', next_owner: state.next_owner },
        },
      );
  }
  const failed = releaseGates(db, config, item, undefined, to);
  if (failed.length) {
    const refusal = releaseGatesError(item, failed, to);
    if (pending.length > 0)
      throw new ToolError(refusal.code, `${refusal.message} Waiting for: ${pendingText}.`, {
        details: { ...refusal.details, pending_steps: pending },
      });
    throw refusal;
  }
  throw new ToolError(
    'release_gates',
    `${item.id} cannot move to ${to === 'review' ? 'Review' : 'Done'} yet: release facts in the workflow definition are incomplete.`,
  );
}
