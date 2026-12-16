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

interface ClosedItem {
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

function endLeftover(w: WriteContext, run: RunRow, item: ClosedItem): void {
  const done = item.status === 'done';
  const endReason = done ? 'finished' : 'canceled';
  w.update('runs', run.id, {
    state: done ? 'finished' : 'interrupted',
    end_reason: endReason,
    // The ticket closed; the worker didn't finish. Its exit report stays as it was.
    summary: `Ended: ${closedWords(item)}; Docket ended its run`,
  });
  w.event({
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
 * The run's own `finish_run` after its ticket closed and the run ended (or its lease
 * ran out before the sweep got to it): accepted as a no-op with a warning. A live lead
 * on a closed ticket, or a run on an open ticket, finishes or is refused as before.
 */
export function finishOnClosedTicket(
  w: WriteContext,
  run: RunRow,
): { run_state: 'finished' | 'interrupted' | 'failed'; warnings: string[] } | null {
  if (run.is_lead !== 1) return null;
  const item = closedTicket(w, run.item_id);
  if (!item) return null;
  if (isRunOpen(run.state) && !leaseExpired(run, w.now)) return null;
  if (isRunOpen(run.state)) endLeftover(w, run, item);
  const ended = getRun(w.db, run.id)!;
  return {
    run_state: ended.state as 'finished' | 'interrupted' | 'failed',
    warnings: [`Run ${run.id} had already ended: ${closedWords(item)}; nothing more was recorded.`],
  };
}
