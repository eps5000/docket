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
import {
  FAILED_START_WAIT,
  NON_READY_LOSS_SQL,
  STUCK,
  dispatchState,
  planDispatch,
} from './dispatcher.js';
import { verifiedWorkerWorkspace } from './worker-supervision.js';

/** Only a Ready ticket with an ended or lost worker of Docket's can be stuck: skip the plan otherwise. */
const CANDIDATE_SQL = `SELECT 1 FROM dispatches d JOIN items i ON i.id = d.item_id
  JOIN worker_settings w ON w.project_key = d.project_key AND w.started_by = 'docket'
  WHERE d.requested_by = 'docket' AND d.state IN ('ended','lost') AND i.status = 'ready' LIMIT 1`;

const SINCE_SQL = `SELECT coalesce(ended_at, created_at) AS at, end_reason FROM dispatches
  WHERE item_id = ? AND requested_by = 'docket' AND state IN ('ended','lost')
  ORDER BY coalesce(ended_at, created_at) DESC, rowid DESC LIMIT 1`;

export interface StuckTicket {
  /** What happened, in the Workers page's words: "Three starts failed". */
  what: string;
  /** When its last worker ended: the stop came with it. */
  since: string;
  /** After three failed starts, what the last one said (masked when the runner reported it). */
  said: string | null;
}

/** A Docket worker lost on a ticket in progress or Review: the planner won't restart it. */
export interface LostWorker {
  dispatch_id: string;
  item_id: string;
  run_id: string | null;
  branch: string | null;
  since: string;
}

/** DKT-711: what the planner won't start, and the losses it won't restart (its own query). */
export interface WorkerStops {
  ready: ReadonlyMap<string, StuckTicket>;
  notReady: readonly LostWorker[];
}

export function workerStops(db: Db, config: Config, now: string): WorkerStops {
  const rows = db.sqlite
    .prepare(
      `SELECT l.id,l.item_id,l.run_id,l.workspace,coalesce(x.ended_at,x.created_at) AS since
       FROM (${NON_READY_LOSS_SQL}) l JOIN dispatches x ON x.id=l.id ORDER BY since,l.id`,
    )
    .all() as {
    id: string;
    item_id: string;
    run_id: string | null;
    workspace: string | null;
    since: string;
  }[];
  return {
    ready: stuckTickets(db, config, now),
    notReady: rows.map((r) => ({
      dispatch_id: r.id,
      item_id: r.item_id,
      run_id: r.run_id,
      branch: verifiedWorkerWorkspace(r.workspace)?.branch ?? null,
      since: r.since,
    })),
  };
}

function stuckTickets(db: Db, config: Config, now: string): Map<string, StuckTicket> {
  const out = new Map<string, StuckTicket>();
  if (!db.sqlite.prepare(CANDIDATE_SQL).get()) return out;
  const since = db.sqlite.prepare(SINCE_SQL);
  for (const wait of planDispatch(dispatchState(db, config, now)).waits) {
    const what = STUCK[wait.reason];
    if (!what) continue;
    const last = since.get(wait.item_id) as { at: string; end_reason: string | null } | undefined;
    const said = wait.reason === FAILED_START_WAIT ? (last?.end_reason ?? null) : null;
    out.set(wait.item_id, { what, since: last?.at ?? now, said });
  }
  return out;
}
