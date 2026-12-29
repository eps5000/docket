/**
 * MCP shared types (MCP_SPEC §4) as zod schemas: the source of truth for the
 * output schemas of every tool. Field names, optionality and enums follow
 * §4 exactly. Shared contract file (tasks.md, Slice rules).
 */
import { EXIT_VIAS, exitLeftSchema, exitReportSchema } from '../exit-report.js';
import { z } from 'zod';
import { EPIC_SUBSTATUSES, TICKET_SUBSTATUSES } from '../workflow/state.js';
import { FACT_NAMES } from '../workflow/facts.js';
import { ALIAS_MARK } from './common.js';
import { questionChoiceSchema } from './question-form.js';
import { contextSharedSchema } from './shared-changes.js';
import { WAIT_KINDS } from '../wait-kind.js';
import { knownGapsSchema } from '../epic-readiness.js';
import { releaseHoldSchema } from '../release.js';
import { epicMidflightSchema } from '../midflight.js';
import { epicPostmortemSchema } from '../postmortem.js';
import { needsShapingSchema } from '../shaping.js';
import { epicPlanningStepSchema, planningRequestSchema } from '../epic-planning.js';
import {
  ADDED_BY,
  CHECK_STATES,
  CLOSED_BY,
  DECISION_AUTHORITIES,
  DECISION_PROVENANCES,
  DECISION_PLACES,
  DECISION_STATUSES,
  DOC_KINDS,
  END_REASONS,
  EVENT_TYPES,
  HUMAN_REVIEW_STATES,
  HR_ITEM_KINDS,
  QUESTION_REACHES,
  QUESTION_STATES,
  ITEM_TYPES,
  ITEM_TYPE_ALIASES,
  ITEM_TYPE_INPUTS,
  PACKET_STATES,
  PROVENANCES,
  RESOURCE_KINDS,
  RESOLUTION_KINDS,
  RESOLUTION_STATES,
  REVIEW_KINDS,
  RUN_STATES,
  SATISFIED_WHEN,
  STATUSES,
  SUBAGENT_PROVENANCES,
  WORK_STEP_STATES,
  WORKSPACE_STATES,
} from '../enums.js';

// ---- Scalars ----

export const statusSchema = z.enum(STATUSES);
export const itemTypeSchema = z.enum(ITEM_TYPES);
/**
 * A type as tools take it (decision 67): the six types, plus Story and Task,
 * stored as Implementation. Definitions list only the six.
 */
export const itemTypeInputSchema = z
  .enum(ITEM_TYPE_INPUTS)
  .meta({ [ALIAS_MARK]: Object.keys(ITEM_TYPE_ALIASES) });
export const prioritySchema = z.literal([1, 2, 3]);
export const runStateSchema = z.enum(RUN_STATES);
export const provenanceSchema = z.enum(PROVENANCES);
export const eventTypeSchema = z.enum(EVENT_TYPES);
export const docKindSchema = z.enum(DOC_KINDS);
export const satisfiedWhenSchema = z.enum(SATISFIED_WHEN);
export const workStepStateSchema = z.enum(WORK_STEP_STATES);
export const checkStateSchema = z.enum(CHECK_STATES);
export const humanReviewStateSchema = z.enum(HUMAN_REVIEW_STATES);
export const reviewKindSchema = z.enum(REVIEW_KINDS);
export const addedBySchema = z.enum(ADDED_BY);
export const endReasonSchema = z.enum(END_REASONS);
export const workspaceStateSchema = z.enum(WORKSPACE_STATES);
export const resourceKindSchema = z.enum(RESOURCE_KINDS);

// ---- ItemSummary and Item ----

export const leadSchema = z.object({
  client: z.string(),
  label: z.string().nullable(),
  run_id: z.string(),
  run_state: runStateSchema,
});

export const humanReviewCountsSchema = z.object({
  declared: z.number().int(),
  ready: z.number().int(),
  approved: z.number().int(),
  deferred: z.number().int(),
});

export const workflowStateSchema = z.object({
  phase: z.enum(['inbox', 'planning', 'build', 'release', 'closed']),
  status: statusSchema,
  substatus: z.enum([...EPIC_SUBSTATUSES, ...TICKET_SUBSTATUSES]),
  next_owner: z
    .enum([
      'owner',
      'producer',
      'planner',
      'verifier',
      'implementer',
      'coordinator',
      'promote_runner',
    ])
    .nullable(),
  next_action: z.string().nullable(),
  /** Machine-readable primary action, used for owner routing without matching sentence text. */
  next_reason: z.enum(['review_placement']).optional(),
  pending_steps: z
    .array(
      z.object({
        kind: z.string(),
        label: z.string(),
        satisfied_by: z.string(),
        actor: z
          .enum([
            'owner',
            'producer',
            'planner',
            'verifier',
            'implementer',
            'coordinator',
            'promote_runner',
          ])
          .nullable(),
      }),
    )
    .optional(),
  owner_step: z
    .object({
      kind: z.enum(['host_install', 'release_review', 'owner_decision', 'epic_ready']),
      target: z.string(),
      text: z.string(),
      source: z.enum(['declared', 'human_review', 'question', 'workflow']),
      declared_by: z.string().optional(),
      declared_at: z.string().optional(),
    })
    .optional(),
  blocking: z.array(z.enum(FACT_NAMES)),
  pr_fact_source: z.enum(['sync', 'reported', 'unknown']).optional(),
  flags: z.object({
    owner_waits: z.number().int(),
    problems: z.number().int(),
    pinned: z.boolean(),
    disagrees: z.boolean(),
    grandfathered: z.boolean(),
    planning_historical: z.boolean(),
    planning_legacy: z.boolean(),
  }),
  definition: z.object({ id: z.string(), version: z.number().int() }),
  token: z.string(),
});

export const itemSummarySchema = z.object({
  id: z.string(),
  project: z.string(),
  type: itemTypeSchema,
  title: z.string(),
  status: statusSchema,
  /** Present only while a stored status pin exists. */
  status_pin: statusSchema.optional(),
  status_pin_by: z.string().nullable().optional(),
  priority: prioritySchema,
  epic: z.string().nullable(),
  /** The epic's title (B3 resolution 9). */
  epic_title: z.string().nullable(),
  labels: z.array(z.string()),
  blocked: z.boolean(),
  /** Unresolved blockers only. */
  blocked_by: z.array(z.string()),
  /** How many items finishing this one would unblock (B3 resolution 9). */
  unblocks: z.number().int(),
  lead: leadSchema.nullable(),
  human_review: humanReviewCountsSchema,
  planned_start: z.string().nullable(),
  planned_end: z.string().nullable(),
  effort: z.number().nullable(),
  archived: z.boolean(),
  jira_key: z.string().nullable(),
  version: z.number().int(),
  updated_at: z.string(),
  workflow_state: workflowStateSchema.optional(),
  /**
   * Decision 65: an agent created it unshaped, or the owner asked a planner to
   * shape it, and it still lacks an outcome, acceptance or its shared changes
   * declaration. Absent otherwise, and once it is Ready.
   */
  needs_shaping: needsShapingSchema.optional(),
  /** Decision 67: the type was inferred (from Story or Task, or a Jira import); absent once set. */
  type_inferred: z.literal(true).optional(),
  /** Decision 67: the type it had before (Story, Task) or in Jira, kept as a reference. */
  type_original: z.string().optional(),
  /** Decision 67: an Implementation ticket that changes a shared environment others depend on. */
  rollout: z.literal(true).optional(),
});
export type ItemSummary = z.infer<typeof itemSummarySchema>;

export const linkRefSchema = z.object({
  link_id: z.string(),
  reason: z.string().nullable().optional(),
  id: z.string(),
  title: z.string(),
  status: statusSchema,
  project: z.string(),
  /** Blocks links only: the effective rule. */
  satisfied_when: satisfiedWhenSchema.optional(),
  /** Blocks links only: true when this blocker no longer blocks. */
  cleared: z.boolean().optional(),
  merge_detail: z.string().optional(),
  waiting_for: z.enum(['done', 'merge', 'verification']).nullable().optional(),
});
export type LinkRef = z.infer<typeof linkRefSchema>;

export const subagentEntrySchema = z.object({
  name: z.string(),
  outcome: z.string(),
  evidence: z.string().nullable(),
  provenance: z.enum(SUBAGENT_PROVENANCES),
  child_run_id: z.string().nullable(),
  at: z.string(),
});

export const workStepSchema = z.object({
  id: z.string(),
  text: z.string(),
  state: workStepStateSchema,
  was_text: z.string().nullable(),
  change_reason: z.string().nullable(),
  added_by: addedBySchema,
  from_review: z.object({ round: z.number().int(), hr_item_id: z.string() }).nullable(),
  subagents: z.array(subagentEntrySchema),
  state_by: z.string().nullable(),
  state_at: z.string().nullable(),
  /** Where the step came from, for example a Jira key (decision 33). */
  source: z.string().nullable(),
  /** True when the step carries details; ordinary reads show a `· details` marker. */
  has_details: z.boolean(),
  /** Only in get_step, get_item view 'full', and get_context's current step (MCP_SPEC §4). */
  details_md: z.string().nullable().optional(),
  /** Counts edits to the details; 0 before the first. The owner's edits check it. */
  details_version: z.number().int().optional(),
});
export type WorkStep = z.infer<typeof workStepSchema>;

/** One entry of a step's history (get_step; MCP_SPEC §5.12, B33 resolutions). */
export const stepHistoryEntrySchema = z.object({
  at: z.string(),
  by: z.string(),
  change: z.enum(['added', 'text', 'state', 'details', 'source']),
  from: z.string().nullable().optional(),
  to: z.string().nullable().optional(),
  /** The reason for a wording change, or the note on a state change. */
  note: z.string().nullable().optional(),
});
export type StepHistoryEntry = z.infer<typeof stepHistoryEntrySchema>;

export const checkSchema = z.object({
  id: z.string(),
  text: z.string(),
  state: checkStateSchema,
  evidence: z.string().nullable(),
  provenance: provenanceSchema,
  after_review: z.boolean(),
  added_by: addedBySchema,
});
export type Check = z.infer<typeof checkSchema>;

export const humanReviewItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  state: humanReviewStateSchema,
  added_by: addedBySchema,
  /** The agent client that declared it; null when the owner added it (B3 resolution 9). */
  added_by_client: z.string().nullable(),
  locked: z.boolean(),
  version: z.number().int(),
  last_decision: z
    .object({
      kind: reviewKindSchema,
      note: z.string().nullable(),
      round: z.number().int(),
      at: z.string(),
      result_ref: z.string().nullable(),
    })
    .nullable(),
  follow_up_item_id: z.string().nullable(),
  must_pass_before_release: z.boolean().optional(),
  must_pass_reason: z.string().nullable().optional(),
  move_proposal: z
    .object({ reason: z.string(), destination_item_id: z.string(), proposed_by: z.string() })
    .optional(),
  moved_to: z
    .object({ item_id: z.string(), hr_item_id: z.string(), reason: z.string() })
    .optional(),
  moved_from: z
    .array(z.object({ item_id: z.string(), hr_item_id: z.string(), reason: z.string() }))
    .optional(),
  /** A generated copy whose original move now points elsewhere (DKT-720). */
  superseded: z
    .object({ current_home_id: z.string().nullable(), no_live_reason: z.string().nullable() })
    .optional(),
  /** DKT-60 FR-108: `release_accept` on a Release's accept item; absent otherwise. */
  kind: z.enum(HR_ITEM_KINDS).optional(),
});
export type HumanReviewItem = z.infer<typeof humanReviewItemSchema>;

// ---- Recovery: workspaces, resources, parking (MCP_SPEC §3 "Workspaces, briefs and resources") ----

/** Where a run's work lives, as reported by the agent. `state` is derived per worktree path. */
export const workspaceSchema = z.object({
  host: z.string().nullable(),
  repo: z.string().nullable(),
  path: z.string().nullable(),
  branch: z.string().nullable(),
  base_ref: z.string().nullable(),
  base_sha: z.string().nullable(),
  head_sha: z.string().nullable(),
  pushed_sha: z.string().nullable(),
  /** Uncommitted changes, as the agent reports them; null when never reported. */
  dirty: z.boolean().nullable(),
  state: workspaceStateSchema,
  updated_at: z.string(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** What a parked run waits on (`park_run`). */
export const waitingOnSchema = z.object({
  items: z.array(z.string()).optional(),
  orchestrator: z.boolean().optional(),
  person: z.boolean().optional(),
  until: z.string().optional(),
  wake: z
    .object({
      actor: z.string(),
      event: z.string(),
      due_at: z.string(),
      source_item: z.string().optional(),
    })
    .optional(),
});
export type WaitingOn = z.infer<typeof waitingOnSchema>;

/** Enough to find a resource again. */
export const resourceLocatorSchema = z.object({
  pid: z.number().int().optional(),
  port: z.number().int().optional(),
  session_id: z.string().optional(),
  container: z.string().optional(),
  path: z.string().optional(),
  host: z.string().optional(),
});
export type ResourceLocator = z.infer<typeof resourceLocatorSchema>;

/** A long-lived thing a run started (`rsc_…`), declared and released through `heartbeat`. */
export const resourceSchema = z.object({
  id: z.string(),
  kind: resourceKindSchema,
  label: z.string(),
  locator: resourceLocatorSchema,
  started_at: z.string(),
  released_at: z.string().nullable(),
  release_note: z.string().nullable(),
});
export type Resource = z.infer<typeof resourceSchema>;

/** The orchestrator's own IDs for a run (for example Orca's), so a coordinator can match its records. */
export const orchestratorRefSchema = z.object({
  name: z.string(),
  dispatch_id: z.string().nullable(),
  task_id: z.string().nullable(),
  run_id: z.string().nullable(),
  worker_session_id: z.string().nullable().optional(),
});
export type OrchestratorRef = z.infer<typeof orchestratorRefSchema>;

/** A namespaced map (≤ 2 KB of JSON), stored as it is and never interpreted. */
export const externalSchema = z.record(z.string(), z.unknown());

export const runParkedSchema = z.object({
  reason: z.string(),
  waiting_on: waitingOnSchema,
  since: z.string(),
  resume_ready: z.boolean(),
});

/** Decision 42: who last set this run's status for it (`update_run_status`). */
export const runStatusUpdateSchema = z.object({
  by: z.string(),
  client: z.string().nullable(),
  at: z.string(),
});
export type RunStatusUpdate = z.infer<typeof runStatusUpdateSchema>;

/**
 * Decision 44: a time-limited park set by a coordinator. `ended_at` is set once
 * the time ran out and the run went back to a short lease, until the run speaks.
 */
export const coordinatorParkSchema = z.object({
  by: z.string(),
  at: z.string(),
  until: z.string(),
  ended_at: z.string().optional(),
});
export type CoordinatorPark = z.infer<typeof coordinatorParkSchema>;

/**
 * Decision 42: real activity newer than the run's last word. `since_parked`:
 * while it is parked. `since_signal`: commits on its branch while it is silent,
 * so its session may be working without Docket. Stays until the run or a
 * coordinator speaks; the state itself doesn't change.
 */
export const runActivitySchema = z.object({
  kind: z.enum(['since_parked', 'since_signal']),
  since: z.string(),
  detected_at: z.string(),
  commits: z.number().int(),
  last_commit: z.string().nullable(),
  branch: z.string().nullable(),
  events: z.number().int(),
  /** `waiting_on.items` that cleared since. */
  cleared_items: z.array(z.string()),
});
export type RunActivity = z.infer<typeof runActivitySchema>;

/**
 * DKT-134 (BUILD_SPEC §5.51): what a run says it is doing. `ci`, `review` and
 * `handoff` are waits it names through a quiet interval; the others are work.
 */
export const ACTIVITY_PHASES = [
  'implementing',
  'checks',
  'ci',
  'review',
  'handoff',
  'investigating',
] as const;
export type ActivityPhase = (typeof ACTIVITY_PHASES)[number];
export const ACTIVITY_WAIT_PHASES = [
  'ci',
  'review',
  'handoff',
] as const satisfies readonly ActivityPhase[];
/** Who acts next: the run itself, its producer (a handoff) or a reviewer. */
export const ACTIVITY_NEXT_ACTORS = ['worker', 'producer', 'reviewer'] as const;
export type ActivityNextActor = (typeof ACTIVITY_NEXT_ACTORS)[number];

/** DKT-134: the latest declaration, attributed. Evidence of intent, never of liveness. */
export const activityDeclarationSchema = z.object({
  phase: z.enum(ACTIVITY_PHASES),
  /** `worker`: the run's own heartbeat. `coordinator`: `update_run_status`. */
  source: z.enum(['worker', 'coordinator']),
  /** The run's actor name, or the coordinator's name. */
  by: z.string(),
  client: z.string().nullable(),
  /** From the run's own MCP session; false for a report from another session or a coordinator. */
  own_session: z.boolean(),
  at: z.string(),
  /** The bounded next check-in, if one was named. */
  due_at: z.string().nullable(),
  next_actor: z.enum(ACTIVITY_NEXT_ACTORS),
});
export type ActivityDeclaration = z.infer<typeof activityDeclarationSchema>;

/**
 * DKT-134: the one current-activity reading of an open run. `live` needs a
 * fresh observation (a same-session MCP signal or Orca presence); a
 * declaration, a claim or a pending CI run never earns it. `expected_wait`: a
 * declared wait inside its check-in. `overdue`: the check-in passed with no
 * signal since. `on_hold`: parked or asking. `unknown`: no current evidence,
 * or fresh observations conflict.
 */
export const currentActivitySchema = z.object({
  state: z.enum(['live', 'expected_wait', 'overdue', 'on_hold', 'unknown']),
  phase: z.enum(ACTIVITY_PHASES).nullable(),
  /**
   * Where this reading comes from: an observation, or the declaration. When
   * `live`, `phase` still comes from `declared`: attribute it to `declared.source`.
   */
  source: z.enum(['session', 'orca', 'worker', 'coordinator']).nullable(),
  /** When that source last spoke. */
  at: z.string().nullable(),
  due_at: z.string().nullable(),
  next_actor: z.enum(ACTIVITY_NEXT_ACTORS).nullable(),
  /** A newer observation says the agent stopped while another says it is active. */
  conflict: z.boolean(),
  declared: activityDeclarationSchema.nullable(),
});
export type CurrentActivity = z.infer<typeof currentActivitySchema>;

/** Decision 45: the two advisory flags on a parked run's wait. */
export const WAIT_FLAG_KINDS = ['wait_no_next_step', 'wait_owner_unasked'] as const;
export type WaitFlagKind = (typeof WAIT_FLAG_KINDS)[number];

export const waitFlagSchema = z.object({
  kind: z.enum(WAIT_FLAG_KINDS),
  /** The item the flag is about: the blocker, or the run's own item. */
  on: z.string(),
  /** When it was raised. */
  since: z.string(),
  /** What moves it: "shape GF-381 or assign it". */
  step: z.string(),
});
export type WaitFlag = z.infer<typeof waitFlagSchema>;

/**
 * Decision 45: what a parked lead waits for, who can move it and how it
 * resumes, derived from what Docket stores. Advisory: it gates nothing.
 */
export const waitCardSchema = z.object({
  run_id: z.string(),
  item_id: z.string(),
  label: z.string().nullable(),
  client: z.string(),
  orchestrator: orchestratorRefSchema.nullable(),
  /** Named blockers, uncleared first, at most `WAIT_FLAGS.card_blockers`. */
  blockers: z.array(
    z.object({
      id: z.string(),
      status: statusSchema,
      clears_when: z.enum(['done', 'merged', 'verified']),
      cleared: z.boolean(),
      /** When this run first parked on it: a re-park doesn't move it. */
      waited_since: z.string(),
      /** Its live lead's name, if it has one. */
      lead: z.string().nullable(),
      /** The item further down the chain that can actually move, when it isn't this one. */
      moves: z.string().nullable(),
    }),
  ),
  /** How many named blockers aren't listed. */
  more_blockers: z.number().int(),
  person: z.boolean(),
  coordinator: z.boolean(),
  until: z.string().nullable(),
  /** The earliest first-park among what it still waits for. */
  waited_since: z.string(),
  next_owner: z.object({
    kind: z.enum(['lead', 'orchestrator', 'coordinator', 'owner']),
    name: z.string(),
    item_id: z.string().nullable(),
    step: z.string(),
  }),
  /** One exact sentence: what clears it, and who continues under which run. */
  resumes_when: z.string(),
  resume_ready: z.boolean(),
  flags: z.array(waitFlagSchema),
  /**
   * Decision 48: the active owner-authority decision the park reason cites that
   * applies to this item at any scope. Derived; null for an agent's decision.
   */
  held_by: z.object({ decision_id: z.string(), title: z.string() }).nullable(),
  /** A named blocker was linked after this run claimed the item: check it holds the whole story. */
  scope_hint: z.string().optional(),
});
export type WaitCard = z.infer<typeof waitCardSchema>;

/** Decision 45: a parked run waiting on this item, shown to whoever picks the item up. */
export const waitingRunSchema = z.object({
  item_id: z.string(),
  run_id: z.string(),
  label: z.string().nullable(),
  waited_since: z.string(),
  /** It waits on this item through another: the direct blocker. */
  via: z.string().nullable(),
});
export type WaitingRun = z.infer<typeof waitingRunSchema>;

export const runSchema = z.object({
  run_id: z.string(),
  parent_run_id: z.string().nullable(),
  client: z.string(),
  label: z.string().nullable(),
  is_lead: z.boolean(),
  run_state: runStateSchema,
  started_at: z.string(),
  last_signal_at: z.string(),
  lease_expires_at: z.string().nullable(),
  current_step_id: z.string().nullable(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  /** Set once the run has ended. */
  end_reason: endReasonSchema.nullable(),
  parked: runParkedSchema.nullable(),
  workspace: workspaceSchema.nullable(),
  orchestrator: orchestratorRefSchema.nullable(),
  brief_document_version_id: z.string().nullable(),
  resources: z.array(resourceSchema),
  /** `get_item` view `full` and `recovery_report` only. */
  external: externalSchema.optional(),
  /** Decision 42: the stable owner of the story across worker handoffs. Present when set. */
  producer: z.string().optional(),
  /** Decision 42: present after a coordinator's `update_run_status`. */
  status_update: runStatusUpdateSchema.optional(),
  /** Decision 44: present while a coordinator's park holds, or just ran out. */
  coordinator_park: coordinatorParkSchema.optional(),
  /** Decision 42: present while newer activity is flagged. */
  activity: runActivitySchema.optional(),
  /** DKT-134: an open run's current activity reading. */
  current_activity: currentActivitySchema.optional(),
  /** Decision 61: how the run finished, once it said (park, release, finish or Done). */
  exit: exitReportSchema.optional(),
});
export type Run = z.infer<typeof runSchema>;

/** Decision 42: a story between workers, still held by its producer until `until`. */
export const producerHoldSchema = z.object({
  producer: z.string(),
  until: z.string(),
  last_worker: z.string().nullable(),
});
export type ProducerHold = z.infer<typeof producerHoldSchema>;

/** `Item.resume`: set when the item is resumable or its last run was interrupted. */
export const itemResumeSchema = z.object({
  workspace: workspaceSchema.nullable(),
  last_pushed_sha: z.string().nullable(),
  brief_document_version_id: z.string().nullable(),
  last_end_reason: endReasonSchema.nullable(),
  unreleased_resources: z.number().int(),
});
export type ItemResume = z.infer<typeof itemResumeSchema>;

export const questionSchema = z.object({
  id: z.string(),
  text: z.string(),
  asked_at: z.string(),
  /** Always readable: a chosen option reads "Chose: <label>", so text-only clients see it. */
  answer: z.string().nullable(),
  answered_at: z.string().nullable(),
  /** Decision 47: present when the owner picked one of the question's options. */
  choice: questionChoiceSchema.optional(),
});
export type Question = z.infer<typeof questionSchema>;

/** DKT-649: one question of an item, as `get_item`, `get_context` and `recovery_report` show it. */
export const agentQuestionSchema = questionSchema.extend({
  /** How far the answer applies; left out when it wasn't recorded. */
  reach: z.enum(QUESTION_REACHES).optional(),
  /** Always in `questions`; on `open_question` only when it can wait or is being discussed. */
  state: z.enum(QUESTION_STATES).optional(),
  /**
   * DKT-608: the owner chose *Let's discuss*: when, and what they wrote (null when they wrote
   * nothing, or for an agent that may not read the question). Ask again with `replaces` and
   * `agreed`, or withdraw it with a reason.
   */
  discussion: z.object({ started_at: z.string(), text: z.string().nullable() }).optional(),
});
export type AgentQuestion = z.infer<typeof agentQuestionSchema>;
/** Ready answers first, then the open ones, then the answers that are for another agent. Only with more than one. */
const agentQuestions = z.array(agentQuestionSchema).optional();

export const docVersionRefSchema = z.object({
  document_version_id: z.string(),
  version_no: z.number().int(),
  mime: z.string(),
  size: z.number().int(),
  sha256: z.string(),
  created_at: z.string(),
  created_by: z.string(),
});
export type DocVersionRef = z.infer<typeof docVersionRefSchema>;

export const eventRowSchema = z.object({
  cursor: z.string(),
  at: z.string(),
  actor: z.string(),
  item_id: z.string().nullable(),
  type: eventTypeSchema,
  summary: z.string(),
});
export type EventRow = z.infer<typeof eventRowSchema>;

export const artifactSchema = z.object({
  kind: z.string(),
  label: z.string(),
  url: z.string().nullable(),
  state: z.string().nullable(),
});
export type Artifact = z.infer<typeof artifactSchema>;

/** DKT-206: future owner work, with the source of each assertion kept distinct. */
export const ownerStepKindSchema = z.enum([
  'host_install',
  'release_review',
  'owner_decision',
  'epic_ready',
]);
export const ownerStepSchema = z.object({
  kind: ownerStepKindSchema,
  target: z.string(),
  text: z.string(),
  source: z.enum(['declared', 'human_review', 'question', 'workflow']),
  declared_by: z.string().optional(),
  declared_at: z.string().optional(),
});
export type OwnerStep = z.infer<typeof ownerStepSchema>;

/**
 * DKT-365 (DKT-359): elapsed hours a shaper expects for each estimated phase.
 * The service checks each is 0 to 40 in quarter-hour steps (lean schema).
 */
export const ESTIMATE_PHASES = ['build', 'review', 'land'] as const;
export const ESTIMATE_LIMITS = { max_hours: 40, step: 0.25 } as const;
export const estimateHoursSchema = z.object({
  build: z.number(),
  review: z.number(),
  land: z.number(),
});
export type EstimateHours = z.infer<typeof estimateHoursSchema>;
/** The current estimate, who set it, and the baseline kept at the first Ready. */
export const estimateSchema = z.object({
  build: z.number(),
  review: z.number(),
  land: z.number(),
  set_by: z.string().nullable(),
  set_at: z.string().nullable(),
  baseline: z.object({ build: z.number(), review: z.number(), land: z.number() }).nullable(),
});
export type Estimate = z.infer<typeof estimateSchema>;

export const itemSchema = itemSummarySchema.extend({
  description_md: z.string(),
  outcome_md: z.string(),
  acceptance: z.array(z.string()),
  owner_steps: z.array(ownerStepSchema).optional(),
  /** DKT-365: present when set. */
  estimate: estimateSchema.optional(),
  links: z.object({
    blocks: z.array(linkRefSchema),
    blocked_by: z.array(linkRefSchema),
    relates: z.array(linkRefSchema),
  }),
  checklist: z.object({
    plan_version: z.number().int(),
    work: z.array(workStepSchema),
    checks: z.array(checkSchema),
    human_review: z.array(humanReviewItemSchema),
    /** Epic id when this item has none and its epic does. */
    reviewed_with_epic: z.string().nullable(),
  }),
  /** Open runs first, then the last 5 ended. */
  runs: z.array(runSchema),
  /** Active decisions in scope, owner first; titles only (B3 resolution 9). Full records: get_context. */
  decisions: z.array(
    z.object({ id: z.string(), title: z.string(), authority: z.enum(DECISION_AUTHORITIES) }),
  ),
  open_question: questionSchema.nullable(),
  /** Decision 48: the ticket this one was split from, when it was. */
  split_from: z.string().optional(),
  /** Decision 48: the tickets split from this one. */
  split_into: z.array(z.string()).optional(),
  /** Set when the item is resumable or its last run was interrupted (MCP_SPEC §4). */
  resume: itemResumeSchema.nullable(),
  /** Decision 42: present while the story is between workers under one producer. */
  producer_hold: producerHoldSchema.optional(),
  /** Decision 58: what implementation will settle, and the owner's approval; absent when none. */
  known_gaps: knownGapsSchema.optional(),
  /** Returned once, then marked read. */
  unread_owner_notes: z.array(z.object({ id: z.string(), text: z.string(), at: z.string() })),
  documents: z.array(
    z.object({
      document_id: z.string(),
      name: z.string(),
      kind: docKindSchema,
      latest: docVersionRefSchema,
    }),
  ),
  packets: z.array(
    z.object({
      packet_id: z.string(),
      round: z.number().int(),
      state: z.enum(PACKET_STATES),
      stale: z.boolean(),
      built_from_commit: z.string(),
      created_at: z.string(),
    }),
  ),
  /** Newest first, max 20. */
  commits: z.array(z.object({ sha: z.string(), branch: z.string().nullable(), at: z.string() })),
  artifacts: z.array(artifactSchema),
  dates_set_by: z.string().nullable(),
  closed_by: z.enum(CLOSED_BY).nullable(),
  /** 20 newest. */
  recent_events: z.array(eventRowSchema),
});
export type Item = z.infer<typeof itemSchema>;

// ---- Lean reads (§3.2; B3 resolution 3) ----

/** Checklist counts shown by `get_item` view `summary`. */
export const checklistCountsSchema = z.object({
  work_done: z.number().int(),
  work_total: z.number().int(),
  checks_pass: z.number().int(),
  checks_total: z.number().int(),
});
export type ChecklistCounts = z.infer<typeof checklistCountsSchema>;

/**
 * What `get_item` returns: an Item, trimmed by `view` and `fields`. `id` and
 * `version` are always present. View `summary` adds the counts and the two
 * flags instead of delivering the question and notes.
 */
export const itemViewSchema = itemSchema.partial().required({ id: true, version: true }).extend({
  counts: checklistCountsSchema.optional(),
  has_open_question: z.boolean().optional(),
  open_question: agentQuestionSchema.nullable().optional(),
  /** Comes with `open_question`, so it is no field to pick: the tool list is at its budget. */
  questions: agentQuestions,
  /** Answers this agent may read that this reply leaves out. They stay unread. */
  unread_answers: z.number().int().optional(),
  unread_owner_notes_count: z.number().int().optional(),
});
export type ItemView = z.infer<typeof itemViewSchema>;

/** A `search_items` row: an ItemSummary, trimmed by `fields`. */
export const itemSummaryViewSchema = itemSummarySchema
  .partial()
  .required({ id: true, version: true });
export type ItemSummaryView = z.infer<typeof itemSummaryViewSchema>;

// ---- Decisions and context ----

/** DKT-570: `all`, every project, is a place of its own (`id` null). */
export const decisionScopeSchema = z.object({
  kind: z.enum(DECISION_PLACES),
  id: z.string().nullable(),
});

export const decisionRecordSchema = z.object({
  id: z.string(),
  project: z.string(),
  scope: decisionScopeSchema,
  title: z.string(),
  decision_md: z.string(),
  rationale_md: z.string().nullable(),
  authority: z.enum(DECISION_AUTHORITIES),
  author: z.string(),
  status: z.enum(DECISION_STATUSES),
  building_ticket_id: z.string().nullable().optional(),
  build_kind: z.enum(['code', 'agent_file']).nullable().optional(),
  build_state: z
    .enum(['waiting_for_ticket', 'waiting_for_deploy', 'waiting_for_approval', 'retired'])
    .nullable()
    .optional(),
  retired_by: z.string().nullable().optional(),
  supersedes_id: z.string().nullable(),
  superseded_by_id: z.string().nullable(),
  created_at: z.string(),
  confirmed_at: z.string().nullable(),
  version: z.number().int(),
  /** Exact active owner publish/confirm source, or null when it cannot be proven. */
  source_event_seq: z.number().int().nullable().optional(),
  /**
   * DKT-60 FR-406: `relayed` for an owner instruction an agent passed on,
   * shown "(relayed, unconfirmed)" until the owner confirms it. Absent means
   * `agent` (or before DKT-90).
   */
  provenance: z.enum(DECISION_PROVENANCES).optional(),
  /** DKT-60 FR-406: who said it, when and where; set when relayed. */
  relayed_from: z.string().nullable().optional(),
});
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;

/** Explicit owner authority, separate from historical free-form decisions. */
export const ownerGrantSchema = z.object({
  id: z.string(),
  project: z.string(),
  scope: z.object({ kind: z.enum(['project', 'epic', 'item']), id: z.string().nullable() }),
  descendants: z.array(z.string()),
  source_event_seq: z.number().int(),
  source_version: z.number().int(),
  source_ref: z.string(),
  source_kind: z.enum(['decision', 'answer', 'ready', 'instruction', 'owner_step']),
  operation: z.string(),
  target: z.string(),
  environment: z.string(),
  role: z.string(),
  required_outcome: z.string(),
  red_lines: z.array(
    z.object({
      operation: z.string(),
      target: z.string().optional(),
      environment: z.string().optional(),
    }),
  ),
  delegated_choices: z.array(z.string()),
  owner_only_choices: z.array(z.string()),
  max_uses: z.number().int(),
  uses_taken: z.number().int(),
  expires_at: z.string(),
  status: z.enum(['active', 'superseded', 'withdrawn']),
  supersedes_id: z.string().nullable(),
  confirmed_at: z.string(),
  version: z.number().int(),
});
export type OwnerGrant = z.infer<typeof ownerGrantSchema>;

export const contextBudgetSchema = z.enum(['small', 'medium', 'large']);

export const contextBundleSchema = z.object({
  /** Decision 53: one line, only while the owner has this project paused. */
  paused: z.string().optional(),
  /**
   * DKT-60 FR-103: the Workflow switches and where they came from, the text
   * after `rules: ` (workflow-switches.ts `rulesLine`). In the always-kept
   * header, never cut by the budget. Optional: absent until DKT-65 fills it.
   */
  rules: z.string().optional(),
  item: itemSchema
    .pick({
      id: true,
      title: true,
      type: true,
      status: true,
      priority: true,
      outcome_md: true,
      acceptance: true,
      open_question: true,
      version: true,
      estimate: true,
    })
    .extend({
      unread_owner_notes: z.number().int(),
      open_question: agentQuestionSchema.nullable(),
      questions: agentQuestions,
    }),
  /** Active, in scope; owner first. */
  decisions: z.array(decisionRecordSchema),
  /** Active typed grants in scope; historical decision prose never appears here as authority. */
  grants: z.array(ownerGrantSchema).optional(),
  /** Bounded reasons why an in-scope active record cannot authorize work. */
  grant_rejections: z
    .object({
      items: z
        .array(
          z.object({
            grant_id: z.string(),
            reason: z.enum(['expired', 'invalid_source', 'conflict']),
          }),
        )
        .max(8),
      truncated: z.boolean(),
    })
    .optional(),
  epic: z.object({ id: z.string(), title: z.string(), outcome_md: z.string() }).nullable(),
  labels: z.array(z.object({ name: z.string(), brief_md: z.string() })),
  blockers: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: statusSchema,
      cleared: z.boolean(),
      merge_detail: z.string().optional(),
      waiting_for: z.string().nullable(),
      outcome_first_line: z.string(),
    }),
  ),
  dependents: z.array(z.object({ id: z.string(), title: z.string(), status: statusSchema })),
  /**
   * The step to work on next (decision 33; MCP_SPEC §5.12): the one in state
   * `current`, else the first `todo`, with its details, placed after the
   * blockers and dependents (BUILD_SPEC §5.15 section 4b). `truncated` when its
   * details were cut; get_step reads them in full. Null when no step is open.
   */
  current_step: z
    .object({
      id: z.string(),
      text: z.string(),
      state: workStepStateSchema,
      source: z.string().nullable(),
      details_md: z.string().nullable(),
      details_version: z.number().int(),
      truncated: z.boolean(),
    })
    .nullable()
    .optional(),
  /** Pending instruction proposals made from this item's runs, preview only. */
  pending_proposals: z
    .object({
      total: z.number().int(),
      rows: z.array(z.object({ id: z.string(), summary: z.string(), target: z.string() })).max(5),
    })
    .optional(),
  /**
   * The project's Workflow notes, current version (decision 29; BUILD_SPEC
   * §5.15 section 5, §5.17). Null when the project has none.
   */
  workflow: z
    .object({
      project: z.string(),
      version_no: z.number().int(),
      content_md: z.string(),
      truncated: z.boolean(),
      /**
       * DKT-60 FR-202 (optional until DKT-75): `default` when the project has
       * no notes of its own and these are Docket's default notes, labelled as
       * such; the switches then stay owner-only until the owner approves the kit.
       */
      source: z.enum(['project', 'default']).optional(),
      /** DKT-60 FR-209: the default these notes are (or were based on), "Docket default 1.0". */
      default_version: z.string().nullable().optional(),
    })
    .nullable(),
  /**
   * Shared changes (decision 36; BUILD_SPEC §5.21 Context; MCP_SPEC §5.15):
   * the item's declaration, overlapping and other in-flight declarations,
   * leases and radar findings, after the Workflow notes. Optional: absent
   * until B39 (T183) fills it.
   */
  shared: contextSharedSchema.optional(),
  /**
   * The item's open problems (owner decision 37; BUILD_SPEC §5.15 section
   * 4d): what's wrong, what fixes it and who acts, in the words the owner
   * reads, with the ID `propose_resolution` takes. Optional (B42).
   */
  /** Decision 45: the wait card of the item's parked lead. */
  wait: waitCardSchema.optional(),
  /**
   * Decision 57: while it has an open blocker, whether it is Queued (its
   * blockers are moving), Blocked (the wait needs attention, and why) or Held.
   * Display only: any open blocker still refuses a claim. Never cut.
   */
  wait_kind: z.object({ kind: z.enum(WAIT_KINDS), text: z.string() }).optional(),
  /**
   * Decision 58: known gaps to shape, each with how it was settled. Placed
   * with the essentials and never cut.
   */
  known_gaps: knownGapsSchema.optional(),
  /** DKT-206: explicit and currently derived owner steps for this item. */
  owner_steps: z.array(ownerStepSchema).optional(),
  owner_steps_total: z.number().int().optional(),
  /**
   * Decision 67: on an epic's Release, the other open tickets and bugs in the
   * epic that hold it back from Review and Done. Never cut.
   */
  release_hold: releaseHoldSchema.optional(),
  /**
   * DKT-60 FR-405: on a started epic, its tickets added mid-flight with each
   * one's reason (or none yet) and self-readied mark; on such a ticket, its
   * own entry. Bounded, never cut.
   */
  midflight: epicMidflightSchema.optional(),
  /**
   * DKT-60 FR-405 (DKT-89): on an epic, its postmortem with the mid-flight
   * counts, signals and each lesson's proposal state and recurring mark; null
   * on a started epic whose postmortem isn't written yet. Never cut.
   */
  postmortem: epicPostmortemSchema.nullable().optional(),
  /**
   * DKT-153: on an Inbox or Planning epic, the owner's planning request, and
   * who picked it up once a producer claimed the epic. Never cut.
   */
  planning_request: planningRequestSchema.optional(),
  /** DKT-246: the epic's fixed planning steps, including incomplete reasons. */
  planning_steps: z.array(epicPlanningStepSchema).length(4).optional(),
  workflow_state: workflowStateSchema.optional(),
  /**
   * Decision 61: the last lead's partial exit, while nobody has acted on it:
   * what it left, why, and what would finish each. Never cut.
   */
  finished_partly: z
    .object({
      run_id: z.string(),
      label: z.string().nullable(),
      via: z.enum(EXIT_VIAS),
      at: z.string(),
      left: z.array(exitLeftSchema),
    })
    .optional(),
  /** Decision 45: parked runs this item would unblock, at most `WAIT_FLAGS.context_waiters`. */
  waiting_runs: z.object({ total: z.number().int(), rows: z.array(waitingRunSchema) }).optional(),
  problems: z
    .array(
      z.object({
        id: z.string(),
        kind: z.string(),
        what: z.string(),
        fix: z.string(),
        who: z.enum(['agent', 'owner']),
        who_text: z.string(),
      }),
    )
    .optional(),
  /**
   * The newest proposed resolutions for the item, up to 5, with the owner's
   * choice and note once decided (decision 37). Optional (B42).
   */
  resolutions: z
    .array(
      z.object({
        id: z.string(),
        problem_id: z.string().nullable(),
        kind: z.enum(RESOLUTION_KINDS),
        state: z.enum(RESOLUTION_STATES),
        note: z.string().nullable(),
      }),
    )
    .optional(),
  planning_docs: z.array(
    z.object({
      name: z.string(),
      version_no: z.number().int(),
      content_md: z.string().nullable(),
      truncated: z.boolean(),
    }),
  ),
  last_review: z
    .object({
      round: z.number().int(),
      items: z.array(
        z.object({ text: z.string(), kind: reviewKindSchema, note: z.string().nullable() }),
      ),
    })
    .nullable(),
  budget: contextBudgetSchema,
  truncated_sections: z.array(z.string()),
});
export type ContextBundle = z.infer<typeof contextBundleSchema>;

// ---- Errors ----

/** ToolError (§4) lives with the error codes in errors.ts; re-exported here with the other types. */
export { toolErrorSchema } from '../errors.js';
