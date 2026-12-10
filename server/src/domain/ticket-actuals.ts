/**
 * DKT-367 (epic DKT-359; BUILD_SPEC §5.70): a ticket's actuals per phase,
 * computed on read from what Docket already records. Read-only: nothing here
 * writes, so closed tickets get their actuals from history (FR-012).
 *
 * `loadTicketFacts` reads the sources; `computeTicketActuals` is pure, so the
 * seeded histories in the tests pin every rule. Unknown is never zero: a
 * missing source or a negative span is `unknown` with its reason.
 */
import {
  BANDED_PHASES,
  BIGGER_THAN_INTENDED,
  RELEASE_DEPLOY_STATES,
  accuracyBand,
  type ActualCount,
  type EstimateHours,
  type PhaseActual,
  type TicketActuals,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { activityForAttempt, type DeliveryEvent } from './delivery-metrics.js';
import { hoursOf } from './estimate.js';
import { pricedUsageOf, usageSetting } from './usage.js';

export interface PrFact {
  opened_at: string;
  merged_at: string | null;
  /** Still open on GitHub (neither merged nor closed). */
  open: boolean;
  /** Null: an older collector sent no changed lines or queue facts (DKT-366 rule). */
  additions: number | null;
  deletions: number | null;
  queue: { kind: 'entered' | 'left'; at: string }[];
  /** PR-head SHAs of collected CI attempts with when each ran, or null when none were collected. */
  ci_heads: { sha: string; at: string }[] | null;
}

export interface TicketFacts {
  item_id: string;
  status: string;
  /** Status changes in order. */
  statuses: { at: string; status: string }[];
  /** Lead runs, by when they were claimed. */
  leads: { run_id: string; at: string }[];
  /** run.parked, run.resumed, run.ended and run.activity_declared events, in order. */
  run_events: DeliveryEvent[];
  /** The ticket's primary PRs with GitHub facts. */
  prs: PrFact[];
  /** PR artifacts agents linked (with or without GitHub facts). */
  pr_links: number;
  /** Pushed commits reported with report_commit. */
  pushes: { sha: string; at: string }[];
  deploys: { at: string; state: string | null }[];
  /** The baseline estimate, or the current one when it never reached Ready with one. */
  estimate: EstimateHours | null;
  usage: { enabled: boolean; turns: number; usd: number | null; unpriced_tokens: number };
}

const HOUR = 3_600_000;
const t = (iso: string) => Date.parse(iso);
const minIso = (xs: readonly string[]) =>
  xs.length ? xs.reduce((a, b) => (t(b) < t(a) ? b : a)) : null;
const maxIso = (xs: readonly string[]) =>
  xs.length ? xs.reduce((a, b) => (t(b) > t(a) ? b : a)) : null;

const SKEW = 'clock skew: it ends before it starts';

function phase(
  state: PhaseActual['state'],
  start: string | null,
  end: string | null,
  reason: string | null = null,
  hours: number | null = null,
): PhaseActual {
  return { state, start, end, hours, reason, band: null };
}

/** A phase between two known times, or running to `now` when `end` is null and the ticket is open. */
function between(
  start: string,
  end: string | null,
  now: string,
  open: boolean,
  closedReason: string,
  skewReason = SKEW,
): PhaseActual {
  if (end === null) {
    if (!open) return phase('unknown', start, null, closedReason);
    const so_far = t(now) - t(start);
    return so_far < 0
      ? phase('unknown', start, null, skewReason)
      : phase('running', start, null, null, so_far / HOUR);
  }
  const ms = t(end) - t(start);
  if (!Number.isFinite(ms)) return phase('unknown', start, end, 'unreadable time');
  return ms < 0
    ? phase('unknown', start, end, skewReason)
    : phase('done', start, end, null, ms / HOUR);
}

/** Lead-run park time, each park until it resumed or ended (or `to`), clipped to [from, to]. */
function parkedMs(facts: TicketFacts, from: number, to: number): number {
  const leads = new Set(facts.leads.map((l) => l.run_id));
  const open = new Map<string, number>();
  let ms = 0;
  const add = (a: number, b: number) => {
    const lo = Math.max(a, from),
      hi = Math.min(b, to);
    if (hi > lo) ms += hi - lo;
  };
  for (const e of facts.run_events) {
    const data = (typeof e.data === 'string' ? JSON.parse(e.data) : (e.data ?? {})) as {
      run_id?: string;
    };
    const run = data.run_id;
    if (!run || !leads.has(run)) continue;
    if (e.type === 'run.parked') {
      if (!open.has(run)) open.set(run, t(e.at));
    } else if (e.type === 'run.resumed' || e.type === 'run.ended') {
      const since = open.get(run);
      if (since !== undefined) add(since, t(e.at));
      open.delete(run);
    }
  }
  for (const since of open.values()) add(since, to);
  return ms;
}

export function computeTicketActuals(facts: TicketFacts, now: string): TicketActuals {
  const ended = facts.status === 'done' ? 'done' : facts.status === 'canceled' ? 'canceled' : null;
  const open = ended === null;
  const lastOf = (status: string) =>
    maxIso(facts.statuses.filter((s) => s.status === status).map((s) => s.at));
  const readyAt = minIso(facts.statuses.filter((s) => s.status === 'ready').map((s) => s.at));
  const doneAt = ended === 'done' ? lastOf('done') : null;
  const canceledAt = ended === 'canceled' ? lastOf('canceled') : null;
  const claimAt = minIso(facts.leads.map((l) => l.at));
  const closedWord = ended === 'canceled' ? 'canceled' : 'closed';

  // ---- PR facts ----
  const prs = facts.prs;
  const firstOpened = minIso(prs.map((p) => p.opened_at));
  const merged = prs.filter((p) => p.merged_at !== null);
  // While the ticket and one of its primary PRs are open, review or land is still running.
  const lastMerge =
    open && prs.some((p) => p.open) ? null : maxIso(merged.map((p) => p.merged_at!));
  const entriesOf = (p: PrFact) => p.queue.filter((q) => q.kind === 'entered').map((q) => q.at);
  const entries = prs.flatMap(entriesOf);
  const firstEntered = minIso(entries);
  // DKT-366 rule, judged on the merged PRs when there are any: a closed draft doesn't count.
  const queueFactsMissing = (merged.length ? merged : prs).some((p) => p.additions === null);
  const noPrReason = facts.pr_links > 0 ? 'no GitHub facts for the linked PR' : 'no PR linked';

  // ---- wait: Ready to first lead claim ----
  let wait: PhaseActual;
  if (!readyAt)
    wait = claimAt
      ? phase('unknown', null, claimAt, 'claimed without moving to Ready')
      : open
        ? phase('not_started', null, null)
        : phase('unknown', null, null, 'never moved to Ready');
  else
    wait = between(
      readyAt,
      claimAt,
      now,
      open,
      `never claimed before it was ${closedWord}`,
      'claimed before Ready',
    );

  // ---- build: first lead claim to first PR opened ----
  let build: PhaseActual;
  if (!claimAt)
    build = open ? phase('not_started', null, null) : phase('unknown', null, null, 'never claimed');
  else if (!firstOpened && facts.pr_links > 0) build = phase('unknown', claimAt, null, noPrReason);
  else build = between(claimAt, firstOpened, now, open, noPrReason);

  // ---- review and land ----
  let review: PhaseActual;
  let land: PhaseActual;
  let reviewEnd: string | null = null; // where review rounds stop counting
  let roundsReason: string | null = null;
  if (!firstOpened) {
    const why = facts.pr_links > 0 ? noPrReason : open ? null : noPrReason;
    review = why ? phase('unknown', null, null, why) : phase('not_started', null, null);
    land = why ? phase('unknown', null, null, why) : phase('not_started', null, null);
  } else if (firstEntered) {
    review = between(firstOpened, firstEntered, now, open, 'unreachable');
    reviewEnd = firstEntered;
    land = between(firstEntered, lastMerge, now, open, `no merged PR before it was ${closedWord}`);
  } else if (queueFactsMissing) {
    // DKT-366 rule: an older collector sent no queue facts.
    if (lastMerge || !open) {
      review = phase('unknown', firstOpened, null, 'queue facts unavailable');
      land = phase('unknown', null, lastMerge, 'queue facts unavailable');
      reviewEnd = lastMerge;
      roundsReason = lastMerge ? 'counted to merge: queue facts unavailable' : null;
    } else {
      review = between(firstOpened, null, now, open, 'unreachable');
      land = phase('not_started', null, null);
    }
  } else {
    // No queue entry with queue facts collected: review runs to the merge.
    review = between(firstOpened, lastMerge, now, open, `no merged PR before it was ${closedWord}`);
    reviewEnd = lastMerge;
    land = lastMerge
      ? phase('skipped', lastMerge, lastMerge, 'no merge queue')
      : open
        ? phase('not_started', null, null)
        : phase('unknown', null, null, `no merged PR before it was ${closedWord}`);
  }

  // ---- release: last merge to the first passed or verified deploy after it, else Done ----
  let release: PhaseActual;
  if (!lastMerge) {
    release =
      open || firstOpened === null
        ? open
          ? phase('not_started', null, null)
          : phase('unknown', null, null, firstOpened ? 'no merged PR' : noPrReason)
        : phase('unknown', null, null, 'no merged PR');
  } else {
    const deployAt = minIso(
      facts.deploys
        .filter(
          (d) =>
            (RELEASE_DEPLOY_STATES as readonly string[]).includes((d.state ?? '').toLowerCase()) &&
            t(d.at) >= t(lastMerge),
        )
        .map((d) => d.at),
    );
    if (deployAt) release = between(lastMerge, deployAt, now, open, 'unreachable');
    else if (doneAt) {
      release = between(lastMerge, doneAt, now, open, 'unreachable');
      if (release.state === 'done') release.reason = 'deploy time unknown: ended at Done';
    } else release = between(lastMerge, null, now, open, `${closedWord} before a deploy`);
  }

  // ---- total: first lead claim to Done ----
  let total: PhaseActual;
  if (!claimAt)
    total = open ? phase('not_started', null, null) : phase('unknown', null, null, 'never claimed');
  else if (ended === 'canceled')
    total = phase('unknown', claimAt, canceledAt, 'canceled before Done');
  else if (ended === 'done' && !doneAt) total = phase('unknown', claimAt, null, 'no Done event');
  else total = between(claimAt, doneAt, now, open, 'unreachable');

  // ---- bands against the baseline estimate ----
  const est = facts.estimate;
  const phases = { wait, build, review, land, release, total };
  for (const key of BANDED_PHASES) {
    const p = phases[key];
    if (!est) p.band = 'not_estimated';
    else if (p.state === 'done') p.band = accuracyBand(p.hours!, est[key]);
  }
  const estTotal = est ? est.build + est.review + est.land : null;
  const estimatedPhases = [build, review, land];
  const settled = estimatedPhases.every((p) => p.state === 'done' || p.state === 'skipped');
  const actualEstimated = estimatedPhases.reduce((sum, p) => sum + (p.hours ?? 0), 0);
  if (!est) total.band = 'not_estimated';
  else if (settled) total.band = accuracyBand(actualEstimated, estTotal);

  // ---- counts ----
  const review_rounds = roundsOf(
    facts,
    firstOpened,
    reviewEnd,
    open,
    now,
    roundsReason,
    noPrReason,
    review,
  );
  const dequeues: ActualCount = !firstOpened
    ? { value: null, reason: open && facts.pr_links === 0 ? 'no PR yet' : noPrReason }
    : entries.length
      ? { value: prs.reduce((n, p) => n + Math.max(0, entriesOf(p).length - 1), 0), reason: null }
      : queueFactsMissing
        ? { value: null, reason: 'queue facts unavailable' }
        : { value: 0, reason: null };
  const changed_lines: ActualCount = !merged.length
    ? { value: null, reason: open ? 'not merged yet' : firstOpened ? 'no merged PR' : noPrReason }
    : merged.some((p) => p.additions === null || p.deletions === null)
      ? { value: null, reason: 'changed lines not collected' }
      : { value: merged.reduce((s, p) => s + p.additions! + p.deletions!, 0), reason: null };

  // ---- parked and declared waits, from the first claim to the end ----
  const spanEnd = doneAt ?? canceledAt ?? now;
  const from = claimAt ? t(claimAt) : NaN;
  const to = t(spanEnd);
  const spanOk = Number.isFinite(from) && to > from;
  const parked_hours = spanOk ? parkedMs(facts, from, to) / HOUR : 0;
  const declared_wait_hours = spanOk
    ? activityForAttempt(facts.item_id, from, to, facts.run_events, 0).declared_wait_ms / HOUR
    : 0;

  // ---- cost: the ticket's own turns, which include its child runs' ----
  const u = facts.usage;
  const cost = !u.enabled
    ? { usd: null, reason: 'usage collection is off', unpriced_tokens: 0 }
    : u.turns === 0
      ? { usd: null, reason: 'no usage recorded', unpriced_tokens: 0 }
      : u.usd === null
        ? { usd: null, reason: 'unpriced model', unpriced_tokens: u.unpriced_tokens }
        : { usd: u.usd, reason: null, unpriced_tokens: u.unpriced_tokens };

  // ---- bigger than intended ----
  const reasons: TicketActuals['bigger_than_intended']['reasons'] = [];
  const known = estimatedPhases.filter(
    (p) => p.state === 'done' || p.state === 'running' || p.state === 'skipped',
  );
  const knownHours = known.reduce((s, p) => s + (p.hours ?? 0), 0);
  if (estTotal !== null && knownHours > BIGGER_THAN_INTENDED.estimate_ratio * estTotal)
    reasons.push('over_twice_estimate');
  if ((changed_lines.value ?? 0) > BIGGER_THAN_INTENDED.changed_lines)
    reasons.push('over_size_rule');

  // ---- source state ----
  const reached = Object.values(phases).filter((p) => p.state !== 'not_started');
  const unknown = reached.filter((p) => p.state === 'unknown').length;
  const countsUnknown =
    !open && [review_rounds, dequeues, changed_lines].some((c) => c.value === null);
  const source =
    reached.length > 0 && unknown === reached.length
      ? 'unavailable'
      : unknown > 0 || countsUnknown || review_rounds.reason !== null || cost.usd === null
        ? 'partial'
        : 'available';

  return {
    source,
    ended,
    phases,
    review_rounds,
    dequeues,
    changed_lines,
    parked_hours,
    declared_wait_hours,
    cost,
    bigger_than_intended: { flag: reasons.length > 0, reasons },
  };
}

function roundsOf(
  facts: TicketFacts,
  firstOpened: string | null,
  reviewEnd: string | null,
  open: boolean,
  now: string,
  note: string | null,
  noPrReason: string,
  review: PhaseActual,
): ActualCount {
  if (!firstOpened)
    return { value: null, reason: open && facts.pr_links === 0 ? 'no PR yet' : noPrReason };
  const end = reviewEnd ?? (review.state === 'running' ? now : null);
  if (!end) return { value: null, reason: review.reason ?? 'review end unknown' };
  if (facts.pushes.length) {
    const heads = new Set(
      facts.pushes
        .filter((p) => t(p.at) > t(firstOpened) && t(p.at) < t(end))
        .map((p) => p.sha.toLowerCase()),
    );
    return { value: heads.size + 1, reason: note };
  }
  if (facts.prs.some((p) => p.ci_heads)) {
    const heads = facts.prs.flatMap((p) => p.ci_heads ?? []).filter((h) => t(h.at) < t(end));
    return {
      value: Math.max(1, new Set(heads.map((h) => h.sha.toLowerCase())).size),
      reason: note ?? 'from CI heads: no push reports',
    };
  }
  return { value: null, reason: 'no push reports or CI attempts' };
}

// ---- Loading ----

interface PrRow {
  id: string;
  opened_at: string;
  merged_at: string | null;
  state: string;
  additions: number | null;
  deletions: number | null;
}

/** Every source the engine reads for one ticket; a handful of indexed queries. */
export function loadTicketFacts(db: Db, itemId: string): TicketFacts {
  const sql = db.sqlite;
  const item = sql
    .prepare('SELECT id, status, estimate, estimate_baseline FROM items WHERE id = ?')
    .get(itemId) as
    | { id: string; status: string; estimate: string | null; estimate_baseline: string | null }
    | undefined;
  if (!item) throw new Error(`no item ${itemId}`);
  const statuses = (
    sql
      .prepare(
        `SELECT at, json_extract(data, '$.status.new') AS status FROM events
         WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq`,
      )
      .all(itemId) as { at: string; status: string | null }[]
  ).filter((s): s is { at: string; status: string } => typeof s.status === 'string');
  const leads = sql
    .prepare(
      'SELECT id AS run_id, created_at AS at FROM runs WHERE item_id = ? AND is_lead = 1 ORDER BY created_at',
    )
    .all(itemId) as { run_id: string; at: string }[];
  const run_events = sql
    .prepare(
      `SELECT seq, item_id, at, type, data FROM events WHERE item_id = ?
         AND type IN ('run.parked', 'run.resumed', 'run.ended', 'run.activity_declared') ORDER BY seq`,
    )
    .all(itemId) as DeliveryEvent[];
  const prRows = sql
    .prepare(
      `SELECT p.id, p.opened_at, p.merged_at, p.state, p.additions, p.deletions
       FROM github_prs p JOIN github_pr_links l ON l.pr_id = p.id
       WHERE l.item_id = ? AND l.kind = 'primary'`,
    )
    .all(itemId) as PrRow[];
  const queueRows = prRows.length
    ? (sql
        .prepare(
          `SELECT pr_id, kind, at FROM github_pr_queue_events
           WHERE pr_id IN (SELECT value FROM json_each(?)) ORDER BY at`,
        )
        .all(JSON.stringify(prRows.map((p) => p.id))) as {
        pr_id: string;
        kind: 'entered' | 'left';
        at: string;
      }[])
    : [];
  const pushes = (
    sql
      .prepare(
        `SELECT json_extract(data, '$.sha') AS sha, at FROM events
         WHERE item_id = ? AND type = 'commit.reported' AND json_extract(data, '$.pushed') = 1
         ORDER BY seq`,
      )
      .all(itemId) as { sha: string | null; at: string }[]
  ).filter((p): p is { sha: string; at: string } => typeof p.sha === 'string');
  const ciHeads = (prId: string): PrFact['ci_heads'] => {
    if (pushes.length) return null; // only the fallback reads CI attempts
    const row = sql
      .prepare(`SELECT json_extract(detail, ?) AS snap FROM sync_sources WHERE name = 'github'`)
      .get(`$.delivery_ci_by_pr."${prId.toLowerCase().replace(/"/g, '')}"`) as
      { snap: string | null } | undefined;
    if (!row?.snap) return null;
    try {
      type Attempt = {
        phase?: string;
        head_sha?: string;
        created_at?: string;
        observed_at?: string;
      };
      const heads = ((JSON.parse(row.snap) as { attempts?: Attempt[] }).attempts ?? [])
        .filter((a) => a.phase === 'pr_head' && typeof a.head_sha === 'string')
        .map((a) => ({ sha: a.head_sha!, at: a.created_at ?? a.observed_at ?? '' }))
        .filter((h) => Number.isFinite(t(h.at)));
      return heads.length ? heads : null;
    } catch {
      return null;
    }
  };
  const prs: PrFact[] = prRows.map((p) => ({
    opened_at: p.opened_at,
    merged_at: p.state === 'merged' ? p.merged_at : null,
    open: p.state === 'open',
    additions: p.additions,
    deletions: p.deletions,
    queue: queueRows.filter((q) => q.pr_id === p.id).map((q) => ({ kind: q.kind, at: q.at })),
    ci_heads: ciHeads(p.id),
  }));
  const pr_links = (
    sql
      .prepare("SELECT count(*) AS n FROM artifacts WHERE item_id = ? AND kind = 'pr'")
      .get(itemId) as { n: number }
  ).n;
  const deploys = sql
    .prepare(
      "SELECT created_at AS at, state FROM artifacts WHERE item_id = ? AND kind = 'deploy' ORDER BY created_at",
    )
    .all(itemId) as { at: string; state: string | null }[];
  // Cost: the ticket's own turns (its child runs' turns carry its id), as usage.item prices them.
  const enabled = usageSetting(db).enabled;
  const usage = enabled
    ? { enabled, ...pricedUsageOf(db, [itemId]) }
    : { enabled, turns: 0, usd: null, unpriced_tokens: 0 };
  return {
    item_id: itemId,
    status: item.status,
    statuses,
    leads,
    run_events,
    prs,
    pr_links,
    pushes,
    deploys,
    estimate: hoursOf(item.estimate_baseline) ?? hoursOf(item.estimate),
    usage,
  };
}

/** The item read's actuals (non-epic tickets). */
export function ticketActuals(db: Db, itemId: string, now: string): TicketActuals {
  return computeTicketActuals(loadTicketFacts(db, itemId), now);
}
