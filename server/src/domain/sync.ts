/**
 * The host collector's ingest, and the optional GitHub connection (owner
 * decision 49; BUILD_SPEC §5.35).
 *
 * - Docket stores no GitHub token and calls nothing outside itself.
 *   `tools/docket-sync` reads through the host's `gh` login and posts here.
 * - **A new source** adds one entry to `HANDLERS`: its settings, how to check a
 *   record, and how to store it. Records are idempotent by `key`: the same
 *   batch twice records no new status event (presence may refresh its clock).
 * - **Primary or related.** A PR is primary on a ticket only when its head branch
 *   names that one ticket, as a whole key. A key in its title or body, or a
 *   branch naming several tickets, is only ever related.
 * - Status is bookkeeping (`sync_sources`). Timestamp-only Orca audit renewals
 *   use the guarded quiet receipt path; category changes remain event-guarded.
 */
import {
  DEFAULT_BRANCH_EXEMPT,
  ToolError,
  findSecret,
  githubRecord,
  githubWorkflowRunSchema,
  hostGitRecord,
  hostWorktreeRecord,
  orcaPresenceRecord,
  orcaAuditRecord,
  resourceCleanupRecord,
  registerCleanupRecord,
  type GithubPrRecord,
  type GithubDeploymentRecord,
  type GithubRateLimitRecord,
  type GithubQueueRecord,
  type GithubQueueInventoryRecord,
  type GithubRecord,
  type GithubRepoRecord,
  type GithubWorkflowRun,
  type GithubSettingsResponse,
  type GithubState,
  type CardGithub,
  type HostGitRecord,
  type HostWorktreeRecord,
  type OrcaPresenceRecord,
  type OrcaAuditRecord,
  type ResourceCleanupRecord,
  type RegisterCleanupRecord,
  type ItemGithubResponse,
  type ItemPr,
  type PutGithubProjectBody,
  type SyncIngestBody,
  type SyncIngestResponse,
  type SyncSourceResponse,
} from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { ReadContext, ServiceDeps } from './contracts.js';
import {
  auditCategories,
  ensureAuditMarker,
  sameAuditCategories,
} from './audit-evidence-lifecycle.js';
import { keysInBranch, suggestedBranch } from './git-naming.js';
import { applyHostGitRecords } from './host-git.js';
import { applyHostRecords, hostProjects, hostRepoPath } from './host-worktrees.js';
import { applyTransitions } from './workflow/transitions.js';
import { reviewEnvFor } from './workflow/facts.js';
import { newId } from './ids.js';
import { constitutionRequest, manifestRequest } from './install-main.js';
import { activityRequest } from './run-activity.js';
import { headRequest } from './worktree-check.js';
import { alertPrFailure } from './messages.js';
import { requireItem } from './model.js';
import { branchLacksKey, projectGit } from './project-git.js';
import { radarRequest, reportedBranches } from './radar.js';
import {
  cleanupResources,
  cleanupTargets,
  currentCleanupRecord,
  currentRegisterCleanupRecord,
  legacyAbsentReceipt,
  registerCleanupTargets,
  type CleanupDetail,
} from './resource-cleanup.js';
import { SYSTEM_ACTOR, type WriteContext, type WritePath } from './write.js';

const GITHUB_SETTING = 'github_connection';
const STALE_MIN_MS = 15 * 60_000;
const STALE_INTERVALS = 3;
const TITLE_WITHHELD = 'Title withheld: it looks like it contains a secret';
const JOB_WITHHELD = 'Job name withheld';
const BRANCH_WITHHELD = 'withheld';
/** B76: a conflicting file whose name looks like a secret. */
const FILE_WITHHELD = '(a file name withheld: it looks like it contains a secret)';
const MAX_EVENT_OBJECTS = 50;
const MAX_CI_SNAPSHOTS = 200;
const QUEUE_WINDOW_MS = 60 * 60_000;
const MAX_QUEUE_BATCHES = 120;

type CiSnapshot = {
  head_sha: string | null;
  merged_sha: string | null;
  workflow_runs: GithubWorkflowRun[];
  observed_at: string;
  jobs_observed_at?: Partial<Record<GithubWorkflowRun['phase'], string>>;
};

type SourceDeliveryCiAttempt = NonNullable<GithubPrRecord['delivery_ci']>['attempts'][number];
type DeliveryCiAttempt =
  | SourceDeliveryCiAttempt
  | (Omit<SourceDeliveryCiAttempt, 'outcome'> & {
      outcome: 'superseded';
      superseded_at: string;
    });
type DeliveryCiSnapshot = {
  head_sha: string | null;
  merged_sha: string | null;
  attempts: DeliveryCiAttempt[];
  missing: 'none' | 'missing' | 'ambiguous' | 'truncated';
  observed_at: string;
};

type GithubRepoObservation = { last_sync_at?: string | null; error?: string | null };

type QueueBatch = GithubQueueRecord;
type QueueTransition = {
  repo: string;
  failed: boolean;
  job: string | null;
  runs: number[];
  episode_run_id: number | null;
};

function latestQueueTransition(db: Db, repo: string): QueueTransition | null {
  const row = db.sqlite
    .prepare(
      "SELECT data FROM events INDEXED BY events_item_type_seq WHERE item_id IS NULL AND type = 'github.merge_queue_health_changed' AND json_extract(data, '$.repo') = ? ORDER BY seq DESC LIMIT 1",
    )
    .get(repo.toLowerCase()) as { data: string } | undefined;
  return row ? (JSON.parse(row.data) as QueueTransition) : null;
}

/** Two consecutive observed batch heads with the same failed required job. */
export function githubMergeQueueTroubles(
  db: Db,
  now: string,
  inScope: (project: string) => boolean,
): { repo: string; job: string; runs: QueueBatch[]; episode_run_id: number }[] {
  if (!githubSourceFactsUsable(githubStatus(db, now))) return [];
  const detail = parseDetail(sourceRow(db, 'github'));
  const batches = (detail.queue_batches ?? []) as QueueBatch[];
  const inventories = (detail.queue_inventory ?? {}) as Record<string, GithubQueueInventoryRecord>;
  const connected = connectedRepos(db).filter(
    (repo) => repo.repo.toLowerCase() === 'eps5000/docket' && repo.projects.some(inScope),
  );
  const trouble: { repo: string; job: string; runs: QueueBatch[]; episode_run_id: number }[] = [];
  for (const repo of connected) {
    if (githubRepoStale(db, repo.repo, now)) continue;
    const inventory = inventories[repo.repo.toLowerCase()];
    const prior = latestQueueTransition(db, repo.repo);
    const recent = batches
      .filter(
        (batch) =>
          batch.repo.toLowerCase() === repo.repo.toLowerCase() &&
          Date.parse(now) - Date.parse(batch.completed_at) >= 0 &&
          Date.parse(now) - Date.parse(batch.completed_at) <= QUEUE_WINDOW_MS,
      )
      .sort((a, b) => b.number - a.number);
    const terminalNumbers = inventory?.complete
      ? inventory.numbers.filter(
          (number) => !(inventory.nonterminal_numbers ?? []).includes(number),
        )
      : [];
    const latest = recent.find((batch) => batch.number === terminalNumbers[0]);
    const second = recent.find((batch) => batch.number === terminalNumbers[1]);
    if (latest?.status === 'passed') continue;
    const same =
      latest?.status === 'failed' && second?.status === 'failed'
        ? latest.failed_jobs.find((job) =>
            second.failed_jobs.some((older) => older.name === job.name),
          )
        : undefined;
    if (same && latest && second) {
      let oldest = second;
      for (const batch of recent.filter((batch) => batch.number < second.number)) {
        if (batch.status !== 'failed' || !batch.failed_jobs.some((job) => job.name === same.name))
          break;
        oldest = batch;
      }
      trouble.push({
        repo: repo.repo,
        job: same.name,
        runs: [latest, second],
        episode_run_id:
          prior?.failed && prior.job === same.name && prior.episode_run_id
            ? prior.episode_run_id
            : oldest.run_id,
      });
      continue;
    }
    // A newly opened/pending or unread batch cannot clear an established failure.
    if (prior?.failed && prior.job && prior.runs.length >= 2) {
      const previousRuns = prior.runs.slice(0, 2).map((id) => recent.find((b) => b.run_id === id));
      if (
        previousRuns[0] &&
        previousRuns[1] &&
        !recent.some((batch) => batch.status === 'passed' && batch.number > previousRuns[0]!.number)
      )
        trouble.push({
          repo: repo.repo,
          job: prior.job,
          runs: [previousRuns[0], previousRuns[1]],
          episode_run_id: prior.episode_run_id ?? previousRuns[1].run_id,
        });
    }
  }
  return trouble;
}

function githubRepoObservationStale(
  fact: GithubRepoObservation | undefined,
  source: SourceRow | undefined,
  now: string,
): boolean {
  return (
    !fact?.last_sync_at ||
    !!fact.error ||
    !Number.isFinite(Date.parse(fact.last_sync_at)) ||
    Date.parse(now) - Date.parse(fact.last_sync_at) > staleAfter(source)
  );
}

function githubRepoStale(db: Db, repo: string, now: string): boolean {
  const source = sourceRow(db, 'github');
  const detail = parseDetail(source).repos as Record<string, GithubRepoObservation> | undefined;
  return githubRepoObservationStale(detail?.[repo.toLowerCase()], source, now);
}

function runsFromSnapshot(
  snapshot: CiSnapshot | undefined,
  headSha: string | null,
  stale: boolean,
  now: string,
): GithubWorkflowRun[] {
  if (stale) return [];
  if (
    !snapshot ||
    !headSha ||
    snapshot.head_sha !== headSha ||
    !Array.isArray(snapshot.workflow_runs) ||
    !Number.isFinite(Date.parse(snapshot.observed_at))
  )
    return [];
  return snapshot.workflow_runs.flatMap((raw) => {
    const parsed = githubWorkflowRunSchema.safeParse(raw);
    if (!parsed.success) return [];
    const run = parsed.data;
    if (
      Date.parse(now) - Date.parse(snapshot.observed_at) > STALE_MIN_MS &&
      run.status !== 'passed'
    )
      return [];
    return (run.phase === 'pr_head' && run.head_sha === headSha) ||
      (run.phase === 'main' && run.head_sha === snapshot.merged_sha)
      ? [run]
      : [];
  });
}

/** Exact workflow observations kept in bounded source bookkeeping, not PR check inference. */
export function observedGithubRuns(
  db: Db,
  prId: string,
  headSha: string | null,
  stale: boolean,
  now: string,
): GithubWorkflowRun[] {
  const detail = parseDetail(sourceRow(db, 'github'));
  const snapshots = detail.ci_by_pr as Record<string, CiSnapshot> | undefined;
  return runsFromSnapshot(snapshots?.[prId.toLowerCase()], headSha, stale, now);
}

/** Compact PR evidence for visible Work tickets and their Epics. */
export function cardGithubOf(
  db: Db,
  now: string,
  ticketIds: readonly string[],
  epicIds: readonly string[],
): { tickets: Map<string, CardGithub>; epics: Map<string, CardGithub> } {
  const tickets = new Map<string, CardGithub>();
  const epics = new Map<string, CardGithub>();
  if (ticketIds.length + epicIds.length === 0) return { tickets, epics };
  const ticketSet = new Set(ticketIds);
  const epicSet = new Set(epicIds);
  const status = githubStatus(db, now);
  const sourceStale = !githubSourceFactsUsable(status);
  const snapshots = parseDetail(sourceRow(db, 'github')).ci_by_pr as
    Record<string, CiSnapshot> | undefined;
  const repoStaleness = new Map<string, boolean>();
  const staleFor = (repo: string) => {
    const key = repo.toLowerCase();
    if (!repoStaleness.has(key)) repoStaleness.set(key, githubRepoStale(db, repo, now));
    return sourceStale || repoStaleness.get(key)!;
  };
  type CardPrRow = {
    item_id: string;
    epic_id: string | null;
    repo: string;
    number: number;
    state: CardGithub['state'];
    ci: CardGithub['checks_status'];
    head_sha: string | null;
    remote_updated_at: string;
  };
  const rows: CardPrRow[] = [];
  // Keep each query below SQLite's variable limit, including large Work lists.
  for (const [column, requested] of [
    ['l.item_id', [...ticketIds, ...epicIds]],
    ['i.epic_id', epicIds],
  ] as const) {
    const unique = [...new Set(requested)];
    for (let offset = 0; offset < unique.length; offset += 400) {
      const batch = unique.slice(offset, offset + 400);
      rows.push(
        ...(db.sqlite
          .prepare(
            `SELECT l.item_id, i.epic_id, p.repo, p.number, p.state, p.ci,
                    p.head_sha, p.remote_updated_at
             FROM github_pr_links l
             JOIN items i ON i.id = l.item_id
             JOIN github_prs p ON p.id = l.pr_id
             WHERE l.kind = 'primary' AND ${column} IN (${batch.map(() => '?').join(',')})`,
          )
          .all(...batch) as CardPrRow[]),
      );
    }
  }
  rows.sort(
    (a, b) => b.remote_updated_at.localeCompare(a.remote_updated_at) || b.number - a.number,
  );
  for (const row of rows) {
    const forTicket = ticketSet.has(row.item_id) && !tickets.has(row.item_id);
    const forEpic =
      (epicSet.has(row.item_id) && !epics.has(row.item_id)) ||
      (!!row.epic_id && epicSet.has(row.epic_id) && !epics.has(row.epic_id));
    if (!forTicket && !forEpic) continue;
    const stale = staleFor(row.repo);
    const value: CardGithub = {
      item_id: row.item_id,
      repo: row.repo,
      number: row.number,
      state: row.state,
      checks_status: row.ci,
      workflow_runs: runsFromSnapshot(
        snapshots?.[`${row.repo}#${row.number}`.toLowerCase()],
        row.head_sha,
        stale,
        now,
      ),
      stale,
    };
    if (ticketSet.has(row.item_id) && !tickets.has(row.item_id)) tickets.set(row.item_id, value);
    if (epicSet.has(row.item_id) && !epics.has(row.item_id)) epics.set(row.item_id, value);
    if (row.epic_id && epicSet.has(row.epic_id) && !epics.has(row.epic_id)) {
      epics.set(row.epic_id, value);
    }
  }
  return { tickets, epics };
}

export interface SyncService {
  source(r: ReadContext, name: string): SyncSourceResponse;
  ingest(
    write: WritePath,
    name: string,
    body: SyncIngestBody,
    hostVerified?: boolean,
  ): SyncIngestResponse;
  github(r: ReadContext): GithubSettingsResponse;
  setGithub(w: WriteContext, input: { enabled: boolean }): GithubSettingsResponse;
  setGithubProject(
    w: WriteContext,
    input: PutGithubProjectBody & { key: string },
  ): GithubSettingsResponse;
  itemGithub(r: ReadContext, id: string): ItemGithubResponse;
}

interface IngestCounts {
  accepted: number;
  changed: number;
  ignored: number;
  /** Presence heartbeat bookkeeping, applied outside the event-guarded write path. */
  refreshRunIds?: string[];
  /** Timestamp-only Orca renewals, revalidated in a quiet SQL transaction. */
  quietObservations?: OrcaAuditRecord[];
  /** DKT-779: a GitHub quota reading that leaves the dispatcher's decision as it is. */
  quietGithubRate?: GithubRateFact;
}

/** What one source needs on this side. */
interface SyncHandler<R> {
  settings(db: Db, config: Config, now: string): Record<string, unknown>;
  /** The valid records, with secret-looking text withheld. Invalid ones are counted as ignored. */
  clean(records: readonly unknown[], known: readonly string[]): { records: R[]; dropped: number };
  ingest(
    w: WriteContext,
    records: readonly R[],
    config: Config,
    hostVerified?: boolean,
  ): IngestCounts;
  /** Facts to keep beside the status, merged over what's there. */
  detail?(
    db: Db,
    records: readonly R[],
    previous: Record<string, unknown>,
    now: string,
    config: Config,
    hostVerified?: boolean,
  ): Record<string, unknown>;
}

// ---- Status ----

interface SourceRow {
  name: string;
  interval_ms: number | null;
  last_report_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  records_total: number;
  detail: string | null;
  created_at: string;
  updated_at: string;
}

const sourceRow = (db: Db, name: string) =>
  db.sqlite.prepare('SELECT * FROM sync_sources WHERE name = ?').get(name) as SourceRow | undefined;

const staleAfter = (row: SourceRow | undefined) =>
  Math.max(STALE_MIN_MS, (row?.interval_ms ?? 0) * STALE_INTERVALS);

const olderThan = (at: string | null | undefined, ms: number, now: number) =>
  !at || now - Date.parse(at) > ms;

const parseDetail = (row: SourceRow | undefined): Record<string, unknown> => {
  if (!row?.detail) return {};
  try {
    const parsed = JSON.parse(row.detail) as unknown;
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

function report(
  db: Db,
  name: string,
  run: SyncIngestBody['run'],
  accepted: number,
  detail: Record<string, unknown> | null,
  now: string,
): void {
  const before = sourceRow(db, name);
  const finished = run.ok && !run.partial;
  const failed = !run.ok && !run.partial;
  db.sqlite
    .prepare(
      `INSERT INTO sync_sources
         (name, interval_ms, last_report_at, last_success_at, last_error, records_total, detail, created_at, updated_at)
       VALUES (@name, @interval, @now, @success, @error, @accepted, @detail, @now, @now)
       ON CONFLICT(name) DO UPDATE SET
         interval_ms = @interval, last_report_at = @now, last_success_at = @success,
         last_error = @error, records_total = records_total + @accepted, detail = @detail,
         updated_at = @now`,
    )
    .run({
      name,
      interval: run.interval_ms,
      now,
      success: finished ? now : (before?.last_success_at ?? null),
      error: finished ? null : failed ? (run.error ?? 'error') : (before?.last_error ?? null),
      accepted,
      detail: detail ? JSON.stringify(detail) : (before?.detail ?? null),
    });
}

// ---- GitHub: settings ----

const githubEnabled = (db: Db): boolean => {
  const row = db.sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(GITHUB_SETTING) as
    { value: string | null } | undefined;
  if (!row?.value) return false;
  try {
    return (JSON.parse(row.value) as { enabled?: unknown }).enabled === true;
  } catch {
    return false;
  }
};

interface ConnectedRepo {
  repo: string;
  projects: string[];
}

/** Each repository set on a live project, once, ignoring case. */
function connectedRepos(db: Db): ConnectedRepo[] {
  const rows = db.sqlite
    .prepare(
      `SELECT g.project_key, g.github_repo FROM project_git g
       JOIN projects p ON p.key = g.project_key
       WHERE p.deleted_at IS NULL AND g.github_repo IS NOT NULL
       ORDER BY g.project_key`,
    )
    .all() as { project_key: string; github_repo: string }[];
  const byName = new Map<string, ConnectedRepo>();
  for (const row of rows) {
    const key = row.github_repo.toLowerCase();
    const entry = byName.get(key) ?? { repo: row.github_repo, projects: [] };
    entry.projects.push(row.project_key);
    byName.set(key, entry);
  }
  return [...byName.values()];
}

const GH_ERROR_STATES: Record<string, GithubState> = {
  gh_missing: 'gh_missing',
  gh_signed_out: 'gh_signed_out',
  rate_limited: 'rate_limited',
  network: 'network',
};

interface GithubStatus {
  enabled: boolean;
  state: GithubState;
  stale: boolean;
  last_sync_at: string | null;
  last_error: string | null;
}

function githubStatus(db: Db, nowIso: string): GithubStatus {
  const enabled = githubEnabled(db);
  const row = sourceRow(db, 'github');
  const now = Date.parse(nowIso);
  const limit = staleAfter(row);
  const last_sync_at = row?.last_success_at ?? null;
  const last_error = row?.last_error ?? null;
  const base = {
    enabled,
    last_sync_at,
    last_error,
    // Data this old is labeled everywhere it shows, whatever the reason.
    stale: last_sync_at !== null && olderThan(last_sync_at, limit, now),
  };
  if (!enabled) return { ...base, state: 'off', stale: false };
  if (connectedRepos(db).length === 0) return { ...base, state: 'no_repos' };
  if (olderThan(row?.last_report_at, limit, now)) return { ...base, state: 'helper_not_running' };
  if (last_error) return { ...base, state: GH_ERROR_STATES[last_error] ?? 'error' };
  return { ...base, state: last_sync_at ? 'connected' : 'helper_not_running' };
}

const githubSourceFactsUsable = (status: GithubStatus) =>
  status.enabled && !!status.last_sync_at && !status.stale && status.state === 'connected';

/** A primary PR's stored state is workflow evidence only while both source and repo are fresh. */
export function githubPrFactsUsable(db: Db, now: string, repo: string): boolean {
  return githubSourceFactsUsable(githubStatus(db, now)) && !githubRepoStale(db, repo, now);
}

/** Read-time health for Overview; a silent collector needs no successful ingest to be noticed. */
export function githubSyncTrouble(
  db: Db,
  now: string,
  inScope: (project: string) => boolean,
): { kind: 'auth' | 'collector'; since: string } | null {
  if (!githubEnabled(db)) return null;
  const repos = connectedRepos(db).filter((repo) => repo.projects.some(inScope));
  if (!repos.length) return null;
  const row = sourceRow(db, 'github');
  if (!row) return { kind: 'collector', since: 'initial' };
  if (row.last_error)
    return {
      kind: row.last_error === 'gh_signed_out' ? 'auth' : 'collector',
      since: row.last_success_at ?? row.created_at,
    };
  const status = githubStatus(db, now);
  if (!githubSourceFactsUsable(status))
    return { kind: 'collector', since: row.last_success_at ?? row.created_at };
  const detail = parseDetail(row).repos as Record<string, GithubRepoObservation> | undefined;
  for (const repo of repos) {
    const observed = detail?.[repo.repo.toLowerCase()];
    if (!githubRepoObservationStale(observed, row, now)) continue;
    return {
      kind: observed?.error === 'gh_signed_out' ? 'auth' : 'collector',
      since: observed?.last_sync_at ?? row.created_at,
    };
  }
  return null;
}

/** Emit one durable coordinator signal per unhealthy/clear transition, including silent stops. */
export function publishGithubSyncHealth(write: WritePath, now: string): boolean {
  const trouble = githubSyncTrouble(write.db, now, () => true);
  const source = sourceRow(write.db, 'github');
  const sourceUsable = githubSourceFactsUsable(githubStatus(write.db, now));
  const detail = parseDetail(source).repos as Record<string, GithubRepoObservation> | undefined;
  const unusableRepos = connectedRepos(write.db)
    .map((repo) => repo.repo.toLowerCase())
    .filter((repo) => githubRepoObservationStale(detail?.[repo], source, now))
    .sort();
  const signature = JSON.stringify({ source_usable: sourceUsable, unusable_repos: unusableRepos });
  const previous = write.db.sqlite
    .prepare(
      "SELECT json_extract(data, '$.failed') AS failed, json_extract(data, '$.signature') AS signature FROM events INDEXED BY events_item_type_seq WHERE item_id IS NULL AND type = 'github.sync_health_changed' ORDER BY seq DESC LIMIT 1",
    )
    .get() as { failed: number; signature: string | null } | undefined;
  if (!trouble && !previous?.failed) return false;
  if (previous?.signature === signature && !!previous.failed === !!trouble) return false;
  const fix =
    trouble?.kind === 'auth'
      ? 'restart Docket Sync or run gh auth login'
      : 'restart Docket Sync; if authentication failed, run gh auth login';
  write.run(
    {
      actor: SYSTEM_ACTOR,
      operation: 'github.sync_health_changed',
      args: { failed: !!trouble, category: trouble?.kind ?? 'clear' },
    },
    (w) =>
      w.event({
        type: 'github.sync_health_changed',
        summary: trouble ? `GitHub sync unhealthy; ${fix}` : 'GitHub sync problem cleared',
        data: {
          source: 'github',
          failed: !!trouble,
          fix: trouble ? fix : null,
          source_usable: sourceUsable,
          unusable_repos: unusableRepos,
          signature,
        },
      }),
  );
  return true;
}

/** One coordinator feed event when a repository enters or leaves repeated queue failure. */
export function publishGithubMergeQueueHealth(write: WritePath, now: string): boolean {
  const active = new Map(
    githubMergeQueueTroubles(write.db, now, () => true).map((row) => [row.repo.toLowerCase(), row]),
  );
  const repos = connectedRepos(write.db).map((row) => row.repo.toLowerCase());
  let changed = false;
  for (const repo of repos) {
    const prior = latestQueueTransition(write.db, repo);
    const row = active.get(repo);
    if (!!prior?.failed === !!row) continue;
    if (!row && !prior) continue;
    const sourceStale =
      !githubSourceFactsUsable(githubStatus(write.db, now)) || githubRepoStale(write.db, repo, now);
    const detail = parseDetail(sourceRow(write.db, 'github'));
    const inventory = (
      (detail.queue_inventory ?? {}) as Record<string, GithubQueueInventoryRecord>
    )[repo];
    const batches = (detail.queue_batches ?? []) as QueueBatch[];
    const latestTerminal = inventory?.numbers.find(
      (number) => !(inventory.nonterminal_numbers ?? []).includes(number),
    );
    const passed = batches.some(
      (batch) =>
        batch.repo.toLowerCase() === repo &&
        batch.number === latestTerminal &&
        batch.status === 'passed',
    );
    const clear_reason = row ? null : sourceStale ? 'stale' : passed ? 'passed' : 'expired';
    write.run(
      {
        actor: SYSTEM_ACTOR,
        operation: 'github.merge_queue_health_changed',
        args: { repo, failed: !!row, clear_reason },
      },
      (w) =>
        w.event({
          type: 'github.merge_queue_health_changed',
          summary: row
            ? `Merge queue repeatedly failed ${row.job} in ${repo}`
            : clear_reason === 'passed'
              ? `Merge queue passed in ${repo}; repeated failure cleared`
              : `Merge queue failure no longer current in ${repo} (${clear_reason})`,
          data: {
            source: 'github',
            repo,
            failed: !!row,
            job: row?.job ?? null,
            runs: row?.runs.map((run) => run.run_id) ?? [],
            episode_run_id: row?.episode_run_id ?? null,
            clear_reason,
          },
        }),
    );
    changed = true;
  }
  return changed;
}

function githubSettings(db: Db, now: string): GithubSettingsResponse {
  const status = githubStatus(db, now);
  const detail = parseDetail(sourceRow(db, 'github')).repos as
    Record<string, { last_sync_at?: string | null; error?: string | null }> | undefined;
  const repos = connectedRepos(db).map((r) => {
    const facts = detail?.[r.repo.toLowerCase()];
    return {
      repo: r.repo,
      projects: r.projects,
      last_sync_at: facts?.last_sync_at ?? null,
      error: facts?.error ?? null,
    };
  });
  const projects = (
    db.sqlite
      .prepare('SELECT key, name FROM projects WHERE deleted_at IS NULL ORDER BY key')
      .all() as { key: string; name: string }[]
  ).map((p) => ({ key: p.key, name: p.name, ...projectGit(db, p.key) }));
  return { ...status, repos, projects, default_exempt: [...DEFAULT_BRANCH_EXEMPT] };
}

// ---- GitHub: ingest ----

const isMergeQueuePr = (r: Pick<GithubPrRecord, 'title' | 'head_branch'>) =>
  /^merge queue:/i.test(r.title) || /^mergify\/merge-queue\//i.test(r.head_branch);

interface KeyTarget {
  id: string;
  project: string;
}

/** Every ticket's ID and imported Jira key in these projects, upper-cased. */
function keyIndex(db: Db, projects: readonly string[]): Map<string, KeyTarget> {
  const index = new Map<string, KeyTarget>();
  if (projects.length === 0) return index;
  const rows = db.sqlite
    .prepare(
      `SELECT id, jira_key, project_key FROM items WHERE project_key IN (${projects.map(() => '?').join(', ')})`,
    )
    .all(...projects) as { id: string; jira_key: string | null; project_key: string }[];
  for (const row of rows) {
    if (row.jira_key) {
      index.set(row.jira_key.toUpperCase(), { id: row.id, project: row.project_key });
    }
  }
  // Set last, so an item's own ID wins over another item's Jira key.
  for (const row of rows) {
    index.set(row.id.toUpperCase(), { id: row.id, project: row.project_key });
  }
  return index;
}

/** The run on this ticket with this branch, or else the lead active when the PR opened. */
function runFor(db: Db, itemId: string, branch: string, openedAt: string): string | null {
  const byBranch = db.sqlite
    .prepare(
      `SELECT id FROM runs WHERE item_id = ? AND is_lead = 1
         AND json_extract(workspace, '$.branch') = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(itemId, branch) as { id: string } | undefined;
  if (byBranch) return byBranch.id;
  const byTime = db.sqlite
    .prepare(
      `SELECT id FROM runs WHERE item_id = @item AND is_lead = 1 AND created_at <= @at
         AND (state IN ('open', 'needs_input', 'parked') OR last_signal_at >= @at)
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get({ item: itemId, at: openedAt }) as { id: string } | undefined;
  return byTime?.id ?? null;
}

/** Which tickets this PR belongs to. At most one is primary. */
export function linksFor(
  record: Pick<GithubPrRecord, 'head_branch' | 'related_keys'>,
  lookup: (key: string) => string | undefined,
): { primary: string | null; related: string[] } {
  const inBranch = [...new Set(keysInBranch(record.head_branch).flatMap((k) => lookup(k) ?? []))];
  const primary = inBranch.length === 1 ? inBranch[0]! : null;
  const related = new Set([
    ...(primary ? [] : inBranch),
    ...record.related_keys.flatMap((k) => lookup(k.toUpperCase()) ?? []),
  ]);
  if (primary) related.delete(primary);
  return { primary, related: [...related].sort() };
}

const PR_FIELDS = [
  'title',
  'head_branch',
  'state',
  'draft',
  'head_sha',
  'merged_sha',
  'base_branch',
  'default_branch',
  'merged_at',
  'ci',
  'opened_at',
  'remote_updated_at',
] as const;

function storePr(
  w: WriteContext,
  id: string,
  record: GithubPrRecord,
): boolean | 'failed' | 'pushed' {
  const before = w.get('github_prs', id);
  const failed =
    record.ci === 'failed' && (before?.ci !== 'failed' || before.head_sha !== record.head_sha);
  const fact = (f: (typeof PR_FIELDS)[number]) =>
    f === 'merged_sha' || f === 'base_branch' || f === 'default_branch'
      ? (record[f] ?? null)
      : record[f];
  const fields = Object.fromEntries(PR_FIELDS.map((f) => [f, fact(f)]));
  if (!before) {
    w.insert('github_prs', { id, repo: record.repo, number: record.number, ...fields });
    return failed ? 'failed' : true;
  }
  const changed = PR_FIELDS.filter((f) => {
    const old = f === 'draft' ? Boolean(before[f]) : before[f];
    return old !== fact(f);
  });
  if (changed.length === 0) return false;
  w.update('github_prs', id, Object.fromEntries(changed.map((f) => [f, fact(f)])));
  if (failed) return 'failed';
  return before.head_sha && record.head_sha && changed.includes('head_sha') ? 'pushed' : true;
}

/**
 * DKT-366 (decision dec_01M9FAT07HZCENC2HM1QJSPA1R): `additions` set marks a
 * PR whose queue facts were collected, so it is written only together with
 * the PR's whole queue-event set. Null in all three (the helper could not
 * collect them) clears them, so the PR reads as unavailable again. A record
 * without all three (an older collector, or a mixed record) leaves whatever
 * is stored; a new PR then reads as unavailable.
 */
function storeQueueFacts(w: WriteContext, prId: string, record: GithubPrRecord): boolean | string {
  const { additions, deletions, queue_events } = record;
  const cleared = additions === null && deletions === null && queue_events === null;
  const collected = additions != null && deletions != null && queue_events != null;
  if (!cleared && !collected) return false;
  const events = queue_events ?? [];
  const pr = w.get('github_prs', prId)!;
  let changed = false;
  if (pr.additions !== additions || pr.deletions !== deletions) {
    w.update('github_prs', prId, { additions: additions ?? null, deletions: deletions ?? null });
    changed = true;
  }
  const stored = w.db.sqlite
    .prepare('SELECT id, kind, at, source FROM github_pr_queue_events WHERE pr_id = ? ORDER BY id')
    .all(prId) as { id: string; kind: string; at: string; source: string }[];
  const wanted = [...events].sort((a, b) => a.at.localeCompare(b.at));
  const same =
    stored.length === wanted.length &&
    stored.every(
      (row, i) =>
        row.kind === wanted[i]!.kind &&
        row.at === wanted[i]!.at &&
        row.source === wanted[i]!.source,
    );
  if (same) return changed;
  for (const row of stored) w.remove('github_pr_queue_events', row.id);
  // Ordinal ids keep the timeline order for events in the same second.
  wanted.forEach((event, i) =>
    w.insert('github_pr_queue_events', {
      id: `${prId}|${String(i).padStart(3, '0')}`,
      pr_id: prId,
      kind: event.kind,
      at: event.at,
      source: event.source,
    }),
  );
  // Only a new, still outstanding exit matters. A later entry supersedes it.
  const last = wanted.at(-1);
  return last?.kind === 'left' && !stored.some((e) => e.kind === 'left' && e.at === last.at)
    ? last.at
    : true;
}

function storeLinks(
  w: WriteContext,
  prId: string,
  record: GithubPrRecord,
  wanted: { primary: string | null; related: string[] },
  touched: Set<string>,
): boolean {
  const existing = w.db.sqlite
    .prepare('SELECT id, item_id, kind FROM github_pr_links WHERE pr_id = ?')
    .all(prId) as { id: string; item_id: string; kind: 'primary' | 'related' }[];
  const next = new Map<string, 'primary' | 'related'>(wanted.related.map((id) => [id, 'related']));
  if (wanted.primary) next.set(wanted.primary, 'primary');
  let changed = false;
  for (const link of existing) {
    const kind = next.get(link.item_id);
    if (!kind) {
      w.remove('github_pr_links', link.id);
    } else if (kind !== link.kind) {
      w.update('github_pr_links', link.id, { kind });
    } else {
      next.delete(link.item_id);
      continue;
    }
    next.delete(link.item_id);
    touched.add(link.item_id);
    changed = true;
  }
  for (const [itemId, kind] of next) {
    w.insert('github_pr_links', {
      id: `${prId}|${itemId}`,
      pr_id: prId,
      item_id: itemId,
      kind,
      run_id: runFor(w.db, itemId, record.head_branch, record.opened_at),
    });
    touched.add(itemId);
    changed = true;
  }
  return changed;
}

/**
 * DKT-779: the dispatcher holds new starts while GitHub's quota is below this
 * (dispatcher.ts, BUILD_SPEC Limits). Storing only commits an event when a
 * reading changes that decision, so the commit bus runs a pass.
 */
const GITHUB_HOLD_BELOW = 500;
/** GitHub's quota window is one hour: a later reset is a wrong clock or field. */
const GITHUB_RESET_MAX_MS = 2 * 60 * 60_000;
const FUTURE_SKEW_MS = 5 * 60_000;

interface GithubRateFact {
  value_json: string;
  reset_at: string;
  observed_at: string;
}

/** One github capacity fact, updated in place. `quiet` leaves the hold decision as it is. */
function storeGithubRate(
  w: WriteContext,
  record: GithubRateLimitRecord,
): { outcome: 'ignored' } | { outcome: 'changed' } | { outcome: 'quiet'; fact: GithubRateFact } {
  const observed = Date.parse(record.observed_at);
  const reset = Date.parse(record.reset_at);
  if (
    !(reset > observed) ||
    reset - observed > GITHUB_RESET_MAX_MS ||
    observed > Date.parse(w.now) + FUTURE_SKEW_MS
  )
    return { outcome: 'ignored' };
  const row = w.db.sqlite
    .prepare(
      "SELECT id, value_json, reset_at, observed_at FROM capacity_facts WHERE kind = 'github' AND key = 'graphql'",
    )
    .get() as
    { id: string; value_json: string; reset_at: string | null; observed_at: string } | undefined;
  if (row && !(observed > Date.parse(row.observed_at))) return { outcome: 'ignored' };
  const fact: GithubRateFact = {
    value_json: JSON.stringify({ remaining: record.remaining }),
    reset_at: new Date(reset).toISOString(),
    observed_at: new Date(observed).toISOString(),
  };
  if (!row) {
    w.insert('capacity_facts', {
      // The only github row: (kind, key) is unique, so a fixed id is enough.
      id: 'cf_github_graphql',
      kind: 'github',
      key: 'graphql',
      ...fact,
    });
    return { outcome: 'changed' };
  }
  let before: unknown;
  try {
    before = (JSON.parse(row.value_json) as { remaining?: unknown }).remaining;
  } catch {
    before = undefined;
  }
  const holding = record.remaining < GITHUB_HOLD_BELOW;
  if (
    typeof before !== 'number' ||
    before < GITHUB_HOLD_BELOW !== holding ||
    (holding && row.reset_at !== fact.reset_at)
  ) {
    w.update('capacity_facts', row.id, { ...fact });
    return { outcome: 'changed' };
  }
  return { outcome: 'quiet', fact };
}

/**
 * Freshness only: the reading moved, the decision did not. No event, by design.
 * Runs in the IMMEDIATE transaction that checked the row in `storeGithubRate`.
 */
function refreshGithubRate(db: Db, fact: GithubRateFact, now: string): void {
  db.sqlite
    .prepare(
      `UPDATE capacity_facts SET value_json = ?, reset_at = ?, observed_at = ?, updated_at = ?
       WHERE kind = 'github' AND key = 'graphql'`,
    )
    .run(fact.value_json, fact.reset_at, fact.observed_at, now);
}

const githubHandler: SyncHandler<GithubRecord> = {
  settings(db) {
    return {
      enabled: githubEnabled(db),
      repos: connectedRepos(db).map((r) => ({
        repo: r.repo,
        projects: r.projects,
        environments: [...new Set(r.projects.map((p) => reviewEnvFor(db, p)))].filter(
          (env) => env !== 'merge',
        ),
      })),
    };
  },

  clean(raw, known) {
    const records: GithubRecord[] = [];
    let dropped = 0;
    for (const entry of raw) {
      const parsed = githubRecord.safeParse(entry);
      if (!parsed.success) {
        dropped += 1;
        continue;
      }
      const record = parsed.data;
      if (record.kind === 'repo') {
        if (record.key === `repo:${record.repo}`) records.push(record);
        else dropped += 1;
        continue;
      }
      if (record.kind === 'rate_limit') {
        records.push(record);
        continue;
      }
      if (record.kind === 'deployment') {
        if (record.key === `deployment:${record.repo}#${record.deployment_id}`)
          records.push(record);
        else dropped += 1;
        continue;
      }
      if (record.kind === 'queue') {
        if (
          record.key !== `queue:${record.repo}#${record.number}` ||
          findSecret(record.head_branch, { known }) ||
          record.failed_jobs.some((job) => findSecret(job.name, { known }))
        ) {
          dropped += 1;
          continue;
        }
        records.push(record);
        continue;
      }
      if (record.kind === 'queue_inventory') {
        if (
          record.key !== `queue-inventory:${record.repo}` ||
          new Set(record.numbers).size !== record.numbers.length ||
          record.nonterminal_numbers.some((number) => !record.numbers.includes(number))
        ) {
          dropped += 1;
          continue;
        }
        records.push(record);
        continue;
      }
      if (record.key !== `${record.repo}#${record.number}` || isMergeQueuePr(record)) {
        dropped += 1;
        continue;
      }
      records.push({
        ...record,
        title: findSecret(record.title, { known }) ? TITLE_WITHHELD : record.title,
        head_branch: findSecret(record.head_branch, { known })
          ? BRANCH_WITHHELD
          : record.head_branch,
        related_keys: record.related_keys.filter((k) => !findSecret(k, { known })),
        workflow_runs: record.workflow_runs?.map((run) => ({
          ...run,
          ...(run.jobs
            ? {
                jobs: {
                  ...run.jobs,
                  names: run.jobs.names.map((name) =>
                    findSecret(name, { known }) ? JOB_WITHHELD : name,
                  ),
                },
              }
            : {}),
        })),
      });
    }
    return { records, dropped };
  },

  ingest(w, records, config) {
    const counts: IngestCounts = { accepted: 0, changed: 0, ignored: 0 };
    const prs = records.filter((r): r is GithubPrRecord => r.kind === 'pr');
    const deployments = records.filter((r): r is GithubDeploymentRecord => r.kind === 'deployment');
    const rates = records.filter((r): r is GithubRateLimitRecord => r.kind === 'rate_limit');
    if (!githubEnabled(w.db))
      return { ...counts, ignored: prs.length + deployments.length + rates.length };
    let quietGithubRate: GithubRateFact | undefined;
    for (const record of rates) {
      const stored = storeGithubRate(w, record);
      if (stored.outcome === 'ignored') {
        counts.ignored += 1;
        continue;
      }
      counts.accepted += 1;
      if (stored.outcome === 'changed') counts.changed += 1;
      else quietGithubRate = stored.fact;
    }
    const repos = new Map(connectedRepos(w.db).map((r) => [r.repo.toLowerCase(), r]));
    const index = keyIndex(w.db, [...new Set([...repos.values()].flatMap((r) => r.projects))]);
    const touched = new Set<string>();
    for (const record of prs) {
      const connected = repos.get(record.repo.toLowerCase());
      if (!connected) {
        counts.ignored += 1;
        continue;
      }
      counts.accepted += 1;
      // One row per PR, however the repository's name was cased.
      const prId = `${connected.repo}#${record.number}`;
      const canonical = { ...record, repo: connected.repo };
      const lookup = (key: string) => {
        const target = index.get(key);
        return target && connected.projects.includes(target.project) ? target.id : undefined;
      };
      const rowChanged = storePr(w, prId, canonical);
      const queueChanged = storeQueueFacts(w, prId, canonical);
      const prChanged = queueChanged || rowChanged;
      const links = linksFor(record, lookup);
      const linksChanged = storeLinks(w, prId, canonical, links, touched);
      // A comment can change without changing the head or any stored PR field.
      const cancellation =
        links.primary &&
        record.state === 'open' &&
        !record.merged_at &&
        record.queue_request_cancelled &&
        alertPrFailure(w, links.primary, canonical, 'cancelled', record.queue_request_cancelled);
      if (prChanged || linksChanged || cancellation) counts.changed += 1;
      if (prChanged) {
        if (links.primary && record.state !== 'merged' && !record.merged_at) {
          if (rowChanged === 'failed' && record.state === 'open')
            alertPrFailure(w, links.primary, canonical, 'checks');
          if (typeof queueChanged === 'string' && !record.queue_request_cancelled)
            alertPrFailure(
              w,
              links.primary,
              canonical,
              rowChanged === 'pushed' ? 'push' : 'queue',
              queueChanged,
            );
        }
        for (const row of w.db.sqlite
          .prepare('SELECT item_id FROM github_pr_links WHERE pr_id = ?')
          .all(prId) as { item_id: string }[]) {
          touched.add(row.item_id);
        }
      }
    }
    for (const record of deployments) {
      const connected = repos.get(record.repo.toLowerCase());
      const statusAt = Date.parse(record.status_at);
      if (!connected || !Number.isFinite(statusAt) || statusAt > Date.parse(w.now) + 5 * 60_000) {
        counts.ignored += 1;
        continue;
      }
      const deployedPr = w.db.sqlite
        .prepare(
          `SELECT merged_at, default_branch FROM github_prs WHERE lower(repo) = ?
           AND lower(merged_sha) = ? AND state = 'merged' AND base_branch = default_branch
           AND merged_at IS NOT NULL LIMIT 1`,
        )
        .get(record.repo.toLowerCase(), record.sha.toLowerCase()) as
        { merged_at: string; default_branch: string } | undefined;
      if (
        !deployedPr ||
        !Number.isFinite(Date.parse(deployedPr.merged_at)) ||
        statusAt < Date.parse(deployedPr.merged_at)
      ) {
        counts.ignored += 1;
        continue;
      }
      counts.accepted += 1;
      for (const project of connected.projects) {
        if (reviewEnvFor(w.db, project) !== record.environment) continue;
        const candidates = w.db.sqlite
          .prepare(
            `SELECT DISTINCT i.id, p.merged_sha, p.merged_at FROM items i
             JOIN github_pr_links l ON l.item_id = i.id AND l.kind = 'primary'
             JOIN github_prs p ON p.id = l.pr_id
             WHERE i.project_key = ? AND i.status NOT IN ('canceled')
               AND i.type IN ('Implementation', 'Bug')
               AND p.state = 'merged' AND lower(p.repo) = ?
               AND p.base_branch = p.default_branch AND p.default_branch = ?
               AND p.merged_sha IS NOT NULL AND p.merged_at IS NOT NULL
               AND p.id = (SELECT latest.id FROM github_pr_links recent
                 JOIN github_prs latest ON latest.id = recent.pr_id
                 WHERE recent.item_id = i.id AND recent.kind = 'primary'
                 ORDER BY latest.remote_updated_at DESC, latest.number DESC LIMIT 1)`,
          )
          .all(project, record.repo.toLowerCase(), deployedPr.default_branch) as {
          id: string;
          merged_sha: string;
          merged_at: string;
        }[];
        for (const ticket of candidates) {
          const ticketAt = Date.parse(ticket.merged_at);
          if (
            !Number.isFinite(ticketAt) ||
            !(
              ticket.merged_sha.toLowerCase() === record.sha.toLowerCase() ||
              ticketAt < Date.parse(deployedPr.merged_at)
            )
          )
            continue;
          const already = w.db.sqlite
            .prepare(
              `SELECT 1 FROM artifacts WHERE item_id = ? AND kind = 'deploy'
               AND provenance = 'observed' AND label = ? AND state = 'success' LIMIT 1`,
            )
            .get(ticket.id, record.environment);
          if (already) continue;
          w.insert('artifacts', {
            id: newId('art', Date.parse(w.now)),
            item_id: ticket.id,
            kind: 'deploy',
            label: record.environment,
            url: `https://api.github.com/repos/${connected.repo}/deployments/${record.deployment_id}/statuses`,
            state: 'success',
            provenance: 'observed',
            run_id: null,
          });
          touched.add(ticket.id);
          counts.changed += 1;
        }
      }
    }
    if (counts.changed > 0) {
      const seq = w.event({
        type: 'sync.ingested',
        summary: `GitHub sync: ${counts.changed} record${counts.changed === 1 ? '' : 's'} changed`,
        data: { source: 'github', changed: counts.changed, ignored: counts.ignored },
        // Too many to name: no objects, so open screens refresh every ticket's panel.
        objects:
          touched.size <= MAX_EVENT_OBJECTS
            ? [...touched].map((id) => ({ kind: 'item' as const, id }))
            : [],
      });
      if (config.engineWrites.includes('build'))
        applyTransitions(w, [...touched], { event_seq: seq }, w.now, config);
    }
    return quietGithubRate ? { ...counts, quietGithubRate } : counts;
  },

  detail(db, records, previous, now) {
    const repos = {
      ...((previous.repos ?? {}) as Record<
        string,
        { last_sync_at: string | null; error: string | null }
      >),
    };
    for (const record of records) {
      if (record.kind !== 'repo') continue;
      const r: GithubRepoRecord = record;
      const key = r.repo.toLowerCase();
      repos[key] = {
        last_sync_at: r.ok ? r.at : (repos[key]?.last_sync_at ?? null),
        error: r.ok ? null : r.error,
      };
    }
    // Only repositories a project still has, so this can't grow without bound.
    const connected = new Set(connectedRepos(db).map((r) => r.repo.toLowerCase()));
    const kept = Object.fromEntries(Object.entries(repos).filter(([k]) => connected.has(k)));
    const snapshots = {
      ...((previous.ci_by_pr ?? {}) as Record<string, CiSnapshot>),
    };
    const deliverySnapshots = {
      ...((previous.delivery_ci_by_pr ?? {}) as Record<string, DeliveryCiSnapshot>),
    };
    const queueByBatch = new Map<string, QueueBatch>(
      ((previous.queue_batches ?? []) as QueueBatch[]).map((batch) => [
        `${batch.repo.toLowerCase()}#${batch.number}`,
        batch,
      ]),
    );
    const queueInventory = {
      ...((previous.queue_inventory ?? {}) as Record<string, GithubQueueInventoryRecord>),
    };
    for (const record of records) {
      if (record.kind === 'queue_inventory') {
        const key = record.repo.toLowerCase();
        const at = Date.parse(record.at);
        if (!connected.has(key) || !Number.isFinite(at) || at > Date.parse(now) + 5 * 60_000)
          continue;
        const old = queueInventory[key];
        if (!old || at >= Date.parse(old.at)) queueInventory[key] = record;
        continue;
      }
      if (record.kind === 'queue') {
        if (!connected.has(record.repo.toLowerCase())) continue;
        const at = Date.parse(record.completed_at);
        const observed = Date.parse(record.observed_at);
        if (
          !Number.isFinite(at) ||
          !Number.isFinite(observed) ||
          at > Date.parse(now) + 5 * 60_000 ||
          observed > Date.parse(now) + 5 * 60_000
        )
          continue;
        const key = `${record.repo.toLowerCase()}#${record.number}`;
        const old = queueByBatch.get(key);
        if (
          !old ||
          at > Date.parse(old.completed_at) ||
          (at === Date.parse(old.completed_at) && record.attempt >= old.attempt)
        )
          queueByBatch.set(key, record);
        continue;
      }
      if (record.kind !== 'pr') continue;
      const id = `${record.repo}#${record.number}`.toLowerCase();
      const prior = snapshots[id];
      const priorDelivery = deliverySnapshots[id];
      const sameIdentity = priorDelivery?.head_sha === record.head_sha;
      if (record.delivery_ci) {
        const byAttempt = new Map<string, DeliveryCiAttempt>();
        if (sameIdentity)
          for (const attempt of priorDelivery.attempts.filter(
            (entry) => entry.phase === 'pr_head' || entry.head_sha === (record.merged_sha ?? null),
          ))
            byAttempt.set(`${attempt.phase}/${attempt.run_id}/${attempt.attempt}`, attempt);
        for (const attempt of record.delivery_ci.attempts) {
          // GitHub lists only the latest run attempt. Seeing a higher attempt
          // proves an earlier pending observation is no longer pending, but
          // it does not reveal that attempt's terminal outcome or duration.
          for (const [priorKey, priorAttempt] of byAttempt) {
            if (
              priorAttempt.phase === attempt.phase &&
              priorAttempt.run_id === attempt.run_id &&
              priorAttempt.attempt < attempt.attempt &&
              priorAttempt.outcome === 'pending'
            )
              byAttempt.set(priorKey, {
                ...priorAttempt,
                outcome: 'superseded',
                superseded_at: attempt.observed_at,
                jobs_complete: false,
              });
          }
          const key = `${attempt.phase}/${attempt.run_id}/${attempt.attempt}`;
          const old = byAttempt.get(key);
          // A complete terminal job page is immutable evidence for this exact
          // attempt. A later pass without a job read must not erase it.
          byAttempt.set(
            key,
            old?.outcome === 'superseded' && attempt.outcome === 'pending'
              ? old
              : old?.jobs_complete && !attempt.jobs_complete && old.outcome === attempt.outcome
                ? {
                    ...old,
                    observed_at: attempt.observed_at,
                    terminal_at: attempt.terminal_at ?? old.terminal_at,
                  }
                : attempt,
          );
        }
        deliverySnapshots[id] = {
          head_sha: record.head_sha,
          merged_sha: record.merged_sha ?? null,
          attempts: [...byAttempt.values()]
            .sort((a, b) => b.observed_at.localeCompare(a.observed_at))
            .slice(0, 12),
          missing: record.delivery_ci.missing ?? 'missing',
          observed_at: now,
        };
      } else if (priorDelivery && !sameIdentity) {
        delete deliverySnapshots[id];
      }
      if (record.workflow_runs !== undefined) {
        const phases = new Map(record.workflow_runs.map((run) => [run.phase, run] as const));
        const jobsObservedAt: CiSnapshot['jobs_observed_at'] = {};
        const workflowRuns = [...phases.values()].map((run) => {
          if (run.jobs) {
            jobsObservedAt[run.phase] = run.jobs.observed_at ?? now;
            return {
              ...run,
              jobs: { ...run.jobs, observed_at: jobsObservedAt[run.phase] },
            };
          }
          const old =
            prior?.head_sha === record.head_sha && prior.merged_sha === (record.merged_sha ?? null)
              ? prior.workflow_runs.find(
                  (entry) =>
                    entry.phase === run.phase &&
                    entry.run_id === run.run_id &&
                    entry.attempt === run.attempt &&
                    entry.head_sha === run.head_sha &&
                    entry.status === run.status,
                )
              : undefined;
          const observed = prior?.jobs_observed_at?.[run.phase];
          const age = Date.parse(now) - Date.parse(observed ?? '');
          if (!old?.jobs || !observed || !Number.isFinite(age) || age < 0 || age > STALE_MIN_MS)
            return run;
          jobsObservedAt[run.phase] = observed;
          return {
            ...run,
            jobs: old.jobs,
            ...(old.completed_at ? { completed_at: old.completed_at } : {}),
          };
        });
        snapshots[id] = {
          head_sha: record.head_sha,
          merged_sha: record.merged_sha ?? null,
          workflow_runs: workflowRuns,
          observed_at: now,
          jobs_observed_at: jobsObservedAt,
        };
      } else if (
        prior &&
        (prior.head_sha !== record.head_sha || prior.merged_sha !== (record.merged_sha ?? null))
      ) {
        delete snapshots[id];
      }
    }
    const bounded = Object.fromEntries(
      Object.entries(snapshots)
        .filter(([id]) => [...connected].some((repo) => id.toLowerCase().startsWith(`${repo}#`)))
        .sort((a, b) => b[1].observed_at.localeCompare(a[1].observed_at))
        .slice(0, MAX_CI_SNAPSHOTS),
    );
    const boundedDelivery = Object.fromEntries(
      Object.entries(deliverySnapshots)
        .filter(([id]) => [...connected].some((repo) => id.startsWith(`${repo}#`)))
        .sort((a, b) => b[1].observed_at.localeCompare(a[1].observed_at))
        .slice(0, MAX_CI_SNAPSHOTS),
    );
    const queue_batches = [...queueByBatch.values()]
      .filter(
        (batch) =>
          connected.has(batch.repo.toLowerCase()) &&
          Date.parse(now) - Date.parse(batch.completed_at) <= QUEUE_WINDOW_MS,
      )
      .sort((a, b) => b.completed_at.localeCompare(a.completed_at) || b.number - a.number)
      .slice(0, MAX_QUEUE_BATCHES);
    return {
      ...previous,
      repos: kept,
      ci_by_pr: bounded,
      delivery_ci_by_pr: boundedDelivery,
      queue_batches,
      queue_inventory: Object.fromEntries(
        Object.entries(queueInventory).filter(([repo]) => connected.has(repo)),
      ),
    };
  },
};

/**
 * The host helper's worktree facts (B68). They change on every pass, so they're
 * bookkeeping beside the source's status: no row changes here and no event.
 */
const worktreesHandler: SyncHandler<HostWorktreeRecord> = {
  settings(db, config) {
    const projects = hostProjects(db).flatMap((p) => {
      const host_path = hostRepoPath(config, p.repo_path);
      return host_path ? [{ ...p, host_path }] : [];
    });
    return { enabled: projects.length > 0, projects };
  },

  clean(raw, known) {
    const records: HostWorktreeRecord[] = [];
    let dropped = 0;
    for (const entry of raw) {
      const parsed = hostWorktreeRecord.safeParse(entry);
      if (!parsed.success) {
        dropped += 1;
        continue;
      }
      const record = parsed.data;
      if (record.kind === 'scan') {
        if (
          record.key !== `scan:${record.project}:${record.scan_id}` ||
          findSecret(record.repo_path, { known })
        ) {
          dropped += 1;
          continue;
        }
        const leaks = record.main_path && findSecret(record.main_path, { known });
        records.push({
          ...record,
          main_path: leaks ? null : record.main_path,
          // One spelling of a time, because these are compared as text.
          checked_at: new Date(record.checked_at).toISOString(),
        });
        continue;
      }
      // A path is the row's identity, so it's left out rather than altered. Its scan then
      // has fewer rows than it says, which makes it partial, so nothing is removed.
      if (
        !record.key.startsWith(`tree:${record.project}:${record.scan_id}:`) ||
        findSecret(record.path, { known })
      ) {
        dropped += 1;
        continue;
      }
      records.push({
        ...record,
        branch:
          record.branch && findSecret(record.branch, { known }) ? BRANCH_WITHHELD : record.branch,
        last_git_at: record.last_git_at ? new Date(record.last_git_at).toISOString() : null,
      });
    }
    return { records, dropped };
  },

  ingest: (_w, records) => ({ accepted: records.length, changed: 0, ignored: 0 }),

  detail: (db, records, previous, now) =>
    applyHostRecords(previous, records, hostProjects(db), now),
};

/**
 * B76: every git read Docket needs, made by the helper on the host. The
 * settings say what to read; the facts are bookkeeping beside the source's
 * status, like the worktree facts. A record naming a secret-looking branch is
 * left out (so that read stays unknown), and a secret-looking conflicting file
 * is withheld by name, so the count stays true.
 */
/** DKT-60 FR-207: the constitution path recorded at the kit approval, if any. */
function constitutionPathOf(db: Db, project: string): string | null {
  const row = db.sqlite
    .prepare('SELECT constitution_path FROM projects WHERE key = ?')
    .get(project) as { constitution_path: string | null } | undefined;
  return row?.constitution_path ?? null;
}

const gitHandler: SyncHandler<HostGitRecord> = {
  settings(db, config, now) {
    const commits = activityRequest(db, config, now);
    const projects = hostProjects(db).flatMap((p) => {
      const host_path = hostRepoPath(config, p.repo_path);
      if (!host_path) return [];
      return [
        {
          ...p,
          host_path,
          items: radarRequest(db, p.key, now),
          commits: commits.get(p.key) ?? [],
          heads: headRequest(db, p.key, now),
          manifests: manifestRequest(),
          // DKT-60 FR-209: the constitution's "based on Docket starter X" line, read-only.
          constitution: constitutionRequest(constitutionPathOf(db, p.key)),
        },
      ];
    });
    return { enabled: projects.length > 0, projects };
  },

  clean(raw, known) {
    const records: HostGitRecord[] = [];
    let dropped = 0;
    const leaks = (s: string | null | undefined) => !!s && !!findSecret(s, { known });
    const withheld = (files: string[]) => files.map((f) => (leaks(f) ? FILE_WITHHELD : f));
    for (const entry of raw) {
      const parsed = hostGitRecord.safeParse(entry);
      if (
        !parsed.success ||
        !parsed.data.key.startsWith(
          `${parsed.data.kind}:${parsed.data.project}:${parsed.data.pass_id}`,
        )
      ) {
        dropped += 1;
        continue;
      }
      const r = parsed.data;
      switch (r.kind) {
        case 'pass':
          if (leaks(r.repo_path)) {
            dropped += 1;
            continue;
          }
          records.push({ ...r, checked_at: new Date(r.checked_at).toISOString() });
          break;
        case 'branch':
          if (leaks(r.name)) dropped += 1;
          else records.push({ ...r, files: withheld(r.files) });
          break;
        case 'pair':
          if (leaks(r.a) || leaks(r.b)) dropped += 1;
          else records.push({ ...r, files: withheld(r.files) });
          break;
        case 'item':
          // Leaving one match out would change what discovery decides, so the item stays unknown.
          if (r.matches.some(leaks)) dropped += 1;
          else records.push(r);
          break;
        case 'commits':
          if (leaks(r.branch)) dropped += 1;
          else {
            records.push({
              ...r,
              since: new Date(r.since).toISOString(),
              commits: r.commits.map((c) => ({ ...c, at: new Date(c.at).toISOString() })),
            });
          }
          break;
        default:
          records.push(r);
      }
    }
    return { records, dropped };
  },

  ingest: (_w, records) => ({ accepted: records.length, changed: 0, ignored: 0 }),

  detail: (db, records, previous, now) =>
    applyHostGitRecords(previous, records, hostProjects(db), now),
};

const normalizedHostPath = (path: string) =>
  path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** Host-observed work is presence, separate from the agent's own MCP report. */
const orcaPresenceHandler: SyncHandler<OrcaPresenceRecord> = {
  settings() {
    return { enabled: true };
  },

  clean(raw, known) {
    const records: OrcaPresenceRecord[] = [];
    let dropped = 0;
    for (const value of raw) {
      const parsed = orcaPresenceRecord.safeParse(value);
      if (
        !parsed.success ||
        parsed.data.key !== `orca:${parsed.data.session.toLowerCase()}` ||
        findSecret(parsed.data.path, { known })
      ) {
        dropped += 1;
        continue;
      }
      records.push(parsed.data);
    }
    return { records, dropped };
  },

  ingest(w, records, config) {
    const current = w.db.sqlite
      .prepare(
        `SELECT r.id, r.item_id, r.client, r.workspace, r.orca_presence_at,
              r.last_signal_at, r.last_signal_kind, r.lease_expires_at, i.project_key
       FROM runs r JOIN items i ON i.id = r.item_id
       WHERE r.state = 'open' AND r.is_lead = 1`,
      )
      .all() as {
      id: string;
      item_id: string;
      client: string;
      workspace: string | null;
      orca_presence_at: string | null;
      last_signal_at: string;
      last_signal_kind: string;
      lease_expires_at: string | null;
      project_key: string;
    }[];
    const eligible = new Map<string, typeof current>();
    for (const run of current) {
      if (run.lease_expires_at && Date.parse(run.lease_expires_at) <= Date.parse(w.now)) continue;
      let path: unknown;
      try {
        path = JSON.parse(run.workspace ?? 'null')?.path;
      } catch {
        continue;
      }
      if (typeof path !== 'string') continue;
      const key = `${run.item_id.toUpperCase()}|${run.client}|${normalizedHostPath(path)}`;
      eligible.set(key, [...(eligible.get(key) ?? []), run]);
    }
    const byRun = new Map<string, OrcaPresenceRecord[]>();
    let ignored = 0;
    for (const record of records) {
      const observed = Date.parse(record.observed_at);
      if (observed < Date.parse(w.now) - 90_000 || observed > Date.parse(w.now) + 5_000) {
        ignored += 1;
        continue;
      }
      const matches = eligible.get(
        `${record.item}|${record.client}|${normalizedHostPath(record.path)}`,
      );
      if (matches?.length !== 1) {
        ignored += 1;
        continue;
      }
      const run = matches[0]!;
      byRun.set(run.id, [...(byRun.get(run.id) ?? []), record]);
    }
    let changed = 0;
    const refreshRunIds: string[] = [];
    const update = w.db.sqlite.prepare(
      `UPDATE runs SET orca_presence_at = ?,
         lease_expires_at = CASE WHEN lease_expires_at < ? THEN ? ELSE lease_expires_at END
       WHERE id = ? AND state = 'open'`,
    );
    for (const run of current) {
      const matches = byRun.get(run.id);
      if (matches?.length !== 1) {
        ignored += matches?.length ?? 0;
        continue;
      }
      const wasLive =
        (run.orca_presence_at !== null &&
          Date.parse(w.now) - Date.parse(run.orca_presence_at) <= config.liveWindowMs) ||
        (run.last_signal_kind === 'session' &&
          Date.parse(w.now) - Date.parse(run.last_signal_at) <= config.liveWindowMs);
      const renewed = new Date(Date.parse(w.now) + config.leaseMs).toISOString();
      if (wasLive) {
        // A continued observation is a heartbeat, not a new run status event.
        // Apply its freshness after the event-guarded write path has finished.
        refreshRunIds.push(run.id);
      } else {
        update.run(w.now, renewed, renewed, run.id);
        changed += 1;
        w.event({
          type: 'run.status_updated',
          summary: `${run.item_id} agent is working in Orca`,
          item_id: run.item_id,
          project_key: run.project_key,
          data: { run_id: run.id, source: 'orca-presence' },
          objects: [{ kind: 'run', id: run.id }],
        });
      }
    }
    return { accepted: records.length, changed, ignored, refreshRunIds };
  },
};

/** The local helper audits only exact dispatches recorded on Docket runs. */
const orcaAuditHandler: SyncHandler<OrcaAuditRecord> = {
  settings(db) {
    const pageSize = 80;
    const targetLimit = 160;
    const rawLimit = 2_048;
    const query = db.sqlite.prepare(
      `WITH candidates AS (
         SELECT r.id, r.state, r.updated_at, r.orchestrator, r.workspace,
                p.main_branch,
                CASE WHEN r.state IN ('open', 'parked', 'needs_input') THEN 0 ELSE 1 END AS tier
         FROM runs r JOIN items i ON i.id = r.item_id JOIN projects p ON p.key = i.project_key
         WHERE r.orchestrator IS NOT NULL AND i.archived_at IS NULL
           AND r.state IN ('open', 'parked', 'needs_input', 'finished', 'failed', 'interrupted')
       )
       SELECT * FROM candidates
       WHERE (? IS NULL OR tier > ? OR
              (tier = ? AND (updated_at < ? OR (updated_at = ? AND id < ?))))
       ORDER BY tier, updated_at DESC, id DESC LIMIT ?`,
    );
    type AuditRow = {
      id: string;
      state: string;
      updated_at: string;
      orchestrator: string;
      workspace: string | null;
      main_branch: string;
      tier: number;
    };
    let cursor: AuditRow | null = null;
    const readPage = (limit: number): AuditRow[] =>
      query.all(
        cursor?.tier ?? null,
        cursor?.tier ?? null,
        cursor?.tier ?? null,
        cursor?.updated_at ?? null,
        cursor?.updated_at ?? null,
        cursor?.id ?? null,
        limit,
      ) as AuditRow[];
    const targets: {
      run_id: string;
      state: string;
      updated_at: string;
      dispatch_id: string;
      path: string | null;
      main_branch: string;
    }[] = [];
    let scanned = 0;
    let exhausted = false;
    while (scanned < rawLimit && targets.length <= targetLimit) {
      const requested = Math.min(pageSize, rawLimit - scanned);
      const rows = readPage(requested);
      if (rows.length === 0) {
        exhausted = true;
        break;
      }
      for (const row of rows) {
        scanned += 1;
        cursor = row;
        try {
          const orchestrator = JSON.parse(row.orchestrator) as { dispatch_id?: unknown };
          const dispatch = orchestrator?.dispatch_id;
          if (typeof dispatch !== 'string' || !/^ctx_[A-Za-z0-9_-]{1,96}$/.test(dispatch)) continue;
          let path: string | null = null;
          if (row.workspace !== null) {
            const workspace = JSON.parse(row.workspace) as unknown;
            if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) continue;
            if ('path' in workspace) {
              if (workspace.path !== null && typeof workspace.path !== 'string') continue;
              path = workspace.path;
            }
          }
          targets.push({
            run_id: row.id,
            state: row.state,
            updated_at: row.updated_at,
            dispatch_id: dispatch,
            path,
            main_branch: row.main_branch,
          });
          if (targets.length > targetLimit) break;
        } catch {
          // A malformed row is ineligible; keep scanning for the 161st eligible target.
        }
      }
      if (rows.length < requested) {
        exhausted = true;
        break;
      }
    }
    const more =
      targets.length > targetLimit || (!exhausted && scanned >= rawLimit && readPage(1).length > 0);
    return { enabled: targets.length > 0 || more, targets: targets.slice(0, targetLimit), more };
  },

  clean(raw) {
    const records: OrcaAuditRecord[] = [];
    let dropped = 0;
    for (const value of raw) {
      const parsed = orcaAuditRecord.safeParse(value);
      if (parsed.success) records.push(parsed.data);
      else dropped += 1;
    }
    return { records, dropped };
  },

  ingest(w, records) {
    let changed = 0;
    let ignored = 0;
    const quietObservations: OrcaAuditRecord[] = [];
    ensureAuditMarker(w);
    for (const record of records) {
      const at = Date.parse(record.observed_at);
      if (at < Date.parse(w.now) - 90_000 || at > Date.parse(w.now) + 5_000) {
        ignored += 1;
        continue;
      }
      const row = w.db.sqlite
        .prepare('SELECT id, item_id, orchestrator, resource_observation FROM runs WHERE id = ?')
        .get(record.run_id) as
        | {
            id: string;
            item_id: string;
            orchestrator: string | null;
            resource_observation: string | null;
          }
        | undefined;
      if (!row?.orchestrator) {
        ignored += 1;
        continue;
      }
      let dispatch: string | undefined;
      try {
        dispatch = (JSON.parse(row.orchestrator) as { dispatch_id?: string }).dispatch_id;
      } catch {
        ignored += 1;
        continue;
      }
      if (dispatch !== record.key) {
        ignored += 1;
        continue;
      }
      const previous = row.resource_observation
        ? (JSON.parse(row.resource_observation) as OrcaAuditRecord)
        : null;
      if (previous && Date.parse(previous.observed_at) >= at) continue;
      if (!previous || !sameAuditCategories(previous, record)) {
        w.db.sqlite
          .prepare('UPDATE runs SET resource_observation = ? WHERE id = ?')
          .run(JSON.stringify(record), row.id);
        changed += 1;
        w.event({
          type: 'run.status_updated',
          summary: `Orca resource audit changed for ${row.item_id}`,
          item_id: row.item_id,
          data: {
            run_id: row.id,
            dispatch_id: record.key,
            source: 'orca-audit',
            observed_at: record.observed_at,
            prior_categories: previous ? auditCategories(previous) : null,
            new_categories: auditCategories(record),
          },
          objects: [{ kind: 'run', id: row.id }],
        });
      } else {
        quietObservations.push(record);
      }
    }
    return { accepted: records.length - ignored, changed, ignored, quietObservations };
  },
};

const sameCleanupIdentityAndResources = (
  old:
    | (ResourceCleanupRecord & { resources?: CleanupDetail['rows'][string]['resources'] })
    | undefined,
  current: ResourceCleanupRecord,
) =>
  old?.dispatch_id === current.dispatch_id &&
  old?.resolution === current.resolution &&
  old?.candidate_count === current.candidate_count &&
  JSON.stringify(old?.candidates ?? []) === JSON.stringify(current.candidates ?? []) &&
  old?.resources?.length === current.resources.length &&
  current.resources.every((r, i) => {
    const p = old.resources![i]!;
    return (
      p.kind === r.kind &&
      p.name === r.name &&
      p.state === r.state &&
      p.pid === r.pid &&
      p.started_at === r.started_at
    );
  });

/** The host reports exact outcomes; changing triage reasons reach the producer once. */
const resourceCleanupHandler: SyncHandler<ResourceCleanupRecord | RegisterCleanupRecord> = {
  settings(db, config) {
    const inventory = cleanupTargets(db, config, true);
    const registered = registerCleanupTargets(db);
    return {
      enabled:
        inventory.targets.length > 0 ||
        inventory.more ||
        registered.targets.length > 0 ||
        registered.more,
      ...inventory,
      register_targets: registered.targets,
      register_more: registered.more,
    };
  },
  clean(raw) {
    const records: (ResourceCleanupRecord | RegisterCleanupRecord)[] = [];
    let dropped = 0;
    for (const value of raw) {
      const parsed = (
        value && typeof value === 'object' && 'kind' in value
          ? registerCleanupRecord
          : resourceCleanupRecord
      ).safeParse(value);
      if (parsed.success) records.push(parsed.data);
      else dropped += 1;
    }
    return { records, dropped };
  },
  ingest(w, records, config, hostVerified = false) {
    const targets = new Map(cleanupTargets(w.db, config).targets.map((t) => [t.run_id, t]));
    const previous = parseDetail(sourceRow(w.db, 'resource-cleanup')) as unknown as CleanupDetail;
    let accepted = 0;
    let changed = 0;
    for (const record of records) {
      if (!('kind' in record) && legacyAbsentReceipt(record) && !hostVerified) continue;
      if ('kind' in record) {
        if (!currentRegisterCleanupRecord(w.db, record, w.now)) continue;
        accepted += 1;
        const old = previous.register_rows?.[record.key];
        if (old && Date.parse(old.observed_at) >= Date.parse(record.observed_at)) continue;
        if (
          old?.state === record.state &&
          old.reason === record.reason &&
          old.action === record.action
        )
          continue;
        changed += 1;
        const message =
          record.state === 'clean'
            ? `${record.item_id} ${record.kind} ${record.key}: host release verified`
            : `${record.item_id} ${record.kind} ${record.key}: ${record.reason}; producer triage exact custody and host state`;
        w.event({
          type: record.state === 'clean' ? 'note.added' : 'producer_note.added',
          item_id: record.item_id,
          project_key: record.item_id.split('-')[0],
          summary: message,
          data: {
            source: 'resource-cleanup',
            resource_id: record.key,
            run_id: record.run_id,
            reason: record.reason,
            action: record.action,
            text: message,
            ...(record.state === 'triage' ? { to: 'producer', next: 'triage' } : {}),
          },
          objects: [{ kind: 'run', id: record.run_id }],
        });
        continue;
      }
      if (!currentCleanupRecord(record, targets, w.now)) continue;
      accepted += 1;
      const old = previous.rows?.[record.key];
      if (old && Date.parse(old.observed_at) >= Date.parse(record.observed_at)) continue;
      if (old?.state === 'clean' && record.state === 'clean') continue;
      if (
        old?.state === record.state &&
        old?.reason === record.reason &&
        JSON.stringify(old?.actions ?? []) === JSON.stringify(record.actions ?? []) &&
        sameCleanupIdentityAndResources(old, record)
      )
        continue;
      changed += 1;
      for (const action of (record.actions ?? []).filter((a) => !old?.actions?.includes(a))) {
        const message = `${record.item_id} resource cleanup: ${action.replaceAll('_', ' ')}`;
        w.event({
          type: 'note.added',
          item_id: record.item_id,
          project_key: record.item_id.split('-')[0],
          summary: message,
          data: { source: 'resource-cleanup', run_id: record.key, action, text: message },
          objects: [{ kind: 'run', id: record.key }],
        });
      }
      if (record.state === 'triage') {
        if (old?.state !== 'triage') {
          const resources = cleanupResources(targets.get(record.key)!, record);
          const message = `${record.item_id} run ${record.key} cleanup needs triage: ${record.reason}. ${resources.map((r) => `${r.kind} ${r.name}: ${r.next}`).join('; ')}.`;
          w.event({
            type: 'producer_note.added',
            item_id: record.item_id,
            project_key: record.item_id.split('-')[0],
            summary: message,
            data: {
              source: 'resource-cleanup',
              run_id: record.key,
              reason: record.reason,
              resources,
              next: 'triage',
              to: 'producer',
              text: message,
            },
            objects: [{ kind: 'run', id: record.key }],
          });
        }
      } else if ((record.actions?.length ?? 0) === 0) {
        w.event({
          type: 'note.added',
          item_id: record.item_id,
          project_key: record.item_id.split('-')[0],
          summary: `${record.item_id} resource cleanup verified`,
          data: {
            source: 'resource-cleanup',
            run_id: record.key,
            text: `${record.item_id} resource cleanup verified`,
          },
          objects: [{ kind: 'run', id: record.key }],
        });
      }
    }
    return { accepted, changed, ignored: records.length - accepted };
  },
  detail(db, records, previous, now, config, hostVerified = false) {
    const rows = { ...((previous as unknown as CleanupDetail).rows ?? {}) };
    const register_rows = { ...((previous as unknown as CleanupDetail).register_rows ?? {}) };
    const targets = new Map(cleanupTargets(db, config).targets.map((t) => [t.run_id, t]));
    for (const record of records) {
      if ('kind' in record) {
        if (
          currentRegisterCleanupRecord(db, record, now) &&
          (!register_rows[record.key] ||
            Date.parse(register_rows[record.key]!.observed_at) < Date.parse(record.observed_at))
        )
          register_rows[record.key] = {
            ...record,
            host_verified_presence:
              hostVerified &&
              record.state === 'triage' &&
              record.reason === 'resource_still_present',
          };
        continue;
      }
      if (!currentCleanupRecord(record, targets, now)) continue;
      if (legacyAbsentReceipt(record) && !hostVerified) continue;
      if (
        (!rows[record.key] ||
          Date.parse(rows[record.key]!.observed_at) < Date.parse(record.observed_at)) &&
        (rows[record.key]?.state !== record.state ||
          rows[record.key]?.reason !== record.reason ||
          JSON.stringify(rows[record.key]?.actions ?? []) !==
            JSON.stringify(record.actions ?? []) ||
          !sameCleanupIdentityAndResources(rows[record.key], record))
      )
        rows[record.key] = {
          ...record,
          resources: cleanupResources(targets.get(record.key)!, record),
          host_verified_absence: hostVerified && legacyAbsentReceipt(record),
        };
    }
    return { rows, register_rows };
  },
};

/** One entry per source in `tools/docket-sync/sources/`. */
const HANDLERS: Record<string, SyncHandler<never>> = {
  github: githubHandler as unknown as SyncHandler<never>,
  worktrees: worktreesHandler as unknown as SyncHandler<never>,
  git: gitHandler as unknown as SyncHandler<never>,
  'orca-presence': orcaPresenceHandler as unknown as SyncHandler<never>,
  'orca-audit': orcaAuditHandler as unknown as SyncHandler<never>,
  'resource-cleanup': resourceCleanupHandler as unknown as SyncHandler<never>,
};

const handlerOf = (name: string) => {
  const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
  if (!handler) throw new ToolError('not_found', `No sync source ${name}.`);
  return handler;
};

// ---- Merged counts on Overview ----

export interface SyncedMerges {
  /** Each synced merge in scope: the PR's URL key and when it merged. */
  rows: { key: string; at: string }[];
  /** Tickets with a merged PR as their primary link. */
  items: Set<string>;
  /** Projects whose merges come from GitHub. */
  projects: Set<string>;
  synced_at: string;
  stale: boolean;
}

export const prUrlKey = (repo: string, number: number) =>
  `https://github.com/${repo}/pull/${number}`.toLowerCase();

/**
 * The synced merges in a scope, or null when GitHub isn't the source there: off,
 * never synced, or no project in scope has a repository. A PR whose primary
 * ticket is outside the scope belongs to that other project.
 */
export function syncedMerges(
  db: Db,
  now: string,
  inScope: (project: string) => boolean,
  items: ReadonlySet<string>,
): SyncedMerges | null {
  const status = githubStatus(db, now);
  if (!status.enabled || !status.last_sync_at) return null;
  const repos = connectedRepos(db).filter((r) => r.projects.some(inScope));
  if (repos.length === 0) return null;
  const projects = new Set(repos.flatMap((r) => r.projects).filter(inScope));
  const rows: SyncedMerges['rows'] = [];
  const linked = new Set<string>();
  const select = db.sqlite.prepare(
    `SELECT id, number, title, head_branch, merged_at FROM github_prs
     WHERE repo = ? AND merged_at IS NOT NULL`,
  );
  const primary = db.sqlite.prepare(
    `SELECT item_id FROM github_pr_links WHERE pr_id = ? AND kind = 'primary'`,
  );
  for (const repo of repos) {
    for (const pr of select.all(repo.repo) as {
      id: string;
      number: number;
      title: string;
      head_branch: string;
      merged_at: string;
    }[]) {
      if (isMergeQueuePr(pr)) continue;
      const owner = primary.get(pr.id) as { item_id: string } | undefined;
      if (owner && !items.has(owner.item_id)) continue;
      if (owner) linked.add(owner.item_id);
      rows.push({ key: prUrlKey(repo.repo, pr.number), at: pr.merged_at });
    }
  }
  return { rows, items: linked, projects, synced_at: status.last_sync_at, stale: status.stale };
}

// ---- The service ----

const branchUrl = (repo: string, branch: string) =>
  `https://github.com/${repo}/tree/${branch.split('/').map(encodeURIComponent).join('/')}`;

export function createSyncService(deps: ServiceDeps): SyncService {
  return {
    source(r, name) {
      const handler = handlerOf(name);
      const row = sourceRow(r.db, name);
      return {
        name,
        settings: handler.settings(r.db, deps.config, r.now),
        status: {
          last_report_at: row?.last_report_at ?? null,
          last_success_at: row?.last_success_at ?? null,
          last_error: row?.last_error ?? null,
          interval_ms: row?.interval_ms ?? null,
          records_total: row?.records_total ?? 0,
          stale:
            !!row?.last_success_at &&
            olderThan(row.last_success_at, staleAfter(row), Date.parse(r.now)),
        },
      };
    },

    ingest(write, name, body, hostVerified = false) {
      const handler = handlerOf(name);
      const { records, dropped } = handler.clean(body.records, deps.secrets.known());
      let preparedGithubDetail: Record<string, unknown> | null = null;
      const ingestRecords = () =>
        write.run(
          {
            actor: SYSTEM_ACTOR,
            operation: 'sync.ingest',
            args: { source: name, records },
          },
          (w) => handler.ingest(w, records, deps.config, hostVerified),
        );
      const { result } =
        name === 'github'
          ? write.db.sqlite
              .transaction(() => {
                const now = write.now().toISOString();
                preparedGithubDetail =
                  handler.detail?.(
                    write.db,
                    records,
                    parseDetail(sourceRow(write.db, name)),
                    now,
                    deps.config,
                    hostVerified,
                  ) ?? null;
                // Source freshness is bookkeeping outside WritePath's event
                // transaction, but is atomic with the PR's engine transition.
                report(write.db, name, body.run, 0, preparedGithubDetail, now);
                const ingested = ingestRecords();
                // DKT-779: after WritePath's event check, in the same transaction.
                if (ingested.result.quietGithubRate)
                  refreshGithubRate(write.db, ingested.result.quietGithubRate, now);
                return ingested;
              })
              .immediate()
          : ingestRecords();
      const { refreshRunIds, quietObservations, ...counts } = result;
      delete counts.quietGithubRate; // Applied above; not part of the response.
      const before = parseDetail(sourceRow(write.db, name));
      const now = write.now().toISOString();
      const detail =
        name === 'github'
          ? preparedGithubDetail
          : handler.detail
            ? handler.detail(write.db, records, before, now, deps.config, hostVerified)
            : null;
      // Like run signals and source status, repeat presence is freshness
      // bookkeeping. It must not manufacture an event merely to renew a clock.
      if (quietObservations?.length) {
        // Timestamp-only receipt renewals are deliberately outside WritePath.
        // Recheck dispatch and monotonic timestamp inside one IMMEDIATE transaction.
        write.db.sqlite
          .transaction(() => {
            const select = write.db.sqlite.prepare(
              'SELECT orchestrator, resource_observation FROM runs WHERE id = ?',
            );
            const update = write.db.sqlite.prepare(
              'UPDATE runs SET resource_observation = ? WHERE id = ?',
            );
            for (const record of quietObservations) {
              const row = select.get(record.run_id) as
                { orchestrator: string | null; resource_observation: string | null } | undefined;
              if (!row?.orchestrator || !row.resource_observation) continue;
              let dispatch: string | undefined;
              let prior: OrcaAuditRecord;
              try {
                dispatch = (JSON.parse(row.orchestrator) as { dispatch_id?: string }).dispatch_id;
                prior = JSON.parse(row.resource_observation) as OrcaAuditRecord;
              } catch {
                continue; // A corrupt or replaced identity cannot be renewed.
              }
              if (
                dispatch !== record.key ||
                Date.parse(prior.observed_at) >= Date.parse(record.observed_at) ||
                !sameAuditCategories(prior, record)
              )
                continue;
              update.run(JSON.stringify(record), record.run_id);
            }
          })
          .immediate();
      }
      if (refreshRunIds?.length) {
        write.db.sqlite
          .transaction(() => {
            const renewed = new Date(Date.parse(now) + deps.config.leaseMs).toISOString();
            const refresh = write.db.sqlite.prepare(
              `UPDATE runs SET orca_presence_at = ?,
               lease_expires_at = CASE WHEN lease_expires_at < ? THEN ? ELSE lease_expires_at END
             WHERE id = ? AND state = 'open'`,
            );
            for (const runId of refreshRunIds) refresh.run(now, renewed, renewed, runId);
            report(write.db, name, body.run, counts.accepted, detail, now);
          })
          .immediate();
      } else {
        report(write.db, name, body.run, counts.accepted, detail, now);
      }
      if (name === 'github') {
        publishGithubSyncHealth(write, now);
        publishGithubMergeQueueHealth(write, now);
      }
      return { ...counts, ignored: counts.ignored + dropped };
    },

    github: (r) => githubSettings(r.db, r.now),

    setGithub(w, input) {
      if (githubEnabled(w.db) !== input.enabled) {
        const value = { enabled: input.enabled };
        if (w.get('settings', GITHUB_SETTING)) w.update('settings', GITHUB_SETTING, { value });
        else w.insert('settings', { key: GITHUB_SETTING, value });
        w.event({
          type: 'github.settings_changed',
          summary: `GitHub connection turned ${input.enabled ? 'on' : 'off'}`,
          data: { enabled: input.enabled },
        });
      }
      return githubSettings(w.db, w.now);
    },

    setGithubProject(w, input) {
      const project = w.db.sqlite
        .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(input.key);
      if (!project) throw new ToolError('not_found', `No project ${input.key}.`);
      const patterns = [...new Set(input.branch_exempt)];
      const isDefault =
        patterns.length === DEFAULT_BRANCH_EXEMPT.length &&
        DEFAULT_BRANCH_EXEMPT.every((p) => patterns.includes(p));
      const next = {
        github_repo: input.github_repo,
        branch_rule: input.branch_rule,
        branch_exempt: isDefault ? null : patterns,
      };
      const before = w.get('project_git', input.key);
      const same =
        before &&
        before.github_repo === next.github_repo &&
        before.branch_rule === next.branch_rule &&
        before.branch_exempt === (next.branch_exempt ? JSON.stringify(next.branch_exempt) : null);
      if (!same) {
        if (before) w.update('project_git', input.key, next);
        else w.insert('project_git', { project_key: input.key, ...next });
        w.event({
          type: 'github.settings_changed',
          summary: `Git settings changed for ${input.key}`,
          project_key: input.key,
          data: { repo: input.github_repo, branch_rule: input.branch_rule },
        });
      }
      return githubSettings(w.db, w.now);
    },

    itemGithub(r, id) {
      const item = requireItem(r.db, id);
      const status = githubStatus(r.db, r.now);
      const rows = r.db.sqlite
        .prepare(
          `SELECT l.kind, l.run_id, p.repo, p.number, p.title, p.head_branch, p.state, p.draft,
                  p.ci, p.merged_at, p.head_sha
           FROM github_pr_links l JOIN github_prs p ON p.id = l.pr_id
           WHERE l.item_id = ? ORDER BY p.number DESC`,
        )
        .all(id) as (Omit<
        ItemPr,
        'url' | 'branch' | 'branch_url' | 'checks_url' | 'draft' | 'workflow_runs'
      > & {
        kind: 'primary' | 'related';
        head_branch: string;
        head_sha: string | null;
        draft: number;
      })[];
      const toPr = (row: (typeof rows)[number]): ItemPr => {
        const url = `https://github.com/${row.repo}/pull/${row.number}`;
        return {
          repo: row.repo,
          number: row.number,
          title: row.title,
          url,
          branch: row.head_branch,
          branch_url: branchUrl(row.repo, row.head_branch),
          state: row.state,
          draft: row.draft === 1,
          ci: row.ci,
          checks_url: `${url}/checks`,
          merged_at: row.merged_at,
          run_id: row.run_id,
          stale: githubRepoStale(r.db, row.repo, r.now),
          workflow_runs: observedGithubRuns(
            r.db,
            `${row.repo}#${row.number}`,
            row.head_sha,
            !status.enabled ||
              !status.last_sync_at ||
              status.stale ||
              status.state !== 'connected' ||
              githubRepoStale(r.db, row.repo, r.now),
            r.now,
          ),
        };
      };
      const git = projectGit(r.db, item.project_key);
      const unnamed = reportedBranches(r.db, id)
        .map((b) => b.name)
        .filter((name) => branchLacksKey(git, item, name));
      return {
        enabled: status.enabled,
        state: status.state,
        stale: status.stale,
        last_sync_at: status.last_sync_at,
        primary: rows.filter((row) => row.kind === 'primary').map(toPr),
        related: rows.filter((row) => row.kind === 'related').map(toPr),
        naming:
          git.branch_rule === 'warn' && unnamed.length > 0
            ? { suggested: suggestedBranch(item.id, item.title), unnamed }
            : null,
      };
    },
  };
}
