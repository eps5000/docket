/**
 * DKT-687: the owner's Stop. The record is `dispatches.stopped_by_owner_at`, written in the
 * stop's own transaction; the heartbeat, /state, /end, supervision and the planner read it.
 * Only a later message's wake, or the owner's Start of a run with no open dispatch, clears it.
 */
import { ToolError } from '@docket/shared';
import type { Db } from '../db/client.js';
import type { WriteContext } from './write.js';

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

/** DKT-738: the saved branch of a run that the owner's Start wakes. */
export function resumedBranch(db: Db, runId: string): string | null {
  try {
    const saved = JSON.parse(
      (db.sqlite.prepare('SELECT workspace FROM runs WHERE id = ?').pluck().get(runId) as
        string | null) ?? 'null',
    ) as { branch?: unknown } | null;
    return typeof saved?.branch === 'string' && saved.branch.trim() ? saved.branch : null;
  } catch {
    return null;
  }
}

/**
 * DKT-738: at /session the worker of the owner's Start takes over the run that the stop parked,
 * on its own new session, so no saved credential is needed on its machine. A wake of the run's
 * own dispatch changes nothing here.
 */
export function resumeOwnerStart(
  w: WriteContext,
  dispatch: { id: string; run_id: string | null },
  input: { mcp_session_id?: string | null },
  live?: (session: string) => { stream_open: boolean } | null | undefined,
): void {
  const run = w.db.sqlite
    .prepare('SELECT id,is_lead,state,orchestrator FROM runs WHERE id = ?')
    .get(dispatch.run_id) as
    { id: string; is_lead: number; state: string; orchestrator: string | null } | undefined;
  if (!run?.is_lead || !input.mcp_session_id) return;
  let orchestrator: Record<string, unknown> = {};
  try {
    orchestrator = (JSON.parse(run.orchestrator ?? '{}') as Record<string, unknown>) ?? {};
  } catch {
    // A damaged record is replaced by this worker's own.
  }
  if (orchestrator.dispatch_id === dispatch.id) return;
  if (!['open', 'needs_input', 'parked'].includes(run.state))
    throw new ToolError('conflict', `Run ${run.id} has ended, so its worker can't start.`);
  if (live && !live(input.mcp_session_id)?.stream_open)
    throw new ToolError('conflict', 'The worker needs its own open Docket session.');
  w.update('runs', run.id, {
    session_id: input.mcp_session_id,
    orchestrator: JSON.stringify({
      ...orchestrator,
      name: 'docket',
      dispatch_id: dispatch.id,
      session_id: input.mcp_session_id,
    }),
  });
}
