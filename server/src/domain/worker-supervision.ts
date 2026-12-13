/** DKT-413: one deterministic supervision pass over stored runner observations. */
import type { Config } from '../config.js';
import { releaseLostWorkerLead } from './runs.js';
import type { WriteContext } from './write.js';

const LOST_GRACE_MS = 2 * 60_000;
const STALL_MS = 30 * 60_000;

type Worker = {
  id: string;
  project_key: string;
  item_id: string;
  run_id: string | null;
  state: string;
  process_state: string | null;
  state_observed_at: string | null;
  last_output_at: string | null;
  last_write_at: string | null;
  created_at: string;
  activity_started_at: string | null;
  restarts: number;
  run_state: string | null;
  run_last_signal_at: string | null;
  run_last_signal_kind: string | null;
};

const age = (now: string, then: string | null) =>
  then === null ? -1 : Date.parse(now) - Date.parse(then);

export function superviseWorkers(
  w: WriteContext,
  config: Config,
): {
  lost: string[];
  stalled: string[];
} {
  const rows = w.db.sqlite
    .prepare(
      `SELECT d.id,d.project_key,d.item_id,d.run_id,d.state,d.process_state,d.state_observed_at,
              d.last_output_at,d.last_write_at,d.created_at,d.restarts,
              (SELECT MIN(s.started_at) FROM worker_sessions s WHERE s.dispatch_id = d.id)
                AS activity_started_at,
              r.state AS run_state,r.last_signal_at AS run_last_signal_at,
              r.last_signal_kind AS run_last_signal_kind
       FROM dispatches d LEFT JOIN runs r ON r.id = d.run_id
       WHERE d.state IN ('starting','working','waiting','parked','stalled','ending')`,
    )
    .all() as Worker[];
  const lost: string[] = [];
  const stalled: string[] = [];
  for (const worker of rows) {
    if (
      (worker.process_state === 'exited' || worker.process_state === 'unreachable') &&
      age(w.now, worker.state_observed_at) >= LOST_GRACE_MS
    ) {
      // Park deliberately closes a worker process without releasing its run.
      if (worker.state === 'parked' || worker.run_state === 'parked') continue;
      // A later Docket signal is live evidence. The runner must resolve its
      // old dead observation before any release can follow.
      if (worker.run_last_signal_at && worker.run_last_signal_at >= worker.state_observed_at!)
        continue;
      if (worker.run_state && !['open', 'needs_input'].includes(worker.run_state)) continue;
      const evidence = `${worker.process_state} reported at ${worker.state_observed_at}; no later live worker signal for 2 minutes`;
      if (worker.run_id) {
        const item = w.db.sqlite
          .prepare('SELECT id,project_key,status FROM items WHERE id = ?')
          .get(worker.item_id) as { id: string; project_key: string; status: string } | undefined;
        if (!item || !releaseLostWorkerLead(w, item, worker.run_id, evidence, config)) continue;
      }
      w.update('dispatches', worker.id, {
        state: 'lost',
        reason: evidence,
        end_reason: evidence,
        ended_at: w.now,
        lease_until: w.now,
      });
      w.event({
        type: 'worker.updated',
        summary: `Worker lost on ${worker.item_id}: ${evidence}`,
        item_id: worker.item_id,
        project_key: worker.project_key,
        objects: [{ kind: 'dispatch', id: worker.id }],
        data: { dispatch: { id: worker.id, state: 'lost', restarts: worker.restarts } },
      });
      if (worker.restarts >= 2 || !worker.run_id)
        w.event({
          type: 'run.wait_flagged',
          summary: worker.run_id
            ? `Worker restart limit reached for ${worker.item_id}; producer action needed`
            : `Lost worker on ${worker.item_id} has no verified branch; producer action needed`,
          item_id: worker.item_id,
          project_key: worker.project_key,
          data: {
            kind: worker.run_id ? 'worker_restart_exhausted' : 'worker_branch_unverified',
            dispatch_id: worker.id,
          },
        });
      lost.push(worker.id);
      continue;
    }
    if (worker.state !== 'working' && worker.state !== 'stalled') continue;
    if (worker.process_state !== 'alive') continue;
    const lastActivity = Math.max(
      Date.parse(worker.activity_started_at ?? worker.created_at),
      worker.last_output_at ? Date.parse(worker.last_output_at) : 0,
      worker.last_write_at ? Date.parse(worker.last_write_at) : 0,
      worker.run_last_signal_kind === 'report' && worker.run_last_signal_at
        ? Date.parse(worker.run_last_signal_at)
        : 0,
    );
    if (worker.state === 'working' && Date.parse(w.now) - lastActivity >= STALL_MS) {
      w.update('dispatches', worker.id, {
        state: 'stalled',
        reason: 'No output or Docket write for 30 minutes',
      });
      w.event({
        type: 'worker.updated',
        summary: `Worker stalled on ${worker.item_id}: no output or Docket write for 30 minutes`,
        item_id: worker.item_id,
        project_key: worker.project_key,
        objects: [{ kind: 'dispatch', id: worker.id }],
        data: { dispatch: { id: worker.id, state: 'stalled' }, wake_reason: 'worker_stalled' },
      });
      stalled.push(worker.id);
    } else if (worker.state === 'stalled' && Date.parse(w.now) - lastActivity < STALL_MS) {
      w.update('dispatches', worker.id, { state: 'working', reason: 'Worker resumed activity' });
      w.event({
        type: 'worker.updated',
        summary: `Worker resumed activity on ${worker.item_id}`,
        item_id: worker.item_id,
        project_key: worker.project_key,
        objects: [{ kind: 'dispatch', id: worker.id }],
        data: { dispatch: { id: worker.id, state: 'working' } },
      });
    }
  }
  return { lost, stalled };
}
