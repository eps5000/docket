/**
 * Whether an existing permission can be relied on now (DKT-654; plan §8). The
 * rule lives here, not in `rules.ts`, so `owner-grants.ts` can ask it without
 * importing `rules.ts`, which imports the answer path that imports it.
 * `rules.holdsPermission` and `grantHeld` share this rule.
 */
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { holding, openOfForm } from './state.js';

/** Why an existing permission can't be relied on now. */
export const PERMISSION_HELD =
  'An earlier owner question or answer is unresolved. Wait for the owner to answer an open question or for the eligible agent to read an unread answer before acting on this grant.';

/**
 * An open question or an unread answer keeps an existing permission from being
 * relied on. Only a question that holds the
 * item now does (`holding`: needed, discussed, or one that waits for this ticket
 * and became needed), and a permission question, also one that can wait.
 */
export function permissionHeld(r: ReadContext, itemId: string): boolean {
  if (holding(r, itemId).some((h) => h.state !== 'waiting')) return true;
  if (openOfForm(r, itemId, 'permission')) return true;
  const unread = r.db.sqlite
    .prepare(
      'SELECT id FROM questions WHERE item_id = ? AND withdrawn_at IS NULL AND answered_at IS NOT NULL AND read_by_agent_at IS NULL LIMIT 1',
    )
    .get(itemId) as { id: string } | undefined;
  return unread !== undefined;
}

/**
 * `permissionHeld` for a grant's use (`reserveGrant`). Without
 * services (a direct call), the stricter rule of the switch off.
 */
export function grantHeld(
  r: ReadContext,
  _deps: Pick<ServiceDeps, 'services'> | undefined,
  itemId: string,
): boolean {
  return permissionHeld(r, itemId);
}
