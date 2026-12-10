/**
 * The Overview metrics (owner decision 43; BUILD_SPEC §5.24). Every number on
 * the page is defined here, once, and the drill-down lists use the same sets,
 * so a number and the list behind it can't disagree.
 *
 * Read-only, and a fixed number of queries over the scope (SC-013): the items
 * and block state come from `scoped`, the agents from one query on active and
 * held lead runs.
 *
 * - **Completed:** items with a status transition into Done in the window.
 *   The event time is authoritative because workflow-driven transitions do not
 *   write `closed_at`. Each item counts once, at its latest Done event in the
 *   window, including a later-reopened item.
 * - **Agents working:** open tickets whose lead is current (live or reported,
 *   lease not expired), or held for their producer between workers. Counted
 *   per story, so child runs and handoffs never inflate it.
 * - **Agents waiting:** open tickets whose lead is parked on a named dependency
 *   that hasn't cleared. A park naming nothing, or ready to resume, isn't waiting.
 * - **In flight:** open tickets in In progress or Review.
 * - **Queued** and **Blocked** (decision 57): open tickets with an open
 *   blocker, by the one classification (`wait-kind.ts`; Work's *Queued* and
 *   *Blocked*). A Held ticket is neither.
 * - **Workload:** open tickets by status per epic; a Queued or Blocked ticket
 *   counts once, in that bucket.
 * - **Flow trends** (decision 48): finished, merged and parked, in `flow.ts`.
 */
import {
  OPEN_STATUSES,
  OVERVIEW_BUCKET_TICKETS,
  OVERVIEW_ITEMS_LIMIT,
  type OverviewItemRow,
  type OverviewItemsResponse,
  type OverviewMetric,
  type OverviewResponse,
  type OverviewWindow,
  type WaitingOn,
  type WorkloadBucket,
} from '@docket/shared';
import { compareIds } from './links.js';
import { bucketFrame, flowOf } from './flow.js';
import { actorName, displayRunState, ms, type ItemRow, type RunRow } from './model.js';
import { readyStates } from './next-work.js';
import { waitKindsOf, type WaitKinds } from './wait-kind.js';
import { parkInfo, parseJson } from './recovery-model.js';
import { ownerStepsAhead } from './owner-steps-ahead.js';
import type { Scoped } from './views.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const OVERVIEW_WINDOW_MS: Record<OverviewWindow, number> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
};

const isOpen = (status: string) => (OPEN_STATUSES as readonly string[]).includes(status);

/** A ticket the open-work metrics count: not an epic, not archived, still open. */
export const isOpenTicket = (i: ItemRow) =>
  i.type !== 'Epic' && i.archived_at === null && isOpen(i.status);

/** Distinct items entering Done in `(from, to]`, at their latest event in that window. */
export function completedIn(s: Scoped, fromMs: number, toMs: number): ItemRow[] {
  const rows = s.db.sqlite
    .prepare(
      `SELECT item_id, at FROM events
       WHERE type = 'item.status_changed'
         AND json_extract(data, '$.status.new') = 'done'
         AND at > ? AND at <= ?
       ORDER BY at DESC, seq DESC`,
    )
    .all(new Date(fromMs).toISOString(), new Date(toMs).toISOString()) as {
    item_id: string | null;
    at: string;
  }[];
  const done = new Map<string, ItemRow>();
  for (const row of rows) {
    if (!row.item_id || done.has(row.item_id)) continue;
    const item = s.items.get(row.item_id);
    if (item) done.set(row.item_id, { ...item, closed_at: row.at });
  }
  return [...done.values()];
}

// ---- Agents, per story ----

export type StoryActivity = { state: 'working' | 'waiting'; agent: string };

/** A parked lead's real dependency: something named that hasn't cleared. */
function waitsOnSomething(s: Scoped, run: RunRow): boolean {
  const w = parseJson<WaitingOn>(run.waiting_on) ?? {};
  const named = (w.items?.length ?? 0) > 0 || !!w.orchestrator || !!w.person || !!w.until;
  return named && !parkInfo(s.db, run, s.now, s.index).resume_ready;
}

const agentName = (run: RunRow) =>
  run.producer ?? actorName({ kind: 'agent', client: run.client, label: run.label });

/** What each open ticket's producer is doing now. One entry per story, however many runs. */
export function storyActivity(s: Scoped): Map<string, StoryActivity> {
  const now = ms(s.now);
  const out = new Map<string, StoryActivity>();
  const rows = s.db.sqlite
    .prepare(
      `SELECT * FROM runs WHERE is_lead = 1 AND state IN ('open', 'needs_input', 'parked')
       UNION ALL
       SELECT * FROM runs WHERE is_lead = 1 AND producer_hold_until IS NOT NULL
         AND state NOT IN ('open', 'needs_input', 'parked')`,
    )
    .all() as RunRow[];
  const active = new Set(
    rows.filter((r) => ['open', 'needs_input', 'parked'].includes(r.state)).map((r) => r.item_id),
  );
  for (const run of rows) {
    const item = s.items.get(run.item_id);
    if (!item || !isOpenTicket(item)) continue;
    if (run.state === 'parked') {
      if (waitsOnSomething(s, run)) {
        out.set(run.item_id, { state: 'waiting', agent: agentName(run) });
      }
    } else if (run.state === 'open') {
      const shown = displayRunState(run, s.windows, s.now);
      const leased = !run.lease_expires_at || ms(run.lease_expires_at) > now;
      if ((shown === 'live' || shown === 'reported') && leased) {
        out.set(run.item_id, { state: 'working', agent: agentName(run) });
      }
    } else if (
      run.state !== 'needs_input' &&
      !active.has(run.item_id) &&
      item.status === 'progress' &&
      run.producer &&
      run.producer_hold_until &&
      ms(run.producer_hold_until) > now
    ) {
      // Between workers: the story is still its producer's, and counts once.
      out.set(run.item_id, { state: 'working', agent: run.producer });
    }
  }
  return out;
}

/**
 * The one count of agents (decision 43): the sidebar badge and the Overview card
 * both read it from `GET /api/needs-you`. The badge is `working`; `waiting` isn't in it.
 */
export function agentsNow(s: Scoped): { working: number; waiting: number } {
  const out = { working: 0, waiting: 0 };
  for (const a of storyActivity(s).values()) out[a.state]++;
  return out;
}

// ---- Completed per hour or day ----

type CompletedBucket = OverviewResponse['completed']['buckets'][number];

/** Counts every ticket, and keeps only the first few: callers add them newest first. */
function addToBucket(bucket: CompletedBucket, item: ItemRow): void {
  bucket.count++;
  if (bucket.tickets.length < OVERVIEW_BUCKET_TICKETS) {
    bucket.tickets.push({ id: item.id, title: item.title });
  }
}

/**
 * The chart's buckets over `(from, to]`. They always sum to the number of `done`
 * rows, and each lists its newest tickets, so the response stays bounded however
 * many tickets closed.
 */
export function completedBuckets(
  done: readonly ItemRow[],
  window: OverviewWindow,
  fromMs: number,
  toMs: number,
  tz: string | null,
): CompletedBucket[] {
  const newestFirst = [...done].sort(
    (a, b) => ms(b.closed_at!) - ms(a.closed_at!) || compareIds(a.id, b.id),
  );
  const frame = bucketFrame(window, fromMs, toMs, tz);
  const buckets = frame.slots.map((slot): CompletedBucket => ({ ...slot, count: 0, tickets: [] }));
  for (const i of newestFirst) addToBucket(buckets[frame.indexOf(i.closed_at!)]!, i);
  return buckets;
}

// ---- The response ----

function workloadOf(
  s: Scoped,
  open: readonly ItemRow[],
  kinds: WaitKinds,
): OverviewResponse['workload'] {
  const groups = new Map<string | null, OverviewResponse['workload'][number]>();
  for (const i of open) {
    const key = i.epic_id;
    let g = groups.get(key);
    if (!g) {
      const epic = key ? s.items.get(key) : undefined;
      g = {
        epic_id: key,
        title: epic?.title ?? null,
        project: epic?.project_key ?? null,
        total: 0,
        counts: { review: 0, progress: 0, ready: 0, queued: 0, blocked: 0, planning: 0, inbox: 0 },
      };
      groups.set(key, g);
    }
    const kind = kinds.kindOf(i.id);
    const bucket = (kind === 'queued' || kind === 'blocked' ? kind : i.status) as WorkloadBucket;
    if (bucket in g.counts) {
      g.counts[bucket]++;
      g.total++;
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.total - a.total ||
      Number(a.epic_id === null) - Number(b.epic_id === null) ||
      compareIds(a.epic_id ?? '', b.epic_id ?? ''),
  );
}

export function overviewOf(
  s: Scoped,
  window: OverviewWindow,
  extra: { tz: string | null; lastBackupAt: string | null; parkMaxMs: number },
): OverviewResponse {
  const toMs = ms(s.now);
  const span = OVERVIEW_WINDOW_MS[window];
  const fromMs = toMs - span;
  const priorMs = fromMs - span;
  const items = [...s.items.values()];
  const done = completedIn(s, fromMs, toMs);
  const open = items.filter(isOpenTicket);
  const progress = open.filter((i) => i.status === 'progress').length;
  const review = open.filter((i) => i.status === 'review').length;
  // Decision 48: the same split as Work's Startable and Waiting.
  const readyIds = open.filter((i) => i.status === 'ready').map((i) => i.id);
  const startable = [...readyStates(s.db, s.index, readyIds).values()].filter(
    (x) => x.startable,
  ).length;
  const kinds = waitKindsOf(s.db, s.now, s.index, extra);
  const waits = kinds.counts(open.map((i) => i.id));
  return {
    window,
    from: new Date(fromMs).toISOString(),
    to: s.now,
    prior_from: new Date(priorMs).toISOString(),
    completed: {
      count: done.length,
      prior: completedIn(s, priorMs, fromMs).length,
      granularity: window === '24h' ? 'hour' : 'day',
      buckets: completedBuckets(done, window, fromMs, toMs, extra.tz),
    },
    flow: flowOf(s, done, window, fromMs, toMs, extra.tz),
    in_flight: { count: progress + review, progress, review },
    queued: waits.queued,
    blocked: waits.blocked,
    ready: { startable, waiting: readyIds.length - startable },
    workload: workloadOf(s, open, kinds),
    last_backup_at: extra.lastBackupAt,
    owner_steps_ahead: ownerStepsAhead(s),
  };
}

// ---- The lists behind the numbers ----

const byPriority = (a: ItemRow, b: ItemRow) => a.priority - b.priority || compareIds(a.id, b.id);

export function overviewItemsOf(
  s: Scoped,
  metric: OverviewMetric,
  window: OverviewWindow,
  config: { parkMaxMs: number },
): OverviewItemsResponse {
  const toMs = ms(s.now);
  const items = [...s.items.values()];
  const activity = metric.startsWith('agents_') ? storyActivity(s) : null;
  let picked: ItemRow[];
  switch (metric) {
    case 'completed':
      picked = completedIn(s, toMs - OVERVIEW_WINDOW_MS[window], toMs).sort(
        (a, b) => ms(b.closed_at!) - ms(a.closed_at!) || compareIds(a.id, b.id),
      );
      break;
    case 'agents_working':
    case 'agents_waiting': {
      const state = metric === 'agents_working' ? 'working' : 'waiting';
      picked = items.filter((i) => activity!.get(i.id)?.state === state).sort(byPriority);
      break;
    }
    case 'in_flight':
      picked = items
        .filter((i) => isOpenTicket(i) && (i.status === 'progress' || i.status === 'review'))
        .sort(byPriority);
      break;
    case 'no_epic':
      picked = items.filter((i) => isOpenTicket(i) && i.epic_id === null).sort(byPriority);
      break;
  }
  const kinds = waitKindsOf(s.db, s.now, s.index, config);
  const rows: OverviewItemRow[] = picked.slice(0, OVERVIEW_ITEMS_LIMIT).map((i) => ({
    id: i.id,
    title: i.title,
    type: i.type,
    status: i.status,
    blocked: isOpen(i.status) && s.index.state(i.id).blocked,
    wait: kinds.kindOf(i.id),
    project: i.project_key,
    epic_id: i.epic_id,
    epic_title: i.epic_id ? (s.items.get(i.epic_id)?.title ?? null) : null,
    closed_at: metric === 'completed' ? i.closed_at : null,
    agent: activity?.get(i.id)?.agent ?? null,
  }));
  return { metric, window, count: picked.length, rows };
}
