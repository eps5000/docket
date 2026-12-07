/** DKT-138: source-backed, half-open UTC delivery measures. No logs or conversations. */
import {
  ACTIVITY_WAIT_PHASES,
  ToolError,
  type DeliveryResponse,
  type RouteQuery,
  type UsageTokens,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import type { GithubPrRecord } from '@docket/shared';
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

type SourceCiFact = NonNullable<GithubPrRecord['delivery_ci']>['attempts'][number];
type CiFact =
  SourceCiFact | (Omit<SourceCiFact, 'outcome'> & { outcome: 'superseded'; superseded_at: string });
type CiSnapshot = {
  head_sha: string | null;
  merged_sha: string | null;
  attempts: CiFact[];
  missing: 'none' | 'missing' | 'ambiguous' | 'truncated';
  observed_at: string;
};
type PrRow = {
  id: string;
  repo: string;
  number: number;
  state: 'open' | 'closed' | 'merged';
  head_sha: string | null;
  opened_at: string;
  merged_at: string | null;
  remote_updated_at: string;
  item_id: string;
};
const validTime = (value: string | null | undefined) =>
  value && Number.isFinite(clock(value)) ? value : null;

/** The source keeps current PR snapshots and bounded exact attempt observations. */
function githubMeasures(db: Db, project: string, start: number, end: number, now: string) {
  const setting = db.sqlite
    .prepare("SELECT value FROM settings WHERE key='github_connection'")
    .get() as { value: string | null } | undefined;
  const enabled = payload(setting?.value ?? null).enabled === true;
  const sourceRow = db.sqlite
    .prepare(
      "SELECT interval_ms,last_success_at,last_error,detail FROM sync_sources WHERE name='github'",
    )
    .get() as
    | {
        interval_ms: number | null;
        last_success_at: string | null;
        last_error: string | null;
        detail: string | null;
      }
    | undefined;
  const detail = payload(sourceRow?.detail ?? null);
  const snapshots = (detail.delivery_ci_by_pr ?? {}) as Record<string, CiSnapshot>;
  const repos = (detail.repos ?? {}) as Record<string, { last_sync_at?: string; error?: string }>;
  const staleLimit = Math.max(15 * 60_000, (sourceRow?.interval_ms ?? 0) * 3);
  const sourceStale =
    !sourceRow?.last_success_at ||
    !validTime(sourceRow.last_success_at) ||
    !!sourceRow.last_error ||
    clock(now) - clock(sourceRow.last_success_at) > staleLimit;
  const rows = db.sqlite
    .prepare(
      `
    SELECT p.id,p.repo,p.number,p.state,p.head_sha,p.opened_at,p.merged_at,p.remote_updated_at,l.item_id
    FROM github_prs p JOIN github_pr_links l ON l.pr_id=p.id
    JOIN items i ON i.id=l.item_id
    WHERE i.project_key=? AND i.type!='Epic' AND i.imported=0
      AND p.opened_at < ?
    ORDER BY p.repo,p.number,l.item_id
  `,
    )
    .all(project, iso(end)) as PrRow[];
  const grouped = new Map<string, PrRow & { ticket_ids: string[] }>();
  for (const row of rows) {
    const prior = grouped.get(row.id);
    if (prior) prior.ticket_ids.push(row.item_id);
    else grouped.set(row.id, { ...row, ticket_ids: [row.item_id] });
  }
  const prs = [...grouped.values()];
  const attemptOwners = new Map<string, number>();
  const identityOf = (repo: string, fact: CiFact) =>
    `${repo.toLowerCase()}/${fact.phase}/${fact.run_id}/${fact.attempt}`;
  for (const pr of prs) {
    if (pr.state === 'closed') continue;
    const snapshot = snapshots[pr.id.toLowerCase()];
    if (!snapshot || snapshot.head_sha !== pr.head_sha) continue;
    for (const fact of snapshot.attempts) {
      if (fact.phase === 'pr_head' && fact.head_sha !== pr.head_sha) continue;
      if (fact.phase === 'main' && fact.head_sha !== snapshot.merged_sha) continue;
      const key = identityOf(pr.repo, fact);
      attemptOwners.set(key, (attemptOwners.get(key) ?? 0) + 1);
    }
  }
  const repoStale = (repo: string) => {
    const fact = repos[repo.toLowerCase()];
    const observed = fact?.last_sync_at;
    return (
      sourceStale ||
      !observed ||
      !validTime(observed) ||
      !!fact?.error ||
      clock(now) - clock(observed) > staleLimit
    );
  };
  const prRecords: DeliveryResponse['pr']['records'] = [];
  const ciRecords: DeliveryResponse['ci']['records'] = [];
  const missingSources: DeliveryResponse['ci']['missing_sources'] = [];
  let missingHead = 0,
    stalePrs = 0,
    prSkew = 0,
    incompleteJobs = 0,
    pending = 0,
    superseded = 0,
    skippedCanceled = 0,
    retries = 0,
    failed = 0,
    terminal = 0,
    ciSkew = 0;
  const prDurations: number[] = [],
    queue: number[] = [],
    execution: number[] = [],
    wall: number[] = [];
  const measure = (from: string | null, to: string | null) => {
    if (!from || !to) return { ms: null, skew: false };
    const delta = clock(to) - clock(from);
    return { ms: Math.max(0, delta), skew: delta < 0 };
  };
  for (const pr of prs) {
    const mergedInWindow =
      pr.state === 'merged' &&
      !!pr.merged_at &&
      clock(pr.merged_at) >= start &&
      clock(pr.merged_at) < end;
    const closedUpdated =
      pr.state === 'closed' &&
      clock(pr.remote_updated_at) >= start &&
      clock(pr.remote_updated_at) < end;
    const prVisible =
      (pr.state !== 'merged' && pr.state !== 'closed') ||
      mergedInWindow ||
      closedUpdated ||
      (!!pr.merged_at && clock(pr.merged_at) >= end);
    const censored =
      pr.state === 'open' ||
      (pr.state === 'merged' && !!pr.merged_at && clock(pr.merged_at) >= end);
    if (!prVisible) continue;
    const exactHead = pr.head_sha && /^[0-9a-f]{40}$/i.test(pr.head_sha) ? pr.head_sha : null;
    const missing = !exactHead
      ? 'Missing exact PR head SHA'
      : repoStale(pr.repo)
        ? 'Stale GitHub source'
        : null;
    if (prVisible && !exactHead) missingHead++;
    if (prVisible && missing === 'Stale GitHub source') stalePrs++;
    const elapsed =
      mergedInWindow && !missing
        ? measure(validTime(pr.opened_at), validTime(pr.merged_at))
        : { ms: null, skew: false };
    if (prVisible && elapsed.skew) prSkew++;
    if (mergedInWindow && elapsed.ms !== null) prDurations.push(elapsed.ms);
    if (prVisible)
      prRecords.push({
        repo: pr.repo,
        number: pr.number,
        head_sha: exactHead,
        state: pr.state,
        censored,
        opened_at: pr.opened_at,
        merged_at: pr.merged_at,
        duration_ms: elapsed.ms,
        clock_skew: elapsed.skew,
        ticket_ids: pr.ticket_ids,
        missing,
      });
    // A closed-unmerged PR has no exact CI cohort and must not create a
    // permanent missing-run gap in every later report window.
    if (pr.state === 'closed') continue;
    const snapshot = snapshots[pr.id.toLowerCase()];
    const reason =
      missing ??
      (!snapshot
        ? 'Missing exact CI observation'
        : snapshot.head_sha !== pr.head_sha
          ? 'Changed PR head SHA'
          : snapshot.missing === 'ambiguous'
            ? 'Ambiguous exact workflow association'
            : snapshot.missing === 'truncated'
              ? 'Exact workflow observations exceed the bounded source sample'
              : snapshot.missing === 'missing' && snapshot.attempts.length === 0
                ? 'Missing exact workflow association'
                : null);
    if (reason)
      missingSources.push({ repo: pr.repo, number: pr.number, ticket_ids: pr.ticket_ids, reason });
    if (
      !snapshot ||
      (reason &&
        reason !== 'Missing exact workflow association' &&
        reason !== 'Exact workflow observations exceed the bounded source sample')
    )
      continue;
    for (const fact of snapshot.attempts) {
      if (fact.phase === 'pr_head' && fact.head_sha !== pr.head_sha) continue;
      if (fact.phase === 'main' && fact.head_sha !== snapshot.merged_sha) continue;
      if ((attemptOwners.get(identityOf(pr.repo, fact)) ?? 0) > 1) {
        missingSources.push({
          repo: pr.repo,
          number: pr.number,
          ticket_ids: pr.ticket_ids,
          reason: `Ambiguous shared workflow run ${fact.run_id} attempt ${fact.attempt}`,
        });
        continue;
      }
      const terminalAt = validTime(fact.terminal_at);
      const supersededAt = fact.outcome === 'superseded' ? validTime(fact.superseded_at) : null;
      const inWindow =
        fact.outcome === 'pending'
          ? (!!fact.created_at &&
              clock(fact.created_at) >= start &&
              clock(fact.created_at) < end) ||
            (clock(fact.observed_at) >= start && clock(fact.observed_at) < end)
          : fact.outcome === 'superseded'
            ? !!supersededAt && clock(supersededAt) >= start && clock(supersededAt) < end
            : !!terminalAt && clock(terminalAt) >= start && clock(terminalAt) < end;
      if (fact.outcome === 'superseded' && inWindow)
        missingSources.push({
          repo: pr.repo,
          number: pr.number,
          ticket_ids: pr.ticket_ids,
          reason: `Prior outcome unknown after retry of run ${fact.run_id} attempt ${fact.attempt}`,
        });
      else if (
        fact.outcome !== 'pending' &&
        !terminalAt &&
        clock(fact.observed_at) >= start &&
        clock(fact.observed_at) < end
      )
        missingSources.push({
          repo: pr.repo,
          number: pr.number,
          ticket_ids: pr.ticket_ids,
          reason: `Missing terminal time for run ${fact.run_id} attempt ${fact.attempt}`,
        });
      if (!inWindow) continue;
      if (fact.attempt > 1) retries++;
      if (fact.outcome === 'pending') pending++;
      if (fact.outcome === 'superseded') superseded++;
      if (fact.outcome === 'skipped' || fact.outcome === 'canceled') skippedCanceled++;
      if (fact.outcome === 'passed' || fact.outcome === 'failed') {
        terminal++;
        if (fact.outcome === 'failed') failed++;
      }
      const complete =
        (fact.outcome === 'passed' || fact.outcome === 'failed') && fact.jobs_complete;
      if ((fact.outcome === 'passed' || fact.outcome === 'failed') && !fact.jobs_complete)
        incompleteJobs++;
      const first = complete ? validTime(fact.first_job_started_at) : null;
      const last = complete ? validTime(fact.last_job_completed_at) : null;
      const created = validTime(fact.created_at);
      const q = measure(created, first),
        x = measure(first, last),
        w = measure(created, last);
      const skew = q.skew || x.skew || w.skew;
      if (skew) ciSkew++;
      if (q.ms !== null) queue.push(q.ms);
      if (x.ms !== null) execution.push(x.ms);
      if (w.ms !== null) wall.push(w.ms);
      ciRecords.push({
        repo: pr.repo,
        number: pr.number,
        head_sha: fact.head_sha,
        phase: fact.phase,
        run_id: fact.run_id,
        attempt: fact.attempt,
        outcome: fact.outcome,
        observed_at: fact.observed_at,
        superseded_at: supersededAt,
        jobs_observed_at: fact.jobs_observed_at ?? null,
        created_at: created,
        terminal_at: terminalAt,
        first_job_started_at: first,
        last_job_completed_at: last,
        queue_ms: q.ms,
        execution_ms: x.ms,
        wall_ms: w.ms,
        clock_skew: skew,
        ticket_ids: pr.ticket_ids,
        missing: !complete
          ? fact.outcome === 'pending'
            ? 'Pending / censored'
            : fact.outcome === 'superseded'
              ? 'Prior outcome unknown after retry'
              : fact.outcome === 'skipped' || fact.outcome === 'canceled'
                ? 'Skipped / canceled, excluded from duration cohort'
                : 'Incomplete job set'
          : !created
            ? 'Attempt creation time unavailable'
            : null,
      });
    }
  }
  const latestPr = sourceRow?.last_success_at ?? null;
  const prSource: DeliveryResponse['pr']['source'] = {
    state:
      !enabled || !latestPr || !prRecords.length
        ? 'unavailable'
        : sourceStale || stalePrs || prSkew || missingHead
          ? 'partial'
          : 'available',
    as_of: latestPr,
    reason: !enabled
      ? 'GitHub source off'
      : !latestPr
        ? 'GitHub has not synced'
        : !prRecords.length
          ? 'No linked PRs in this project/window'
          : sourceStale || stalePrs
            ? 'GitHub source stale or errored'
            : prSkew
              ? `${prSkew} PR duration(s) have clock skew`
              : missingHead
                ? `${missingHead} PR(s) lack an exact head SHA`
                : null,
  };
  const ciSource: DeliveryResponse['ci']['source'] = {
    state:
      !enabled || !latestPr || !ciRecords.length
        ? 'unavailable'
        : sourceStale || missingSources.length || ciSkew
          ? 'partial'
          : 'available',
    as_of:
      prs
        .map((pr) => snapshots[pr.id.toLowerCase()]?.observed_at)
        .filter((value): value is string => !!value)
        .sort()
        .at(-1) ?? latestPr,
    reason: !enabled
      ? 'GitHub source off'
      : !latestPr
        ? 'GitHub has not synced'
        : !ciRecords.length
          ? 'No exact CI attempts in this window'
          : sourceStale
            ? 'GitHub source stale or errored'
            : missingSources.length
              ? `${missingSources.length} missing, stale or ambiguous CI source gap(s)`
              : ciSkew
                ? `${ciSkew} attempt duration(s) have clock skew`
                : null,
  };
  return {
    pr: {
      source: prSource,
      merged: percentiles(prDurations),
      open_count: prRecords.filter((r) => r.censored).length,
      closed_unmerged_count: prRecords.filter((r) => r.state === 'closed').length,
      missing_head_count: missingHead,
      clock_skew_count: prSkew,
      record_count: prRecords.length,
      records_truncated: prRecords.length > 100,
      records: prRecords.slice(0, 100),
    },
    ci: {
      source: ciSource,
      total_attempts: ciRecords.length,
      pending_count: pending,
      superseded_count: superseded,
      incomplete_job_count: incompleteJobs,
      skipped_canceled_count: skippedCanceled,
      retry_count: retries,
      missing_source_count: missingSources.length,
      missing_sources: missingSources.slice(0, 100),
      clock_skew_count: ciSkew,
      failures: { failed, total: terminal },
      queue: percentiles(queue),
      execution: percentiles(execution),
      wall: percentiles(wall),
      record_count: ciRecords.length,
      records_truncated: ciRecords.length > 100,
      records: ciRecords.slice(0, 100),
    },
  };
}

/** A blind packet contains quality evidence only; model, time and usage enter in revealPilot. */
export interface PilotBlindArm {
  packet_id: string;
  contract_version: string;
  starting_sha: string;
  acceptance_sha: string;
  fixtures_sha: string;
  required_checks: 'pass' | 'fail' | 'unknown';
  premerge_journey: 'pass' | 'fail' | 'unknown';
  correctness: number | null; // Independent judge's 1–5 assessment.
  maintainability: number | null;
  issues: {
    kind: 'integration' | 'review';
    severity: 'high' | 'medium' | 'low';
    attribution: 'task_boundary' | 'interface' | 'handoff' | 'other' | 'unknown';
    corrected: boolean;
  }[];
}

type PilotCounts = { high: number; medium: number; low: number };
type PilotBoundary = Record<PilotBlindArm['issues'][number]['attribution'], number>;
type BlindPacketScore = {
  packet_id: string;
  quality: 'pass' | 'fail' | 'unknown';
  score: number | null;
  integration: PilotCounts;
  review: PilotCounts;
  boundary: PilotBoundary;
};
export type BlindPilotResult = {
  state: 'winner' | 'tie' | 'inconclusive';
  reason: string;
  winner_packet_id: string | null;
  packets: BlindPacketScore[];
};

export function scoreBlindPilot(arms: readonly PilotBlindArm[]): BlindPilotResult {
  const packets = arms.map((arm): BlindPacketScore => {
    const count = (kind: 'integration' | 'review'): PilotCounts => ({
      high: arm.issues.filter((i) => i.kind === kind && i.severity === 'high').length,
      medium: arm.issues.filter((i) => i.kind === kind && i.severity === 'medium').length,
      low: arm.issues.filter((i) => i.kind === kind && i.severity === 'low').length,
    });
    const boundary: PilotBoundary = {
      task_boundary: 0,
      interface: 0,
      handoff: 0,
      other: 0,
      unknown: 0,
    };
    for (const issue of arm.issues) boundary[issue.attribution]++;
    const scored = [arm.correctness, arm.maintainability].every(
      (n) => n !== null && Number.isInteger(n) && n >= 1 && n <= 5,
    );
    const quality =
      arm.required_checks === 'fail' ||
      arm.premerge_journey === 'fail' ||
      arm.issues.some((i) => i.severity === 'high' && !i.corrected)
        ? 'fail'
        : arm.required_checks === 'unknown' || arm.premerge_journey === 'unknown' || !scored
          ? 'unknown'
          : 'pass';
    const severity = { high: 8, medium: 3, low: 1 };
    const penalty = arm.issues.reduce((n, i) => n + severity[i.severity], 0);
    return {
      packet_id: arm.packet_id,
      quality,
      score: scored ? arm.correctness! * 2 + arm.maintainability! - penalty : null,
      integration: count('integration'),
      review: count('review'),
      boundary,
    };
  });
  const result = (
    state: BlindPilotResult['state'],
    reason: string,
    winner_packet_id: string | null = null,
  ): BlindPilotResult => ({ state, reason, winner_packet_id, packets });
  if (
    arms.length !== 2 ||
    !arms[0]!.packet_id ||
    !arms[1]!.packet_id ||
    arms[0]!.packet_id === arms[1]!.packet_id
  )
    return result('inconclusive', 'Two distinct anonymous packets are required');
  if (
    ['contract_version', 'starting_sha', 'acceptance_sha', 'fixtures_sha'].some(
      (key) =>
        !arms[0]![key as keyof PilotBlindArm] ||
        arms[0]![key as keyof PilotBlindArm] !== arms[1]![key as keyof PilotBlindArm],
    )
  )
    return result('inconclusive', 'Arms do not share frozen inputs');
  if (packets.some((p) => p.quality === 'unknown'))
    return result('inconclusive', 'Blind quality evidence incomplete');
  const passed = packets.filter((p) => p.quality === 'pass');
  if (passed.length === 0) return result('inconclusive', 'Neither arm passes the quality gate');
  if (passed.length === 1)
    return result('winner', 'Only one arm passes the quality gate', passed[0]!.packet_id);
  const difference = passed[0]!.score! - passed[1]!.score!;
  if (Math.abs(difference) <= 1) return result('tie', 'Blind quality materially tied');
  return result(
    'winner',
    'Blind quality score',
    (difference > 0 ? passed[0] : passed[1])!.packet_id,
  );
}

export interface PilotRevealArm {
  packet_id: string;
  model: string;
  elapsed_ms: number | null;
  usage: { state: 'complete' | 'unavailable'; tokens: number | null };
}

/** Selection follows a recorded blind result; unavailable usage never wins a cost tie or target. */
export function revealPilot(blind: BlindPilotResult, arms: readonly PilotRevealArm[]) {
  const valid =
    arms.length === 2 &&
    arms.every((a) => blind.packets.some((p) => p.packet_id === a.packet_id)) &&
    new Set(arms.map((a) => a.packet_id)).size === 2;
  const usage_target =
    valid &&
    arms.every(
      (a) =>
        a.usage.state === 'complete' && a.usage.tokens !== null && Number.isFinite(a.usage.tokens),
    )
      ? 'measurable'
      : 'unverifiable';
  const result = (winner_packet_id: string | null, basis: string) => ({
    winner_packet_id,
    basis,
    usage_target,
  });
  if (!valid || blind.state === 'inconclusive') return result(null, 'blind_quality_inconclusive');
  if (blind.state === 'winner') return result(blind.winner_packet_id, 'blind_quality');
  if (arms.some((a) => a.elapsed_ms === null || !Number.isFinite(a.elapsed_ms) || a.elapsed_ms < 0))
    return result(null, 'insufficient_time');
  if (arms[0]!.elapsed_ms !== arms[1]!.elapsed_ms)
    return result(
      (arms[0]!.elapsed_ms! < arms[1]!.elapsed_ms! ? arms[0] : arms[1])!.packet_id,
      'elapsed_time',
    );
  if (usage_target !== 'measurable') return result(null, 'insufficient_coverage');
  if (arms[0]!.usage.tokens !== arms[1]!.usage.tokens)
    return result(
      (arms[0]!.usage.tokens! < arms[1]!.usage.tokens! ? arms[0] : arms[1])!.packet_id,
      'complete_usage',
    );
  return result(null, 'equal');
}

export interface PilotCohort {
  first_claim_to_last_done_hours: number | null;
  release_wait_hours: number | null;
  coordinator_hours: number | null;
  usage: {
    week: string;
    source: 'complete' | 'unavailable';
    epic: UsageTokens | null;
    whole_week: UsageTokens | null;
    turns: number | null;
  };
  ci: {
    passed: number | null;
    failed: number | null;
    canceled: number | null;
    skipped: number | null;
  };
  completeness: { required_journeys: 'pass' | 'fail' | 'unknown'; source_gaps: string[] };
}

const allTokens = (tokens: UsageTokens) =>
  tokens.fresh_input + tokens.cached_input + tokens.cache_write + tokens.output;

/** Source gaps make an efficiency target unverifiable, even when observed values look favorable. */
export function comparePilotCohorts(baseline: PilotCohort, pilot: PilotCohort) {
  const week = pilot.usage;
  const share =
    week.source === 'complete' &&
    week.epic &&
    week.whole_week &&
    allTokens(week.whole_week) > 0 &&
    allTokens(week.epic) <= allTokens(week.whole_week)
      ? allTokens(week.epic) / allTokens(week.whole_week)
      : null;
  const complete =
    pilot.completeness.required_journeys === 'pass' && pilot.completeness.source_gaps.length === 0;
  return {
    baseline,
    pilot,
    weekly_share: share,
    time_target:
      !complete || pilot.first_claim_to_last_done_hours === null
        ? 'unverifiable'
        : pilot.first_claim_to_last_done_hours <= 18
          ? 'pass'
          : 'fail',
    usage_target: !complete || share === null ? 'unverifiable' : share <= 0.15 ? 'pass' : 'fail',
  };
}

/** The losing arm is never merged, so its post-merge result cannot be a measured zero. */
export function postMergeOutcomes(
  packetIds: readonly [string, string],
  winnerPacketId: string,
  winnerJourney: 'pass' | 'fail' | 'unknown',
) {
  if (new Set(packetIds).size !== 2 || !packetIds.includes(winnerPacketId))
    throw new Error('Winner must identify one of two distinct pilot packets');
  return packetIds.map((packet_id) => ({
    packet_id,
    journey: packet_id === winnerPacketId ? winnerJourney : ('not_observed' as const),
  }));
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
        ...githubMeasures(read.db, query.project, start, effectiveEnd, read.now),
      };
    },
  };
}
