import type { NeedsYouResponse, Problem, QuestionGroup, WorkflowState } from '@docket/shared';
import type { Db } from '../db/client.js';
import type { Config } from '../config.js';
import { currentTarget } from './agent-files.js';
import { targetName } from './agent-proposals.js';
import { decisionBuildState, type BuildKind } from './decision-retirement.js';
import { ownerActionForWait, personWaitNextStep } from './person-wait.js';
import { cleanupDetail, currentCleanupRecord } from './resource-cleanup.js';
import { heldResourceTriage } from './held-resource-triage.js';
import { sessionFingerprint } from './epic-producer.js';
import { projectCoordinators } from './model.js';
import { lostAnsweredQuestions } from './messages.js';
import type { LiveQuestionSession } from './contracts.js';
import { evaluate } from './workflow/engine.js';

type OwnerAction = NonNullable<NeedsYouResponse['owner_actions']>[number];
type HandledRow = NonNullable<NeedsYouResponse['handled_by_others']>[number];
/** Non-problem kinds must be listed here, so the exhaustive row guard covers new ones. */
export const HANDLED_ROW_EXTRAS = [
  'packet',
  'question',
  'resource_triage',
  'backup_recovery',
  'held_resource',
  'overlap',
  'undeclared_hold',
  'resolution',
  'self_readied',
  'planning',
  'agent_file',
  'person_wait_unmatched',
] as const;
export type HandledKind = Problem['kind'] | (typeof HANDLED_ROW_EXTRAS)[number];
/** The state index bounds legacy inspection to parked runs; tests assert the plan. */
export const LEGACY_PERSON_WAIT_SQL = `SELECT r.id, r.item_id, r.parked_at, i.epic_id, i.type, i.status
       FROM runs r INDEXED BY runs_state JOIN items i ON i.id = r.item_id
       WHERE r.state = 'parked' AND json_extract(r.waiting_on, '$.person') = 1
         AND (? = 'all' OR i.project_key = ?)`;
const problemRowsFor = (view: NeedsYouResponse) => [
  ...view.problems,
  ...(view.agent_problems ?? []),
];

/** A problem is a signal, not an owner request. The resolver is independent of
 * the old explanation.who visibility rule. A problem may become an owner action
 * only through a separately recorded, current owner-only proposal or packet. */
export const PROBLEM_RESOLVERS = {
  stale_run: ['producer', 'Verify custody, then use the safe takeover path.'],
  failed_run: ['producer', 'Read the failure and redispatch or return the ticket to Ready.'],
  worker_restart_exhausted: [
    'producer',
    'Review the last report and resolve the cause of the stalled work.',
  ],
  cleanup_failed: ['coordinator', 'Inspect the named cleanup failure and correct its cause.'],
  github_sync: ['coordinator', 'Restart Docket Sync, or run gh auth login on its host.'],
  merge_queue_failure: ['coordinator', 'Inspect the named queue runs and fix the required job.'],
  cycle: ['producer', 'Correct the erroneous dependency or prepare a scope choice.'],
  cross_epic_link: [
    'producer',
    'Link the epics or move the tickets together, then remove the ticket link.',
  ],
  stalled_chain: ['producer', 'Assign a live holder to the next step, or raise the missing ask.'],
  date_risk: ['producer', 'Adjust the plan after checking blocker dates.'],
  canceled_blocker: ['producer', 'Remove the stale link or prepare a scope choice.'],
  deferred_verified_blocker: [
    'producer',
    'Link a verification follow-up or prepare a reduced-verification choice.',
  ],
  extra_backup_failed: [
    'coordinator',
    'Diagnose the extra copy destination and restore protection.',
  ],
  backup_missed: ['coordinator', 'Restore and verify the scheduled backup.'],
  orphaned_resources: [
    'docket',
    'Clean up only proven safe resources; send uncertain custody to coordinator triage.',
  ],
  unpushed_work: [
    'coordinator',
    'Triage the worktree and push legitimate ticket work before takeover.',
  ],
  parked_too_long: ['coordinator', 'Verify the wait and its wake event.'],
  resume_unattended: ['coordinator', 'Resume the exact run or verify custody before replacement.'],
  agent_files_drift: [
    'producer',
    'Verify the install, exact bytes and duplicate drift before proposing an owner choice.',
  ],
  radar_conflict: ['producer', 'Reconcile the branches or disown a stale branch.'],
  append_only_bare: ['producer', 'Replace the bare ledger declaration with its ticket member.'],
  wait_no_next_step: ['coordinator', 'Name the next step or revise the wait.'],
  wait_owner_unasked: [
    'coordinator',
    'Ask a valid owner question with options if owner judgment is required.',
  ],
  wait_missing_wake: ['coordinator', 'Repair the wake route and verify dispatch custody.'],
  dispatch_custody: [
    'coordinator',
    'Verify the exact live Orca dispatch and worktree before release.',
  ],
  dispatch_resources: [
    'docket',
    'Reclaim proven safe resources; send unknown or protected state to coordinator triage.',
  ],
  idle_ticket: ['producer', 'Triage the ticket within approved scope.'],
  workflow_missing: ['producer', 'Prepare the missing Workflow notes.'],
  workflow_switch_unreadable: [
    'docket',
    'Refuse ambiguous switches; ask the producer for an exact correction.',
  ],
  workflow_transition_stale: [
    'docket',
    'Remove a proven obsolete transition or ask the producer to correct it.',
  ],
  promote_failed: ['producer', 'Inspect the promotion failure and arrange a safe new attempt.'],
  check_in_overdue: ['producer', 'Investigate the exact overdue check-in.'],
  missed_pickup: ['producer', 'Pick up, recover or reassign the handoff.'],
  discussion_quiet: [
    'producer',
    'Ask again with what was agreed, or withdraw the request with a reason.',
  ],
  start_stopped: [
    'producer',
    'Fix the cause, then claim the ticket, start a takeover on its branch, or move it to Planning and back to Ready.',
  ],
  requested_worker_lost: ['producer', 'Ask for the worker again, or carry on without it.'],
} as const satisfies Record<
  Problem['kind'],
  readonly ['producer' | 'coordinator' | 'docket', string]
>;

/**
 * DKT-527: a box that a Docket worker left behind is the producer's, like a failed run (DKT-711);
 * DKT-775: so is an SSH worker's worktree.
 */
const leftBox = (problem: Pick<Problem, 'kind' | 'id'>) =>
  problem.kind === 'dispatch_resources' &&
  /^dispatch_resources:(box|worktree):/.test(problem.id ?? '');
/** Who resolves a Problem, and what next: by its kind, but a left box goes as a failed run. */
export const problemResolver = (problem: Pick<Problem, 'kind' | 'id'>) =>
  PROBLEM_RESOLVERS[leftBox(problem) ? 'failed_run' : problem.kind];

/** A read-derived problem that can make a hosted producer chat wake. Evented kinds wake by their event. */
export const producerWakeProblem = (problem: Problem): boolean =>
  !!problem.item_id &&
  problem.kind !== 'check_in_overdue' &&
  problem.kind !== 'missed_pickup' &&
  problem.kind !== 'worker_restart_exhausted' &&
  problemResolver(problem)[0] === 'producer';

const target = (itemId: string | null, problemId?: string) =>
  itemId
    ? `/items/${encodeURIComponent(itemId)}${problemId ? `?problem=${encodeURIComponent(problemId)}` : ''}`
    : '/#problems';

const HOUR = 60 * 60_000;
/** A missed deadline changes the non-owner resolver to coordinator. It never
 * turns elapsed time into permission to ask the owner. */
export const HANDLING_LIMIT_MS: Record<Problem['kind'], number> = {
  stale_run: 2 * HOUR,
  failed_run: 4 * HOUR,
  worker_restart_exhausted: 4 * HOUR,
  cleanup_failed: 2 * HOUR,
  github_sync: 2 * HOUR,
  merge_queue_failure: 2 * HOUR,
  cycle: 24 * HOUR,
  cross_epic_link: 24 * HOUR,
  stalled_chain: 4 * HOUR,
  date_risk: 24 * HOUR,
  canceled_blocker: 24 * HOUR,
  deferred_verified_blocker: 24 * HOUR,
  extra_backup_failed: 4 * HOUR,
  backup_missed: 4 * HOUR,
  orphaned_resources: 24 * HOUR,
  unpushed_work: 4 * HOUR,
  parked_too_long: 4 * HOUR,
  resume_unattended: 2 * HOUR,
  agent_files_drift: 24 * HOUR,
  radar_conflict: 24 * HOUR,
  append_only_bare: 24 * HOUR,
  wait_no_next_step: 2 * HOUR,
  wait_owner_unasked: 2 * HOUR,
  wait_missing_wake: 2 * HOUR,
  dispatch_custody: 2 * HOUR,
  dispatch_resources: 24 * HOUR,
  idle_ticket: 24 * HOUR,
  workflow_missing: 24 * HOUR,
  workflow_switch_unreadable: 4 * HOUR,
  workflow_transition_stale: 24 * HOUR,
  promote_failed: 4 * HOUR,
  check_in_overdue: 2 * HOUR,
  missed_pickup: 2 * HOUR,
  discussion_quiet: 24 * HOUR,
  start_stopped: 4 * HOUR,
  requested_worker_lost: 4 * HOUR,
};

function overdue(since: string | null | undefined, now: string, limit: number): boolean {
  const age = Date.parse(now) - Date.parse(since ?? '');
  return Number.isFinite(age) && age >= limit;
}

/** The proposal must carry the alternatives, impact and recommendation;
 * a bare "rescope" label cannot manufacture an owner decision. */
function scopeChoice(
  plan: string,
): { alternatives: string; impact: string; recommendation: string; other: string } | null {
  const field = (name: string) => plan.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'))?.[1]?.trim();
  const alternatives = field('Alternatives');
  const impact = field('Impact');
  const recommendation = field('Recommendation');
  const other = field('Other');
  return alternatives && impact && recommendation && other
    ? { alternatives, impact, recommendation, other }
    : null;
}

/** The row and digest keep only a preview; the linked screen owns full content. */
export const NEEDS_YOU_ROW_TEXT_LIMIT = 300;

export function rowPreview(text: string, limit = NEEDS_YOU_ROW_TEXT_LIMIT): string {
  const flat = text
    .replace(/\\[nr]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/`{3,}|~{3,}/g, '')
    .trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
}

export function boundedOwnerAction(row: OwnerAction): OwnerAction {
  return {
    ...row,
    reason: rowPreview(row.reason, 79),
    action_text: rowPreview(row.action_text, 220),
  };
}

export function boundedHandledRow(row: HandledRow): HandledRow {
  return { ...row, reason: rowPreview(row.reason, 130), next_step: rowPreview(row.next_step, 130) };
}

/** Count changed line spans after the common head and tail are removed. */
function proposalChange(before: string, after: string): string {
  const lines = (text: string) =>
    text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];
  const oldLines = lines(before);
  const newLines = lines(after);
  let head = 0;
  while (head < oldLines.length && head < newLines.length && oldLines[head] === newLines[head])
    head++;
  let tail = 0;
  while (
    tail < oldLines.length - head &&
    tail < newLines.length - head &&
    oldLines[oldLines.length - 1 - tail] === newLines[newLines.length - 1 - tail]
  )
    tail++;
  const added = newLines.length - head - tail;
  const removed = oldLines.length - head - tail;
  const net = after.length - before.length;
  return `${added} ${added === 1 ? 'line' : 'lines'} added, ${removed} ${removed === 1 ? 'line' : 'lines'} removed · ${net >= 0 ? '+' : ''}${net} chars`;
}

export function proposalTarget(project: string, fileKey: string, proposalId: string): string {
  return `/agent-files?project=${encodeURIComponent(project)}&file=${encodeURIComponent(fileKey)}#${encodeURIComponent(proposalId)}`;
}

export function proposalActionText(
  project: string,
  name: string,
  reason: string,
  before: string,
  after: string,
): string {
  return rowPreview(
    `Review ${project} ${name}: ${rowPreview(reason, 52)} · ${proposalChange(before, after)}. Open proposal to approve or send back.`,
    200,
  );
}

type DecisionEvidence =
  | {
      kind: 'resource_triage';
      run_id: string;
      problem_id: string;
      observed_at: string;
      triage_note_seq: number;
    }
  | {
      kind: 'backup_recovery';
      problem_id: string;
      diagnosis_seq: number;
      last_good: string | null;
      failed_action: string;
    };

function decisionEvidence(raw: string | null | undefined): DecisionEvidence | null {
  try {
    const value = JSON.parse(raw ?? '') as Record<string, unknown>;
    if (
      value.kind === 'resource_triage' &&
      typeof value.run_id === 'string' &&
      typeof value.problem_id === 'string' &&
      typeof value.observed_at === 'string' &&
      Number.isInteger(value.triage_note_seq)
    )
      return value as DecisionEvidence;
    if (
      value.kind === 'backup_recovery' &&
      typeof value.problem_id === 'string' &&
      Number.isInteger(value.diagnosis_seq) &&
      (typeof value.last_good === 'string' || value.last_good === null) &&
      typeof value.failed_action === 'string'
    )
      return value as DecisionEvidence;
  } catch {
    /* Older plain-language details are ordinary questions. */
  }
  return null;
}

/** A malformed evidence hint cannot downgrade an active resource or backup
 * problem to an ordinary owner question. The risk comes from problem records,
 * with the hint used only to associate the question to the affected problem. */
function highRiskKind(
  row: Extract<NeedsYouResponse['for_you_now'][number], { kind: 'question' }>,
  view: NeedsYouResponse,
  evidence: DecisionEvidence | null,
  backup?: { error: string | null } | null,
): DecisionEvidence['kind'] | null {
  if (evidence) return evidence.kind;
  if (row.form?.details == null) return null;
  let hint: Record<string, unknown> | null = null;
  let malformed = false;
  try {
    const parsed = JSON.parse(row.form.details) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      hint = parsed as Record<string, unknown>;
  } catch {
    malformed = true;
  }
  let problemId = typeof hint?.problem_id === 'string' ? hint.problem_id : null;
  if (malformed) {
    // A truncated JSON envelope may still contain a complete problem_id member.
    // Match that exact reference; never infer backup authority from its kind text.
    const member = row.form.details.match(
      /(?:^|[,{])\s*"problem_id"\s*:\s*("(?:\\.|[^"\\])*")/,
    )?.[1];
    if (member) {
      try {
        const parsed = JSON.parse(member) as unknown;
        if (typeof parsed === 'string') problemId = parsed;
      } catch {
        /* No usable reference. */
      }
    }
  }
  const problems = problemRowsFor(view);
  if (
    problems.some(
      (p) =>
        ['orphaned_resources', 'dispatch_resources', 'unpushed_work', 'stale_run'].includes(
          p.kind,
        ) &&
        (p.item_id === row.item_id || p.id === problemId || p.run_id === hint?.run_id),
    )
  )
    return 'resource_triage';
  if (
    backup?.error &&
    problems.some(
      (p) =>
        p.kind === 'backup_missed' &&
        ((p.item_id !== null && p.item_id === row.item_id) || p.id === problemId),
    )
  )
    return 'backup_recovery';
  return null;
}

function governanceChoice(value: string): { change: string; effect: string } | null {
  const change = value.match(/^Rule change:\s*(.+)$/im)?.[1]?.trim();
  const effect = value.match(/^Effect:\s*(.+)$/im)?.[1]?.trim();
  return change && effect ? { change, effect } : null;
}

/** Explicit project-rule proposals are owner asks; ordinary records are not. */
export const GOVERNANCE_PROPOSALS_PAGE_LIMIT = 128;
export const GOVERNANCE_PROPOSALS_PAGE_SQL = `SELECT d.rowid AS cursor, d.id, d.project_key,
  d.decision_md, d.building_ticket_id, d.build_kind
  FROM decision_records d INDEXED BY decision_records_scope
  WHERE d.project_key = ? AND d.scope_kind = 'project' AND d.scope_id IS NULL
    AND d.authority = 'agent' AND d.status = 'active' AND d.review_grouped = 0
    AND d.confirmed_at IS NULL AND d.acknowledged_at IS NULL
    AND d.provenance IS NOT 'relayed' AND d.rowid > ?
  ORDER BY d.rowid LIMIT ?`;

/** Page through each live project's scope index without truncating owner asks. */
function* governanceProposals(
  db: Db,
  scope: string,
): Generator<{ id: string; project_key: string; decision_md: string }> {
  const projects = db.sqlite
    .prepare("SELECT key FROM projects WHERE deleted_at IS NULL AND (? = 'all' OR key = ?)")
    .all(scope, scope) as { key: string }[];
  const page = db.sqlite.prepare(GOVERNANCE_PROPOSALS_PAGE_SQL);
  for (const project of projects) {
    let cursor = 0;
    for (;;) {
      const rows = page.all(project.key, cursor, GOVERNANCE_PROPOSALS_PAGE_LIMIT) as {
        cursor: number;
        id: string;
        project_key: string;
        decision_md: string;
        building_ticket_id: string | null;
        build_kind: BuildKind | null;
      }[];
      if (rows.length === 0) break;
      for (const row of rows) {
        cursor = row.cursor;
        if (decisionBuildState(db, row.building_ticket_id, row.build_kind).state !== 'retired')
          yield row;
      }
      if (rows.length < GOVERNANCE_PROPOSALS_PAGE_LIMIT) break;
    }
  }
}

/** The owner action that stands for an entry's questions (DKT-659). */
export const entryActionId = (itemId: string) => `questions:${itemId}`;

/** Stable entity keys keep several cards about one ticket, resource or install
 * from asking the owner twice. Owner entries win over handled entries. */
export function routeNeedsYou(
  view: NeedsYouResponse,
  db: Db,
  scope: string,
  now: string,
  backup?: { last_success_at: string | null; error: string | null } | null,
  liveSessions: readonly LiveQuestionSession[] = [],
  focus?: {
    itemIds: readonly string[];
    planning: readonly { id: string; type: string; status: string; updated_at: string }[];
  },
  workflowStates: ReadonlyMap<string, WorkflowState> = new Map(),
  sessionGraceMs = 120_000,
  config?: Config,
  /**
   * DKT-659: each needed question's entry. All questions
   * of one entry are one owner action, `questions:<epic>`, counting each.
   */
  questionGroups?: ReadonlyMap<string, Pick<QuestionGroup, 'item_id' | 'title'>>,
): Pick<NeedsYouResponse, 'owner_actions' | 'handled_by_others'> {
  const owner = new Map<string, OwnerAction>();
  const handled = new Map<string, HandledRow>();
  const addOwner = (row: OwnerAction) => {
    const prior = owner.get(row.id);
    owner.set(
      row.id,
      prior
        ? {
            ...prior,
            reason: `${prior.reason}; ${row.reason}`,
            action_text: `${prior.action_text} ${row.action_text}`,
            sources: [...prior.sources, ...row.sources],
          }
        : row,
    );
    handled.delete(row.id);
  };
  const addHandled = (
    row: HandledRow & { kind: HandledKind },
    since?: string | null,
    limit = 24 * HOUR,
  ) => {
    const escalated = overdue(since, now, limit);
    const routed = escalated ? { ...row, resolver: 'coordinator' as const, escalated } : row;
    if (owner.has(row.id)) return;
    const prior = handled.get(row.id);
    handled.set(
      row.id,
      prior
        ? {
            ...prior,
            reason: `${prior.reason}; ${routed.reason}`,
            next_step: `${prior.next_step} ${routed.next_step}`,
            resolver:
              prior.resolver === 'coordinator' || routed.resolver === 'coordinator'
                ? 'coordinator'
                : prior.resolver,
            escalated: prior.escalated || routed.escalated,
          }
        : routed,
    );
  };

  for (const row of view.for_you_now) {
    const group = row.kind === 'question' ? questionGroups?.get(row.question_id) : undefined;
    const id = group ? entryActionId(group.item_id) : `ticket:${row.item_id}`;
    /** The item an entry's action is on: the epic, or the ticket without one. */
    const on = group?.item_id ?? row.item_id;
    if (row.kind === 'packet') {
      if (!row.stale && row.to_verify > 0) {
        addOwner({
          id,
          kind: 'review',
          reason: `Current human review packet ${row.packet_id}`,
          action_text: `Review ${row.item_id}/packet ${row.round} (version ${row.packet_version ?? 1}, ${row.built_from_commit || 'document build'}): ${(row.judgments ?? []).join('; ') || `${row.to_verify} personal review steps`}. Approve, request changes, or move to named later work.`,
          sources: [row.packet_id],
          target: target(row.item_id),
          item_id: row.item_id,
        });
      } else {
        addHandled(
          {
            id,
            kind: 'packet',
            reason: 'Packet is stale or has no ready personal review step.',
            resolver: 'producer',
            next_step: 'Refresh the packet or close the empty review.',
            target: target(row.item_id),
            item_id: row.item_id,
            escalated: false,
          },
          row.submitted_at,
        );
      }
    } else if (row.form && row.form.options.length > 0 && !row.settled_by) {
      const options = row.form.options.map((x) => x.label).join(' or ');
      const evidence = decisionEvidence(row.form.details);
      const reservedKind = highRiskKind(row, view, evidence, backup);
      const resourceEvidence = evidence?.kind === 'resource_triage' ? evidence : null;
      const backupEvidence = evidence?.kind === 'backup_recovery' ? evidence : null;
      const triageProblem = resourceEvidence
        ? problemRowsFor(view).find(
            (p) =>
              p.id === resourceEvidence.problem_id &&
              p.run_id === resourceEvidence.run_id &&
              p.item_id &&
              ['orphaned_resources', 'dispatch_resources', 'unpushed_work', 'stale_run'].includes(
                p.kind,
              ),
          )
        : undefined;
      const triage =
        resourceEvidence && triageProblem
          ? cleanupDetail(db).rows[resourceEvidence.run_id]
          : undefined;
      const exactRun =
        triage && resourceEvidence
          ? (db.sqlite
              .prepare(
                'SELECT r.item_id, r.orchestrator, r.workspace, i.project_key FROM runs r JOIN items i ON i.id = r.item_id WHERE r.id = ?',
              )
              .get(resourceEvidence!.run_id) as
              | {
                  item_id: string;
                  orchestrator: string | null;
                  workspace: string | null;
                  project_key: string;
                }
              | undefined)
          : undefined;
      let currentTriage = false;
      try {
        const dispatch = JSON.parse(exactRun?.orchestrator ?? 'null') as {
          dispatch_id?: unknown;
        } | null;
        const workspace = JSON.parse(exactRun?.workspace ?? 'null') as { path?: unknown } | null;
        if (triage && resourceEvidence && exactRun && typeof workspace?.path === 'string') {
          const dispatch_id =
            typeof dispatch?.dispatch_id === 'string' ? dispatch.dispatch_id : null;
          currentTriage =
            triage.key === resourceEvidence.run_id &&
            currentCleanupRecord(
              triage,
              new Map([
                [
                  resourceEvidence.run_id,
                  { item_id: exactRun.item_id, dispatch_id, path: workspace.path },
                ],
              ]),
              now,
            );
        }
      } catch {
        /* Unknown custody stays with the coordinator. */
      }
      const disposition = row.form.options.find(
        (o) => o.label.toLowerCase() === 'authorize',
      )?.description;
      const triageReport =
        row.run_id && triage && resourceEvidence && triageProblem
          ? (db.sqlite
              .prepare(
                "SELECT e.seq, e.summary, e.at FROM events e WHERE e.seq = ? AND e.type = 'producer_note.added' AND e.run_id = ? AND e.item_id = ? AND e.at >= ? AND e.at <= ?",
              )
              .get(
                resourceEvidence.triage_note_seq,
                row.run_id,
                triageProblem.item_id,
                triage.observed_at,
                row.asked_at,
              ) as { seq: number; summary: string; at: string } | undefined)
          : undefined;
      const triageReady =
        !!row.run_id &&
        triage?.state === 'triage' &&
        triage.observed_at === resourceEvidence?.observed_at &&
        currentTriage &&
        exactRun?.item_id === triageProblem?.item_id &&
        exactRun?.project_key === row.project &&
        !!triageReport?.summary.startsWith('Triage complete:') &&
        triageReport.summary.includes(triage.reason ?? '\u0000') &&
        triageReport.summary.includes('parentage') &&
        /\b(clean|dirty)\b/.test(triageReport.summary) &&
        !!disposition &&
        row.form.options.some((o) => o.label.toLowerCase() === 'keep') &&
        row.form.options.some((o) => o.label.toLowerCase() === 'investigate');
      const backupProblem = backupEvidence
        ? problemRowsFor(view).find(
            (p) => p.id === backupEvidence.problem_id && p.kind === 'backup_missed',
          )
        : undefined;
      const askingRun =
        row.run_id && backupEvidence
          ? (db.sqlite
              .prepare('SELECT orchestrator, session_id FROM runs WHERE id = ?')
              .get(row.run_id) as
              { orchestrator: string | null; session_id: string | null } | undefined)
          : undefined;
      let coordinator: { name?: string; session_client?: string; session_id?: string } | null =
        null;
      try {
        coordinator = JSON.parse(askingRun?.orchestrator ?? 'null') as {
          name?: string;
          session_client?: string;
          session_id?: string;
        } | null;
      } catch {
        /* Unrecorded authority stays with the coordinator. */
      }
      const recovery =
        row.run_id &&
        backupEvidence &&
        backup?.error &&
        backup.last_success_at === backupEvidence.last_good &&
        backupProblem
          ? (db.sqlite
              .prepare(
                "SELECT e.seq, e.run_id, e.summary, e.client, e.label, e.actor_kind, json_extract(e.data, '$.author_session') AS author_session FROM events e WHERE e.seq = ? AND e.type = 'producer_note.added' AND e.item_id = ? AND e.at >= ? AND e.at <= ?",
              )
              .get(
                backupEvidence.diagnosis_seq,
                row.item_id,
                backupProblem.observed_at,
                row.asked_at,
              ) as
              | {
                  seq: number;
                  run_id: string | null;
                  summary: string;
                  client: string | null;
                  label: string | null;
                  actor_kind: string;
                  author_session: string | null;
                }
              | undefined)
          : undefined;
      const recoveryReady = !!(
        row.run_id &&
        coordinator?.name &&
        coordinator.session_client &&
        coordinator.session_id &&
        // The claim's orchestrator pointer is caller supplied. Owner registration
        // plus a different recorded run/session proves an independent diagnosis.
        projectCoordinators(db, row.project).includes(coordinator.name) &&
        askingRun?.session_id &&
        coordinator.session_id !== askingRun.session_id &&
        recovery?.run_id &&
        recovery.run_id !== row.run_id &&
        recovery?.actor_kind === 'agent' &&
        recovery.client === coordinator.session_client &&
        recovery.label === coordinator.name &&
        recovery.author_session === sessionFingerprint(coordinator.session_id) &&
        recovery?.summary.startsWith('Recovery diagnosis:') &&
        recovery.summary.includes(backupEvidence?.failed_action ?? '\u0000') &&
        recovery.summary.includes('protection unavailable')
      );
      if (reservedKind && !triageReady && !recoveryReady) {
        addHandled(
          {
            id:
              reservedKind === 'resource_triage'
                ? `resource:${resourceEvidence?.run_id ?? row.item_id}`
                : 'backup:volume',
            kind: reservedKind,
            reason: 'The recorded triage or diagnosis no longer proves this owner choice.',
            resolver: 'coordinator',
            next_step:
              'Refresh the exact evidence and question, or resolve the risk within coordinator authority.',
            target: target(row.item_id),
            item_id: row.item_id,
            escalated: false,
          },
          row.asked_at,
        );
        continue;
      }
      addOwner({
        id: triageReady
          ? `resource:${resourceEvidence!.run_id}`
          : recoveryReady
            ? 'backup:volume'
            : id,
        kind: triageReady
          ? 'triage'
          : recoveryReady
            ? 'recovery'
            : row.form.ready_with_gaps && row.item_type === 'Epic'
              ? 'governance'
              : 'question',
        reason: `Unanswered material question ${row.question_id}`,
        action_text: triageReady
          ? `Decide ${triageProblem!.item_id}/${triage!.dispatch_id}: triage found ${triage!.resources.map((r) => `${r.kind} ${r.state}`).join(', ')}; risk ${triage!.reason ?? 'unresolved custody'}. Keep it, authorize ${disposition}, or return it for further investigation.`
          : recoveryReady
            ? `Decide recovery for volume backup: last good ${backup!.last_success_at ?? 'none'}; failed action ${backupEvidence!.failed_action}. Choose ${options}, or request further triage.`
            : row.form.ready_with_gaps && row.item_type === 'Epic'
              ? `Approve ${row.item_id} Epic Ready with gaps ${row.form.ready_with_gaps.gaps.join('; ')}, or send it back.`
              : `Decide ${row.item_id}: ${row.text} Choose ${options} so ${row.form.why_it_matters} can continue.`,
        sources: [row.question_id],
        target:
          row.form.form?.kind === 'approve_planning_set' && !group
            ? `${target(row.item_id)}?tab=planning`
            : target(on),
        item_id: triageReady ? triageProblem!.item_id : recoveryReady ? null : on,
      });
    } else if (row.older && !row.settled_by) {
      // Legacy questions can outlive their asking run and may have no form.
      // The owner can still answer or dismiss them from Older questions.
      addOwner({
        id,
        kind: 'question',
        reason: `Open older owner question ${row.question_id}`,
        action_text: `Answer or dismiss the open question on ${row.item_id}: ${row.text}`,
        sources: [row.question_id],
        target: target(on),
        item_id: on,
      });
    } else {
      addHandled(
        {
          id,
          kind: 'question',
          reason: row.settled_by
            ? `Question is covered by recorded ${row.settled_by}.`
            : 'Question needs a current form with explicit options and consequence.',
          resolver: row.settled_by ? 'docket' : 'producer',
          next_step: row.settled_by
            ? 'Withdraw the redundant question and keep the recorded authority.'
            : 'Ask a valid material question or apply the recorded delegation.',
          target: target(row.item_id),
          item_id: row.item_id,
          escalated: false,
        },
        row.asked_at,
      );
    }
  }

  // DKT-659: one action per entry, counting each question it stands for, in
  // words that fit the row however many there are.
  if (questionGroups) {
    const groups = new Map([...questionGroups.values()].map((g) => [entryActionId(g.item_id), g]));
    for (const [id, action] of owner) {
      const group = groups.get(id);
      if (!group) continue;
      const count = action.sources.length;
      const title = group.title.length > 120 ? `${group.title.slice(0, 119)}…` : group.title;
      owner.set(id, {
        ...action,
        kind: count > 1 ? 'question' : action.kind,
        reason: count > 1 ? `${count} unanswered questions` : action.reason,
        action_text:
          count > 1
            ? `Answer ${count} questions on ${group.item_id} ${title}.`
            : action.action_text,
        count,
      });
    }
  }

  // An answered runless question needs an owner choice only when there is a
  // live destination. With no destination, recovery belongs to the coordinator.
  const lostQuestions = db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, q.created_at, i.project_key, q.answered_at,
             q.read_by_agent_at, q.withdrawn_at, q.run_id, q.asking_session_id,
             i.status AS item_status, i.archived_at AS item_archived_at
     FROM questions q JOIN items i ON i.id = q.item_id
     WHERE q.run_id IS NULL AND q.asking_session_id IS NOT NULL
       AND q.answered_at IS NOT NULL AND q.read_by_agent_at IS NULL
       AND q.withdrawn_at IS NULL AND i.archived_at IS NULL
       AND i.status NOT IN ('done', 'canceled')
       ${focus ? 'AND q.item_id IN (SELECT value FROM json_each(?))' : ''}`,
    )
    .all(...(focus ? [JSON.stringify(focus.itemIds)] : [])) as {
    id: string;
    item_id: string;
    created_at: string;
    project_key: string;
    answered_at: string;
    read_by_agent_at: null;
    withdrawn_at: null;
    run_id: null;
    asking_session_id: string;
    item_status: string;
    item_archived_at: null;
  }[];
  for (const q of lostAnsweredQuestions(
    db,
    lostQuestions.filter((q) => scope === 'all' || q.project_key === scope),
    liveSessions,
    now,
    sessionGraceMs,
  )) {
    const id = `ticket:${q.item_id}`;
    if (q.candidates) {
      addOwner({
        id,
        kind: 'question',
        reason: 'Answered question needs a successor for its lost asking session.',
        action_text: `Choose and confirm a live successor on ${q.item_id} to receive the answer.`,
        sources: [q.id],
        target: target(q.item_id),
        item_id: q.item_id,
      });
    } else {
      addHandled(
        {
          id,
          kind: 'question',
          reason: 'The asking session is gone and no live successor is available.',
          resolver: 'coordinator',
          next_step: 'Arrange a live successor session, then return this choice to the owner.',
          target: target(q.item_id),
          item_id: q.item_id,
          escalated: false,
        },
        q.created_at,
      );
    }
  }

  const problemRows = problemRowsFor(view);
  const stalledIds = problemRows
    .filter((p) => p.kind === 'stalled_chain' && p.item_id)
    .map((p) => p.item_id!);
  const withProducer = new Set(
    stalledIds.length
      ? (
          db.sqlite
            .prepare(
              `SELECT id FROM items WHERE producer IS NOT NULL AND trim(producer) <> ''
      AND id IN (SELECT value FROM json_each(?))`,
            )
            .all(JSON.stringify(stalledIds)) as { id: string }[]
        ).map((row) => row.id)
      : [],
  );
  for (const p of problemRows) {
    const [resolver, next_step] = problemResolver(p);
    const id = `problem:${p.id ?? `${p.kind}:${p.item_id ?? p.run_id ?? p.resource_ids[0] ?? 'service'}`}`;
    addHandled(
      {
        id,
        kind: p.kind,
        reason: p.reason,
        resolver:
          p.kind === 'stalled_chain' && !withProducer.has(p.item_id ?? '')
            ? 'coordinator'
            : resolver,
        next_step,
        target: target(p.item_id, p.id),
        item_id: p.item_id,
        escalated: false,
      },
      p.observed_at,
      HANDLING_LIMIT_MS[leftBox(p) ? 'failed_run' : p.kind],
    );
  }
  // A focused park check concerns a live run; held resources belong to ended
  // runs on Done items and cannot authorize this run's person wait.
  for (const resource of focus ? [] : heldResourceTriage(db, now, scope)) {
    const id = `resource:${resource.id}`;
    if (
      resource.present &&
      resource.triage_seq &&
      (!resource.stop_authorized || resource.retriage_due)
    ) {
      addOwner({
        id,
        kind: 'triage',
        reason: `Producer marked held ${resource.kind} ${resource.id} unresolved after current host presence proof.`,
        action_text: `Decide ${resource.item_id} ${resource.kind} ${resource.id}: Stop it (authorize the coordinator to stop it, then verify absence) or keep it (release as owner_kept without host action).`,
        sources: [`producer-note:${resource.triage_seq}`],
        target: '/#needs-you',
        item_id: resource.item_id,
        resource_decision: { resource_id: resource.id, triage_seq: resource.triage_seq },
      });
    } else {
      addHandled(
        {
          id,
          kind: 'held_resource',
          reason: `${resource.item_id} ${resource.kind} ${resource.id} remains held.`,
          resolver: 'coordinator',
          next_step: resource.stop_authorized
            ? resource.retriage_due && resource.present
              ? 'The authorized stop has not cleared this resource after 24 hours. Recheck it and ask the producer for fresh unresolved triage.'
              : 'Under the recorded owner authorization, stop only the exact resource; then rerun host absence settlement.'
            : resource.present
              ? 'Ask the producer to record unresolved triage before routing an owner choice.'
              : 'Refresh kind-specific host presence; keep uncertain or protected custody held.',
          target: target(resource.item_id),
          item_id: resource.item_id,
          escalated: true,
        },
        resource.hold_at,
      );
    }
  }
  for (const p of view.acknowledged ?? []) {
    // Acknowledged findings are history; a changed problem re-enters above.
    void p;
  }
  for (const row of view.onboarding_reviews ?? []) {
    if (row.state === 'ready_for_review' && !row.reviewed_at) {
      addOwner({
        id: `onboarding:${row.id}`,
        kind: 'review',
        reason: 'Finished onboarding awaits personal approval.',
        action_text: `Review ${row.project} onboarding: ${row.summary ?? 'the proposed project setup'}. Approve, request changes, or defer.`,
        sources: [row.id],
        target: `/work?scope=${encodeURIComponent(row.project)}&onboarding=${encodeURIComponent(row.id)}`,
        item_id: null,
      });
    }
  }
  for (const row of view.design_reviews ?? []) {
    if (row.state === 'open')
      addOwner({
        id: `ticket:${row.item.id}`,
        kind: 'review',
        reason: 'Current approved-design change proposal.',
        action_text: `Review ${row.item.id}: ${row.entries.map((e) => `${e.part} ${e.change}: ${e.note}`).join('; ')}. Approve, request changes, or defer.`,
        sources: [row.id],
        target: target(row.item.id),
        item_id: row.item.id,
      });
  }
  for (const row of view.review_moves ?? []) {
    if (row.state === 'pending')
      addOwner({
        id: `ticket:${row.item_id}`,
        kind: 'review',
        reason: 'Personal review step move requires approval.',
        action_text: `Review ${row.item_id}: move “${row.step}” to agent check “${row.check}”. Approve, request changes, or defer.`,
        sources: [row.id],
        target: target(row.item_id),
        item_id: row.item_id,
      });
  }
  for (const row of view.overlaps ?? []) {
    addHandled(
      {
        id: `ticket:${row.items[0].id}`,
        kind: 'overlap',
        reason: `Shared parts: ${row.parts.join(', ')}`,
        resolver: 'producer',
        next_step: 'Settle ordering or document an irreducible owner scope choice.',
        target: target(row.items[0].id),
        item_id: row.items[0].id,
        escalated: false,
      },
      row.raised_at,
    );
  }
  for (const row of view.undeclared_holds ?? []) {
    addHandled(
      {
        id: `ticket:${row.item.id}`,
        kind: 'undeclared_hold',
        reason: `Undeclared changes: ${row.parts.join(', ')}`,
        resolver: 'producer',
        next_step:
          'Declare the actual shared change or revert it; propose a true scope exception separately.',
        target: target(row.item.id),
        item_id: row.item.id,
        escalated: false,
      },
      row.created_at,
    );
  }
  for (const row of view.resolutions ?? []) {
    const choice = scopeChoice(row.plan_md);
    if (row.state === 'open' && row.kind === 'rescope' && choice) {
      addOwner({
        id: `ticket:${row.item_id}`,
        kind: 'scope',
        reason: `Pending scope proposal ${row.id}: ${row.reason}`,
        action_text: `Decide ${row.item_id}: ${choice.alternatives}; impact: ${choice.impact}. Approve ${choice.recommendation} or choose ${choice.other}.`,
        sources: [row.id],
        target: target(row.item_id),
        item_id: row.item_id,
      });
      continue;
    }
    addHandled(
      {
        id: `ticket:${row.item_id}`,
        kind: 'resolution',
        reason: row.reason,
        resolver: 'producer',
        next_step:
          row.kind === 'rescope' && !choice
            ? 'Document concrete alternatives, impact, recommendation and other choice before asking the owner.'
            : 'Apply approved policy or document why owner scope is required.',
        target: target(row.item_id),
        item_id: row.item_id,
        escalated: false,
      },
      row.created_at,
    );
  }
  // Focused ticket routing does not import global project-rule proposals.
  if (!focus)
    for (const row of governanceProposals(db, scope)) {
      const rule = governanceChoice(row.decision_md);
      if (!rule) continue;
      addOwner({
        id: `rule:${row.project_key}:${row.id}`,
        kind: 'governance',
        reason: `Unconfirmed project-wide rule ${row.id}`,
        action_text: `Approve ${row.project_key} rule ${rule.change} (effect: ${rule.effect}), or send it back.`,
        sources: [row.id],
        target: `/projects/${encodeURIComponent(row.project_key)}/decisions`,
        item_id: null,
      });
    }
  for (const row of view.self_readied ?? []) {
    addHandled(
      {
        id: `ticket:${row.item_id}`,
        kind: 'self_readied',
        reason: `Readied by ${row.label}`,
        resolver: 'producer',
        next_step: 'Check mid-flight reason and readiness within approved scope.',
        target: target(row.item_id),
        item_id: row.item_id,
        escalated: false,
      },
      row.readied_at,
    );
  }
  for (const row of focus?.planning ?? view.planning_queue) {
    const state = workflowStates.get(row.id);
    if (!state) continue;
    if (owner.has(`ticket:${row.id}`)) continue;
    // A shaped child waits for its epic; the wording is a workflow explanation,
    // never a request for the owner to act on that child.
    const waitsForEpic =
      row.type !== 'Epic' && /^wait for (?:the )?epic\b/i.test(state.next_action ?? '');
    if (state.next_owner === 'owner' && !waitsForEpic) {
      addOwner({
        id: `ticket:${row.id}`,
        kind: 'review',
        reason: state.substatus,
        action_text: state.next_action ?? '',
        sources: [row.type === 'Epic' ? `epic-planning:${row.id}` : `workflow:${row.id}`],
        target:
          row.type === 'Epic' && state.substatus === 'awaiting_approval'
            ? `${target(row.id)}?tab=planning`
            : target(row.id),
        item_id: row.id,
      });
      continue;
    }
    addHandled(
      {
        id: `ticket:${row.id}`,
        kind: 'planning',
        reason: state.substatus,
        resolver: state.next_owner === 'owner' ? 'producer' : (state.next_owner ?? 'docket'),
        next_step: state.next_action ?? '',
        target: target(row.id),
        item_id: row.id,
        escalated: false,
      },
      row.updated_at,
      7 * 24 * HOUR,
    );
  }
  const proposals = focus
    ? []
    : (db.sqlite
        .prepare(
          `SELECT id, project_key, file_key, content, reason, created_at FROM agent_file_proposals
    WHERE state = 'pending' AND (? = 'all' OR project_key = ?)
    ORDER BY created_at DESC, id DESC`,
        )
        .all(scope, scope) as {
        id: string;
        project_key: string | null;
        file_key: string;
        content: string;
        reason: string;
        created_at: string;
      }[]);
  for (const row of proposals) {
    const project = row.project_key ?? 'default';
    const id = `install:${project}:${row.file_key}`;
    const current = currentTarget(db, row.file_key, row.project_key);
    const name = targetName(row.file_key);
    const href = proposalTarget(project, row.file_key, row.id);
    if (current?.content === row.content) {
      addHandled(
        {
          id,
          kind: 'agent_file',
          reason: `Proposal ${row.id} matches the current ${name}.`,
          resolver: 'docket',
          next_step: 'Close the duplicate proposal.',
          target: href,
          item_id: null,
          escalated: false,
        },
        row.created_at,
      );
    } else {
      addOwner({
        id,
        kind: row.file_key === 'workflow' ? 'governance' : 'agent_file',
        reason: `Proposed change ${row.id}.`,
        action_text: proposalActionText(
          project,
          name,
          row.reason,
          current?.content ?? '',
          row.content,
        ),
        sources: [row.id],
        target: href,
        item_id: null,
      });
    }
  }
  // Legacy parks predate the person gate. Classify them after owner routing so
  // the warning uses precisely the same owner-actions source as park_run.
  const personWaits = focus
    ? []
    : (db.sqlite.prepare(LEGACY_PERSON_WAIT_SQL).all(scope, scope) as {
        id: string;
        item_id: string;
        parked_at: string | null;
        epic_id: string | null;
        type: string;
        status: string;
      }[]);
  for (const run of personWaits) {
    if (ownerActionForWait([...owner.values()], run.item_id, run.epic_id)) continue;
    const next = personWaitNextStep(
      db,
      { id: run.item_id, epic_id: run.epic_id, type: run.type, status: run.status },
      [...handled.values()],
      config,
    );
    addHandled({
      id: `problem:person_wait_unmatched:${run.id}`,
      kind: 'person_wait_unmatched',
      reason: `Run ${run.id} is parked on a person, but Needs You has no action for ${run.item_id}${run.epic_id ? ` or ${run.epic_id}` : ''}.`,
      resolver: 'producer',
      next_step: `Producer and coordinator: ${next} Revise this run's person wait to the real dependency or resume it.`,
      target: target(run.item_id),
      item_id: run.item_id,
      escalated: false,
    });
  }
  // Historical bare deferrals have a real owner action only when placement is
  // the remaining close gate. Group all of an item's rows into one entry.
  const unplaced = db.sqlite
    .prepare(
      `
    SELECT i.id, count(*) AS count FROM hr_items h JOIN items i ON i.id = h.item_id
    WHERE h.state = 'deferred' AND h.follow_up_item_id IS NULL
      AND i.status NOT IN ('done', 'canceled') AND i.archived_at IS NULL
      AND (? = 'all' OR i.project_key = ?)
      AND NOT EXISTS (SELECT 1 FROM review_item_transfers t WHERE t.source_hr_item_id = h.id)
      AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.item_id = i.id
        AND q.answered_at IS NULL AND q.withdrawn_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM work_steps w WHERE w.item_id = i.id
        AND w.state NOT IN ('done', 'skipped'))
      AND NOT EXISTS (SELECT 1 FROM items child WHERE child.epic_id = i.id
        AND child.type NOT IN ('Epic', 'Release') AND child.archived_at IS NULL
        AND child.status NOT IN ('done', 'canceled'))
    GROUP BY i.id`,
    )
    .all(scope, scope) as { id: string; count: number }[];
  for (const row of unplaced) {
    if (focus && !focus.itemIds.includes(row.id)) continue;
    // A question already gives this item its one owner entry. Placement can
    // wait until that question is decided; do not count the item twice.
    if (view.for_you_now.some((entry) => entry.item_id === row.id)) continue;
    const state = evaluate(db, row.id, now, { config });
    if (
      state.next_owner !== 'owner' ||
      state.next_reason !== 'review_placement' ||
      !state.next_action
    )
      continue;
    addOwner({
      id: `ticket:${row.id}`,
      kind: 'review',
      reason: `${row.count} earlier deferred review ${row.count === 1 ? 'item needs' : 'items need'} a home`,
      action_text: state.next_action,
      sources: [row.id],
      target: target(row.id),
      item_id: row.id,
    });
  }
  return {
    owner_actions: [...owner.values()].map(boundedOwnerAction),
    handled_by_others: [...handled.values()].map(boundedHandledRow),
  };
}
