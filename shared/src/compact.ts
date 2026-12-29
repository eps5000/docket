/**
 * Compact text renderers (MCP_SPEC §3.1): the complete text rendering of
 * every tool result, for the model. Pure functions over the output types;
 * the text block is never a JSON dump and never just a summary.
 *
 * Rules (§3.1): the ID first on every line that names an object, then the
 * title, then facts separated by ` · `; bare words for flags; nested facts
 * indented two spaces; one line per list entry; checklist markers
 * `[ ] [>] [x] [!] [-]`; checks `[pass] [fail] [todo] [skip]`; empty
 * sections omitted except the safety facts (`blocked_by`, `question`,
 * `notes_unread`), shown as `none`; times `HH:MMZ` today (UTC), `MM-DD`
 * otherwise; long text in lists cut at 200 characters with `…`; mutations
 * one line; warnings as `! …` lines at the end.
 *
 * Shared contract file (tasks.md, Slice rules).
 */
import {
  EXIT_SETTLE_TEXT,
  finishedPartlyText,
  type ExitLeft,
  type ExitReport,
} from './exit-report.js';
import {
  EFFORT_UNIT,
  OPEN_RUN_STATES,
  type CheckState,
  type OverlapOutcome,
  type ResolutionState,
  type WorkStepState,
} from './enums.js';
import type { ToolErrorShape } from './errors.js';
import { midflightReasonWords, untriagedText, type EpicMidflight } from './midflight.js';
import type { EpicPostmortem } from './postmortem.js';
import { fillSummary, TOOL_SUMMARIES } from './mcp-copy.js';
import { LIMITS } from './mcp/limits.js';
import type { ToolName, ToolOutput } from './mcp/tools.js';
import type { ContextParts } from './mcp/read.js';
import type {
  Check,
  ContextBundle,
  CoordinatorPark,
  CurrentActivity,
  DecisionRecord,
  Estimate,
  EstimateHours,
  EventRow,
  HumanReviewItem,
  ItemResume,
  ItemSummaryView,
  RunActivity,
  AgentQuestion,
  ItemView,
  LinkRef,
  Resource,
  Run,
  StepHistoryEntry,
  WaitCard,
  WaitingOn,
  WorkStep,
  Workspace,
} from './mcp/types.js';
import { ESTIMATE_PHASES } from './mcp/types.js';
import { DIGEST_MAX_CHARS, DIGEST_TEXT_CHARS, type Digest } from './mcp/digest.js';
import type { RecoveryWorkspace } from './mcp/recovery.js';
import type { KnownGaps } from './epic-readiness.js';
import { RELEASE_WAYS_FORWARD, bugCount, ticketCount, type ReleaseHold } from './release.js';
import { inferredTypesText } from './ticket-types.js';
import { missingText, needsShapingText, type NeedsShaping } from './shaping.js';

export interface RenderOptions {
  /** "Now", for HH:MMZ vs MM-DD. Defaults to the current time. */
  now?: Date;
}

export interface ResultRenderOptions extends RenderOptions {
  /** The call's arguments, for mutation lines that name what the result doesn't (e.g. the item ID). */
  args?: Record<string, unknown>;
}

const SEP = ' · ';

/** A proposed resolution's state, as get_context says it (decision 37). */
const RESOLUTION_WORDS: Record<ResolutionState, string> = {
  open: 'waiting for the owner',
  approved: 'approved: go ahead',
  different: 'go a different way; propose again',
  acknowledged: 'acknowledged: go ahead',
  superseded: 'replaced by a newer proposal',
};

/** An overlap's outcome, as agents read it (decision 39). */
const OVERLAP_OUTCOME_WORDS: Record<OverlapOutcome, string> = {
  parallel: 'run in parallel',
  sequence: 'run in order',
  owner: 'owner decides',
};
const I1 = '  ';
const I3 = '      ';

// ---- Primitives ----

/** `HH:MMZ` when `iso` falls on today's UTC date, `MM-DD` otherwise. */
export function formatTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  if (d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) {
    return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}Z`;
  }
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** One line, at most `max` characters, ending in `…` when cut. */
export function truncate(text: string, max: number = LIMITS.list_text): string {
  const flat = text.replace(/\s*\n\s*/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

const join = (parts: (string | null | undefined | false)[]) =>
  parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(SEP);

const shortSha = (sha: string) => sha.slice(0, 7);

/** Multi-line text as `label: first line` plus indented continuation lines. */
function block(label: string, text: string, indent = I1): string[] {
  const lines = text.trim().split(/\r?\n/);
  return [`${indent}${label}: ${lines[0] ?? ''}`, ...lines.slice(1).map((l) => `${indent}  ${l}`)];
}

/** A warning: a write-check string, or a coded one (`set_status`; DKT-111) shown by its text. */
type Warning = string | { text: string };

function withExtras(text: string, result: { replayed?: boolean; warnings?: Warning[] }): string {
  let out = result.replayed ? `${text}${SEP}replayed` : text;
  for (const w of result.warnings ?? []) out += `\n! ${typeof w === 'string' ? w : w.text}`;
  return out;
}

// ---- Markers ----

const STEP_MARKERS: Record<WorkStepState, string> = {
  todo: '[ ]',
  current: '[>]',
  done: '[x]',
  blocked: '[!]',
  skipped: '[-]',
};

const CHECK_MARKERS: Record<CheckState, string> = {
  pass: '[pass]',
  fail: '[fail]',
  todo: '[todo]',
  skipped: '[skip]',
};

// ---- Items ----

type AnyItem = ItemView & Partial<ItemSummaryView>;

const phaseHours = (e: EstimateHours, phases: readonly (keyof EstimateHours)[] = ESTIMATE_PHASES) =>
  phases.map((phase) => `${phase} ${e[phase]} h`).join(' · ');

/**
 * DKT-365: the baseline (or, before the first Ready, the current) estimate,
 * and the phases a later re-estimate changed, or null. Shared by the ticket
 * page and the agent text.
 */
export function estimateParts(e: Estimate): { hours: string; reestimate: string | null } {
  const base = e.baseline ?? e;
  const changed = ESTIMATE_PHASES.filter((phase) => e.baseline && e.baseline[phase] !== e[phase]);
  return { hours: phaseHours(base), reestimate: changed.length ? phaseHours(e, changed) : null };
}

/** One line: `estimate: build 1 h · review 0.5 h · land 0.5 h (re-estimated by x: review 1 h)`. */
function estimateLine(e: Estimate): string {
  const { hours, reestimate } = estimateParts(e);
  const by = e.set_by ? `by ${e.set_by}` : null;
  const note = reestimate ? `re-estimated${by ? ` ${by}` : ''}: ${reestimate}` : by;
  return `${I1}estimate: ${hours}${note ? ` (${note})` : ''}`;
}

function leadName(lead: { client: string; label: string | null }): string {
  return lead.label ? `${lead.client}·${lead.label}` : lead.client;
}

/**
 * Decision 67: "implementation (inferred from story)", "implementation rollout",
 * "bug (jira: Defect)".
 */
function typeWords(item: {
  type?: string;
  type_inferred?: true;
  type_original?: string;
  rollout?: true;
}): string | null {
  if (!item.type) return null;
  const from = item.type_original?.toLowerCase();
  const note = item.type_inferred
    ? ` (inferred${from ? ` from ${from}` : ''})`
    : from && from !== item.type.toLowerCase()
      ? ` (was ${from})`
      : '';
  return `${item.type.toLowerCase()}${item.rollout ? ' rollout' : ''}${note}`;
}

function factsLine(item: AnyItem): string {
  const planned =
    item.planned_start || item.planned_end
      ? `planned ${item.planned_start ?? '…'}→${item.planned_end ?? '…'}${item.dates_set_by ? ` (${item.dates_set_by})` : ''}`
      : null;
  return join([
    typeWords(item),
    item.priority !== undefined ? `P${item.priority}` : null,
    item.status,
    item.archived ? 'archived' : null,
    item.epic ? `epic ${item.epic}${item.epic_title ? ` ${item.epic_title}` : ''}` : null,
    item.labels && item.labels.length > 0 ? `labels ${item.labels.join(', ')}` : null,
    planned,
    item.effort !== undefined && item.effort !== null
      ? `effort ${item.effort} ${EFFORT_UNIT}`
      : null,
    item.jira_key ? `jira ${item.jira_key}` : null,
    item.closed_by ? `closed by ${item.closed_by}` : null,
    `v${item.version}`,
  ]);
}

function leadLine(item: AnyItem, now: Date): string | null {
  if (!item.lead) return null;
  const lead = item.lead;
  const run = item.runs?.find((r) => r.run_id === lead.run_id);
  const line = `${I1}${join([
    `lead ${leadName(lead)} ${lead.run_state}`,
    `run ${lead.run_id}`,
    run?.lease_expires_at && lead.run_state !== 'parked'
      ? `lease until ${formatTime(run.lease_expires_at, now)}`
      : null,
  ])}`;
  return run ? [line, ...runRecoveryLines(run, now, `${I1}  `)].join('\n') : line;
}

// ---- Recovery: parking, workspaces, briefs, resources (MCP_SPEC §3, §5.4, §5.9) ----

/** `waiting on RCP-12, the coordinator, a person, until 11:00Z`, or null when nothing is named. */
export function waitingOnText(w: WaitingOn, now: Date): string | null {
  const parts = [
    ...(w.items ?? []),
    w.orchestrator ? 'the coordinator' : null,
    w.person ? 'a person' : null,
    w.until ? `until ${formatTime(w.until, now)}` : null,
  ].filter((p): p is string => !!p);
  return parts.length > 0 ? `waiting on ${parts.join(', ')}` : null;
}

/** `@ 4be1c09 (pushed)`, `@ 77aa001, pushed 6f00e12`, or `@ 77aa001, not pushed` (§7.13). */
function shaFacts(head: string | null, pushed: string | null): string | null {
  if (head && pushed && head === pushed) return `@ ${shortSha(head)} (pushed)`;
  if (head) return `@ ${shortSha(head)}, ${pushed ? `pushed ${shortSha(pushed)}` : 'not pushed'}`;
  return pushed ? `pushed ${shortSha(pushed)}` : null;
}

/** The workspace line: `ws <path> on <branch> @ <sha> (pushed) · dirty · at_risk`. */
export function workspaceText(
  ws: Workspace | RecoveryWorkspace,
  opts: { state?: boolean } = {},
): string {
  const where = ws.path ? `ws ${ws.path}` : 'ws (no path)';
  return join([
    [where, ws.branch ? `on ${ws.branch}` : null, shaFacts(ws.head_sha, ws.pushed_sha)]
      .filter(Boolean)
      .join(' '),
    ws.dirty === true ? 'dirty' : ws.dirty === false ? 'clean' : null,
    opts.state === false ? null : ws.state,
  ]);
}

/** One resource: `rsc_1 dev server :5173 · port 5173 · running` or `released 03:20`. */
export function resourceText(r: Resource, now: Date): string {
  const l = r.locator;
  const where = [
    l.port !== undefined ? `port ${l.port}` : null,
    l.pid !== undefined ? `pid ${l.pid}` : null,
    l.session_id ? `session ${l.session_id}` : null,
    l.container ? `container ${l.container}` : null,
    l.path ? `path ${l.path}` : null,
    l.host ? `host ${l.host}` : null,
  ];
  return join([
    `${r.id} ${truncate(r.label, 120)}`,
    r.kind,
    ...where,
    r.released_at
      ? `released ${formatTime(r.released_at, now)}${r.release_note ? ` "${truncate(r.release_note)}"` : ''}`
      : 'running',
  ]);
}

/** Decision 42: "activity since parked: 2 commits, 1 update, GF-12 cleared". */
export function activityText(a: RunActivity): string {
  const parts = [
    a.commits > 0 ? `${a.commits} ${a.commits === 1 ? 'commit' : 'commits'}` : null,
    a.events > 0 ? `${a.events} ${a.events === 1 ? 'update' : 'updates'}` : null,
    a.cleared_items.length > 0 ? `${a.cleared_items.join(', ')} cleared` : null,
  ].filter(Boolean);
  const head = a.kind === 'since_parked' ? 'activity since parked' : 'commits while silent';
  return `${head}: ${parts.join(', ')}`;
}

const ACTIVITY_STATE_WORDS: Record<CurrentActivity['state'], string> = {
  live: 'live',
  expected_wait: 'waiting',
  overdue: 'check-in overdue',
  on_hold: 'on hold',
  unknown: 'unknown',
};

/**
 * DKT-134: `now: waiting · ci · worker 17:40Z · check-in 18:00Z · worker next`,
 * then the latest declaration when the reading doesn't already show it.
 */
export function currentActivityText(a: CurrentActivity, now: Date = new Date()): string {
  const d = a.declared;
  const shown = d && a.source === d.source && a.at === d.at;
  return join([
    `now: ${ACTIVITY_STATE_WORDS[a.state]}${a.conflict ? ' (sources conflict)' : ''}`,
    a.phase,
    a.source && a.at ? `${a.source} ${formatTime(a.at, now)}` : null,
    a.due_at ? `check-in ${formatTime(a.due_at, now)}` : null,
    a.next_actor ? `${a.next_actor} next` : null,
    d && !shown
      ? `declared ${d.phase} by ${d.by} ${formatTime(d.at, now)}${d.due_at ? `, check-in ${formatTime(d.due_at, now)}` : ''}`
      : null,
  ]);
}

/** A time a park ends: today's clock, or the date and clock when it's another day. */
function parkClock(iso: string, now: Date): string {
  const clock = iso.slice(11, 16);
  return iso.slice(0, 10) === now.toISOString().slice(0, 10)
    ? `${clock}Z`
    : `${iso.slice(5, 10)} ${clock}Z`;
}

/** Decision 44: "Parked by orca until 14:20Z", or that it ran out and the run has a short lease. */
export function coordinatorParkText(park: CoordinatorPark, now: Date = new Date()): string {
  return park.ended_at
    ? `Park by ${park.by} ran out ${parkClock(park.ended_at, now)}: short lease, next call continues`
    : `Parked by ${park.by} until ${parkClock(park.until, now)}`;
}

/** Decision 45: "2h 13m", "40m", "3d 2h": how long a run has waited. */
export function waitedText(since: string, now: Date): string {
  const min = Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000));
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h}h ${min % 60}m` : `${h}h`;
  return h % 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${Math.floor(h / 24)}d`;
}

/** Decision 45: the wait card as compact lines (`park_run`, `get_context`). */
export function waitCardLines(c: WaitCard, now: Date, indent = ''): string[] {
  const named = [
    ...c.blockers.map((b) =>
      b.cleared
        ? `${b.id} cleared`
        : `${b.id} ${b.status}, clears when ${b.clears_when}${b.moves ? `, moves at ${b.moves}` : ''}`,
    ),
    c.more_blockers > 0 ? `+${c.more_blockers} more` : null,
    c.person ? 'a person' : null,
    c.coordinator ? 'the coordinator' : null,
    c.until ? `until ${parkClock(c.until, now)}` : null,
  ].filter((x): x is string => !!x);
  return [
    `${indent}wait: ${named.join(', ') || 'nothing named'}${SEP}waited ${waitedText(c.waited_since, now)} since ${parkClock(c.waited_since, now)}`,
    ...(c.blockers.length > 1
      ? [
          `${indent}  item waits clear only when every listed item clears; an until time is a separate wake`,
        ]
      : []),
    ...(c.coordinator
      ? [`${indent}  coordinator waits need an explicit relay; Docket cannot wake that session`]
      : []),
    ...(c.held_by
      ? [
          `${indent}  held by the owner's decision ${c.held_by.decision_id}: ${truncate(c.held_by.title)}`,
        ]
      : []),
    `${indent}  next: ${truncate(c.next_owner.name, 40)}: ${truncate(c.next_owner.step)}`,
    `${indent}  ${truncate(c.resumes_when)}`,
    ...(c.scope_hint ? [`${indent}  ${truncate(c.scope_hint)}`] : []),
    ...c.flags.map((f) => `${indent}  ! ${f.kind} on ${f.on}: ${truncate(f.step)}`),
  ];
}

/** The recovery facts under a run: parked, end reason, workspace, orchestrator, brief, resources. */
/** Decision 61: one line per item a partial exit left. */
function exitLeftLines(left: readonly ExitLeft[], indent: string): string[] {
  return left.map(
    (l, i) =>
      `${indent}${i + 1}. ${join([truncate(l.text), `why: ${truncate(l.why)}`, `needs: ${truncate(l.needs)}`, l.item])}`,
  );
}

/** Decision 61: how a run finished: `exit partial via park 11:20Z · 2 left` and its items. */
function exitLines(exit: ExitReport, now: Date, indent: string): string[] {
  const head = join([
    `exit ${exit.outcome} via ${exit.via} ${formatTime(exit.at, now)}`,
    exit.outcome === 'partial' ? `${exit.left.length} left` : null,
    exit.settled
      ? `settled: ${EXIT_SETTLE_TEXT[exit.settled.how]} by ${exit.settled.by}`
      : exit.outcome === 'partial'
        ? 'waiting on the producer'
        : null,
  ]);
  return [`${indent}${head}`, ...exitLeftLines(exit.left, `${indent}  `)];
}

function runRecoveryLines(run: Run, now: Date, indent: string): string[] {
  const out: string[] = [];
  if (run.exit) out.push(...exitLines(run.exit, now, indent));
  if (run.parked) {
    out.push(
      `${indent}${join([
        'parked',
        waitingOnText(run.parked.waiting_on, now),
        `since ${formatTime(run.parked.since, now)}`,
        run.parked.resume_ready ? 'ready to resume' : null,
        `reason: ${truncate(run.parked.reason)}`,
      ])}`,
    );
  }
  if (run.producer) out.push(`${indent}producer: ${run.producer}`);
  if (run.coordinator_park) out.push(`${indent}${coordinatorParkText(run.coordinator_park, now)}`);
  else if (run.status_update) {
    out.push(
      `${indent}status updated by ${run.status_update.by} ${formatTime(run.status_update.at, now)}`,
    );
  }
  if (run.activity) out.push(`${indent}${activityText(run.activity)}`);
  if (run.current_activity) out.push(`${indent}${currentActivityText(run.current_activity, now)}`);
  if (run.end_reason && run.end_reason !== run.run_state)
    out.push(`${indent}ended: ${run.end_reason}`);
  if (run.workspace) out.push(`${indent}${workspaceText(run.workspace)}`);
  const refs = join([
    run.orchestrator
      ? `orchestrator ${[run.orchestrator.name, run.orchestrator.dispatch_id, run.orchestrator.task_id, run.orchestrator.run_id].filter(Boolean).join(' ')}`
      : null,
    run.brief_document_version_id ? `brief ${run.brief_document_version_id}` : null,
  ]);
  if (refs) out.push(`${indent}${refs}`);
  if (run.resources.length > 0) {
    out.push(
      `${indent}resources:`,
      ...run.resources.map((r) => `${indent}- ${resourceText(r, now)}`),
    );
  }
  if (run.external !== undefined && Object.keys(run.external).length > 0) {
    out.push(`${indent}external: ${JSON.stringify(run.external)}`);
  }
  return out;
}

/** `Item.resume`: where to pick the work up. */
function resumeLine(resume: ItemResume): string {
  return `${I1}${join([
    'resume:',
    resume.workspace ? workspaceText(resume.workspace) : 'no workspace recorded',
    resume.last_pushed_sha ? `last pushed ${shortSha(resume.last_pushed_sha)}` : null,
    resume.last_end_reason ? `last run ${resume.last_end_reason}` : null,
    resume.brief_document_version_id ? `brief ${resume.brief_document_version_id}` : null,
    resume.unreleased_resources > 0
      ? `${resume.unreleased_resources} unreleased resource${resume.unreleased_resources === 1 ? '' : 's'}`
      : null,
  ]).replace('resume: · ', 'resume: ')}`;
}

const blockerRef = (l: LinkRef) =>
  `${l.id} ${l.status}${l.waiting_for ? ` waiting for ${l.waiting_for}` : ''}${l.merge_detail ? ' · ' + l.merge_detail : ''} (${l.reason || 'no reason given'})`;

function linksLine(item: AnyItem): string | null {
  const hasLinks = item.links !== undefined;
  if (!hasLinks && item.blocked_by === undefined) return null;
  const blockers = hasLinks
    ? item.links!.blocked_by.filter((l) => l.cleared !== true).map(blockerRef)
    : (item.blocked_by ?? []);
  const parts = [`blocked_by: ${blockers.length > 0 ? blockers.join(', ') : 'none'}`];
  if (hasLinks) {
    const cleared = item.links!.blocked_by.filter((l) => l.cleared && l.merge_detail);
    if (cleared.length) parts.push('cleared: ' + cleared.map(blockerRef).join(', '));
    if (item.links!.blocks.length > 0) {
      parts.push(
        `blocks: ${item.links!.blocks.map((l) => `${l.id} ${l.status} (${l.reason || 'no reason given'})`).join(', ')}`,
      );
    }
    if (item.links!.relates.length > 0) {
      parts.push(
        `relates: ${item.links!.relates.map((l) => `${l.id} (${l.reason || 'no reason given'})`).join(', ')}`,
      );
    }
  } else if (item.unblocks) {
    parts.push(`unblocks ${item.unblocks}`);
  }
  return `${I1}${parts.join(SEP)}`;
}

const subagentLine = (s: WorkStep['subagents'][number], indent = I3) =>
  `${indent}${s.provenance} ${s.name}: ${s.outcome}${s.evidence ? `${SEP}${s.evidence}` : ''}`;

/**
 * One checklist step. Details (decision 33; MCP_SPEC §5.12) show as a
 * `· details` marker, except where the read carries them (`get_item` view
 * `full`), which prints them in full under the step.
 */
function stepLines(step: WorkStep): string[] {
  const details = typeof step.details_md === 'string' ? step.details_md : null;
  const head = join([
    `${I1}- ${STEP_MARKERS[step.state]} ${step.id} ${step.text}`,
    step.was_text ? `was: ${step.was_text}` : null,
    step.change_reason ? `why: ${step.change_reason}` : null,
    step.from_review ? `from review round ${step.from_review.round}` : null,
    step.added_by === 'owner' ? 'by owner' : null,
    step.source ? `source ${step.source}` : null,
    step.has_details && details === null ? 'details' : null,
  ]);
  const subs = step.subagents.map((s) => subagentLine(s));
  const body =
    details !== null
      ? [`${I3}details:`, ...details.split(/\r?\n/).map((l) => (l ? `${I3}  ${l}` : ''))]
      : [];
  return [head, ...subs, ...body];
}

/** A get_step history entry: `<time> <who> <change>: <from> → <to> · <note>`. */
function historyLine(h: StepHistoryEntry, now: Date): string {
  const move =
    h.from != null || h.to != null
      ? `: ${h.from != null ? `${truncate(h.from, 120)} → ` : ''}${h.to != null ? truncate(h.to, 120) : 'none'}`
      : '';
  return join([`${I1}- ${formatTime(h.at, now)} ${h.by} ${h.change}${move}`, h.note]);
}

function checkLine(check: Check): string {
  return join([
    `${I1}- ${CHECK_MARKERS[check.state]} ${check.id} ${check.text}`,
    check.provenance !== 'agent' ? check.provenance : null,
    check.evidence,
    check.added_by === 'owner' ? 'by owner' : null,
  ]);
}

function humanReviewLine(hr: HumanReviewItem, now: Date): string {
  const last = hr.last_decision;
  return join([
    `${I1}- [${hr.state}] ${hr.id} ${hr.text}`,
    `by ${hr.added_by === 'owner' ? 'owner' : (hr.added_by_client ?? 'agent')}`,
    hr.locked ? 'locked' : null,
    last
      ? `last: ${last.kind} round ${last.round} ${formatTime(last.at, now)}${last.note ? ` "${truncate(last.note)}"` : ''}`
      : null,
    hr.follow_up_item_id ? `follow-up ${hr.follow_up_item_id}` : null,
  ]);
}

function runLine(run: Run, now: Date): string {
  const head = join([
    `${I1}- ${run.run_id} ${leadName(run)} ${run.run_state}`,
    run.is_lead ? 'lead' : null,
    run.parent_run_id ? `child of ${run.parent_run_id}` : null,
    run.lease_expires_at && !['finished', 'failed', 'interrupted', 'parked'].includes(run.run_state)
      ? `lease until ${formatTime(run.lease_expires_at, now)}`
      : null,
    run.summary ? truncate(run.summary) : null,
    run.error ? `error: ${truncate(run.error)}` : null,
  ]);
  return [head, ...runRecoveryLines(run, now, `${I1}    `)].join('\n');
}

const isOpenRun = (state: string) => (OPEN_RUN_STATES as readonly string[]).includes(state);

/** What a question says about itself after its text. Needed now, or answered, says nothing. */
const ASKED_STATE: Partial<Record<NonNullable<AgentQuestion['state']>, string>> = {
  waiting: 'can wait',
  discussion: 'the owner is discussing it',
};

/** A question, and its answer in full: an agent that only gets the text has nothing else. */
function askedLines(
  q: AgentQuestion,
  now: Date,
  opts: {
    lead?: string;
    indent?: string;
    times?: boolean;
    answeredAt?: boolean;
    text?: string;
  } = {},
): string[] {
  const { lead = 'question: ', indent = I1, times = true, text = q.text } = opts;
  const { answeredAt = times } = opts;
  const head = join([
    `${indent}${lead}${q.id} ${text}`,
    times ? `asked ${formatTime(q.asked_at, now)}` : null,
    (q.state && ASKED_STATE[q.state]) ?? null,
    q.reach ? `reach ${q.reach}` : null,
  ]);
  // DKT-608: what the owner wrote when they chose *Let's discuss*, for the agent that may read it.
  if (!q.answered_at)
    return q.discussion?.text ? [head, `${indent}  the owner wrote: ${q.discussion.text}`] : [head];
  const at = formatTime(q.answered_at, now);
  return [
    head,
    q.answer === null
      ? `${indent}  answered ${at}; only its own agent gets the answer`
      : `${indent}  answer: ${q.answer}${answeredAt ? `${SEP}${at}` : ''}`,
  ];
}

/** Every question of an item, one after the other. */
const askedList = (
  questions: AgentQuestion[],
  now: Date,
  opts: { indent?: string; times?: boolean; text?: (q: AgentQuestion) => string } = {},
): string[] => {
  const { indent = I1, times, text = (q: AgentQuestion) => q.text } = opts;
  return [
    `${indent}questions:`,
    ...questions.flatMap((q) => askedLines(q, now, { lead: '- ', indent, times, text: text(q) })),
  ];
};

function questionLines(item: AnyItem, now: Date): string[] {
  const out = askedOrNone(item, now);
  if (item.unread_answers)
    out.push(
      `${I1}not shown: ${item.unread_answers} ready answer${item.unread_answers === 1 ? '' : 's'}; read with get_item ${item.id}`,
    );
  return out;
}

function askedOrNone(item: AnyItem, now: Date): string[] {
  const out: string[] = [];
  // Summary view: say whether they exist, without delivering them.
  if (item.has_open_question !== undefined || item.unread_owner_notes_count !== undefined) {
    const q = item.has_open_question ? 'open, read it with get_item' : 'none';
    const n = item.unread_owner_notes_count ? String(item.unread_owner_notes_count) : 'none';
    return [`${I1}question: ${q}${SEP}notes_unread: ${n}`];
  }
  const hasQ = item.open_question !== undefined;
  const hasN = item.unread_owner_notes !== undefined;
  if (!hasQ && !hasN) return out;
  const q = item.open_question ?? null;
  const notes = item.unread_owner_notes ?? [];
  if (!q && notes.length === 0) {
    return [`${I1}${join([hasQ ? 'question: none' : null, hasN ? 'notes_unread: none' : null])}`];
  }
  if (hasQ) {
    if (item.questions) {
      out.push(...askedList(item.questions, now));
    } else if (q) {
      out.push(...askedLines(q, now));
    } else {
      out.push(`${I1}question: none`);
    }
  }
  if (hasN) {
    if (notes.length === 0) out.push(`${I1}notes_unread: none`);
    else {
      out.push(`${I1}notes_unread:`);
      for (const n of notes) out.push(`${I1}- ${formatTime(n.at, now)} ${n.text}`);
    }
  }
  return out;
}

/**
 * An item, as `get_item` returns it. Works for every view and for
 * `fields`-trimmed items: each section appears only when its fields are present.
 */
/**
 * Decision 58: a ticket's known gaps, each with how it was settled. `toShape`
 * is get_context's prominent heading for the implementer.
 */
export function knownGapLines(k: KnownGaps, toShape = false): string[] {
  const approval = k.approved ? `approved by the owner ${k.approved.decision_id}` : 'not approved';
  const head = toShape
    ? `known gaps to shape (${k.open} open${SEP}${approval}; record how each was settled with update_item known_gaps):`
    : `${I1}known gaps (${k.open} open${SEP}${approval}):`;
  return [
    head,
    ...k.gaps.map(
      (g) =>
        `${I1}${g.n}. ${g.gap}${g.reason ? `${SEP}reason: ${g.reason}` : ''}${g.settlement_plan ? `${SEP}plan: ${g.settlement_plan}` : ''}${SEP}${g.settled ? `settled: ${g.settled}` : 'open'}${g.approved ? `${SEP}approved ${g.approved.decision_id}` : ''}`,
    ),
  ];
}

/** Bugs listed on the Release's context before "+N more". */
const RELEASE_BUGS_SHOWN = 5;

/**
 * Decision 67 (and 64's bugs): on an epic's Release, the other open tickets in
 * the epic that keep it from Review and Done, its open bugs, and the ways forward.
 */
export function releaseHoldLines(h: ReleaseHold): string[] {
  const n = h.open_bugs.length;
  const more = h.left - h.waiting_on.length;
  return [
    `release held: the Release of ${h.epic} waits for ${ticketCount(h.left)} to finish: ${h.waiting_on.join(', ')}${more > 0 ? ` +${more} more` : ''}; Review and Done are refused until each is settled: ${RELEASE_WAYS_FORWARD.join('; ')}${n > 0 ? `. ${bugCount(n)} open:` : ''}`,
    ...h.open_bugs
      .slice(0, RELEASE_BUGS_SHOWN)
      .map((b) => `${I1}- ${b.id} ${b.status}${SEP}${truncate(b.title, 60)}`),
    ...(n > RELEASE_BUGS_SHOWN ? [`${I1}+${n - RELEASE_BUGS_SHOWN} more`] : []),
  ];
}

/** Mid-flight tickets listed on an epic's context before "+N more". */
const MIDFLIGHT_SHOWN = 10;
const SET_REASON = 'set it with update_item midflight_reason and midflight_note';

/**
 * DKT-60 FR-405: an epic's tickets added mid-flight with their reasons, or a
 * ticket's own line. A default says to confirm it; none says how to set one.
 */
export function midflightLines(m: EpicMidflight, ticket: string | null): string[] {
  const reasonText = (t: EpicMidflight['added'][number]) =>
    t.reason
      ? `${t.reason}${t.reason_default ? ' (default; confirm or change it)' : ''}: ${truncate(t.note ?? '', 120)}`
      : `no reason yet; ${SET_REASON}`;
  const selfText = (t: EpicMidflight['added'][number]) =>
    t.self_readied
      ? `${SEP}readied by its creator ${t.self_readied.label}, not yet acknowledged by the owner`
      : '';
  const own = ticket ? m.added.find((t) => t.id === ticket) : undefined;
  if (own)
    return [
      `${I1}mid-flight: added after its epic started${SEP}${reasonText(own)}${selfText(own)}`,
    ];
  const n = m.unclassified ?? 0;
  return [
    `${I1}mid-flight: ${ticketCount(m.added.length)} added since it started${n > 0 ? `${SEP}${n} without a reason, holding the Release` : ''}:`,
    ...m.added
      .slice(0, MIDFLIGHT_SHOWN)
      .map(
        (t) =>
          `${I1}- ${t.id} ${t.untriaged ? 'untriaged' : t.status}${SEP}${reasonText(t)}${selfText(t)}`,
      ),
    ...(m.added.length > MIDFLIGHT_SHOWN ? [`${I1}+${m.added.length - MIDFLIGHT_SHOWN} more`] : []),
  ];
}

/**
 * DKT-60 FR-405: an epic's postmortem: mid-flight counts, signals, each
 * lesson with its proposal state and recurring mark, and the planning misses
 * nothing answers yet. `null`: started, not written yet.
 */
export function postmortemLines(pm: EpicPostmortem | null, epic: string): string[] {
  if (!pm)
    return [
      `${I1}postmortem: not written yet; the Release waits for it (update_item { id: ${epic}, postmortem } in the Release run; {} when there is nothing to report)`,
    ];
  const counts = Object.entries(pm.midflight)
    .filter(([, n]) => n > 0)
    .map(([r, n]) => `${n} ${r === 'none' ? 'without a reason' : midflightReasonWords(r)}`);
  const signals = Object.entries(pm.signals).map(([k, n]) => `${k.replace(/_/g, ' ')} ${n}`);
  const head = [
    `${I1}postmortem by ${pm.set_by}`,
    counts.length ? `mid-flight: ${counts.join(', ')}` : 'nothing added mid-flight',
    `coverage gaps ${pm.coverage_gaps}`,
    ...(signals.length ? [`signals: ${signals.join(', ')}`] : []),
  ].join(SEP);
  const lessons = pm.lessons.map((l, i) => {
    const tags = l.tags.length ? `; ${l.tags.join(', ')}` : '';
    const route =
      l.route === 'project'
        ? `project ${l.proposal_id} ${l.proposal_state ?? 'not found'}`
        : 'note';
    const ev = l.evidence.length ? ` (evidence ${l.evidence.join(', ')})` : '';
    const rec = l.recurring ? `${SEP}recurring, also in ${(l.recurring_in ?? []).join(', ')}` : '';
    return `${I1}- lesson ${i + 1} [${l.cause_step}${tags}] ${route}: ${truncate(l.text, 200)}${ev}${rec}`;
  });
  const answers = pm.answers.map((a) =>
    a.lesson ? `${a.item} lesson ${a.lesson}` : `${a.item}: ${truncate(a.reason ?? '', 80)}`,
  );
  const left = pm.unanswered ?? [];
  return [
    head,
    ...(pm.lessons.length ? lessons : [`${I1}- no lessons`]),
    ...(answers.length ? [`${I1}answers: ${answers.join('; ')}`] : []),
    ...(left.length
      ? [
          `${I1}not answered, holding the Release: ${left.join(', ')} (name each in a lesson's evidence or answer it)`,
        ]
      : []),
  ];
}

/**
 * Decision 65: "needs shaping: no outcome and shared changes not declared ·
 * the owner asked: …", and how to shape it.
 */
const SHAPING_HEAD = `${I1}needs shaping: `;

export function shapingLine(n: NeedsShaping): string {
  return `${I1}${join([
    needsShapingText(n).replace('Needs shaping', 'needs shaping'),
    n.asked_by === 'owner' ? `the owner asked${n.note ? `: ${truncate(n.note)}` : ''}` : null,
    'shape it: outcome_md and acceptance with update_item, shared changes with declare_shared_changes (or none)',
  ])}`;
}

export function renderItem(
  item: AnyItem,
  opts: RenderOptions & { view?: 'summary' | 'standard' | 'full' } = {},
): string {
  const now = opts.now ?? new Date();
  const view = opts.view ?? 'standard';
  const lines: string[] = [item.title !== undefined ? `${item.id} ${item.title}` : item.id];
  lines.push(`${I1}${factsLine(item)}`);
  if (item.estimate) lines.push(estimateLine(item.estimate));
  if (item.workflow_state) lines.push(`${I1}${workflowStateText(item.workflow_state)}`);
  const lead = leadLine(item, now);
  if (lead) lines.push(lead);
  const links = linksLine(item);
  if (links) lines.push(links);
  if (item.split_from) lines.push(`${I1}split from: ${item.split_from}`);
  if (item.split_into?.length) lines.push(`${I1}split into: ${item.split_into.join(', ')}`);

  if (item.description_md) lines.push(...block('description', item.description_md));
  if (item.outcome_md) lines.push(...block('outcome', item.outcome_md));
  if (item.acceptance && item.acceptance.length > 0) {
    lines.push(`${I1}acceptance:`, ...item.acceptance.map((a) => `${I1}- ${a}`));
  }
  if (item.known_gaps) lines.push(...knownGapLines(item.known_gaps));
  if (item.owner_steps?.length)
    lines.push(
      `${I1}owner steps:`,
      ...item.owner_steps.map(
        (step) =>
          `${I1}- ${step.kind}: ${step.text} · ${step.target} · ${step.source}${step.declared_by ? ` by ${step.declared_by}` : ''}`,
      ),
    );
  if (item.needs_shaping) lines.push(shapingLine(item.needs_shaping));

  if (item.counts) {
    const c = item.counts;
    const hr = item.human_review
      ? Object.entries(item.human_review)
          .filter(([, n]) => n > 0)
          .map(([state, n]) => `${state} ${n}`)
          .join(' ')
      : '';
    lines.push(
      `${I1}${join([
        `work ${c.work_done}/${c.work_total} done`,
        `checks ${c.checks_pass}/${c.checks_total} pass`,
        hr ? `human_review ${hr}` : null,
      ])}`,
    );
  }

  const cl = item.checklist;
  if (cl) {
    if (cl.work.length > 0) {
      const done = cl.work.filter((s) => s.state === 'done').length;
      lines.push(`${I1}work (plan v${cl.plan_version}${SEP}${done}/${cl.work.length} done):`);
      for (const s of cl.work) lines.push(...stepLines(s));
    }
    if (cl.checks.length > 0) {
      const pass = cl.checks.filter((c) => c.state === 'pass').length;
      lines.push(`${I1}checks (${pass}/${cl.checks.length} pass):`);
      for (const c of cl.checks) lines.push(checkLine(c));
    }
    if (cl.human_review.length > 0) {
      lines.push(`${I1}human_review:`);
      for (const h of cl.human_review) lines.push(humanReviewLine(h, now));
    } else if (cl.reviewed_with_epic) {
      lines.push(`${I1}human_review: reviewed with epic ${cl.reviewed_with_epic}`);
    }
  }

  if (item.decisions && item.decisions.length > 0) {
    const ref = (d: { id: string; title: string; authority: string }) =>
      `${d.id} ${d.title} (${d.authority})`;
    if (item.decisions.length === 1) lines.push(`${I1}decisions: ${ref(item.decisions[0]!)}`);
    else lines.push(`${I1}decisions:`, ...item.decisions.map((d) => `${I1}- ${ref(d)}`));
  }

  lines.push(...questionLines(item, now));
  if (item.resume) lines.push(resumeLine(item.resume));
  if (item.producer_hold) {
    const h = item.producer_hold;
    lines.push(
      `${I1}between workers: producer ${h.producer} holds it until ${formatTime(h.until, now)}${h.last_worker ? `${SEP}last worker ${h.last_worker}` : ''}`,
    );
  }

  if (item.documents && item.documents.length > 0) {
    lines.push(
      `${I1}docs: ${item.documents.map((d) => `${d.name} v${d.latest.version_no}`).join(', ')}`,
    );
  }

  if (item.runs) {
    const leadId = item.lead?.run_id;
    const others = item.runs.filter(
      (r) => r.run_id !== leadId && (view === 'full' || isOpenRun(r.run_state)),
    );
    if (others.length > 0) lines.push(`${I1}runs:`, ...others.map((r) => runLine(r, now)));
  }
  if (item.packets && item.packets.length > 0) {
    lines.push(
      `${I1}packets: ${item.packets
        .map(
          (p) =>
            `${p.packet_id} round ${p.round} ${p.state}${p.stale ? ' stale' : ''} built ${shortSha(p.built_from_commit)}`,
        )
        .join(', ')}`,
    );
  }
  if (item.commits && item.commits.length > 0) {
    lines.push(
      `${I1}commits: ${item.commits
        .map((c) => [shortSha(c.sha), c.branch, formatTime(c.at, now)].filter(Boolean).join(' '))
        .join(', ')}`,
    );
  }
  if (item.artifacts && item.artifacts.length > 0) {
    lines.push(`${I1}artifacts:`);
    for (const a of item.artifacts)
      lines.push(`${I1}- ${join([`${a.kind} ${a.label}`, a.state, a.url])}`);
  }
  if (item.recent_events && item.recent_events.length > 0) {
    lines.push(`${I1}activity:`);
    for (const e of item.recent_events) {
      lines.push(`${I1}- ${formatTime(e.at, now)} ${e.actor} ${e.type} ${truncate(e.summary)}`);
    }
  }
  return lines.join('\n');
}

/** One `search_items` row (§3.1 "Search results"). */
export function renderItemRow(item: ItemSummaryView, _opts: RenderOptions = {}): string {
  return join([
    item.title !== undefined ? `${item.id} ${truncate(item.title)}` : item.id,
    typeWords(item),
    item.priority !== undefined ? `P${item.priority}` : null,
    item.status,
    item.blocked && item.blocked_by && item.blocked_by.length > 0
      ? `blocked by ${item.blocked_by.join(', ')}`
      : item.blocked
        ? 'blocked'
        : null,
    item.lead ? `lead ${leadName(item.lead)} ${item.lead.run_state}` : null,
    item.archived ? 'archived' : null,
    item.needs_shaping ? 'needs shaping' : null,
    item.workflow_state
      ? `workflow ${item.workflow_state.substatus}→${item.workflow_state.next_owner ?? 'done'}`
      : null,
    item.unblocks ? `unblocks ${item.unblocks}` : null,
    `v${item.version}`,
  ]);
}

function workflowStateText(state: NonNullable<ItemSummaryView['workflow_state']>): string {
  return `workflow ${state.phase}/${state.substatus}; next ${state.next_owner ?? 'none'}${state.next_action ? `: ${state.next_action}` : ''}${state.pr_fact_source ? `; PR facts ${state.pr_fact_source}` : ''}${state.flags.disagrees ? '; disagrees' : ''}${state.token ? `; token ${state.token}` : ''}`;
}

// ---- Decisions, context, events ----

function decisionRow(d: DecisionRecord): string {
  const scope =
    d.scope.kind === 'project' ? 'project' : `${d.scope.kind} ${d.scope.id ?? ''}`.trim();
  // DKT-60 FR-406: a relayed owner instruction is marked until the owner confirms it.
  const authority =
    d.provenance === 'relayed' && d.authority !== 'owner' ? 'relayed, unconfirmed' : d.authority;
  return join([
    `${d.id} ${d.title} (${authority})`,
    `v${d.version}`,
    `owner source ${d.source_event_seq ?? 'unverified'}`,
    d.status !== 'active' ? d.status : null,
    d.building_ticket_id
      ? `build ${d.building_ticket_id} · ${d.build_state?.replaceAll('_', ' ')}`
      : null,
    scope,
  ]);
}

function eventRow(e: EventRow, now: Date): string {
  return [e.cursor, formatTime(e.at, now), e.actor, e.item_id, e.type, truncate(e.summary)]
    .filter(Boolean)
    .join(' ');
}

/** A context's questions and unread note count; either may be left out (DKT-571). */
function contextQuestionLines(
  it: Pick<ContextBundle['item'], 'open_question' | 'questions'> & {
    unread_owner_notes?: number;
  },
  now: Date,
  questions: boolean,
  notes: boolean,
): string[] {
  const unread = `notes_unread: ${it.unread_owner_notes || 'none'}`;
  const q = it.open_question;
  if (!questions) return notes ? [`${I1}${unread}`] : [];
  if (!q) return [`${I1}${join(['question: none', notes ? unread : null])}`];
  return [
    ...(it.questions ? askedList(it.questions, now) : askedLines(q, now, { answeredAt: false })),
    ...(notes ? [`${I1}${unread}`] : []),
  ];
}

/** A context's decisions, typed grants and grant holds. */
function contextDecisionLines(
  ctx: Pick<ContextBundle, 'grants' | 'grant_rejections'> & {
    decisions?: ContextBundle['decisions'];
  },
  now: Date,
): string[] {
  const lines: string[] = [];
  if (ctx.decisions && ctx.decisions.length > 0) {
    lines.push('decisions:');
    for (const d of ctx.decisions) {
      lines.push(`${I1}- ${decisionRow(d)}`);
      lines.push(
        ...d.decision_md
          .trim()
          .split(/\r?\n/)
          .map((l) => `${I1}    ${l}`),
      );
      if (d.rationale_md) lines.push(...block('why', d.rationale_md, `${I1}    `));
    }
  }
  if (ctx.grants && ctx.grants.length > 0) {
    lines.push('typed owner grants:');
    for (const grant of ctx.grants) {
      lines.push(
        `${I1}- ${grant.id} ${grant.operation} in ${grant.environment}; expires ${formatTime(grant.expires_at, now)}; uses ${grant.uses_taken}/${grant.max_uses}`,
      );
    }
  }
  if (ctx.grant_rejections && ctx.grant_rejections.items.length > 0) {
    lines.push('typed grant holds:');
    for (const hold of ctx.grant_rejections.items)
      lines.push(`${I1}- ${hold.grant_id}: ${hold.reason}`);
    if (ctx.grant_rejections.truncated)
      lines.push(`${I1}- more held grants; read a larger context`);
  }
  return lines;
}

/** A context's blockers, wait kind and dependents. */
function contextLinkLines(
  ctx: Pick<ContextBundle, 'blockers' | 'dependents' | 'wait_kind'>,
): string[] {
  const lines = [ctx.blockers.length > 0 ? 'blocked_by:' : 'blocked_by: none'];
  for (const b of ctx.blockers) {
    lines.push(
      `${I1}- ${join([
        `${b.id} ${b.title}`,
        b.status,
        b.cleared ? 'cleared' : b.waiting_for ? `waiting for ${b.waiting_for}` : null,
        b.merge_detail,
        b.outcome_first_line ? truncate(b.outcome_first_line) : null,
      ])}`,
    );
  }
  // Decision 57: Queued, Blocked (and why) or Held, right under its blockers.
  if (ctx.wait_kind) lines.push(`wait_kind: ${ctx.wait_kind.kind}${SEP}${ctx.wait_kind.text}`);
  if (ctx.dependents.length > 0) {
    lines.push(`blocks: ${ctx.dependents.map((d) => `${d.id} ${d.status}`).join(', ')}`);
  }
  return lines;
}

/** The step to work on, with its details (decision 33). */
function contextStepLines(id: string, st: ContextBundle['current_step']): string[] {
  if (!st) return [];
  const lines = [
    `step: ${join([
      `${st.id} ${st.text}`,
      st.state,
      st.source ? `source ${st.source}` : null,
      st.details_md !== null || st.truncated ? `details v${st.details_version}` : null,
    ])}`,
  ];
  if (st.details_md?.trim())
    lines.push(
      ...st.details_md
        .trimEnd()
        .split(/\r?\n/)
        .map((l) => `${I1}${l}`),
    );
  if (st.truncated) lines.push(`${I1}…truncated; read it with get_step ${id} ${st.id}`);
  return lines;
}

/** DKT-571: the parts of a changes-only reply, in the order the server sends them. */
const PART_ORDER = ['answers', 'decisions', 'notes', 'checks', 'links'] as const;
const ITEM_PART: Record<string, (typeof PART_ORDER)[number]> = {
  open_question: 'answers',
  questions: 'answers',
  decisions: 'decisions',
  unread_owner_notes: 'notes',
  checklist: 'checks',
  links: 'links',
  artifacts: 'links',
  commits: 'links',
};
const CONTEXT_PART: Record<string, (typeof PART_ORDER)[number]> = {
  decisions: 'decisions',
  grants: 'decisions',
  grant_rejections: 'decisions',
  current_step: 'checks',
  blockers: 'links',
  dependents: 'links',
  wait_kind: 'links',
};

/** The parts a reply carries, named by its fields; a reply with none changed only its status. */
function partNames(keys: string[], map: Record<string, (typeof PART_ORDER)[number]>): string {
  const found = new Set(keys.map((k) => map[k]).filter(Boolean));
  const names = PART_ORDER.filter((part) => found.has(part));
  return names.length > 0 ? names.join(', ') : 'status';
}

/** The head of a changes-only reply: what changed since the agent's token, and the new state. */
function changedHead(
  known: unknown,
  parts: string,
  r: {
    token: string;
    workflow_state?: { substatus: string };
    changed_tickets?: { id: string; title: string; status: string; substatus: string }[];
  },
): string[] {
  return [
    `changed since ${typeof known === 'string' ? known : 'your token'}: ${parts}`,
    `workflow ${r.workflow_state!.substatus}; token ${r.token}`,
    ...(r.changed_tickets ?? []).map((t) => `${t.id} ${t.title}: ${t.status}/${t.substatus}`),
  ];
}

/** DKT-571: the parts of a context that changed, each as the full context shows it. */
export function renderContextParts(ctx: ContextParts, opts: RenderOptions = {}): string[] {
  const now = opts.now ?? new Date();
  const it = ctx.item;
  const lines = [
    `${it.id} ${it.title}`,
    `${I1}${join([it.type.toLowerCase(), `P${it.priority}`, it.status, `v${it.version}`])}`,
    ...contextQuestionLines(
      { open_question: it.open_question ?? null, ...it },
      now,
      it.open_question !== undefined,
      it.unread_owner_notes !== undefined,
    ),
    ...contextDecisionLines(ctx, now),
    ...(ctx.blockers && ctx.dependents
      ? contextLinkLines({ ...ctx, blockers: ctx.blockers, dependents: ctx.dependents })
      : []),
    ...(ctx.current_step !== undefined
      ? ctx.current_step
        ? contextStepLines(it.id, ctx.current_step)
        : ['step: none']
      : []),
    ...(ctx.truncated_sections ?? []).map((m) => `…truncated; ${m}`),
  ];
  return lines;
}

/** A context bundle, in the BUILD_SPEC §5.15 priority order. */
export function renderContext(ctx: ContextBundle, opts: RenderOptions = {}): string {
  const now = opts.now ?? new Date();
  const it = ctx.item;
  const lines = [
    fillSummary(TOOL_SUMMARIES.get_context, { id: it.id, title: it.title, budget: ctx.budget }),
    // Decision 53: first, so a budget can't cut it.
    ...(ctx.paused ? [`paused: ${ctx.paused}`] : []),
    // DKT-60 FR-103: the switches, in the header, so a budget can't cut them either.
    ...(ctx.rules ? [`rules: ${ctx.rules}`] : []),
    `${I1}${join([it.type.toLowerCase(), `P${it.priority}`, it.status, `v${it.version}`])}`,
  ];
  if (it.estimate) lines.push(estimateLine(it.estimate));
  if (ctx.workflow_state) lines.push(`${I1}${workflowStateText(ctx.workflow_state)}`);
  if (it.outcome_md) lines.push(...block('outcome', it.outcome_md));
  if (it.acceptance.length > 0)
    lines.push(`${I1}acceptance:`, ...it.acceptance.map((a) => `${I1}- ${a}`));
  // Decision 58: right under the acceptance, never cut.
  if (ctx.known_gaps) lines.push(...knownGapLines(ctx.known_gaps, true));
  if (ctx.owner_steps?.length)
    lines.push(
      `${I1}owner steps (${ctx.owner_steps.length}/${ctx.owner_steps_total ?? ctx.owner_steps.length}; get_item for all):`,
      ...ctx.owner_steps.map(
        (step) => `${I1}- ${step.kind}: ${step.text} · ${step.target} · ${step.source}`,
      ),
    );
  // Decision 64: the finish line's open bugs, before anything else is worked on.
  if (ctx.release_hold) lines.push(...releaseHoldLines(ctx.release_hold));
  // DKT-60 FR-405: why each ticket joined the started epic.
  if (ctx.midflight)
    lines.push(...midflightLines(ctx.midflight, it.type === 'Epic' ? null : it.id));
  // DKT-60 FR-405: the epic's postmortem.
  if (ctx.postmortem !== undefined) lines.push(...postmortemLines(ctx.postmortem, it.id));
  // DKT-153: the owner's planning request on the epic.
  if (ctx.planning_request) {
    const p = ctx.planning_request;
    lines.push(
      `${I1}${join([
        p.picked_up_by
          ? `planning request: picked up by ${p.picked_up_by} ${formatTime(p.picked_up_at ?? p.at, now)}`
          : `planning request: the owner asked ${formatTime(p.at, now)}; waiting for a producer to claim_lead ${it.id}`,
        p.note ? `note: ${p.note}` : null,
      ])}`,
    );
  }
  if (ctx.planning_steps)
    lines.push(
      `${I1}planning steps:`,
      ...ctx.planning_steps.map(
        (step) => `${I1}- ${step.title}: ${step.state}; ${step.reason ?? step.evidence}`,
      ),
    );
  // Decision 61: what the last lead left, never cut.
  if (ctx.finished_partly) {
    const p = ctx.finished_partly;
    lines.push(
      `${I1}${finishedPartlyText(p.left.length).toLowerCase()} by ${p.label ?? p.run_id} (${p.via} ${formatTime(p.at, now)}); settle each before closing as Done:`,
      ...exitLeftLines(p.left, `${I1}  `),
    );
  }
  lines.push(...contextQuestionLines(it, now, true, true));
  lines.push(...contextDecisionLines(ctx, now));
  if (ctx.epic) {
    lines.push(`epic ${ctx.epic.id} ${ctx.epic.title}`);
    if (ctx.epic.outcome_md) lines.push(...block('outcome', ctx.epic.outcome_md));
  }
  if (ctx.labels.length > 0) {
    lines.push('labels:');
    for (const l of ctx.labels) lines.push(...block(`- ${l.name}`, l.brief_md || '(no brief)'));
  }
  lines.push(...contextLinkLines(ctx));
  // Decision 45: what its parked lead waits for, and the parked runs this item would free.
  if (ctx.wait) lines.push(...waitCardLines(ctx.wait, now));
  if (ctx.waiting_runs) {
    const w = ctx.waiting_runs;
    lines.push(
      `unblocks waiting runs: ${w.rows
        .map(
          (x) =>
            `${x.item_id} ${x.run_id}${x.label ? ` ${truncate(x.label, 20)}` : ''} waited ${waitedText(x.waited_since, now)}${x.via ? ` via ${x.via}` : ''}`,
        )
        .join(', ')}${w.total > w.rows.length ? ` +${w.total - w.rows.length} more` : ''}`,
    );
  }
  // Section 4b (decision 33): the step to work on, with its details.
  lines.push(...contextStepLines(it.id, ctx.current_step));
  if (ctx.pending_proposals?.rows.length) {
    lines.push('pending agent-file proposals:');
    for (const proposal of ctx.pending_proposals.rows)
      lines.push(`${I1}- ${proposal.summary} → ${proposal.target}`);
  }
  // Section 5 (decision 29): the project's Workflow notes, after the briefs and links.
  const wf = ctx.workflow;
  if (wf) {
    // DKT-60 FR-202: Docket's default notes, while the project has none of its own, say so.
    lines.push(
      wf.source === 'default'
        ? `workflow: ${wf.default_version ?? "Docket's default"} (${wf.project} has no notes of its own; owner-only switches until the kit is approved)`
        : `workflow: ${wf.project} v${wf.version_no}`,
    );
    if (wf.content_md.trim())
      lines.push(
        ...wf.content_md
          .trimEnd()
          .split(/\r?\n/)
          .map((l) => `${I1}${l}`),
      );
    if (wf.truncated)
      lines.push(
        ctx.budget === 'large'
          ? `${I1}…truncated`
          : `${I1}…truncated; ask get_context with a larger budget`,
      );
  }
  // Decision 36 (BUILD_SPEC §5.21 Context): shared changes, after the Workflow notes.
  const sh = ctx.shared;
  if (sh) {
    const own = sh.declaration;
    if (it.type !== 'Epic')
      lines.push(
        own.state === 'declared'
          ? `shared: ${own.changes.map((c) => `${c.part} ${c.change}`).join(', ')}`
          : own.state === 'none'
            ? 'shared: declared none'
            : `shared: not declared; next shaping step: declare_shared_changes ${it.id} (or none)`,
      );
    const change = (c: (typeof sh.overlapping)[number]) =>
      join([
        `${c.id} ${title80(c.title)}`,
        c.status,
        `${c.part} ${c.change}`,
        c.note ? truncate(c.note) : null,
      ]);
    if (sh.overlapping.length > 0) {
      lines.push(`${I1}overlaps:`, ...sh.overlapping.map((c) => `${I1}- ${change(c)}`));
    }
    if (sh.in_flight.length > 0) {
      lines.push(`${I1}in flight:`, ...sh.in_flight.map((c) => `${I1}- ${change(c)}`));
    }
    for (const l of sh.leases) {
      lines.push(`${I1}lease ${l.part} until ${formatTime(l.held_until, now)}`);
    }
    for (const f of sh.radar) {
      lines.push(
        `${I1}${join([
          // B41: the item's own branch, then the other's.
          `conflict ahead with ${f.with ?? 'main'} (${f.own_branch} vs ${f.branch})`,
          `${f.files.length} file${f.files.length === 1 ? '' : 's'}`,
          f.files.length > 0 ? truncate(f.files.slice(0, 5).join(', ')) : null,
          // Decision 39: neither agent stops; the later one rebases.
          f.merge_first
            ? f.merge_first === it.id
              ? 'you merge first'
              : `rebase after ${f.merge_first} merges`
            : null,
        ])}`,
      );
    }
    // Decision 39: what Docket decided for this item's overlaps.
    for (const o of sh.outcomes ?? []) {
      lines.push(
        `${I1}${join([
          `overlap with ${o.with}: ${OVERLAP_OUTCOME_WORDS[o.outcome]}`,
          o.outcome === 'sequence'
            ? o.first === it.id
              ? 'you go first'
              : `waits for ${o.first}`
            : null,
          partList(o.parts, 2),
        ])}`,
      );
    }
    const knockOn = sh.knock_on_check;
    if (knockOn) {
      lines.push(
        `${I1}knock-ons: ${knockOn.state} (rule v${knockOn.rule_version}; ${knockOn.shown} of ${knockOn.total_missing} shown)`,
      );
      for (const missing of knockOn.missing)
        lines.push(`${I1}- ${missing.required}: ${missing.reason}; ${missing.declare}`);
      for (const key of knockOn.unmapped) lines.push(`${I1}- mapping needed: ${key}`);
      if (knockOn.state !== 'complete') lines.push(`${I1}${knockOn.next_action}`);
    }
    // Decision 39: the owner's review pauses this item, and only this item.
    if (sh.design_hold) {
      lines.push(
        `${I1}${join([
          sh.design_hold.state === 'sent_back'
            ? 'design change sent back by the owner: rework it, then declare again'
            : 'design change waits for the owner: pause this item and take other work',
          truncate(sh.design_hold.notes.join('; ')),
          sh.design_hold.owner_note ? `owner: ${truncate(sh.design_hold.owner_note)}` : null,
        ])}`,
      );
    }
    if (sh.truncated) lines.push(`${I1}…truncated; see list_shared_parts ${it.id.split('-')[0]}`);
  }
  // Decision 37 (BUILD_SPEC §5.15 section 4d): the item's open problems, in the owner's words,
  // and the newest proposed resolutions with the owner's choice.
  if (ctx.problems && ctx.problems.length > 0) {
    lines.push('problems:');
    for (const p of ctx.problems) {
      lines.push(
        `${I1}- ${p.id} ${p.kind}: ${p.what}`,
        `${I1}    fix: ${p.fix}`,
        `${I1}    who acts: ${p.who_text}`,
      );
    }
  }
  if (ctx.resolutions && ctx.resolutions.length > 0) {
    lines.push('resolutions:');
    for (const r of ctx.resolutions) {
      lines.push(
        `${I1}- ${join([
          `${r.id} ${r.kind}${r.problem_id ? ` for ${r.problem_id}` : ''}`,
          RESOLUTION_WORDS[r.state],
          r.note ? `owner: ${truncate(r.note)}` : null,
        ])}`,
      );
    }
  }
  if (ctx.planning_docs.length > 0) {
    lines.push('planning_docs:');
    for (const d of ctx.planning_docs) {
      lines.push(`${I1}- ${d.name} v${d.version_no}`);
      if (d.content_md)
        lines.push(
          ...d.content_md
            .trimEnd()
            .split(/\r?\n/)
            .map((l) => `${I1}    ${l}`),
        );
      if (d.truncated)
        lines.push(
          `${I1}    …truncated; read ${d.name} v${d.version_no} with get_item document_name`,
        );
    }
  }
  if (ctx.last_review) {
    lines.push(`last_review round ${ctx.last_review.round}:`);
    for (const r of ctx.last_review.items) {
      lines.push(`${I1}- ${r.kind} ${r.text}${r.note ? `${SEP}${r.note}` : ''}`);
    }
  }
  for (const s of ctx.truncated_sections) lines.push(`…truncated; ${s}`);
  return lines.join('\n');
}

/** A ToolError: `code: message`, then field problems and the current state. */
export function renderError(err: ToolErrorShape): string {
  const lines = [`${err.code}: ${err.message}`];
  const details = err.details ?? {};
  const fields = details.fields;
  if (fields && typeof fields === 'object') {
    // Field problems the message doesn't already state (it lists at most six).
    for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
      const problem = String(v);
      if (!err.message.includes(problem)) lines.push(`${I1}${k}: ${problem}`);
    }
  }
  for (const [k, v] of Object.entries(details)) {
    // `unknown` restates unknown fields, which the message already names.
    if (k === 'fields' || k === 'unknown') continue;
    lines.push(
      `${I1}${k}: ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`,
    );
  }
  if (err.current !== undefined) lines.push(`${I1}current: ${JSON.stringify(err.current)}`);
  return lines.join('\n');
}

// ---- Tool results ----

type Renderer<N extends ToolName> = (
  result: ToolOutput<N>,
  args: Record<string, unknown>,
  now: Date,
) => string;

const s = (name: ToolName, values: Record<string, unknown>) =>
  fillSummary(TOOL_SUMMARIES[name], values);

const more = (next: string | null) => (next ? `${SEP}next_cursor ${next}` : '');
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const title80 = (t: string) => truncate(t, 80);

const MUTATION_ARG_KEYS = new Set(['id', 'expected_version', 'run_id', 'idempotency_key']);

/** Up to three part keys, then `+n more` (decision 36), so a mutation stays one short line. */
function partList(parts: string[], max = 3): string {
  const shown = parts.slice(0, max).map((p) => truncate(p, 60));
  return parts.length > max ? `${shown.join(', ')} +${parts.length - max} more` : shown.join(', ');
}

/**
 * `get_digest` (decision 40; MCP_SPEC §5.2): a header, then one short line per
 * row, each section ending in `+N more` when it holds more. Empty sections
 * are left out. Past `DIGEST_MAX_CHARS`, rows drop from the last section up,
 * and the `+N more` lines still count them.
 */
function renderDigest(d: Digest, now: Date): string {
  const clip = (t: string, max: number = DIGEST_TEXT_CHARS) => truncate(t, max);
  const rowText = (t: string, max: number = DIGEST_TEXT_CHARS) =>
    clip(
      t
        .replace(/\\[nr]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/(^|\s)#{1,6}\s+/g, '$1')
        .replace(/`{3,}|~{3,}/g, '')
        .trim(),
      max,
    );
  const states = new Map(d.workflow_state?.rows.map(({ id, state }) => [id, state]) ?? []);
  const workflowSuffix = (id: string) => {
    const state = states.get(id);
    return state ? `${SEP}${state.substatus} → ${state.next_owner ?? 'settled'}` : '';
  };
  const head = s('get_digest', {
    project: d.project,
    cursor: d.cursor,
    since: d.since === null ? '' : `${SEP}since ${d.since}`,
  });
  // Decision 53: the one line that replaces next work while the owner has it paused.
  const top = d.paused ? [head, `paused: ${d.paused}`] : [head];
  // Decision 56: a coordinator takes this before dispatching.
  if (d.agent_files_update) top.push(`update: ${d.agent_files_update}`);
  // DKT-60 FR-408: the run limits and their sources, the only limit to start work against.
  if (d.admission) top.push(`admission: ${d.admission}`);
  // DKT-301: the advisory next epic to start, or an explicit none (never an action).
  if (d.next_to_start !== undefined)
    top.push(
      d.next_to_start
        ? `next to start: ${d.next_to_start.id}${SEP}rank ${d.next_to_start.rank}${SEP}${clip(d.next_to_start.reason, 30)}`
        : 'next to start: none',
    );
  // DKT-60 FR-202, FR-209: working from Docket's default notes, and a newer default to take in.
  if (d.workflow) top.push(`workflow: ${d.workflow}`);
  if (d.workflow_default_update) top.push(`workflow update: ${d.workflow_default_update}`);
  // Decision 67: Story and Task tickets whose type nobody has checked yet.
  if (d.inferred_types)
    top.push(`${inferredTypesText(d.inferred_types)} while shaping (update_item type)`);
  const nextWork = {
    title: 'next work',
    total: d.next_work.total,
    rows: d.next_work.rows.map(
      (x) => `${x.id}: ${x.reason}${workflowSuffix(x.id)}${SEP}${clip(x.title, 30)}`,
    ),
  };
  const bottlenecks = {
    title: 'bottlenecks',
    total: d.bottlenecks.total,
    rows: d.bottlenecks.rows.map(
      (x) =>
        `${x.id} ${x.status} unlocks ${x.unlocks}: ${x.next}${workflowSuffix(x.id)}${SEP}${clip(x.title, 30)}`,
    ),
  };
  const ready = {
    title: 'ready',
    total: d.ready.total,
    rows: d.ready.rows.map(
      (x) =>
        `${x.id} p${x.priority} unblocks ${x.unblocks}${workflowSuffix(x.id)}${SEP}${clip(x.title)}`,
    ),
  };
  const runs = {
    title: 'runs',
    total: d.runs.total,
    rows: d.runs.rows.map((x) =>
      join([
        `${x.item_id} ${x.state}${x.resume_ready ? ' resume_ready' : ''}${workflowSuffix(x.item_id)}`,
        x.waiting ? `waiting ${clip(x.waiting, 30)}` : null,
        x.label ? clip(x.label, 20) : null,
        x.producer ? `producer ${clip(x.producer, 20)}` : null,
        x.producer_session ? `producer_session ${clip(x.producer_session, 60)}` : null,
        x.wait ? `waited ${waitedText(x.wait.since, now)}` : null,
        x.wait?.held_by
          ? `held by the owner's decision ${x.wait.held_by.decision_id}: ${clip(x.wait.held_by.title, 40)}`
          : null,
        x.wait ? `next ${clip(x.wait.next, 56)}` : null,
        ...(x.wait?.flags ?? []),
        x.wait?.relay ? `relay ${clip(x.wait.relay, 70)}` : null,
        x.activity ? clip(x.activity, 40) : null,
        x.coordinator_park
          ? coordinatorParkText({ ...x.coordinator_park, by: clip(x.coordinator_park.by, 20) }, now)
          : x.updated_by
            ? `by ${clip(x.updated_by, 20)}`
            : null,
      ]),
    ),
  };
  const blocked = {
    title: 'blocked',
    total: d.blocked.total,
    // Decision 57: Queued waits its turn; Blocked needs attention, and says why.
    rows: d.blocked.rows.map(
      (x) =>
        `${x.id} p${x.priority} ${x.wait} unblocks ${x.unblocks} by ${partList(x.blocked_by, 2)}${workflowSuffix(x.id)}${x.why ? `${SEP}${clip(x.why, 60)}` : ''}${SEP}${clip(x.title, 30)}`,
    ),
  };
  const owner = {
    title: 'owner',
    total: d.owner.total,
    rows: d.owner.rows.map((x) =>
      join([
        x.item_id,
        x.kind,
        rowText(
          x.text,
          x.kind === 'agent_file' || x.kind === 'governance' ? 160 : DIGEST_TEXT_CHARS,
        ),
        x.target,
      ]),
    ),
  };
  const producerNotes = {
    title: 'producer notes',
    total: d.producer_notes?.total ?? 0,
    rows: (d.producer_notes?.rows ?? []).map(
      (x) => `${x.item_id} ${clip(x.title, 30)}${SEP}${clip(x.text)}`,
    ),
  };
  const problems = {
    title: 'problems',
    total: d.problems.total,
    rows: d.problems.rows.map((x) =>
      join([x.item_id ?? clip(x.id, 24), x.kind, rowText(x.fix), x.target]),
    ),
  };
  const leases = {
    title: 'leases',
    total: d.leases.total,
    rows: d.leases.rows.map(
      (x) => `${clip(x.part, 40)} ${x.item_id} until ${formatTime(x.until, now)}`,
    ),
  };
  const resources = {
    title: 'Orca resources',
    total: d.resource_inventory?.rows.total ?? 0,
    rows: (d.resource_inventory?.rows.rows ?? []).map((x) =>
      join([
        `${x.item_id} ${x.state} ${x.dispatch_id}`,
        x.epic ? `epic ${x.epic}` : null,
        x.heartbeat_age_s === null ? null : `heartbeat ${x.heartbeat_age_s}s ago`,
        x.stale
          ? 'audit stale or unknown'
          : `${x.terminal_state}${x.protected_hold ? ' (retained by request)' : ''}, ${x.live_terminals} terminals, ${x.suspected_processes} possible processes, worktree ${x.worktree_status}, artifacts ${x.artifacts}`,
      ]),
    ),
  };
  if (d.resource_inventory)
    top.push(
      `Orca capacity: ${d.resource_inventory.global_active}/${d.resource_inventory.global_limit} active globally, at most ${d.resource_inventory.per_epic_limit} per Epic; this is an admission limit for coordinators`,
    );
  const conflicts = {
    title: 'conflicts',
    total: d.conflicts.total,
    rows: d.conflicts.rows.map(
      (x) => `${x.items.join('+')} ${x.outcome} on ${clip(partList(x.parts, 2), 40)}`,
    ),
  };
  const changed = {
    title: 'changed',
    total: d.changed.total,
    rows: d.changed.rows.map((x) => [x.cursor, x.item_id, x.type].filter(Boolean).join(' ')),
  };
  // Decision 64: open bugs holding each epic's release.
  const releaseBugs = {
    title: 'release held by bugs',
    total: d.release_bugs?.total ?? 0,
    rows: (d.release_bugs?.rows ?? []).map(
      (x) =>
        `${x.epic} ${x.release ? `Release ${x.release}` : 'no Release'} waits on ${bugCount(x.bugs.length)}: ${partList(x.bugs, 3)}`,
    ),
  };
  // Decision 58: a quiet flag for the producer; full snapshots only.
  const unshaped = {
    title: 'started unshaped',
    total: d.unshaped_epics?.total ?? 0,
    rows: (d.unshaped_epics?.rows ?? []).map(
      (x) =>
        `${x.id} started with ${x.unshaped.length} unshaped: ${partList(x.unshaped, 3)}${SEP}${clip(x.title, 30)}`,
    ),
  };
  const crossEpic = {
    title: 'cross-epic ticket links',
    total: d.cross_epic_links?.total ?? 0,
    rows: (d.cross_epic_links?.rows ?? []).map(
      (x) =>
        `${x.from} (${x.from_epic}) blocks ${x.to} (${x.to_epic}): link the epics, or move the tickets into the same epic`,
    ),
  };
  // Decision 61: partial exits first, until someone acts on them.
  const partly = {
    title: 'finished partly',
    total: d.finished_partly?.total ?? 0,
    rows: (d.finished_partly?.rows ?? []).map((x) => {
      const left = x.left
        .slice(0, 2)
        .map(
          (l) =>
            `${clip(l.text, 40)} (why: ${clip(l.why, 40)}; needs: ${clip(l.needs, 40)}${l.item ? ` ${l.item}` : ''})`,
        );
      if (x.left.length > 2) left.push(`+${x.left.length - 2} more`);
      return join([
        `${x.item_id} ${x.left.length} left`,
        x.label ? clip(x.label, 20) : null,
        x.producer ? `producer ${clip(x.producer, 20)}` : null,
        left.join('; '),
      ]);
    }),
  };
  // Decision 62: the producer triages these first (a bug to Ready, a story to the owner).
  const untriaged = {
    title: 'added mid-flight',
    total: d.untriaged_epics?.total ?? 0,
    rows: (d.untriaged_epics?.rows ?? []).map(
      (x) =>
        `${x.id} ${untriagedText(x.untriaged.length).toLowerCase()}: ${partList(
          x.untriaged.map((t) => `${t.id} ${t.type.toLowerCase()}`),
          3,
        )}${SEP}${clip(x.title, 30)}`,
    ),
  };
  // Decision 65: tickets for the producer to give a planner.
  const shaping = {
    title: 'needs shaping',
    total: d.needs_shaping?.total ?? 0,
    rows: (d.needs_shaping?.rows ?? []).map((x) =>
      join([
        x.epic ? `${x.id} in ${x.epic}` : x.id,
        missingText(x.missing),
        x.asked_by === 'owner' ? `the owner asked${x.note ? `: ${clip(x.note, 60)}` : ''}` : null,
        clip(x.title, 30),
      ]),
    ),
  };
  // DKT-153: the owner asked for these epics to be planned; a producer claims each.
  const planning = {
    title: 'planning requested',
    total: d.planning_requested?.total ?? 0,
    rows: (d.planning_requested?.rows ?? []).map((x) =>
      join([
        x.picked_up_by
          ? `${x.id} picked up by ${clip(x.picked_up_by, 30)}`
          : `${x.id} waits for a producer since ${formatTime(x.at, now)}: claim_lead ${x.id}`,
        x.note ? `note: ${clip(x.note, 60)}` : null,
        clip(x.title, 30),
      ]),
    ),
  };
  const rest = [
    producerNotes,
    partly,
    planning,
    untriaged,
    nextWork,
    bottlenecks,
    releaseBugs,
    crossEpic,
    unshaped,
    shaping,
    ready,
    runs,
    blocked,
    owner,
    problems,
    leases,
    resources,
    conflicts,
  ];
  const parts = d.since === null ? [...rest, changed] : [changed, ...rest];
  const build = () =>
    [
      ...top,
      ...parts
        .filter((p) => p.total > 0)
        .flatMap((p) => [
          `${p.title} ${p.total}:`,
          ...p.rows.map((r) => `- ${r}`),
          ...(p.total > p.rows.length ? [`${I1}+${p.total - p.rows.length} more`] : []),
        ]),
    ].join('\n');
  if (parts.every((p) => p.total === 0)) {
    if (d.paused) return top.join('\n');
    return `${top.join('\n')}\n${d.since === null ? 'Nothing to act on.' : `No changes since ${d.since}.`}`;
  }
  let text = build();
  while (text.length > DIGEST_MAX_CHARS) {
    const last = [...parts].reverse().find((p) => p.rows.length > 0);
    if (!last) break;
    last.rows.pop();
    text = build();
  }
  return text;
}

const RENDERERS: { [N in ToolName]: Renderer<N> } = {
  get_digest: (r, a, now) =>
    r.unchanged === true
      ? `unchanged since ${r.token}`
      : `${r.known_rejected ? `known_rejected: ${r.known_rejected}\n` : ''}${renderDigest(r as Digest, now)}${r.token && (!a.cursor || a.known) ? `\ntoken ${r.token}` : ''}`,
  whoami: (r, _a, now) =>
    [
      s('whoami', { ...r, server_time: formatTime(r.server_time, now) }),
      `${I1}limits: page_max ${r.limits.page_max}${SEP}changes_max ${r.limits.changes_max}${SEP}document_mcp_bytes ${r.limits.document_mcp_bytes}`,
      `${I1}text_limits: ${Object.entries(r.limits.text_limits)
        .map(([k, v]) => `${k} ${v}`)
        .join(SEP)}`,
      `${I1}live_window_s ${r.live_window_s}${SEP}stale_after_s ${r.stale_after_s}${SEP}lease_s ${r.lease_s}`,
    ].join('\n'),
  list_projects: (r) =>
    [
      s('list_projects', { count: r.projects.length }),
      ...r.projects.map((p) =>
        join([
          `${p.key} ${p.name}`,
          `open ${p.counts.open}`,
          `ready_to_start ${p.counts.ready_to_start}`,
          `in_progress ${p.counts.in_progress}`,
          `review ${p.counts.review}`,
          `blocked ${p.counts.blocked}`,
        ]),
      ),
    ].join('\n'),
  search_items: (r, _a, now) =>
    [
      s('search_items', { count: r.items.length, more: more(r.next_cursor) }),
      ...r.items.map((i) => renderItemRow(i, { now })),
    ].join('\n'),
  get_item: (r, a, now) => {
    if (r.unchanged) return `unchanged since ${r.token}`;
    if (r.workflow_state) {
      // DKT-571: only the parts that changed since the agent's token.
      const view = a.view === 'full' ? 'full' : 'standard';
      return [
        ...changedHead(a.known, partNames(Object.keys(r.item ?? {}), ITEM_PART), r),
        ...(r.item ? [renderItem(r.item, { now, view })] : []),
      ].join('\n');
    }
    if (!r.item) throw new Error('get_item: a full read has its item');
    const item = renderItem(r.item, {
      now,
      view: a.view === 'summary' || a.view === 'full' ? a.view : 'standard',
    });
    const d = r.document_text;
    const full = d
      ? [
          item,
          `document ${d.name} v${d.version_no} · offset ${d.offset}`,
          d.content,
          ...(d.next_offset === null
            ? []
            : [`…more; get_item document_name: ${d.name}, document_offset: ${d.next_offset}`]),
        ].join('\n')
      : item;
    return `${r.known_rejected ? `known_rejected: ${r.known_rejected}\n` : ''}${full}${r.token && !r.item.workflow_state ? `\ntoken ${r.token}` : ''}`;
  },
  get_context: (r, a, now) => {
    if (r.unchanged) return `unchanged since ${r.token}`;
    if (r.workflow_state) {
      // DKT-571: only the parts that changed since the agent's token.
      const parts = r.context as ContextParts | undefined;
      const keys = parts
        ? [
            ...Object.keys(parts),
            ...Object.keys(parts.item)
              .filter((k) => k in ITEM_PART)
              .map((k) => `item.${k}`),
          ]
        : [];
      const named = partNames(
        keys.map((k) => k.replace(/^item\./, '')),
        {
          ...CONTEXT_PART,
          open_question: 'answers',
          questions: 'answers',
          unread_owner_notes: 'notes',
        },
      );
      return [
        ...changedHead(a.known, named, r),
        ...(parts ? renderContextParts(parts, { now }) : []),
      ].join('\n');
    }
    const bundle = r.context as ContextBundle;
    const full = renderContext(bundle, { now });
    if (!r.known_rejected) return full;
    const [, ...body] = full.split('\n');
    return `known_rejected: ${r.known_rejected}\n${bundle.item.id} ${bundle.item.title}\n${body.join('\n')}`;
  },
  dependency_subgraph: (r, a) => {
    const lines = [
      s('dependency_subgraph', {
        id: str(a.id) ?? r.nodes[0]?.id,
        nodes: r.nodes.length,
        edges: r.edges.length,
      }),
    ];
    for (const n of r.nodes) {
      lines.push(
        join([
          `${n.id} ${truncate(n.title)}`,
          n.status,
          n.blocked ? 'blocked' : null,
          n.date_source === 'none'
            ? 'no dates'
            : `${n.planned_start ?? '…'}→${n.planned_end ?? '…'}`,
          n.effort !== null ? `effort ${n.effort} ${EFFORT_UNIT}` : null,
        ]),
      );
    }
    for (const e of r.edges) lines.push(`${e.from} ${e.type} ${e.to}`);
    for (const c of r.cycles) lines.push(`cycle: ${c.join(' → ')}`);
    for (const x of r.at_risk) lines.push(`${x.id} at risk: ${x.reason}`);
    return lines.join('\n');
  },
  deferred_reviews: (r, _a, now) =>
    [
      s('deferred_reviews', { count: r.items.length, more: more(r.next_cursor) }),
      ...r.items.map((d) =>
        join([
          `${d.item_id} ${d.hr_item_id} ${truncate(d.text)}`,
          `deferred ${formatTime(d.deferred_at, now)}`,
          d.note ? `note: ${truncate(d.note)}` : null,
          d.follow_up ? `follow-up ${d.follow_up.id} ${d.follow_up.status}` : null,
        ]),
      ),
    ].join('\n'),
  get_changes: (r, _a, now) =>
    [
      r.wait_result ??
        s('get_changes', { count: r.events.length, next_cursor: r.next_cursor ?? 'none' }),
      ...r.events.map((e) => eventRow(e, now)),
    ].join('\n'),
  create_item: (r) =>
    [
      s('create_item', { ...r.item, title: title80(r.item.title) }),
      // Decision 65: an unshaped ticket says what it lacks, for a planner.
      ...(r.item.needs_shaping ? [shapingLine(r.item.needs_shaping)] : []),
    ].join('\n'),
  update_item: (r, a) =>
    s('update_item', {
      id: r.item.id,
      version: r.item.version,
      changed:
        Object.keys(a)
          .filter((k) => !MUTATION_ARG_KEYS.has(k))
          .join(', ') || 'nothing',
    }),
  set_status: (r) => s('set_status', r.item),
  link_items: (r) =>
    s('link_items', {
      ...r,
      verb: r.updated ? 'Updated' : 'Linked',
      rule: r.satisfied_when ? `${SEP}clears when ${r.satisfied_when}` : '',
      why: r.reason || 'no reason given',
    }),
  unlink_items: (_r, a) =>
    s('unlink_items', { link: str(a.link_id) ?? `${str(a.from)} ${str(a.type)} ${str(a.to)}` }),
  upsert_label: (r) => s('upsert_label', r),
  claim_lead: (r, _a, now) => {
    const line = s('claim_lead', {
      id: r.item.id,
      run_id: r.run_id,
      lease: formatTime(r.lease_expires_at, now),
      version: r.item.version,
    });
    // Decision 49: one short line, only when the claim named no branch.
    const branch = r.branch_hint
      ? `${line}\nbranch ${r.branch_hint} · worktree ${r.branch_hint.split('/').pop()}`
      : line;
    // Decision 56: only while this repo's installed files are behind.
    return r.agent_files_update ? `${branch}\nupdate: ${r.agent_files_update}` : branch;
  },
  release_lead: (r) => s('release_lead', r.item),
  start_run: (r, a) => s('start_run', { run_id: r.run_id, id: str(a.id) }),
  recover_run_session: (r) => s('recover_run_session', r),
  heartbeat: (r, a, now) =>
    s('heartbeat', {
      run_id: str(a.run_id),
      run_state: r.run_state,
      lease: r.lease_expires_at ? formatTime(r.lease_expires_at, now) : 'none',
      resources:
        r.resources.length > 0
          ? `${SEP}resources: ${r.resources.map((x) => `${x.id} ${truncate(x.label, 120)}`).join(', ')}`
          : '',
    }),
  finish_run: (r, a) =>
    s('finish_run', { run_id: str(a.run_id), run_state: r.run_state }) +
    // DKT-783: the ticket closed first; the finish is recorded, nothing to fix.
    (r.ended_by === 'ticket_closed' ? `${SEP}ended by Docket when its ticket closed` : ''),
  park_run: (r, a, now) => {
    const waiting = a.waiting_on ? waitingOnText(a.waiting_on as WaitingOn, now) : null;
    const line = s('park_run', {
      run_id: str(a.run_id),
      waiting: waiting ? `${SEP}${waiting}` : '',
      ready: r.resume_ready ? 'ready to resume' : 'resume_ready false',
    });
    // Decision 45: said where the agent reads it, so it knows who moves the wait.
    return r.wait ? [line, ...waitCardLines(r.wait, now, I1)].join('\n') : line;
  },
  update_run_status: (r, _a, now) =>
    s('update_run_status', {
      id: r.id,
      run_state: r.run_state,
      by: r.updated_by,
      until: r.parked_until ? `${SEP}until ${parkClock(r.parked_until, now)}` : '',
      ready: r.resume_ready ? `${SEP}ready to resume` : '',
    }),
  set_plan: (r, a) =>
    s('set_plan', {
      id: str(a.id),
      plan_version: r.plan_version,
      done: r.work.filter((w) => w.state === 'done').length,
      total: r.work.length,
    }),
  update_step: (r, a) =>
    s('update_step', { step_id: r.step.id, state: r.step.state, id: str(a.id) }),
  log_subagent: (_r, a) =>
    s('log_subagent', {
      provenance: str(a.provenance),
      name: str(a.name),
      target: str(a.step_id) ?? str(a.id),
    }),
  set_checks: (r, a) =>
    s('set_checks', {
      id: str(a.id),
      pass: r.checks.filter((c) => c.state === 'pass').length,
      total: r.checks.length,
    }),
  update_check: (r, a) =>
    s('update_check', { check_id: r.check.id, state: r.check.state, id: str(a.id) }),
  declare_human_review: (r, a) =>
    s('declare_human_review', { id: str(a.id), count: r.human_review.length }),
  update_human_review: (r, a) =>
    s('update_human_review', { id: str(a.id), count: r.human_review.length }),
  add_note: (r, a, now) =>
    s('add_note', {
      id: r.event.item_id ?? str(a.id),
      at: formatTime(r.event.at, now),
      sent:
        r.event.summary.startsWith('sent to ') && a.to === 'worker'
          ? `${SEP}${r.event.summary}`
          : '',
    }),
  put_document: (r, a) => s('put_document', { ...r, name: str(a.name) ?? r.document_id }),
  link_artifact: (r, a) =>
    s('link_artifact', { kind: r.artifact.kind, label: r.artifact.label, id: str(a.id) }),
  report_commit: (r, a) =>
    s('report_commit', {
      sha: shortSha(str(a.sha) ?? ''),
      id: str(a.id),
      pushed: a.pushed === true ? `${SEP}pushed` : '',
      stale:
        r.stale_packets.length > 0
          ? `${SEP}out of date: ${r.stale_packets.map((p) => `${p.item_id} round ${p.round}`).join(', ')}`
          : '',
    }),
  submit_packet: (r) =>
    s('submit_packet', {
      display_id: r.display_id,
      round: r.round,
      id: r.item.id,
      status: r.item.status,
      version: r.item.version,
    }) +
    // Decision 36: the packet is held while the owner decides on undeclared parts.
    (r.held_undeclared?.length
      ? `${SEP}held for the owner: undeclared ${partList(r.held_undeclared)}`
      : '') +
    // Decision 39: an unapproved change to an approved design holds the packet.
    (r.held_design ? `${SEP}held for the owner: changes an approved design` : ''),
  get_review: (r, a, now) => {
    const lines = [s('get_review', { id: str(a.id), count: r.rounds.length })];
    for (const round of r.rounds) {
      lines.push(
        join([
          `${round.packet_id} round ${round.round}`,
          round.state,
          round.stale ? 'stale' : null,
          `built ${shortSha(round.built_from_commit)}`,
          `submitted ${formatTime(round.submitted_at, now)}`,
          round.decided_at ? `decided ${formatTime(round.decided_at, now)}` : null,
        ]),
      );
      // DKT-657: the owner is discussing it; the words only for the run that answers for it.
      if (round.discussion)
        lines.push(
          `${I1}the owner is discussing it${round.discussion.text ? `; they wrote: ${round.discussion.text}` : ''}`,
        );
      if (round.agreed) lines.push(`${I1}agreed: ${round.agreed.join(' ')}`);
      for (const i of round.items) {
        const d = i.decision;
        lines.push(
          join([
            `${I1}- ${i.hr_item_id} ${truncate(i.text)}`,
            d ? `${d.kind}${d.note ? `: ${d.note}` : ''}` : 'undecided',
            d?.into ? `into ${d.into}` : null,
            d?.follow ? `follow ${d.follow}` : null,
            d?.result_ref ? `→ ${d.result_ref}` : null,
          ]),
        );
      }
    }
    return lines.join('\n');
  },
  ask_owner: (r, a) =>
    r.covered
      ? `Covered by typed owner grant ${r.covered.grant_id} v${r.covered.version}; recheck at action time.`
      : s('ask_owner', { id: str(a.id), question_id: r.question_id }),
  ack_question_relay: (r) => s('ack_question_relay', { question_id: r.question_id }),
  record_question_relay_attempt: (r) => s('record_question_relay_attempt', r),
  record_question_relay_discard: (r) => s('record_question_relay_discard', r),
  list_grants: (r) =>
    [
      s('list_grants', { count: r.grants.length }),
      ...r.grants.map(
        (g) =>
          `${I1}- ${g.id} ${g.operation} in ${g.environment}; uses ${g.uses_taken}/${g.max_uses}`,
      ),
    ].join('\n'),
  reserve_grant_action: (r) => s('reserve_grant_action', r),
  reconcile_grant_action: (r) => s('reconcile_grant_action', r),
  record_delegated_choice: (r) => s('record_delegated_choice', r),
  publish_decision: (r) =>
    s('publish_decision', {
      decision_id: r.decision.id,
      title: title80(r.decision.title),
      authority: r.decision.authority,
    }),
  set_decision_build: (r) =>
    s('set_decision_build', {
      decision_id: r.decision.id,
      building_ticket_id: r.decision.building_ticket_id ?? 'none',
    }),
  list_decisions: (r) =>
    [
      s('list_decisions', { count: r.items.length, more: more(r.next_cursor) }),
      ...r.items.flatMap((d) => [decisionRow(d), `${I1}${truncate(d.decision_md)}`]),
    ].join('\n'),
  withdraw_decision: (r) =>
    r.proposal
      ? `Withdrew agent-file proposal ${r.proposal.id}`
      : r.packet
        ? `Withdrew review packet ${r.packet.id}`
        : r.question
          ? s('withdraw_decision', { decision_id: r.question.id, title: title80(r.question.text) })
          : s('withdraw_decision', {
              decision_id: r.decision!.id,
              title: title80(r.decision!.title),
            }),
  recovery_report: (r, _a, now) => {
    const lines = [
      s('recovery_report', {
        interrupted: r.interrupted.length,
        stale: r.stale.length,
        parked: r.parked.length,
        workspaces: r.workspaces.length,
        orphaned: r.orphaned_resources.length,
        more: more(r.next_cursor),
      }),
    ];
    const wsOf = (run: Run) =>
      run.workspace ? workspaceText(run.workspace, { state: false }) : 'no workspace recorded';
    const runRef = (run: Run) =>
      join([
        `run ${run.run_id} ${leadName(run)}`,
        run.orchestrator
          ? `orchestrator ${[run.orchestrator.name, run.orchestrator.dispatch_id, run.orchestrator.task_id].filter(Boolean).join(' ')}`
          : null,
      ]);
    if (r.interrupted.length > 0) {
      lines.push('interrupted:');
      for (const e of r.interrupted) {
        lines.push(
          `${I1}${join([
            `${e.item.id} ${truncate(e.item.title, 80)}`,
            `interrupted (${e.end_reason})`,
            `${e.checklist.done}/${e.checklist.total} done`,
            wsOf(e.run),
            e.run.brief_document_version_id
              ? `brief ${e.run.brief_document_version_id}`
              : 'no brief',
          ])}`,
          `${I1}  ${runRef(e.run)}`,
        );
        if (e.run.resources.some((x) => !x.released_at)) {
          lines.push(
            `${I1}  resources: ${e.run.resources
              .filter((x) => !x.released_at)
              .map((x) => resourceText(x, now))
              .join('; ')}`,
          );
        }
        if (e.run.external !== undefined && Object.keys(e.run.external).length > 0) {
          lines.push(`${I1}  external: ${JSON.stringify(e.run.external)}`);
        }
        // The answer is whole, as everywhere: this report gives it once.
        const asked = { indent: `${I1}  `, times: false };
        if (e.questions)
          lines.push(...askedList(e.questions, now, { ...asked, text: (q) => truncate(q.text) }));
        else if (e.open_question)
          lines.push(
            ...askedLines(e.open_question, now, { ...asked, text: truncate(e.open_question.text) }),
          );
        if (e.brief !== undefined) lines.push(...block('brief', e.brief, `${I1}  `));
      }
    }
    if (r.stale.length > 0) {
      lines.push('stale:');
      for (const e of r.stale) {
        lines.push(
          `${I1}${join([
            `${e.item.id} ${truncate(e.item.title, 80)}`,
            'stale',
            `last signal ${formatTime(e.run.last_signal_at, now)}`,
            wsOf(e.run),
          ])}`,
          `${I1}  ${runRef(e.run)}`,
        );
      }
    }
    if (r.parked.length > 0) {
      lines.push('parked:');
      for (const e of r.parked) {
        const p = e.run.parked;
        lines.push(
          `${I1}${join([
            `${e.item.id} ${truncate(e.item.title, 80)}`,
            p ? waitingOnText(p.waiting_on, now) : null,
            `resume_ready ${e.resume_ready}`,
            p ? `since ${formatTime(p.since, now)}` : null,
            wsOf(e.run),
          ])}`,
          `${I1}  ${runRef(e.run)}${p ? `${SEP}reason: ${truncate(p.reason)}` : ''}`,
        );
      }
    }
    if (r.workspaces.length > 0) {
      lines.push('workspaces:');
      for (const w of r.workspaces) {
        lines.push(
          `${I1}${join([
            w.state,
            workspaceText(w, { state: false }),
            w.item_id,
            `run ${w.run_id}`,
            w.unreleased_resources > 0
              ? `${w.unreleased_resources} unreleased resource${w.unreleased_resources === 1 ? '' : 's'}`
              : null,
          ])}`,
        );
      }
    }
    if (r.orphaned_resources.length > 0) {
      lines.push('orphaned_resources:');
      for (const o of r.orphaned_resources) {
        lines.push(
          `${I1}${join([
            resourceText(o.resource, now),
            o.item_id,
            `run ${o.run_id} ended ${formatTime(o.run_ended_at, now)}`,
          ])}`,
        );
      }
    }
    return lines.join('\n');
  },
  // Decision 30 (MCP_SPEC §5.10): one header line per file; the full text only with `file`.
  // e.g. `skill:docket-worker · RCP's copy · afv_… · sha256 3f2a…`.
  get_agent_files: (r) => {
    const lines = [s('get_agent_files', { project: r.project, count: r.files.length })];
    for (const f of r.files) {
      lines.push(
        join([
          f.key,
          f.source === 'project' ? `${r.project}'s copy` : 'default',
          f.version_id ?? 'none yet',
          `sha256 ${f.sha256.slice(0, 12)}`,
        ]),
      );
      // Verbatim and unindented, so an agent can propose from exactly this text.
      if (f.content !== null) {
        lines.push(`content (${f.content.length} characters, verbatim):`, f.content);
      }
    }
    return lines.join('\n');
  },
  propose_agent_file_change: (r, a) =>
    s('propose_agent_file_change', {
      file: str(a.file),
      target: str(a.project) ?? 'the default',
      proposal_id: r.proposal_id,
    }),
  // Decision 31 (MCP_SPEC §5.11): the header line, then the guide verbatim and unindented,
  // so a text-only client's model reads the whole guide (exempt from the mutation budget, §3.2).
  onboard_project: (r) =>
    [
      s('onboard_project', {
        key: r.project.key,
        name: r.project.name,
        how: r.project.created ? 'created' : 'adopted',
        session_id: r.session_id,
        items: r.existing.items,
        jira_items: r.existing.jira_items,
        documents: r.existing.documents,
      }),
      // DKT-60 FR-203: the kit's default versions, the notes version and the project's copies.
      ...(r.kit
        ? [
            `kit: ${join([
              r.kit.defaults.workflow,
              r.kit.defaults.constitution,
              r.kit.defaults.agents_paragraph,
              r.kit.notes_version > 0 ? `notes v${r.kit.notes_version}` : 'no notes',
              r.kit.project_copies.length > 0
                ? `own copies: ${r.kit.project_copies.join(', ')}`
                : 'no own copies',
            ])}`,
          ]
        : []),
      r.guide,
    ].join('\n'),
  finish_onboarding: (r) =>
    s('finish_onboarding', {
      session_id: r.session_id,
      created: r.changes.created,
      enriched: r.changes.enriched,
      documents: r.changes.documents,
      decisions: r.changes.decisions,
      proposals: r.changes.proposals,
    }),
  // Decision 33 (MCP_SPEC §5.12): the header, the history and subagent notes, then the
  // details verbatim and unindented last, so an agent can edit from exactly this text.
  get_step: (r, a, now) => {
    const st = r.step;
    const lines = [
      s('get_step', {
        step_id: st.id,
        text: st.text,
        state: st.state,
        id: str(a.id),
        facts: `${SEP}${join([
          st.source ? `source ${st.source}` : null,
          st.added_by === 'owner' ? 'by owner' : null,
          st.from_review ? `from review round ${st.from_review.round}` : null,
          st.details_md !== null ? `details v${st.details_version}` : 'no details',
        ])}`,
      }),
    ];
    if (r.history.length > 0) {
      lines.push(`${I1}history:`, ...r.history.map((h) => historyLine(h, now)));
    }
    if (st.subagents.length > 0) {
      lines.push(`${I1}subagents:`, ...st.subagents.map((x) => subagentLine(x, `${I1}  `)));
    }
    if (st.details_md !== null) {
      lines.push(`details (${st.details_md.length} characters, verbatim):`, st.details_md);
    }
    return lines.join('\n');
  },
  // Decision 34 (MCP_SPEC §5.13): one line per operation, in order: its single call's
  // compact line, or the error; warnings indented under it.
  apply_batch: (r) => {
    // Decision 65: a created ticket's "needs shaping" line folds into one line at the end.
    const unshaped: number[] = [];
    const lines = r.results.map((x) => {
      const [first = '', ...rest] = x.text.split('\n');
      const head = x.ok
        ? `#${x.index} ${first}`
        : `#${x.index} failed ${x.op} · ${x.error?.code ?? 'error'}: ${truncate(first)}`;
      const kept = rest.filter((l) => !(x.op === 'create_item' && l.startsWith(SHAPING_HEAD)));
      if (kept.length < rest.length) unshaped.push(x.index);
      return [head, ...kept.map((l) => `${I1}${l}`)].join('\n');
    });
    return [
      s('apply_batch', { applied: r.applied, failed: r.failed, total: r.results.length }),
      ...lines,
      ...(unshaped.length > 0
        ? [
            `needs shaping ${unshaped.length}: ${partList(
              unshaped.map((n) => `#${n}`),
              5,
            )} (get_item says what each lacks; a planner shapes them)`,
          ]
        : []),
    ].join('\n');
  },
  // Decision 36 (MCP_SPEC §5.15): one line; overlaps name the other item and the parts.
  declare_shared_changes: (r, a) => {
    const d = r.declaration;
    const overlaps = r.overlaps
      .slice(0, 2)
      .map(
        (o) =>
          `${o.with.id} on ${partList(o.parts, 2)}${o.outcome ? ` (${OVERLAP_OUTCOME_WORDS[o.outcome]})` : ''}`,
      );
    if (r.overlaps.length > 2) overlaps.push(`+${r.overlaps.length - 2} more`);
    const designHold = r.design_hold
      ? `${SEP}${r.design_hold.state === 'sent_back' ? 'design change sent back' : 'design change waits for the owner'}: pause this item`
      : '';
    const line = s('declare_shared_changes', {
      id: str(a.id) ?? d.item_id,
      declared:
        d.state === 'none'
          ? 'none'
          : `${d.changes.length} change${d.changes.length === 1 ? '' : 's'}`,
      branch:
        typeof a.branch === 'string'
          ? `${SEP}branch ${a.branch}`
          : Array.isArray(a.branches)
            ? a.branches.length > 0
              ? `${SEP}branches ${a.branches.join(', ')}`
              : `${SEP}branches cleared`
            : '',
      registered: r.registered.length > 0 ? `${SEP}registered ${partList(r.registered)}` : '',
      overlaps: overlaps.length > 0 ? `${SEP}overlaps ${overlaps.join('; ')}` : '',
    });
    return line + designHold;
  },
  // A line per part, then its in-flight declarations indented under it.
  list_shared_parts: (r, _a, now) => {
    const namesOnlyWhenIdle = r.parts.some((part) => !('kind' in part));
    const lines = [
      s('list_shared_parts', { project: r.project, count: r.parts.length }),
      'Declarations shown: in flight (Ready, In progress or Review); Planning declarations are on their tickets.',
    ];
    if (namesOnlyWhenIdle)
      lines.push('Inactive parts show names only; pass full: true for paths, flags and notes.');
    for (const p of r.parts) {
      if (!('kind' in p)) {
        lines.push(`- ${join([p.key, p.archived ? 'archived' : null])}`);
        continue;
      }
      lines.push(
        `- ${join([
          p.key,
          p.single_writer ? 'single-writer' : null,
          p.append_only ? 'append-only; name a member' : null,
          p.lease ? `lease ${p.lease.item_id} until ${formatTime(p.lease.held_until, now)}` : null,
          p.archived ? 'archived' : null,
          p.paths.length > 0 ? `paths ${truncate(p.paths.join(', '))}` : null,
          p.note ? truncate(p.note) : null,
        ])}`,
      );
      for (const c of p.in_flight) {
        lines.push(
          `${I1}  ${join([`${c.id} ${title80(c.title)}`, c.status, c.change, c.note ? truncate(c.note) : null])}`,
        );
      }
    }
    return lines.join('\n');
  },
  take_lease: (r, _a, now) =>
    s('take_lease', {
      part: r.part,
      id: r.item_id,
      until: formatTime(r.held_until, now),
      renewed: r.renewed ? `${SEP}renewed` : '',
    }),
  release_lease: (r) => s('release_lease', { part: r.part, id: r.item_id }),
  save_worker_machine: (r) => s('save_worker_machine', r.machine),
  list_worker_machines: (r) =>
    [
      s('list_worker_machines', { count: r.machines.length }),
      ...r.machines.map((m) => JSON.stringify(m)),
    ].join('\n'),
  propose_resolution: (r) =>
    s('propose_resolution', {
      kind: r.resolution.kind,
      target: r.resolution.problem_id
        ? `${r.resolution.item_id} (${r.resolution.problem_id})`
        : r.resolution.item_id,
      resolution_id: r.resolution.id,
      superseded: r.superseded.length > 0 ? `${SEP}replaces ${r.superseded.join(', ')}` : '',
    }),
};

/** The compact text block for a tool's successful result. */
export function renderResult<N extends ToolName>(
  name: N,
  result: ToolOutput<N>,
  opts?: ResultRenderOptions,
): string;
export function renderResult(name: ToolName, result: unknown, opts?: ResultRenderOptions): string;
export function renderResult(
  name: ToolName,
  result: unknown,
  opts: ResultRenderOptions = {},
): string {
  const render = RENDERERS[name] as Renderer<ToolName>;
  const text = render(result as never, opts.args ?? {}, opts.now ?? new Date());
  return withExtras(text, result as { replayed?: boolean; warnings?: Warning[] });
}
