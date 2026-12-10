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
import type { ReadContext } from './contracts.js';
import { hoursOf } from './estimate.js';
import { ticketActuals } from './ticket-actuals.js';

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
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    throw new ToolError('validation', 'end must be after start');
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
    const planned = chosen.filter(
      (t) => t.joined_at && Number.isFinite(started) && ms(t.joined_at) <= started,
    ).length;
    const midflight = chosen.filter(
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
      unknown_join_count: chosen.length - planned - midflight,
      join_source: sourceOf(planned + midflight, chosen.length - planned - midflight),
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

/** Load closed Build tickets once; the DKT-367 engine remains authoritative for every phase. */
export function createEstimateTrendsService() {
  return {
    get(read: ReadContext, query: RouteQuery<'estimateTrends.get'>): EstimateTrendsResponse {
      const sql = read.db.sqlite;
      const rows = sql
        .prepare(
          `SELECT i.id, i.title, i.project_key AS project, i.epic_id, ep.title AS epic_title,
           i.type, i.created_at, i.closed_at AS done_at,
           CASE WHEN s.last_join_epic_id = i.epic_id THEN s.last_join_at ELSE NULL END AS joined_at,
           coalesce(i.estimate_baseline, i.estimate) AS estimate,
           (SELECT min(r.created_at) FROM runs r WHERE r.item_id = i.id AND r.is_lead = 1) AS claim_at
         FROM items i LEFT JOIN items ep ON ep.id = i.epic_id
           LEFT JOIN workflow_event_summary s ON s.item_id = i.id
         WHERE i.type IN ('Implementation', 'Bug') AND i.status = 'done'
           AND i.closed_at IS NOT NULL AND i.closed_at <= ?
           AND (? IS NULL OR i.project_key = ?)`,
        )
        .all(
          read.now,
          query.project && query.project !== 'all' ? query.project : null,
          query.project && query.project !== 'all' ? query.project : null,
        ) as (Omit<TrendTicket, 'actuals' | 'estimate'> & { estimate: string | null })[];
      const records: TrendTicket[] = rows.map((r) => ({
        ...r,
        estimate: hoursOf(r.estimate),
        actuals: ticketActuals(read.db, r.id, read.now),
      }));
      const epicIds = [
        ...new Set(records.map((r) => r.epic_id).filter((x): x is string => x !== null)),
      ];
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
      return summarizeTrends(records, query, read.now, epics);
    },
  };
}
