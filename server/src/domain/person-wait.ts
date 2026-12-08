import { type NeedsYouResponse } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { planningStepsOf } from './epic-planning.js';
import { planningApprovalFacts, usesLegacyPlanningBridge } from './workflow/planning-approval.js';

type Actions = NonNullable<NeedsYouResponse['owner_actions']>;
type Handled = NonNullable<NeedsYouResponse['handled_by_others']>;

/** A person wait is justified by the exact actions Needs You routes for its item or epic. */
export function ownerActionForWait(
  actions: Actions | undefined,
  itemId: string,
  epicId: string | null,
): boolean {
  return (actions ?? []).some(
    (action) => action.item_id === itemId || (epicId !== null && action.item_id === epicId),
  );
}

/** Tell a parked producer what to do next using the already computed planning facts. */
export function personWaitNextStep(
  db: Db,
  item: { id: string; type: string; status: string; epic_id: string | null },
  handled: Handled | undefined,
  config?: Config,
): string {
  const epicId = item.type === 'Epic' ? item.id : item.epic_id;
  if (epicId) {
    const epic = db.sqlite
      .prepare('SELECT id, status FROM items WHERE id = ? AND type = ?')
      .get(epicId, 'Epic') as { id: string; status: string } | undefined;
    if (epic && ['inbox', 'planning'].includes(epic.status)) {
      const approval = planningApprovalFacts(db, epic.id);
      const legacyBridge = !approval.has_rows && usesLegacyPlanningBridge(db, epic.id);
      const steps = planningStepsOf(
        db,
        epic,
        approval,
        legacyBridge,
        !legacyBridge || !!config?.engineWrites.includes('planning'),
      );
      const incomplete = steps.find((step) => step.state !== 'done');
      if (incomplete)
        return `Finish ${epic.id} ${incomplete.title.toLowerCase()}: ${incomplete.reason ?? incomplete.evidence}.`;
    }
  }
  const routed = handled?.find(
    (row) => row.item_id === item.id || (epicId !== null && row.item_id === epicId),
  );
  if (routed) return routed.next_step;
  return `Continue ${item.id} agent work, or ask a current owner question with choices or submit a current personal-review packet before parking on a person.`;
}
