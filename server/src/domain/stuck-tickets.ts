/**
 * DKT-711: the Ready tickets that Docket won't start again by itself, as the planner says it.
 *
 * Nothing here decides "stuck": the dispatcher's own plan does. A ticket is stuck exactly when
 * the plan gives it one of the waits that Agents > Workers > Waiting to start shows as
 * "Docket won't start it again" (`STUCK`). So a paused or held project, an epic hold or a
 * project that Orca runs raise nothing, as on that page.
 */
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { STUCK, dispatchState, planDispatch } from './dispatcher.js';

/** Only a Ready ticket with an ended or lost worker of Docket's can be stuck: skip the plan otherwise. */
const CANDIDATE_SQL = `SELECT 1 FROM dispatches d JOIN items i ON i.id = d.item_id
  JOIN worker_settings w ON w.project_key = d.project_key AND w.started_by = 'docket'
  WHERE d.requested_by = 'docket' AND d.state IN ('ended','lost') AND i.status = 'ready' LIMIT 1`;

const SINCE_SQL = `SELECT MAX(coalesce(ended_at, created_at)) AS at FROM dispatches
  WHERE item_id = ? AND requested_by = 'docket' AND state IN ('ended','lost')`;

export interface StuckTicket {
  /** What happened, in the Workers page's words: "Three starts failed". */
  what: string;
  /** When its last worker ended: the stop came with it. */
  since: string;
}

export function stuckTickets(db: Db, config: Config, now: string): Map<string, StuckTicket> {
  const out = new Map<string, StuckTicket>();
  if (!db.sqlite.prepare(CANDIDATE_SQL).get()) return out;
  const since = db.sqlite.prepare(SINCE_SQL);
  for (const wait of planDispatch(dispatchState(db, config, now)).waits) {
    const what = STUCK[wait.reason];
    if (!what || wait.role !== 'implementer') continue;
    const at = (since.get(wait.item_id) as { at: string | null }).at;
    out.set(wait.item_id, { what, since: at ?? now });
  }
  return out;
}
