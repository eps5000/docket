/** DKT-138: source-backed, half-open UTC delivery measures. No logs or conversations. */
import {
  ACTIVITY_WAIT_PHASES,
  ToolError,
  type DeliveryResponse,
  type RouteQuery,
  type UsageTokens,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { ReadContext, ServiceDeps } from './contracts.js';
import { usageSetting } from './usage.js';

export interface DeliveryEvent {
  seq: number;
  item_id: string;
  at: string;
  type: string;
  data: string | object | null;
}
type Attempt = DeliveryResponse['tickets']['attempts'][number];
const clock = (value: string) => Date.parse(value);
const iso = (value: number) => new Date(value).toISOString();
const payload = (value: DeliveryEvent['data']): Record<string, unknown> => {
  try {
    return (typeof value === 'string' ? JSON.parse(value) : (value ?? {})) as Record<
      string,
      unknown
    >;
  } catch {
    return {};
  }
};
const status = (e: DeliveryEvent): string | null => {
  if (e.type !== 'item.status_changed') return null;
  const v = payload(e.data).status;
  return typeof v === 'object' && v !== null && 'new' in v && typeof v.new === 'string'
    ? v.new
    : null;
};

/** Nearest-rank percentiles, with no fabricated percentile for an empty cohort. */
export function percentiles(values: number[]) {
  if (!values.length) return { count: 0, p50_ms: null, p90_ms: null };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50_ms: sorted[Math.ceil(0.5 * sorted.length) - 1]!,
    p90_ms: sorted[Math.ceil(0.9 * sorted.length) - 1]!,
  };
}

export function attemptsFromEvents(
  events: DeliveryEvent[],
  titles: Map<string, string>,
  start: number,
  end: number,
) {
  const open = new Map<string, Attempt>();
  const completed: Attempt[] = [];
  const canceled: DeliveryResponse['tickets']['canceled'] = [];
  let missing_start_count = 0;
  for (const e of events) {
    const next = status(e);
    if (!next || !titles.has(e.item_id)) continue;
    const at = clock(e.at);
    if (!Number.isFinite(at) || at >= end) continue;
    if (next === 'ready') {
      if (open.has(e.item_id)) continue;
      open.set(e.item_id, {
        item_id: e.item_id,
        title: titles.get(e.item_id)!,
        ready_at: e.at,
        ready_seq: e.seq,
        done_at: null,
        done_seq: null,
        duration_ms: null,
        clock_skew: false,
      });
    } else if (next === 'done') {
      const prior = open.get(e.item_id);
      if (prior) {
        const elapsed = at - clock(prior.ready_at);
        if (at >= start)
          completed.push({
            ...prior,
            done_at: e.at,
            done_seq: e.seq,
            duration_ms: Math.max(0, elapsed),
            clock_skew: elapsed < 0,
          });
        open.delete(e.item_id);
      } else if (at >= start) missing_start_count++;
    } else if (next === 'canceled') {
      const prior = open.get(e.item_id);
      if (prior && at >= start)
        canceled.push({
          item_id: e.item_id,
          title: prior.title,
          ready_at: prior.ready_at,
          ready_seq: prior.ready_seq,
          canceled_at: e.at,
          canceled_seq: e.seq,
        });
      open.delete(e.item_id);
    }
  }
  return {
    completed,
    canceled,
    open: [...open.values()].filter((a) => clock(a.ready_at) < end),
    missing_start_count,
  };
}

interface Span {
  from: number;
  to: number;
}
const clip = (from: number, to: number, start: number, end: number): Span | null => {
  const a = Math.max(from, start),
    b = Math.min(to, end);
  return b > a ? { from: a, to: b } : null;
};
/** Observed evidence beats a declared wait; every remaining millisecond is unknown. */
export function activityForAttempt(
  itemId: string,
  start: number,
  end: number,
  events: DeliveryEvent[],
  liveWindowMs: number,
) {
  const relevant = events
    .filter((e) => e.item_id === itemId && clock(e.at) < end)
    .sort((a, b) => a.seq - b.seq);
  const observed: Span[] = [],
    waits: Span[] = [],
    evidence = new Set<number>();
  const followingStop = new Array<number | null>(relevant.length).fill(null);
  const followingDeclaration = new Array<number | null>(relevant.length).fill(null);
  const stops = new Map<string, number>();
  const declarations = new Map<string, number>();
  for (let n = relevant.length - 1; n >= 0; n--) {
    const e = relevant[n]!;
    const run = payload(e.data).run_id;
    if (typeof run !== 'string') continue;
    followingStop[n] = stops.get(run) ?? null;
    followingDeclaration[n] = declarations.get(run) ?? null;
    if (['run.ended', 'run.parked'].includes(e.type)) stops.set(run, clock(e.at));
    if (e.type === 'run.activity_declared') declarations.set(run, clock(e.at));
  }
  for (let n = 0; n < relevant.length; n++) {
    const e = relevant[n]!,
      d = payload(e.data),
      at = clock(e.at);
    if (!Number.isFinite(at)) continue;
    const runEnd = followingStop[n] ?? end;
    if (e.type === 'run.activity_declared') {
      const due = typeof d.due_at === 'string' ? clock(d.due_at) : NaN;
      if (
        (ACTIVITY_WAIT_PHASES as readonly string[]).includes(String(d.phase)) &&
        Number.isFinite(due)
      ) {
        const span = clip(at, Math.min(due, followingDeclaration[n] ?? end, runEnd), start, end);
        if (span) {
          waits.push(span);
          evidence.add(e.seq);
        }
      }
      if (d.own_session === true) {
        const span = clip(at, Math.min(at + liveWindowMs, runEnd), start, end);
        if (span) {
          observed.push(span);
          evidence.add(e.seq);
        }
      }
    }
    if (e.type === 'run.status_updated' && d.source === 'orca-presence') {
      const span = clip(at, Math.min(at + liveWindowMs, runEnd), start, end);
      if (span) {
        observed.push(span);
        evidence.add(e.seq);
      }
    }
    if (e.type === 'run.check_in_overdue' && at >= start && at < end) {
      // The check-in confirms the declared wait is no longer current; it does
      // not prove activity. The declaration's due time already ends the wait.
      evidence.add(e.seq);
    }
  }
  const points = [
    ...new Set([
      start,
      end,
      ...observed.flatMap((x) => [x.from, x.to]),
      ...waits.flatMap((x) => [x.from, x.to]),
    ]),
  ].sort((a, b) => a - b);
  let observed_ms = 0,
    declared_wait_ms = 0,
    unknown_ms = 0,
    conflict_ms = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!,
      b = points[i + 1]!,
      hasObserved = observed.some((x) => x.from <= a && x.to >= b),
      hasWait = waits.some((x) => x.from <= a && x.to >= b);
    if (hasObserved && hasWait) conflict_ms += b - a;
    if (hasObserved) observed_ms += b - a;
    else if (hasWait) declared_wait_ms += b - a;
    else unknown_ms += b - a;
  }
  return {
    item_id: itemId,
    from: iso(start),
    to: iso(end),
    observed_ms,
    declared_wait_ms,
    unknown_ms,
    conflict_ms,
    evidence_seq: [...evidence].sort((a, b) => a - b),
  };
}

const zeroTokens = (): UsageTokens => ({
  fresh_input: 0,
  cached_input: 0,
  cache_write: 0,
  output: 0,
});
function usageOf(
  db: Db,
  project: string,
  start: string,
  end: string,
  now: string,
): DeliveryResponse['usage'] {
  const setting = usageSetting(db);
  const enabled = setting.enabled;
  const projectCovered =
    setting.coordinator_folders.some((f) => f.project === project) ||
    !!db.sqlite
      .prepare(
        "SELECT 1 FROM runs r JOIN items i ON i.id = r.item_id WHERE i.project_key = ? AND json_extract(r.workspace, '$.path') IS NOT NULL LIMIT 1",
      )
      .get(project);
  const seen = db.sqlite
    .prepare("SELECT value FROM settings WHERE key = 'usage_helper_pass'")
    .get() as { value: string | null } | undefined;
  const pass = seen?.value ? payload(seen.value) : {};
  const at = typeof pass.at === 'string' ? pass.at : null;
  const coverageStart = typeof pass.coverage_start_at === 'string' ? pass.coverage_start_at : null;
  const coverageFloor = Math.max(
    coverageStart === null ? Infinity : clock(coverageStart),
    clock(now) - 60 * 86_400_000,
  );
  const global = db.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_turns').get() as { n: number };
  const complete =
    enabled &&
    projectCovered &&
    pass.state === 'complete' &&
    at !== null &&
    clock(start) >= coverageFloor &&
    clock(at) >= clock(end) &&
    clock(now) - clock(at) <= 20 * 60_000;
  const collector = !enabled
    ? 'off'
    : global.n === 0
      ? 'zero_turn'
      : complete
        ? 'complete'
        : 'incomplete';
  const rows = db.sqlite
    .prepare(
      `SELECT key, item_id, link, at, fresh_input, cached_input, cache_write, output FROM usage_turns WHERE project_key = ? AND at >= ? AND at < ? ORDER BY at DESC, key`,
    )
    .all(project, start, end) as (UsageTokens & {
    key: string;
    item_id: string | null;
    link: 'ticket' | 'overhead' | 'unlinked';
    at: string;
  })[];
  const totals = {
    ticket: { turns: 0, tokens: zeroTokens() },
    overhead: { turns: 0, tokens: zeroTokens() },
    unlinked: { turns: 0, tokens: zeroTokens() },
  };
  const tokens = zeroTokens();
  for (const row of rows) {
    const bucket = totals[row.link];
    bucket.turns++;
    for (const key of ['fresh_input', 'cached_input', 'cache_write', 'output'] as const) {
      bucket.tokens[key] += row[key];
      tokens[key] += row[key];
    }
  }
  return {
    source: {
      state: collector === 'complete' ? 'available' : 'unavailable',
      as_of: at,
      reason:
        collector === 'off'
          ? 'Collector off'
          : collector === 'zero_turn'
            ? 'Collector has no stored turns'
            : collector === 'incomplete'
              ? projectCovered
                ? clock(start) < coverageFloor
                  ? `Window starts before known collector coverage${coverageStart ? ` (${coverageStart})` : ''}`
                  : 'Collector inventory incomplete or stale'
                : 'No known workspaces for this project'
              : null,
    },
    collector,
    backlog_files: typeof pass.backlog_files === 'number' ? pass.backlog_files : null,
    turns: rows.length,
    tokens: collector === 'complete' ? tokens : null,
    linked: totals.ticket,
    overhead: totals.overhead,
    unlinked: totals.unlinked,
    linked_sample_count: totals.ticket.turns,
    record_count: rows.length,
    records_truncated: rows.length > 100,
    records: rows.slice(0, 100).map((row) => ({
      key: row.key,
      item_id: row.item_id,
      link: row.link,
      at: row.at,
      tokens: {
        fresh_input: row.fresh_input,
        cached_input: row.cached_input,
        cache_write: row.cache_write,
        output: row.output,
      },
    })),
  };
}

export function createDeliveryService(deps: ServiceDeps) {
  return {
    get(read: ReadContext, query: RouteQuery<'delivery.get'>): DeliveryResponse {
      const start = clock(query.start),
        end = clock(query.end);
      const effectiveEnd = Math.min(end, clock(read.now));
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        end <= start ||
        end - start > 31 * 86_400_000 ||
        effectiveEnd <= start
      )
        throw new ToolError(
          'validation',
          'Choose a UTC window before now, longer than zero and at most 31 days.',
        );
      const startIso = iso(start),
        endIso = iso(effectiveEnd);
      const project = read.db.sqlite
        .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(query.project);
      if (!project) throw new ToolError('not_found', `No project ${query.project}.`);
      const items = read.db.sqlite
        .prepare(
          "SELECT id, title FROM items WHERE project_key = ? AND type != 'Epic' AND imported = 0",
        )
        .all(query.project) as { id: string; title: string }[];
      const titles = new Map(items.map((i) => [i.id, i.title]));
      const events = read.db.sqlite
        .prepare(
          `SELECT e.seq,e.item_id,e.at,e.type,e.data FROM events e JOIN items i ON i.id=e.item_id WHERE i.project_key=? AND i.type != 'Epic' AND i.imported=0 AND e.at < ? AND e.type IN ('item.status_changed','run.activity_declared','run.check_in_overdue','run.status_updated','run.ended','run.parked') ORDER BY e.seq`,
        )
        .all(query.project, endIso) as DeliveryEvent[];
      const attempts = attemptsFromEvents(events, titles, start, effectiveEnd);
      const eventsByItem = new Map<string, DeliveryEvent[]>();
      for (const event of events) {
        const list = eventsByItem.get(event.item_id) ?? [];
        list.push(event);
        eventsByItem.set(event.item_id, list);
      }
      const activityAttempts = [
        ...attempts.completed.map((a) => ({
          item_id: a.item_id,
          ready_at: a.ready_at,
          end_at: a.done_at,
        })),
        ...attempts.open.map((a) => ({ item_id: a.item_id, ready_at: a.ready_at, end_at: null })),
        ...attempts.canceled.map((a) => ({
          item_id: a.item_id,
          ready_at: a.ready_at,
          end_at: a.canceled_at,
        })),
      ];
      const spans = activityAttempts.flatMap((a) => {
        const from = Math.max(start, clock(a.ready_at)),
          to = Math.min(effectiveEnd, a.end_at ? clock(a.end_at) : effectiveEnd);
        return to > from
          ? [
              activityForAttempt(
                a.item_id,
                from,
                to,
                eventsByItem.get(a.item_id) ?? [],
                deps.config.liveWindowMs,
              ),
            ]
          : [];
      });
      const sum = (key: 'observed_ms' | 'declared_wait_ms' | 'unknown_ms') =>
        spans.reduce((n, s) => n + s[key], 0);
      const latest = (rows: DeliveryEvent[]) =>
        rows.reduce<string | null>(
          (value, row) => (value === null || clock(row.at) > clock(value) ? row.at : value),
          null,
        );
      const ticketEvents = events.filter((e) => e.type === 'item.status_changed');
      const activityEvents = events.filter((e) => e.type !== 'item.status_changed');
      const skewCount = attempts.completed.filter((a) => a.clock_skew).length;
      return {
        project: query.project,
        start: query.start,
        end: query.end,
        effective_end: endIso,
        generated_at: read.now,
        tickets: {
          source: {
            state: !ticketEvents.length ? 'unavailable' : skewCount ? 'partial' : 'available',
            as_of: latest(ticketEvents),
            reason: !ticketEvents.length
              ? 'No ticket transition events'
              : skewCount
                ? `${skewCount} completed attempt durations have clock skew and were clamped to zero`
                : null,
          },
          completed: percentiles(attempts.completed.map((a) => a.duration_ms!)),
          open_count: attempts.open.length,
          canceled_count: attempts.canceled.length,
          canceled: attempts.canceled,
          missing_start_count: attempts.missing_start_count,
          attempts: [...attempts.completed, ...attempts.open],
        },
        activity: {
          source: {
            state: spans.some((s) => s.evidence_seq.length) ? 'partial' : 'unavailable',
            as_of: latest(activityEvents),
            reason:
              'Only declaration and Orca transition pulses are recorded; sustained presence and heartbeats remain unknown',
          },
          eligible_ms: spans.reduce((n, s) => n + clock(s.to) - clock(s.from), 0),
          observed_ms: sum('observed_ms'),
          declared_wait_ms: sum('declared_wait_ms'),
          unknown_ms: sum('unknown_ms'),
          attempts_without_events: spans.filter((s) => !s.evidence_seq.length).length,
          intervals: spans,
        },
        usage: usageOf(read.db, query.project, startIso, endIso, read.now),
        pr: {
          source: { state: 'unavailable', as_of: null, reason: 'PR measures are pending DKT-168' },
        },
        ci: {
          source: { state: 'unavailable', as_of: null, reason: 'CI measures are pending DKT-168' },
        },
      };
    },
  };
}
