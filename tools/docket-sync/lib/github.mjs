/**
 * Reads pull requests for each connected repository (owner decision 49).
 *
 * Each run makes at most `MAX_REQUESTS` GitHub calls: the open PRs (their CI
 * can change without the PR's `updatedAt` moving), then what changed since the
 * last run, newest first, stopping at the watermark. Near the hourly limit it
 * stops and waits for the reset. PR bodies are read only to find ticket keys,
 * and are never sent to Docket, logged or stored. Queue events and changed
 * lines (DKT-366) ride in the same PR query: no extra request, and the page
 * still costs one rate-limit point (measured 2026-12-10).
 */
import { GhError } from './gh.mjs';

export const MAX_REQUESTS = 20;
export const MAX_PAGES_PER_QUERY = 6;
// Nine GraphQL calls + three queue reads leave eight ordinary PR CI calls.
const CI_REQUESTS_RESERVED = 11;
const MERGED_CI_LOOKBACK_MS = 24 * 60 * 60_000;
/** Stop reading below this many points left in the shared 5,000 per hour. */
export const RATE_FLOOR = 500;
const PAGE_SIZE = 50;
const FIRST_RUN_DAYS = 30;
/** Read a little behind the watermark, so a change during the last run isn't missed. */
const OVERLAP_MS = 2 * 60_000;
const MAX_RELATED = 40;
const TITLE_MAX = 300;
const MAX_JOB_READS = 2;
const QUEUE_LOOKBACK_MS = 90 * 60_000;
const MAX_QUEUE_READS = 2;
const MAX_QUEUE_REQUESTS = 3;
// DKT-164 applies to Docket's current gate. Other repositories need their own gate map.
const QUEUE_SIGNAL_REPO = 'eps5000/docket';
export const GATE_LEAF_NAMES = {
  lint: 'lint and typecheck',
  unit: 'shared and web tests',
  'server-unit': 'server unit tests',
  'server-integration': 'server integration tests',
  contract: 'API and MCP contract',
  'contract-no-network': 'Contract suite with no network',
  image: 'docker image',
  'e2e-system': 'e2e protected mode and replacement',
  'perf-browser': 'canonical Work first layout',
};
const requiredLeafNames = new Set(Object.values(GATE_LEAF_NAMES));
export const requiredJob = (name) =>
  requiredLeafNames.has(name) ||
  /^server integration tests \(\d+\/\d+\)$/.test(name) ||
  /^API and MCP contract \(shard \d+ of \d+\)$/.test(name) ||
  /^Contract suite with no network \(part \d+ of \d+\)$/.test(name) ||
  /^e2e shard \d+ of \d+$/.test(name);
// Revisit historical pages when the batch-title mapping rules change or PRs
// gain facts (3: DKT-366 queue events and changed lines for older PRs).
export const MAIN_BACKFILL_VERSION = 3;
/** Timeline events read per PR; more than this leaves the PR's queue facts unsent. */
export const MAX_QUEUE_EVENTS = 50;
/** Mergify's label while a PR waits in its merge queue. */
const QUEUED_LABEL = 'queued';

const FIELDS = `number title state isDraft headRefName headRefOid baseRefName author{login} mergedBy{login} createdAt updatedAt mergedAt mergeCommit{oid} body
comments(last:20){nodes{id createdAt author{__typename login} body}}
commits(last:1){nodes{commit{statusCheckRollup{state}}}}
additions deletions timelineItems(first:${MAX_QUEUE_EVENTS},itemTypes:[LABELED_EVENT,UNLABELED_EVENT,ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT]){pageInfo{hasNextPage} nodes{__typename ...on LabeledEvent{createdAt label{name}} ...on UnlabeledEvent{createdAt label{name}} ...on AddedToMergeQueueEvent{createdAt} ...on RemovedFromMergeQueueEvent{createdAt}}}`;

export const OPEN_QUERY = `query($owner:String!,$name:String!,$cursor:String){
rateLimit{remaining resetAt}
repository(owner:$owner,name:$name){defaultBranchRef{name} pullRequests(first:${PAGE_SIZE},after:$cursor,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){
pageInfo{hasNextPage endCursor} nodes{${FIELDS}}}}}`;

export const CHANGED_QUERY = `query($owner:String!,$name:String!,$cursor:String){
rateLimit{remaining resetAt}
repository(owner:$owner,name:$name){defaultBranchRef{name} pullRequests(first:${PAGE_SIZE},after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){
pageInfo{hasNextPage endCursor} nodes{${FIELDS}}}}}`;

/** Mergify's temporary PRs: a merge queue's batch, never a piece of work. */
export function isMergeQueue(pr) {
  return (
    /^merge queue:/i.test(pr.title ?? '') || /^mergify\/merge-queue\//i.test(pr.headRefName ?? '')
  );
}

/** Ticket keys named in prose: upper case, whole tokens, at most `MAX_RELATED`. */
export function keysInText(...texts) {
  const keys = new Set();
  for (const text of texts) {
    for (const match of String(text ?? '').matchAll(
      /(?<![A-Za-z0-9-])[A-Z][A-Z0-9]{1,9}-\d{1,7}(?![A-Za-z0-9])/g,
    )) {
      keys.add(match[0]);
      if (keys.size >= MAX_RELATED) return [...keys];
    }
  }
  return [...keys];
}

const CI = {
  SUCCESS: 'passed',
  FAILURE: 'failed',
  ERROR: 'failed',
  PENDING: 'pending',
  EXPECTED: 'pending',
};

export function ciOf(pr) {
  const state = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  return CI[state] ?? 'none';
}

const STATES = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' };

const QUEUE_EVENT = {
  LabeledEvent: { kind: 'entered', source: 'mergify_label' },
  UnlabeledEvent: { kind: 'left', source: 'mergify_label' },
  AddedToMergeQueueEvent: { kind: 'entered', source: 'github_queue' },
  RemovedFromMergeQueueEvent: { kind: 'left', source: 'github_queue' },
};

/** Not collected this time: Docket clears any earlier facts for the PR. */
const UNCOLLECTED = Object.freeze({ additions: null, deletions: null, queue_events: null });

/**
 * DKT-366: changed lines and every merge-queue entry and exit, sent together.
 * A truncated or malformed timeline sends all three as null, so Docket reads
 * the PR's queue facts as unavailable rather than keeping stale ones.
 */
export function queueFacts(pr) {
  const timeline = pr.timelineItems;
  if (
    !Number.isSafeInteger(pr.additions) ||
    pr.additions < 0 ||
    !Number.isSafeInteger(pr.deletions) ||
    pr.deletions < 0 ||
    !Array.isArray(timeline?.nodes) ||
    timeline.pageInfo?.hasNextPage !== false
  )
    return UNCOLLECTED;
  const events = [];
  for (const node of timeline.nodes) {
    const event = QUEUE_EVENT[node?.__typename];
    if (!event) continue;
    if (event.source === 'mergify_label' && node.label?.name?.toLowerCase() !== QUEUED_LABEL)
      continue;
    const at = Date.parse(node.createdAt ?? '');
    if (!Number.isFinite(at)) return UNCOLLECTED;
    events.push({ kind: event.kind, at: new Date(at).toISOString(), source: event.source });
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  return { additions: pr.additions, deletions: pr.deletions, queue_events: events };
}

// Mergify also posts a status summary. Only its command reply identifies a
// cancellation once. A subsequent request or queue transition supersedes it.
function pendingCancellation(pr, events) {
  if (pr.state !== 'OPEN' || !Array.isArray(pr.comments?.nodes)) return {};
  for (const comment of pr.comments.nodes.slice().reverse()) {
    const body = comment?.body ?? '';
    if (/^@mergifyio\s+(?:re)?queue\b/im.test(body)) return {};
    if (
      comment?.author?.__typename !== 'Bot' ||
      !/^mergify(?:\[bot\])?$/i.test(comment.author.login)
    )
      continue;
    if (!/^> `(?:re)?queue`\s+#### (?:🛑 )?The queue request has been cancelled\b/i.test(body))
      continue;
    const at = Date.parse(comment.createdAt);
    if (!comment.id || !Number.isFinite(at) || events?.some((event) => Date.parse(event.at) >= at))
      return {};
    return { queue_request_cancelled: comment.id };
  }
  return {};
}

/** One PR as Docket receives it. The body stays here. */
export function toRecord(repo, pr, defaultBranch = null) {
  const facts = queueFacts(pr);
  const merger = pr.mergedBy?.login;
  // A queue bot's mergeCommit can be a draft that never became a main head.
  // Unknown merger identity also leaves delivery unknown until a batch maps it.
  const directMerge =
    pr.state === 'MERGED' &&
    typeof merger === 'string' &&
    merger.length > 0 &&
    merger.toLowerCase() !== 'mergify' &&
    !/\[bot\]$/i.test(merger);
  return {
    key: `${repo}#${pr.number}`,
    kind: 'pr',
    repo,
    number: pr.number,
    title: String(pr.title ?? '').slice(0, TITLE_MAX),
    head_branch: String(pr.headRefName ?? '').slice(0, 255),
    state: STATES[pr.state] ?? 'open',
    draft: pr.isDraft === true,
    head_sha: pr.headRefOid ?? null,
    merged_at: pr.mergedAt ?? null,
    ci: ciOf(pr),
    opened_at: pr.createdAt,
    remote_updated_at: pr.updatedAt,
    related_keys: keysInText(pr.title, pr.body),
    merged_sha:
      directMerge && /^[0-9a-f]{40}$/i.test(pr.mergeCommit?.oid ?? '')
        ? pr.mergeCommit.oid.toLowerCase()
        : null,
    ...facts,
    ...pendingCancellation(pr, facts.queue_events),
    ...(defaultBranch && pr.baseRefName
      ? {
          base_branch: String(pr.baseRefName).slice(0, 255),
          default_branch: String(defaultBranch).slice(0, 255),
        }
      : {}),
  };
}

/** A Mergify batch PR names every work PR and carries the commit that reached main. */
export function queueMain(pr, defaultBranch) {
  const names = /^merge queue: merged (#\d+(?:, #\d+)*):/i.exec(pr.title ?? '')?.[1];
  const numbers = names?.split(', ').map((name) => Number(name.slice(1)));
  const sha = pr.mergeCommit?.oid;
  if (
    !numbers?.length ||
    numbers.length > 20 ||
    numbers.some((number) => !Number.isSafeInteger(number) || number < 1) ||
    new Set(numbers).size !== numbers.length ||
    pr.author?.login !== 'mergify' ||
    !/^mergify\/merge-queue\//i.test(pr.headRefName ?? '') ||
    pr.state !== 'MERGED' ||
    !defaultBranch ||
    pr.baseRefName !== defaultBranch ||
    !/^[0-9a-f]{40}$/i.test(sha ?? '') ||
    !Number.isFinite(Date.parse(pr.mergedAt ?? ''))
  )
    return null;
  return {
    numbers,
    sha: sha.toLowerCase(),
    merged_at: pr.mergedAt,
    default_branch: defaultBranch,
  };
}

/** The batch and work PR must be the same delivery, not merely on the same branch. */
function mainShaFor(record, batch) {
  if (
    !batch ||
    record.state !== 'merged' ||
    record.base_branch !== record.default_branch ||
    !record.default_branch ||
    record.default_branch !== batch.default_branch
  )
    return null;
  const delta = Math.abs(Date.parse(record.merged_at ?? '') - Date.parse(batch.merged_at));
  return Number.isFinite(delta) && delta <= 10 * 60_000 ? batch.sha : null;
}

function rememberQueueMain(mappings, batch) {
  if (!batch) return;
  for (const number of batch.numbers) {
    const key = String(number);
    if (!(key in mappings)) mappings[key] = batch;
    else if (mappings[key]?.sha !== batch.sha) mappings[key] = null;
  }
}

const runStatus = (run) => {
  if (['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status))
    return 'pending';
  if (run.status !== 'completed') return null;
  if (run.conclusion === 'success') return 'passed';
  if (['failure', 'timed_out', 'action_required'].includes(run.conclusion)) return 'failed';
  if (run.conclusion === 'skipped') return 'skipped';
  if (run.conclusion === 'cancelled') return 'canceled';
  return null;
};

/** A CI workflow run bound to an exact PR head or resulting-main commit. */
export function exactRun(pr, run, phase, at, commitLinked = false, forDelivery = false) {
  const id = run?.id;
  const attempt = run?.run_attempt;
  const sha = run?.head_sha;
  if (
    !Number.isSafeInteger(id) ||
    id < 1 ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1 ||
    !/^[0-9a-f]{40}$/i.test(sha ?? '') ||
    run?.name !== 'ci' ||
    !['.github/workflows/ci.yml', '.github/workflows/ci.yml@'].some((path) =>
      path.endsWith('@') ? String(run.path ?? '').startsWith(path) : run.path === path,
    ) ||
    run.repository?.full_name !== pr.repo ||
    run.html_url !== `https://github.com/${pr.repo}/actions/runs/${id}`
  )
    return null;
  const status = runStatus(run);
  if (!status || (!forDelivery && ['skipped', 'canceled'].includes(status))) return null;
  if (phase === 'pr_head' || phase === 'queue') {
    if (run.event !== 'pull_request' || run.head_branch !== pr.head_branch || sha !== pr.head_sha)
      return null;
    const linked =
      run.pull_requests?.length === 1 &&
      run.pull_requests[0].number === pr.number &&
      run.pull_requests[0].head?.sha === pr.head_sha;
    if (!linked && (!commitLinked || sha !== pr.head_sha || (run.pull_requests?.length ?? 0) > 0))
      return null;
  } else if (phase === 'main') {
    if (
      pr.state !== 'merged' ||
      run.event !== 'push' ||
      sha !== pr.merged_sha ||
      run.head_branch !== 'main'
    )
      return null;
  } else {
    // Queue membership has no verified source in this collector. It stays Unknown.
    return null;
  }
  return {
    phase,
    run_id: id,
    attempt,
    head_sha: sha,
    status,
    observed_at: at,
    ...(Number.isFinite(Date.parse(run.run_started_at ?? ''))
      ? { started_at: run.run_started_at }
      : {}),
  };
}

/** Bounded metadata from one exact attempt page; malformed identity means unavailable. */
export function jobSummary(page, exact) {
  if (
    !Array.isArray(page?.jobs) ||
    !Number.isSafeInteger(page.total_count) ||
    page.total_count < page.jobs.length ||
    page.jobs.length > 100 ||
    page.total_count > 100000
  )
    return null;
  let completed = 0;
  let running = 0;
  const names = [];
  const failed = [];
  let firstStart = null;
  let lastEnd = null;
  for (const job of page.jobs) {
    if (
      job.run_id !== exact.run_id ||
      job.head_sha?.toLowerCase() !== exact.head_sha.toLowerCase() ||
      !Number.isSafeInteger(job.id) ||
      job.id < 1 ||
      !['queued', 'in_progress', 'completed', 'waiting', 'pending', 'requested'].includes(
        job.status,
      ) ||
      typeof job.name !== 'string' ||
      !job.name.trim()
    )
      return null;
    if (job.status === 'completed') completed += 1;
    if (
      job.status === 'completed' &&
      ['failure', 'timed_out', 'action_required'].includes(job.conclusion) &&
      failed.length < 12
    )
      failed.push({
        name: job.name
          .trim()
          .replace(/[\x00-\x1f\x7f]+/g, ' ')
          .slice(0, 80),
        conclusion: job.conclusion,
      });
    if (
      job.conclusion !== 'skipped' &&
      Number.isFinite(Date.parse(job.started_at ?? '')) &&
      (!firstStart || job.started_at < firstStart)
    )
      firstStart = job.started_at;
    if (
      job.conclusion !== 'skipped' &&
      Number.isFinite(Date.parse(job.completed_at ?? '')) &&
      (!lastEnd || job.completed_at > lastEnd)
    )
      lastEnd = job.completed_at;
    if (job.status === 'in_progress') {
      running += 1;
      if (names.length < 6)
        names.push(
          job.name
            .trim()
            .replace(/[\x00-\x1f\x7f]+/g, ' ')
            .slice(0, 80),
        );
    }
  }
  return {
    total: page.total_count,
    completed,
    running,
    partial: page.total_count !== page.jobs.length,
    names,
    failed,
    ...(firstStart ? { started_at: firstStart } : {}),
    ...(lastEnd ? { completed_at: lastEnd } : {}),
  };
}

const oneExactRun = (pr, runs, phase, at, commitLinked = false) => {
  const matches = runs.map((run) => exactRun(pr, run, phase, at, commitLinked)).filter(Boolean);
  return matches.length === 1 ? matches[0] : null;
};

/** Report-only optional block: exact attempt facts, safe to omit for an older server. */
const deliveryMatches = (pr, runs, phase, at, commitLinked = false) =>
  runs
    .map((run) => {
      const exact = exactRun(pr, run, phase, at, commitLinked, true);
      if (!exact) return null;
      return {
        ...exact,
        ...(exact.attempt === 1 && Number.isFinite(Date.parse(run.created_at ?? ''))
          ? { created_at: run.created_at }
          : {}),
        ...(exact.status !== 'pending' && Number.isFinite(Date.parse(run.updated_at ?? ''))
          ? { terminal_at: run.updated_at }
          : {}),
      };
    })
    .filter(Boolean);

const deliveryFact = (run) => ({
  phase: run.phase,
  run_id: run.run_id,
  attempt: run.attempt,
  head_sha: run.head_sha,
  outcome: run.status,
  observed_at: run.observed_at,
  ...(run.created_at ? { created_at: run.created_at } : {}),
  ...(run.terminal_at ? { terminal_at: run.terminal_at } : {}),
  ...(run.jobs?.observed_at ? { jobs_observed_at: run.jobs.observed_at } : {}),
  jobs_complete:
    !!run.jobs && !run.jobs.partial && run.jobs.total > 0 && run.jobs.completed === run.jobs.total,
  ...(run.jobs?.started_at ? { first_job_started_at: run.jobs.started_at } : {}),
  ...(run.jobs?.completed_at ? { last_job_completed_at: run.jobs.completed_at } : {}),
});

function checkPage(response) {
  const errors = response?.errors ?? [];
  if (errors.some((e) => e.type === 'NOT_FOUND')) throw new GhError('repo_not_found');
  if (errors.some((e) => e.type === 'RATE_LIMITED')) throw new GhError('rate_limited');
  if (errors.some((e) => e.type === 'FORBIDDEN')) throw new GhError('repo_forbidden');
  const page = response?.data?.repository?.pullRequests;
  if (!page || !Array.isArray(page.nodes)) throw new GhError('gh_error');
  return {
    page: { ...page, defaultBranch: response.data.repository.defaultBranchRef?.name ?? null },
    rate: response.data.rateLimit ?? null,
  };
}

/** A failure that belongs to one repository: the others still sync. */
const REPO_ERRORS = new Set(['repo_not_found', 'repo_forbidden']);

/**
 * `collect` with its `gh` passed in. Returns `{ records, state }`. A failure
 * that affects everything (signed out, no network, rate limit) throws, so the
 * runner backs off and the old watermark stays.
 */
export async function collectWith(gh, { state, log, signal, settings }, now = Date.now) {
  const next = { repos: { ...(state?.repos ?? {}) }, paused_until: null };
  const records = new Map();
  const queueCandidates = new Map();
  const pausedUntil = Date.parse(state?.paused_until ?? '');
  if (Number.isFinite(pausedUntil) && pausedUntil > now()) {
    // A failure, so the old state stays and this can't read as a fresh sync.
    log('rate_paused', { until: state.paused_until });
    throw new GhError('rate_limited');
  }
  await gh.authStatus(signal);

  const repos = settings.repos.map((r) => r.repo);
  // Take turns, so one busy repository can't use every run's budget.
  const start = repos.length > 0 ? (state?.next_repo ?? 0) % repos.length : 0;
  const order = [...repos.slice(start), ...repos.slice(0, start)];
  let used = 0;
  let graphqlUsed = 0;
  let paused = null;
  let finished = 0;
  // DKT-779: the newest GraphQL quota this pass saw, sent to Docket as one record.
  let quota = null;

  const fetchPage = async (query, owner, repoName, cursor) => {
    used += 1;
    graphqlUsed += 1;
    const response = await gh.graphql(query, { owner, name: repoName, cursor }, signal);
    const { page, rate } = checkPage(response);
    if (rate && rate.remaining < RATE_FLOOR) paused = rate.resetAt ?? null;
    if (Number.isInteger(rate?.remaining) && Number.isFinite(Date.parse(rate?.resetAt ?? '')))
      quota = {
        key: 'rate:graphql',
        kind: 'rate_limit',
        remaining: rate.remaining,
        reset_at: rate.resetAt,
        observed_at: new Date(now()).toISOString(),
      };
    return page;
  };
  const spent = () => used >= MAX_REQUESTS || paused !== null;
  const graphqlSpent = () => spent() || graphqlUsed >= MAX_REQUESTS - CI_REQUESTS_RESERVED;

  for (const repo of order) {
    if (graphqlSpent()) break;
    const [owner, repoName] = repo.split('/');
    const startedAt = now();
    const priorBackfill = next.repos[repo]?.main_backfill;
    // Version 2 already learned the batch commits. Keep them: a fresh map pass
    // would re-send old Mergify-merged PRs without their merge SHA until apply.
    const carried = priorBackfill?.version === 2 && priorBackfill.phase;
    const backfill =
      priorBackfill?.version === MAIN_BACKFILL_VERSION && priorBackfill.phase
        ? { ...priorBackfill, mappings: { ...priorBackfill.mappings } }
        : carried
          ? {
              version: MAIN_BACKFILL_VERSION,
              phase: priorBackfill.phase === 'done' ? 'apply' : priorBackfill.phase,
              cursor: priorBackfill.phase === 'done' ? null : (priorBackfill.cursor ?? null),
              mappings: { ...priorBackfill.mappings },
            }
          : {
              version: MAIN_BACKFILL_VERSION,
              phase: 'map',
              cursor: null,
              mappings: {},
            };
    let defaultBranch = null;
    const observe = (pr, page) => {
      if (isMergeQueue(pr)) {
        rememberQueueMain(backfill.mappings, queueMain(pr, page.defaultBranch));
        if (
          repo.toLowerCase() === QUEUE_SIGNAL_REPO &&
          pr.author?.login === 'mergify' &&
          pr.baseRefName === page.defaultBranch &&
          /^mergify\/merge-queue\//i.test(pr.headRefName ?? '') &&
          /^[0-9a-f]{40}$/i.test(pr.headRefOid ?? '') &&
          Number.isFinite(Date.parse(pr.updatedAt ?? '')) &&
          now() - Date.parse(pr.updatedAt) <= QUEUE_LOOKBACK_MS
        )
          queueCandidates.set(`${repo}#${pr.number}`, toRecord(repo, pr, page.defaultBranch));
      } else {
        records.set(`${repo}#${pr.number}`, toRecord(repo, pr, page.defaultBranch));
      }
    };
    const sinceText = next.repos[repo]?.since;
    const since = Number.isFinite(Date.parse(sinceText ?? ''))
      ? Date.parse(sinceText)
      : startedAt - FIRST_RUN_DAYS * 86_400_000;
    let complete = true;
    let oldest = startedAt;
    try {
      let cursor = null;
      for (let p = 0; p < MAX_PAGES_PER_QUERY; p += 1) {
        if (graphqlSpent()) {
          complete = false;
          break;
        }
        const page = await fetchPage(OPEN_QUERY, owner, repoName, cursor);
        defaultBranch = page.defaultBranch ?? defaultBranch;
        for (const pr of page.nodes) {
          observe(pr, page);
        }
        if (!page.pageInfo?.hasNextPage) break;
        cursor = page.pageInfo.endCursor;
      }
      cursor = null;
      let reached = false;
      for (let p = 0; p < MAX_PAGES_PER_QUERY && !reached; p += 1) {
        if (graphqlSpent()) {
          complete = false;
          break;
        }
        const page = await fetchPage(CHANGED_QUERY, owner, repoName, cursor);
        defaultBranch = page.defaultBranch ?? defaultBranch;
        for (const pr of page.nodes) {
          const at = Date.parse(pr.updatedAt);
          // A recent merged PR still needs CI identity even after the ordinary
          // change watermark passes it. The page cap and global budget bound this read.
          if (Number.isFinite(at) && at < Math.min(since, startedAt - MERGED_CI_LOOKBACK_MS)) {
            reached = true;
            break;
          }
          if (Number.isFinite(at)) oldest = Math.min(oldest, at);
          observe(pr, page);
        }
        if (!page.pageInfo?.hasNextPage) reached = true;
        else cursor = page.pageInfo.endCursor;
      }
      // More changes than the page cap (a first read): resume from the oldest one seen.
      const watermark = complete
        ? reached
          ? startedAt - OVERLAP_MS
          : oldest
        : (next.repos[repo]?.since ?? null);
      // Existing installations already have a change watermark. Backfill once
      // in two bounded passes: learn queue-to-main commits, then re-send old PRs.
      // The map pass precedes the apply pass so page boundaries cannot lose a pair.
      if (defaultBranch && backfill.phase !== 'done') {
        let pages = 0;
        while (!graphqlSpent() && pages < MAX_PAGES_PER_QUERY) {
          const page = await fetchPage(CHANGED_QUERY, owner, repoName, backfill.cursor);
          if (page.defaultBranch !== defaultBranch) break;
          pages += 1;
          for (const pr of page.nodes) {
            // Map phase sends null for an unmapped bot merge, clearing an old
            // draft before its batch is found on a later page or cycle.
            observe(pr, page);
          }
          if (!page.pageInfo?.hasNextPage) {
            backfill.phase = backfill.phase === 'map' ? 'apply' : 'done';
            backfill.cursor = null;
            break;
          }
          if (!page.pageInfo.endCursor) break;
          backfill.cursor = page.pageInfo.endCursor;
        }
        if (pages) log('decision_main_backfill', { repo, phase: backfill.phase, pages });
      }
      // Normal changed reads also learn new queue PRs after the one-time scan.
      for (const record of records.values()) {
        if (record.kind !== 'pr' || record.repo !== repo) continue;
        record.merged_sha =
          mainShaFor(record, backfill.mappings[record.number]) ?? record.merged_sha;
      }
      next.repos[repo] = {
        ...next.repos[repo],
        since: watermark ? new Date(watermark).toISOString() : null,
        main_backfill: backfill,
      };
      const inventoryComplete = complete && reached;
      records.set(`queue-inventory:${repo}`, {
        key: `queue-inventory:${repo}`,
        kind: 'queue_inventory',
        repo,
        numbers: inventoryComplete
          ? [...queueCandidates.values()]
              .filter((candidate) => candidate.repo === repo)
              .sort((a, b) => b.opened_at.localeCompare(a.opened_at) || b.number - a.number)
              .slice(0, 20)
              .map((candidate) => candidate.number)
          : [],
        nonterminal_numbers: inventoryComplete
          ? [...queueCandidates.values()]
              .filter(
                (candidate) =>
                  candidate.repo === repo && ['pending', 'none'].includes(candidate.ci),
              )
              .map((candidate) => candidate.number)
              .slice(0, 20)
          : [],
        complete: inventoryComplete,
        at: new Date(startedAt).toISOString(),
      });
      if (complete) {
        finished += 1;
        records.set(`repo:${repo}`, {
          key: `repo:${repo}`,
          kind: 'repo',
          repo,
          ok: true,
          error: null,
          at: new Date(startedAt).toISOString(),
        });
      }
    } catch (err) {
      if (!REPO_ERRORS.has(err.code)) throw err;
      log('repo_failed', { repo, error: err.code });
      finished += 1;
      records.set(`repo:${repo}`, {
        key: `repo:${repo}`,
        kind: 'repo',
        repo,
        ok: false,
        error: err.code,
        at: new Date(startedAt).toISOString(),
      });
      records.set(`queue-inventory:${repo}`, {
        key: `queue-inventory:${repo}`,
        kind: 'queue_inventory',
        repo,
        numbers: [],
        nonterminal_numbers: [],
        complete: false,
        at: new Date(startedAt).toISOString(),
      });
    }
  }
  // Batch PRs are not work PRs. Read at most two exact queue attempts per pass;
  // retain the ordinary PR budget and rotate when the queue is busy.
  if (gh.workflowRuns) {
    const candidates = [...queueCandidates.values()]
      .filter((candidate) => {
        const inventory = records.get(`queue-inventory:${candidate.repo}`);
        return inventory?.complete && inventory.numbers.includes(candidate.number);
      })
      .sort((a, b) => b.remote_updated_at.localeCompare(a.remote_updated_at));
    const offset = candidates.length ? (state?.next_queue_offset ?? 0) % candidates.length : 0;
    let examined = 0;
    let queueRequests = 0;
    for (const pr of [...candidates.slice(offset), ...candidates.slice(0, offset)]) {
      if (examined >= MAX_QUEUE_READS || queueRequests >= MAX_QUEUE_REQUESTS || spent()) break;
      examined += 1;
      used += 1;
      queueRequests += 1;
      const response = await gh.workflowRuns(
        pr.repo,
        { event: 'pull_request', branch: pr.head_branch },
        signal,
      );
      const runs = Array.isArray(response?.workflow_runs) ? response.workflow_runs : [];
      let exact = oneExactRun(pr, runs, 'queue', new Date(now()).toISOString());
      if (
        !exact &&
        gh.commitPulls &&
        !spent() &&
        queueRequests < MAX_QUEUE_REQUESTS &&
        runs.some(
          (run) =>
            run?.event === 'pull_request' &&
            run?.head_branch === pr.head_branch &&
            run?.head_sha === pr.head_sha &&
            (run.pull_requests?.length ?? 0) === 0,
        )
      ) {
        used += 1;
        queueRequests += 1;
        let pulls;
        try {
          pulls = await gh.commitPulls(pr.repo, pr.head_sha, signal);
        } catch (error) {
          if (error?.code !== 'gh_error') throw error;
          log('queue_link_unavailable', { repo: pr.repo });
        }
        const matches =
          Array.isArray(pulls) && pulls.length < 100
            ? pulls.filter(
                (link) =>
                  link.head?.sha === pr.head_sha &&
                  link.head?.ref === pr.head_branch &&
                  link.base?.repo?.full_name === pr.repo,
              )
            : [];
        if (matches.length === 1 && matches[0].number === pr.number)
          exact = oneExactRun(pr, runs, 'queue', new Date(now()).toISOString(), true);
      }
      if (!exact || !['failed', 'passed'].includes(exact.status)) continue;
      const run = runs.find((r) => r.id === exact.run_id && r.run_attempt === exact.attempt);
      const completedAt = run?.updated_at;
      if (!Number.isFinite(Date.parse(completedAt ?? ''))) continue;
      let failedJobs = [];
      if (exact.status === 'failed') {
        if (!gh.workflowJobs || spent() || queueRequests >= MAX_QUEUE_REQUESTS) continue;
        used += 1;
        queueRequests += 1;
        let page;
        try {
          page = await gh.workflowJobs(pr.repo, exact.run_id, exact.attempt, signal);
        } catch (error) {
          if (error?.code !== 'gh_error') throw error;
          log('queue_jobs_unavailable', { repo: pr.repo });
          continue;
        }
        const jobs = jobSummary(page, exact);
        if (!jobs || jobs.partial || jobs.completed !== jobs.total) continue;
        const leaf = jobs.failed.filter((job) => requiredJob(job.name));
        failedJobs = leaf.length
          ? leaf
          : jobs.failed.filter((job) => ['plan', 'build', 'e2e', 'full-suite'].includes(job.name));
        if (!failedJobs.length) continue;
      }
      records.set(`queue:${pr.repo}#${pr.number}`, {
        key: `queue:${pr.repo}#${pr.number}`,
        kind: 'queue',
        repo: pr.repo,
        number: pr.number,
        head_branch: pr.head_branch,
        head_sha: pr.head_sha,
        run_id: exact.run_id,
        attempt: exact.attempt,
        status: exact.status,
        failed_jobs: failedJobs,
        completed_at: completedAt,
        observed_at: exact.observed_at,
      });
    }
    next.next_queue_offset = candidates.length
      ? (offset + Math.max(1, examined)) % candidates.length
      : 0;
  }
  // The PR rollup is a checks summary, not a workflow identity. Read a small
  // bounded set of exact Actions runs; a missing or ambiguous result stays absent.
  if (gh.workflowRuns) {
    const at = new Date(now()).toISOString();
    const candidates = [...records.values()]
      .filter((record) => record.kind === 'pr')
      .sort((a, b) => b.remote_updated_at.localeCompare(a.remote_updated_at));
    // A closed PR no longer has a CI phase to show. Clear any older snapshot
    // without spending Actions requests on it.
    for (const record of candidates) {
      if (record.state === 'closed') {
        record.workflow_runs = [];
        record.delivery_ci = { missing: 'missing', attempts: [] };
      }
    }
    const open = candidates.filter((record) => record.state === 'open');
    const merged = candidates.filter((record) => record.state === 'merged');
    const openOffset = open.length ? (state?.next_ci_offset ?? 0) % open.length : 0;
    const mergedOffset = merged.length
      ? (state?.next_merged_ci_offset ?? (open.length ? 0 : state?.next_ci_offset) ?? 0) %
        merged.length
      : 0;
    const rotate = (items, offset) => [...items.slice(offset), ...items.slice(0, offset)];
    // Keep room for the two job reads after identity collection. Open PRs get
    // the first identity calls, but leave half the available calls for merged
    // PRs so neither class can starve the other on a busy repository.
    const reserveJobs = gh.workflowJobs ? MAX_JOB_READS : 0;
    const deploymentReserve = settings.repos.some((r) => r.environments?.length) ? 2 : 0;
    const identityCalls = Math.max(0, MAX_REQUESTS - used - reserveJobs - deploymentReserve);
    const openQuota = merged.length ? Math.max(1, Math.floor(identityCalls / 2)) : open.length;
    const ordered = [
      ...rotate(open, openOffset).slice(0, openQuota),
      ...rotate(merged, mergedOffset),
    ];
    let openExamined = 0;
    let mergedExamined = 0;
    const jobCandidates = [];
    for (const pr of ordered) {
      if (spent()) break;
      // Never publish one phase of a merged PR because its other phase ran
      // out of this cycle's budget. Offsets retry it on a later cycle.
      if (MAX_REQUESTS - used - reserveJobs < (pr.state === 'merged' ? 3 : 1)) break;
      if (pr.state === 'open') openExamined += 1;
      else mergedExamined += 1;
      const observed = [];
      const delivery = [];
      let deliveryMissing = 'missing';
      const includeDelivery = (matches) => {
        for (const match of matches) {
          // Distinct exact runs on one head are separate attempts, not an
          // ambiguous PR association. A repeated identity is unsafe to count.
          if (
            delivery.some(
              (entry) =>
                entry.phase === match.phase &&
                entry.run_id === match.run_id &&
                entry.attempt === match.attempt,
            )
          )
            deliveryMissing = 'ambiguous';
          else delivery.push(match);
        }
      };
      const rest = async (filter) => {
        used += 1;
        const result = await gh.workflowRuns(pr.repo, filter, signal);
        return Array.isArray(result?.workflow_runs) ? result.workflow_runs : [];
      };
      if (
        (pr.state === 'open' || pr.state === 'merged') &&
        /^[A-Za-z0-9._/-]+$/.test(pr.head_branch)
      ) {
        const runs = await rest({ event: 'pull_request', branch: pr.head_branch });
        let exact = oneExactRun(pr, runs, 'pr_head', at);
        let matches = deliveryMatches(pr, runs, 'pr_head', at);
        if (
          !exact &&
          pr.state === 'merged' &&
          /^[0-9a-f]{40}$/i.test(pr.head_sha ?? '') &&
          gh.commitPulls &&
          !spent() &&
          runs.some(
            (run) =>
              run?.event === 'pull_request' &&
              run?.head_branch === pr.head_branch &&
              run?.head_sha === pr.head_sha,
          )
        ) {
          used += 1;
          let pulls;
          try {
            pulls = await gh.commitPulls(pr.repo, pr.head_sha, signal);
          } catch (error) {
            if (error?.code !== 'gh_error') throw error;
            // A malformed or unavailable commit association is Unknown for
            // this PR; advance the bounded candidate rotation.
            log('ci_link_unavailable', { repo: pr.repo });
          }
          const matching =
            Array.isArray(pulls) && pulls.length < 100
              ? pulls.filter(
                  (link) =>
                    link.head?.sha === pr.head_sha &&
                    link.head?.ref === pr.head_branch &&
                    link.base?.repo?.full_name === pr.repo,
                )
              : [];
          const linked = matching.length === 1 && matching[0].number === pr.number;
          if (linked) {
            exact = oneExactRun(pr, runs, 'pr_head', at, true);
            matches = deliveryMatches(pr, runs, 'pr_head', at, true);
          }
        }
        includeDelivery(matches);
        if (exact) observed.push(exact);
      }
      if (pr.state === 'merged' && pr.merged_sha && !spent()) {
        const runs = await rest({ event: 'push', head_sha: pr.merged_sha });
        const exact = oneExactRun(pr, runs, 'main', at);
        const matches = deliveryMatches(pr, runs, 'main', at);
        includeDelivery(matches);
        if (exact) observed.push(exact);
      }
      pr.delivery_ci = { missing: deliveryMissing, attempts: delivery };
      for (const exact of observed) jobCandidates.push({ pr, exact });
      pr.workflow_runs = observed;
    }
    const selected = jobCandidates.sort((a, b) => {
      const priority = ({ pr, exact }) =>
        (exact.status === 'pending' ? 0 : 2) + (pr.state === 'open' ? 0 : 1);
      return priority(a) - priority(b);
    });
    const openJobPrs = new Set();
    const mergedJobPrs = new Set();
    let jobReads = 0;
    for (const { pr, exact } of selected) {
      if (jobReads >= MAX_JOB_READS || spent() || !gh.workflowJobs) break;
      used += 1;
      jobReads += 1;
      (pr.state === 'open' ? openJobPrs : mergedJobPrs).add(pr.key);
      try {
        const page = await gh.workflowJobs(pr.repo, exact.run_id, exact.attempt, signal);
        const jobs = jobSummary(page, exact);
        if (jobs) {
          exact.jobs = { ...jobs, observed_at: at };
          if (
            exact.status !== 'pending' &&
            !jobs.partial &&
            jobs.completed === jobs.total &&
            jobs.completed_at
          )
            exact.completed_at = jobs.completed_at;
        }
      } catch (error) {
        if (error?.code !== 'gh_error') throw error;
        log('ci_jobs_unavailable', { repo: pr.repo });
      }
    }
    // DKT-168 optional report block. DKT-178 can drop only delivery_ci for an older server.
    for (const pr of ordered) {
      if (!pr.delivery_ci) continue;
      pr.delivery_ci.attempts = pr.delivery_ci.attempts.map((run) => {
        const jobs = pr.workflow_runs?.find(
          (entry) =>
            entry.phase === run.phase &&
            entry.run_id === run.run_id &&
            entry.attempt === run.attempt,
        )?.jobs;
        return deliveryFact(jobs ? { ...run, jobs } : run);
      });
      if (pr.delivery_ci.missing !== 'ambiguous') {
        pr.delivery_ci.missing = pr.delivery_ci.attempts.length ? 'none' : 'missing';
      }
      if (pr.delivery_ci.attempts.length > 12) {
        pr.delivery_ci.attempts = pr.delivery_ci.attempts.slice(0, 12);
        if (pr.delivery_ci.missing !== 'ambiguous') pr.delivery_ci.missing = 'truncated';
      }
    }
    const advance = (examined, length, readPrs) =>
      examined < length ? examined : Math.max(1, readPrs.size);
    next.next_ci_offset = open.length
      ? (openOffset + advance(openExamined, open.length, openJobPrs)) % open.length
      : merged.length
        ? (mergedOffset + advance(mergedExamined, merged.length, mergedJobPrs)) % merged.length
        : 0;
    next.next_merged_ci_offset = merged.length
      ? (mergedOffset + advance(mergedExamined, merged.length, mergedJobPrs)) % merged.length
      : 0;
  }
  // A successful environment status is the deploy receipt; a PR check or red
  // resulting-main run is never treated as one. Rotate named environments under
  // the same fixed request budget used by the PR collector.
  if (gh.deployments && gh.deploymentStatuses) {
    const targets = settings.repos.flatMap((r) =>
      (r.environments ?? [])
        .filter((env) => env && env !== 'merge')
        .map((environment) => ({
          repo: r.repo,
          environment,
        })),
    );
    const offset = targets.length ? (state?.next_deploy_offset ?? 0) % targets.length : 0;
    let examined = 0;
    for (const target of [...targets.slice(offset), ...targets.slice(0, offset)]) {
      if (spent() || MAX_REQUESTS - used < 2) break;
      examined += 1;
      used += 1;
      const deployments = await gh.deployments(target.repo, target.environment, signal);
      if (!Array.isArray(deployments) || deployments.length > 10) continue;
      for (const deployment of deployments.slice(0, 3)) {
        if (
          spent() ||
          !Number.isSafeInteger(deployment?.id) ||
          deployment.id < 1 ||
          !/^[0-9a-f]{40}$/i.test(deployment?.sha ?? '') ||
          deployment.environment !== target.environment
        )
          break;
        used += 1;
        const statuses = await gh.deploymentStatuses(target.repo, deployment.id, signal);
        if (!Array.isArray(statuses) || statuses.length > 10) break;
        const latest = statuses
          .filter((status) => Number.isFinite(Date.parse(status?.created_at ?? '')))
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        if (latest?.state !== 'success' || !Number.isFinite(Date.parse(latest.created_at ?? '')))
          continue;
        records.set(`deployment:${target.repo}#${deployment.id}`, {
          key: `deployment:${target.repo}#${deployment.id}`,
          kind: 'deployment',
          repo: target.repo,
          environment: target.environment,
          deployment_id: deployment.id,
          sha: deployment.sha.toLowerCase(),
          status_at: latest.created_at,
        });
        break;
      }
    }
    next.next_deploy_offset = targets.length
      ? (offset + Math.max(1, examined)) % targets.length
      : 0;
  }
  if (paused) {
    next.paused_until = paused;
    log('rate_low', { until: paused });
  }
  if (repos.length > 0) next.next_repo = (start + finished) % repos.length;
  log('github_read', { repos: repos.length, requests: used, prs: records.size });
  if (quota) records.set(quota.key, quota);
  return { records: [...records.values()], state: next };
}
