/** DKT-370: read-only trends over DKT-367's per-ticket actuals. */
import {
  TREND_RULE,
  ToolError,
  type EstimateHours,
  type EstimateTrendsResponse,
  type RouteQuery,
  type TicketActuals,
  type TrendMeasures,
} from '@docket/shared';
import { usageEfficiency } from './usage-efficiency.js';
import type { Db } from '../db/client.js';
import type { ReadContext } from './contracts.js';
import { hoursOf } from './estimate.js';
import { computeTicketActuals, type PrFact, type TicketFacts } from './ticket-actuals.js';
import type { DeliveryEvent } from './delivery-metrics.js';
import { pricedUsageByItem, usageSetting } from './usage.js';

type Aggregate = EstimateTrendsResponse['projects'][number];
type NumberMeasure = TrendMeasures['build'];
type ShareMeasure = TrendMeasures['on_estimate'];
type VerdictMeasure = EstimateTrendsResponse['verdicts'][number]['measures']['ticket_time'];
const DAY = 86_400_000;
const WEEK = 7 * DAY;
const HOUR = 3_600_000;
const numberKeys = [
  'ticket_time',
  'time_to_land',
  'build',
  'review',
  'land',
  'review_rounds',
  'dequeues',
  'cost_per_ticket',
  'actual_over_estimate',
] as const;
type NumberKey = (typeof numberKeys)[number];
const shareKeys = ['on_estimate', 'bigger_than_intended'] as const;
type ShareKey = (typeof shareKeys)[number];
type MetricKey = NumberKey | ShareKey;

export interface TrendTicket {
  id: string;
  title: string;
  project: string;
  epic_id: string | null;
  epic_title: string | null;
  type: string;
  done_at: string;
  created_at: string;
  /** Null when the join is not recorded, never interpreted as planned. */
  joined_at: string | null;
  claim_at: string | null;
  split_from?: string | null;
  archived_at?: string | null;
  estimate: EstimateHours | null;
  actuals: TicketActuals;
}

export interface TrendEpic {
  id: string;
  project: string;
  title: string;
  /** Later of epic start and its first ticket's start, as in midflight.ts. */
  started_at: string | null;
}

const iso = (time: number) => new Date(time).toISOString();
const ms = (time: string) => Date.parse(time);
export function utcMonday(time: string): string {
  const d = new Date(time);
  const day = d.getUTCDay();
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((day + 6) % 7)));
}
const inWindow = (t: TrendTicket, start: number, end: number) =>
  ms(t.done_at) >= start && ms(t.done_at) < end;
const percentile = (values: number[], fraction: number) => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.ceil(fraction * ordered.length) - 1]!;
};
const reasonsOf = (reasons: string[]) => {
  const counts = new Map<string, number>();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, count]) => ({ reason, count }));
};
const sourceOf = (count: number, excluded: number): NumberMeasure['source'] =>
  count === 0 ? 'unavailable' : excluded ? 'partial' : 'available';

type Value = { value: number | null; reason: string | null };
const present = (value: number | null, reason: string | null): Value => ({ value, reason });
const phase = (t: TrendTicket, key: 'build' | 'review' | 'land'): Value => {
  const p = t.actuals.phases[key];
  return p.state === 'done' && p.hours !== null
    ? present(p.hours, null)
    : present(null, p.reason ?? (p.state === 'skipped' ? 'no merge queue' : `${key} ${p.state}`));
};
const actualEstimated = (t: TrendTicket): Value => {
  const parts = (['build', 'review', 'land'] as const).map((key) => t.actuals.phases[key]);
  const missing = parts.find((p) => p.state !== 'done' && p.state !== 'skipped');
  return missing
    ? present(null, missing.reason ?? `${missing.state} phase`)
    : present(
        parts.reduce((sum, p) => sum + (p.hours ?? 0), 0),
        null,
      );
};
const estimateTotal = (t: TrendTicket) =>
  t.estimate === null ? null : t.estimate.build + t.estimate.review + t.estimate.land;
const metric = (t: TrendTicket, key: MetricKey): Value => {
  const a = t.actuals;
  if (key === 'build' || key === 'review' || key === 'land') return phase(t, key);
  if (key === 'ticket_time')
    return a.phases.total.state === 'done'
      ? present(a.phases.total.hours, null)
      : present(null, a.phases.total.reason ?? 'ticket time unknown');
  if (key === 'time_to_land') {
    const review = phase(t, 'review');
    const land = a.phases.land.state === 'skipped' ? present(0, null) : phase(t, 'land');
    return review.value !== null && land.value !== null
      ? present(review.value + land.value, null)
      : present(null, review.reason ?? land.reason);
  }
  if (key === 'review_rounds') return present(a.review_rounds.value, a.review_rounds.reason);
  if (key === 'dequeues') return present(a.dequeues.value, a.dequeues.reason);
  if (key === 'cost_per_ticket') return present(a.cost.usd, a.cost.reason);
  if (key === 'actual_over_estimate' || key === 'on_estimate') {
    const est = estimateTotal(t);
    if (est === null) return present(null, 'not estimated');
    const actual = actualEstimated(t);
    if (actual.value === null) return actual;
    const ratio = est === 0 ? (actual.value === 0 ? 1 : Infinity) : actual.value / est;
    return key === 'actual_over_estimate'
      ? present(
          Number.isFinite(ratio) ? ratio : null,
          Number.isFinite(ratio) ? null : 'zero estimate',
        )
      : present(a.phases.total.band === 'on' ? 1 : 0, null);
  }
  // A positive flag is known even if another source is missing. For false,
  // both the size and estimate paths must be settled or absent by design.
  if (a.bigger_than_intended.flag) return present(1, null);
  if (a.changed_lines.value === null)
    return present(null, a.changed_lines.reason ?? 'changed lines unknown');
  if (t.estimate && actualEstimated(t).value === null)
    return present(null, actualEstimated(t).reason);
  return present(0, null);
};

function numeric(tickets: TrendTicket[], key: NumberKey): NumberMeasure {
  const values: number[] = [],
    excluded: string[] = [];
  for (const ticket of tickets) {
    const m = metric(ticket, key);
    if (m.value === null) excluded.push(m.reason ?? 'unknown');
    else values.push(m.value);
  }
  return {
    source: sourceOf(values.length, excluded.length),
    count: values.length,
    excluded: reasonsOf(excluded),
    p50: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    sum: values.length ? values.reduce((a, b) => a + b, 0) : null,
  };
}
function share(tickets: TrendTicket[], key: ShareKey): ShareMeasure {
  const values: number[] = [],
    excluded: string[] = [];
  for (const ticket of tickets) {
    const m = metric(ticket, key);
    if (m.value === null) excluded.push(m.reason ?? 'unknown');
    else values.push(m.value);
  }
  return {
    source: sourceOf(values.length, excluded.length),
    count: values.length,
    excluded: reasonsOf(excluded),
    share: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
  };
}
function aggregate(project: string, tickets: TrendTicket[]): Aggregate {
  const measures = {} as TrendMeasures;
  for (const key of numberKeys) measures[key] = numeric(tickets, key);
  for (const key of shareKeys) measures[key] = share(tickets, key);
  const excludedIds = new Set<string>(),
    reasons: string[] = [];
  for (const t of tickets) {
    const missing = [...numberKeys, ...shareKeys]
      .map((key) => metric(t, key))
      .filter((m) => m.value === null);
    if (missing.length) excludedIds.add(t.id);
    for (const reason of new Set(missing.map((m) => m.reason ?? 'unknown'))) reasons.push(reason);
  }
  const eligibleValues =
    numberKeys.reduce((n, key) => n + measures[key].count, 0) +
    shareKeys.reduce((n, key) => n + measures[key].count, 0);
  return {
    project,
    tickets: tickets.length,
    ticket_ids: tickets.map((t) => t.id),
    source:
      excludedIds.size === 0 && tickets.length
        ? 'available'
        : eligibleValues
          ? 'partial'
          : 'unavailable',
    excluded_count: excludedIds.size,
    excluded: reasonsOf(reasons),
    measures,
  };
}

function verdictMetric(
  recent: TrendTicket[],
  before: TrendTicket[],
  baseline: TrendTicket[],
  key: 'ticket_time' | 'time_to_land' | 'review_rounds' | 'cost_per_ticket' | 'on_estimate',
): VerdictMeasure {
  const r = recent.map((t) => metric(t, key).value).filter((v): v is number => v !== null);
  const b = before.map((t) => metric(t, key).value).filter((v): v is number => v !== null);
  const base = baseline.map((t) => metric(t, key).value).filter((v): v is number => v !== null);
  const cohortValue = (values: number[]) =>
    key === 'on_estimate'
      ? values.length
        ? values.reduce((a, b) => a + b, 0) / values.length
        : null
      : percentile(values, 0.5);
  const recentValue = cohortValue(r),
    beforeValue = cohortValue(b);
  const baselineValue = cohortValue(base);
  const n = Math.min(r.length, b.length);
  if (
    n < TREND_RULE.minimum_tickets ||
    recent.length < TREND_RULE.minimum_tickets ||
    before.length < TREND_RULE.minimum_tickets ||
    recentValue === null ||
    beforeValue === null
  )
    return {
      recent: recentValue,
      before: beforeValue,
      baseline: baselineValue,
      recent_count: r.length,
      before_count: b.length,
      change_fraction: null,
      verdict: 'not_enough_data',
      label: `not enough data (${n})`,
    };
  const higherIsBetter = key === 'on_estimate';
  const change =
    beforeValue === 0
      ? recentValue === 0
        ? 0
        : Infinity
      : (recentValue - beforeValue) / beforeValue;
  const verdict =
    change >= TREND_RULE.change_fraction
      ? higherIsBetter
        ? 'faster'
        : 'slower'
      : change <= -TREND_RULE.change_fraction
        ? higherIsBetter
          ? 'slower'
          : 'faster'
        : 'steady';
  return {
    recent: recentValue,
    before: beforeValue,
    baseline: baselineValue,
    recent_count: r.length,
    before_count: b.length,
    change_fraction: Number.isFinite(change) ? change : null,
    verdict,
    label: verdict,
  };
}

/** Pure aggregate used by both seeded tests and the route service. */
export function summarizeTrends(
  records: TrendTicket[],
  query: { project?: string; start: string; end: string },
  now: string,
  epics: TrendEpic[] = [],
): EstimateTrendsResponse {
  const start = ms(query.start),
    end = ms(query.end),
    currentWeek = ms(utcMonday(now));
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    end > ms(now) ||
    end - start > TREND_RULE.max_window_weeks * WEEK
  )
    throw new ToolError(
      'validation',
      'Choose a UTC window before now, longer than zero and at most 26 weeks.',
    );
  const selectedProject = query.project && query.project !== 'all' ? query.project : null;
  const scope = selectedProject ? records.filter((t) => t.project === selectedProject) : records;
  const projects = selectedProject
    ? [selectedProject]
    : [...new Set(scope.map((t) => t.project))].sort();
  const buckets = selectedProject ? projects : [...projects, 'all'];
  const inProject = (project: string) =>
    project === 'all' ? scope : scope.filter((t) => t.project === project);
  const selected = scope.filter((t) => inWindow(t, start, end));
  const weeks = buckets.flatMap((project) => {
    const byWeek = new Map<string, TrendTicket[]>();
    for (const t of selected.filter((r) => project === 'all' || r.project === project)) {
      const week = utcMonday(t.done_at);
      byWeek.set(week, [...(byWeek.get(week) ?? []), t]);
    }
    return [...byWeek]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([week, tickets]) => ({ ...aggregate(project, tickets), week }));
  });
  const projectRows = buckets.map((project) =>
    aggregate(
      project,
      selected.filter((t) => project === 'all' || t.project === project),
    ),
  );
  const baselineStart = ms(TREND_RULE.baseline_start),
    baselineEnd = ms(TREND_RULE.baseline_end);
  const baseline = buckets.map((project) =>
    aggregate(
      project,
      inProject(project).filter(
        (t) => t.project === 'DKT' && inWindow(t, baselineStart, baselineEnd),
      ),
    ),
  );
  const recentStart = currentWeek - TREND_RULE.recent_weeks * WEEK;
  const beforeStart = recentStart - TREND_RULE.before_weeks * WEEK;
  const verdicts = buckets.map((project) => {
    const all = inProject(project);
    const recent = all.filter((t) => inWindow(t, recentStart, currentWeek));
    const before = all.filter((t) => inWindow(t, beforeStart, recentStart));
    const base = all.filter((t) => t.project === 'DKT' && inWindow(t, baselineStart, baselineEnd));
    return {
      project,
      recent_start: iso(recentStart),
      before_start: iso(beforeStart),
      end: iso(currentWeek),
      measures: {
        ticket_time: verdictMetric(recent, before, base, 'ticket_time'),
        time_to_land: verdictMetric(recent, before, base, 'time_to_land'),
        review_rounds: verdictMetric(recent, before, base, 'review_rounds'),
        cost_per_ticket: verdictMetric(recent, before, base, 'cost_per_ticket'),
        estimate_accuracy: verdictMetric(recent, before, base, 'on_estimate'),
      },
    };
  });
  const epicMap = new Map(epics.map((e) => [e.id, e]));
  const epicIds = [
    ...new Set(selected.map((t) => t.epic_id).filter((id): id is string => id !== null)),
  ];
  const epicRows = epicIds.map((epicId) => {
    const chosen = selected.filter((t) => t.epic_id === epicId);
    const all = scope.filter((t) => t.epic_id === epicId);
    const epic = epicMap.get(epicId);
    const started = epic?.started_at ? ms(epic.started_at) : NaN;
    // Match §5.45's mid-flight record: splits inherit their original place,
    // and archived or canceled tickets are outside the planned/addition count.
    const joined = chosen.filter(
      (t) => !t.split_from && !t.archived_at && t.actuals.ended !== 'canceled',
    );
    const planned = joined.filter(
      (t) => t.joined_at && Number.isFinite(started) && ms(t.joined_at) <= started,
    ).length;
    const midflight = joined.filter(
      (t) => t.joined_at && Number.isFinite(started) && ms(t.joined_at) > started,
    ).length;
    const claims = all
      .map((t) => t.claim_at)
      .filter((x): x is string => x !== null)
      .map(ms);
    const done = all.map((t) => ms(t.done_at));
    const first = claims.length ? Math.min(...claims) : NaN;
    const last = done.length ? Math.max(...done) : NaN;
    const buildHours =
      Number.isFinite(first) && Number.isFinite(last) && last >= first
        ? (last - first) / HOUR
        : null;
    const sumKnown = (fn: (t: TrendTicket) => Value) => {
      const values = chosen.map(fn),
        known = values.filter((v) => v.value !== null);
      return {
        total: known.length ? known.reduce((n, v) => n + v.value!, 0) : null,
        source: sourceOf(known.length, values.length - known.length),
        excluded: reasonsOf(
          values.filter((v) => v.value === null).map((v) => v.reason ?? 'unknown'),
        ),
      };
    };
    const est = sumKnown((t) => present(estimateTotal(t), t.estimate ? null : 'not estimated'));
    const actual = sumKnown(actualEstimated);
    const cost = sumKnown((t) => present(t.actuals.cost.usd, t.actuals.cost.reason));
    return {
      ...aggregate(chosen[0]!.project, chosen),
      epic_id: epicId,
      epic_title: epic?.title ?? chosen[0]!.epic_title ?? epicId,
      build_hours: buildHours,
      build_source: buildHours === null ? ('unavailable' as const) : ('available' as const),
      build_reason: buildHours === null ? 'no complete claim-to-Done span' : null,
      planned_tickets: planned,
      midflight_tickets: midflight,
      unknown_join_count: joined.length - planned - midflight,
      join_source: sourceOf(planned + midflight, joined.length - planned - midflight),
      estimate_total_hours: est.total,
      estimate_source: est.source,
      estimate_excluded: est.excluded,
      actual_total_hours: actual.total,
      actual_source: actual.source,
      actual_excluded: actual.excluded,
      cost_usd: cost.total,
      cost_source: cost.source,
      cost_excluded: cost.excluded,
    };
  });
  return {
    project: query.project ?? null,
    start: query.start,
    end: query.end,
    generated_at: now,
    weeks,
    projects: projectRows,
    epics: epicRows,
    ticket_rows: selected.map((t) => ({
      id: t.id,
      title: t.title,
      project: t.project,
      epic_id: t.epic_id,
      done_at: t.done_at,
      estimate: t.estimate,
      actuals: t.actuals,
    })),
    baseline,
    verdicts,
  };
}

type FactRow = Omit<TrendTicket, 'actuals' | 'estimate' | 'claim_at'> & {
  estimate: string | null;
  estimate_baseline: string | null;
};
const by = <T>(rows: T[], key: (row: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = out.get(id) ?? [];
    group.push(row);
    out.set(id, group);
  }
  return out;
};

/** Batch-load the same sources as DKT-367's per-ticket loader, then run its pure engine. */
function loadTrendTickets(db: Db, rows: FactRow[], now: string): TrendTicket[] {
  if (!rows.length) return [];
  const sql = db.sqlite,
    ids = JSON.stringify(rows.map((r) => r.id));
  const within = 'IN (SELECT value FROM json_each(?))';
  const statuses = by(
    sql
      .prepare(
        `SELECT item_id, at, json_extract(data, '$.status.new') AS status FROM events
     WHERE item_id ${within} AND type = 'item.status_changed' ORDER BY seq`,
      )
      .all(ids) as { item_id: string; at: string; status: string | null }[],
    (r) => r.item_id,
  );
  const leads = by(
    sql
      .prepare(
        `SELECT item_id, id AS run_id, created_at AS at FROM runs
     WHERE item_id ${within} AND is_lead = 1 ORDER BY created_at`,
      )
      .all(ids) as { item_id: string; run_id: string; at: string }[],
    (r) => r.item_id,
  );
  const runEvents = by(
    sql
      .prepare(
        `SELECT seq, item_id, at, type, data FROM events WHERE item_id ${within}
     AND type IN ('run.parked', 'run.resumed', 'run.ended', 'run.activity_declared') ORDER BY seq`,
      )
      .all(ids) as DeliveryEvent[],
    (r) => r.item_id,
  );
  type PrRow = {
    item_id: string;
    id: string;
    opened_at: string;
    merged_at: string | null;
    state: string;
    additions: number | null;
    deletions: number | null;
  };
  const prs = by(
    sql
      .prepare(
        `SELECT l.item_id, p.id, p.opened_at, p.merged_at, p.state, p.additions, p.deletions
     FROM github_prs p JOIN github_pr_links l ON l.pr_id = p.id
     WHERE l.item_id ${within} AND l.kind = 'primary'`,
      )
      .all(ids) as PrRow[],
    (r) => r.item_id,
  );
  const prIds = [...new Set([...prs.values()].flat().map((r) => r.id))];
  const queue = prIds.length
    ? by(
        sql
          .prepare(
            `SELECT pr_id, kind, at FROM github_pr_queue_events
     WHERE pr_id ${within} ORDER BY at`,
          )
          .all(JSON.stringify(prIds)) as { pr_id: string; kind: 'entered' | 'left'; at: string }[],
        (r) => r.pr_id,
      )
    : new Map<string, { pr_id: string; kind: 'entered' | 'left'; at: string }[]>();
  const pushes = by(
    sql
      .prepare(
        `SELECT item_id, json_extract(data, '$.sha') AS sha, at FROM events
     WHERE item_id ${within} AND type = 'commit.reported'
       AND json_extract(data, '$.pushed') = 1 ORDER BY seq`,
      )
      .all(ids) as { item_id: string; sha: string | null; at: string }[],
    (r) => r.item_id,
  );
  const prLinks = new Map(
    (
      sql
        .prepare(
          `SELECT item_id, count(*) AS n FROM artifacts WHERE item_id ${within}
     AND kind = 'pr' GROUP BY item_id`,
        )
        .all(ids) as { item_id: string; n: number }[]
    ).map((r) => [r.item_id, r.n]),
  );
  const deploys = by(
    sql
      .prepare(
        `SELECT item_id, created_at AS at, state FROM artifacts WHERE item_id ${within}
     AND kind = 'deploy' ORDER BY created_at`,
      )
      .all(ids) as { item_id: string; at: string; state: string | null }[],
    (r) => r.item_id,
  );
  const enabled = usageSetting(db).enabled;
  const usage = enabled
    ? pricedUsageByItem(
        db,
        rows.map((r) => r.id),
      )
    : new Map();
  const source = sql.prepare("SELECT detail FROM sync_sources WHERE name = 'github'").get() as
    { detail: string | null } | undefined;
  let snapshots: Record<
    string,
    {
      attempts?: { phase?: string; head_sha?: string; created_at?: string; observed_at?: string }[];
    }
  > = {};
  try {
    const detail = source?.detail
      ? (JSON.parse(source.detail) as { delivery_ci_by_pr?: typeof snapshots })
      : {};
    snapshots = detail.delivery_ci_by_pr ?? {};
  } catch {
    /* A malformed optional fallback leaves rounds unknown, as in the single-ticket loader. */
  }
  return rows.map((row) => {
    const itemPushes = (pushes.get(row.id) ?? []).filter(
      (p): p is typeof p & { sha: string } => typeof p.sha === 'string',
    );
    const ciHeads = (prId: string): PrFact['ci_heads'] => {
      if (itemPushes.length) return null;
      const rawAttempts = snapshots[prId.toLowerCase()]?.attempts;
      const attempts = Array.isArray(rawAttempts) ? rawAttempts : [];
      const heads = attempts
        .filter((a) => a.phase === 'pr_head' && typeof a.head_sha === 'string')
        .map((a) => ({ sha: a.head_sha!, at: a.created_at ?? a.observed_at ?? '' }))
        .filter((h) => Number.isFinite(ms(h.at)));
      return heads.length ? heads : null;
    };
    const itemLeads = leads.get(row.id) ?? [];
    const facts: TicketFacts = {
      item_id: row.id,
      status: 'done',
      statuses: (statuses.get(row.id) ?? [])
        .filter((s): s is typeof s & { status: string } => typeof s.status === 'string')
        .map((s) => ({ at: s.at, status: s.status })),
      leads: itemLeads.map((l) => ({ run_id: l.run_id, at: l.at })),
      run_events: runEvents.get(row.id) ?? [],
      prs: (prs.get(row.id) ?? []).map((p) => ({
        opened_at: p.opened_at,
        merged_at: p.state === 'merged' ? p.merged_at : null,
        open: p.state === 'open',
        additions: p.additions,
        deletions: p.deletions,
        queue: (queue.get(p.id) ?? []).map((q) => ({ kind: q.kind, at: q.at })),
        ci_heads: ciHeads(p.id),
      })),
      pr_links: prLinks.get(row.id) ?? 0,
      pushes: itemPushes.map((p) => ({ sha: p.sha, at: p.at })),
      deploys: (deploys.get(row.id) ?? []).map((d) => ({ at: d.at, state: d.state })),
      estimate: hoursOf(row.estimate_baseline) ?? hoursOf(row.estimate),
      usage: enabled
        ? { enabled, ...(usage.get(row.id) ?? { turns: 0, usd: null, unpriced_tokens: 0 }) }
        : { enabled, turns: 0, usd: null, unpriced_tokens: 0 },
    };
    return {
      ...row,
      claim_at: itemLeads[0]?.at ?? null,
      estimate: facts.estimate,
      actuals: computeTicketActuals(facts, now),
    };
  });
}

/** Bound history reads to the window, verdict, baseline and selected epics. */
export function createEstimateTrendsService() {
  return {
    get(read: ReadContext, query: RouteQuery<'estimateTrends.get'>): EstimateTrendsResponse {
      const start = ms(query.start),
        end = ms(query.end),
        now = ms(read.now);
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end <= start ||
        end > now ||
        end - start > TREND_RULE.max_window_weeks * WEEK
      )
        throw new ToolError(
          'validation',
          'Choose a UTC window before now, longer than zero and at most 26 weeks.',
        );
      const sql = read.db.sqlite;
      const project = query.project && query.project !== 'all' ? query.project : null;
      const selectedEpics = sql
        .prepare(
          `SELECT DISTINCT epic_id FROM items WHERE type IN ('Implementation', 'Bug')
         AND status = 'done' AND closed_at >= ? AND closed_at < ?
         AND epic_id IS NOT NULL AND (? IS NULL OR project_key = ?)`,
        )
        .all(query.start, query.end, project, project) as { epic_id: string }[];
      const epicIds = selectedEpics.map((r) => r.epic_id);
      const currentWeek = utcMonday(read.now);
      const beforeStart = iso(
        ms(currentWeek) - (TREND_RULE.recent_weeks + TREND_RULE.before_weeks) * WEEK,
      );
      const rows = sql
        .prepare(
          `SELECT i.id, i.title, i.project_key AS project, i.epic_id, ep.title AS epic_title,
           i.type, i.created_at, i.closed_at AS done_at, i.split_from, i.archived_at,
           CASE WHEN s.last_join_epic_id = i.epic_id THEN s.last_join_at ELSE NULL END AS joined_at,
           i.estimate, i.estimate_baseline
         FROM items i LEFT JOIN items ep ON ep.id = i.epic_id
           LEFT JOIN workflow_event_summary s ON s.item_id = i.id
         WHERE i.type IN ('Implementation', 'Bug') AND i.status = 'done'
           AND i.closed_at IS NOT NULL AND i.closed_at <= ?
           AND (? IS NULL OR i.project_key = ?)
           AND ((i.closed_at >= ? AND i.closed_at < ?)
             OR (i.closed_at >= ? AND i.closed_at < ?)
             OR (i.project_key = 'DKT' AND i.closed_at >= ? AND i.closed_at < ?)
             OR i.epic_id IN (SELECT value FROM json_each(?)))`,
        )
        .all(
          read.now,
          project,
          project,
          query.start,
          query.end,
          beforeStart,
          currentWeek,
          TREND_RULE.baseline_start,
          TREND_RULE.baseline_end,
          JSON.stringify(epicIds),
        ) as FactRow[];
      const records = loadTrendTickets(read.db, rows, read.now);
      const epicRows = epicIds.length
        ? (sql
            .prepare(
              `SELECT ep.id, ep.project_key AS project, ep.title,
          coalesce(es.first_progress_at, ep.created_at) AS epic_at,
          (SELECT min(ts.first_progress_at) FROM items t JOIN workflow_event_summary ts ON ts.item_id = t.id
           WHERE t.epic_id = ep.id) AS ticket_at
         FROM items ep LEFT JOIN workflow_event_summary es ON es.item_id = ep.id
         WHERE ep.id IN (SELECT value FROM json_each(?))`,
            )
            .all(JSON.stringify(epicIds)) as {
            id: string;
            project: string;
            title: string;
            epic_at: string;
            ticket_at: string | null;
          }[])
        : [];
      const epics = epicRows.map((e) => ({
        id: e.id,
        project: e.project,
        title: e.title,
        started_at: e.ticket_at ? (e.ticket_at > e.epic_at ? e.ticket_at : e.epic_at) : null,
      }));
      return {
        ...summarizeTrends(records, query, read.now, epics),
        efficiency: usageEfficiency(read.db, read.now, project),
      };
    },
  };
}
