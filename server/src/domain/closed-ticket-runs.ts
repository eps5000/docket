/**
 * DKT-783: a Done or Canceled ticket's leftover lead runs end on their own, so a
 * missed `finish_run` can't hold one of its epic's run slots or show as live or
 * parked. They end when the ticket closes (`onItemClosed`), or at the sweeper's
 * `closed` phase for tickets that closed before. An Epic's lead (its producer) is
 * left alone. No new end reason: Done stores `finished`, Canceled `interrupted` as
 * `canceled`; the `run.ended` event's `reason: 'ticket_closed'` records why.
 */
import {
  actorName,
  getRun,
  isRunOpen,
  leaseExpired,
  OPEN_STORED_SQL,
  type RunRow,
} from './model.js';
import { endChildrenForParent } from './run-children.js';
import type { WriteContext } from './write.js';

export interface ClosedItem {
  id: string;
  project_key: string;
  type: string;
  status: string;
}

function closedTicket(w: WriteContext, itemId: string): ClosedItem | null {
  const item = w.db.sqlite
    .prepare('SELECT id, project_key, type, status FROM items WHERE id = ?')
    .get(itemId) as ClosedItem | undefined;
  return item && item.type !== 'Epic' && (item.status === 'done' || item.status === 'canceled')
    ? item
    : null;
}

const closedWords = (item: ClosedItem) =>
  item.status === 'done' ? `${item.id} is done` : `${item.id} was canceled`;

const originalSummary = (item: ClosedItem) => `Ended: ${closedWords(item)}; Docket ended its run`;

/** The line a run ended by its ticket's close shows until its own finish_run says more. */
export const closedTicketSummary = (item: ClosedItem) =>
  item.status === 'done'
    ? `Docket ended the run because ${item.id} is done. Worker must call finish_run.`
    : originalSummary(item);

function endLeftover(w: WriteContext, run: RunRow, item: ClosedItem): number {
  const done = item.status === 'done';
  const endReason = done ? 'finished' : 'canceled';
  w.update('runs', run.id, {
    state: done ? 'finished' : 'interrupted',
    end_reason: endReason,
    // The ticket closed; the worker didn't finish. Its exit report stays as it was.
    summary: closedTicketSummary(item),
  });
  const seq = w.event({
    type: 'run.ended',
    summary: `Lead run of ${actorName({ kind: 'agent', client: run.client, label: run.label })} ended: ${closedWords(item)}`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      run_id: run.id,
      end_reason: endReason,
      reason: 'ticket_closed',
      item_status: item.status,
      is_lead: true,
      from: run.state,
    },
    objects: [{ kind: 'run', id: run.id }],
  });
  endChildrenForParent(w, run.id);
  return seq;
}

/** On close: every lead run of the ticket still stored open, waiting for input or parked. */
export function endClosedTicketRuns(w: WriteContext, itemId: string): string[] {
  const item = closedTicket(w, itemId);
  if (!item) return [];
  const runs = w.db.sqlite
    .prepare(
      `SELECT * FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ${OPEN_STORED_SQL}
       ORDER BY created_at, id`,
    )
    .all(item.id) as RunRow[];
  for (const run of runs) endLeftover(w, run, item);
  return runs.map((run) => run.id);
}

/**
 * The sweeper's `closed` phase: its candidates. The states are written out (not
 * `OPEN_STORED_SQL`): this constant is built while model.ts may still be loading.
 */
export const CLOSED_TICKET_RUNS_SQL = `SELECT r.id FROM runs r JOIN items i ON i.id = r.item_id
  WHERE r.is_lead = 1 AND r.state IN ('open', 'needs_input', 'parked')
    AND i.status IN ('done', 'canceled') AND i.type != 'Epic'`;

/** The sweeper's `closed` phase, for one run: checked again inside its own write. */
export function endClosedTicketRun(w: WriteContext, runId: string): string[] {
  const run = getRun(w.db, runId);
  if (!run || run.is_lead !== 1 || !isRunOpen(run.state)) return [];
  const item = closedTicket(w, run.item_id);
  if (!item) return [];
  endLeftover(w, run, item);
  return [run.id];
}

/**
 * The run's own `finish_run` after its ticket closed ended it, which is the usual order
 * for a ticket the engine closes (review fix 1): the run Docket ended as `ticket_closed`,
 * or one still stored open whose lease ran out before the sweep reached it, which ends as
 * closed now. Returns the closed ticket and the `run.ended` event's seq. A live lead, a
 * parked one, and a run that ended for any other reason get today's answer (null).
 */
export function closedTicketEnd(
  w: WriteContext,
  run: RunRow,
): { item: ClosedItem; seq: number } | null {
  if (run.is_lead !== 1) return null;
  const item = closedTicket(w, run.item_id);
  if (!item) return null;
  if (isRunOpen(run.state))
    return leaseExpired(run, w.now) ? { item, seq: endLeftover(w, run, item) } : null;
  const ended = w.db.sqlite
    .prepare(
      `SELECT seq FROM events WHERE item_id = ? AND type = 'run.ended'
         AND json_extract(data, '$.run_id') = ? AND json_extract(data, '$.reason') = 'ticket_closed'
       ORDER BY seq DESC LIMIT 1`,
    )
    .get(item.id, run.id) as { seq: number } | undefined;
  if (!ended) return null;
  // finish_run recognizes the pending report by its exact summary. Upgrade
  // the old placeholder in this transaction so a pre-DKT-559 finish still lands.
  if (item.status === 'done' && run.summary === originalSummary(item)) {
    w.update('runs', run.id, { summary: closedTicketSummary(item) });
  }
  return { item, seq: ended.seq };
}
