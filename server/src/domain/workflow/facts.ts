import {
  finishDisposition,
  MAX_RESTARTS,
  WORKFLOW_FACT_NAMES,
  OPEN_STATUSES,
  parseSwitches,
  type FactName,
  type WorkflowFactName,
  type WorkflowState,
} from '@docket/shared';
import { parseJson, workspaceFacts } from '../recovery-model.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { waiverView } from '../packet-check-waivers.js';
import { planningRequestOf, planningStepsOf } from '../epic-planning.js';
import { gapsCleared, gapsOf, storedGaps } from '../epic-readiness.js';
import {
  acceptedNoTestGap,
  bugRegressionOf,
  regressionComplete,
  regressionTest,
  type RegressionCheck,
} from '../bug-regression.js';
import { epicStartedAt, unclassifiedOf } from '../midflight.js';
import {
  BlockIndex,
  overlapSequenceWaitingFor,
  OPEN_STORED_SQL,
  activeLead,
  checkRows,
  requireItem,
  type ItemRow,
  type RunRow,
} from '../model.js';
import {
  decisionsOf,
  latestPacketOf,
  reviewedBugClosedSincePacket,
  roundOutcome,
} from '../packets.js';
import { postmortemHold } from '../postmortem.js';
import { releaseDetails, releaseGates, releaseTicketOf } from '../release.js';
import { remainingTicketResources } from '../resource-cleanup.js';
import { obsoleteProductionSmoke } from '../production-check.js';
import { shapingMissing } from '../shaping.js';
import { estimateBlocksReady } from '../estimate.js';
import { githubPrFactsUsable, prUrlKey } from '../sync.js';
import { holdingOf, holding, type QuestionFactsCache } from '../questions/state.js';
import { planningApprovalFacts, usesLegacyPlanningBridge } from './planning-approval.js';
import { scopeChangeSeq, scopeChangeSeqs } from './scope-currency.js';
import { lastBuildBoundaries } from './last-build-close.js';
import { reviewWork, type ReviewWork, type ReviewWorkItem } from './review-work.js';

export type FactSet = Record<WorkflowFactName, boolean>;
export type PrFactSource = 'sync' | 'reported' | 'unknown';

interface ReportedPr {
  id: string;
  url: string | null;
  label: string;
  state: string | null;
  attributed: boolean;
  created_at: string;
}
interface ObservedPr {
  repo: string;
  number: number;
  state: string;
  kind: 'primary' | 'related';
  updated_at: string;
  merged_sha: string | null;
  merged_at: string | null;
  base_branch: string | null;
  default_branch: string | null;
  project_repo: number;
}
export interface PrInputs {
  pr_observations: string;
  reported_prs: string;
}
export interface WorkflowPrFacts {
  open: boolean;
  merged: boolean;
  openIdentity?: string;
  source: PrFactSource;
  overlapOpen: boolean;
  overlapMergedAt: string | null;
  overlapDoneMerge: boolean;
}

// Run-bound reports can prove a merge. Unattributed explicit links also count
// for the open guard, without gaining authority to prove delivery.
// Row order breaks timestamp ties because reports may arrive in the same millisecond.
const PR_INPUT_COLUMNS = `
  (SELECT json_group_array(json_object('state', p.state, 'repo', p.repo,
     'number', p.number, 'kind', l.kind, 'updated_at', p.updated_at,
     'merged_sha', p.merged_sha, 'merged_at', p.merged_at,
     'base_branch', p.base_branch, 'default_branch', p.default_branch,
     'project_repo', EXISTS (SELECT 1 FROM project_git g
       WHERE g.project_key = i.project_key AND lower(g.github_repo) = lower(p.repo))))
   FROM github_pr_links l JOIN github_prs p ON p.id = l.pr_id
   WHERE l.item_id = i.id) AS pr_observations,
  (SELECT json_group_array(json_object('id', id, 'url', url, 'label', label,
     'state', state, 'attributed', attributed, 'created_at', created_at) ORDER BY created_at DESC, ordinal DESC)
   FROM (
     SELECT a.id, a.url, a.label, lower(a.state) AS state, a.created_at, a.rowid AS ordinal, 1 AS attributed
     FROM artifacts a INDEXED BY artifacts_reported_pr
     JOIN runs r ON r.id = a.run_id AND r.item_id = i.id
     WHERE a.item_id = i.id AND a.kind = 'pr' AND a.run_id IS NOT NULL
     UNION ALL
     SELECT a.id, a.url, a.label, lower(a.state), a.created_at, a.rowid, 0
     FROM artifacts a INDEXED BY artifacts_item
     WHERE a.item_id = i.id AND a.kind = 'pr' AND a.run_id IS NULL
   )) AS reported_prs`;

function reportedPrIdentity(pr: ReportedPr): { url?: string; number?: number } {
  if (!pr.url) {
    const number = pr.label.match(/#(\d+)\b/)?.[1];
    return number ? { number: Number(number) } : {};
  }
  const github = pr.url.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)(?:[/?#]|$)/i);
  return github
    ? { url: prUrlKey(github[1]!, Number(github[2])), number: Number(github[2]) }
    : { url: pr.url };
}

function prIdentities(inputs: PrInputs) {
  const reports = (JSON.parse(inputs.reported_prs) as ReportedPr[]).map((report) => ({
    ...report,
    ...reportedPrIdentity(report),
  }));
  const observations = JSON.parse(inputs.pr_observations) as ObservedPr[];
  const urlsByNumber = new Map<number, Set<string>>();
  for (const { url, number } of [
    ...reports,
    ...observations.map((pr) => ({ url: prUrlKey(pr.repo, pr.number), number: pr.number })),
  ]) {
    if (!url || number === undefined) continue;
    const urls = urlsByNumber.get(number) ?? new Set<string>();
    urls.add(url);
    urlsByNumber.set(number, urls);
  }

  return { reports, observations, urlsByNumber };
}

function resolvePrFacts(
  db: Db,
  now: string,
  inputs: PrInputs,
  freshRepos = new Map<string, boolean>(),
): WorkflowPrFacts {
  const { reports, observations, urlsByNumber } = prIdentities(inputs);
  type PrState = { state: string; identity?: string; mergeEvidence: boolean; synced: boolean };
  const latest = new Map<string, PrState>();
  const latestReport = new Map<string, { state: string; created_at: string }>();
  const explicitLinks = new Set<string>();
  for (const report of reports) {
    const { number, url, state, id, attributed } = report;
    const urls = number === undefined ? undefined : urlsByNumber.get(number);
    const identity = url ?? (number === undefined ? undefined : `#${number}`);
    const key = url ?? (urls?.size === 1 ? [...urls][0]! : (identity ?? id));
    explicitLinks.add(key);
    if (!latestReport.has(key) && state)
      latestReport.set(key, { state, created_at: report.created_at });
    if ((state === 'open' || state === 'merged' || state === 'closed') && !latest.has(key))
      latest.set(key, { state, identity, mergeEvidence: !!attributed, synced: false });
  }
  for (const pr of observations) {
    const key = prUrlKey(pr.repo, pr.number);
    if (pr.kind !== 'primary' && !explicitLinks.has(key)) continue;
    if (!freshRepos.has(pr.repo)) freshRepos.set(pr.repo, githubPrFactsUsable(db, now, pr.repo));
    if (!freshRepos.get(pr.repo)) continue;
    latest.set(key, { state: pr.state, identity: key, mergeEvidence: true, synced: true });
  }
  const prs = [...latest.values()];
  const open = prs.filter((pr) => pr.state === 'open');
  const linkedOpen = observations.some((pr) => {
    if (pr.state !== 'open') return false;
    const key = prUrlKey(pr.repo, pr.number);
    if (pr.kind !== 'primary' && !explicitLinks.has(key)) return false;
    if (!freshRepos.has(pr.repo)) freshRepos.set(pr.repo, githubPrFactsUsable(db, now, pr.repo));
    if (freshRepos.get(pr.repo)) return true;
    const report = latestReport.get(key);
    return !(
      report &&
      (report.state === 'merged' || report.state === 'closed') &&
      report.created_at > pr.updated_at
    );
  });
  const overlapMergedAt =
    observations
      .filter(
        (pr) =>
          pr.kind === 'primary' &&
          pr.state === 'merged' &&
          pr.project_repo &&
          pr.merged_sha &&
          pr.base_branch &&
          pr.base_branch === pr.default_branch &&
          freshRepos.get(pr.repo),
      )
      .map((pr) => pr.merged_at ?? pr.updated_at)
      .sort()
      .at(-1) ?? null;
  return {
    open: open.length > 0,
    merged: prs.some((pr) => pr.state === 'merged' && pr.mergeEvidence),
    openIdentity: open.find((pr) => pr.identity)?.identity,
    overlapOpen: open.length > 0 || linkedOpen,
    overlapMergedAt,
    overlapDoneMerge:
      reports.some((pr) => pr.state === 'merged') ||
      observations.some((pr) => pr.kind === 'primary' && pr.state === 'merged'),
    source:
      open.length > 0
        ? open.some((pr) => pr.synced)
          ? 'sync'
          : 'reported'
        : prs.some((pr) => pr.synced)
          ? 'sync'
          : prs.length
            ? 'reported'
            : 'unknown',
  };
}

export function workflowPrFacts(db: Db, itemId: string, now: string): WorkflowPrFacts {
  const inputs = db.sqlite
    .prepare(`SELECT ${PR_INPUT_COLUMNS} FROM items i WHERE i.id = ?`)
    .get(itemId) as PrInputs;
  return resolvePrFacts(db, now, inputs);
}

/** Use only for ordinary merged links after Done. Never substitute this for
 * overlapSequenceWaitingFor or for proof of delivery. Newest report wins per
 * PR, then sync. A null wait defers to the existing artifact/primary proof. */
export function ordinaryMerge(inputs: PrInputs) {
  const latest = new Map<string, { state: string | null; name: string; at: string }>();
  const { reports, observations, urlsByNumber } = prIdentities(inputs);
  for (const pr of reports) {
    const matches = pr.number === undefined ? undefined : urlsByNumber.get(pr.number);
    const key =
      pr.url ??
      (matches?.size === 1 ? [...matches][0] : undefined) ??
      (pr.number === undefined ? pr.label : '#' + pr.number);
    if (!latest.has(key))
      latest.set(key, { state: pr.state, name: pr.url ?? pr.label, at: pr.created_at });
  }
  for (const pr of observations) {
    const key = prUrlKey(pr.repo, pr.number);
    latest.set(key, { state: pr.state, name: key, at: pr.merged_at ?? pr.updated_at });
  }
  const prs = [...latest.values()];
  const pending =
    prs.find((p) => p.state === 'open') ??
    prs.find((p) => p.state !== 'merged' && p.state !== 'closed');
  if (pending)
    return { waiting: true, detail: 'Producer: confirm merge or closure of ' + pending.name };
  const hasMerge = prs.some((p) => p.state === 'merged');
  return {
    waiting: hasMerge ? null : false,
    settledAt: prs.reduce((last, p) => (p.at > last ? p.at : last), ''),
    detail: hasMerge ? undefined : 'cleared_no_merge',
  };
}

/** One PR read for all requested blockers. */
export function overlapPrInputsBatch(db: Db, blockerIds: readonly string[]): Map<string, PrInputs> {
  const out = new Map<string, PrInputs>();
  if (!blockerIds.length) return out;
  for (const row of db.sqlite
    .prepare(
      `SELECT i.id, ${PR_INPUT_COLUMNS} FROM items i WHERE i.id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(blockerIds)) as (PrInputs & { id: string })[])
    out.set(row.id, row);
  return out;
}

export function overlapPrFactsFromInputs(
  db: Db,
  inputs: PrInputs,
  now: string,
  freshRepos: Map<string, boolean>,
): WorkflowPrFacts {
  return resolvePrFacts(db, now, inputs, freshRepos);
}

/** An owner review Bug is already an approved finding on its epic. */
function ownerReviewBug(type: string, epicId: string | null, fromReview: string | null): boolean {
  if (type !== 'Bug' || !epicId || !fromReview) return false;
  try {
    return (JSON.parse(fromReview) as { item_id?: string }).item_id === epicId;
  } catch {
    return false;
  }
}
export interface FactOptions {
  config?: Config;
  /** The read's question facts (DKT-756): each question's are worked out once per read. */
  question_facts?: QuestionFactsCache;
  pr_source?: { value: PrFactSource };
  open_pr?: { value?: string };
  last_build_close?: { value: string | null };
  review_history?: { value: boolean };
  review_work?: { value: ReviewWork | null };
  open_build?: { value: boolean };
}

// Both readers must use the same evidence for document-only delivery.
const DOCUMENT_OUTPUT = `CASE WHEN i.type IN ('Exploration','Design')
  AND (i.type='Exploration' OR EXISTS (SELECT 1 FROM documents d WHERE d.item_id=i.id))
  THEN (SELECT coalesce(group_concat(a.text, char(10)), '') FROM acceptance_criteria a WHERE a.item_id=i.id)
  END`;

function documentOnly(criteria: string | null): boolean {
  return criteria !== null && !/\b(?:code|PRs?|pull requests?)\b/i.test(criteria);
}

/** The ending is recorded on run.ended, which already wakes the producer once per event. */
export interface TicketEnding {
  disposition: ReturnType<typeof finishDisposition>;
  problem?: 'worker_restart_exhausted' | 'unpushed_work';
  restarts: number;
  head: string | null;
  action: string;
}

/** Read the last lead ending only. Child runs and later sync events cannot replay it. */
const LEAD_EVENT = `(e.type='claim.granted' OR (e.type='run.ended' AND json_extract(e.data,'$.is_lead')=1))`;
const LAST_LEAD_EVENT = `SELECT json_extract(e.data, '$.ticket_ending')
  FROM events e WHERE e.item_id=i.id AND ${LEAD_EVENT} ORDER BY e.seq DESC LIMIT 1`;

/** A subsequent claim supersedes the Problem even if both events have the same timestamp. */
export function exhaustedRestarts(db: Db, ids: string[]) {
  if (!ids.length) return [];
  return db.sqlite
    .prepare(
      `
    SELECT latest.item_id, latest.at, json_extract(latest.data,'$.run_id') AS run_id
    FROM json_each(?) wanted JOIN events latest ON latest.seq = (
      SELECT e.seq FROM events e WHERE e.item_id = wanted.value AND ${LEAD_EVENT}
      ORDER BY e.seq DESC LIMIT 1)
    WHERE json_extract(latest.data,'$.ticket_ending.problem')='worker_restart_exhausted'
  `,
    )
    .all(JSON.stringify(ids)) as { item_id: string; at: string; run_id: string }[];
}

export function ticketEnding(db: Db, id: string): TicketEnding | null {
  const row = db.sqlite
    .prepare(`SELECT (${LAST_LEAD_EVENT}) AS ending FROM items i WHERE i.id=?`)
    .get(id) as { ending: string | null };
  return parseJson<TicketEnding>(row.ending);
}

/** Compute once while the claimed run and its evidence are still available. */
export function finishWithoutPr(
  db: Db,
  item: ItemRow,
  run: RunRow,
  now: string,
): TicketEnding | null {
  if (
    !run.is_lead ||
    item.status !== 'progress' ||
    !['Implementation', 'Bug', 'Design', 'Exploration'].includes(item.type)
  )
    return null;
  const facts = computeFacts(db, item.id, now);
  if (facts.pr_open || facts.pr_merged || facts.open_current_packet) return null;

  const work = workspaceFacts(db, [run], new Map());
  const unpushed = work.merged.dirty === true || (work.unpushed_commits ?? 0) > 0;
  const head = work.merged.pushed_sha ?? null;
  const previous = db.sqlite
    .prepare(
      `SELECT json_extract(data,'$.ticket_ending') AS ending
    FROM events WHERE item_id=? AND type='run.ended' AND json_extract(data,'$.is_lead')=1
    ORDER BY seq DESC LIMIT 1`,
    )
    .get(item.id) as { ending: string | null } | undefined;
  const prior = parseJson<TicketEnding>(previous?.ending);
  const restarts =
    prior && prior.disposition === 'back_to_ready' && prior.head === head ? prior.restarts + 1 : 0;

  const question = facts.owner_question_open
    ? holding({ db, now }, item.id)[0]?.question
    : undefined;
  const dependency = facts.blocker_open
    ? new BlockIndex(db, item.id, now).state(item.id, now).blocked_by[0]
    : undefined;
  const resource = db.sqlite
    .prepare(
      'SELECT label FROM run_resources WHERE run_id=? AND released_at IS NULL ORDER BY started_at,id LIMIT 1',
    )
    .get(run.id) as { label: string } | undefined;
  const blocker = question
    ? `The producer must follow up on question ${question.id}.`
    : dependency
      ? `The producer must wait for ${dependency} to clear.`
      : resource
        ? `The producer must arrange release of ${resource.label}.`
        : null;
  const outputComplete =
    (item.type === 'Exploration' || item.type === 'Design') &&
    facts.reached_review_env &&
    facts.agent_checks_evidenced &&
    facts.no_undecided_human_review &&
    (!facts.checkpoint_named || facts.checkpoint_decided);
  const disposition = finishDisposition({
    outputComplete,
    unpushed,
    restartLimitReached: restarts >= MAX_RESTARTS,
    blocker,
  });
  const action = {
    closes: 'The recorded output completes the ticket.',
    problem: unpushed
      ? 'The producer must recover and push the remaining work.'
      : 'The restart limit was reached. The producer must review the stalled work.',
    waits: blocker,
    back_to_ready: 'The producer can assign another worker.',
  }[disposition];
  if (!action) throw new Error('A waiting ticket needs a recorded blocker.');
  return {
    disposition,
    restarts,
    head,
    action,
    ...(disposition === 'problem'
      ? { problem: unpushed ? 'unpushed_work' : 'worker_restart_exhausted' }
      : {}),
  };
}

/** Dropping the Progress fact lets the normal Ready and dependency rules decide. */
function applyEnding(facts: FactSet, ending: TicketEnding | null, standalone: boolean): number {
  if (!ending || facts.lead_active || !facts.work_in_progress || facts.pr_open || facts.pr_merged)
    return 0;
  if (ending.disposition === 'problem') return 1;
  if (
    ending.disposition === 'back_to_ready' ||
    (ending.disposition === 'waits' && facts.blocker_open)
  ) {
    facts.work_in_progress = false;
    if (standalone) facts.standalone_ready = true;
  }
  return 0;
}

export interface TicketFactSnapshot {
  item: Pick<ItemRow, 'id' | 'type' | 'status' | 'epic_id' | 'project_key'>;
  facts: FactSet;
  /** Detail for next actions, never new gate facts. */
  parent_unclaimed?: boolean;
  checks?: Pick<RegressionCheck, 'state' | 'text' | 'evidence'>[];
  pr_fact_source: PrFactSource;
  open_pr?: string;
  owner_waits: number;
  unplaced_review_count: number;
  first_declared_review: { id: string; text: string } | null;
  problems: number;
  blocker_id?: string;
  blocker_snapshot?: TicketFactSnapshot;
  parked_owner?: WorkflowState['next_owner'];
}

interface ScopeResult {
  result: string;
  note_event_seq: number;
  owner_choice: string | null;
  withdrawn: number;
}

// The question belongs to the epic. An explicit withdrawal or owner dismissal
// releases the owner wait only for results covered by that question.
const SCOPE_RESULT_SQL = `s.result, s.note_event_seq, s.owner_choice,
  CASE WHEN s.result = 'fail' AND s.owner_choice IS NULL THEN EXISTS (
    SELECT 1 FROM questions q
    WHERE q.item_id = (SELECT epic_id FROM items WHERE id = s.item_id)
      AND q.withdrawn_at IS NOT NULL AND q.withdrawn_by != 'Docket'
      AND q.answered_at IS NULL
      AND CASE WHEN json_valid(q.form) THEN json_extract(q.form, '$.scope_decision.ticket_id') END = s.item_id
      AND CASE WHEN json_valid(q.form) THEN json_extract(q.form, '$.scope_decision.withdrawn_through_seq') END >= s.note_event_seq
  ) ELSE 0 END AS withdrawn`;

function currentScopeFailure(scope: ScopeResult | undefined, lastScopeChange: number): boolean {
  return (
    scope?.result === 'fail' &&
    !scope.owner_choice &&
    !scope.withdrawn &&
    scope.note_event_seq > lastScopeChange
  );
}

/** Batch all ticket inputs for one visible page; the shared definition still
 * evaluates each resulting fact set. One extra batch covers outside blockers. */
export function pageTicketFacts(
  db: Db,
  ids: readonly string[],
  includeRelated = true,
  reviewEnvs = new Map<string, string>(),
  now = new Date().toISOString(),
  questionFacts?: QuestionFactsCache,
): Map<string, TicketFactSnapshot> {
  const out = new Map<string, TicketFactSnapshot>();
  if (ids.length === 0) return out;
  const rows = db.sqlite
    .prepare(
      `
    SELECT i.id, i.type, i.status, i.epic_id, i.project_key, i.outcome_md, i.regression_gate,
      ${DOCUMENT_OUTPUT} AS document_output,
      CASE WHEN i.status='progress' THEN (${LAST_LEAD_EVENT}) END AS ending,
      i.estimate, i.estimate_gate,
      i.shared_none_at, i.archived_at, i.status_pin,
      i.midflight_reason, i.from_review, i.known_gaps,
      s.last_join_at, s.last_join_epic_id, s.last_shape_change_seq,
      EXISTS (SELECT 1 FROM acceptance_criteria a WHERE a.item_id = i.id) AS has_acceptance,
      EXISTS (SELECT 1 FROM item_shared_changes c WHERE c.item_id = i.id) AS has_shared,
      EXISTS (SELECT 1 FROM commits c WHERE c.item_id = i.id) AS has_commit,
      EXISTS (SELECT 1 FROM artifacts a WHERE a.item_id = i.id AND a.kind = 'pr')
      OR EXISTS (SELECT 1 FROM github_pr_links l WHERE l.item_id = i.id AND l.kind = 'primary') AS has_pr_link,
      (SELECT r.state FROM runs r WHERE r.item_id = i.id AND r.is_lead = 1 AND r.state IN ${OPEN_STORED_SQL} LIMIT 1) AS lead_state,
      (SELECT r.waiting_on FROM runs r WHERE r.item_id = i.id AND r.is_lead = 1 AND r.state IN ${OPEN_STORED_SQL} LIMIT 1) AS lead_waiting_on,
      NOT EXISTS (SELECT 1 FROM runs r WHERE r.item_id = i.epic_id AND r.is_lead = 1 AND r.state IN ${OPEN_STORED_SQL}) AS parent_unclaimed,
      EXISTS (SELECT 1 FROM links l WHERE l.to_id = i.id AND l.type = 'blocks') AS has_link,
      EXISTS (SELECT 1 FROM part_overlaps o WHERE o.state = 'sequenced' AND o.link_id IS NULL
        AND json_extract(o.evidence, '$.internal_wait') = 1
        AND (o.item_a = i.id OR o.item_b = i.id)) AS has_internal_wait,
      ${PR_INPUT_COLUMNS},
      EXISTS (SELECT 1 FROM hr_items h WHERE h.item_id = i.id) AS has_hr,
      EXISTS (SELECT 1 FROM agent_checks c WHERE c.item_id = i.id) AS has_checks,
      (SELECT json_object('state', c.state, 'text', c.text, 'evidence', c.evidence)
        FROM agent_checks c WHERE c.item_id = i.id AND lower(c.text) NOT LIKE 'production smoke%'
        ORDER BY c.state IN ('pass', 'skipped'), coalesce(trim(c.evidence), '') <> '', c.position, c.id
        LIMIT 1) AS first_check,
      EXISTS (SELECT 1 FROM agent_checks c WHERE c.item_id = i.id
        AND c.state = 'pass' AND c.evidence IS NOT NULL AND trim(c.evidence) <> '')
      AND NOT EXISTS (SELECT 1 FROM agent_checks c WHERE c.item_id = i.id
        AND (c.state NOT IN ('pass', 'skipped') OR c.evidence IS NULL OR trim(c.evidence) = '')) AS checks_evidenced,
      NOT EXISTS (SELECT 1 FROM hr_items h WHERE h.item_id = i.id
        AND (h.state IN ('declared', 'ready') OR
          (i.status != 'done' AND h.state = 'deferred' AND h.follow_up_item_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id))))
        AS no_undecided_review,
      (SELECT count(*) FROM hr_items h WHERE h.item_id = i.id AND h.state = 'deferred'
        AND h.follow_up_item_id IS NULL AND NOT EXISTS
          (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id))
        AS unplaced_review_count,
      (SELECT json_object('id', h.id, 'text', h.text) FROM hr_items h
        WHERE h.item_id = i.id AND h.state = 'declared'
        ORDER BY h.position, h.id LIMIT 1) AS first_declared_review
    FROM items i
    LEFT JOIN workflow_event_summary s ON s.item_id = i.id
    WHERE i.id IN (SELECT value FROM json_each(?)) AND i.type NOT IN ('Epic', 'Release')
  `,
    )
    .all(JSON.stringify(ids)) as (TicketFactSnapshot['item'] & {
    outcome_md: string;
    shared_none_at: string | null;
    archived_at: string | null;
    status_pin: string | null;
    last_join_at: string | null;
    last_join_epic_id: string | null;
    last_shape_change_seq: number | null;
    midflight_reason: string | null;
    from_review: string | null;
    known_gaps: string | null;
    regression_gate: number;
    estimate: string | null;
    estimate_gate: number;
    has_acceptance: number;
    has_shared: number;
    document_output: string | null;
    ending: string | null;
    has_commit: number;
    has_pr_link: number;
    lead_state: string | null;
    lead_waiting_on: string | null;
    has_link: number;
    has_internal_wait: number;
    pr_observations: string;
    reported_prs: string;
    has_hr: number;
    has_checks: number;
    first_check: string | null;
    parent_unclaimed: number;
    checks_evidenced: number;
    no_undecided_review: number;
    unplaced_review_count: number;
    first_declared_review: string | null;
  })[];
  const bugChecks = new Map<string, RegressionCheck[]>();
  const gatedBugs = rows
    .filter((row) => row.type === 'Bug' && row.regression_gate)
    .map((row) => row.id);
  for (const check of (gatedBugs.length
    ? db.sqlite
        .prepare(
          `SELECT c.item_id, c.text, c.state, c.evidence,
            EXISTS (SELECT 1 FROM acceptance_criteria a WHERE a.item_id = c.item_id
              AND trim(a.text) = trim(c.text)) AS declared
            FROM agent_checks c
      WHERE item_id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(gatedBugs))
    : []) as {
    item_id: string;
    text: string;
    state: 'todo' | 'pass' | 'fail' | 'skipped';
    evidence: string | null;
    declared: number;
  }[]) {
    const checks = bugChecks.get(check.item_id) ?? [];
    checks.push(check);
    bugChecks.set(check.item_id, checks);
  }
  const epics = [...new Set(rows.map((r) => r.epic_id).filter((id): id is string => !!id))];
  const starts = new Map<string, string>();
  const pageReviewEnv = (project: string) => {
    let value = reviewEnvs.get(project);
    if (value === undefined) {
      value = reviewEnvFor(db, project);
      reviewEnvs.set(project, value);
    }
    return value;
  };
  const observedDeploys = new Map<string, Set<string>>();
  if (rows.some((row) => pageReviewEnv(row.project_key) !== 'merge')) {
    for (const row of db.sqlite
      .prepare(
        `SELECT item_id, label FROM artifacts WHERE kind = 'deploy' AND provenance = 'observed'
         AND state = 'success' AND item_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids)) as { item_id: string; label: string }[]) {
      const environments = observedDeploys.get(row.item_id) ?? new Set<string>();
      environments.add(row.label);
      observedDeploys.set(row.item_id, environments);
    }
  }
  const buildOpen = new Map<string, boolean>();
  if (epics.length > 0) {
    const startRows = db.sqlite
      .prepare(
        `
      SELECT ep.id, ep.status, ep.archived_at, coalesce(es.first_progress_at, ep.created_at) AS epic_at,
        EXISTS (SELECT 1 FROM items finding WHERE finding.epic_id = ep.id AND finding.type = 'Bug'
          AND finding.archived_at IS NULL AND finding.status NOT IN ('done', 'canceled')) AS open_bug,
        (SELECT min(ts.first_progress_at) FROM items t
         JOIN workflow_event_summary ts ON ts.item_id = t.id WHERE t.epic_id = ep.id) AS ticket_at
      FROM items ep LEFT JOIN workflow_event_summary es ON es.item_id = ep.id
      WHERE ep.id IN (SELECT value FROM json_each(?))
    `,
      )
      .all(JSON.stringify(epics)) as {
      id: string;
      status: string;
      archived_at: string | null;
      epic_at: string;
      ticket_at: string | null;
      open_bug: number;
    }[];
    for (const row of startRows) {
      buildOpen.set(
        row.id,
        row.status === 'ready' ||
          row.status === 'progress' ||
          (row.status === 'review' && !!row.open_bug),
      );
      if (['progress', 'review'].includes(row.status) && row.archived_at === null && row.ticket_at)
        starts.set(row.id, row.ticket_at > row.epic_at ? row.ticket_at : row.epic_at);
    }
  }
  const blockerByItem = new Map<string, string>();
  const links = (
    rows.some((row) => row.has_link)
      ? db.sqlite
          .prepare(
            `SELECT l.id, l.to_id, l.from_id, l.satisfied_when, target.status AS target_status,
          blocker.status AS blocker_status, project.default_satisfied_when AS default_rule,
          EXISTS (SELECT 1 FROM part_overlaps o
            WHERE o.state = 'sequenced' AND o.link_id = l.id) AS overlap_sequence,
          EXISTS (SELECT 1 FROM artifacts a WHERE a.item_id = l.from_id AND a.kind = 'pr' AND lower(a.state) = 'merged') AS artifact_merged,
          EXISTS (SELECT 1 FROM github_pr_links pl JOIN github_prs pr ON pr.id = pl.pr_id
            WHERE pl.item_id = l.from_id AND pl.kind = 'primary' AND pr.state = 'merged') AS github_merged,
          (SELECT count(*) FROM hr_items h WHERE h.item_id = l.from_id) AS review_total,
          (SELECT count(*) FROM hr_items h WHERE h.item_id = l.from_id AND h.state = 'approved') AS review_approved
         FROM links l INDEXED BY links_to
         JOIN items target ON target.id = l.to_id
         LEFT JOIN items blocker ON blocker.id = l.from_id
         LEFT JOIN projects project ON project.key = target.project_key
         WHERE l.type = 'blocks' AND l.to_id IN (SELECT value FROM json_each(?))
         ORDER BY l.to_id, l.from_id, l.id`,
          )
          .all(JSON.stringify(ids))
      : []
  ) as {
    id: string;
    to_id: string;
    from_id: string;
    satisfied_when: string | null;
    target_status: string;
    blocker_status: string | null;
    default_rule: string | null;
    overlap_sequence: number;
    artifact_merged: number;
    github_merged: number;
    review_total: number;
    review_approved: number;
  }[];
  // Cross-project overlaps without a legal link still impose an internal
  // sequence. Keep page facts aligned with the scoped BlockIndex path.
  const openTargets = new Set(
    rows
      .filter((row) => (OPEN_STATUSES as readonly string[]).includes(row.status))
      .map((row) => row.id),
  );
  const internalWaits = (
    rows.some((row) => row.has_internal_wait)
      ? db.sqlite
          .prepare(
            `SELECT o.claimed_first AS from_id,
         CASE WHEN o.claimed_first = o.item_a THEN o.item_b ELSE o.item_a END AS to_id,
         blocker.status AS blocker_status
       FROM part_overlaps o JOIN items blocker ON blocker.id = o.claimed_first
       WHERE o.state = 'sequenced' AND o.link_id IS NULL
         AND json_extract(o.evidence, '$.internal_wait') = 1
         AND (o.item_a IN (SELECT value FROM json_each(?))
           OR o.item_b IN (SELECT value FROM json_each(?)))`,
          )
          .all(JSON.stringify(ids), JSON.stringify(ids))
      : []
  ) as {
    from_id: string;
    to_id: string;
    blocker_status: ItemRow['status'];
  }[];
  const overlapIds = [
    ...new Set([
      ...links.filter((link) => link.overlap_sequence).map((link) => link.from_id),
      ...internalWaits.map((wait) => wait.from_id),
    ]),
  ];
  const ordinaryIds = new Set(
    links
      .filter(
        (l) =>
          !l.overlap_sequence &&
          l.blocker_status === 'done' &&
          (l.satisfied_when ?? l.default_rule) === 'merged',
      )
      .map((l) => l.from_id),
  );
  const overlapInputs = overlapPrInputsBatch(db, [...overlapIds, ...ordinaryIds]);
  const ordinary = new Map(
    [...ordinaryIds].map((id) => [id, ordinaryMerge(overlapInputs.get(id)!)]),
  );
  const overlapFreshRepos = new Map<string, boolean>();
  const overlapFacts = new Map<string, WorkflowPrFacts>();
  for (const id of overlapIds)
    overlapFacts.set(
      id,
      overlapPrFactsFromInputs(db, overlapInputs.get(id)!, now, overlapFreshRepos),
    );
  for (const link of links) {
    if (!(OPEN_STATUSES as readonly string[]).includes(link.target_status)) continue;
    const rule = link.satisfied_when ?? link.default_rule ?? 'done';
    const unresolved =
      rule === 'merged' && link.overlap_sequence
        ? overlapSequenceWaitingFor(
            link.blocker_status as ItemRow['status'],
            overlapFacts.get(link.from_id),
          ) !== null
        : link.blocker_status !== 'done' ||
          (rule === 'merged' &&
            (ordinary.get(link.from_id)?.waiting ??
              (!link.artifact_merged && !link.github_merged))) ||
          (rule === 'verified' &&
            (link.review_total === 0 || link.review_approved < link.review_total));
    if (unresolved && !blockerByItem.has(link.to_id)) blockerByItem.set(link.to_id, link.from_id);
  }
  for (const wait of internalWaits) {
    if (!openTargets.has(wait.to_id) || blockerByItem.has(wait.to_id)) continue;
    if (overlapSequenceWaitingFor(wait.blocker_status, overlapFacts.get(wait.from_id)) !== null)
      blockerByItem.set(wait.to_id, wait.from_id);
  }
  const latestPackets = new Map<string, { id: string; state: 'open' | 'decided' | 'withdrawn' }>();
  const scopeResults = new Map<string, ScopeResult>();
  for (const result of db.sqlite
    .prepare(
      `SELECT s.item_id, ${SCOPE_RESULT_SQL} FROM json_each(?) wanted
       JOIN scope_results s ON s.id = (
         SELECT latest.id FROM scope_results latest INDEXED BY scope_results_item_seq
         WHERE latest.item_id = wanted.value ORDER BY latest.note_event_seq DESC LIMIT 1)`,
    )
    .all(JSON.stringify(ids)) as (ScopeResult & { item_id: string })[])
    scopeResults.set(result.item_id, result);
  const readinessResults = new Map<string, { result: string; note_event_seq: number }>();
  for (const result of db.sqlite
    .prepare(
      `SELECT r.item_id, r.result, r.note_event_seq FROM json_each(?) wanted
       JOIN readiness_results r ON r.id = (
         SELECT latest.id FROM readiness_results latest INDEXED BY readiness_results_item
         WHERE latest.item_id = wanted.value ORDER BY latest.note_event_seq DESC LIMIT 1)`,
    )
    .all(JSON.stringify(ids)) as { item_id: string; result: string; note_event_seq: number }[])
    readinessResults.set(result.item_id, result);
  for (const packet of db.sqlite
    .prepare(
      'SELECT item_id, id, state FROM packets WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY item_id, round',
    )
    .all(JSON.stringify(ids)) as {
    item_id: string;
    id: string;
    state: 'open' | 'decided' | 'withdrawn';
  }[])
    latestPackets.set(packet.item_id, packet);
  const packetIds = [...latestPackets.values()].map((packet) => packet.id);
  const decisionKinds = new Map<string, { kind: 'approve' | 'changes' | 'defer' }[]>();
  if (packetIds.length)
    for (const decision of db.sqlite
      .prepare(
        'SELECT packet_id, kind FROM review_decisions WHERE packet_id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(packetIds)) as {
      packet_id: string;
      kind: 'approve' | 'changes' | 'defer';
    }[]) {
      const kinds = decisionKinds.get(decision.packet_id) ?? [];
      kinds.push(decision);
      decisionKinds.set(decision.packet_id, kinds);
    }
  const freshRepos = new Map<string, boolean>();
  const scopedRows = rows.filter((row) => scopeResults.has(row.id));
  const scopeChanges = scopedRows.length
    ? scopeChangeSeqs(
        db,
        scopedRows.map((row) => row.id),
        scopedRows.flatMap((row) => (row.epic_id ? [row.epic_id] : [])),
      )
    : { tickets: new Map<string, number>(), designs: new Map<string, number>() };
  // DKT-654: the questions that hold each ticket, by the questions' own rule.
  const holds = holdingOf(
    { db, now, questionFacts },
    rows.map((row) => row.id),
  );
  for (const row of rows) {
    const facts = Object.fromEntries(WORKFLOW_FACT_NAMES.map((name) => [name, false])) as FactSet;
    facts.item_canceled = row.status === 'canceled';
    facts.item_done = row.status === 'done';
    facts.owner_pin = row.status_pin !== null;
    facts.lead_active = row.lead_state !== null;
    facts.work_in_progress = row.status === 'progress';
    facts.run_parked = row.lead_state === 'parked';
    facts.owner_question_open = (holds.get(row.id)?.length ?? 0) > 0;
    const blockerId = blockerByItem.get(row.id);
    facts.blocker_open = !!blockerId;
    facts.ticket_inbox = row.status === 'inbox';
    facts.standalone_ready = !row.epic_id && row.status === 'ready';
    const regressionChecks = bugChecks.get(row.id) ?? [];
    const regressionGaps = storedGaps(row.known_gaps);
    const regressionReady =
      row.type !== 'Bug' ||
      !row.regression_gate ||
      !!regressionTest(regressionChecks) ||
      acceptedNoTestGap(regressionGaps);
    const regressionDone =
      row.type !== 'Bug' ||
      !row.regression_gate ||
      regressionComplete(regressionChecks, regressionGaps);
    facts.ticket_shaped =
      !!row.outcome_md.trim() &&
      !!row.has_acceptance &&
      (row.type === 'Exploration' || !!row.shared_none_at || !!row.has_shared) &&
      regressionReady;
    facts.known_gaps_cleared =
      ['ready', 'progress', 'review', 'done'].includes(row.status) ||
      gapsCleared(storedGaps(row.known_gaps));
    facts.epic_build_open = !!row.epic_id && (buildOpen.get(row.epic_id) ?? false);
    const pr = resolvePrFacts(db, now, row, freshRepos);
    facts.pr_open = !facts.item_done && pr.open;
    facts.pr_merged = !facts.pr_open && pr.merged;
    const reviewEnv = pageReviewEnv(row.project_key);
    facts.reached_review_env =
      (documentOnly(row.document_output) && !row.has_commit && !row.has_pr_link) ||
      (facts.pr_merged &&
        (reviewEnv === 'merge' || observedDeploys.get(row.id)?.has(reviewEnv) === true));
    facts.bug_regression_incomplete = !regressionDone;
    facts.estimate_missing = estimateBlocksReady(row);
    facts.agent_checks_evidenced =
      (!!row.checks_evidenced ||
        (row.type === 'Bug' &&
          !!row.regression_gate &&
          acceptedNoTestGap(regressionGaps) &&
          !row.has_checks)) &&
      regressionDone;
    facts.no_undecided_human_review = !!row.no_undecided_review;
    facts.checkpoint_named = !!row.has_hr;
    const packet = latestPackets.get(row.id);
    facts.open_current_packet = packet?.state === 'open';
    const checkpointOutcome = packet
      ? roundOutcome(packet.state, decisionKinds.get(packet.id) ?? [])
      : null;
    facts.checkpoint_decided =
      !!packet &&
      !!facts.no_undecided_human_review &&
      (checkpointOutcome === 'approved' || checkpointOutcome === 'closed_with_deferred');
    const since = row.epic_id ? starts.get(row.epic_id) : undefined;
    facts.added_mid_flight =
      !!since &&
      row.archived_at === null &&
      row.status !== 'canceled' &&
      row.last_join_epic_id === row.epic_id &&
      !!row.last_join_at &&
      row.last_join_at > since;
    const shaped = facts.ticket_shaped;
    if (facts.added_mid_flight && !row.midflight_reason) facts.ticket_shaped = false;
    const needsReadiness =
      row.type === 'Design' ||
      row.type === 'Exploration' ||
      (row.type !== 'Bug' && !!row.from_review);
    const readiness = readinessResults.get(row.id);
    facts.readiness_recorded = !!readiness;
    const readinessCurrent =
      !needsReadiness ||
      !!(
        readiness?.result === 'pass' && readiness.note_event_seq > (row.last_shape_change_seq ?? 0)
      );
    facts.readiness_current = readinessCurrent;
    const scope = scopeResults.get(row.id);
    const lastScopeChange = Math.max(
      scopeChanges.tickets.get(row.id) ?? 0,
      scopeChanges.designs.get(row.epic_id ?? '') ?? 0,
    );
    const reviewBug = ownerReviewBug(row.type, row.epic_id, row.from_review);
    facts.scope_passed =
      reviewBug ||
      (facts.added_mid_flight &&
        !!row.midflight_reason &&
        shaped &&
        (row.type === 'Bug' ||
          !!(
            (scope?.result === 'pass' || scope?.owner_choice === 'add') &&
            scope.note_event_seq > lastScopeChange
          )));
    facts.scope_failed = facts.added_mid_flight && currentScopeFailure(scope, lastScopeChange);
    facts.owner_scope_answered = !!scope?.owner_choice;
    out.set(row.id, {
      item: {
        id: row.id,
        type: row.type,
        status: row.status,
        epic_id: row.epic_id,
        project_key: row.project_key,
      },
      facts,
      parent_unclaimed: !!row.epic_id && !!row.parent_unclaimed,
      // The highest priority check suffices for next_action; keep page reads bounded.
      checks:
        row.first_check && facts.pr_merged && !facts.agent_checks_evidenced
          ? [JSON.parse(row.first_check) as Pick<RegressionCheck, 'state' | 'text' | 'evidence'>]
          : [],
      pr_fact_source: pr.source,
      open_pr: pr.openIdentity,
      owner_waits: holds.get(row.id)?.length ?? 0,
      unplaced_review_count: row.unplaced_review_count,
      first_declared_review: row.first_declared_review
        ? (JSON.parse(row.first_declared_review) as { id: string; text: string })
        : null,
      problems: applyEnding(facts, parseJson<TicketEnding>(row.ending), !row.epic_id),
      ...(blockerId ? { blocker_id: blockerId } : {}),
      ...(row.lead_state === 'parked'
        ? {
            parked_owner: (() => {
              let waiting: { person?: boolean; orchestrator?: boolean } | null = null;
              try {
                waiting = row.lead_waiting_on ? JSON.parse(row.lead_waiting_on) : null;
              } catch {
                // Old malformed park data leaves the implementer as the actor.
              }
              return waiting?.person
                ? 'owner'
                : waiting?.orchestrator
                  ? 'coordinator'
                  : 'implementer';
            })(),
          }
        : {}),
    });
  }
  if (includeRelated) {
    const outside = [...new Set(blockerByItem.values())].filter((id) => !out.has(id));
    const related = pageTicketFacts(db, outside, false, reviewEnvs, now);
    for (const snapshot of out.values())
      if (snapshot.blocker_id)
        snapshot.blocker_snapshot =
          out.get(snapshot.blocker_id) ?? related.get(snapshot.blocker_id);
  }
  return out;
}

/** The owner's Workflow switch selects merge or a named, observed environment. */
export function reviewEnvFor(db: Db, project: string): string {
  const row = db.sqlite
    .prepare(
      'SELECT content_md FROM project_workflows WHERE project_key = ? ORDER BY version_no DESC LIMIT 1',
    )
    .get(project) as { content_md: string } | undefined;
  return parseSwitches(row?.content_md ?? null).review_env.value;
}

/** Indexed, per-item inputs for the workflow definition. */
export function computeFacts(db: Db, itemId: string, now: string, opts: FactOptions = {}): FactSet {
  const item = requireItem(db, itemId);
  const facts = Object.fromEntries(WORKFLOW_FACT_NAMES.map((name) => [name, false])) as FactSet;
  facts.item_canceled = item.status === 'canceled';
  facts.item_done = item.status === 'done';
  facts.owner_pin = !!item.status_pin;
  const lead = activeLead(db, itemId);
  facts.lead_active = !!lead;
  facts.work_in_progress = item.status === 'progress';
  facts.run_parked = lead?.state === 'parked';
  // DKT-654: only a question that holds this item, by the questions' own rule.
  const questions = { db, now, questionFacts: opts.question_facts };
  facts.owner_question_open = holding(questions, itemId).length > 0;
  if (item.type === 'Release') {
    const parent = item.epic_id ? computeFacts(db, item.epic_id, now, opts) : null;
    facts.legacy_release_ticket = true;
    facts.blocker_open = new BlockIndex(db, itemId, now).state(itemId, now).blocked;
    facts.release_ticket_progress = item.status === 'progress';
    facts.release_ticket_review = item.status === 'review';
    if (parent) {
      facts.postmortem_recorded = parent.postmortem_recorded;
      facts.resources_cleared = parent.resources_cleared;
      facts.open_bugs_none = parent.open_bugs_none;
      facts.midflight_reasons_set = parent.midflight_reasons_set;
    }
    return facts;
  }
  if (item.type !== 'Epic') {
    facts.blocker_open = new BlockIndex(db, itemId, now).state(itemId, now).blocked;
    facts.ticket_inbox = item.status === 'inbox';
    facts.standalone_ready = !item.epic_id && item.status === 'ready';
    const regression = bugRegressionOf(db, itemId);
    facts.ticket_shaped = shapingMissing(db, itemId).length === 0 && regression.ready;
    facts.known_gaps_cleared =
      ['ready', 'progress', 'review', 'done'].includes(item.status) ||
      gapsCleared(gapsOf(db, itemId));
    const join = db.sqlite
      .prepare(
        'SELECT last_join_at, last_join_epic_id FROM workflow_event_summary WHERE item_id = ?',
      )
      .get(itemId) as { last_join_at: string | null; last_join_epic_id: string | null } | undefined;
    const since = item.epic_id ? epicStartedAt(db, item.epic_id) : null;
    facts.added_mid_flight =
      !!since &&
      item.archived_at === null &&
      item.status !== 'canceled' &&
      join?.last_join_epic_id === item.epic_id &&
      !!join.last_join_at &&
      join.last_join_at > since;
    const reason = (item as ItemRow & { midflight_reason?: string | null }).midflight_reason;
    const shaped = facts.ticket_shaped;
    if (facts.added_mid_flight && !reason) facts.ticket_shaped = false;
    const scope = db.sqlite
      .prepare(
        `SELECT ${SCOPE_RESULT_SQL} FROM scope_results s WHERE s.item_id = ? ORDER BY s.note_event_seq DESC LIMIT 1`,
      )
      .get(itemId) as ScopeResult | undefined;
    const shape = db.sqlite
      .prepare('SELECT last_shape_change_seq AS seq FROM workflow_event_summary WHERE item_id = ?')
      .get(itemId) as { seq: number } | undefined;
    const needsReadiness =
      item.type === 'Design' ||
      item.type === 'Exploration' ||
      (item.type !== 'Bug' && !!(item as ItemRow & { from_review?: string | null }).from_review);
    const readiness = needsReadiness
      ? (db.sqlite
          .prepare(
            'SELECT result, note_event_seq FROM readiness_results WHERE item_id = ? ORDER BY note_event_seq DESC LIMIT 1',
          )
          .get(itemId) as { result: string; note_event_seq: number } | undefined)
      : null;
    facts.readiness_recorded = !!readiness;
    const readinessCurrent =
      !needsReadiness ||
      !!(readiness?.result === 'pass' && readiness.note_event_seq > (shape?.seq ?? 0));
    facts.readiness_current = readinessCurrent;
    const lastScopeChange = scope ? scopeChangeSeq(db, itemId, item.epic_id) : 0;
    const reviewBug = ownerReviewBug(
      item.type,
      item.epic_id,
      (item as ItemRow & { from_review?: string | null }).from_review ?? null,
    );
    facts.scope_passed =
      reviewBug ||
      (facts.added_mid_flight &&
        !!reason &&
        shaped &&
        (item.type === 'Bug' ||
          !!(
            (scope?.result === 'pass' || scope?.owner_choice === 'add') &&
            scope.note_event_seq > lastScopeChange
          )));
    facts.scope_failed = facts.added_mid_flight && currentScopeFailure(scope, lastScopeChange);
    facts.owner_scope_answered = !!scope?.owner_choice;
    const pr = workflowPrFacts(db, itemId, now);
    if (opts.pr_source) opts.pr_source.value = pr.source;
    if (opts.open_pr) opts.open_pr.value = pr.openIdentity;
    facts.pr_open = !facts.item_done && pr.open;
    facts.pr_merged = !facts.pr_open && pr.merged;
    const reviewEnv = reviewEnvFor(db, item.project_key);
    const noCodeChange =
      (item.type === 'Exploration' || item.type === 'Design') &&
      documentOnly(
        (
          db.sqlite
            .prepare(`SELECT ${DOCUMENT_OUTPUT} AS criteria FROM items i WHERE i.id=?`)
            .get(itemId) as { criteria: string | null }
        ).criteria,
      ) &&
      !db.sqlite.prepare('SELECT 1 FROM commits WHERE item_id = ? LIMIT 1').get(itemId) &&
      !db.sqlite
        .prepare("SELECT 1 FROM artifacts WHERE item_id = ? AND kind = 'pr' LIMIT 1")
        .get(itemId) &&
      !db.sqlite
        .prepare("SELECT 1 FROM github_pr_links WHERE item_id = ? AND kind = 'primary' LIMIT 1")
        .get(itemId);
    facts.reached_review_env =
      noCodeChange ||
      (facts.pr_merged &&
        (reviewEnv === 'merge' ||
          !!db.sqlite
            .prepare(
              `SELECT 1 FROM artifacts WHERE item_id = ? AND kind = 'deploy'
               AND provenance = 'observed' AND label = ? AND state = 'success' LIMIT 1`,
            )
            .get(itemId, reviewEnv)));
    facts.bug_regression_incomplete = !regression.done;
    facts.estimate_missing = estimateBlocksReady(item);
    facts.agent_checks_evidenced =
      !!db.sqlite
        .prepare(
          "SELECT 1 FROM agent_checks WHERE item_id = ? AND lower(text) NOT LIKE 'production smoke%' AND state = 'pass' AND evidence IS NOT NULL AND trim(evidence) <> '' LIMIT 1",
        )
        .get(itemId) &&
      !db.sqlite
        .prepare(
          "SELECT 1 FROM agent_checks WHERE item_id = ? AND lower(text) NOT LIKE 'production smoke%' AND (state NOT IN ('pass', 'skipped') OR evidence IS NULL OR trim(evidence) = '') LIMIT 1",
        )
        .get(itemId);
    if (regression.required) {
      const noChecks = !db.sqlite
        .prepare('SELECT 1 FROM agent_checks WHERE item_id = ? LIMIT 1')
        .get(itemId);
      const gap = acceptedNoTestGap(gapsOf(db, itemId));
      facts.agent_checks_evidenced =
        (facts.agent_checks_evidenced || (gap && noChecks)) && regression.done;
    }
    facts.no_undecided_human_review = !db.sqlite
      .prepare(
        `SELECT 1 FROM hr_items h WHERE h.item_id = ? AND
         (h.state IN ('declared', 'ready') OR (h.state = 'deferred' AND ? != 'done'
           AND h.follow_up_item_id IS NULL AND NOT EXISTS
             (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id))) LIMIT 1`,
      )
      .get(itemId, item.status);
    facts.checkpoint_named = !!db.sqlite
      .prepare('SELECT 1 FROM hr_items WHERE item_id = ? LIMIT 1')
      .get(itemId);
    const currentPacket = latestPacketOf(db, itemId);
    facts.open_current_packet = currentPacket?.state === 'open';
    const checkpointOutcome = currentPacket
      ? roundOutcome(currentPacket.state, decisionsOf(db, currentPacket.id))
      : null;
    facts.checkpoint_decided =
      !!facts.no_undecided_human_review &&
      (checkpointOutcome === 'approved' || checkpointOutcome === 'closed_with_deferred');
    if (item.epic_id) {
      const epic = db.sqlite
        .prepare(
          `SELECT ep.status, EXISTS (SELECT 1 FROM items finding
           WHERE finding.epic_id = ep.id AND finding.type = 'Bug' AND finding.archived_at IS NULL
             AND finding.status NOT IN ('done', 'canceled')) AS open_bug
           FROM items ep WHERE ep.id = ?`,
        )
        .get(item.epic_id) as { status: string; open_bug: number } | undefined;
      facts.epic_build_open =
        epic?.status === 'ready' ||
        epic?.status === 'progress' ||
        (epic?.status === 'review' && !!epic.open_bug);
    }
    if (!lead && facts.work_in_progress)
      applyEnding(facts, ticketEnding(db, itemId), !item.epic_id);
  } else {
    facts.grandfathered = !!db.sqlite
      .prepare('SELECT 1 FROM workflow_grandfathered WHERE epic_id = ?')
      .get(itemId);
    facts.epic_past_planning = ['ready', 'progress', 'review', 'done'].includes(item.status);
    const legacyCohort = usesLegacyPlanningBridge(db, itemId);
    facts.legacy_planning_cohort = item.status === 'planning' && legacyCohort;
    facts.planning_requested = !!planningRequestOf(item);
    facts.lead_claimed = !!db.sqlite
      .prepare('SELECT 1 FROM runs WHERE item_id = ? AND is_lead = 1 LIMIT 1')
      .get(itemId);
    const approval = planningApprovalFacts(db, itemId);
    const legacyBridge = !approval.has_rows && legacyCohort;
    facts.legacy_planning_engine =
      item.status === 'planning' &&
      legacyBridge &&
      !!opts.config?.engineWrites.includes('planning');
    const planning = planningStepsOf(
      db,
      item,
      approval,
      legacyBridge,
      !legacyBridge || facts.legacy_planning_engine,
      // A read that keeps its question facts asks at its own time; others as before.
      opts.question_facts ? questions : undefined,
    );
    if (approval.has_rows) {
      facts.owner_outcomes_confirmed = approval.owner_outcomes_confirmed;
      facts.planning_set_submitted = approval.planning_set_submitted;
      facts.planning_set_approved = approval.planning_set_approved;
      facts.approval_current = approval.approval_current;
    }
    facts.all_tickets_shaped = planning.some(
      (step) => step.key === 'ticket_breakdown' && step.state === 'done',
    );
    facts.verifier_pass_current = planning.some(
      (step) => step.key === 'verification' && step.state === 'done',
    );
    // Re-planning resets the Build boundary: claims before the latest owner
    // approval are history, even when the prior run was interrupted. A claim
    // in the same recorded clock tick as approval counts; keep an ended
    // post-approval claim as evidence that Build has started.
    const latestSetApproval = db.sqlite
      .prepare(
        `SELECT approved_at FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set
         WHERE epic_id = ? AND kind = 'set' AND approved_at IS NOT NULL
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(itemId) as { approved_at: string } | undefined;
    facts.any_build_ticket_claimed =
      item.status !== 'planning' &&
      !!db.sqlite
        .prepare(
          `SELECT 1 FROM items i INDEXED BY items_epic
           JOIN runs r INDEXED BY runs_item ON r.item_id = i.id
           WHERE i.epic_id = ? AND i.type NOT IN ('Epic', 'Release') AND r.is_lead = 1
             AND (? IN ('progress', 'review', 'done', 'canceled') OR r.state IN ('open', 'needs_input', 'parked'))
             AND r.created_at >= ?
           LIMIT 1`,
        )
        .get(itemId, item.status, latestSetApproval?.approved_at ?? '');
    const releaseWriter = !!opts.config?.engineWrites.includes('release');
    const currentPacket = latestPacketOf(db, itemId);
    // Completed Build work after the current packet changed what the owner
    // reviewed. Only epics with a human review item need a replacement round.
    facts.review_bug_closed_since_packet = reviewedBugClosedSincePacket(
      db,
      itemId,
      currentPacket,
      item.status,
    );
    const releaseBoundary = lastBuildBoundaries(db, [itemId]).get(itemId)!;
    const lastBuildAt = releaseBoundary.at;
    if (opts.last_build_close) opts.last_build_close.value = lastBuildAt;
    if (opts.review_history) opts.review_history.value = releaseBoundary.review_history;
    facts.checkpoint_named = releaseBoundary.has_hr;
    const reviewItems = !releaseBoundary.has_hr
      ? []
      : (db.sqlite
          .prepare(
            `
      SELECT h.id, h.text, h.state, h.follow_up_item_id, p.created_at AS reviewed_at,
        t.id AS transfer_id
      FROM hr_items h
      LEFT JOIN packets p ON p.item_id = h.item_id
        AND p.round = json_extract(h.last_decision, '$.round')
      LEFT JOIN review_item_transfers t ON t.source_hr_item_id = h.id
      WHERE h.item_id = ?`,
          )
          .all(itemId) as ReviewWorkItem[]);
    const work = reviewWork(reviewItems, lastBuildAt, {
      requiresBuild: true,
      packetOpen: currentPacket?.state === 'open',
      packetOutdated: facts.review_bug_closed_since_packet,
    });
    if (opts.review_work) opts.review_work.value = work;
    facts.no_undecided_human_review =
      item.status === 'done' ||
      work.items.every(
        (h) =>
          h.state !== 'declared' &&
          h.state !== 'ready' &&
          (h.state !== 'deferred' || !!h.transfer_id || !!h.follow_up_item_id),
      );
    facts.review_resolved = work.resolved;
    // A decided findings round is not a fresh review packet. A new open round
    // is required after its Build tickets finish; withdrawn rounds do not count.
    facts.release_packet_sent = releaseWriter
      ? currentPacket?.state === 'open'
      : !!db.sqlite
          .prepare("SELECT 1 FROM packets WHERE item_id = ? AND state != 'withdrawn' LIMIT 1")
          .get(itemId);
    if (currentPacket) {
      const decisions = decisionsOf(db, currentPacket.id);
      facts.owner_accepted = work.resolved && work.currentApprovals.length > 0;
      if (facts.owner_accepted) {
        const promotion = db.sqlite
          .prepare(
            `SELECT r.state FROM release_promotions r WHERE r.epic_id = ?
             ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
          )
          .get(itemId) as { state: string } | undefined;
        facts.promote_running = promotion?.state === 'running' || promotion?.state === 'promoted';
        facts.promote_failed = promotion?.state === 'failed';
        // Promotion success is a deploy receipt, never evidence of an epic check.
      }
      facts.owner_scope_findings_open =
        releaseWriter &&
        currentPacket.state === 'decided' &&
        !!db.sqlite
          .prepare(
            `SELECT 1 FROM review_decisions d JOIN items i ON i.id = d.result_ref
             WHERE d.packet_id = ? AND d.kind = 'changes' AND d."into" = 'checklist'
               AND i.epic_id = ? AND i.type = 'Implementation'
               AND i.status NOT IN ('done', 'canceled') LIMIT 1`,
          )
          .get(currentPacket.id, itemId);
      // The decided Bug round still needs a fresh packet after every finding
      // ticket is Done. Keep that history separate from the truth of open work.
      facts.owner_bug_findings_since_packet =
        releaseWriter &&
        currentPacket.state === 'decided' &&
        decisions.some((decision) => decision.kind === 'changes' && decision.into === 'bug');
      facts.owner_bug_findings_open = decisions.some((decision) => {
        if (decision.kind !== 'changes' || decision.into !== 'bug' || !decision.result_ref)
          return false;
        const finding = db.sqlite
          .prepare('SELECT status FROM items WHERE id = ?')
          .get(decision.result_ref) as { status: string } | undefined;
        return !!finding && finding.status !== 'done' && finding.status !== 'canceled';
      });
    }
    // Review Bugs are child items; their lineage survives a newer packet round.
    facts.owner_bug_findings_open ||= !!db.sqlite
      .prepare(
        `SELECT 1 FROM items WHERE epic_id = ? AND type = 'Bug'
         AND archived_at IS NULL AND status NOT IN ('done', 'canceled')
         AND json_extract(from_review, '$.item_id') = ? LIMIT 1`,
      )
      .get(itemId, itemId);
    const release = releaseDetails(db, [itemId]).get(itemId);
    if (opts.open_build) opts.open_build.value = (release?.left.length ?? 0) > 0;
    facts.legacy_release_ticket = !!releaseTicketOf(db, itemId);
    facts.open_bugs_none = release?.open_bugs.length === 0;
    facts.all_build_tickets_done =
      !!release &&
      release.left.length === 0 &&
      !!db.sqlite
        .prepare(
          "SELECT 1 FROM items WHERE epic_id = ? AND archived_at IS NULL AND type NOT IN ('Epic', 'Release') AND status = 'done' LIMIT 1",
        )
        .get(itemId);
    const postmortem = postmortemHold(db, itemId);
    facts.postmortem_recorded = postmortem === null;
    facts.midflight_reasons_set = unclassifiedOf(db, itemId).length === 0;
    const releaseHolds = releaseGates(db, opts.config, {
      id: itemId,
      epic_id: null,
      type: 'Epic',
    });
    facts.release_unsettled_none = !releaseHolds.some((gate) => gate.gate === 'unsettled');
    const checks = checkRows(db, itemId);
    // A legacy addendum is a separate owner decision. Reuse the owner view's
    // freshness, approval, proposal digest and exact evidence checks.
    if (
      currentPacket?.state === 'decided' &&
      facts.owner_accepted &&
      facts.all_build_tickets_done
    ) {
      const failed = checks.filter((c) => c.after_review === 1 && c.state === 'fail');
      if (failed.length) {
        const view = waiverView(db, currentPacket);
        facts.legacy_consent_pending =
          view.current &&
          view.checks.some(
            (c) =>
              c.source !== 'submitted' &&
              c.valid &&
              c.consent !== 'confirm' &&
              failed.some((check) => check.id === c.check_id),
          );
      }
    }
    const passEvidenceComplete = checks
      .filter((check) => !obsoleteProductionSmoke(check.text) && check.state === 'pass')
      .every((check) => !!check.evidence?.trim());
    const reviewEvidence = checks.some(
      (check) =>
        !obsoleteProductionSmoke(check.text) &&
        check.state === 'pass' &&
        !!check.evidence?.trim() &&
        lastBuildAt !== null &&
        check.pass_evidence_at !== null &&
        check.pass_evidence_at >= lastBuildAt,
    );
    facts.release_checklist_complete =
      !releaseHolds.some((gate) => gate.gate === 'checklist') &&
      passEvidenceComplete &&
      (!releaseWriter || facts.checkpoint_named || reviewEvidence);
    // Review ignores unfinished steps and checks explicitly deferred until
    // after review. Reuse the first gate evaluation and read only its checklist
    // for this narrower fact, rather than recomputing every epic release gate.
    facts.release_review_checklist_complete =
      facts.release_checklist_complete ||
      (passEvidenceComplete &&
        checks
          .filter((check) => !obsoleteProductionSmoke(check.text))
          .every(
            (check) =>
              check.state === 'pass' || check.state === 'skipped' || check.after_review === 1,
          ));
    const resources = opts.config ? remainingTicketResources(db, opts.config, itemId) : null;
    facts.resources_cleared = resources?.length === 0;
    if (item.status === 'done' || item.status === 'canceled') {
      // An absent legacy postmortem is not an outstanding action. An explicit
      // incomplete record, unreleased resource, or open audit gap still is.
      facts.terminal_cleanup_pending =
        (item.status === 'done' && !facts.grandfathered && postmortem !== null) ||
        postmortem?.set === true ||
        (resources !== null && resources.length > 0) ||
        !!db.sqlite
          .prepare(
            `SELECT 1 FROM items WHERE (id = ? OR epic_id = ?) AND known_gaps IS NOT NULL
             AND EXISTS (SELECT 1 FROM json_each(
               CASE WHEN json_valid(items.known_gaps) THEN items.known_gaps ELSE '{"gaps":[]}' END,
               '$.gaps')
               WHERE CASE WHEN json_valid(value) THEN json_extract(value, '$.settled') ELSE NULL END IS NULL)
             LIMIT 1`,
          )
          .get(itemId, itemId);
    }
  }
  return facts;
}

/** Human-readable provenance for a computed fact, when the source has one. */
export function factEvidence(
  db: Db,
  itemId: string,
  fact: FactName,
  opts: FactOptions = {},
): string | null {
  if (fact === 'resources_cleared' && !opts.config)
    return 'Resource gate not evaluated: config was not supplied.';
  if (
    [
      'owner_outcomes_confirmed',
      'planning_set_submitted',
      'planning_set_approved',
      'approval_current',
    ].includes(fact)
  ) {
    const item = requireItem(db, itemId);
    if (item.type === 'Epic') {
      const approval = planningApprovalFacts(db, itemId);
      if (approval.has_rows)
        return approval.documents.length
          ? `Owner planning decision ${approval.decision_id ?? 'pending'} pins ${approval.documents.map((doc) => `${doc.name}: ${doc.document_version_id}`).join(', ')}; current: ${approval.approval_current}.`
          : `Owner planning approval record; outcomes confirmed: ${approval.owner_outcomes_confirmed}.`;
      return 'Owner planning approval is pending; no approval record exists for this epic.';
    }
  }
  return null;
}
