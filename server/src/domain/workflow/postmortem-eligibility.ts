import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { evaluate } from './engine.js';

/** Use the evaluated epic state for postmortem custody and reconciliation. */
export function postmortemEligibility(db: Db, epicId: string, now: string, config: Config) {
  const state = evaluate(db, epicId, now, { config });
  const pending =
    state.substatus === 'postmortem_pending' && !state.flags.disagrees && !state.flags.pinned;
  return {
    producerPending: pending,
    agentClosed: state.phase === 'closed' || state.flags.disagrees,
    reconcileAfterWrite: pending,
  };
}

export type PostmortemEligibility = ReturnType<typeof postmortemEligibility>;
