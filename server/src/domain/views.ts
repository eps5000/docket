/**
 * The owner's read models (UI_SPEC §6; BUILD_SPEC §7): the `views` service.
 *
 * US2 (T080) fills `bootstrap`, `needsYou`, `work`, `itemDetail` and
 * `agents`; US7 (T125) fills `labelPage`. US4 (B11) fills `settings`
 * far enough for the project rows and their "Blockers clear when" rule, with
 * connection and health values only where they are true today (config, the
 * `/readyz` checks); US10 completes it (smoke-test status, backups). US4 also
 * adds `outside` cards and cycle links to `work` and `itemDetail`.
 *
 * Every view is a fixed number of bounded queries over the scope, never a
 * query per item (SC-013): items in scope are read once, blocked state comes
 * from one `BlockIndex`, and summaries from one `summarize` call. Derived
 * values reuse B7's model helpers (`displayRunState`, `runView`, `eventRow`),
 * so the owner sees exactly what agents see (Principle II).
 *
 * Owner attention (Principle V): only packets ready and open questions are
 * "for you". Problems never are.
 *
 * The recovery Problems rows (orphaned resources, unpushed work, parked too
 * long, ready to resume unattended) are US11's (T101), from the recovery read
 * model (recovery-model.ts). The timeline section of `work` is US8's
 * (`forecast.timeline`, added by the read route); the date risk rule is
 * shared with it (`dateRiskBlockers` in model.ts).
 */
import { OWNER_STOPPED, ownerStopped } from './owner-stop.js';
import { openPartialExit, storedExit } from './exit-reports.js';
import { epicRollups, groupOf, rollupFor, stalledEpics } from './epic-rollup.js';
import { epicEdges } from './epic-edges.js';
import type { AnswerPick } from './epic-headline-facts.js';
import { entryRollup, epicHeadlines, epicWaitReasons, listHeadline } from './epic-headline-read.js';
import { epicHeadlineRows } from './epic-headline-rows.js';
import { latestAnswer } from './latest-answer.js';
import { itemAnswers } from './questions/set.js';
import { planningDocumentLinks } from './planning-document-links.js';
import {
  auditFreshAt,
  ENDED_RESOURCE_AUDIT_FRESH_MS,
  PARKED_AUDIT_FRESH_MS,
} from './orca-audit-freshness.js';
import { workEventSql } from './activity.js';
import { githubMergeQueueTroubles, githubSyncTrouble } from './sync.js';
import { COMPAT_SURFACES, resultMode } from './compat.js';
import { readdirSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pageWorkflowStates } from './workflow/page-states.js';
import { lastBuildCloses } from './workflow/last-build-close.js';
import { readRoadmap, requireRoadmapProject } from './roadmap-read.js';
import { planningApprovalFacts } from './workflow/planning-approval.js';
import {
  END_REASON_LABELS,
  activityRowSchema,
  ToolError,
  OPEN_STATUSES,
  DEFAULT_WORK_FILTER,
  API_COMPATIBILITY_VERSION,
  LEGACY_WORK_FILTERS,
  WORK_CHECKS,
  WORK_QUICK,
  WORK_TYPES,
  needsYouCount,
  normalizeWorkFilter,
  workFilterCounts,
  workFilterFromParams,
  workFilterPasses,
  type ActivityRow,
  type AgentRow,
  type AgentsResponse,
  type RunCustodyResponse,
  type BootstrapResponse,
  type DecisionRecord,
  type DeferredRow,
  type EpicCard,
  type EventType,
  type ForYouRow,
  type Item,
  type ItemDetailResponse,
  type ItemActivityPageResponse,
  type ItemSummary,
  type LeadParked,
  type LinkEdge,
  type NeedsYouResponse,
  type PlanVersion,
  type Problem,
  type RunState,
  type SettingsResponse,
  type Status,
  type WaitingOn,
  type OrcaAuditRecord,
  type WorkCheck,
  type WorkFilter,
  type WorkFilterFacts,
  type WorkItem,
  type WorkflowState,
  finishedPartlyText,
  type WorkResponse,
  type QuestionGroup,
} from '@docket/shared';
import { migrationStatus, type Db } from '../db/client.js';
import { requestedCheckout } from './requested-workers.js';
import { APP_VERSION, readWebBundleId } from '../version.js';
import {
  isNotImplemented,
  type BackupTrouble,
  type ReadContext,
  type ServiceDeps,
  type ViewsService,
} from './contracts.js';
import {
  compareIds,
  crossEpicTicketLinks,
  crossEpicTicketLinksForAll,
  crossEpicTicketLinksForTicket,
  crossEpicTicketLinksForTickets,
  cycleText,
  cyclesOf,
} from './links.js';
import { pendingProposalCounts } from './agent-proposals.js';
import { pendingReviewMoves } from './human-review.js';
import { reviewChain } from './review-chain.js';
import { assertDesignCleared, itemDesignReviews } from './design-review.js';
import { bugRegressionOf } from './bug-regression.js';
import { decidedPacketAwaitsMerge } from './review-merge.js';
import { CREATED_BY_SQL, onboardingItemIds, readySessions } from './onboarding.js';
import { driftProblems, runInstructions } from './drift.js';
import { readyStates } from './next-work.js';
import { waitKindsOf } from './wait-kind.js';
import { epicSharedChangesOf, needsYouShared, sharedFlagsOf } from './shared-changes.js';
import {
  ackCovers,
  appendOnlyBareProblems,
  discussionQuietProblems,
  explain,
  latestResolutions,
  leadingItems,
  loadAcks,
  openResolutions,
  radarProblems,
  recoveryRoute,
  workflowProblemProject,
  workflowProblems,
  type FoundProblem,
  type RecoveryRoute,
} from './problems.js';
import { agingFrom, decisionHold, heldByOwner } from './decision-hold.js';
import { projectPauses } from './project-pause.js';
import { inScopeOf, labelsOf, ofScope } from './decisions.js';
import { applicableGrants } from './owner-grants.js';
import { agentsNow, overviewItemsOf, overviewOf } from './overview.js';
import { briefOf } from './brief.js';
import {
  BlockIndex,
  EVENT_COLUMNS,
  dateRiskBlockers,
  EVENT_FROM,
  OPEN_STORED_SQL,
  coordinatorParkOf,
  displayRunState,
  eventRow,
  isRunOpen,
  ms,
  projectCoordinators,
  requireItem,
  summarize,
  windowsOf,
  type ItemRow,
  type RunRow,
  type RunWindows,
  type StoredEvent,
} from './model.js';
import { epicWaits } from './epic-picks.js';
import { epicReadiness, readinessOf, unshapedByEpic } from './epic-readiness.js';
import {
  assertReleaseClear,
  epicReleaseState,
  epicRelease,
  releaseDetails,
  releaseHoldOf,
} from './release.js';
import { epicMidflight, midflightByEpic, selfReadiedRows } from './midflight.js';
import { postmortemOf } from './postmortem.js';
import { ticketActuals } from './ticket-actuals.js';
import { epicPlanningOf } from './epic-planning.js';
import { explainIdle, idleDay, idleTickets } from './idle.js';
import { producersByItem, storedActivity, storedStatusUpdate } from './run-activity.js';
import {
  WaitReader,
  openWaitFlags,
  verifiedLiveDispatch,
  waitCoordinator,
  waitRelay,
} from './wait.js';
import { UNDO_WINDOW_MS } from './undo.js';
import { allowedOriginsFor } from '../api/guards.js';
import {
  locatorText,
  orphans,
  parkInfo,
  parseJson,
  storedWorkspace,
  coordinatorOf,
  unpushedTruth,
  unpushedRisks,
  type RecoveryConfig,
} from './recovery-model.js';
import { hostGitFactsFor, hostGitState } from './host-git.js';
import { checkInRoute, checkInScan, checkInText, type OverdueCheckIn } from './check-ins.js';
import { quietLeadsOf } from './quiet-lead.js';
import { exhaustedRestarts } from './workflow/facts.js';
import { PROBLEM_HEADLINE_TITLES } from './headline-words.js';
import { PROBLEM_RESOLVERS, producerWakeProblem, routeNeedsYou } from './needs-you-routing.js';
import { questionEntries, questionEntryOf } from './questions/entries.js';
import { questionFormNow } from './questions/rules.js';
import { packetTalk } from './packet-talk.js';
import { QuestionFactsCache } from './questions/state.js';
import { typeFields } from './ticket-types.js';
import type { LiveQuestionSession } from './contracts.js';

const checkInsOf = (scan: ReturnType<typeof checkInScan>) => ({
  checkIns: scan.overdue,
  calmRuns: scan.calm,
});
import { producerPresence } from './epic-producer.js';
import type { WorkerStops } from './stuck-tickets.js';
import type { Config } from '../config.js';

type Scope = 'all' | string;

/** Only facts used to filter ticket rows when an epic-level Work read returns no ticket cards. */
type WorkFilterRow = {
  id: string;
  project: string;
  epic: string | null;
  type: WorkItem['type'];
  status: WorkItem['status'];
  archived: boolean;
  for_you: boolean;
  human_review_later: boolean;
  live_run: boolean;
  ready_to_start: boolean;
  wait_kind: WorkFilterFacts['wait'];
  type_inferred: boolean;
  rollout: boolean;
};

const isOpenStatus = (s: string) => (OPEN_STATUSES as readonly string[]).includes(s);

/** DKT-527: boxes of ended or lost dispatches that Docket still counts, or that the sweep reported. */
const LEFT_BOXES_SQL = `
  SELECT d.id, d.item_id, d.run_id, d.requested_by, d.box_name, d.box_finding, d.box_finding_at,
         coalesce(d.ended_at, d.updated_at) AS since
  FROM dispatches d
  WHERE d.state IN ('ended','lost') AND docket_own_box(d.box_name, d.id)
    AND (d.box_finding IS NOT NULL
      OR (coalesce(d.ended_at, d.updated_at) <= @before
        AND EXISTS (SELECT 1 FROM worker_boxes b WHERE b.dispatch_id = d.id AND b.ended_at IS NULL)))
  ORDER BY d.id`;
type LeftBox = {
  id: string;
  item_id: string;
  run_id: string | null;
  requested_by: string;
  box_name: string | null;
  box_finding: string | null;
  box_finding_at: string | null;
  since: string;
};
/**
 * DKT-775: SSH worktrees still held after their dispatch ended or was lost: kept by the runner (a
 * hold reason), or not reported removed an hour after the end.
 */
const LEFT_WORKTREES_SQL = `
  SELECT d.id, d.item_id, d.run_id, d.requested_by, rr.hold_reason, rr.updated_at,
         coalesce(d.ended_at, d.updated_at) AS since, m.name AS machine, m.config_json
  FROM resource_register rr
  JOIN dispatches d ON d.id = rr.dispatch_id
  LEFT JOIN worker_machines m ON m.id = rr.host_id
  WHERE rr.kind = 'remote_worktree' AND rr.request_key = 'rwt_' || d.id || '_ssh'
    AND rr.state <> 'released' AND d.state IN ('ended','lost')
    AND (rr.hold_reason IS NOT NULL OR coalesce(d.ended_at, d.updated_at) <= @before)
  ORDER BY d.id`;
type LeftWorktree = Pick<LeftBox, 'id' | 'item_id' | 'run_id' | 'requested_by' | 'since'> & {
  hold_reason: string | null;
  updated_at: string;
  machine: string | null;
  config_json: string | null;
};
/** The folder as the machine's settings place it: <work_dir>/<dispatch id>. */
function worktreeFolder(tree: LeftWorktree): string {
  try {
    const dir = (JSON.parse(tree.config_json ?? '{}') as { work_dir?: unknown }).work_dir;
    if (typeof dir === 'string' && dir)
      return `${dir.replace(/[\\/]+$/, '')}${/^[A-Za-z]:[\\/]/.test(dir) ? '\\' : '/'}${tree.id}`;
  } catch {
    /* A damaged setting still names the dispatch. */
  }
  return tree.id;
}
const hourBefore = (now: string) => new Date(Date.parse(now) - 3_600_000).toISOString();
/** The branch the worker worked on, or a requested worker's commit (it has no branch). DKT-701 too. */
export function boxWork(db: Db, box: Pick<LeftBox, 'run_id' | 'requested_by'>): string | null {
  if (!box.run_id) return null;
  if (box.requested_by === 'producer') {
    const sha = requestedCheckout(db, box.run_id).head_sha;
    return sha ? `commit ${sha}` : null;
  }
  const raw = db.sqlite.prepare('SELECT workspace FROM runs WHERE id = ?').pluck().get(box.run_id);
  try {
    const branch = (JSON.parse(String(raw)) as { branch?: unknown }).branch;
    return typeof branch === 'string' && branch ? `branch ${branch}` : null;
  } catch {
    return null;
  }
}

/** Activity rows the item page loads at once ("small enough to load at once"). */
export const ACTIVITY_LIMIT = 200;

/** A review's notes kept as owner decisions (owner decision 35), for the Activity row's links. */
function keptDecisions(kept: string | null): { decision_ids?: string[] } {
  if (!kept) return {};
  try {
    const ids = (JSON.parse(kept) as { decision_id?: unknown }[])
      .map((k) => k.decision_id)
      .filter((id): id is string => typeof id === 'string');
    return ids.length ? { decision_ids: ids } : {};
  } catch {
    return {};
  }
}
function grantChoice(type: string, raw: string | null): Pick<ActivityRow, 'grant_choice'> {
  if (type !== 'grant.choice_recorded' || !raw) return {};
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return {};
    const value = data as Record<string, unknown>;
    const reasons = activityRowSchema.shape.grant_choice.unwrap().shape.reason_code.options;
    if (
      typeof value.grant_id !== 'string' ||
      !/^grt_[A-Za-z0-9]+$/.test(value.grant_id) ||
      !Number.isSafeInteger(value.grant_version) ||
      (value.grant_version as number) < 1 ||
      !reasons.some((reason) => reason === value.reason_code)
    )
      return {};
    return {
      grant_choice: {
        grant_id: value.grant_id,
        grant_version: value.grant_version as number,
        reason_code: value.reason_code as NonNullable<ActivityRow['grant_choice']>['reason_code'],
      },
    };
  } catch {
    return {};
  }
}
/** One activity page, newest first; the sequence is stable while newer events arrive. */
function activityRows(db: Db, itemId: string, limit: number, before?: number): ActivityRow[] {
  const cursorFilter = before === undefined ? '' : ' AND e.seq < ?';
  const args = before === undefined ? [itemId, limit] : [itemId, before, limit];
  return (
    db.sqlite
      .prepare(
        `SELECT ${EVENT_COLUMNS}, e.project_key, json_extract(e.data, '$.kept') AS kept,
           CASE WHEN e.type IN ('note.added', 'producer_note.added')
             THEN json_extract(e.data, '$.receipt') END AS receipt_data,
           CASE WHEN e.type IN ('note.added', 'producer_note.added')
             THEN json_extract(e.data, '$.to') END AS note_to,
           CASE WHEN e.type = 'grant.choice_recorded' THEN e.data END AS grant_data
         FROM ${EVENT_FROM} WHERE e.item_id = ?${cursorFilter} ORDER BY e.seq DESC LIMIT ?`,
      )
      .all(...args) as (StoredEvent & {
      project_key: string | null;
      kept: string | null;
      receipt_data: string | null;
      note_to: string | null;
      grant_data: string | null;
    })[]
  ).map((e) => ({
    ...eventRow(e),
    type: e.type as EventType,
    actor_kind: e.actor_kind,
    project: e.project_key,
    ...keptDecisions(e.kept),
    ...receiptActivity(e.receipt_data),
    ...grantChoice(e.type, e.grant_data),
    // DKT-453: a message between worker, producer and owner, as the Worker panel lists them.
    ...(e.note_to === 'worker' || e.note_to === 'producer' ? { to: e.note_to } : {}),
  }));
}

function receiptActivity(raw: string | null): Pick<ActivityRow, 'receipt'> {
  if (!raw) return {};
  try {
    const receipt = activityRowSchema.shape.receipt.unwrap().safeParse(JSON.parse(raw));
    return receipt.success ? { receipt: receipt.data } : {};
  } catch {
    return {};
  }
}
/** Ended runs and subagent log entries the Agents table shows, newest first. */
export const AGENTS_ENDED_LIMIT = 50;

// ---- Small formatting helpers (server-side text is UTC-free: dates and durations only) ----

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-11-09` → `Nov 9`. */
export function dayLabel(date: string): string {
  const [, m, d] = date.slice(0, 10).split('-');
  return `${MONTHS[Number(m) - 1] ?? m} ${Number(d)}`;
}

/** A duration in words: `40s`, `47m`, `16h`, `3d`. */
export function durationLabel(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** One line, ending in a full stop (Problems rows are one truncated line). */
const sentence = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return /[.?!]$/.test(line) ? line : `${line}.`;
};

const byPriorityThenId = (a: { priority: number; id: string }, b: typeof a) =>
  a.priority - b.priority || compareIds(a.id, b.id);

const placeholders = (n: number) => `(${Array.from({ length: n }, () => '?').join(', ')})`;

// ---- The scope ----

export interface Scoped {
  db: Db;
  now: string;
  windows: RunWindows;
  index: BlockIndex;
  /** Items in scope (live projects only), by ID. */
  items: Map<string, ItemRow>;
  inScope: (projectKey: string | null | undefined) => boolean;
}

export function scoped(r: ReadContext, windows: RunWindows, scope: Scope): Scoped {
  const sql = r.db.sqlite;
  const rows = (
    scope === 'all'
      ? sql
          .prepare(
            'SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key WHERE p.deleted_at IS NULL',
          )
          .all()
      : sql
          .prepare(
            'SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key WHERE p.deleted_at IS NULL AND i.project_key = ?',
          )
          .all(scope)
  ) as ItemRow[];
  return {
    db: r.db,
    now: r.now,
    windows,
    index: new BlockIndex(r.db),
    items: new Map(rows.map((row) => [row.id, row])),
    inScope: (key) => !!key && (scope === 'all' || key === scope),
  };
}

/** A small, accurate first screen for the default Board and List before the full Work read. */
function firstWork(
  r: ReadContext,
  s: Scoped,
  layout: WorkResponse['layout'],
  config: ServiceDeps['config'],
  att: { packets: { has(id: string): boolean }; questions: { has(id: string): boolean } },
): WorkResponse {
  const active = [...s.items.values()]
    .filter(
      (item) =>
        item.type !== 'Epic' &&
        item.archived_at === null &&
        item.status !== 'done' &&
        item.status !== 'canceled',
    )
    .sort(byPriorityThenId);
  const ready = readyStates(
    r.db,
    s.index,
    active.filter((item) => item.status === 'ready').map((item) => item.id),
  );
  const selected =
    layout === 'list'
      ? active.slice(0, 12)
      : [
          ...(['inbox', 'planning', 'progress', 'review'] as const).flatMap((status) =>
            active.filter((item) => item.status === status).slice(0, 8),
          ),
          ...active
            .filter((item) => item.status === 'ready' && ready.get(item.id)?.startable)
            .slice(0, 8),
          ...active
            .filter((item) => item.status === 'ready' && !ready.get(item.id)?.startable)
            .slice(0, 8),
        ];
  const ctx = { db: s.db, windows: s.windows, now: s.now, index: s.index };
  const summaries = summarize(ctx, selected);
  const parked = leadParkedOf(s.db, summaries, s.now, s.index);
  const partly = finishedPartlyOf(
    r.db,
    selected.map((item) => item.id),
  );
  const flags = sharedFlagsOf(r.db);
  const producers = producersByItem(r.db);
  const kinds = waitKindsOf(r.db, s.now, s.index, config);
  kinds.reader.primeLeads([...s.items.keys()]);
  const workflowWindow = new Set(active.slice(0, 60).map((item) => item.id));
  const workflow = pageWorkflowStates(
    r.db,
    selected.filter((item) => workflowWindow.has(item.id)).map((item) => item.id),
    r.now,
    config,
  );
  const lastActivity = new Map<string, string>();
  for (const e of r.db.sqlite
    .prepare(
      `SELECT wanted.value AS item_id,
              (SELECT e.at FROM events e WHERE e.item_id = wanted.value
                 AND ${workEventSql('e')} ORDER BY e.at DESC LIMIT 1) AS at
       FROM json_each(?) AS wanted`,
    )
    .all(JSON.stringify(selected.map((item) => item.id))) as {
    item_id: string;
    at: string | null;
  }[]) {
    if (e.at) lastActivity.set(e.item_id, e.at);
  }
  const items: WorkItem[] = summaries.map((item) => {
    const wait = kinds.of(item.id);
    const ready_state = ready.get(item.id);
    const shared_flags = flags.get(item.id);
    const producer = producers.get(item.id);
    return {
      ...item,
      ...(wait ? { wait } : {}),
      ...(ready_state ? { ready_state } : {}),
      ...(partly.has(item.id) ? { finished_partly: partly.get(item.id)! } : {}),
      ...(shared_flags ? { shared_flags } : {}),
      ...(producer ? { producer } : {}),
      lead_parked: parked(item),
      packet_ready: att.packets.has(item.id),
      for_you: att.packets.has(item.id) || att.questions.has(item.id),
      last_activity_at: lastActivity.get(item.id) ?? item.updated_at,
      workflow_state: workflow.get(item.id),
    };
  });
  return {
    layout,
    preview: true,
    items,
    board_counts: {
      inbox: active.filter((item) => item.status === 'inbox').length,
      planning: active.filter((item) => item.status === 'planning').length,
      ready: active.filter((item) => item.status === 'ready').length,
      progress: active.filter((item) => item.status === 'progress').length,
      review: active.filter((item) => item.status === 'review').length,
      done: 0,
      canceled: 0,
      startable: active.filter((item) => item.status === 'ready' && ready.get(item.id)?.startable)
        .length,
      waiting: active.filter((item) => item.status === 'ready' && !ready.get(item.id)?.startable)
        .length,
    },
    epics: [],
    // The web hides filter counts until the complete response; these are placeholders only.
    filter_counts: workFilterCounts(DEFAULT_WORK_FILTER, []),
    links: [],
    outside: [],
    timeline: null,
  };
}

// ---- Attention: packets and questions ----

export interface OpenPacket {
  id: string;
  item_id: string;
  round: number;
  estimate: string | null;
  built_from_commit: string | null;
  created_at: string;
  stale: boolean;
  /** Decision 48: a split moved acceptance criteria after it was built. */
  criteria_changed: boolean;
  to_verify: number;
  judgments: string[];
  packet_version: number;
}

const sameSha = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/**
 * Open packets on `itemIds`, with staleness (BUILD_SPEC §5.6: a commit
 * reported after the packet with another SHA; for an epic-level packet, a
 * commit on any child) and how many items it asks you to verify.
 */
export function openPackets(db: Db, itemIds: string[]): Map<string, OpenPacket> {
  const out = new Map<string, OpenPacket>();
  if (itemIds.length === 0) return out;
  const sql = db.sqlite;
  const rows = sql
    .prepare(
      `SELECT id, item_id, round, version AS packet_version, estimate, built_from_commit, created_at, criteria_changed_at FROM packets
       WHERE state = 'open' AND item_id IN ${placeholders(itemIds.length)}`,
    )
    .all(...itemIds) as (Omit<OpenPacket, 'stale' | 'criteria_changed' | 'to_verify'> & {
    criteria_changed_at: string | null;
  })[];
  if (rows.length === 0) return out;
  const packetItems = rows.map((p) => p.item_id);
  const list = placeholders(packetItems.length);
  const commits = sql
    .prepare(
      `SELECT c.item_id, i.epic_id, c.sha, c.reported_at FROM commits c JOIN items i ON i.id = c.item_id
       WHERE c.item_id IN ${list} OR i.epic_id IN ${list}`,
    )
    .all(...packetItems, ...packetItems) as {
    item_id: string;
    epic_id: string | null;
    sha: string;
    reported_at: string;
  }[];
  const completedBuild = lastBuildCloses(db, packetItems);
  const ready = new Map(
    (
      sql
        .prepare(
          `SELECT item_id, count(*) AS n FROM hr_items WHERE state = 'ready' AND item_id IN ${list} GROUP BY item_id`,
        )
        .all(...packetItems) as { item_id: string; n: number }[]
    ).map((x) => [x.item_id, x.n]),
  );
  const judgments = new Map<string, string[]>();
  for (const h of sql
    .prepare(
      `SELECT item_id, text FROM hr_items WHERE state = 'ready' AND item_id IN ${list} ORDER BY position, id`,
    )
    .all(...packetItems) as { item_id: string; text: string }[]) {
    const steps = judgments.get(h.item_id) ?? [];
    steps.push(h.text);
    judgments.set(h.item_id, steps);
  }
  for (const { criteria_changed_at, ...p } of rows) {
    const built = (p.built_from_commit ?? '').toLowerCase();
    const criteria_changed = criteria_changed_at !== null;
    const stale =
      criteria_changed ||
      (completedBuild.has(p.item_id) && ms(completedBuild.get(p.item_id)!) > ms(p.created_at)) ||
      commits.some(
        (c) =>
          (c.item_id === p.item_id || c.epic_id === p.item_id) &&
          ms(c.reported_at) > ms(p.created_at) &&
          !sameSha(c.sha.toLowerCase(), built),
      );
    out.set(p.item_id, {
      ...p,
      stale,
      criteria_changed,
      to_verify: ready.get(p.item_id) ?? 0,
      judgments: judgments.get(p.item_id) ?? [],
    });
  }
  return out;
}

interface OpenQuestion {
  id: string;
  item_id: string;
  run_id: string | null;
  older: number;
  text: string;
  asked_by: string;
  form: string | null;
  created_at: string;
  version: number;
}

/** The newest unanswered question per item for a single-row projection. */
function openQuestions(db: Db, itemIds: string[]): Map<string, OpenQuestion> {
  const out = new Map<string, OpenQuestion>();
  for (const q of openQuestionRows(db, itemIds)) out.set(q.item_id, q);
  return out;
}

/** Every unanswered question of these items, in the order asked. */
function openQuestionRows(db: Db, itemIds: string[]): OpenQuestion[] {
  if (itemIds.length === 0) return [];
  return db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, q.run_id,
              CASE WHEN q.run_id IS NOT NULL AND (r.id IS NULL OR r.state NOT IN ('open', 'needs_input', 'parked')) THEN 1 ELSE 0 END AS older,
              q.text, q.asked_by, q.form, q.created_at, q.revision AS version FROM questions q
       LEFT JOIN runs r ON r.id = q.run_id
       WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL AND q.item_id IN ${placeholders(itemIds.length)}
       ORDER BY q.created_at, q.id`,
    )
    .all(...itemIds) as OpenQuestion[];
}

// ---- Runs ----

/** Open runs (any), and each item's latest lead run, for the items in scope. */
function scopeRuns(s: Scoped) {
  const sql = s.db.sqlite;
  const ids = [...s.items.keys()];
  if (ids.length === 0) return { open: [] as RunRow[], latestLead: new Map<string, RunRow>() };
  const wanted = JSON.stringify(ids);
  const open = sql
    .prepare(
      `SELECT * FROM runs WHERE item_id IN (SELECT value FROM json_each(?)) AND state IN ${OPEN_STORED_SQL}`,
    )
    .all(wanted) as RunRow[];
  // The latest lead run per item (the failed-run Problem looks at it).
  const latestLead = new Map<string, RunRow>();
  for (const r of sql
    .prepare(
      `SELECT r.* FROM runs r WHERE r.item_id IN (SELECT value FROM json_each(?))
         AND r.is_lead = 1 AND r.created_at = (
         SELECT max(r2.created_at) FROM runs r2 WHERE r2.item_id = r.item_id AND r2.is_lead = 1)`,
    )
    .all(wanted) as RunRow[])
    latestLead.set(r.item_id, r);
  return { open, latestLead };
}

/**
 * Decision 61: the partial exits still waiting on their producer among these
 * items, as the card shows them. One query, then the settle check for each hit.
 */
function finishedPartlyOf(
  db: Db,
  ids: readonly string[],
): Map<string, NonNullable<WorkItem['finished_partly']>> {
  const out = new Map<string, NonNullable<WorkItem['finished_partly']>>();
  if (ids.length === 0) return out;
  const hits = db.sqlite
    .prepare(
      `SELECT DISTINCT item_id FROM runs WHERE is_lead = 1 AND item_id IN ${placeholders(ids.length)}
         AND json_extract(exit_report, '$.outcome') = 'partial'`,
    )
    .all(...ids) as { item_id: string }[];
  for (const { item_id } of hits) {
    const open = openPartialExit(db, item_id);
    if (open) {
      out.set(item_id, {
        left: open.exit.left.length,
        reasons: open.exit.left.map((x) => `${x.text}: ${x.why}`),
      });
    }
  }
  return out;
}

/** What a parked run waits on, since when, and whether it can resume (`lead_parked`, B20). */
function parkedOf(db: Db, run: RunRow, now: string, index: BlockIndex): LeadParked {
  return {
    waiting_on: parseJson<WaitingOn>(run.waiting_on) ?? {},
    since: run.parked_at ?? run.updated_at,
    resume_ready: parkInfo(db, run, now, index).resume_ready,
    ...(storedActivity(run)?.flag ? { activity: storedActivity(run)!.flag! } : {}),
  };
}

/**
 * `lead_parked` for the parked leads among `summaries` (B20, UI API only: the
 * run line on cards and the epic's Tickets list), keyed by run id. One query.
 */
function leadParkedOf(
  db: Db,
  summaries: readonly Pick<ItemSummary, 'lead'>[],
  now: string,
  index: BlockIndex,
): (s: Pick<ItemSummary, 'lead'>) => LeadParked | null {
  const ids = summaries.filter((i) => i.lead?.run_state === 'parked').map((i) => i.lead!.run_id);
  const byRun = new Map<string, LeadParked>();
  if (ids.length > 0) {
    for (const run of db.sqlite
      .prepare(`SELECT * FROM runs WHERE state = 'parked' AND id IN ${placeholders(ids.length)}`)
      .all(...ids) as RunRow[]) {
      byRun.set(run.id, parkedOf(db, run, now, index));
    }
  }
  return (i) => (i.lead ? (byRun.get(i.lead.run_id) ?? null) : null);
}

/**
 * A failed lead run that still needs someone: the item is In progress with
 * no active lead and its latest lead run failed (BUILD_SPEC §5.3: "It shows
 * under Problems (failed)"). Returning it to Ready or a new claim clears it.
 */
function failedRuns(s: Scoped, runs: ReturnType<typeof scopeRuns>): RunRow[] {
  const leading = new Set(runs.open.filter((r) => r.is_lead === 1).map((r) => r.item_id));
  return [...runs.latestLead.values()].filter(
    (r) =>
      r.state === 'failed' &&
      s.items.get(r.item_id)?.status === 'progress' &&
      !leading.has(r.item_id),
  );
}

/** Counts per displayed run state: open runs, plus failed runs that still need someone. */
function runCounts(s: Scoped, runs: ReturnType<typeof scopeRuns>) {
  const counts: Partial<Record<RunState, number>> = {};
  for (const r of runs.open) {
    const state = displayRunState(r, s.windows, s.now);
    counts[state] = (counts[state] ?? 0) + 1;
  }
  const failed = failedRuns(s, runs).length;
  if (failed > 0) counts.failed = failed;
  return counts;
}

// ---- Problems (UI_SPEC §6.1; BUILD_SPEC §5.2) ----

interface ProblemsInput {
  s: Scoped;
  allScope: boolean;
  runs: ReturnType<typeof scopeRuns>;
  /** Items with a deferred human review item, and how many. */
  deferredCounts: Map<string, number>;
  /** Extra backup copy errors, when the backup service reports them (US10). */
  backupError: string | null;
  /** Decision 41: the nightly backup failed or is overdue. */
  backupTrouble: BackupTrouble | null;
  /** The recovery thresholds (BUILD_SPEC §5.16), and DKT-136's producer grace. */
  config: RecoveryConfig & Pick<Config, 'producerGraceMs'>;
  /** DKT-711: the Ready tickets the planner won't start again, and the losses it won't restart. */
  stuck: WorkerStops;
  /** Agent files changed outside Docket (decision 30), already scoped. */
  drift: Problem[];
  /** DKT-136: lead runs whose declared check-in passed (scoped and routed), and runs quiet as declared. */
  checkIns: OverdueCheckIn[];
  calmRuns: ReadonlySet<string>;
  wakeOnly?: boolean;
}

/** `RCP-12, RCP-13`, `the coordinator`, `a person`: what a parked run waits on. */
function waitingLine(w: WaitingOn): string {
  const parts: string[] = [];
  if (w.items?.length) parts.push(w.items.join(', '));
  if (w.orchestrator) parts.push('the coordinator');
  if (w.person) parts.push('a person');
  if (w.until) parts.push(`until ${dayLabel(w.until)}`);
  return parts.join(', ') || 'nothing named';
}

function runAudit(run: RunRow): OrcaAuditRecord | null {
  const audit = parseJson<OrcaAuditRecord>(run.resource_observation);
  const dispatch = parseJson<{ dispatch_id?: string }>(run.orchestrator)?.dispatch_id;
  return audit && audit.key === dispatch && audit.run_id === run.id ? audit : null;
}

function freshAudit(run: RunRow, now: string, windowMs: number): OrcaAuditRecord | null {
  const audit = runAudit(run);
  return audit && auditFreshAt(audit.observed_at, now, windowMs) ? audit : null;
}

/**
 * The recovery Problems (UI_SPEC §6.1; BUILD_SPEC §5.16): orphaned
 * resources, unpushed work that may be lost, runs parked past PARK_MAX, and
 * runs ready to resume but unattended past RESUME_UNATTENDED. None of them
 * releases a claim; they say what the owner (or a coordinator) should do.
 */
function recoveryProblems(
  s: Scoped,
  runs: ReturnType<typeof scopeRuns>,
  config: RecoveryConfig,
  push: (p: Problem) => void,
  base: Pick<Problem, 'related' | 'link_id' | 'run_id' | 'resource_ids'>,
): void {
  const { db, items, now } = s;
  const title = (id: string) => items.get(id)?.title ?? null;

  // Resources left running after their run ended.
  const byRun = new Map<string, ReturnType<typeof orphans>>();
  for (const o of orphans(db, now, config.orphanAfterMs)) {
    if (!items.has(o.run.item_id)) continue;
    byRun.set(o.run.id, [...(byRun.get(o.run.id) ?? []), o]);
  }
  for (const [runId, left] of byRun) {
    const first = left[0]!;
    const what = left
      .map((o) => {
        const where = locatorText(parseJson(o.resource.locator) ?? {});
        return where ? `${o.resource.label} (${where})` : o.resource.label;
      })
      .join(', ');
    const after = durationLabel(ms(now) - ms(first.ended_at));
    push({
      ...base,
      kind: 'orphaned_resources',
      id: `orphaned_resources:${runId}`,
      item_id: first.run.item_id,
      title: title(first.run.item_id),
      // Key fact first (B20): what is still running, then since when, then what to do.
      reason: `${what} still running ${after} after its run ended · stop ${left.length === 1 ? 'it' : 'them'}, then mark ${left.length === 1 ? 'it' : 'them'} released`,
      run_id: runId,
      resource_ids: left.map((o) => o.resource.id),
      explanation: explain.orphaned_resources({
        item: first.run.item_id,
        what,
        after,
        n: left.length,
      }),
    });
  }

  // A known residual resource stays visible after the audit ages out. Silence
  // cannot clear it or grant cleanup authority.
  const auditedEnded = db.sqlite
    .prepare(
      "SELECT * FROM runs WHERE state IN ('finished', 'failed', 'interrupted') AND resource_observation IS NOT NULL ORDER BY updated_at DESC LIMIT 80",
    )
    .all() as RunRow[];
  for (const run of auditedEnded) {
    if (!items.has(run.item_id)) continue;
    const audit = runAudit(run);
    if (!audit) continue;
    const stale = !freshAudit(run, now, ENDED_RESOURCE_AUDIT_FRESH_MS);
    const age = ms(now) - ms(run.updated_at);
    const residue =
      audit.live_terminals > 0 ||
      audit.suspected_processes > 0 ||
      (age >= 2 * 60_000 && !audit.process_read) ||
      (age >= 2 * 60_000 && !audit.protected_hold && audit.terminal_state !== 'released') ||
      (age >= 2 * 60_000 && !audit.protected_hold && audit.worktree_status !== 'completed') ||
      (age >= 2 * 60_000 && audit.artifacts === 'unknown') ||
      audit.outcome === 'in_progress';
    if (!residue) continue;
    const coordinator = coordinatorOf(run);
    const facts = [
      audit.outcome === 'in_progress' ? 'Orca dispatch still active' : null,
      audit.live_terminals
        ? `${audit.live_terminals} live terminal${audit.live_terminals === 1 ? '' : 's'}`
        : null,
      audit.suspected_processes
        ? `${audit.suspected_processes} possible child process${audit.suspected_processes === 1 ? '' : 'es'}`
        : null,
      audit.terminal_state !== 'released' ? `agent resource ${audit.terminal_state}` : null,
      audit.protected_hold ? 'agent retained by request' : null,
      audit.worktree_status === 'in-progress' ? 'worktree in progress' : null,
      audit.worktree_status === 'missing' ? 'worktree missing' : null,
      audit.worktree_status === 'unknown' ? 'worktree status unknown' : null,
      !audit.process_read ? 'process inventory unknown' : null,
      audit.artifacts === 'private' ? 'private artifacts retained' : null,
      audit.artifacts === 'dirty' ? 'worktree changes protected' : null,
      audit.artifacts === 'unknown' ? 'artifact state unknown' : null,
      stale ? 'audit stale; current custody unknown' : null,
    ].filter((x): x is string => !!x);
    push({
      ...base,
      kind: 'dispatch_resources',
      id: `dispatch_resources:${run.id}`,
      item_id: run.item_id,
      title: title(run.item_id),
      run_id: run.id,
      reason: `${run.item_id} ended in Docket · ${facts.join(' · ')}`,
      reached_you: 'A completed run still has Orca resources to reconcile',
      explanation: {
        what: `The exact Orca dispatch ${audit.key} was audited at ${audit.observed_at}: ${facts.join(', ')}.`,
        fix: `${coordinator ?? 'Owner'}: inspect dispatch custody and process parentage. Orca may release its owned agent after retention. Stop only proven descendants, then close idle terminals and mark a clean worktree completed; retain private artifacts and uncertain resources.`,
        who: coordinator ? 'agent' : 'owner',
        who_text: coordinator ? `Coordinator: ${coordinator}` : 'You: no coordinator is named',
      },
    });
  }

  // Ended runs (finished ones too) that left work off the remote. Decision 41: what git
  // last saw when it could read the repository, and only what is really left.
  const ended = (
    db.sqlite
      .prepare(
        "SELECT * FROM runs WHERE state IN ('finished', 'failed', 'interrupted') AND workspace IS NOT NULL AND unpushed_handled_at IS NULL",
      )
      .all() as RunRow[]
  ).filter((r) => items.has(r.item_id));
  const risks = unpushedRisks(db, ended).flatMap((risk) => {
    const truth = unpushedTruth(risk, now);
    return truth ? [{ risk, truth }] : [];
  });
  const leading = leadingItems(db, [...new Set(risks.map((x) => x.risk.run.item_id))], now);
  // B76: whether git facts can come at all, so "unverified" can say what it waits on.
  const helperByProject = new Map<string, boolean>();
  const waitingOnHelper = (project: string) => {
    if (!helperByProject.has(project)) {
      const p = db.sqlite
        .prepare('SELECT key, repo_path, main_branch FROM projects WHERE key = ?')
        .get(project) as { key: string; repo_path: string | null; main_branch: string } | undefined;
      helperByProject.set(
        project,
        !!p?.repo_path && hostGitState(hostGitFactsFor(db, p), now) !== 'fresh',
      );
    }
    return helperByProject.get(project)!;
  };
  for (const { risk, truth } of risks) {
    const id = risk.run.item_id;
    const path = storedWorkspace(risk.run)?.path;
    const work = [
      truth.commits > 0
        ? `${truth.commits} ${truth.commits === 1 ? 'commit' : 'commits'} not pushed`
        : null,
      truth.files !== null && truth.files > 0
        ? `${truth.files} uncommitted ${truth.files === 1 ? 'file' : 'files'}`
        : truth.files === null && truth.dirty
          ? 'uncommitted changes'
          : null,
    ].filter((x): x is string => !!x);
    const closed = closedWords(db, items.get(id));
    const route: RecoveryRoute = closed
      ? {
          who: 'owner',
          who_text: 'You (only you can decide what happens to it)',
          reached: `${id} isn't being worked on, so no agent will pick this up`,
        }
      : recoveryRoute({
          item: id,
          lead: leading.has(id),
          coordinator: coordinatorOf(risk.run),
          since: risk.ended_at,
          now,
          graceMs: config.agentProblemGraceMs,
        });
    // Key fact first (B20): what may be lost, where, then how the run ended.
    const facts = [
      ...work,
      truth.on_main ? 'commits already on main' : null,
      truth.unverified ? 'unverified' : null,
      path ?? null,
      closed ?? `run ended (${END_REASON_LABELS[risk.run.end_reason!]})`,
    ].filter(Boolean);
    push({
      ...base,
      kind: 'unpushed_work',
      id: `unpushed_work:${risk.run.id}`,
      item_id: id,
      title: title(id),
      reason: facts.join(' · '),
      run_id: risk.run.id,
      reached_you: route.reached,
      explanation: explain.unpushed_work({
        item: id,
        facts: work,
        path: path ?? null,
        ended: END_REASON_LABELS[risk.run.end_reason!],
        onMain: truth.on_main,
        unverified: truth.unverified,
        waiting: truth.unverified && waitingOnHelper(items.get(id)!.project_key),
        closed,
        route,
      }),
    });
  }

  // Parked runs: too long, or ready to resume with nobody resuming them.
  const waitReader = new WaitReader(db, now, s.index);
  for (const run of runs.open.filter((r) => r.state === 'parked')) {
    const since = run.parked_at ?? run.updated_at;
    const waiting = parseJson<WaitingOn>(run.waiting_on) ?? {};
    const observation = parseJson<{ dispatch_id: string; state: string; by: string; at: string }>(
      run.dispatch_observation,
    );
    const storedAudit = runAudit(run);
    const audit = freshAudit(run, now, PARKED_AUDIT_FRESH_MS);
    const auditLost =
      storedAudit && (!audit || audit.outcome !== 'in_progress' || audit.liveness !== 'live');
    const custody =
      auditLost ||
      (observation &&
        observation.state !== 'live' &&
        !(audit && verifiedLiveDispatch(run, audit.key, now)));
    const cycle = waitReader.wakeCycle(run);
    const sourceMissing =
      !!waiting.wake?.source_item &&
      (!s.index.status(waiting.wake.source_item) ||
        s.index.status(waiting.wake.source_item) === 'canceled');
    const info = parkInfo(db, run, now, s.index);
    const missingWake =
      !info.resume_ready &&
      waiting.orchestrator &&
      (!waiting.wake || cycle || sourceMissing || ms(waiting.wake.due_at) < ms(now));
    if (custody) {
      const coordinator = coordinatorOf(run);
      const actor = coordinator ?? 'the owner';
      const state = auditLost
        ? audit
          ? `dispatch ${audit.outcome}, liveness ${audit.liveness}`
          : 'audit stale, custody unknown'
        : observation!.state.replaceAll('_', ' ');
      const dispatchId = auditLost ? storedAudit!.key : observation!.dispatch_id;
      push({
        ...base,
        kind: 'dispatch_custody',
        id: `dispatch_custody:${run.id}`,
        item_id: run.item_id,
        title: title(run.item_id),
        run_id: run.id,
        reason: `${run.item_id} keeps its claim · Orca ${state} reported for ${dispatchId} · custody needs checking`,
        reached_you: `A parked claim has no verified live dispatch`,
        explanation: {
          what: `${run.item_id} is parked and keeps its claim. ${auditLost ? 'The host helper' : observation!.by} reported Orca ${state} for dispatch ${dispatchId} at ${auditLost ? storedAudit!.observed_at : observation!.at}.`,
          fix: `${actor}: verify the current dispatch and worktree, name the next wake event, then record a live handoff or decide the safe next step. This report does not release the claim or authorize host work.`,
          who: coordinator ? 'agent' : 'owner',
          who_text: coordinator ? `Coordinator: ${coordinator}` : 'You: no coordinator is named',
        },
      });
    } else if (missingWake) {
      // DKT-758: the agent that relays the wake holds this first, never the owner.
      const relay = waitRelay(db, run);
      const actor = waiting.wake?.actor ?? relay?.name ?? 'the parked agent';
      const why = cycle
        ? 'the named wake depends on this parked item'
        : !waiting.wake
          ? 'no wake event, actor and deadline are named'
          : sourceMissing
            ? `wake source ${waiting.wake.source_item} is unavailable`
            : `the named wake was due ${waiting.wake.due_at}`;
      push({
        ...base,
        kind: 'wait_missing_wake',
        id: `wait_missing_wake:${run.id}`,
        item_id: run.item_id,
        title: title(run.item_id),
        run_id: run.id,
        reason: `${run.item_id} waits for a coordinator · ${why} · next: ${actor}`,
        reached_you: 'The coordinator wait needs a named next event',
        explanation: {
          what: `${run.item_id} is parked and keeps its claim, but ${why}. Docket cannot wake the Orca session.`,
          fix: `${actor}: record an external wake event and deadline with update_run_status, or revise the wait. Verify custody before any handoff; no claim or host action is automatic.`,
          who: 'agent',
          who_text:
            relay?.who_text ??
            'The parked agent: no orchestrator, coordinator or producer is recorded',
        },
      });
    }
    if (
      !custody &&
      !missingWake &&
      info.resume_ready &&
      ms(now) - ms(info.ready_since!) >= config.resumeUnattendedMs
    ) {
      const items2 = waiting.items ?? [];
      const why =
        info.reason ??
        (items2.length > 0 && items2.every((id) => s.index.status(id) === 'done')
          ? `${items2.join(', ')} ${items2.length === 1 ? 'is' : 'are'} done`
          : items2.length > 0
            ? `${items2.join(', ')} cleared`
            : 'its wait time has passed');
      const parked = durationLabel(ms(now) - ms(since));
      push({
        ...base,
        kind: 'resume_unattended',
        id: `resume_unattended:${run.id}`,
        item_id: run.item_id,
        title: title(run.item_id),
        reason: `Ready to resume: ${why} · parked ${parked}`,
        run_id: run.id,
        explanation: explain.resume_unattended({ item: run.item_id, why, parked }),
      });
    }
    // Decision 48: an owner's decision holds it, and aging restarts when the owner lifts it.
    const hold = decisionHold(db, run);
    const aging = agingFrom(since, hold);
    // DKT-687: the owner's stop holds it like an owner's decision does, while it is the stop's park.
    if (
      !custody &&
      !missingWake &&
      !heldByOwner(hold) &&
      !(run.parked_reason === OWNER_STOPPED && ownerStopped(db, run.id)) &&
      ms(now) - ms(aging) >= config.parkMaxMs
    ) {
      // DKT-246: a person label alone cannot make a problem the owner's. A
      // current action appears separately in owner_actions; legacy unmatched
      // parks stay with the producer and coordinator.
      // DKT-758: an orchestrator wait goes first to its relay, else to the parked lead itself.
      const relay = waiting.orchestrator ? waitRelay(db, run) : null;
      const route: RecoveryRoute = waiting.person
        ? {
            who: 'agent',
            who_text: `Producer and coordinator of ${run.item_id}`,
            reached: null,
          }
        : recoveryRoute({
            item: run.item_id,
            lead: !!waiting.orchestrator && !relay,
            coordinator: waiting.orchestrator ? (relay?.name ?? null) : coordinatorOf(run),
            since: new Date(ms(aging) + config.parkMaxMs).toISOString(),
            now,
            graceMs: config.agentProblemGraceMs,
          });
      if (relay?.kind === 'lead') route.who_text = relay.who_text;
      push({
        ...base,
        kind: 'parked_too_long',
        id: `parked_too_long:${run.id}`,
        item_id: run.item_id,
        title: title(run.item_id),
        reason: `Parked since ${dayLabel(since)} · waiting on ${waitingLine(waiting)} · keeps its claim`,
        run_id: run.id,
        reached_you: route.reached,
        explanation: explain.parked_too_long({
          item: run.item_id,
          since: dayLabel(since),
          waiting: waitingLine(waiting),
          route,
        }),
      });
    }
    // Decision 45: the flags the two-minute check raised. Agents first, by the same routing.
    if (run.is_lead !== 1) continue;
    // Decision 53: a held run raises nothing, even before the next check clears its flags.
    for (const flag of heldByOwner(hold) ? [] : openWaitFlags(run)) {
      const route = recoveryRoute({
        item: run.item_id,
        lead: false,
        coordinator: waitCoordinator(db, run, items.get(run.item_id)!.project_key),
        since: flag.since,
        now,
        graceMs: config.agentProblemGraceMs,
      });
      const waited = durationLabel(ms(now) - ms(since));
      push({
        ...base,
        kind: flag.kind,
        id: `${flag.kind}:${run.id}:${flag.on}`,
        item_id: run.item_id,
        title: title(run.item_id),
        reason:
          flag.kind === 'wait_no_next_step'
            ? `Waiting on ${flag.on} with no next step · ${flag.step}`
            : `Waiting on an owner decision nobody has asked for · ${flag.step}`,
        related: flag.on === run.item_id ? [] : [flag.on],
        run_id: run.id,
        reached_you: route.reached,
        explanation:
          flag.kind === 'wait_no_next_step'
            ? explain.wait_no_next_step({
                item: run.item_id,
                on: flag.on,
                waited,
                step: flag.step,
                route,
              })
            : explain.wait_owner_unasked({ item: run.item_id, on: flag.on, route }),
      });
    }
  }
}

/** Decision 45: the item page's wait card, and the parked runs waiting on this item. */
function waitOf(r: ReadContext, id: string, index: BlockIndex) {
  const reader = new WaitReader(r.db, r.now, index);
  const lead = r.db.sqlite
    .prepare("SELECT * FROM runs WHERE item_id = ? AND is_lead = 1 AND state = 'parked'")
    .get(id) as RunRow | undefined;
  const waiting = reader.waitersOn(id);
  return {
    wait: lead ? reader.card(lead) : null,
    ...(waiting.total > 0 ? { waiting_runs: waiting } : {}),
  };
}

/**
 * Words for an item nobody will pick up again (decision 41): "was canceled by
 * your decision", "was canceled", "is deferred (in Planning)". Null for an item
 * still in play. "Your decision" means the owner canceled it, or an active owner
 * decision is scoped to it or names it.
 */
function closedWords(db: Db, item: ItemRow | undefined): string | null {
  if (!item) return null;
  if (item.status === 'inbox' || item.status === 'planning') {
    return `is deferred (in ${item.status === 'inbox' ? 'Inbox' : 'Planning'})`;
  }
  if (item.status !== 'canceled') return null;
  const canceledBy = db.sqlite
    .prepare(
      `SELECT actor_kind FROM events WHERE item_id = ? AND type = 'item.status_changed'
       AND json_extract(data, '$.status.new') = 'canceled' ORDER BY seq DESC LIMIT 1`,
    )
    .get(item.id) as { actor_kind: string } | undefined;
  if (canceledBy?.actor_kind === 'owner') return 'was canceled by your decision';
  const named = new RegExp(`(?<![A-Za-z0-9-])${item.id}(?![A-Za-z0-9])`);
  const decisions = db.sqlite
    .prepare(
      `SELECT scope_kind, scope_id, title, decision_md FROM decision_records
       WHERE project_key = ? AND authority = 'owner' AND status = 'active'`,
    )
    .all(item.project_key) as {
    scope_kind: string;
    scope_id: string | null;
    title: string;
    decision_md: string;
  }[];
  const byDecision = decisions.some(
    (d) =>
      ((d.scope_kind === 'item' || d.scope_kind === 'epic') && d.scope_id === item.id) ||
      named.test(d.title) ||
      named.test(d.decision_md),
  );
  return byDecision ? 'was canceled by your decision' : 'was canceled';
}

/** "Nov 21, 3:00 AM", in the service's time zone (the one backups are scheduled in). */
const STAMP: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
};

/**
 * DKT-711: requested workers lost for good: not asked for again on their ticket since, the
 * ticket still open, and the `run.ended` of their run woke nobody (no `chat_wakes` row).
 */
export const LOST_REQUESTS_SQL = `SELECT d.item_id, d.role, d.run_id, coalesce(d.ended_at, d.created_at) AS ended_at
  FROM dispatches d JOIN items i ON i.id = d.item_id
  WHERE d.requested_by = 'producer' AND d.state = 'lost' AND d.run_id IS NOT NULL
    AND i.status NOT IN ('done', 'canceled') AND i.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM dispatches again WHERE again.item_id = d.item_id
      AND again.role = d.role AND again.requested_by = 'producer' AND again.rowid > d.rowid)
    AND NOT EXISTS (SELECT 1 FROM events e INDEXED BY events_item_type_seq
      WHERE e.item_id = d.item_id AND e.type = 'run.ended'
        AND json_extract(e.data, '$.run_id') = d.run_id
        AND EXISTS (SELECT 1 FROM chat_wakes cw WHERE cw.event_cursor = e.seq))`;

/**
 * DKT-711: whether the planner's last flag of these kinds on a ticket woke a hosted producer chat.
 * A paused project or one without a chat drops that wake; then the Problem wakes it instead.
 */
const FLAG_WOKE_SQL = `SELECT EXISTS (SELECT 1 FROM chat_wakes cw WHERE cw.event_cursor = e.seq) AS woke
  FROM events e INDEXED BY events_item_type_seq
  WHERE e.item_id = @item AND e.type = 'run.wait_flagged'
    AND json_extract(e.data, '$.kind') IN (SELECT value FROM json_each(@kinds))
    AND (@dispatch IS NULL OR json_extract(e.data, '$.dispatch_id') = @dispatch)
  ORDER BY e.seq DESC LIMIT 1`;
const STUCK_FLAGS = JSON.stringify([
  'worker_start_exhausted',
  'worker_restart_exhausted',
  'worker_branch_unverified',
]);

function problemsOf({
  s,
  allScope,
  runs,
  deferredCounts,
  backupError,
  backupTrouble,
  config,
  drift,
  checkIns,
  calmRuns,
  stuck,
  wakeOnly = false,
}: ProblemsInput): Problem[] {
  const { index, items, now } = s;
  const base = { related: [] as string[], link_id: null, run_id: null, resource_ids: [] };
  const list: { p: Problem; holds: number }[] = [];
  const holds = (id: string | null) => (id ? index.unblocks(id).length : 0);
  const push = (p: Problem) => {
    if (!wakeOnly || producerWakeProblem(p)) list.push({ p, holds: holds(p.item_id) });
  };
  const title = (id: string) => items.get(id)?.title ?? null;
  const sql = s.db.sqlite;
  const activeBranches = (item: ItemRow): number => {
    const raw = (item as ItemRow & { branches?: string | null }).branches;
    if (!raw) return 0;
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter(
            (branch) =>
              branch &&
              typeof branch === 'object' &&
              typeof branch.name === 'string' &&
              typeof branch.at === 'string' &&
              !branch.removed,
          ).length
        : 0;
    } catch {
      return 0;
    }
  };

  const githubTrouble = wakeOnly ? null : githubSyncTrouble(s.db, now, s.inScope);
  if (githubTrouble) {
    push({
      ...base,
      kind: 'github_sync',
      id: `github_sync:${githubTrouble.since}`,
      item_id: null,
      title: null,
      reason: 'GitHub sync is unhealthy; PR facts use reported artifacts or stay unknown',
      explanation: explain.github_sync({ auth: githubTrouble.kind === 'auth' }),
    });
  }
  for (const trouble of wakeOnly ? [] : githubMergeQueueTroubles(s.db, now, s.inScope)) {
    push({
      ...base,
      kind: 'merge_queue_failure',
      id: `merge_queue_failure:${trouble.repo.toLowerCase()}:${trouble.episode_run_id}`,
      item_id: null,
      title: null,
      reason: `Merge queue in ${trouble.repo} repeatedly failed ${trouble.job}`,
      explanation: explain.merge_queue_failure(trouble),
    });
  }

  // DKT-136: an overdue check-in goes to the producer first, and is the one problem for its
  // run: a lead silent past its own check-in is that problem, not a stale run for the owner.
  const overdue = new Set(checkIns.map((o) => o.run.id));
  for (const o of checkIns) {
    if (wakeOnly) continue;
    const checkIn = checkInText(o, now);
    push({
      ...base,
      kind: o.pickup ? 'missed_pickup' : 'check_in_overdue',
      // One problem per check-in: acknowledging one never hides a later miss on the same run.
      id: `${o.pickup ? 'missed_pickup' : 'check_in_overdue'}:${o.run.id}:${o.due_at}`,
      item_id: o.run.item_id,
      title: title(o.run.item_id),
      reason: `${o.pickup ? 'Blocked: handoff not picked up' : 'Check-in overdue'} · ${checkIn} · next: ${o.route.name ?? 'you'}`,
      run_id: o.run.id,
      reached_you: o.route.reached,
      explanation: (o.pickup ? explain.missed_pickup : explain.check_in_overdue)({
        item: o.run.item_id,
        checkIn,
        route: o.route,
      }),
    });
  }

  // Stale lead runs: unknown, never finished (Principle III).
  const quiet = quietLeadsOf(
    s.db,
    runs.open.filter((r) => r.is_lead === 1).map((r) => r.id),
    now,
    s.windows.staleAfterMs,
  );
  const staleRuns = runs.open.filter(
    (r) =>
      r.is_lead === 1 &&
      quiet.has(r.item_id) &&
      !overdue.has(r.id) &&
      // DKT-136: quiet as declared (a wait inside its check-in, a picked-up handoff) isn't stale.
      !calmRuns.has(r.id),
  );
  const rejected = new Map<string, string>();
  if (staleRuns.length > 0) {
    const ids = staleRuns.map((r) => r.item_id);
    for (const e of sql
      .prepare(
        `SELECT item_id, max(at) AS at FROM events WHERE type = 'claim.rejected' AND item_id IN ${placeholders(ids.length)} GROUP BY item_id`,
      )
      .all(...ids) as { item_id: string; at: string }[]) {
      rejected.set(e.item_id, e.at);
    }
  }
  // Decision 41: a run silent only because Docket restarted is its agent's, within the grace.
  const restart = staleRuns.length
    ? (sql
        .prepare(
          "SELECT max(at) AS at FROM events INDEXED BY events_item_type_seq WHERE item_id IS NULL AND type = 'service.restarted'",
        )
        .get() as {
        at: string | null;
      })
    : null;
  const inRestartGrace = (r: RunRow) =>
    !!restart?.at &&
    ms(r.last_signal_at) < ms(restart.at) &&
    ms(now) < ms(restart.at) + config.restartGraceMs &&
    !!r.lease_expires_at &&
    ms(r.lease_expires_at) > ms(now);
  for (const r of staleRuns) {
    const silentSince = quiet.get(r.item_id)!.silent_since;
    const silent = durationLabel(ms(now) - ms(silentSince));
    const lease = r.lease_expires_at
      ? ms(r.lease_expires_at) > ms(now)
        ? `the lease expires in ${durationLabel(ms(r.lease_expires_at) - ms(now))}`
        : 'the lease has run out'
      : 'it holds no lease';
    const rej = rejected.get(r.item_id);
    const claim =
      rej && ms(rej) >= ms(r.created_at)
        ? ` · another agent's claim was rejected ${durationLabel(ms(now) - ms(rej))} ago`
        : '';
    const item = items.get(r.item_id);
    const route = checkInRoute({
      item: r.item_id,
      producer: item?.epic_id ? producerPresence(s.db, item.epic_id, now) : null,
      coordinator: item ? waitCoordinator(s.db, r, item.project_key) : null,
      since: silentSince,
      now,
      graceMs: config.producerGraceMs,
    });
    const parkEndedBy =
      r.lease_expires_at && ms(r.lease_expires_at) > ms(now)
        ? coordinatorParkOf(r)?.ended_at && coordinatorParkOf(r)!.by
        : undefined;
    push({
      ...base,
      kind: 'stale_run',
      id: `stale_run:${r.id}`,
      item_id: r.item_id,
      title: title(r.item_id),
      reason: `Lead silent for ${silent} · ${lease} · treated as unknown, not finished${claim}`,
      run_id: r.id,
      // A grace timer does not create an owner action while an agent can triage.
      reached_you:
        !inRestartGrace(r) && !parkEndedBy && route.who === 'owner' ? route.reached : null,
      explanation: explain.stale_run({
        item: r.item_id,
        silent,
        lease,
        restarted: inRestartGrace(r),
        // Decision 44: silent because a coordinator parked it; its short lease decides.
        parkEndedBy,
        route,
      }),
    });
  }

  // A successful finish can exhaust the restart budget. Its run.ended already woke
  // the producer. Read the latest lead event in one batch, even for tied timestamps.
  if (!wakeOnly) {
    const held = new Set(runs.open.filter((r) => r.is_lead).map((r) => r.item_id));
    const candidates = [...runs.latestLead.keys()].filter(
      (id) => items.get(id)?.status === 'progress' && !held.has(id),
    );
    for (const row of exhaustedRestarts(s.db, candidates)) {
      const reason = PROBLEM_HEADLINE_TITLES.worker_restart_exhausted;
      push({
        ...base,
        kind: 'worker_restart_exhausted',
        id: `worker_restart_exhausted:${row.run_id}`,
        item_id: row.item_id,
        title: title(row.item_id),
        reason,
        run_id: row.run_id,
        observed_at: row.at,
        reached_you: null,
        explanation: {
          who: 'agent',
          who_text: 'The producer',
          what: reason,
          fix: PROBLEM_RESOLVERS.worker_restart_exhausted[1],
        },
      });
    }
  }

  // Failed lead runs nobody has picked up. DKT-136: the epic's producer triages first.
  for (const r of failedRuns(s, runs)) {
    const item = items.get(r.item_id);
    const route = checkInRoute({
      item: r.item_id,
      producer: item?.epic_id ? producerPresence(s.db, item.epic_id, now) : null,
      coordinator: item ? waitCoordinator(s.db, r, item.project_key) : null,
      since: r.updated_at,
      now,
      graceMs: config.producerGraceMs,
    });
    push({
      ...base,
      kind: 'failed_run',
      id: `failed_run:${r.id}`,
      item_id: r.item_id,
      title: title(r.item_id),
      reason: `${r.error ? `Run failed: ${sentence(r.error)}` : 'Run failed.'} Nothing retries automatically · Blocked · next: ${route.name ?? 'you'}`,
      run_id: r.id,
      reached_you: route.reached,
      explanation: explain.failed_run({
        item: r.item_id,
        error: r.error ? sentence(r.error) : null,
        route,
      }),
    });
  }

  // DKT-711: a Docket worker lost on a ticket the planner won't restart (In progress, Review)
  // is a failed run too: nothing retries it. It wakes the producer only if the loss's flag didn't.
  // A flag not written yet (before the planner's next pass) counts as waking: it decides then.
  const flagWoke = (item: string, kinds: string, dispatch: string | null) =>
    wakeOnly &&
    !!(
      (sql.prepare(FLAG_WOKE_SQL).get({ item, kinds, dispatch }) as { woke: number } | undefined)
        ?.woke ?? 1
    );
  for (const lost of stuck.notReady) {
    const item = items.get(lost.item_id);
    if (!item || flagWoke(item.id, '["worker_lost_not_ready"]', lost.dispatch_id)) continue;
    const route = checkInRoute({
      item: item.id,
      producer: item.epic_id ? producerPresence(s.db, item.epic_id, now) : null,
      coordinator: projectCoordinators(s.db, item.project_key)[0] ?? null,
      since: lost.since,
      now,
      graceMs: config.producerGraceMs,
    });
    push({
      ...base,
      kind: 'failed_run',
      id: `failed_run:lost:${lost.dispatch_id}`,
      item_id: item.id,
      title: item.title,
      reason: `${item.id}'s worker was lost. Nothing restarts it, because ${item.id} isn't Ready · Blocked · next: ${route.name ?? 'you'}`,
      run_id: lost.run_id,
      reached_you: route.reached,
      observed_at: lost.since,
      explanation: explain.failed_run({ item: item.id, error: null, route, lost }),
    });
  }

  // DKT-527: a box that its worker left behind, from Docket's own record: its dispatch ended or
  // was lost an hour ago and its box isn't reported deleted, or the sweep found it can't go.
  // One Problem per box, routed like a failed run; it goes with an accepted "deleted".
  for (const box of sql.prepare(LEFT_BOXES_SQL).all({ before: hourBefore(now) }) as LeftBox[]) {
    const item = items.get(box.item_id);
    if (!item) continue;
    const route = checkInRoute({
      item: item.id,
      producer: item.epic_id ? producerPresence(s.db, item.epic_id, now) : null,
      coordinator: projectCoordinators(s.db, item.project_key)[0] ?? null,
      since: box.box_finding_at ?? box.since,
      now,
      graceMs: config.producerGraceMs,
    });
    const work = boxWork(s.db, box);
    push({
      ...base,
      kind: 'dispatch_resources',
      id: `dispatch_resources:box:${box.id}`,
      item_id: item.id,
      title: item.title,
      run_id: box.run_id,
      reason: `${item.id}'s cloud box ${box.box_name ?? ''} is still there after its worker ended · next: ${route.name ?? 'you'}`,
      reached_you: route.reached,
      observed_at: box.box_finding_at ?? box.since,
      explanation: explain.box_left({
        item: item.id,
        box: box.box_name,
        work,
        finding: box.box_finding,
        route,
      }),
    });
  }

  // DKT-775: an SSH worker's worktree left behind, one Problem per dispatch, routed like the box.
  for (const tree of sql
    .prepare(LEFT_WORKTREES_SQL)
    .all({ before: hourBefore(now) }) as LeftWorktree[]) {
    const item = items.get(tree.item_id);
    if (!item) continue;
    const observed = tree.hold_reason ? tree.updated_at : tree.since;
    const route = checkInRoute({
      item: item.id,
      producer: item.epic_id ? producerPresence(s.db, item.epic_id, now) : null,
      coordinator: projectCoordinators(s.db, item.project_key)[0] ?? null,
      since: observed,
      now,
      graceMs: config.producerGraceMs,
    });
    const folder = worktreeFolder(tree);
    const machine = tree.machine ?? 'its SSH machine';
    push({
      ...base,
      kind: 'dispatch_resources',
      id: `dispatch_resources:worktree:${tree.id}`,
      item_id: item.id,
      title: item.title,
      run_id: tree.run_id,
      reason: `${item.id}'s SSH worktree ${folder} on ${machine} is still there after its worker ended · next: ${route.name ?? 'you'}`,
      reached_you: route.reached,
      observed_at: observed,
      explanation: explain.worktree_left({
        item: item.id,
        machine,
        folder,
        work: boxWork(s.db, tree),
        reason: tree.hold_reason,
        route,
      }),
    });
  }

  // DKT-711: a Ready ticket that Docket won't start again, routed like a failed run.
  for (const [id, stop] of stuck.ready) {
    const item = items.get(id);
    if (!item || flagWoke(id, STUCK_FLAGS, null)) continue;
    const route = checkInRoute({
      item: id,
      producer: item.epic_id ? producerPresence(s.db, item.epic_id, now) : null,
      coordinator: projectCoordinators(s.db, item.project_key)[0] ?? null,
      since: stop.since,
      now,
      graceMs: config.producerGraceMs,
    });
    push({
      ...base,
      kind: 'start_stopped',
      id: `start_stopped:${id}`,
      item_id: id,
      title: item.title,
      reason: `Docket won't start ${id} again: ${stop.what.toLowerCase()} · next: ${route.name ?? 'you'}`,
      reached_you: route.reached,
      observed_at: stop.since,
      explanation: explain.start_stopped({ item: id, what: stop.what, said: stop.said, route }),
    });
  }

  // DKT-711: a requested worker lost for good whose end woke nobody (a paused project, no chat).
  for (const lost of sql.prepare(LOST_REQUESTS_SQL).all() as {
    item_id: string;
    role: string;
    run_id: string;
    ended_at: string;
  }[]) {
    const item = items.get(lost.item_id);
    if (!item) continue;
    const epic = item.type === 'Epic' ? item.id : item.epic_id;
    const route = checkInRoute({
      item: lost.item_id,
      producer: epic ? producerPresence(s.db, epic, now) : null,
      coordinator: projectCoordinators(s.db, item.project_key)[0] ?? null,
      since: lost.ended_at,
      now,
      graceMs: config.producerGraceMs,
    });
    push({
      ...base,
      kind: 'requested_worker_lost',
      id: `requested_worker_lost:${lost.run_id}`,
      item_id: lost.item_id,
      title: item.title,
      run_id: lost.run_id,
      reason: `${lost.item_id}'s ${lost.role} was lost for good, and nobody was told · next: ${route.name ?? 'you'}`,
      reached_you: route.reached,
      observed_at: lost.ended_at,
      explanation: explain.requested_worker_lost({ item: lost.item_id, role: lost.role, route }),
    });
  }

  // Work that may be lost or left running ranks before date and link problems.
  if (!wakeOnly) recoveryProblems(s, runs, config, push, base);
  // Instructions changed outside Docket: every later agent follows them (decision 30).
  if (!wakeOnly) for (const p of drift) push(p);

  for (const item of items.values()) {
    if (!isOpenStatus(item.status)) continue;

    // Date risk: planned to start before an unresolved blocker is planned to finish.
    const risky = dateRiskBlockers(index, item, (b) => plannedEnd(s, b));
    if (risky.length > 0) {
      const b = risky[0]!;
      push({
        ...base,
        kind: 'date_risk',
        id: `date_risk:${item.id}`,
        item_id: item.id,
        title: item.title,
        reason: `Planned start ${dayLabel(item.planned_start!)} is before its blocker ${b} is planned to finish (${dayLabel(plannedEnd(s, b)!)}).`,
        related: risky,
        explanation: explain.date_risk({
          item: item.id,
          start: dayLabel(item.planned_start!),
          blocker: b,
          blockerEnd: dayLabel(plannedEnd(s, b)!),
        }),
      });
    }

    for (const link of index.blockers.get(item.id) ?? []) {
      const blocker = link.from_id;
      // A canceled blocker never clears (§5.2): the owner removes the link.
      if (index.status(blocker) === 'canceled') {
        push({
          ...base,
          kind: 'canceled_blocker',
          id: `canceled_blocker:${link.id}`,
          item_id: item.id,
          title: item.title,
          reason: `Blocked by canceled ${blocker}. Remove the link, or reopen ${blocker}.`,
          related: [blocker],
          link_id: link.id,
          explanation: explain.canceled_blocker({ item: item.id, blocker }),
        });
        continue;
      }
      // A verified blocker that closed with deferred checks stays unresolved (§5.2).
      const deferred = deferredCounts.get(blocker) ?? 0;
      if (index.waitingFor(link) === 'verification' && deferred > 0) {
        push({
          ...base,
          kind: 'deferred_verified_blocker',
          id: `deferred_verified_blocker:${link.id}`,
          item_id: item.id,
          title: item.title,
          reason: `${item.id} needs ${blocker} verified, but ${deferred} ${deferred === 1 ? 'check was' : 'checks were'} deferred.`,
          related: [blocker],
          link_id: link.id,
          explanation: explain.deferred_verified_blocker({ item: item.id, blocker, deferred }),
        });
      }
    }
  }

  // DKT-239: seek only links touching scoped items through the two endpoint indexes.
  // One problem appears on both tickets through `related` without a global link walk.
  const crossing = allScope
    ? crossEpicTicketLinksForAll(s.db)
    : crossEpicTicketLinksForTickets(s.db, [...items.keys()]);
  for (const link of crossing) {
    const fromInScope = wakeOnly ? s.inScope(link.from_project) : items.has(link.from);
    const toInScope = wakeOnly ? s.inScope(link.to_project) : items.has(link.to);
    if (!fromInScope && !toInScope) continue;
    push({
      ...base,
      kind: 'cross_epic_link',
      id: `cross_epic_link:${link.link_id}`,
      item_id: fromInScope ? link.from : link.to,
      title: fromInScope ? link.from_title : link.to_title,
      reason: `${link.from} in ${link.from_epic} blocks ${link.to} in ${link.to_epic} across epics. Link the epics, or move the tickets into the same epic.`,
      related: [link.from, link.to],
      link_id: link.link_id,
      explanation: explain.cross_epic_link({
        from: link.from,
        to: link.to,
        fromEpic: link.from_epic,
        toEpic: link.to_epic,
      }),
    });
  }

  // Cycles (imported data can hold them; `link_items` refuses new ones).
  for (const cycle of cyclesOf(index, [...items.keys()])) {
    const members = cycle.filter((id) => items.has(id));
    if (members.length === 0 || !members.some((id) => isOpenStatus(items.get(id)!.status))) {
      continue;
    }
    const imported = cycle.every((id) => {
      const row = items.get(id) as (ItemRow & { imported?: number }) | undefined;
      return !!row?.imported;
    });
    const path = cycleText(index, cycle);
    const sorted = [...cycle].sort(compareIds);
    push({
      ...base,
      kind: 'cycle',
      id: `cycle:${sorted.join('+')}`,
      item_id: members[0]!,
      title: title(members[0]!),
      reason: `Dependency cycle${imported ? ' in imported data' : ''}: ${path}. None of them can start until one link is removed.`,
      related: cycle,
      explanation: explain.cycle({ path, members: sorted, imported }),
    });
  }

  // Decision 62: an In progress ticket nobody has worked on for days, one problem each.
  const inScope = [...items.values()].filter((i) => i.status === 'progress' && i.type !== 'Epic');
  if (inScope.length > 0) {
    const idle = idleTickets(s.db, now, { ids: inScope.map((i) => i.id) });
    for (const item of inScope) {
      const t = idle.get(item.id);
      // DKT-711: a lost worker's failed run already says nobody works on it.
      if (!t || stuck.notReady.some((lost) => lost.item_id === item.id)) continue;
      push({
        ...base,
        kind: 'idle_ticket',
        id: `idle_ticket:${item.id}`,
        item_id: item.id,
        title: item.title,
        reason: `${item.id} is In progress but nobody has worked on it since ${idleDay(t.since)}`,
        explanation: explainIdle({
          item: item.id,
          since: t.since,
          branches: activeBranches(item),
        }),
      });
    }
  }

  if (backupError && !wakeOnly) {
    push({
      ...base,
      kind: 'extra_backup_failed',
      id: 'extra_backup_failed',
      item_id: null,
      title: null,
      reason: `Extra backup copy failed: ${sentence(backupError)}`,
      explanation: explain.extra_backup_failed({ error: sentence(backupError) }),
    });
  }

  if (backupTrouble && !wakeOnly) {
    const t = backupTrouble;
    const when = (at: string) => new Date(at).toLocaleString('en-US', STAMP);
    const last = t.last_success_at ? when(t.last_success_at) : null;
    push({
      ...base,
      kind: 'backup_missed',
      // One per scheduled time, so acknowledging tonight's doesn't hide tomorrow's.
      id: `backup_missed:${t.due_at}`,
      item_id: null,
      title: null,
      reason:
        t.state === 'failed'
          ? `Last backup failed: ${sentence(t.error ?? 'unknown error')}`
          : `The backup due at ${when(t.due_at)} hasn't run`,
      explanation: explain.backup_missed({
        state: t.state,
        error: t.error ? sentence(t.error) : null,
        due: when(t.due_at),
        last,
      }),
    });
  }

  // What holds up the most work first; otherwise in the order found.
  return list
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => b.holds - a.holds || a.i - b.i)
    .map((x) => x.p);
}

/**
 * An item's problems (decision 37; the banner): those about it, plus the
 * radar findings and cycles it is part of.
 */
export function itemProblemsOf(all: readonly Problem[], id: string): Problem[] {
  return all.filter(
    (p) =>
      p.item_id === id ||
      ((p.kind === 'radar_conflict' || p.kind === 'cycle' || p.kind === 'cross_epic_link') &&
        p.related.includes(id)),
  );
}

const plannedEndStatements = new WeakMap<Db, ReturnType<Db['sqlite']['prepare']>>();
function plannedEnd(s: Scoped, id: string): string | null {
  const row = s.items.get(id);
  if (row) return row.planned_end;
  // A blocker in another project (blocking crosses projects).
  let statement = plannedEndStatements.get(s.db);
  if (!statement) {
    statement = s.db.sqlite.prepare('SELECT planned_end FROM items WHERE id = ?');
    plannedEndStatements.set(s.db, statement);
  }
  const other = statement.get(id) as { planned_end: string | null } | undefined;
  return other?.planned_end ?? null;
}

// ---- Deferred, not verified (BUILD_SPEC §5.6) ----

export interface DeferredInfo {
  rows: DeferredRow[];
  /** Deferred items per item, for the Problems row about verified blockers. */
  counts: Map<string, number>;
  /** Items with at least one deferred item that isn't verified yet (the Work filter). */
  unverified: Set<string>;
}

/**
 * Deferred human review items whose follow-up isn't done with its own review
 * approved, or that have no follow-up. Newest first.
 */
export function deferredOf(s: Scoped, includeExternalCounts = false): DeferredInfo {
  const rows = (
    s.db.sqlite
      .prepare(
        `SELECT h.id, h.item_id, h.text, h.last_decision, h.follow_up_item_id, h.updated_at,
                t.destination_item_id
         FROM hr_items h LEFT JOIN review_item_transfers t ON t.source_hr_item_id = h.id
         WHERE h.state = 'deferred'`,
      )
      .all() as {
      id: string;
      item_id: string;
      text: string;
      last_decision: string | null;
      follow_up_item_id: string | null;
      updated_at: string;
      destination_item_id: string | null;
    }[]
  ).filter((h) => includeExternalCounts || s.items.has(h.item_id));
  const counts = new Map<string, number>();
  const unverified = new Set<string>();
  const out: DeferredRow[] = [];
  const homeStatus = s.db.sqlite.prepare('SELECT status FROM items WHERE id = ?');
  const homeOpen = s.db.sqlite.prepare(
    "SELECT count(*) AS n FROM hr_items WHERE item_id = ? AND state <> 'approved'",
  );
  const homes = new Map<string, { status: Status | null; open: number }>();
  for (const h of rows) {
    counts.set(h.item_id, (counts.get(h.item_id) ?? 0) + 1);
    if (!s.items.has(h.item_id)) continue;
    const chain = h.destination_item_id ? reviewChain(s.db, h.id) : null;
    const currentHomeId = chain?.leaf.item_id ?? h.follow_up_item_id;
    if (currentHomeId && !homes.has(currentHomeId))
      homes.set(currentHomeId, {
        status: (homeStatus.get(currentHomeId) as { status: Status } | undefined)?.status ?? null,
        open: (homeOpen.get(currentHomeId) as { n: number }).n,
      });
    const current = currentHomeId ? homes.get(currentHomeId) : null;
    const verified = current?.status === 'done' && current.open === 0;
    if (verified) continue;
    unverified.add(h.item_id);
    let last: { note?: string | null; at?: string } = {};
    try {
      last = h.last_decision ? (JSON.parse(h.last_decision) as typeof last) : {};
    } catch {
      last = {};
    }
    out.push({
      item_id: h.item_id,
      title: s.items.get(h.item_id)!.title,
      hr_item_id: h.id,
      text: h.text,
      note: last.note ?? null,
      deferred_at: last.at ?? h.updated_at,
      follow_up:
        currentHomeId && current?.status ? { id: currentHomeId, status: current.status } : null,
      ...(chain?.lastMove
        ? {
            moved_to: {
              item_id: chain.leaf.item_id,
              hr_item_id: chain.leaf.id,
              reason: chain.lastMove.reason,
            },
          }
        : {}),
    });
  }
  out.sort(
    (a, b) => b.deferred_at.localeCompare(a.deferred_at) || compareIds(a.item_id, b.item_id),
  );
  return { rows: out, counts, unverified };
}

// ---- Links ----

function linkEdges(db: Db, index: BlockIndex, ids: Set<string>, mode: 'among' | 'touching') {
  if (ids.size === 0) return [];
  const list = [...ids];
  const rows = db.sqlite
    .prepare(
      `SELECT id, from_id, to_id, type, satisfied_when, reason FROM links
       WHERE from_id IN ${placeholders(list.length)} OR to_id IN ${placeholders(list.length)}
       ORDER BY from_id, to_id, id`,
    )
    .all(...list, ...list) as {
    id: string;
    from_id: string;
    to_id: string;
    type: 'blocks' | 'relates';
    satisfied_when: 'done' | 'merged' | 'verified' | null;
    reason: string | null;
  }[];
  const edges: LinkEdge[] = [];
  for (const l of rows) {
    if (mode === 'among' && !(ids.has(l.from_id) && ids.has(l.to_id))) continue;
    edges.push({
      link_id: l.id,
      reason: l.reason,
      from: l.from_id,
      to: l.to_id,
      type: l.type,
      satisfied_when: l.type === 'blocks' ? index.rule(l) : null,
      cleared: l.type === 'blocks' ? index.cleared(l) : null,
    });
  }
  return edges;
}

/** Live item rows by ID (any project), sorted by priority then ID. */
function rowsById(db: Db, ids: Iterable<string>): ItemRow[] {
  const list = [...new Set(ids)];
  if (list.length === 0) return [];
  return (
    db.sqlite
      .prepare(
        `SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key
         WHERE p.deleted_at IS NULL AND i.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(list)) as ItemRow[]
  ).sort(byPriorityThenId);
}

/**
 * Every `blocks` link inside a cycle that touches `ids` (BUILD_SPEC §5.2):
 * the Dependencies tab offers *Remove "A blocks B"* for each one, including
 * links that don't touch the item itself.
 */
function cycleEdges(index: BlockIndex, ids: Set<string>): LinkEdge[] {
  const edges: LinkEdge[] = [];
  for (const component of cyclesOf(index, [...ids])) {
    if (!component.some((id) => ids.has(id))) continue;
    const members = new Set(component);
    for (const id of component) {
      for (const l of index.dependents.get(id) ?? []) {
        if (!members.has(l.to_id)) continue;
        edges.push({
          link_id: l.id,
          from: l.from_id,
          to: l.to_id,
          type: 'blocks',
          satisfied_when: index.rule(l),
          cleared: index.cleared(l),
        });
      }
    }
  }
  return edges;
}

/** `a` plus the edges of `b` it doesn't have yet (by link ID). */
function mergeEdges(a: LinkEdge[], b: LinkEdge[]): LinkEdge[] {
  const seen = new Set(a.map((e) => e.link_id));
  return [...a, ...b.filter((e) => !seen.has(e.link_id) && seen.add(e.link_id))];
}

/** Bytes under `dir` (documents), or null when it can't be read. */
function dirBytes(dir: string): number | null {
  try {
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (entry.isFile()) total += statSync(join(entry.parentPath, entry.name)).size;
    }
    return total;
  } catch {
    return null;
  }
}

const fileBytes = (path: string): number | null => {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
};
/** The sum of the sizes that exist; null when none does. */
const sumBytes = (sizes: (number | null)[]): number | null =>
  sizes.some((n) => n !== null) ? sizes.reduce<number>((a, n) => a + (n ?? 0), 0) : null;

// ---- Health (`/readyz` checks, for the sidebar health line) ----

let migrationsCurrent: boolean | null = null;

function healthOf(r: ReadContext, deps: ServiceDeps): BootstrapResponse['health'] {
  const checks: Record<string, string> = {};
  const dir = (path: string) => {
    try {
      return statSync(path).isDirectory() ? 'ok' : 'missing';
    } catch (err) {
      return (err as NodeJS.ErrnoException).code ?? 'error';
    }
  };
  checks.data_dir = dir(deps.config.dataDir);
  checks.docs_dir = dir(deps.config.paths.docs);
  try {
    r.db.sqlite.prepare('SELECT 1').get();
    checks.database = 'ok';
  } catch (err) {
    checks.database = (err as { code?: string }).code ?? 'error';
  }
  try {
    // Migrations only change with a new build, so read the files once.
    migrationsCurrent ??= migrationStatus(r.db).current;
    checks.migrations = migrationsCurrent ? 'ok' : 'pending';
  } catch {
    checks.migrations = 'error';
  }
  const status = Object.values(checks).every((v) => v === 'ok') ? 'ready' : 'not_ready';
  // Agent clients with a signal in the last 24 hours ("Healthy · 3 clients").
  const clients = (
    r.db.sqlite
      .prepare('SELECT count(DISTINCT client) AS n FROM runs WHERE last_signal_at >= ?')
      .get(new Date(ms(r.now) - 86_400_000).toISOString()) as { n: number }
  ).n;
  if (clients > 0) checks.clients = String(clients);
  return { status, checks };
}

// ---- The service ----

// Seek open owner sources before reading their items by primary key. The
// indexed Planning branch admits only unclaimed epics, never shaped children.
export const CROSS_PROJECT_OWNER_CANDIDATES_SQL = `WITH candidates(item_id) AS (
  SELECT item_id FROM questions INDEXED BY questions_one_open
    WHERE answered_at IS NULL AND withdrawn_at IS NULL
  UNION SELECT item_id FROM packets INDEXED BY packets_one_open WHERE state = 'open'
  UNION SELECT item_id FROM design_reviews INDEXED BY design_reviews_open_item WHERE state = 'open'
  UNION SELECT item_id FROM review_moves INDEXED BY review_moves_state WHERE state = 'pending'
  UNION SELECT item_id FROM resolutions INDEXED BY resolutions_open WHERE state = 'open'
  UNION SELECT i.id FROM projects p JOIN items i INDEXED BY items_project_status
    ON i.project_key = p.key AND i.status = 'planning'
    WHERE p.deleted_at IS NULL AND p.key <> ? AND i.type = 'Epic'
      AND NOT EXISTS (SELECT 1 FROM runs r INDEXED BY runs_item
        WHERE r.item_id = i.id AND r.is_lead = 1)
)
SELECT i.* FROM candidates c JOIN items i ON i.id = c.item_id
  JOIN projects p ON p.key = i.project_key
  WHERE i.project_key <> ? AND i.status NOT IN ('done', 'canceled')
    AND i.archived_at IS NULL AND p.deleted_at IS NULL`;

export function createViewsService(
  deps: ServiceDeps,
  liveSessions: () => LiveQuestionSession[] = () => [],
  /** DKT-711: given by services.ts, which may load the dispatcher (views.ts can't: a cycle). */
  stuck: (db: Db, now: string) => WorkerStops = () => ({ ready: new Map(), notReady: [] }),
): ViewsService {
  const windows = () => windowsOf(deps.config);
  // Needs you is read repeatedly between writes. A lease can expire without
  // an event, so even an unchanged event sequence gets a short clock expiry.
  const stalledCache = new WeakMap<
    Db,
    {
      seq: number;
      expiresAt: number;
      scopes: Map<
        string,
        {
          stalled: Map<string, string>;
          onsets: Map<string, string>;
          states: Map<string, WorkflowState>;
          leaseDeadlineAt?: string;
        }
      >;
    }
  >();

  type CustodyRow = Pick<
    RunRow,
    | 'id'
    | 'item_id'
    | 'is_lead'
    | 'state'
    | 'last_signal_at'
    | 'last_signal_kind'
    | 'orca_presence_at'
    | 'lease_expires_at'
    | 'updated_at'
    | 'orchestrator'
  >;
  function custodyState(x: CustodyRow, w: RunWindows, now: string) {
    const state = displayRunState(x, w, now);
    const open = isRunOpen(x.state);
    const lease: RunCustodyResponse['lease'] =
      x.is_lead !== 1
        ? 'none'
        : x.state === 'parked' || x.state === 'needs_input'
          ? 'paused'
          : !open
            ? 'released'
            : state === 'stale' ||
                (x.lease_expires_at !== null && ms(x.lease_expires_at) <= ms(now))
              ? 'expired'
              : 'held';
    return { state, lease, at: open ? x.last_signal_at : x.updated_at };
  }

  /** The extra backup copy's last error, once the backup service exists (US10). */
  function backupError(r: ReadContext): string | null {
    try {
      const extra = deps
        .services()
        .backup.status(r)
        .find((b) => b.location === 'extra');
      return extra?.last_error ?? null;
    } catch (err) {
      if (isNotImplemented(err)) return null;
      throw err;
    }
  }

  /** Decision 41: the nightly backup failed or is overdue. */
  function backupTroubleOf(r: ReadContext): BackupTrouble | null {
    try {
      return deps.services().backup.trouble(r);
    } catch (err) {
      if (isNotImplemented(err)) return null;
      throw err;
    }
  }

  /** Decision 43: the newest successful backup at any location. */
  function lastBackupAt(r: ReadContext): string | null {
    try {
      const times = deps
        .services()
        .backup.status(r)
        .map((b) => b.last_success_at)
        .filter((t): t is string => t !== null)
        .sort();
      return times.at(-1) ?? null;
    } catch (err) {
      if (isNotImplemented(err)) return null;
      throw err;
    }
  }

  /**
   * Open packets and questions of these items. With `groups` (DKT-659: several
   * questions on) only questions needed now ask the owner, each its own row, and
   * a review the owner is discussing doesn't; without, one question per item, as before.
   */
  function attention(s: Pick<Scoped, 'db' | 'items'>, groups?: readonly QuestionGroup[] | null) {
    const ids = [...s.items.keys()];
    const openIds = ids.filter((id) => {
      const item = s.items.get(id)!;
      return item.status !== 'done' && item.status !== 'canceled' && item.archived_at === null;
    });
    const packets = openPackets(s.db, ids);
    if (!groups) {
      const questions = openQuestions(s.db, openIds);
      return { packets, questions, asked: [...questions.values()] };
    }
    const needed = new Set(groups.flatMap((g) => g.needed.map((q) => q.id)));
    for (const g of groups)
      for (const x of g.discussion) if (x.kind === 'packet') packets.delete(x.item_id);
    const asked = openQuestionRows(s.db, openIds).filter((q) => needed.has(q.id));
    const questions = new Map<string, OpenQuestion>();
    for (const q of asked) questions.set(q.item_id, q);
    return { packets, questions, asked };
  }

  /** DKT-659: the question entries shared by every owner summary. */
  const questionGroups = (r: ReadContext): QuestionGroup[] | null => questionEntries(r, deps, null);
  /** Each needed question's entry, for the router: all of them are one owner action. */
  const groupByQuestion = (groups: readonly QuestionGroup[] | null) =>
    groups ? new Map(groups.flatMap((g) => g.needed.map((q) => [q.id, g] as const))) : undefined;

  function forYouRows(
    r: ReadContext,
    s: Pick<Scoped, 'db' | 'items'>,
    att: ReturnType<typeof attention>,
  ): ForYouRow[] {
    const packetStates = pageWorkflowStates(
      r.db,
      [...att.packets.keys()].filter((id) => s.items.get(id)?.type === 'Epic'),
      r.now,
      deps.config,
    );
    const documentLinks = planningDocumentLinks(
      r.db,
      att.asked.map((q) => ({ itemId: q.item_id, questionId: q.id })),
    );
    const packets: ForYouRow[] = [...att.packets.values()]
      .filter(
        (p) =>
          s.items.get(p.item_id)?.type !== 'Epic' ||
          packetStates.get(p.item_id)?.next_owner === 'owner',
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((p) => ({
        kind: 'packet',
        item_id: p.item_id,
        title: s.items.get(p.item_id)!.title,
        project: s.items.get(p.item_id)!.project_key,
        packet_id: p.id,
        round: p.round,
        to_verify: p.to_verify,
        estimate: p.estimate ?? '10 min',
        stale: p.stale,
        built_from_commit: p.built_from_commit ?? '',
        submitted_at: p.created_at,
        judgments: p.judgments,
        packet_version: p.packet_version,
      }));
    const questions: ForYouRow[] = [...att.asked]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((q) => {
        const item = s.items.get(q.item_id)!;
        // DKT-648: outcomes to confirm as they stand now.
        const form = questionFormNow(r, q);
        const choices = form?.options.map((o) => o.label) ?? [];
        const gap = form?.gap?.kind === 'action' ? form.gap : null;
        // Only an exact active authority or a still-valid, unexhausted grant
        // covering every proposed choice suppresses an owner question.
        const decisions = inScopeOf(r.db, { ...item, labels: labelsOf(r.db, item.id) });
        const question = q.text.trim().toLowerCase();
        const byDecision = decisions.some((d) => {
          if (d.authority !== 'owner' || d.title.trim().toLowerCase() !== question) return false;
          const answer = d.decision_md.trim().replace(/\s+/g, ' ').toLowerCase();
          return choices.some((choice) => answer === `${question} choose ${choice.toLowerCase()}.`);
        });
        const byGrant =
          gap !== null &&
          choices.length > 0 &&
          applicableGrants(r, item.id).some(
            (g) =>
              g.operation === gap!.operation &&
              g.target === gap!.target &&
              g.environment === gap!.environment &&
              g.role === gap!.role &&
              g.uses_taken < g.max_uses &&
              choices.every((choice) => g.delegated_choices.includes(choice)) &&
              choices.every((choice) => !g.owner_only_choices.includes(choice)),
          );
        return {
          kind: 'question',
          item_id: q.item_id,
          title: s.items.get(q.item_id)!.title,
          project: s.items.get(q.item_id)!.project_key,
          item_type: item.type,
          question_id: q.id,
          version: q.version,
          run_id: q.run_id,
          older: q.older === 1,
          asked_by: q.asked_by,
          text: q.text,
          asked_at: q.created_at,
          form,
          ...(documentLinks.has(q.id) ? { documents: [...documentLinks.get(q.id)!] } : {}),
          ...(byDecision
            ? { settled_by: 'decision' as const }
            : byGrant
              ? { settled_by: 'delegation' as const }
              : {}),
        };
      });
    return [...packets, ...questions];
  }

  /**
   * Every open problem in scope (decision 37): the radar's first (unattended
   * branches keep moving toward the conflict), then the rest, each with its
   * newest proposed resolution and whether an acknowledgement still covers it.
   */
  function problemSet(
    r: ReadContext,
    scope: Scope,
    inScope?: Scoped,
    includeStalled = false,
    knownStates: Map<string, WorkflowState> = new Map(),
    cacheStalls = false,
    wakeEpicIds?: readonly string[],
    headlineEpicIds?: readonly string[],
    partialHeadlineSet = false,
  ) {
    const wakeOnly = wakeEpicIds !== undefined;
    const stallKey = wakeOnly
      ? `${scope}:hosted:${[...wakeEpicIds].sort().join(',')}`
      : partialHeadlineSet && headlineEpicIds
        ? `all:headline:${[...headlineEpicIds].sort().join(',')}`
        : scope;
    const s = inScope ?? scoped(r, windows(), scope);
    const runs = scopeRuns(s);
    const deferred = deferredOf(s, wakeOnly);
    // Decision 36: overlap questions and undeclared-parts holds are owner questions (a card
    // each, counted as for you); radar findings are Problems ("Heading for a conflict").
    const shared = needsYouShared(r.db, scope, r.now, deps.config.overlapGraceMs, wakeOnly);
    const own = problemsOf({
      s,
      allScope: scope === 'all',
      runs,
      deferredCounts: deferred.counts,
      backupError: wakeOnly ? null : backupError(r),
      backupTrouble: wakeOnly ? null : backupTroubleOf(r),
      config: deps.config,
      drift: wakeOnly ? [] : driftProblems(r.db, s.inScope, scope === 'all'),
      ...checkInsOf(checkInScan(r.db, r.now, deps.config, new Set(s.items.keys()))),
      stuck: stuck(r.db, r.now),
      wakeOnly,
    });
    const stalledOnsets = new Map<string, string>();
    let stalled = new Map<string, string>();
    if (includeStalled) {
      const epicIds =
        wakeEpicIds ??
        headlineEpicIds ??
        [...s.items.values()]
          .filter(
            (item) =>
              item.type === 'Epic' &&
              item.archived_at === null &&
              item.status !== 'done' &&
              item.status !== 'canceled',
          )
          .map((item) => item.id);
      const compute = (onsets: Map<string, string>, leaseDeadline?: { at?: string }) =>
        epicIds.length
          ? stalledEpics(
              r.db,
              deps.config,
              r.now,
              epicIds,
              epicEdges(r.db, scope === 'all' || headlineEpicIds ? {} : { project: scope }, {
                index: s.index,
              }),
              knownStates,
              onsets,
              leaseDeadline,
            )
          : new Map<string, string>();
      if (cacheStalls) {
        const seq =
          (
            r.db.sqlite.prepare('SELECT max(seq) AS seq FROM events').get() as {
              seq: number | null;
            }
          ).seq ?? 0;
        const nowMs = Date.parse(r.now);
        let cached = stalledCache.get(r.db);
        if (!cached || cached.seq !== seq || nowMs >= cached.expiresAt) {
          // Chat output changes neither the stalled predicate nor workflow
          // state. A note affects its project and every global headline set.
          // Keep unaffected scopes until their original clock deadline,
          // even across many chat posts.
          const nextEvents =
            cached && nowMs < cached.expiresAt && seq > cached.seq
              ? (r.db.sqlite
                  .prepare(
                    "SELECT project_key, type FROM events WHERE seq > ? AND type <> 'chat.updated' ORDER BY seq LIMIT 2",
                  )
                  .all(cached.seq) as { project_key: string | null; type: string }[])
              : [];
          const chatOnly =
            !!cached && nowMs < cached.expiresAt && seq > cached.seq && !nextEvents.length;
          const noteProject =
            nextEvents.length === 1 && nextEvents[0]!.type === 'note.added'
              ? (nextEvents[0]!.project_key ?? undefined)
              : undefined;
          const priorScopes = cached?.scopes;
          cached = {
            seq,
            // Repeated notes must not keep a clock-dependent result forever.
            expiresAt: chatOnly || noteProject ? cached!.expiresAt : nowMs + 30_000,
            scopes: chatOnly
              ? priorScopes!
              : noteProject
                ? new Map(
                    [...priorScopes!].filter(
                      ([key]) =>
                        !key.startsWith('all') &&
                        key !== noteProject &&
                        !key.startsWith(`${noteProject}:hosted:`),
                    ),
                  )
                : new Map(),
          };
          stalledCache.set(r.db, cached);
        }
        let scopedStalls = cached.scopes.get(stallKey);
        if (!scopedStalls) {
          const onsets = new Map<string, string>();
          const leaseDeadline: { at?: string } = {};
          scopedStalls = {
            stalled: compute(onsets, leaseDeadline),
            onsets,
            states: new Map(knownStates),
            leaseDeadlineAt: leaseDeadline.at,
          };
          cached.scopes.set(stallKey, scopedStalls);
          // A held candidate can become stalled on its run's lease deadline
          // without any committed event. Expire even a cached empty set then.
          if (leaseDeadline.at)
            cached.expiresAt = Math.min(cached.expiresAt, Date.parse(leaseDeadline.at));
        } else {
          for (const [id, state] of scopedStalls.states) knownStates.set(id, state);
        }
        stalled = scopedStalls.stalled;
        for (const [id, at] of scopedStalls.onsets) stalledOnsets.set(id, at);
      } else {
        stalled = compute(stalledOnsets);
      }
    }
    const stalledProducers = new Map(
      stalled.size
        ? (
            r.db.sqlite
              .prepare(
                'SELECT id, producer FROM items WHERE id IN (SELECT value FROM json_each(?))',
              )
              .all(JSON.stringify([...stalled.keys()])) as { id: string; producer: string | null }[]
          ).map((row) => [row.id, row.producer])
        : [],
    );
    const stalledProblems: Problem[] = [...stalled].map(([id, reason]) => {
      const item = s.items.get(id)!;
      return {
        kind: 'stalled_chain',
        id: `stalled_chain:${id}`,
        item_id: id,
        title: item.title,
        reason,
        related: [],
        link_id: null,
        run_id: null,
        resource_ids: [],
        explanation: explain.stalled_chain({
          epic: id,
          reason,
          producer: stalledProducers.get(id) ?? null,
        }),
        observed_at: stalledOnsets.get(id) ?? r.now,
      };
    });
    const radar = radarProblems(
      r.db,
      shared.radar_findings,
      r.now,
      deps.config.agentProblemGraceMs,
    );
    // DKT-60 FR-101, FR-105: projects without Workflow notes, and switches Docket can't read.
    const all = [
      ...radar,
      ...own,
      ...stalledProblems,
      ...(wakeOnly ? [] : workflowProblems(r.db, s.inScope)),
      ...appendOnlyBareProblems(r.db, scope, wakeOnly ? [...s.items.keys()] : undefined),
      // DKT-608: a discussion with the owner that nothing ended for a day.
      ...discussionQuietProblems(r, s.items),
    ];
    if (wakeOnly) all.splice(0, all.length, ...all.filter(producerWakeProblem));
    const runIds = [...new Set(all.map((p) => p.run_id).filter((id): id is string => !!id))];
    const timedRuns = new Map(
      runIds.length
        ? (
            r.db.sqlite
              .prepare(
                `SELECT id, created_at, updated_at, last_signal_at, parked_at FROM runs WHERE id IN ${placeholders(runIds.length)}`,
              )
              .all(...runIds) as {
              id: string;
              created_at: string;
              updated_at: string;
              last_signal_at: string;
              parked_at: string | null;
            }[]
          ).map((x) => [x.id, x])
        : [],
    );
    const acks = loadAcks(r.db);
    const latest = latestResolutions(r.db);
    const workflowTimes = new Map(
      (
        r.db.sqlite
          .prepare(
            `SELECT p.key, p.created_at,
      (SELECT max(w.created_at) FROM project_workflows w WHERE w.project_key = p.key) AS notes_at,
      (SELECT min(i.updated_at) FROM items i WHERE i.project_key = p.key AND i.status IN ('ready', 'progress') AND i.type <> 'Epic') AS work_at
      FROM projects p WHERE p.deleted_at IS NULL`,
          )
          .all() as {
          key: string;
          created_at: string;
          notes_at: string | null;
          work_at: string | null;
        }[]
      ).map((x) => [x.key, x]),
    );
    let extraBackupObservedAt: string | undefined;
    try {
      extraBackupObservedAt = statSync(
        join(deps.config.paths.backups, 'status.json'),
      ).mtime.toISOString();
    } catch {
      /* No recorded file time. */
    }
    for (const p of all) {
      const resolution = p.id ? (latest.get(p.id) ?? null) : null;
      p.resolution = resolution;
      p.acknowledged = p.id ? ackCovers(acks.get(p.id), p, resolution) : null;
      p.reached_you ??= null;
      const run = p.run_id ? timedRuns.get(p.run_id) : undefined;
      const workflowKey = workflowProblemProject(p.id);
      const workflow = workflowKey ? workflowTimes.get(workflowKey) : undefined;
      p.observed_at ??=
        p.kind === 'extra_backup_failed'
          ? extraBackupObservedAt
          : p.kind === 'workflow_missing'
            ? (workflow?.work_at ?? workflow?.created_at)
            : p.kind === 'workflow_switch_unreadable'
              ? (workflow?.notes_at ?? workflow?.created_at)
              : p.kind === 'workflow_transition_stale'
                ? [workflow?.notes_at, p.related[0] ? s.items.get(p.related[0])?.closed_at : null]
                    .filter((at): at is string => !!at)
                    .sort()
                    .at(-1)
                : p.kind === 'backup_missed'
                  ? p.id?.slice('backup_missed:'.length)
                  : p.kind === 'check_in_overdue' || p.kind === 'missed_pickup'
                    ? p.id?.split(':').at(-1)
                    : p.kind === 'stale_run'
                      ? run?.last_signal_at
                      : p.kind === 'parked_too_long' ||
                          p.kind === 'wait_missing_wake' ||
                          p.kind === 'wait_no_next_step' ||
                          p.kind === 'wait_owner_unasked' ||
                          p.kind === 'dispatch_custody'
                        ? (run?.parked_at ?? run?.updated_at)
                        : (run?.updated_at ??
                          (p.item_id ? s.items.get(p.item_id)?.updated_at : undefined));
    }
    return {
      s,
      runs,
      deferred,
      shared,
      all,
      leaseDeadlineAt: includeStalled
        ? stalledCache.get(r.db)?.scopes.get(stallKey)?.leaseDeadlineAt
        : undefined,
    };
  }

  /** Agent problems agents are still handling: in their grace period, with a lead (decision 37). */
  const handledByAgents = (p: Problem) => p.explanation?.who === 'agent' && !p.reached_you;

  function needsYou(
    read: ReadContext,
    scope: Scope,
    workflowStates = true,
    advisory = true,
  ): NeedsYouResponse {
    // DKT-756: each question's facts are worked out once for this read, and dropped with it.
    const questionFacts = new QuestionFactsCache();
    const r = { ...read, questionFacts };
    const knownStates = new Map<string, WorkflowState>();
    const statesFor = (ids: readonly string[]) => {
      const unique = [...new Set(ids)];
      const missing = unique.filter((id) => !knownStates.has(id));
      for (const [id, state] of pageWorkflowStates(
        r.db,
        missing,
        r.now,
        deps.config,
        questionFacts,
      ))
        knownStates.set(id, state);
      return new Map(unique.map((id) => [id, knownStates.get(id)!]));
    };
    const { s, runs, deferred, shared, all } = problemSet(
      r,
      scope,
      undefined,
      true,
      knownStates,
      true,
    );
    const outside =
      scope === 'all'
        ? { items: new Map<string, ItemRow>(), rows: [] as ItemRow[] }
        : (() => {
            const rows = r.db.sqlite
              .prepare(CROSS_PROJECT_OWNER_CANDIDATES_SQL)
              .all(scope, scope) as ItemRow[];
            return { items: new Map(rows.map((row) => [row.id, row])), rows };
          })();
    const groups = questionGroups(r);
    const outsideForYou = outside.rows.length
      ? forYouRows(
          r,
          { db: r.db, items: outside.items },
          attention({ db: r.db, items: outside.items }, groups),
        )
      : [];
    const outsideIds = outside.rows.map((row) => row.id);
    const att = attention(s, groups);
    const planning = [...s.items.values()]
      .filter((i) => i.status === 'planning' && i.archived_at === null)
      .sort(byPriorityThenId);
    // Decision 37: acknowledged problems leave Needs you; agent problems wait for the agents.
    const problems = all.filter(
      (p) => !p.acknowledged && (!handledByAgents(p) || p.kind === 'github_sync'),
    );
    const open = new Set(all.map((p) => p.id));
    const resolutions = openResolutions(r.db, new Set(s.items.keys())).filter(
      (x) => x.problem_id === null || open.has(x.problem_id),
    );
    // DKT-60 FR-306: tickets added mid-flight and readied by their creator, until acknowledged.
    const selfReadied = selfReadiedRows(r.db, scope);
    // Pending review moves must be present before computed owner routing runs.
    const reviewMoves = pendingReviewMoves(r.db, 'all');
    const forYou = [...forYouRows(r, s, att), ...outsideForYou].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'packet' ? -1 : 1;
      return (a.kind === 'packet' ? a.submitted_at : a.asked_at).localeCompare(
        b.kind === 'packet' ? b.submitted_at : b.asked_at,
      );
    });
    const proposalCounts = pendingProposalCounts(r.db, scope);
    const view: NeedsYouResponse = {
      for_you_now: forYou,
      ...(groups
        ? {
            question_groups: groups.filter(
              (g) =>
                scope === 'all' ||
                g.project === scope ||
                g.needed.some((q) => outside.items.has(q.item_id)),
            ),
          }
        : {}),
      problems,
      agent_problems: all.filter(
        (p) => !p.acknowledged && handledByAgents(p) && p.kind !== 'github_sync',
      ),
      acknowledged: all.filter((p) => p.acknowledged),
      resolutions,
      deferred: deferred.rows,
      planning_queue: summarize(
        { db: s.db, windows: s.windows, now: s.now, index: s.index },
        planning,
      ),
      agent_counts: runCounts(s, runs),
      agents_now: agentsNow(s),
      agent_file_proposals: proposalCounts.total,
      agent_file_override_proposals: proposalCounts.overrides,
      // Decision 31: each onboarding ready for review is one card (and counts as for you).
      onboarding_reviews: readySessions(r.db, 'all'),
      overlaps: shared.overlaps,
      overlaps_handled: shared.overlaps_handled,
      design_reviews: shared.design_reviews,
      undeclared_holds: shared.undeclared_holds,
      radar_findings: shared.radar_findings,
      ...(reviewMoves.length > 0 ? { review_moves: reviewMoves } : {}),
      ...(selfReadied.length > 0 ? { self_readied: selfReadied } : {}),
    };
    if (outsideIds.length) {
      view.design_reviews = [
        ...(view.design_reviews ?? []),
        ...outsideIds
          .flatMap((id) => itemDesignReviews(r.db, id))
          .filter((row) => row.state === 'open'),
      ];
      view.resolutions = [
        ...(view.resolutions ?? []),
        ...openResolutions(r.db, new Set(outsideIds)),
      ];
    }
    const backup = backupTroubleOf(r);
    const outsidePlanning = outside.rows.filter((row) => row.status === 'planning');
    const planningStates = statesFor([
      ...view.planning_queue.map((row) => row.id),
      ...outsidePlanning.map((row) => row.id),
    ]);
    const routeView =
      outsidePlanning.length > 0
        ? {
            ...view,
            planning_queue: [
              ...view.planning_queue,
              ...summarize(
                { db: r.db, windows: s.windows, now: s.now, index: s.index },
                outsidePlanning,
              ),
            ],
          }
        : view;
    const routed = routeNeedsYou(
      routeView,
      r.db,
      'all',
      r.now,
      backup ? { last_success_at: backup.last_success_at, error: backup.error } : null,
      liveSessions(),
      undefined,
      planningStates,
      deps.config.liveWindowMs,
      deps.config,
      groupByQuestion(groups),
    );
    const visibleHandled =
      scope === 'all'
        ? routed.handled_by_others
        : routed.handled_by_others?.filter((row) => !row.item_id || s.items.has(row.item_id));
    // The digest needs the same owner identities, not page-only workflow
    // decorations on unrelated handled rows. Planning states above remain
    // necessary to decide whether an unclaimed epic belongs to the owner.
    const otherStates = workflowStates
      ? statesFor(
          [...(routed.owner_actions ?? []), ...(visibleHandled ?? [])]
            .map((row) => row.item_id)
            .filter((id): id is string => !!id && !planningStates.has(id)),
        )
      : new Map<string, WorkflowState>();
    const states = workflowStates ? new Map([...planningStates, ...otherStates]) : new Map();
    // DKT-301: the one advisory suggestion for this scope, from the S2 selector. It is
    // read after routing and added last, so it can never enter an owner action or a count.
    const next_to_start = advisory
      ? readRoadmap(r, { project: scope, limit: 1, candidate_limit: 1 }, deps.config).next_to_start
      : undefined;
    const onboardingProjects = new Map(
      (view.onboarding_reviews ?? []).map((row) => [row.id, row.project]),
    );
    const actionItems = new Map([...s.items, ...outside.items]);
    const missingIds = [
      ...new Set(
        (routed.owner_actions ?? [])
          .map((row) => row.item_id)
          .filter((id): id is string => !!id && !actionItems.has(id)),
      ),
    ];
    if (missingIds.length) {
      const rows = r.db.sqlite
        .prepare('SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(missingIds)) as ItemRow[];
      for (const row of rows) actionItems.set(row.id, row);
    }
    const missingEpicIds = [
      ...new Set(
        [...actionItems.values()]
          .map((item) => item.epic_id)
          .filter((id): id is string => !!id && !actionItems.has(id)),
      ),
    ];
    if (missingEpicIds.length) {
      const rows = r.db.sqlite
        .prepare('SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(missingEpicIds)) as ItemRow[];
      for (const row of rows) actionItems.set(row.id, row);
    }
    const result: NeedsYouResponse = {
      ...view,
      // The agent signal is already present in handled_by_others. Keep its
      // new kind out of the older Problems surfaces, whose open tabs may have
      // a fixed kind-to-row table from an earlier web bundle.
      problems: view.problems.filter((problem) => problem.kind !== 'stalled_chain'),
      agent_problems: view.agent_problems?.filter((problem) => problem.kind !== 'stalled_chain'),
      acknowledged: view.acknowledged?.filter((problem) => problem.kind !== 'stalled_chain'),
      ...(advisory ? { next_to_start } : {}),
      owner_actions: [
        ...(routed.owner_actions ?? []).map((row) => ({
          ...row,
          epic: (() => {
            const item = row.item_id ? actionItems.get(row.item_id) : undefined;
            const key = item ? groupOf(item) : null;
            if (item?.type === 'Epic') return { id: item.id, title: item.title };
            if (item && key && !key.startsWith('no-epic:'))
              return { id: key, title: actionItems.get(key)?.title ?? key };
            const project =
              item?.project_key ??
              (row.id.startsWith('onboarding:')
                ? onboardingProjects.get(row.id.slice('onboarding:'.length))
                : undefined) ??
              row.item_id?.split('-')[0] ??
              row.target.match(/^\/projects\/([^/]+)/)?.[1] ??
              row.target.match(/[?&]project=([^&]+)/)?.[1] ??
              'DKT';
            return { group: 'no-epic' as const, project };
          })(),
          ...(row.item_id && states.has(row.item_id)
            ? { workflow_state: states.get(row.item_id)! }
            : {}),
        })),
      ],
      handled_by_others: visibleHandled?.map((row) => ({
        ...row,
        ...(row.item_id && states.has(row.item_id)
          ? { workflow_state: states.get(row.item_id)! }
          : {}),
      })),
    };
    return result;
  }

  /** The same owner-action router, fed only the named run item and epic. */
  function ownerActionsForItems(r: ReadContext, itemIds: readonly string[]) {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return [];
    const rows = r.db.sqlite
      .prepare(
        `SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key
         WHERE p.deleted_at IS NULL AND i.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids)) as ItemRow[];
    const focused = { db: r.db, items: new Map(rows.map((row) => [row.id, row])) };
    const groups = questionGroups(r);
    const view: NeedsYouResponse = {
      for_you_now: forYouRows(r, focused, attention(focused, groups)),
      problems: [],
      deferred: [],
      planning_queue: [],
      agent_counts: {},
      design_reviews: ids
        .flatMap((id) => itemDesignReviews(r.db, id))
        .filter((x) => x.state === 'open'),
      review_moves: pendingReviewMoves(r.db, 'all', ids),
      resolutions: openResolutions(r.db, new Set(ids)),
    };
    const backup = backupTroubleOf(r);
    const planningRows = rows.filter(
      (row) => row.status === 'planning' && row.archived_at === null,
    );
    const planningStates = pageWorkflowStates(
      r.db,
      planningRows.map((row) => row.id),
      r.now,
      deps.config,
    );
    return (
      routeNeedsYou(
        view,
        r.db,
        'all',
        r.now,
        backup ? { last_success_at: backup.last_success_at, error: backup.error } : null,
        liveSessions(),
        {
          itemIds: ids,
          planning: planningRows,
        },
        planningStates,
        deps.config.liveWindowMs,
        deps.config,
        groupByQuestion(groups),
      ).owner_actions ?? []
    );
  }

  return {
    producerProblems(r, project, hostedEpicIds) {
      if (!hostedEpicIds.length) return { problems: [], nextDeadlineAt: null };
      const rows = r.db.sqlite
        .prepare(
          `SELECT i.* FROM items i JOIN projects p ON p.key = i.project_key
         WHERE p.deleted_at IS NULL AND i.project_key = ?
           AND (i.id IN (SELECT value FROM json_each(?))
             OR i.epic_id IN (SELECT value FROM json_each(?)))`,
        )
        .all(project, JSON.stringify(hostedEpicIds), JSON.stringify(hostedEpicIds)) as ItemRow[];
      const s: Scoped = {
        db: r.db,
        now: r.now,
        windows: windows(),
        index: new BlockIndex(r.db),
        items: new Map(rows.map((row) => [row.id, row])),
        inScope: (key) => key === project,
      };
      const { all, leaseDeadlineAt } = problemSet(
        r,
        project,
        s,
        true,
        new Map(),
        true,
        hostedEpicIds,
      );
      // Match quietLeadsOf's clock: a lead's own writes and presence, plus
      // signals or presence from a helper or another open run in its epic.
      // Heartbeats have no event, so the next deadline must include them.
      const leadRows = r.db.sqlite
        .prepare(
          `SELECT r.id, r.created_at, r.orca_presence_at,
                  (SELECT max(at) FROM events WHERE run_id = r.id) AS own_write_at,
                  CASE WHEN i.type = 'Epic' THEN i.id ELSE i.epic_id END AS epic_id
           FROM runs r JOIN items i ON i.id = r.item_id
           WHERE r.item_id IN (SELECT value FROM json_each(?)) AND r.is_lead = 1 AND r.state = 'open'`,
        )
        .all(JSON.stringify([...s.items.keys()])) as {
        id: string;
        created_at: string;
        orca_presence_at: string | null;
        own_write_at: string | null;
        epic_id: string | null;
      }[];
      const otherRows = r.db.sqlite
        .prepare(
          `SELECT r.id, r.parent_run_id, i.epic_id, r.last_signal_at, r.orca_presence_at
           FROM runs r JOIN items i ON i.id = r.item_id WHERE r.state = 'open'
             AND (r.parent_run_id IN (SELECT value FROM json_each(?))
               OR i.epic_id IN (SELECT value FROM json_each(?)))`,
        )
        .all(JSON.stringify(leadRows.map((row) => row.id)), JSON.stringify(hostedEpicIds)) as {
        id: string;
        parent_run_id: string | null;
        epic_id: string | null;
        last_signal_at: string | null;
        orca_presence_at: string | null;
      }[];
      const staleTimes = leadRows.map((lead) => {
        const recent = otherRows.filter(
          (other) =>
            other.id !== lead.id &&
            (other.parent_run_id === lead.id || (lead.epic_id && other.epic_id === lead.epic_id)),
        );
        return (
          Math.max(
            Date.parse(lead.created_at),
            Date.parse(lead.own_write_at ?? lead.created_at),
            Date.parse(lead.orca_presence_at ?? lead.created_at),
            ...recent.flatMap((other) => [
              Date.parse(other.last_signal_at ?? lead.created_at),
              Date.parse(other.orca_presence_at ?? lead.created_at),
            ]),
          ) + deps.config.staleAfterMs
        );
      });
      const deadlines = [leaseDeadlineAt ? Date.parse(leaseDeadlineAt) : NaN, ...staleTimes].filter(
        (time) => Number.isFinite(time) && time > Date.parse(r.now),
      );
      return {
        problems: all.filter((p) => !p.acknowledged && !!p.item_id && s.items.has(p.item_id)),
        nextDeadlineAt: deadlines.length ? Math.min(...deadlines) : null,
      };
    },
    bootstrap(r) {
      const sql = r.db.sqlite;
      const config = deps.config;
      // Decision 53: a paused project says so, wherever projects are picked.
      const pauses = projectPauses(r.db);
      const projects = (
        sql
          .prepare(
            `SELECT key, name, short_name, color, default_satisfied_when, version, ${CREATED_BY_SQL('projects')} AS created_by FROM projects WHERE deleted_at IS NULL ORDER BY key`,
          )
          .all() as BootstrapResponse['projects']
      ).map((p) => {
        const paused = pauses.get(p.key);
        return paused ? { ...p, paused } : p;
      });
      const labels = (
        sql
          .prepare(
            `SELECT l.project_key, l.name, l.brief_md, l.brief_by, l.brief_at FROM labels l
             JOIN projects p ON p.key = l.project_key WHERE p.deleted_at IS NULL ORDER BY l.project_key, l.name`,
          )
          .all() as {
          project_key: string;
          name: string;
          brief_md: string;
          brief_by: string | null;
          brief_at: string | null;
        }[]
      ).map((l) => ({
        project: l.project_key,
        name: l.name,
        brief_md: l.brief_md === '' ? null : l.brief_md,
        brief_by: l.brief_by,
        brief_at: l.brief_at,
      }));
      // Counts come from the same owner routing as Needs You. Its advisory
      // roadmap suggestion and page-only workflow decorations do not affect
      // the badge, so bootstrap skips them on the first page load.
      const view = needsYou(r, 'all', false, false);
      return {
        server_version: APP_VERSION,
        web_bundle_id: readWebBundleId(),
        api_compatibility_version: API_COMPATIBILITY_VERSION,
        sync_capabilities: {
          github_workflow_details: true,
          github_delivery_ci: true,
          github_decision_main_position: true,
          github_queue_facts: true,
          github_queue_cancellation: true,
          github_deployments: true,
          github_rate_facts: true,
          usage_run_metadata: true,
        },
        server_time: r.now,
        projects,
        labels,
        counts: {
          // Cards only; Problems are counted next to it. The badge uses needsYouCount (decision 41).
          for_you: needsYouCount(view) - view.problems.length,
          problems: view.problems.length,
          planning: view.planning_queue.length,
          runs: view.agent_counts,
        },
        settings: {
          live_window_s: Math.round(config.liveWindowMs / 1000),
          stale_after_s: Math.round(config.staleAfterMs / 1000),
          lease_s: Math.round(config.leaseMs / 1000),
          undo_window_s: Math.round(UNDO_WINDOW_MS / 1000),
        },
        health: healthOf(r, deps),
      };
    },

    roadmap(r, input) {
      requireRoadmapProject(r.db, input.project);
      return readRoadmap(r, input, deps.config, {
        problemsForMissing: (scope, knownStates) =>
          problemSet(r, 'all', scope, true, knownStates).all,
        liveSessions,
        sessionGraceMs: deps.config.liveWindowMs,
      });
    },

    needsYou(r, input, options) {
      return needsYou(r, input.scope, options?.workflowStates !== false);
    },
    ownerActionsForItems,

    overview(r, input) {
      return overviewOf(scoped(r, windows(), input.scope), input.window, {
        tz: deps.config.tz,
        lastBackupAt: lastBackupAt(r),
        parkMaxMs: deps.config.parkMaxMs,
      });
    },

    overviewItems(r, input) {
      return overviewItemsOf(
        scoped(r, windows(), input.scope),
        input.metric,
        input.window,
        deps.config,
      );
    },

    brief(r, input) {
      return briefOf(
        scoped(r, windows(), input.scope),
        input,
        deps.config.tz,
        deps.config.parkMaxMs,
      );
    },

    findProblem(r, id): FoundProblem | null {
      const { s, all } = problemSet(r, 'all');
      const problem = all.find((p) => p.id === id);
      if (!problem) return null;
      const project = problem.item_id
        ? (s.items.get(problem.item_id)?.project_key ?? null)
        : problem.kind === 'agent_files_drift' && problem.drift_id
          ? ((
              r.db.sqlite
                .prepare('SELECT project_key FROM drift WHERE id = ?')
                .get(problem.drift_id) as { project_key: string | null } | undefined
            )?.project_key ?? null)
          : workflowProblemProject(problem.id);
      return { problem, project };
    },

    itemProblems(r, id): Problem[] {
      const row = requireItem(r.db, id);
      return itemProblemsOf(problemSet(r, row.project_key).all, row.id);
    },

    work(r, input): WorkResponse {
      const s = scoped(r, windows(), input.scope);
      if (
        input.level !== 'epics' &&
        input.filter_target !== 'epics' &&
        input.first === '1' &&
        input.quick === 'active' &&
        !input.epic &&
        !input.label &&
        !input.onboarding &&
        !input.has &&
        !input.show &&
        !input.type &&
        (input.layout === 'board' || input.layout === 'list')
      )
        return firstWork(r, s, input.layout, deps.config, attention(s));
      const att = attention(s);
      const deferred = deferredOf(s);
      const ctx = { db: s.db, windows: s.windows, now: s.now, index: s.index };
      const epicLevel = input.level === 'epics';

      // The legacy ticket projection excludes epics. Epic-level Work uses the
      // dedicated summary below; canceled items show only under Shows canceled (B43).
      // The onboarding review card's links (decision 31; B30): only what the session created or enriched.
      const onboarded = input.onboarding
        ? onboardingItemIds(r.db, input.onboarding, input.onboarding_change)
        : null;
      const base = [...s.items.values()].filter(
        (i) =>
          i.type !== 'Epic' &&
          (!input.epic || i.epic_id === input.epic) &&
          (!onboarded || onboarded.has(i.id)),
      );
      base.sort(byPriorityThenId);
      // Epic-level Work returns only epic cards. Select the ticket facts its filters
      // need without building and discarding thousands of complete ticket summaries.
      const labelIds =
        epicLevel && input.label
          ? new Set(
              (
                r.db.sqlite
                  .prepare(
                    `SELECT il.item_id FROM item_labels il JOIN labels l ON l.id = il.label_id
                   WHERE l.name = ? AND il.item_id IN (SELECT value FROM json_each(?))`,
                  )
                  .all(input.label, JSON.stringify(base.map((item) => item.id))) as {
                  item_id: string;
                }[]
              ).map((row) => row.item_id),
            )
          : null;
      const filterBase = labelIds ? base.filter((item) => labelIds.has(item.id)) : base;
      let summaries = epicLevel ? [] : summarize(ctx, base);
      if (input.label) summaries = summaries.filter((i) => i.labels.includes(input.label!));

      const lastActivity = new Map<string, string>();
      if (!epicLevel && summaries.length > 0) {
        const ids = summaries.map((i) => i.id);
        for (const e of r.db.sqlite
          .prepare(
            `SELECT wanted.value AS item_id,
                    (SELECT e.at FROM events e WHERE e.item_id = wanted.value
                       AND ${workEventSql('e')} ORDER BY e.at DESC LIMIT 1) AS at
             FROM json_each(?) AS wanted`,
          )
          .all(JSON.stringify(ids)) as { item_id: string; at: string | null }[]) {
          if (e.at) lastActivity.set(e.item_id, e.at);
        }
      }
      const parked = epicLevel ? null : leadParkedOf(s.db, summaries, s.now, s.index);
      const partly = epicLevel
        ? null
        : finishedPartlyOf(
            s.db,
            summaries.map((i) => i.id),
          );
      const sharedFlags = epicLevel ? null : sharedFlagsOf(r.db);
      const producers = epicLevel ? null : producersByItem(r.db);
      // Decision 57: an open blocker is Queued, Blocked or Held, by the one classification.
      const kinds = waitKindsOf(r.db, s.now, s.index, deps.config);
      kinds.reader.primeLeads([...s.items.keys()]);
      kinds.primeWorkFacts();
      // Decision 48: Ready, split into what can start and what waits, and on what.
      const ready = readyStates(
        r.db,
        s.index,
        (epicLevel ? filterBase : summaries).filter((i) => i.status === 'ready').map((i) => i.id),
      );
      // Decision 62: the map marks tickets that joined their epic after it started.
      const addedMidflight = epicLevel
        ? null
        : new Set(
            [
              ...midflightByEpic(
                r.db,
                [...s.items.values()].filter((i) => i.type === 'Epic').map((i) => i.id),
              ).values(),
            ].flatMap((m) => m.added.map((t) => t.id)),
          );
      const fullRows: WorkItem[] = summaries.map((i) => {
        const packet_ready = att.packets.has(i.id);
        const flags = sharedFlags?.get(i.id);
        const producer = producers?.get(i.id);
        const ready_state = ready.get(i.id);
        const wait = kinds.of(i.id);
        return {
          ...i,
          lead_parked: parked?.(i) ?? null,
          ...(partly?.has(i.id) ? { finished_partly: partly.get(i.id)! } : {}),
          ...(ready_state ? { ready_state } : {}),
          ...(wait ? { wait } : {}),
          ...(producer ? { producer } : {}),
          packet_ready,
          for_you: packet_ready || att.questions.has(i.id),
          last_activity_at: lastActivity.get(i.id) ?? i.updated_at,
          ...(flags ? { shared_flags: flags } : {}),
          ...(addedMidflight?.has(i.id) ? { added_midflight: true as const } : {}),
        };
      });

      // B43 (UI_SPEC §6.2): a quick filter, checks that narrow, and shows that add done or
      // canceled items back. Without the new parameters, the old `filter` (default All) maps on.
      const filter =
        workFilterFromParams(input)?.filter ?? LEGACY_WORK_FILTERS[input.filter ?? 'all']!;
      const targetEpics = input.filter_target === 'epics' || input.level === 'epics';
      const defaultEpicFilter =
        (!input.quick || input.quick === 'active') &&
        !input.has &&
        !input.show &&
        !input.type &&
        (!input.filter || input.filter === 'all');
      const epicFilter = targetEpics && defaultEpicFilter ? DEFAULT_WORK_FILTER : filter;
      const withProblems = new Set<string>();
      const headlineEpicIds = [...s.items.values()]
        .filter(
          (item) =>
            item.type === 'Epic' &&
            item.archived_at === null &&
            item.status !== 'done' &&
            item.status !== 'canceled',
        )
        .map((item) => item.id);
      const headlineProblems = problemSet(
        r,
        input.scope,
        s,
        true,
        new Map(),
        true,
        undefined,
        headlineEpicIds,
      ).all;
      // List Work formerly omitted stalled problems from its problem projection.
      // The same stalled read can still supply its headline facts.
      const problems =
        input.level === 'epics'
          ? headlineProblems
          : headlineProblems.filter((problem) => problem.kind !== 'stalled_chain');
      for (const p of problems) {
        // Decision 62: an acknowledged problem isn't open.
        if (p.acknowledged) continue;
        if (p.item_id) withProblems.add(p.item_id);
        if (p.kind === 'radar_conflict' || p.kind === 'cycle') {
          for (const id of p.related) withProblems.add(id);
        }
      }
      const reviewIds = epicLevel
        ? new Set(
            (
              r.db.sqlite
                .prepare(
                  "SELECT DISTINCT item_id FROM hr_items WHERE state = 'declared' AND item_id IN (SELECT value FROM json_each(?))",
                )
                .all(JSON.stringify(filterBase.map((item) => item.id))) as { item_id: string }[]
            ).map((row) => row.item_id),
          )
        : null;
      const liveLeads = new Map<string, RunRow>();
      if (epicLevel && filterBase.length > 0) {
        for (const lead of r.db.sqlite
          .prepare(
            `SELECT * FROM runs WHERE is_lead = 1 AND state IN ${OPEN_STORED_SQL}
             AND item_id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(filterBase.map((item) => item.id))) as RunRow[])
          liveLeads.set(lead.item_id, lead);
      }
      const rows: WorkFilterRow[] = epicLevel
        ? filterBase.map((item) => {
            const packetReady = att.packets.has(item.id);
            const lead = liveLeads.get(item.id);
            const type = typeFields(item);
            return {
              id: item.id,
              project: item.project_key,
              epic: item.epic_id,
              type: item.type,
              status: item.status,
              archived: item.archived_at !== null,
              for_you: packetReady || att.questions.has(item.id),
              human_review_later:
                isOpenStatus(item.status) && !packetReady && !!reviewIds?.has(item.id),
              live_run: !!lead && displayRunState(lead, s.windows, s.now) === 'live',
              ready_to_start: ready.get(item.id)?.startable === true,
              wait_kind: kinds.of(item.id)?.kind ?? null,
              type_inferred: type.type_inferred === true,
              rollout: type.rollout === true,
            };
          })
        : fullRows.map((item) => ({
            id: item.id,
            project: item.project,
            epic: item.epic,
            type: item.type,
            status: item.status,
            archived: item.archived,
            for_you: item.for_you,
            human_review_later:
              isOpenStatus(item.status) && !item.packet_ready && item.human_review.declared > 0,
            live_run: item.lead?.run_state === 'live',
            ready_to_start: item.ready_state?.startable === true,
            wait_kind: item.wait?.kind ?? null,
            type_inferred: item.type_inferred === true,
            rollout: item.rollout === true,
          }));
      const checks: Record<WorkCheck, (i: WorkFilterRow) => boolean> = {
        for_you: (i) => i.for_you,
        human_review_later: (i) => i.human_review_later,
        deferred_review: (i) => deferred.unverified.has(i.id),
        live_run: (i) => i.live_run,
        has_problem: (i) => withProblems.has(i.id),
        archived: (i) => i.archived,
        planning: (i) => i.status === 'planning',
        ready_to_start: (i) => i.ready_to_start,
        // Decision 67.
        inferred_type: (i) => i.type_inferred,
        rollout: (i) => i.rollout,
      };
      const facts = rows.map((i) => ({
        status: i.status,
        type: i.type,
        wait: i.wait_kind,
        archived: i.archived,
        check: (k: WorkCheck) => checks[k](i),
      }));
      let filter_counts = workFilterCounts(filter, facts);
      const boardFilter: WorkFilter = {
        quick: 'active',
        has: filter.has.includes('archived') ? ['archived'] : [],
        show: filter.show.includes('canceled') ? ['done', 'canceled'] : ['done'],
      };
      const items = fullRows.filter((_, k) =>
        workFilterPasses(targetEpics ? boardFilter : filter, facts[k]!),
      );

      // Only Map renders edges and outside blockers. Board/List fetch the item page on demand.
      const mapLayout = input.layout === 'map' && !epicLevel;
      const shown = new Set(mapLayout ? items.map((i) => i.id) : []);
      const outsideIds = new Set<string>();
      for (const id of shown) {
        for (const l of s.index.blockers.get(id) ?? []) {
          if (!shown.has(l.from_id)) outsideIds.add(l.from_id);
        }
      }
      const outside = mapLayout ? summarize(ctx, rowsById(r.db, outsideIds)) : [];
      // The Epics row renders release-phase epics separately from the ticket page.
      // Include their IDs in the same batched engine read so their cards can show
      // any pending step selected by the workflow definition.
      const allEpicRows = [...s.items.values()]
        .filter(
          (i) => i.type === 'Epic' && i.archived_at === null && (!onboarded || onboarded.has(i.id)),
        )
        .sort(byPriorityThenId);
      // A label scopes Work through its tickets. Match the selected epic
      // filter, including Shows canceled/done; the default Board includes
      // Done, so its broader display filter supplies label eligibility.
      const labelEligibilityFilter = defaultEpicFilter ? boardFilter : epicFilter;
      const labeledEpicIds = new Set(
        epicLevel && input.label
          ? rows
              .filter(
                (item, index) =>
                  item.epic && workFilterPasses(labelEligibilityFilter, facts[index]!),
              )
              .map((item) => item.epic!)
          : [],
      );
      const matchingEpics = (candidate: WorkFilter) => {
        const permitted = new Set(
          allEpicRows
            .filter((epic) => candidate.show.length > 0 || isOpenStatus(epic.status))
            .map((epic) => epic.id),
        );
        const matched = new Map<string, number>();
        const loose: string[] = [];
        rows.forEach((item, index) => {
          if (!workFilterPasses(candidate, facts[index]!)) return;
          if (!item.epic) loose.push(item.id);
          else if (permitted.has(item.epic))
            matched.set(item.epic, (matched.get(item.epic) ?? 0) + 1);
        });
        return { matched, loose };
      };
      const currentMatches = targetEpics && !defaultEpicFilter ? matchingEpics(epicFilter) : null;
      const epicRows = allEpicRows.filter(
        (epic) =>
          (input.level !== 'epics' || !input.epic || epic.id === input.epic) &&
          (!epicLevel || !input.label || labeledEpicIds.has(epic.id)) &&
          (targetEpics && !defaultEpicFilter
            ? currentMatches!.matched.has(epic.id)
            : epic.status !== 'canceled'),
      );
      if (targetEpics) {
        const count = (candidate: WorkFilter) => {
          if (
            candidate.quick === 'active' &&
            candidate.has.length === 0 &&
            candidate.show.length === 0 &&
            !candidate.types?.length
          )
            return epicLevel
              ? allEpicRows.filter(
                  (epic) =>
                    epic.status !== 'canceled' &&
                    (!input.epic || epic.id === input.epic) &&
                    (!input.label || labeledEpicIds.has(epic.id)),
                ).length +
                  new Set(
                    rows
                      .filter(
                        (item) =>
                          !input.epic && !item.epic && !item.archived && isOpenStatus(item.status),
                      )
                      .map((item) => item.project),
                  ).size
              : allEpicRows.filter((epic) => isOpenStatus(epic.status)).length;
          const { matched, loose } = matchingEpics(candidate);
          if (!epicLevel) return matched.size + Number(loose.length > 0);
          const looseIds = new Set(loose);
          return (
            matched.size +
            new Set(rows.filter((item) => looseIds.has(item.id)).map((item) => item.project)).size
          );
        };
        filter_counts = {
          ...filter_counts,
          quick: Object.fromEntries(
            WORK_QUICK.map((quick) => [quick, count({ ...epicFilter, quick })]),
          ) as typeof filter_counts.quick,
          has: Object.fromEntries(
            WORK_CHECKS.map((key) => [
              key,
              count(
                epicFilter.has.includes(key)
                  ? epicFilter
                  : normalizeWorkFilter({ ...epicFilter, has: [...epicFilter.has, key] }),
              ),
            ]),
          ) as typeof filter_counts.has,
          types: Object.fromEntries(
            WORK_TYPES.map((type) => [
              type,
              count(normalizeWorkFilter({ ...epicFilter, types: [type] })),
            ]),
          ) as NonNullable<typeof filter_counts.types>,
        };
      }
      const children = new Map<string, ItemRow[]>();
      // Every ticket of every epic in scope, canceled and archived ones too: a
      // ticket is always in its epic's project, and the scope holds whole projects.
      const allChildren = new Map<string, ItemRow[]>();
      const buildChildPresent = new Set<string>();
      for (const i of s.items.values()) {
        if (i.epic_id) {
          const list = allChildren.get(i.epic_id);
          if (list) list.push(i);
          else allChildren.set(i.epic_id, [i]);
        }
        if (i.epic_id && i.archived_at === null && i.type !== 'Epic' && i.type !== 'Release')
          buildChildPresent.add(i.epic_id);
        if (i.epic_id && i.status !== 'canceled') {
          children.set(i.epic_id, [...(children.get(i.epic_id) ?? []), i]);
        }
      }
      // Match the engine's all_build_tickets_done fact, including canceled
      // children and open epics whose stored status disagrees with the engine.
      // A definition guard test requires every Epic pending step to depend on
      // that fact before this Work projection may use it as a cheap prefilter.
      // Done Epics are excluded; their pending-step integrity gap is recorded
      // on DKT-350 for a separate Done transition guard.
      const releaseByEpic = releaseDetails(
        r.db,
        epicRows.map((e) => e.id),
        allChildren,
      );
      const releases = new Map(
        epicRows
          .filter((e) => e.status !== 'done' && e.status !== 'canceled')
          .map((e) => [e.id, epicRelease(releaseByEpic.get(e.id)!)]),
      );
      // Work may return hundreds of ticket cards, while its first render shows 60.
      // Later tickets get their full workflow state on the item page.
      const workflowPage = epicLevel ? [] : items.slice(0, 60);
      const workflowStates = pageWorkflowStates(
        r.db,
        [
          ...workflowPage.map((item) => item.id),
          ...outside.slice(0, Math.max(0, 60 - workflowPage.length)).map((item) => item.id),
          ...epicRows
            .filter(
              (epic) =>
                epic.status !== 'done' &&
                epic.status !== 'canceled' &&
                releases.get(epic.id)?.left === 0 &&
                buildChildPresent.has(epic.id),
            )
            .map((epic) => epic.id),
        ],
        r.now,
        deps.config,
      );
      const links = mapLayout
        ? linkEdges(r.db, s.index, shown, 'touching').filter(
            (e) =>
              (shown.has(e.from) && shown.has(e.to)) ||
              (e.type === 'blocks' && shown.has(e.to) && outsideIds.has(e.from)),
          )
        : [];

      // The Epics row: non-archived epics in scope, with their children's progress.
      const waitCounts = (kids: readonly ItemRow[]) => {
        const c = kinds.counts(kids.filter((k) => k.archived_at === null).map((k) => k.id));
        return { queued: c.queued, blocked: c.blocked };
      };
      const waits = epicWaits(
        r.db,
        s.index,
        epicRows.map((e) => e.id),
        // Project-scoped rows omit external blocker epics and their open tickets.
        // Keep the global graph for that scope; all-project Work reuses its rows.
        input.scope === 'all' ? s.items.values() : undefined,
      );
      // Decision 58: Not ready to start, or Started with N unshaped tickets.
      const unshaped = unshapedByEpic(
        r.db,
        epicRows.map((e) => e.id),
      );
      // Decision 62: tickets added after the epic started, and how many are untriaged.
      const midflight = midflightByEpic(
        r.db,
        epicRows.map((e) => e.id),
      );
      const stalledByEpic = new Map(
        headlineProblems
          .filter((problem) => problem.kind === 'stalled_chain' && problem.item_id)
          .map((problem) => [problem.item_id!, problem.reason]),
      );
      const rollups = input.level === 'epics' ? epicRollups(s, deps.config, problems) : null;
      const epic_links =
        input.level === 'epics'
          ? epicEdges(
              r.db,
              {
                ...(input.scope !== 'all' ? { project: input.scope } : {}),
                ...(input.epic ? { epic: input.epic } : {}),
              },
              {
                includeNoEpic: true,
                index: s.index,
                ...(input.scope === 'all' && !input.epic ? { includeMixed: true } : {}),
              },
            )
          : null;
      const headlines = epicHeadlines(
        r,
        epicRows.map((e) => e.id),
        {
          config: deps.config,
          index: s.index,
          liveSessions,
          sessionGraceMs: deps.config.liveWindowMs,
          // Project or single-epic Work edges are incomplete across projects.
          ...(input.scope === 'all' && !input.epic && epic_links
            ? {
                edges: epic_links.filter((edge) => !edge.to.startsWith('no-epic:')),
              }
            : {}),
          existing: new Map(
            epicRows.map((epic) => {
              const rollup = rollups ? rollupFor(rollups, epic.id) : undefined;
              const kids = allChildren.get(epic.id) ?? [];
              return [
                epic.id,
                {
                  item: epic,
                  children: kids,
                  release: releaseByEpic.get(epic.id)!,
                  packetByItem: new Map(
                    [epic, ...kids].flatMap(({ id }) => {
                      const packet = att.packets.get(id);
                      return packet ? [[id, packet] as const] : [];
                    }),
                  ),
                  problems,
                  ...(rollup ? { rollup } : {}),
                  stalled: rollup?.stalled ?? stalledByEpic.get(epic.id) ?? null,
                  ...(workflowStates.has(epic.id)
                    ? { workflowState: workflowStates.get(epic.id) }
                    : {}),
                  unshaped: unshaped.get(epic.id)?.length ?? 0,
                  midflight: midflight.get(epic.id)?.added.length ?? 0,
                },
              ] as const;
            }),
          ),
          problemsForMissing: (scope) => {
            const missingEpicIds = [...scope.items.values()]
              .filter((item) => item.type === 'Epic')
              .map((item) => item.id);
            return problemSet(
              r,
              'all',
              scope,
              true,
              new Map(),
              true,
              undefined,
              missingEpicIds,
              true,
            ).all;
          },
        },
      );
      // Decision 67: each open epic's Release, the tickets it waits for and open bugs.
      const epics: EpicCard[] = summarize(ctx, epicRows).map((e) => {
        const kids = children.get(e.id) ?? [];
        const readiness = readinessOf(e, unshaped.get(e.id));
        const added = midflight.get(e.id);
        const release = releases.get(e.id);
        const by_status: EpicCard['children']['by_status'] = {};
        for (const k of kids) by_status[k.status] = (by_status[k.status] ?? 0) + 1;
        return {
          ...e,
          ...(headlines.has(e.id) ? { headline: listHeadline(headlines.get(e.id)!) } : {}),
          ...(currentMatches ? { matched: currentMatches.matched.get(e.id)! } : {}),
          workflow_state: workflowStates.get(e.id),
          children: {
            total: kids.length,
            done: kids.filter((k) => k.status === 'done').length,
            by_status,
            for_you: kids.filter((k) => att.packets.has(k.id) || att.questions.has(k.id)).length,
            ...waitCounts(kids),
          },
          ...(waits.has(e.id) ? { waits_on: waits.get(e.id)! } : {}),
          ...(readiness ? { readiness } : {}),
          ...(added ? { midflight: added } : {}),
          ...(release ? { release } : {}),
        };
      });

      if (input.level === 'epics') {
        const noEpic = new Map<string, number>();
        for (const item of rows) {
          if (
            item.type !== 'Epic' &&
            item.epic === null &&
            !input.epic &&
            item.status !== 'done' &&
            item.status !== 'canceled' &&
            (!currentMatches || currentMatches.loose.includes(item.id))
          ) {
            noEpic.set(item.project, (noEpic.get(item.project) ?? 0) + 1);
          }
        }
        const groups = [...noEpic].map(([project, count]) => ({
          project,
          group: 'no-epic' as const,
          title: 'No epic' as const,
          count,
          rollup: rollupFor(rollups!, `no-epic:${project}`),
        }));
        return {
          layout: input.layout,
          items: [],
          epics: epics.map((epic) => ({ ...epic, rollup: rollupFor(rollups!, epic.id) })),
          no_epic: groups,
          epic_links: epic_links!.filter((edge) => !edge.mixed),
          filter_counts,
          links: [],
          outside: [],
          timeline: null,
        };
      }

      return {
        layout: input.layout,
        items: items.map((item) => ({ ...item, workflow_state: workflowStates.get(item.id) })),
        epics,
        ...(currentMatches?.loose.length
          ? {
              loose_matched: {
                count: currentMatches.loose.length,
                ids: currentMatches.loose.slice(0, 3),
              },
            }
          : {}),
        filter_counts,
        links,
        outside: outside.map((item) => ({
          ...item,
          workflow_state: workflowStates.get(item.id),
        })),
        timeline: null,
      };
    },

    noEpic(r, input) {
      const project = r.db.sqlite
        .prepare('SELECT key FROM projects WHERE key = ? AND deleted_at IS NULL')
        .get(input.key) as { key: string } | undefined;
      if (!project) throw new ToolError('not_found', `Project ${input.key} was not found.`);
      const loose = r.db.sqlite
        .prepare(
          `SELECT * FROM items WHERE project_key = ? AND epic_id IS NULL
           AND type <> 'Epic' AND archived_at IS NULL AND status NOT IN ('done', 'canceled')`,
        )
        .all(input.key) as ItemRow[];
      const set = problemSet(r, input.key, {
        db: r.db,
        now: r.now,
        windows: windows(),
        index: new BlockIndex(r.db),
        items: new Map(loose.map((item) => [item.id, item])),
        inScope: (key) => key === input.key,
      });
      return {
        project: input.key,
        group: 'no-epic' as const,
        title: 'No epic' as const,
        rollup: rollupFor(
          epicRollups(set.s, deps.config, set.all, `no-epic:${input.key}`, undefined, loose),
          `no-epic:${input.key}`,
        ),
      };
    },

    itemDetail(r, input): ItemDetailResponse {
      const sql = r.db.sqlite;
      const row = requireItem(r.db, input.id);
      // The same item agents read (view `full`); the owner reading it delivers nothing (§5.7).
      const item = deps.services().items.get(r, { id: row.id, view: 'full' }).item as Item;
      const index = new BlockIndex(r.db);

      const childRows =
        row.type === 'Epic'
          ? (sql.prepare('SELECT * FROM items WHERE epic_id = ?').all(row.id) as ItemRow[]).sort(
              byPriorityThenId,
            )
          : [];
      const rollupScope =
        row.type === 'Epic'
          ? problemSet(
              r,
              row.project_key,
              {
                db: r.db,
                now: r.now,
                windows: windows(),
                index,
                items: new Map([row, ...childRows].map((item) => [item.id, item])),
                inScope: (key) => key === row.project_key,
              },
              true,
            )
          : null;
      const childIds = childRows.map((c) => c.id);
      const childPackets = openPackets(r.db, childIds);
      const childQuestions = openQuestions(r.db, childIds);
      const childSummaries = summarize(
        { db: r.db, windows: windows(), now: r.now, index },
        childRows,
      );
      const childParked = leadParkedOf(r.db, childSummaries, r.now, index);
      const kinds = waitKindsOf(r.db, r.now, index, deps.config);
      const children = childSummaries.map((c: ItemSummary) => {
        const wait = kinds.of(c.id);
        return {
          ...c,
          for_you: childPackets.has(c.id) || childQuestions.has(c.id),
          lead_parked: childParked(c),
          ...(wait ? { wait } : {}),
        };
      });
      const itemWait = kinds.of(row.id);

      // Decision records (§6.3.5), every status (the section can show inactive ones):
      // everything that applies (decisions.ts, the one scope rule). Decision 38: the page
      // lists the item's, its epic's (an epic's own) and its labels'; project records are
      // one "also apply" line, so they come too.
      const decisions: DecisionRecord[] = inScopeOf(
        r.db,
        { ...row, labels: item.labels },
        { includeInactive: true },
      );

      // Checklist history: each plan version, with the step changes its event recorded.
      const versions = sql
        .prepare(
          'SELECT version_no, reason, created_by, created_at FROM plan_versions WHERE item_id = ? ORDER BY version_no',
        )
        .all(row.id) as Omit<PlanVersion, 'changes'>[];
      const planEvents = new Map<number, Record<string, unknown>>();
      for (const e of sql
        .prepare("SELECT data FROM events WHERE item_id = ? AND type = 'plan.updated' ORDER BY seq")
        .all(row.id) as { data: string | null }[]) {
        try {
          const data = e.data ? (JSON.parse(e.data) as Record<string, unknown>) : null;
          const v = (data?.plan_version as { new?: number } | undefined)?.new;
          if (data && typeof v === 'number') planEvents.set(v, data);
        } catch {
          // A malformed event carries no step changes.
        }
      }
      const stepText = new Map(
        (
          sql
            .prepare('SELECT id, text, was_text FROM work_steps WHERE item_id = ?')
            .all(row.id) as {
            id: string;
            text: string;
            was_text: string | null;
          }[]
        ).map((st) => [st.id, st]),
      );
      const plan_history: PlanVersion[] = versions.map((v) => {
        const data = planEvents.get(v.version_no);
        const changes: PlanVersion['changes'] = [];
        if (data) {
          for (const id of (data.added as string[] | undefined) ?? []) {
            changes.push({
              step_id: id,
              text: stepText.get(id)?.text ?? '',
              change: 'added',
              was_text: null,
            });
          }
          for (const id of (data.removed as string[] | undefined) ?? []) {
            changes.push({
              step_id: id,
              text: stepText.get(id)?.text ?? '',
              change: 'removed',
              was_text: null,
            });
          }
          for (const [id, c] of Object.entries(
            (data.changed as Record<string, { text?: string; was_text?: string | null }>) ?? {},
          )) {
            if (c.text === undefined) continue;
            changes.push({
              step_id: id,
              text: c.text,
              change: 'changed',
              was_text: c.was_text ?? stepText.get(id)?.was_text ?? null,
            });
          }
        }
        return { ...v, changes };
      });

      const activity = activityRows(r.db, row.id, ACTIVITY_LIMIT);

      const packet = item.packets.find((p) => p.state === 'open');
      const packetRow = packet
        ? (sql.prepare('SELECT estimate, how FROM packets WHERE id = ?').get(packet.packet_id) as
            { estimate: string | null; how: string | null } | undefined)
        : undefined;
      const talk = packet ? packetTalk(r.db, packet.packet_id) : null;
      const firstPacketStep = packetRow?.how
        ? (JSON.parse(packetRow.how) as string[])[0]
        : undefined;
      const open_packet = packet
        ? {
            packet_id: packet.packet_id,
            round: packet.round,
            stale: packet.stale,
            criteria_changed: openPackets(r.db, [row.id]).get(row.id)?.criteria_changed ?? false,
            to_verify: item.checklist.human_review.filter((h) => h.state === 'ready').length,
            estimate: packetRow?.estimate ?? null,
            verify_target:
              firstPacketStep?.match(/^(?:1\.\s*)?Verify target:\s*(.+)$/i)?.[1]?.trim() ?? null,
            // DKT-659: the owner is discussing this review (several questions on).
            ...(talk ? { discussion: { started_at: talk.started_at, text: talk.text } } : {}),
          }
        : null;
      // Only the owner PATCH Bug path can use this control. Keep the read-side
      // affordance aligned with the non-mutating close gates; PATCH rechecks them
      // at action time, so a stale page still receives a clear refusal.
      let ownerDoneAvailable =
        row.type === 'Bug' &&
        (row.status === 'progress' || row.status === 'review') &&
        item.human_review.declared === 0 &&
        item.human_review.ready === 0 &&
        open_packet === null &&
        !decidedPacketAwaitsMerge(r.db, row.id);
      if (ownerDoneAvailable) {
        try {
          assertDesignCleared(r.db, row, 'close', true);
          assertReleaseClear(r.db, deps.config, row, 'done');
        } catch (error) {
          if (!(error instanceof ToolError)) throw error;
          ownerDoneAvailable = false;
        }
      }
      const owner_done = {
        available: ownerDoneAvailable,
        requires_override: ownerDoneAvailable && !bugRegressionOf(r.db, row.id).done,
      };

      const fromReviewRaw = (
        sql.prepare('SELECT from_review FROM items WHERE id = ?').get(row.id) as {
          from_review: string | null;
        }
      ).from_review;
      const fr = fromReviewRaw
        ? (JSON.parse(fromReviewRaw) as { item_id?: string; round?: number; hr_item_id?: string })
        : null;
      const from_review =
        fr?.item_id && fr.hr_item_id && typeof fr.round === 'number'
          ? {
              item_id: fr.item_id,
              round: fr.round,
              hr_item_id: fr.hr_item_id,
              text:
                (
                  sql.prepare('SELECT text FROM hr_items WHERE id = ?').get(fr.hr_item_id) as
                    { text: string } | undefined
                )?.text ?? null,
            }
          : null;

      const question = sql
        .prepare(
          'SELECT id, answered_at, read_by_agent_at, form, revision FROM questions WHERE item_id = ? AND withdrawn_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1',
        )
        .get(row.id) as
        | {
            id: string;
            answered_at: string | null;
            read_by_agent_at: string | null;
            form: string | null;
            revision: number;
          }
        | undefined;
      const answeredQuestion = sql
        .prepare(
          `SELECT q.id, q.answered_at, q.read_by_agent_at, qr.coordinator,
                qr.state AS relay_state, qr.attempt_count, qr.acknowledged_at
         FROM questions q LEFT JOIN question_relays qr ON qr.id = q.relay_id
         WHERE q.item_id = ? AND q.answered_at IS NOT NULL AND q.withdrawn_at IS NULL
         ORDER BY q.answered_at DESC, q.id DESC LIMIT 1`,
        )
        .get(row.id) as
        | {
            id: string;
            answered_at: string;
            read_by_agent_at: string | null;
            coordinator: string | null;
            relay_state: 'pending' | 'acknowledged' | 'withdrawn' | 'discarded' | null;
            attempt_count: number | null;
            acknowledged_at: string | null;
          }
        | undefined;
      const latestQuestionStatus = answeredQuestion
        ? {
            question_id: answeredQuestion.id,
            answered_at: answeredQuestion.answered_at,
            coordinator: answeredQuestion.coordinator,
            relay_state:
              answeredQuestion.relay_state === 'pending' &&
              (answeredQuestion.attempt_count ?? 0) > 0
                ? ('attempted' as const)
                : (answeredQuestion.relay_state ?? ('none' as const)),
            relay_attempt_count: answeredQuestion.attempt_count ?? 0,
            relay_acknowledged_at: answeredQuestion.acknowledged_at,
            delivered_at: answeredQuestion.read_by_agent_at,
            read_by_agent_at: answeredQuestion.read_by_agent_at,
          }
        : null;
      const unreadAnswer =
        sql
          .prepare(
            `SELECT 1 FROM questions WHERE item_id = ? AND withdrawn_at IS NULL
             AND answered_at IS NOT NULL AND read_by_agent_at IS NULL LIMIT 1`,
          )
          .get(row.id) !== undefined;
      const notes = sql
        .prepare(
          'SELECT count(*) AS n FROM owner_notes WHERE item_id = ? AND read_by_agent_at IS NULL',
        )
        .get(row.id) as { n: number };

      const label_briefs = (
        sql
          .prepare(
            `SELECT name, brief_md FROM labels WHERE project_key = ? AND brief_md <> ''
             AND name IN (SELECT value FROM json_each(?)) ORDER BY name`,
          )
          .all(row.project_key, JSON.stringify(item.labels)) as { name: string; brief_md: string }[]
      ).map((l) => ({ name: l.name, brief_md: l.brief_md }));

      // Links touching the item (or the epic's children), and every link of a cycle they are in;
      // `outside` holds the cards for the other ends (1-hop nodes, "Outside this epic").
      const own = new Set([row.id, ...childIds]);
      const links = mergeEdges(linkEdges(r.db, index, own, 'touching'), cycleEdges(index, own));
      const outside = summarize(
        { db: r.db, windows: windows(), now: r.now, index },
        rowsById(
          r.db,
          links.flatMap((e) => [e.from, e.to]).filter((id) => !own.has(id)),
        ),
      );

      const epicWait =
        row.type === 'Epic' ? epicWaits(r.db, index, [row.id]).get(row.id) : undefined;
      const waitReasons =
        row.type === 'Epic' ? epicWaitReasons(r, [row.id]).get(row.id) : undefined;
      const answer = row.type === 'Epic' ? latestAnswer(r.db, row.id) : undefined;
      const questionDocuments =
        row.type === 'Epic' && question && !question.answered_at
          ? planningDocumentLinks(r.db, [{ itemId: row.id, questionId: question.id }]).get(
              question.id,
            )
          : undefined;
      const epicReady = epicReadiness(r.db, row);
      const epicAdded = epicMidflight(r.db, row);
      // DKT-60 FR-405: the epic's postmortem, or null once it started and before it's written.
      const postmortem = row.type === 'Epic' ? postmortemOf(r.db, row.id) : undefined;
      const showPostmortem =
        postmortem !== undefined &&
        (postmortem !== null || row.status === 'progress' || row.status === 'review');
      // Decision 67: an epic's Release and what holds it, or what holds a Release.
      const release = row.type === 'Epic' ? releaseDetails(r.db, [row.id]).get(row.id) : undefined;
      // DKT-151 FR-011: the Release tab, on an open epic.
      const epicRelease = epicReleaseState(r.db, deps.config, row);
      const releaseHold = releaseHoldOf(r.db, row);
      // DKT-153: the epic's Planning section.
      const planning = epicPlanningOf(r.db, row, deps.config);
      const planningSet = row.type === 'Epic' ? planningApprovalFacts(r.db, row.id) : null;
      const pageStates = pageWorkflowStates(
        r.db,
        [...childIds, ...outside.map((other) => other.id)],
        r.now,
        deps.config,
      );
      const rollup = rollupScope
        ? rollupFor(
            epicRollups(rollupScope.s, deps.config, rollupScope.all, row.id, pageStates, childRows),
            row.id,
          )
        : undefined;
      // DKT-659: the rows show the epic's one entry.
      const shownRollup =
        rollup && row.type === 'Epic'
          ? entryRollup(rollup, questionEntryOf(r, deps, row.id), row).rollup
          : rollup;
      const headlineRows =
        row.type === 'Epic' && rollupScope && shownRollup
          ? epicHeadlineRows(
              r,
              row.id,
              shownRollup,
              rollupScope.all,
              rollupScope.s.index,
              childPackets,
            )
          : undefined;
      const pickByEpic = new Map<string, AnswerPick>();
      const headline =
        row.type === 'Epic' && rollupScope && rollup
          ? epicHeadlines(r, [row.id], {
              config: deps.config,
              index,
              liveSessions,
              sessionGraceMs: deps.config.liveWindowMs,
              pickByEpic,
              existing: new Map([
                [
                  row.id,
                  {
                    item: row,
                    children: childRows,
                    rollup,
                    problems: rollupScope.all,
                    workflowState: item.workflow_state,
                    unshaped: epicReady?.unshaped.length ?? 0,
                    midflight: epicAdded?.added.length ?? 0,
                    release,
                    stalled: rollup.stalled ?? null,
                    packetByItem: childPackets,
                  },
                ],
              ]),
              problemsForMissing: (scope) => problemSet(r, 'all', scope, true).all,
            }).get(row.id)
          : undefined;
      return {
        item,
        ...(headline ? { headline: { ...headline, ...headlineRows } } : {}),
        ...(headline?.state === 'pick' && pickByEpic.has(row.id)
          ? {
              answer_pick: {
                question_id: pickByEpic.get(row.id)!.question_id,
                item_id: pickByEpic.get(row.id)!.item_id,
              },
            }
          : {}),
        ...(answer ? { latest_answer: answer } : {}),
        ...(questionDocuments ? { documents: [...questionDocuments] } : {}),
        ...(rollup ? { rollup } : {}),
        owner_done,
        children: children.map((child) => ({
          ...child,
          workflow_state: pageStates.get(child.id),
        })),
        // DKT-668: as the Decisions page reads them, so one from an answer offers *Change*.
        decisions: deps.services().decisions.ownerRead(r, decisions),
        plan_history,
        activity,
        open_packet,
        from_review,
        answer_unread: unreadAnswer,
        latest_question_status: latestQuestionStatus,
        // DKT-659: the one entry of its epic, as Needs you shows it.
        // DKT-668: its answers, each with *Change*.
        questions: {
          group: questionEntryOf(r, deps, row.id),
          answers: itemAnswers(r, row.id),
        },
        question_form:
          question && !question.answered_at
            ? questionFormNow(r, { ...question, item_id: row.id })
            : null,
        // DKT-656: the version an answer to it names.
        question_version:
          question && !question.answered_at
            ? { question_id: question.id, version: question.revision }
            : null,
        notes_unread: notes.n,
        label_briefs,
        links,
        outside: outside.map((other) => ({
          ...other,
          workflow_state: pageStates.get(other.id),
        })),
        run_instructions: runInstructions(r.db, row.id),
        // Decision 37: the item's open problems for its banner, and proposals about the item.
        problems: itemProblemsOf(
          (rollupScope ?? problemSet(r, row.project_key)).all,
          row.id,
        ).filter((problem) => problem.kind !== 'stalled_chain'),
        resolutions: openResolutions(r.db, new Set([row.id])).filter((x) => x.problem_id === null),
        // Decision 45: what its parked lead waits for, and the parked runs it would free.
        ...waitOf(r, row.id, index),
        ...(epicWait
          ? {
              epic_waits: epicWait.map((wait) => {
                const reason = waitReasons?.get(wait.epic);
                return reason === undefined ? wait : { ...wait, reason };
              }),
            }
          : {}),
        ...(itemWait ? { item_wait: itemWait } : {}),
        ...(epicReady ? { epic_readiness: epicReady } : {}),
        ...(row.type === 'Epic'
          ? { cross_epic_links: crossEpicTicketLinks(r.db, { epic: row.id }) }
          : { cross_epic_links: crossEpicTicketLinksForTicket(r.db, row.id) }),
        ...(row.type === 'Epic' ? { epic_shared_changes: epicSharedChangesOf(r.db, row.id) } : {}),
        ...(epicAdded ? { epic_midflight: epicAdded } : {}),
        ...(showPostmortem ? { epic_postmortem: postmortem } : {}),
        ...(planning ? { epic_planning: planning } : {}),
        ...(planningSet?.documents.length
          ? {
              planning_set: {
                documents: planningSet.documents,
                approved: planningSet.planning_set_approved,
                current: planningSet.approval_current,
              },
            }
          : {}),
        ...(release ? { release } : {}),
        ...(epicRelease ? { epic_release: epicRelease } : {}),
        ...(releaseHold ? { release_hold: releaseHold } : {}),
        // DKT-367: a ticket's actuals per phase, computed on read.
        ...(row.type !== 'Epic' ? { actuals: ticketActuals(r.db, row.id, r.now) } : {}),
      };
    },

    itemActivity(r, input): ItemActivityPageResponse {
      const row = requireItem(r.db, input.id);
      const cursor = input.cursor;
      let before: number | undefined;
      if (cursor !== undefined) {
        before = Number(cursor);
        if (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(before)) {
          throw new ToolError(
            'validation',
            'Activity cursor must be a positive event number; use a cursor from the previous page.',
          );
        }
      }
      const rows = activityRows(r.db, row.id, input.limit + 1, before);
      const hasMore = rows.length > input.limit;
      const activity = rows.slice(0, input.limit);
      return { activity, next_cursor: hasMore ? activity.at(-1)!.cursor : null };
    },

    agents(r, input): AgentsResponse {
      const sql = r.db.sqlite;
      const s = scoped(r, windows(), input.scope);
      const w = s.windows;
      const runs = (
        sql
          .prepare(
            `SELECT * FROM runs WHERE state IN ${OPEN_STORED_SQL}
             UNION ALL
             SELECT * FROM (SELECT * FROM runs WHERE state NOT IN ${OPEN_STORED_SQL} ORDER BY updated_at DESC, id LIMIT ?)`,
          )
          .all(AGENTS_ENDED_LIMIT * 4) as RunRow[]
      ).filter((x) => s.items.has(x.item_id));
      const logs = (
        sql
          .prepare(
            `SELECT l.id, l.item_id, l.name, l.outcome, l.provenance, l.child_run_id, l.created_at
             FROM subagent_logs l ORDER BY l.created_at DESC, l.id LIMIT ?`,
          )
          .all(AGENTS_ENDED_LIMIT * 4) as {
          id: string;
          item_id: string;
          name: string;
          outcome: string;
          provenance: 'observed' | 'relayed';
          child_run_id: string | null;
          created_at: string;
        }[]
      ).filter((l) => s.items.has(l.item_id));

      // Current step text and position, for "work item 2 of 4: …": the step the run named in
      // a heartbeat, else the lead's plan step marked current (update_step).
      type StepInfo = {
        id: string;
        item_id: string;
        text: string;
        position: number;
        total: number;
      };
      const stepIds = runs.map((x) => x.current_step_id).filter((x): x is string => !!x);
      const leadItems = runs
        .filter((x) => x.is_lead === 1 && isRunOpen(x.state))
        .map((x) => x.item_id);
      const steps = new Map<string, StepInfo>();
      const currentByItem = new Map<string, StepInfo>();
      if (stepIds.length + leadItems.length > 0) {
        for (const st of sql
          .prepare(
            `SELECT ws.id, ws.item_id, ws.text, ws.position, ws.state,
                    (SELECT count(*) FROM work_steps o WHERE o.item_id = ws.item_id AND o.plan_version_no = ws.plan_version_no) AS total
             FROM work_steps ws
             WHERE ws.id IN ${placeholders(stepIds.length)}
                OR (ws.state = 'current' AND ws.item_id IN ${placeholders(leadItems.length)}
                    AND ws.plan_version_no = (SELECT max(version_no) FROM plan_versions pv WHERE pv.item_id = ws.item_id))
             ORDER BY ws.position`,
          )
          .all(...stepIds, ...leadItems) as (StepInfo & { state: string })[]) {
          steps.set(st.id, st);
          if (st.state === 'current' && !currentByItem.has(st.item_id))
            currentByItem.set(st.item_id, st);
        }
      }

      const ORDER: Partial<Record<RunState, number>> = {
        needs_input: 0,
        stale: 1,
        failed: 2,
        live: 3,
        reported: 4,
        parked: 5,
      };
      const ranked: { row: AgentRow; rank: number }[] = [];
      for (const x of runs) {
        const { state, lease, at } = custodyState(x, w, s.now);
        const open = isRunOpen(x.state);
        const step =
          (x.current_step_id ? steps.get(x.current_step_id) : undefined) ??
          (x.is_lead === 1 && isRunOpen(x.state) ? currentByItem.get(x.item_id) : undefined);
        const stepLine = step
          ? `work item ${step.position + 1} of ${step.total}: ${step.text}`
          : null;
        const role = x.is_lead === 1 ? 'Lead' : 'Child run';
        let doing: string | null;
        if (state === 'needs_input') doing = 'Waiting on your answer';
        else if (state === 'failed') doing = x.error ?? x.summary;
        else if (state === 'stale') doing = x.summary ? `Last said: “${x.summary}”` : stepLine;
        else if (state === 'parked') {
          // Decision 61: a park that finished partly says so first.
          const exit = storedExit(x);
          const partly = exit?.outcome === 'partial' ? finishedPartlyText(exit.left.length) : null;
          doing = [partly, x.parked_reason ? `Parked · ${x.parked_reason}` : 'Parked']
            .filter(Boolean)
            .join(' · ');
        } else if (open) doing = [role, x.summary ?? stepLine].filter(Boolean).join(' · ');
        else doing = [role, x.summary].filter(Boolean).join(' · ');
        const provenance: AgentRow['provenance'] =
          x.parent_run_id !== null
            ? x.last_signal_kind === 'relayed'
              ? 'relayed'
              : 'observed'
            : x.last_signal_kind === 'report'
              ? 'agent'
              : x.last_signal_kind === 'relayed'
                ? 'relayed'
                : null;
        ranked.push({
          rank: ORDER[state] ?? 9,
          row: {
            row_kind: 'run',
            run_id: x.id,
            run_state: state,
            client: x.client,
            label: x.label,
            item_id: x.item_id,
            item_title: s.items.get(x.item_id)!.title,
            project: s.items.get(x.item_id)!.project_key,
            doing,
            last_signal_at: x.last_signal_at,
            last_signal_kind: x.last_signal_kind,
            lease_expires_at: x.lease_expires_at,
            lease,
            provenance,
            lead_parked: x.state === 'parked' ? parkedOf(r.db, x, s.now, s.index) : null,
            ...(x.producer ? { producer: x.producer } : {}),
            ...(open && storedActivity(x)?.flag ? { activity: storedActivity(x)!.flag! } : {}),
            ...(open && storedStatusUpdate(x) ? { updated_by: storedStatusUpdate(x)!.by } : {}),
            ...(open && coordinatorParkOf(x) ? { coordinator_park: coordinatorParkOf(x)! } : {}),
            at,
          },
        });
      }
      for (const l of logs) {
        ranked.push({
          rank: 9,
          row: {
            row_kind: 'subagent_log',
            run_id: l.child_run_id,
            run_state: null,
            client: l.name,
            label: null,
            item_id: l.item_id,
            item_title: s.items.get(l.item_id)!.title,
            project: s.items.get(l.item_id)!.project_key,
            doing: `Subagent log · ${l.outcome}`,
            last_signal_at: null,
            last_signal_kind: null,
            lease_expires_at: null,
            lease: 'none',
            provenance: l.provenance,
            at: l.created_at,
          },
        });
      }
      ranked.sort((a, b) => a.rank - b.rank || b.row.at.localeCompare(a.row.at));
      // Every open run, then the newest ended runs and log entries.
      const active = ranked.filter((x) => x.rank < 9);
      const ended = ranked.filter((x) => !active.includes(x)).slice(0, AGENTS_ENDED_LIMIT);
      return { rows: [...active, ...ended].map((x) => x.row) };
    },

    runCustody(r, input): RunCustodyResponse {
      // Indexed exact-ID lookup. This never reads the bounded Agents slice or
      // delivers a wake to the run, and it exposes no workspace or run text.
      const row = r.db.sqlite
        .prepare(
          `SELECT r.id, r.item_id, r.is_lead, r.state, r.last_signal_at,
                  r.last_signal_kind, r.orca_presence_at, r.lease_expires_at,
                  r.updated_at, r.orchestrator FROM runs r
           JOIN items i ON i.id = r.item_id
           JOIN projects p ON p.key = i.project_key
           WHERE r.id = ? AND p.deleted_at IS NULL`,
        )
        .get(input.id) as CustodyRow | undefined;
      if (!row) throw new ToolError('not_found', 'Run not found.');
      let dispatchId: string | null = null;
      try {
        const stored = row.orchestrator ? JSON.parse(row.orchestrator) : null;
        if (
          typeof stored?.dispatch_id === 'string' &&
          /^ctx_[A-Za-z0-9_-]{1,96}$/.test(stored.dispatch_id)
        )
          dispatchId = stored.dispatch_id;
      } catch {
        // Malformed custody is visible as null; callers must hold.
      }
      const { state, lease, at } = custodyState(row, windows(), r.now);
      return {
        run_id: row.id,
        item_id: row.item_id,
        dispatch_id: dispatchId,
        run_state: state,
        lease,
        at,
      };
    },

    /**
     * The label page (UI_SPEC §6.5; US7): the label and its brief, counts,
     * its items grouped by epic, and the label's decision records. Archived
     * items stay (it's a progress view); canceled ones don't.
     */
    labelPage(r, input) {
      const sql = r.db.sqlite;
      const label = sql
        .prepare(
          `SELECT l.id, l.project_key, l.name, l.brief_md, l.brief_by, l.brief_at
           FROM labels l JOIN projects p ON p.key = l.project_key
           WHERE l.project_key = ? AND l.name = ? AND p.deleted_at IS NULL`,
        )
        .get(input.project, input.name) as
        | {
            id: string;
            project_key: string;
            name: string;
            brief_md: string | null;
            brief_by: string | null;
            brief_at: string | null;
          }
        | undefined;
      if (!label) {
        throw new ToolError(
          'not_found',
          `No label #${input.name} in ${input.project}. Check the name in search.`,
        );
      }
      const rows = (
        sql
          .prepare(
            `SELECT i.* FROM items i JOIN item_labels il ON il.item_id = i.id
             WHERE il.label_id = ? AND i.status != 'canceled'`,
          )
          .all(label.id) as ItemRow[]
      ).sort((a, b) => compareIds(a.id, b.id));
      const index = new BlockIndex(r.db);
      const kinds = waitKindsOf(r.db, r.now, index, deps.config);
      const summaries = summarize({ db: r.db, windows: windows(), now: r.now, index }, rows).map(
        (item) => {
          const wait = kinds.of(item.id);
          return wait ? { ...item, wait } : item;
        },
      );
      const epicIds = [...new Set(rows.map((i) => i.epic_id ?? (i.type === 'Epic' ? i.id : null)))];
      const epicTitles = new Map(
        rowsById(
          r.db,
          epicIds.filter((x): x is string => x !== null),
        ).map((e) => [e.id, e.title]),
      );
      const groups = new Map<string | null, ItemSummary[]>();
      summaries.forEach((s, i) => {
        const row = rows[i]!;
        const key = row.epic_id ?? (row.type === 'Epic' ? row.id : null);
        groups.set(key, [...(groups.get(key) ?? []), s]);
      });
      const keys = [...groups.keys()].sort((a, b) =>
        a === null ? 1 : b === null ? -1 : compareIds(a, b),
      );
      return {
        label: {
          project: label.project_key,
          name: label.name,
          brief_md: label.brief_md || null,
          brief_by: label.brief_md ? label.brief_by : null,
          brief_at: label.brief_md ? label.brief_at : null,
        },
        counts: {
          total: rows.length,
          done: rows.filter((i) => i.status === 'done').length,
          planning: rows.filter((i) => i.status === 'planning' && i.archived_at === null).length,
        },
        by_epic: keys.map((key) => {
          const items = groups.get(key)!;
          return {
            epic: key ? { id: key, title: epicTitles.get(key) ?? key } : null,
            done: items.filter((i) => i.status === 'done').length,
            total: items.length,
            items,
          };
        }),
        decisions: ofScope(
          r.db,
          label.project_key,
          { kind: 'label', id: label.name },
          {
            includeInactive: true,
          },
        ),
      };
    },
    settings(r): SettingsResponse {
      const sql = r.db.sqlite;
      const config = deps.config;
      const s = scoped(r, windows(), 'all');
      const att = attention(s);
      const pauses = projectPauses(r.db);
      const projects = (
        sql
          .prepare(
            `SELECT key, name, short_name, color, default_satisfied_when, version, ${CREATED_BY_SQL('projects')} AS created_by FROM projects WHERE deleted_at IS NULL ORDER BY key`,
          )
          .all() as SettingsResponse['projects'][number][]
      ).map((p) => {
        const rows = [...s.items.values()].filter((i) => i.project_key === p.key);
        const work = rows.filter((i) => i.type !== 'Epic');
        const count = (st: Status) => work.filter((i) => i.status === st).length;
        const n = (q: string) => (sql.prepare(q).get(p.key) as { n: number }).n;
        return {
          key: p.key,
          name: p.name,
          short_name: p.short_name,
          color: p.color,
          default_satisfied_when: p.default_satisfied_when,
          version: p.version,
          created_by: p.created_by ?? null,
          ...(pauses.has(p.key) ? { paused: pauses.get(p.key)! } : {}),
          counts: {
            epics: rows.filter((i) => i.type === 'Epic').length,
            items: rows.length,
            documents: n('SELECT count(*) AS n FROM documents WHERE project_key = ?'),
            for_you: rows.filter((i) => att.packets.has(i.id) || att.questions.has(i.id)).length,
            done: count('done'),
            active: count('progress'),
            review: count('review'),
            planning: count('planning'),
            // "n decisions" opens the project-wide Decisions section (UI_SPEC §6.7, §6.3.5).
            decisions: ofScope(r.db, p.key, { kind: 'project' }).length,
          },
          labels: (
            sql
              .prepare('SELECT name FROM labels WHERE project_key = ? ORDER BY name')
              .all(p.key) as {
              name: string;
            }[]
          ).map((l) => l.name),
        };
      });

      // The supported surfaces (compat.ts), each with when it was last seen on a run;
      // then any other client that has connected. None is verified until the smoke test is
      // recorded (T146).
      const seen = sql
        .prepare(
          `SELECT client, label LIKE 'orca%' AS orca, max(last_signal_at) AS last_seen_at
           FROM runs GROUP BY client, label LIKE 'orca%'`,
        )
        .all() as { client: string; orca: number; last_seen_at: string | null }[];
      const lastSeen = (client: string, orca: boolean) =>
        seen.find((x) => x.client === client && Boolean(x.orca) === orca)?.last_seen_at ?? null;
      const clients: SettingsResponse['connections']['clients'] = COMPAT_SURFACES.map((c) => ({
        client: c.name,
        transport: c.transport,
        last_seen_at: c.client ? lastSeen(c.client, c.orca) : null,
        status: c.verified ? 'verified' : c.offByDefault ? 'not_configured' : 'not_verified',
        result_mode: resultMode(c.clientInfoName, deps.config.textOnlyClients),
        notes: c.verified ? `Smoke test passed ${c.verified.on} · ${c.verified.notes}` : c.notes,
      }));
      const known = new Set(COMPAT_SURFACES.map((c) => c.client));
      for (const client of [...new Set(seen.map((x) => x.client))].sort()) {
        if (known.has(client)) continue;
        clients.push({
          client,
          transport: 'Streamable HTTP',
          last_seen_at: seen
            .filter((x) => x.client === client)
            .map((x) => x.last_seen_at)
            .reduce<string | null>((a, b) => (a && (!b || a > b) ? a : b), null),
          status: 'not_verified',
          // Another client's normalised name is its own `clientInfo.name` (BUILD_SPEC §3).
          result_mode: resultMode(client, deps.config.textOnlyClients),
          notes: 'Not a supported client; not smoke-tested.',
        });
      }

      const health = healthOf(r, deps).checks;
      let volumeFree: number | null = null;
      try {
        const fs = statfsSync(config.dataDir);
        volumeFree = fs.bavail * fs.bsize;
      } catch {
        volumeFree = null;
      }
      let backups: SettingsResponse['health']['backups'] = [];
      try {
        backups = deps.services().backup.status(r);
      } catch (err) {
        if (!isNotImplemented(err)) throw err;
      }
      // The process start: the last time the service (re)started.
      const restartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
      // Decision 41: how many open runs the last restart kept, from its one event.
      const restartEvent = sql
        .prepare(
          "SELECT json_extract(data, '$.runs_kept') AS n FROM events WHERE type = 'service.restarted' AND at >= ? ORDER BY seq DESC LIMIT 1",
        )
        .get(new Date(ms(restartedAt) - 60_000).toISOString()) as { n: number } | undefined;
      const host = config.allowedHosts[0]!;
      return {
        projects,
        connections: {
          clients,
          // Decision 32: local trust (no unlock, no agent token) unless DOCKET_PROTECTED_MODE is on.
          protected_mode: config.protectedMode,
          endpoint: {
            mcp_url: `http://${host}/mcp`,
            web_url: `http://${host}/`,
            bind: 'loopback',
            auth: config.protectedMode ? 'bearer' : 'none',
            origins: allowedOriginsFor(config.allowedHosts),
          },
        },
        health: {
          database: {
            state: health.database ?? 'error',
            // With WAL, recent writes live in the -wal file until a checkpoint.
            bytes: sumBytes([fileBytes(config.paths.db), fileBytes(`${config.paths.db}-wal`)]),
          },
          documents: { state: health.docs_dir ?? 'error', bytes: dirBytes(config.paths.docs) },
          volume_free_bytes: volumeFree,
          volume: { name: config.dataVolume, legacy_db_file: config.legacyDbFile },
          backups,
          extra_backup_configured: config.backupExtraDir !== null,
          restarted_at: restartedAt,
          runs_kept_at_restart: restartEvent?.n ?? 0,
        },
      };
    },
  };
}
