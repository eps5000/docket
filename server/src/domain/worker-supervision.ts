/** DKT-413: one deterministic supervision pass over stored runner observations. */
import type { Config } from '../config.js';
import { settleBoxStart } from './provider-health.js';
import {
  isRequested,
  stoppedAtLimit,
  INVESTIGATOR_LIMIT,
  claimedRunSql,
  endRequestedRun,
  restartRequestedRun,
} from './requested-workers.js';
import { releaseLostWorkerLead } from './runs.js';
import type { WriteContext } from './write.js';
import { OWNER_STOPPED } from './owner-stop.js';

export const LOST_GRACE_MS = 2 * 60_000;
// Three 120 s creates can each need three 120 s partial deletes, followed by
// thirty 15 s reach probes and setup. Bound a live start beyond that window.
const START_GRACE_MS = 40 * 60_000;
const STALL_MS = 30 * 60_000;

type Worker = {
  id: string;
  project_key: string;
  item_id: string;
  role: string;
  agent: string | null;
  requested_by: string;
  run_id: string | null;
  state: string;
  turn_state: string | null;
  process_state: string | null;
  state_observed_at: string | null;
  end_outcome: string | null;
  end_reason: string | null;
  last_output_at: string | null;
  last_write_at: string | null;
  created_at: string;
  activity_started_at: string | null;
  restarts: number;
  machine_id: string | null;
  start_open: number;
  box_failures: number;
  stopped_by_owner_at: string | null;
  machine_kind: string | null;
  run_state: string | null;
  run_workspace: string | null;
  run_last_signal_at: string | null;
  run_last_signal_kind: string | null;
};

const age = (now: string, then: string | null) =>
  then === null ? -1 : Date.parse(now) - Date.parse(then);

export function verifiedWorkerWorkspace(value: string | null): {
  path: string;
  branch: string;
  base_ref?: string;
} | null {
  try {
    const saved = value ? (JSON.parse(value) as Record<string, unknown>) : null;
    if (!saved || typeof saved.path !== 'string' || !saved.path.trim()) return null;
    if (typeof saved.branch !== 'string' || !saved.branch.trim()) return null;
    return {
      path: saved.path,
      branch: saved.branch,
      ...(typeof saved.base_ref === 'string' ? { base_ref: saved.base_ref } : {}),
    };
  } catch {
    return null;
  }
}

export function superviseWorkers(
  w: WriteContext,
  config: Config,
): {
  lost: string[];
  stalled: string[];
} {
  const rows = w.db.sqlite
    .prepare(
      `SELECT d.id,d.project_key,d.item_id,d.role,d.agent,d.requested_by,d.run_id,d.state,d.turn_state,
              d.process_state,d.state_observed_at,d.end_outcome,d.end_reason,
              d.last_output_at,d.last_write_at,d.created_at,d.restarts,
              d.machine_id,d.start_open,d.box_failures,d.stopped_by_owner_at,
              (SELECT kind FROM worker_machines WHERE id = d.machine_id) AS machine_kind,
              (SELECT MAX(s.started_at) FROM worker_sessions s WHERE s.dispatch_id = d.id)
                AS activity_started_at,
              r.state AS run_state,r.workspace AS run_workspace,
              r.last_signal_at AS run_last_signal_at,
              r.last_signal_kind AS run_last_signal_kind
       FROM dispatches d LEFT JOIN runs r ON r.id = ${claimedRunSql('d')}
       WHERE d.state IN ('starting','working','waiting','parked','stalled','ending')`,
    )
    .all() as Worker[];
  const lost: string[] = [];
  const stalled: string[] = [];
  for (const worker of rows) {
    const requested = isRequested(worker);
    // The run may park after /end observed its still-open state. It retains its
    // lead, while the finished process must stop occupying a dispatch slot.
    if (worker.state === 'ending' && worker.end_outcome !== null && worker.run_state === 'parked') {
      w.update('dispatches', worker.id, {
        state: 'ended',
        ended_at: w.now,
        lease_until: w.now,
      });
      w.event({
        type: 'worker.updated',
        summary: `Worker ended on ${worker.item_id} after its run parked`,
        item_id: worker.item_id,
        project_key: worker.project_key,
        objects: [{ kind: 'dispatch', id: worker.id }],
        data: { dispatch: { id: worker.id, state: 'ended' } },
      });
      // The owner's stop keeps a requested run parked for a message to wake (DKT-687).
      if (requested && !worker.stopped_by_owner_at)
        endRequestedRun(w, worker, worker.end_reason ?? 'its worker ended');
      continue;
    }
    const terminalGraceAt =
      worker.end_outcome !== null &&
      worker.run_last_signal_at &&
      (!worker.state_observed_at || worker.run_last_signal_at > worker.state_observed_at)
        ? worker.run_last_signal_at
        : worker.state_observed_at;
    // DKT-730: until it reports the end, a box's runner settles a stopped agent itself (it starts
    // it again or ends it: finish tries, then keep or delete), and so does a runner that said it is
    // ending. Supervision waits for that end, within the bound of a box start. The owner's stop
    // keeps the grace it had before (DKT-725: a box that starts, or whose run is over).
    const runOver =
      !!worker.run_state && !['open', 'needs_input', 'parked'].includes(worker.run_state);
    const runnerSettles = worker.stopped_by_owner_at
      ? (worker.state === 'starting' || runOver) && worker.machine_kind === 'box'
      : worker.end_outcome === null && (worker.machine_kind === 'box' || worker.state === 'ending');
    if (
      (worker.process_state === 'exited' || worker.process_state === 'unreachable') &&
      age(w.now, terminalGraceAt) >= (runnerSettles ? START_GRACE_MS : LOST_GRACE_MS)
    ) {
      // Park deliberately closes a worker process without releasing its run.
      if (worker.state === 'parked' || worker.run_state === 'parked') continue;
      // DKT-687: the owner stopped it, so it isn't lost: it ends and nothing starts it again.
      const limited = stoppedAtLimit(w.db, worker);
      if (worker.stopped_by_owner_at || limited) {
        const reason = limited ? INVESTIGATOR_LIMIT : OWNER_STOPPED;
        w.update('dispatches', worker.id, {
          state: 'ended',
          reason,
          end_outcome: worker.end_outcome ?? 'interrupted',
          end_reason: worker.end_reason ?? OWNER_STOPPED,
          ended_at: w.now,
          lease_until: w.now,
          ...settleBoxStart(w, worker, 'other'),
        });
        w.event({
          type: 'worker.updated',
          summary: `Worker ended on ${worker.item_id}: ${reason}`,
          item_id: worker.item_id,
          project_key: worker.project_key,
          objects: [{ kind: 'dispatch', id: worker.id }],
          data: { dispatch: { id: worker.id, state: 'ended' } },
        });
        if (requested) endRequestedRun(w, worker, reason);
        continue;
      }
      // A later Docket signal is live evidence. The runner must resolve its
      // old dead observation before any release can follow.
      if (
        worker.end_outcome === null &&
        worker.run_state &&
        ['open', 'needs_input'].includes(worker.run_state) &&
        worker.run_last_signal_at &&
        worker.run_last_signal_at >= worker.state_observed_at!
      )
        continue;
      const evidence = `${requested && worker.end_reason ? `${worker.end_reason}; ` : ''}${worker.process_state} reported at ${worker.state_observed_at}; grace after latest evidence ${terminalGraceAt}`;
      // A requested worker never held the ticket's lead: only its own child run ends.
      const openRun = !!worker.run_state && ['open', 'needs_input'].includes(worker.run_state);
      // One that says it ended, or was interrupted, isn't lost, so it never starts again (DKT-686).
      const saidEnded = worker.end_outcome !== null && worker.end_outcome !== 'failed';
      // DKT-730: an implementer's end that its runner reported stays the end, never lost. Its
      // open lead is released, and `lead_released_at` makes the next start take over its branch.
      const runnerEnd =
        !requested && worker.end_outcome !== null ? (worker.end_reason ?? evidence) : null;
      let release = requested ? !saidEnded && (openRun || !worker.run_state) : !worker.run_id;
      if (worker.run_id && !requested) {
        const item = w.db.sqlite
          .prepare('SELECT id,project_key,status FROM items WHERE id = ?')
          .get(worker.item_id) as { id: string; project_key: string; status: string } | undefined;
        release =
          !!item &&
          openRun &&
          releaseLostWorkerLead(w, item, worker.run_id, runnerEnd ?? evidence, config);
      }
      const state = release && runnerEnd === null ? 'lost' : 'ended';
      const ended = runnerEnd ?? evidence;
      w.update('dispatches', worker.id, {
        state,
        reason: ended,
        end_reason: ended,
        ...(runnerEnd !== null && release && worker.run_id ? { lead_released_at: w.now } : {}),
        ended_at: w.now,
        lease_until: w.now,
      });
      w.event({
        type: 'worker.updated',
        summary: `Worker ${state} on ${worker.item_id}: ${ended}`,
        item_id: worker.item_id,
        project_key: worker.project_key,
        objects: [{ kind: 'dispatch', id: worker.id }],
        data: { dispatch: { id: worker.id, state, restarts: worker.restarts } },
      });
      if (requested) {
        // The lost dispatch is closed first: a ticket has one open worker for each role.
        const again =
          release && worker.requested_by === 'producer'
            ? restartRequestedRun(w, config, worker)
            : null;
        endRequestedRun(w, worker, evidence, { restartedRunId: again });
      }
      if (state === 'lost') lost.push(worker.id);
      continue;
    }
    if (worker.state !== 'working' && worker.state !== 'stalled') continue;
    if (worker.process_state !== 'alive' || worker.stopped_by_owner_at) continue;
    const lastActivity = Math.max(
      Date.parse(worker.activity_started_at ?? worker.created_at),
      worker.last_output_at ? Date.parse(worker.last_output_at) : 0,
      worker.last_write_at ? Date.parse(worker.last_write_at) : 0,
      worker.run_last_signal_kind === 'report' && worker.run_last_signal_at
        ? Date.parse(worker.run_last_signal_at)
        : 0,
    );
    const workingSince =
      worker.state === 'working' && worker.state_observed_at
        ? Date.parse(worker.state_observed_at)
        : 0;
    if (
      worker.state === 'working' &&
      Date.parse(w.now) - Math.max(lastActivity, workingSince) >= STALL_MS
    ) {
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
    } else if (
      worker.state === 'stalled' &&
      worker.turn_state !== 'idle' &&
      Date.parse(w.now) - lastActivity < STALL_MS
    ) {
      w.update('dispatches', worker.id, {
        state: 'working',
        reason: 'Worker resumed activity',
        ...settleBoxStart(w, worker, 'worked'),
      });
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
