/**
 * DKT-687: the owner's Stop. The record is `dispatches.stopped_by_owner_at`, written in the
 * stop's own transaction; the heartbeat, /state, /end, supervision and the planner read it.
 * Only a later message's wake clears it (the owner's Start is DKT-738).
 */
import type { Db } from '../db/client.js';

export const OWNER_STOPPED = 'Stopped by the owner';
/** What a stopped ticket waits for, and who acts. */
export const OWNER_STOP_WAITS =
  "Stopped by the owner: Docket doesn't start it again until you start it, or move it to Planning and back to Ready";
export const OWNER_STOP_NOTE =
  'The owner stopped this worker: Docket recorded the call and the run stays parked. A message from the owner or the producer wakes it.';

/** Whether the owner's stop holds this run: its agent can't resume it or give the ticket up. */
export function ownerStopped(db: Db, runId: string): boolean {
  return !!db.sqlite
    .prepare(
      `SELECT 1 FROM dispatches WHERE run_id = ? AND stopped_by_owner_at IS NOT NULL
       AND state <> 'lost' LIMIT 1`,
    )
    .get(runId);
}
