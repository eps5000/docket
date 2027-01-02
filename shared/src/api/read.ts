/**
 * Reading routes: the shell, Needs you, Work, the item page, Agents, search
 * and the live stream (BUILD_SPEC §7; contracts/ui-api.md US2).
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import {
  AGENT_FILE_SOURCES,
  FILTERS,
  ONBOARDING_CHANGES,
  PROVENANCES,
  SIGNAL_KINDS,
  SUBAGENT_PROVENANCES,
} from '../enums.js';
import { itemId, longText, objectId } from '../mcp/common.js';
import { labelNameSchema } from '../mcp/items.js';
import { questionFormSchema } from '../mcp/question-form.js';
import { deferredReviewsOutput } from '../mcp/read.js';
import {
  decisionRecordSchema,
  itemSchema,
  itemSummarySchema,
  itemTypeSchema,
  coordinatorParkSchema,
  runActivitySchema,
  runStateSchema,
  statusSchema,
  workflowStateSchema,
  waitCardSchema,
  waitingRunSchema,
} from '../mcp/types.js';
import { input, jsonResponse, noInput, scopeSchema } from './common.js';
import { onboardingSessionSchema } from './onboarding.js';
import { ownerEpicSchema } from './overview.js';
import { nextToStartSchema } from './roadmap-read.js';
import { WORK_CHECKS, WORK_QUICK, WORK_SHOWS, WORK_TYPES } from '../work-filter.js';
import { itemWaitSchema } from '../wait-kind.js';
import { epicReadinessSchema } from '../epic-readiness.js';
import { epicReleaseStateSchema, releaseDetailSchema, releaseHoldSchema } from '../release.js';
import { epicMidflightSchema } from '../midflight.js';
import { epicPostmortemSchema } from '../postmortem.js';
import { ticketActualsSchema } from './estimates.js';
import { epicPlanningSchema } from '../epic-planning.js';
import {
  decisionSourceFields,
  itemQuestionsSchema,
  questionDiscussionSchema,
  questionGroupSchema,
} from '../questions.js';
import { crossEpicTicketLinkSchema } from '../mcp/digest.js';
import { problemAckSchema, problemExplanationSchema, resolutionRowSchema } from './problems.js';
import { reviewMoveRowSchema } from './review.js';
import {
  designReviewRowSchema,
  overlapRowSchema,
  radarFindingRowSchema,
  undeclaredHoldRowSchema,
} from './shared-changes.js';
import { json, route } from './route.js';
import {
  activityRowSchema,
  cardActivitySchema,
  epicCardSchema,
  epicEdgeSchema,
  epicRollupSchema,
  epicWaitSchema,
  epicHeadlineSchema,
  planningDocumentLinkSchema,
  forecastSchema,
  healthSchema,
  labelSchema,
  leadParkedSchema,
  linkEdgeSchema,
  projectSchema,
  runStateCountsSchema,
  workItemSchema,
} from './types.js';

// ---- GET /api/bootstrap ----

export const bootstrapResponse = jsonResponse({
  server_version: z.string(),
  web_bundle_id: z.string(),
  api_compatibility_version: z.number().int(),
  /** Additive signal: older servers omit it, so host helpers send the older sync shape. */
  sync_capabilities: z
    .object({
      github_workflow_details: z.boolean(),
      github_delivery_ci: z.boolean(),
      github_decision_main_position: z.boolean().optional(),
      /** DKT-366: PR records may carry additions, deletions and queue_events. */
      github_queue_facts: z.boolean().optional(),
      github_queue_cancellation: z.boolean().optional(),
      github_deployments: z.boolean().optional(),
      /** DKT-779: the GitHub source may send its GraphQL quota as a rate_limit record. */
      github_rate_facts: z.boolean().optional(),
      usage_run_metadata: z.boolean(),
    })
    .optional(),
  server_time: z.string(),
  projects: z.array(projectSchema),
  labels: z.array(labelSchema),
  /** Sidebar counts. `for_you` also drives the tab title `(N) Docket` (UI_SPEC §6.7a). */
  counts: z.object({
    for_you: z.number().int(),
    problems: z.number().int(),
    planning: z.number().int(),
    runs: runStateCountsSchema,
  }),
  /** Timing the UI needs to label run state and undo honestly (BUILD_SPEC §5.4, §5.11). */
  settings: z.object({
    live_window_s: z.number().int(),
    stale_after_s: z.number().int(),
    lease_s: z.number().int(),
    undo_window_s: z.number().int(),
  }),
  health: healthSchema,
});
export type BootstrapResponse = z.infer<typeof bootstrapResponse>;

// ---- GET /api/needs-you ----

export const forYouRowSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('packet'),
    item_id: z.string(),
    title: z.string(),
    project: z.string(),
    packet_id: z.string(),
    round: z.number().int(),
    to_verify: z.number().int(),
    estimate: z.string(),
    stale: z.boolean(),
    /** The commit it was built from, when stale ("code changed after it was written"). */
    built_from_commit: z.string(),
    submitted_at: z.string(),
    /** The ready human checks and exact packet version the owner is reviewing. */
    judgments: z.array(z.string()).optional(),
    packet_version: z.number().int().optional(),
  }),
  z.object({
    kind: z.literal('question'),
    item_id: z.string(),
    title: z.string(),
    project: z.string(),
    item_type: z.string().optional(),
    question_id: z.string(),
    /** DKT-656: the question's version as read here; an answer names it. */
    version: z.number().int().optional(),
    /** The bound asking run, even after it releases or ends. */
    run_id: z.string().nullable().optional(),
    /** Derived from the stored run state, never from the ID being present. */
    older: z.boolean().optional(),
    /** `codex · orca-w3`. */
    asked_by: z.string(),
    text: z.string(),
    asked_at: z.string(),
    /** Decision 47: the answer dialog's content. Null on a question asked before it. */
    form: questionFormSchema.nullable().optional(),
    documents: z.array(planningDocumentLinkSchema).optional(),
    /** A current owner decision or valid standing delegation already covers it. */
    settled_by: z.enum(['decision', 'delegation']).optional(),
  }),
]);
export type ForYouRow = z.infer<typeof forYouRowSchema>;

export const PROBLEM_KINDS = [
  'stale_run',
  'failed_run',
  'worker_restart_exhausted',
  'cleanup_failed',
  'github_sync',
  'merge_queue_failure',
  'cycle',
  'cross_epic_link',
  'stalled_chain',
  'date_risk',
  'canceled_blocker',
  'deferred_verified_blocker',
  'extra_backup_failed',
  // The nightly backup failed or is overdue (owner decision 41; BUILD_SPEC §5.13; B49)
  'backup_missed',
  // Recovery (owner decision 26; BUILD_SPEC §5.16; UI_SPEC §6.1)
  'orphaned_resources',
  'unpushed_work',
  'parked_too_long',
  'resume_unattended',
  // Agent files changed outside Docket (owner decision 30; BUILD_SPEC §5.19; UI_SPEC §6.7b-1)
  'agent_files_drift',
  // Two in-flight branches heading for a merge conflict (owner decision 36; BUILD_SPEC §5.21; B39)
  'radar_conflict',
  'append_only_bare',
  // A parked run's wait has no next step, or an owner decision nobody asked for (decision 45; B54)
  'wait_no_next_step',
  'wait_owner_unasked',
  'wait_missing_wake',
  'dispatch_custody',
  'dispatch_resources',
  // An In progress ticket nobody has worked on for days (decision 62; B79)
  'idle_ticket',
  // DKT-60 FR-101, FR-105: a project working with no Workflow notes, and a Switches line the
  // server can't read
  'workflow_missing',
  'workflow_switch_unreadable',
  // DKT-60 FR-206: an existing project's Transition section outlived its Done reconciliation
  'workflow_transition_stale',
  'promote_failed',
  // DKT-136: a declared check-in passed with no word from the run, and a handoff nobody picked up
  'check_in_overdue',
  'missed_pickup',
  // DKT-306: a talk about a question or a review that nobody ended for a day (DKT-608)
  'discussion_quiet',
  // DKT-711: a Ready ticket that Docket won't start again by itself, and a requested
  // worker lost for good whose end woke nobody
  'start_stopped',
  'requested_worker_lost',
] as const;

/** DKT-60 FR-306: a ticket added mid-flight and readied by its creator, for the owner. */
export const selfReadiedRowSchema = z.object({
  item_id: z.string(),
  title: z.string(),
  project: z.string(),
  epic: z.string(),
  /** The label that created it and moved it to Ready. */
  label: z.string(),
  readied_at: z.string(),
  version: z.number().int(),
  /** Its status now: it never blocks a claim, so it may already be In progress. */
  status: z.string().optional(),
  /** The client of the agent working on it, when one is. */
  lead: z.string().nullable().optional(),
});
export type SelfReadiedRow = z.infer<typeof selfReadiedRowSchema>;

export const problemSchema = z.object({
  kind: z.enum(PROBLEM_KINDS),
  /** The item the action opens; null for service problems (extra backup copy). */
  item_id: z.string().nullable(),
  title: z.string().nullable(),
  /** One line, e.g. "RCP-22 needs RCP-12 verified, but 1 check was deferred". */
  reason: z.string(),
  /** Other items involved (the cycle path, the blocker). */
  related: z.array(z.string()),
  /** The link to remove, for a canceled blocker. */
  link_id: z.string().nullable(),
  /** The run a recovery problem is about (*Keep for later* and *Safe to discard* send it). */
  run_id: z.string().nullable(),
  /** Orphaned resources: what *Mark released* sends, one call each. */
  resource_ids: z.array(z.string()),
  /** Agent files drift (decision 30): the drift record the row opens (optional; B26). */
  drift_id: z.string().optional(),
  /**
   * Decision 37 (B42; optional): a stable ID (`rdf_…` for a radar finding,
   * else `<kind>:<item or run>`), which the item page's `?problem=` focuses.
   */
  id: z.string().optional(),
  /** Decision 37 (B42; optional): what's wrong, what fixes it, and who acts. */
  explanation: problemExplanationSchema.optional(),
  /**
   * Decision 37 (B42; optional): why an agent problem reached the owner:
   * "Not fixed by an agent for a day" or "Nobody is working on GF-228". Null
   * while agents are handling it, and for the owner's own problems.
   */
  reached_you: z.string().nullable().optional(),
  /** Recorded onset for non-owner escalation; never an owner-action trigger. */
  observed_at: z.string().optional(),
  /**
   * Decision 37 (B42; optional): a radar finding's reported branches, which
   * *Not an active branch* can remove from their item. A branch the radar
   * found by name isn't listed.
   */
  branches: z.array(z.object({ item_id: z.string(), branch: z.string() })).optional(),
  /**
   * Decision 37 (B42; optional): the owner's acknowledgement while it still
   * covers the problem (it left Needs you); null otherwise.
   */
  acknowledged: problemAckSchema.nullable().optional(),
  /** Decision 37 (B42; optional): the newest proposed resolution of this problem. */
  resolution: resolutionRowSchema.nullable().optional(),
});
export type Problem = z.infer<typeof problemSchema>;

export const deferredRowSchema = deferredReviewsOutput.shape.items.element;
export type DeferredRow = z.infer<typeof deferredRowSchema>;

/** Legacy Needs You shape, retained so older server responses still parse. */
export const projectDecisionGroupSchema = z.object({
  project: z.string(),
  decisions: z.array(z.object({ id: z.string(), title: z.string(), author: z.string() })),
});
export type ProjectDecisionGroup = z.infer<typeof projectDecisionGroupSchema>;

export const needsYouQuery = input({ scope: scopeSchema });
export const ownerActionSchema = z.object({
  /** Stable underlying ticket, resource, install or onboarding identity. */
  id: z.string(),
  kind: z.enum(['review', 'question', 'agent_file', 'scope', 'triage', 'recovery', 'governance']),
  reason: z.string(),
  action_text: z.string(),
  sources: z.array(z.string()),
  target: z.string(),
  item_id: z.string().nullable(),
  /** Additive for older server responses; every new server action supplies it. */
  epic: ownerEpicSchema.optional(),
  workflow_state: workflowStateSchema.optional(),
  resource_decision: z.object({ resource_id: z.string(), triage_seq: z.number().int() }).optional(),
  /** DKT-306: how many questions this one entry stands for; it counts as 1 without it. */
  count: z.number().int().optional(),
});
export type OwnerAction = z.infer<typeof ownerActionSchema>;
export const handledByOthersSchema = z.object({
  id: z.string(),
  kind: z.string(),
  reason: z.string(),
  resolver: z.enum([
    'docket',
    'producer',
    'planner',
    'verifier',
    'implementer',
    'coordinator',
    'promote_runner',
  ]),
  next_step: z.string(),
  target: z.string(),
  item_id: z.string().nullable(),
  workflow_state: workflowStateSchema.optional(),
  escalated: z.boolean(),
});
export type HandledByOthers = z.infer<typeof handledByOthersSchema>;
export const needsYouResponse = jsonResponse({
  /** Computed once by the server. Optional so older deployed servers still parse. */
  owner_actions: z.array(ownerActionSchema).optional(),
  handled_by_others: z.array(handledByOthersSchema).optional(),
  for_you_now: z.array(forYouRowSchema),
  /** DKT-306: one entry per epic with its questions (optional; filled by DKT-659). */
  question_groups: z.array(questionGroupSchema).optional(),
  problems: z.array(problemSchema),
  deferred: z.array(deferredRowSchema),
  planning_queue: z.array(itemSummarySchema),
  agent_counts: runStateCountsSchema,
  /**
   * Decision 43 (B51; optional): stories, never raw runs, in this response's scope.
   * `working` is the sidebar's Agents badge and the Overview card, from this one field.
   * `waiting` is shown beside it on the card and is not in the badge.
   */
  agents_now: z.object({ working: z.number().int(), waiting: z.number().int() }).optional(),
  /** "n agent file changes proposed" (decision 30; UI_SPEC §6.7b-1): pending proposals in scope (optional; B26). */
  agent_file_proposals: z.number().int().optional(),
  /** DKT-254: pending proposals in scope that intentionally shadow bundled docket-* skills. */
  agent_file_override_proposals: z.number().int().optional(),
  /** Onboardings ready for the owner's review in scope: one card each (decision 31; UI_SPEC §6.7d; optional; B29). */
  onboarding_reviews: z.array(onboardingSessionSchema).optional(),
  /**
   * Decision 36 (UI_SPEC §6.3.6; optional; B38): open overlap questions (a card
   * per pair), open undeclared-parts holds (a card each), and open radar
   * findings (Problems: "Heading for a conflict").
   */
  overlaps: z.array(overlapRowSchema).optional(),
  undeclared_holds: z.array(undeclaredHoldRowSchema).optional(),
  /** Decision 39 (B46; optional): open reviews of a change to an approved design, a card each. */
  design_reviews: z.array(designReviewRowSchema).optional(),
  radar_findings: z.array(radarFindingRowSchema).optional(),
  /**
   * Decision 39 (B46; optional): the quiet line "Docket handled N overlaps
   * today", with the overlaps it links to (up to 20, newest first).
   */
  overlaps_handled: z
    .object({ count: z.number().int(), rows: z.array(overlapRowSchema) })
    .optional(),
  /**
   * Decision 37 (B42; optional): agent problems the items' leads are still
   * within their grace period to fix, so they aren't in `problems` yet: the
   * "Agents are handling N problems" line lists them.
   */
  agent_problems: z.array(problemSchema).optional(),
  /**
   * Decision 37 (B42; optional): problems the owner acknowledged, which left
   * Needs you until they need a human step again ("You acknowledged N").
   */
  acknowledged: z.array(problemSchema).optional(),
  /**
   * Decision 37 (B42; optional): open proposed resolutions, a card each
   * (counted as for you): *Approve*, *Go a different way*, *Acknowledge*.
   */
  resolutions: z.array(resolutionRowSchema).optional(),
  /** Legacy decision cards from older servers. They are not owner actions. */
  project_decisions: z.array(decisionRecordSchema).optional(),
  /** Legacy grouped decision cards from older servers. They are not owner actions. */
  project_decision_groups: z.array(projectDecisionGroupSchema).optional(),
  /**
   * DKT-60 FR-107 (optional): agents' pending moves of human review items to
   * agent checks, a card each, with Approve all when a project has several.
   */
  review_moves: z.array(reviewMoveRowSchema).optional(),
  /**
   * DKT-60 FR-306 (absent when none): tickets added mid-flight and
   * readied by the label that created them, a card each with *Acknowledge*,
   * *Back to Planning* and *Cancel*, until the owner acknowledges them.
   */
  self_readied: z.array(selfReadiedRowSchema).optional(),
  /**
   * DKT-301 (DKT-292 S2; BUILD_SPEC §5.65; optional so older servers still parse): the
   * advisory next epic to start in this scope, or null for an explicit none. Never an
   * owner action: no row in owner_actions, no part of any count, no badge.
   */
  next_to_start: nextToStartSchema.nullable().optional(),
});
export type NeedsYouResponse = z.infer<typeof needsYouResponse>;

/** Every visible row, including coordinator holds. Keep this for the existing
 * server/bootstrap contract and for the Overview reconciliation. */
export function needsYouCount(view: NeedsYouResponse): number {
  return (
    view.for_you_now.length +
    view.problems.length +
    (view.onboarding_reviews?.length ?? 0) +
    (view.overlaps?.length ?? 0) +
    (view.undeclared_holds?.length ?? 0) +
    (view.design_reviews?.length ?? 0) +
    (view.resolutions?.length ?? 0) +
    (view.review_moves?.length ?? 0) +
    (view.self_readied?.length ?? 0)
  );
}

/** The explanation is authoritative when present. Older rows without one use
 * their existing kind; an unclassified problem stays visible as an owner item. */
export function needsYouProblemActor(problem: Problem): 'owner' | 'agent' {
  if (problem.explanation) return problem.explanation.who;
  return ['dispatch_resources', 'dispatch_custody', 'wait_missing_wake'].includes(problem.kind)
    ? 'agent'
    : 'owner';
}

/** The sidebar, tab title and owner metric count only decisions the owner owes. */
export function ownerNeedsYouCount(view: NeedsYouResponse): number {
  if (view.owner_actions)
    return view.owner_actions.reduce((sum, action) => sum + (action.count ?? 1), 0);
  return (
    needsYouCount(view) - view.problems.filter((p) => needsYouProblemActor(p) === 'agent').length
  );
}

// ---- GET /api/work ----

/** Filters the Work screen accepts (chips and URL; BUILD_SPEC §13). */
export const UI_FILTER_KEYS = FILTERS.filter((f) => f.ui).map((f) => f.key) as [
  (typeof FILTERS)[number]['key'],
  ...(typeof FILTERS)[number]['key'][],
];
export const uiFilterSchema = z.enum(UI_FILTER_KEYS);

export const WORK_LAYOUTS = ['board', 'list', 'map', 'timeline'] as const;
export const workLayoutSchema = z.enum(WORK_LAYOUTS);

/** A comma-separated list of known keys, as one query parameter (`has=for_you,live_run`). */
const csvOf = (keys: readonly string[]) =>
  z.string().refine((v) => v.split(',').every((k) => keys.includes(k)), {
    message: `Expected a comma-separated list of: ${keys.join(', ')}.`,
  });

export const workQuery = input({
  /** Omitted keeps the pre-DKT-403 ticket response for old clients. */
  level: z.enum(['epics', 'tickets']).optional(),
  scope: scopeSchema,
  epic: itemId.optional(),
  label: labelNameSchema.optional(),
  /** DKT-378: filter epic tiles while the ticket views keep their full scope. */
  filter_target: z.enum(['items', 'epics']).optional(),
  /**
   * The old single filter (before B43). Used only when none of `quick`, `has`
   * and `show` is given, mapped by `legacyWorkFilter`; with none of the four,
   * the view is the old *All* (Active with Shows done).
   */
  filter: uiFilterSchema.optional(),
  /** B43 (UI_SPEC §6.2): the quick filter; `active` when omitted. */
  quick: z.enum(WORK_QUICK).optional(),
  /** B43: the ticked checks, comma-separated (each narrows the view). */
  has: csvOf(WORK_CHECKS).optional(),
  /** B43: `done`, `canceled` or both, comma-separated (each adds those items back). */
  show: csvOf(WORK_SHOWS).optional(),
  /** Decision 67: only these ticket types, comma-separated (any of them). */
  type: csvOf(WORK_TYPES).optional(),
  layout: workLayoutSchema.default('board'),
  /** Board/list first layout: visible cards first, then the complete response. */
  first: z.literal('1').optional(),
  /**
   * The onboarding review card's links (decision 31; UI_SPEC §6.7d; B30
   * contract change): only the items this session (`onb_…`) created or
   * enriched, with the epics row limited the same way. Optional.
   */
  onboarding: objectId.optional(),
  /** With `onboarding`: only the items it created, or only the ones it enriched; both when omitted. */
  onboarding_change: z.enum(ONBOARDING_CHANGES).optional(),
});

export const timelineRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  type: itemTypeSchema,
  project: z.string(),
  status: statusSchema,
  blocked: z.boolean(),
  planned_start: z.string().nullable(),
  planned_end: z.string().nullable(),
  dates_set_by: z.string().nullable(),
  /** First `progress` → `done`, from history (BUILD_SPEC §5.9). */
  actual_start: z.string().nullable(),
  actual_end: z.string().nullable(),
  overdue: z.boolean(),
  blockers: z.array(
    z.object({
      id: z.string(),
      planned_end: z.string().nullable(),
      /** True when this blocker ends after the item is planned to start (date risk). */
      risky: z.boolean(),
    }),
  ),
});

export const timelineSchema = z.object({
  /** The first and last day shown. */
  from: z.string(),
  to: z.string(),
  rows: z.array(timelineRowSchema),
  /** "Not on the timeline (no dates)". */
  undated: z.array(z.string()),
  forecasts: z.array(z.object({ project: z.string(), forecast: forecastSchema })),
  /**
   * The IANA time zone the server's days are in (config `TZ`, else the
   * container's own zone). The UI draws "today" and the Now line in it, so
   * they agree with the burn-down's days (B18).
   */
  time_zone: z.string(),
});
export type Timeline = z.infer<typeof timelineSchema>;

export const workResponse = jsonResponse({
  layout: workLayoutSchema,
  items: z.array(workItemSchema),
  /** The first visible board/list cards are followed by a complete response. */
  preview: z.literal(true).optional(),
  /** Full column totals while `first=1` returns only visible cards. */
  board_counts: z
    .object({
      inbox: z.number().int(),
      planning: z.number().int(),
      ready: z.number().int(),
      progress: z.number().int(),
      review: z.number().int(),
      done: z.number().int(),
      canceled: z.number().int(),
      startable: z.number().int(),
      waiting: z.number().int(),
    })
    .optional(),
  /** Non-archived epics in scope (the Epics row; not shown on Timeline). */
  epics: z.array(epicCardSchema),
  /** DKT-403: computed project group for open tickets without an epic. */
  no_epic: z
    .array(
      z.object({
        project: z.string(),
        group: z.literal('no-epic'),
        title: z.literal('No epic'),
        count: z.number().int().nonnegative(),
        rollup: epicRollupSchema,
      }),
    )
    .optional(),
  /** DKT-403: direct and ticket-derived links between epics. */
  epic_links: z.array(epicEdgeSchema).optional(),
  /** Matching tickets without an epic, for the Epics panel's one loose-ticket tile. */
  loose_matched: z.object({ count: z.number().int(), ids: z.array(z.string()).max(3) }).optional(),
  /**
   * B43: the counts for the chips and the Filters menu, over the epic and
   * label scope (`workFilterCounts`): each chip and check counts what you'd
   * see with it chosen; each show counts the items it adds.
   * In a `preview` response these values are placeholders; the UI hides them
   * until the complete response arrives.
   */
  filter_counts: z.object({
    quick: z.record(z.enum(WORK_QUICK), z.number().int()),
    has: z.record(z.enum(WORK_CHECKS), z.number().int()),
    show: z.record(z.enum(WORK_SHOWS), z.number().int()),
    archived: z.number().int(),
    /** Decision 67: each type, what you'd see with only it ticked. */
    types: z.record(z.enum(WORK_TYPES), z.number().int()).optional(),
  }),
  /** Links among `items`, plus links from `outside` blockers, for the map. */
  links: z.array(linkEdgeSchema),
  /** Blockers of `items` that aren't in `items` (the map's "Outside this view" column). */
  outside: z.array(itemSummarySchema),
  /** For `layout=timeline`: epic and No epic rows at `level=epics`, ticket rows at `level=tickets` or omitted level. */
  timeline: timelineSchema.nullable(),
});
export type WorkResponse = z.infer<typeof workResponse>;

// ---- GET /api/items/:id ----

export const itemParams = input({ id: itemId });

export const planVersionSchema = z.object({
  version_no: z.number().int(),
  reason: z.string().nullable(),
  created_by: z.string(),
  created_at: z.string(),
  changes: z.array(
    z.object({
      step_id: z.string(),
      text: z.string(),
      change: z.enum(['added', 'removed', 'changed']),
      was_text: z.string().nullable(),
    }),
  ),
});
export type PlanVersion = z.infer<typeof planVersionSchema>;

/** The instruction versions a run reported working from (decision 30; BUILD_SPEC §5.19). */
export const runInstructionsSchema = z.object({
  run_id: z.string(),
  install_id: z.string().nullable(),
  files: z.array(
    z.object({
      key: z.string(),
      /** The skill's name or "AGENTS.md block". */
      name: z.string(),
      /** Which version was sent: the default or the project's copy; null when it isn't known. */
      source: z.enum(AGENT_FILE_SOURCES).nullable(),
      version_no: z.number().int().nullable(),
      /** The reported hash differs from what was sent: the ⚠ "edited locally" chip. */
      edited_locally: z.boolean(),
      /** The drift record the chip links to. */
      drift_id: z.string().nullable(),
    }),
  ),
});
export type RunInstructions = z.infer<typeof runInstructionsSchema>;

export const itemDetailResponse = jsonResponse({
  item: itemSchema,
  /** Computed for epics; absent until the headline reader is enabled. */
  headline: epicHeadlineSchema.optional(),
  /** DKT-401: present on epics; tickets keep their existing detail and epic link. */
  rollup: epicRollupSchema.optional(),
  /** DKT-331: server-checked owner Done affordance for a no-packet Bug. */
  owner_done: z
    .strictObject({
      available: z.boolean(),
      requires_override: z.boolean(),
    })
    .optional(),
  /** DKT-135: the item's activity lines and evidence, the same reading Work and Map show. */
  card_activity: cardActivitySchema.nullable().optional(),
  /** For an epic: its children, each with whether it's for you ("n for you", UI_SPEC §6.3). Empty otherwise. */
  children: z.array(
    itemSummarySchema.extend({
      for_you: z.boolean(),
      /** The lead's park, when it is parked (B20; the Tickets list's run line). */
      lead_parked: leadParkedSchema.nullable().optional(),
      /** Decision 57: Queued, Blocked or Held, when it has an open blocker. */
      wait: itemWaitSchema.optional(),
      /** DKT-135: its activity lines on the epic map, the same reading as Work. */
      activity: cardActivitySchema.nullable().optional(),
    }),
  ),
  /** Active and inactive records in scope, owner first (UI_SPEC §6.3.5). */
  decisions: z.array(decisionRecordSchema.extend(decisionSourceFields)),
  /** The Checklist history dialog. */
  plan_history: z.array(planVersionSchema),
  /** The Activity tab, newest first. */
  activity: z.array(activityRowSchema),
  open_packet: z
    .object({
      packet_id: z.string(),
      round: z.number().int(),
      stale: z.boolean(),
      /** Decision 48: a split moved acceptance criteria after this packet was built. */
      criteria_changed: z.boolean().optional(),
      to_verify: z.number().int(),
      /** The agent's estimate, for "about 10 min" (UI_SPEC §6.3). */
      estimate: z.string().nullable(),
      /** First packet step's staged verify target for the epic Release tab. */
      verify_target: z.string().nullable(),
      /** DKT-306: the owner is discussing this review (optional; filled by DKT-659). */
      discussion: questionDiscussionSchema.optional(),
    })
    .nullable(),
  /** "Created from your human review of RCP-12 (…)": set on Bugs and follow-ups made by a review decision. */
  from_review: z
    .object({
      item_id: z.string(),
      round: z.number().int(),
      hr_item_id: z.string(),
      /** The human review item's text, for the banner. */
      text: z.string().nullable(),
    })
    .nullable(),
  /** "Waiting for <agent> to read it" (BUILD_SPEC §5.7). */
  answer_unread: z.boolean(),
  /** Latest answered question: relay wake and one-time answer delivery are independent. */
  latest_question_status: z
    .strictObject({
      question_id: z.string(),
      answered_at: z.string(),
      coordinator: z.string().nullable(),
      relay_state: z.enum([
        'none',
        'pending',
        'attempted',
        'acknowledged',
        'withdrawn',
        'discarded',
      ]),
      relay_attempt_count: z.number().int().nonnegative(),
      relay_acknowledged_at: z.string().nullable(),
      /** Both names reflect the same persisted run-bound read timestamp. */
      delivered_at: z.string().nullable(),
      read_by_agent_at: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /** The owner's latest answer, kept separate from strict relay-status facts. */
  latest_answer: z
    .strictObject({ question_id: z.string(), question: z.string(), answer: z.string() })
    .nullable()
    .optional(),
  /** DKT-306: the questions of this epic or ticket, and its answers (optional; filled by DKT-659). */
  questions: itemQuestionsSchema.optional(),
  /** The server-chosen lost answer shown in this epic's headline. */
  answer_pick: z.strictObject({ question_id: z.string(), item_id: z.string() }).optional(),
  /** Decision 47: the open question's answer dialog content; null on an older question. */
  question_form: questionFormSchema.nullable().optional(),
  /** DKT-656: the open question's version as read here; an answer names it. */
  question_version: z
    .strictObject({ question_id: z.string(), version: z.number().int() })
    .nullable()
    .optional(),
  /** Exact planning-document versions linked from an open epic question. */
  documents: z.array(planningDocumentLinkSchema).optional(),
  notes_unread: z.number().int(),
  label_briefs: z.array(z.object({ name: z.string(), brief_md: z.string() })),
  links: z.array(linkEdgeSchema),
  /** Items linked to this item (or, for an epic, its children) that aren't among them: 1-hop and "Outside this epic" cards. */
  outside: z.array(
    itemSummarySchema.extend({ activity: cardActivitySchema.nullable().optional() }),
  ),
  /**
   * "Instructions: docket-worker · Recipe App's copy v2" on each run that
   * reported them on claim_lead (decision 30; UI_SPEC §6.7b-1; optional; B26).
   */
  run_instructions: z.array(runInstructionsSchema).optional(),
  /**
   * Decision 37 (B42; optional): the item's open problems, the owner's and
   * the ones agents are handling, for the problem banner.
   */
  problems: z.array(problemSchema).optional(),
  /** Decision 37 (B42; optional): open proposed resolutions about the item in general. */
  resolutions: z.array(resolutionRowSchema).optional(),
  /** Decision 45 (B54; optional): the wait card of the item's parked lead. */
  wait: waitCardSchema.nullable().optional(),
  /** Decision 45 (B54; optional): parked runs this item would unblock. */
  waiting_runs: z.object({ total: z.number().int(), rows: z.array(waitingRunSchema) }).optional(),
  /** Decision 54 (optional): an open epic's outside dependencies; empty means none. */
  epic_waits: z.array(epicWaitSchema.extend({ reason: z.string().optional() })).optional(),
  /** Decision 57 (optional): Queued, Blocked or Held while it has an open blocker; else absent. */
  item_wait: itemWaitSchema.optional(),
  /** Decision 58 (optional): an epic's Inbox or Planning tickets, before or after it started. */
  epic_readiness: epicReadinessSchema.optional(),
  /** Existing ticket blockers crossing this epic's boundary, or touching this ticket. */
  cross_epic_links: z.array(crossEpicTicketLinkSchema).optional(),
  /** An epic's ticket declarations, including Planning tickets absent from the registry. */
  epic_shared_changes: z
    .object({
      parts: z.array(z.object({ part: z.string(), tickets: z.array(z.string()) })),
      undeclared: z.object({ count: z.number().int(), tickets: z.array(z.string()) }),
    })
    .optional(),
  /** Decision 62 (optional): an open epic's tickets added after it started, and how many are untriaged. */
  epic_midflight: epicMidflightSchema.optional(),
  /**
   * DKT-60 FR-405 (DKT-89, optional): on an epic, its postmortem; null once it
   * started and before the producer writes it.
   */
  epic_postmortem: epicPostmortemSchema.nullable().optional(),
  /**
   * DKT-153 (on an epic, not canceled): where its planning stands, the owner's
   * request, whether Start planning is offered, the latest readiness result
   * recorded on the epic and how many tickets are Ready.
   */
  epic_planning: epicPlanningSchema.optional(),
  /** The latest submitted planning set, including exact pinned versions. */
  planning_set: z
    .object({
      documents: z.array(z.object({ name: z.string(), document_version_id: z.string() })),
      approved: z.boolean(),
      current: z.boolean(),
    })
    .optional(),
  /** Decision 67 (on an epic): its Release, and the open tickets and bugs that hold it. */
  release: releaseDetailSchema.optional(),
  /**
   * DKT-151 FR-011 (on an open epic): the Release tab, with whether it releases on
   * itself or through its legacy Release ticket, and each gate's state.
   */
  epic_release: epicReleaseStateSchema.optional(),
  /** Decision 67 (on a Release): the other open tickets and bugs in its epic that hold it. */
  release_hold: releaseHoldSchema.optional(),
  /** DKT-367 (on a ticket, not an epic): its actuals per phase, computed from its history. */
  actuals: ticketActualsSchema.optional(),
});
export type ItemDetailResponse = z.infer<typeof itemDetailResponse>;

export const noEpicParams = input({ key: z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/) });
export const noEpicResponse = jsonResponse({
  project: z.string(),
  group: z.literal('no-epic'),
  title: z.literal('No epic'),
  rollup: epicRollupSchema,
});
export type NoEpicResponse = z.infer<typeof noEpicResponse>;

/** DKT-114: older activity is fetched separately; the existing first page stays intact.
 * DKT-123 registers GET /api/items/:id/activity with these schemas when its handler lands. */
export const itemActivityPageQuery = input({
  cursor: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export const itemActivityPageResponse = jsonResponse({
  activity: z.array(activityRowSchema).max(200),
  next_cursor: z.string().nullable(),
});
export type ItemActivityPageResponse = z.infer<typeof itemActivityPageResponse>;

// ---- GET /api/agents ----

export const agentRowSchema = z.object({
  row_kind: z.enum(['run', 'subagent_log']),
  run_id: z.string().nullable(),
  /** Null for subagent log rows ("log entry"). */
  run_state: runStateSchema.nullable(),
  client: z.string(),
  label: z.string().nullable(),
  item_id: z.string(),
  item_title: z.string(),
  project: z.string(),
  /** Doing / did. */
  doing: z.string().nullable(),
  last_signal_at: z.string().nullable(),
  last_signal_kind: z.enum(SIGNAL_KINDS).nullable(),
  lease_expires_at: z.string().nullable(),
  lease: z.enum(['held', 'expired', 'paused', 'released', 'none']),
  /** How we know, for agent-reported, observed or relayed rows. */
  provenance: z.enum([...PROVENANCES, ...SUBAGENT_PROVENANCES]).nullable(),
  /** What a parked run waits on (B20): "parked · waiting on the coordinator". */
  lead_parked: leadParkedSchema.nullable().optional(),
  /** Decision 42: the story's producer, the activity flag, and who last set the status. */
  producer: z.string().optional(),
  activity: runActivitySchema.optional(),
  updated_by: z.string().optional(),
  /** Decision 44: a coordinator's time-limited park, holding or just run out. */
  coordinator_park: coordinatorParkSchema.optional(),
  at: z.string(),
});
export type AgentRow = z.infer<typeof agentRowSchema>;

export const agentsQuery = input({ scope: scopeSchema });
export const agentsResponse = jsonResponse({ rows: z.array(agentRowSchema) });
export type AgentsResponse = z.infer<typeof agentsResponse>;

// Exact, owner-only custody read for a historical run. The Agents view intentionally
// keeps only a recent ended slice; cleanup must never infer absence from that slice.
export const runCustodyParams = input({ id: z.string().regex(/^run_[A-Za-z0-9_-]{1,96}$/) });
export const runCustodyResponse = jsonResponse({
  run_id: z.string(),
  item_id: z.string(),
  dispatch_id: z.string().nullable(),
  run_state: runStateSchema,
  lease: z.enum(['held', 'expired', 'paused', 'released', 'none']),
  at: z.string(),
});
export type RunCustodyResponse = z.infer<typeof runCustodyResponse>;

// ---- GET /api/search ----

export const searchQuery = input({
  q: longText(200),
  /** A ranking hint from the shell; results still cover every project. */
  project: z
    .string()
    .regex(/^[A-Z]{2,5}$/)
    .optional(),
  expanded: z.literal('true').optional(),
});
export const searchResponse = jsonResponse({
  total: z.number().int().nonnegative(),
  items: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      type: itemTypeSchema,
      status: statusSchema,
      project: z.string(),
      jira_key: z.string().nullable(),
      archived: z.boolean(),
      /** Included for Done candidates in the review Move picker. */
      review_item_count: z.number().optional(),
      /**
       * B35: why it matched, when not by ID, Jira key or text: `step_source` is a work step
       * whose `source` holds the query (a Jira sub-task's key), named in `step`.
       */
      matched: z.enum(['step_source']).optional(),
      step: z.object({ id: z.string(), text: z.string(), source: z.string() }).optional(),
    }),
  ),
  labels: z.array(z.object({ project: z.string(), name: z.string() })),
  views: z.array(z.object({ key: z.string(), label: z.string(), path: z.string() })),
});
export type SearchResponse = z.infer<typeof searchResponse>;

// ---- Routes ----

export const readRoutes = {
  'bootstrap.get': route({
    method: 'GET',
    path: '/api/bootstrap',
    group: 'read',
    params: noInput,
    query: noInput,
    body: null,
    response: json(bootstrapResponse),
  }),
  'needsYou.get': route({
    method: 'GET',
    path: '/api/needs-you',
    group: 'read',
    params: noInput,
    query: needsYouQuery,
    body: null,
    response: json(needsYouResponse),
  }),
  /** Board, list and map; `layout=timeline` adds dates and forecasts (US8). */
  'work.get': route({
    method: 'GET',
    path: '/api/work',
    group: 'read',
    params: noInput,
    query: workQuery,
    body: null,
    response: json(workResponse),
  }),
  'items.get': route({
    method: 'GET',
    path: '/api/items/:id',
    group: 'read',
    params: itemParams,
    query: noInput,
    body: null,
    response: json(itemDetailResponse),
  }),
  'projects.noEpic': route({
    method: 'GET',
    path: '/api/projects/:key/no-epic',
    group: 'read',
    params: noEpicParams,
    query: noInput,
    body: null,
    response: json(noEpicResponse),
  }),
  /** DKT-123: stable older pages beyond the item detail's first 200 rows. */
  'items.activity': route({
    method: 'GET',
    path: '/api/items/:id/activity',
    group: 'read',
    params: itemParams,
    query: itemActivityPageQuery,
    body: null,
    response: json(itemActivityPageResponse),
  }),
  'agents.list': route({
    method: 'GET',
    path: '/api/agents',
    group: 'read',
    params: noInput,
    query: agentsQuery,
    body: null,
    response: json(agentsResponse),
  }),
  'runs.custody': route({
    method: 'GET',
    path: '/api/runs/:id/custody',
    group: 'read',
    params: runCustodyParams,
    query: noInput,
    body: null,
    response: json(runCustodyResponse),
  }),
  'search.get': route({
    method: 'GET',
    path: '/api/search',
    group: 'read',
    params: noInput,
    query: searchQuery,
    body: null,
    response: json(searchResponse),
  }),
  /** Implemented in B2 (contracts/events.md). */
  'stream.get': route({
    method: 'GET',
    path: '/api/stream',
    group: 'read',
    params: noInput,
    query: noInput,
    body: null,
    response: { kind: 'sse' },
  }),
} as const;
