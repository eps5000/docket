import { RELEASE_DIRECT_CLEAR, ToolError } from '@docket/shared';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import type { ItemRow } from '../model.js';
import { assertEpicTriaged } from '../midflight.js';
import { releaseGates, releaseGatesError } from '../release.js';
import { matches } from './engine.js';
import { computeFacts } from './facts.js';

/** Preserve the named refusal for direct requests, while the definition owns
 * the decision. The old gate list supplies details only when a fact fails. */
export function assertDefinitionReleaseClear(
  db: Db,
  config: Config,
  item: Pick<ItemRow, 'id' | 'epic_id' | 'type'>,
  now: string,
  to: 'review' | 'done',
): void {
  const facts = computeFacts(db, item.id, now, { config });
  if (
    matches(RELEASE_DIRECT_CLEAR, facts) &&
    (to === 'done' || facts.all_build_tickets_done) &&
    (to === 'review' || facts.release_checklist_complete)
  )
    return;
  // Preserve the established triage refusal, including ticket types, while
  // the definition remains the authority for whether Done is allowed.
  if (to === 'done' && item.type === 'Epic') assertEpicTriaged(db, item);
  const failed = releaseGates(db, config, item, undefined, to);
  if (failed.length) throw releaseGatesError(item, failed, to);
  throw new ToolError(
    'release_gates',
    `${item.id} cannot move to ${to === 'review' ? 'Review' : 'Done'} yet: release facts in the workflow definition are incomplete.`,
  );
}
