/**
 * DKT-738: the owner's Start. One planner decides it, the pass's own, with the ticket as its only
 * candidate: only the owner's stop and, after a confirm that Settings allow, the caps are lifted.
 * See docs/decisions/DKT-738.md for each state.
 */
import { ToolError, type ItemType } from '@docket/shared';
import type { Config } from '../config.js';
import type { WriteContext } from './write.js';
import {
  dispatchState,
  ensureThisPc,
  lostDispatches,
  lostKey,
  planDispatch,
  queueWorker,
  storeBrief,
  type DispatchPlan,
  type DispatchState,
} from './dispatcher.js';
import { dispatchesService } from './dispatches.js';
import { composeWorkerBrief } from './worker-briefs.js';
import { OWNER_STOPPED, ownerStopped } from './owner-stop.js';

const SLOT = 'Waiting for a free slot';
export const OWNER_STARTED = 'Started by the owner';
export const OWNER_STARTED_PAST = 'Started by the owner past the limits';
export const OWNER_WAKE_TEXT = 'The owner started you again; carry on with your ticket.';

type Item = {
  id: string;
  project_key: string;
  epic_id: string | null;
  title: string;
  type: ItemType;
  status: string;
  priority: number;
  created_at: string;
  archived_at: string | null;
};
type Ticket = DispatchState['tickets'][number];
const refuse = (message: string, details?: Record<string, unknown>): never => {
  throw new ToolError('conflict', message, details ? { details } : {});
};

export function ownerStart(w: WriteContext, config: Config, itemId: string, overCap = false) {
  const db = w.db.sqlite;
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(itemId) as Item | undefined;
  if (!item) throw new ToolError('not_found', `No item ${itemId}.`);
  const notReady = `${itemId} can't start: only a Ready ticket, or one whose run your Stop parked, starts from here.`;
  const open = db
    .prepare(
      `SELECT id,machine_id,agent,state,stopped_by_owner_at FROM dispatches WHERE item_id = ?
       AND role = 'implementer' AND state NOT IN ('ended','lost') ORDER BY rowid DESC LIMIT 1`,
    )
    .get(itemId) as
    | {
        id: string;
        machine_id: string;
        agent: string;
        state: string;
        stopped_by_owner_at: string | null;
      }
    | undefined;
  if (open) {
    if (!open.stopped_by_owner_at)
      refuse(`${itemId} already has a worker. Send it a message instead.`);
    // Its runner hasn't carried the stop out yet: a message now would reach a worker going away.
    if (open.state !== 'parked')
      refuse(
        `${itemId}'s worker is still stopping. If the runner stops reporting, Docket will finish the stop automatically. Try Start again once the stop finishes.`,
      );
    // A message after the stop: the heartbeat that wakes it lifts the stop in its own write.
    dispatchesService.ownerMessage(w, open.id, OWNER_WAKE_TEXT);
    return answer(open.id, item, open, 'Wakes with your message', false);
  }
  if (item.type === 'Epic' || item.archived_at) refuse(notReady);
  ensureThisPc(w);
  const state = dispatchState(w.db, config, w.now);
  let ticket: Ticket | undefined;
  let resume: { run_id: string; restarts: number; machine: string } | null = null;
  if (item.status === 'progress') {
    const run = db
      .prepare(
        "SELECT id,parked_reason FROM runs WHERE item_id = ? AND is_lead = 1 AND state = 'parked' ORDER BY created_at DESC LIMIT 1",
      )
      .get(itemId) as { id: string; parked_reason: string | null } | undefined;
    // Still the stop's own park: a resumed start that failed before its agent's first call.
    if (!run || !(ownerStopped(w.db, run.id) || run.parked_reason === OWNER_STOPPED))
      refuse(
        `${itemId} is in progress with its own worker; only a run your Stop parked starts again from here.`,
      );
    const tries = db
      .prepare(
        "SELECT machine_id,restarts,state = 'ended' AND end_outcome = 'failed' AS failed FROM dispatches WHERE run_id = ? AND requested_by = 'docket' ORDER BY rowid DESC",
      )
      .all(run!.id) as { machine_id: string | null; restarts: number; failed: number }[];
    const release = `Release ${itemId}'s lead claim, then start it from Waiting to start.`;
    const last = tries[0];
    if (!last)
      refuse(`Docket didn't start ${itemId}'s run, so it can't start it again. ${release}`);
    const machine = state.machines.find((m) => m.id === last!.machine_id);
    if (!machine) refuse(`The machine ${itemId}'s run was on is gone. ${release}`);
    if (machine!.state === 'not_working')
      refuse(
        `${machine!.name} isn't working, and ${itemId}'s run is on it. Start it again once ${machine!.name} works.`,
      );
    resume = { run_id: run!.id, restarts: last!.restarts, machine: machine!.id };
    // Failed resumes count as failed starts: after three in a row the owner releases the claim,
    // which tells its producer.
    const failed = tries.findIndex((t) => !t.failed);
    ticket = {
      id: item.id,
      project: item.project_key,
      epic: item.epic_id,
      title: item.title,
      role: 'implementer',
      priority: item.priority,
      unlocks: 0,
      created_at: item.created_at,
      parts: (
        db
          .prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?')
          .pluck()
          .all(itemId) as string[]
      ).filter(Boolean),
      machine_ids: [machine!.id],
      blocked_reason:
        (failed < 0 ? tries.length : failed) >= 3
          ? `Three tries to start ${itemId}'s run failed. Release ${itemId}'s lead claim; its producer is then told.`
          : undefined,
    };
  } else if (item.status === 'ready') {
    ticket = state.tickets.find((t) => t.id === itemId);
  }
  if (!ticket) return refuse(notReady);
  const plan = (pastCaps: boolean) =>
    planDispatch({ ...state, tickets: [ticket] }, { overCap: pastCaps });
  let chosen: DispatchPlan['starts'][number] | undefined = plan(false).starts[0];
  let past = false;
  if (!chosen) {
    const beyond = plan(true);
    const reason = beyond.waits[0]?.reason ?? notReady;
    if (!beyond.starts[0]) {
      const pinned = resume && state.machines.find((m) => m.id === resume.machine);
      refuse(
        pinned && reason === SLOT
          ? `${pinned.name} has no free slot, and ${itemId}'s run is on it. Start it again when a slot is free.`
          : reason,
      );
    }
    const own = db
      .prepare('SELECT own_starts FROM worker_settings WHERE project_key = ?')
      .pluck()
      .get(item.project_key);
    if (own === 'within_caps')
      refuse(
        `${SLOT}. Your Settings keep your own starts within the limits; change that in Settings, Workers.`,
      );
    if (!overCap) refuse(SLOT, { over_cap: true });
    chosen = beyond.starts[0];
    past = true;
  }
  const start = { ...chosen!, reason: past ? OWNER_STARTED_PAST : OWNER_STARTED };
  const summary = `The owner started a worker on ${itemId}`;
  if (!resume) {
    const history = lostDispatches(w.db).get(lostKey(itemId, 'implementer'));
    return answer(queueWorker(w, config, start, history, summary), item, start, start.reason, past);
  }
  const id = queueWorker(w, config, start, undefined, summary);
  const brief = storeBrief(
    w,
    config,
    id,
    itemId,
    item.project_key,
    resumeBrief(item, resume.run_id, db),
    'Resume',
  );
  w.update('dispatches', id, {
    run_id: resume.run_id,
    restarts: resume.restarts,
    brief_document_version_id: brief,
  });
  // The stop is lifted with the start that wakes the run, in this write: its agent may go on.
  for (const stopped of db
    .prepare('SELECT id FROM dispatches WHERE run_id = ? AND stopped_by_owner_at IS NOT NULL')
    .pluck()
    .all(resume.run_id) as string[])
    w.update('dispatches', stopped, { stopped_by_owner_at: null });
  return answer(id, item, start, start.reason, past);
}

function answer(
  id: string,
  item: Item,
  row: { machine_id: string | null; agent: string | null },
  reason: string,
  over_cap: boolean,
) {
  return {
    dispatch_id: id,
    item_id: item.id,
    role: 'implementer' as const,
    machine_id: row.machine_id,
    agent: row.agent,
    reason,
    over_cap,
  };
}

function resumeBrief(item: Item, runId: string, db: WriteContext['db']['sqlite']): string {
  const saved = JSON.parse(
    (db.prepare('SELECT workspace FROM runs WHERE id = ?').pluck().get(runId) as string | null) ??
      '{}',
  ) as { path?: string; branch?: string; base_ref?: string };
  const brief = composeWorkerBrief({
    role: 'implementer',
    item: { id: item.id, title: item.title, type: item.type },
    workspace: {
      path: saved.path ?? '',
      branch: saved.branch ?? '',
      base_ref: saved.base_ref ?? 'origin/main',
    },
    agent_label: `${item.id.toLowerCase()}-implementer`,
  });
  return `${brief}\nResume: The owner stopped run ${runId} and started it again. It is yours: call heartbeat { run_id: '${runId}' } first, then get_context, and pass that run_id on every Docket call. Don't call claim_lead.\n`;
}
