/**
 * `get_digest` (owner decision 40; MCP_SPEC §5.2): one compact coordinator
 * snapshot in place of the usual round of reads. Every section is capped and
 * carries its full `total`, so the text can say "+N more", and the rendered
 * text never exceeds `DIGEST_MAX_CHARS`. Shared contract file.
 */
import { z } from 'zod';
import { cursor, projectKey, readInput, readOutput } from './common.js';
import {
  WAIT_FLAG_KINDS,
  coordinatorParkSchema,
  prioritySchema,
  runStateSchema,
  workflowStateSchema,
} from './types.js';
import { WAIT_KINDS } from '../wait-kind.js';
import { EXIT_VIAS, exitLeftSchema } from '../exit-report.js';
import { SHAPING_ASKERS, SHAPING_PARTS } from '../shaping.js';

/** The most rows each section lists. */
export const DIGEST_CAPS = {
  next_work: 5,
  bottlenecks: 3,
  ready: 8,
  runs: 8,
  blocked: 5,
  owner: 6,
  problems: 4,
  leases: 4,
  conflicts: 4,
  changed: 6,
  unshaped_epics: 3,
  release_bugs: 3,
  finished_partly: 4,
  needs_shaping: 5,
  untriaged_epics: 3,
  producer_notes: 4,
  resource_inventory: 6,
  planning_requested: 3,
  cross_epic_links: 3,
} as const;

/** The hard cap on the text block: 1,000 tokens at characters ÷ 4 (MCP_SPEC §3.2). */
export const DIGEST_MAX_CHARS = 4_000;
/** The longest free text (a title, a question, a fix) on one digest line. */
export const DIGEST_TEXT_CHARS = 44;

const section = <T extends z.ZodType>(row: T) =>
  z.object({ total: z.number().int(), rows: z.array(row) });

export const digestReadySchema = z.object({
  id: z.string(),
  title: z.string(),
  priority: prioritySchema,
  unblocks: z.number().int(),
});

/** Decision 48: what to start next, ranked by priority, tickets unlocked, then age. */
export const digestNextWorkSchema = z.object({
  id: z.string(),
  title: z.string(),
  priority: prioritySchema,
  /** Open tickets it unlocks, directly or further down. */
  unlocks: z.number().int(),
  reason: z.string(),
});

/** Decision 48: an unowned Inbox or Planning ticket holding up real work. */
export const digestBottleneckSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['inbox', 'planning']),
  unlocks: z.number().int(),
  next: z.string(),
});

export const digestRunSchema = z.object({
  item_id: z.string(),
  run_id: z.string(),
  state: runStateSchema,
  label: z.string().nullable(),
  resume_ready: z.boolean(),
  waiting: z.string().nullable(),
  /** Decision 42: the story's producer, when it has one. */
  producer: z.string().optional(),
  /** Claim custody from a producer's session, shown with the run, never as owner work. */
  producer_session: z.string().optional(),
  /** Decision 42: "2 commits since parked", while flagged. */
  activity: z.string().optional(),
  /** Decision 42: the coordinator who last set this run's status. */
  updated_by: z.string().optional(),
  /** Decision 44: a coordinator's time-limited park, holding or just run out. */
  coordinator_park: coordinatorParkSchema.optional(),
  /** Decision 45: on a parked row, how long it has waited, who moves it and how it resumes. */
  wait: z
    .object({
      since: z.string(),
      /** "orca: shape GF-381 or assign it". */
      next: z.string(),
      flags: z.array(z.enum(WAIT_FLAG_KINDS)),
      /** Decision 48: the active owner decision holding this wait. */
      held_by: z.object({ decision_id: z.string(), title: z.string() }).optional(),
      /** Once it can resume: the same run and dispatch to tell. */
      relay: z.string().optional(),
    })
    .optional(),
});

export const digestBlockedSchema = z.object({
  id: z.string(),
  title: z.string(),
  priority: prioritySchema,
  unblocks: z.number().int(),
  blocked_by: z.array(z.string()),
  /** Decision 57: Queued (its blockers are moving), Blocked (needs attention) or Held. */
  wait: z.enum(WAIT_KINDS),
  /** Why it is Blocked or Held, in plain words; absent when Queued. */
  why: z.string().optional(),
});

export const digestOwnerSchema = z.object({
  kind: z.string(),
  item_id: z.string().nullable(),
  text: z.string(),
  /** Full owner action, including agent-file proposals, lives at this route. */
  target: z.string().optional(),
});

export const digestProblemSchema = z.object({
  id: z.string(),
  kind: z.string(),
  item_id: z.string().nullable(),
  fix: z.string(),
  target: z.string().optional(),
});

export const digestLeaseSchema = z.object({
  part: z.string(),
  item_id: z.string(),
  until: z.string(),
});

export const digestResourceSchema = z.object({
  item_id: z.string(),
  run_id: z.string(),
  dispatch_id: z.string(),
  state: z.enum(['active', 'parked', 'completed']),
  epic: z.string().nullable(),
  heartbeat_age_s: z.number().int().nullable(),
  terminal_state: z.string(),
  protected_hold: z.boolean(),
  live_terminals: z.number().int(),
  suspected_processes: z.number().int(),
  worktree_status: z.string(),
  artifacts: z.string(),
  stale: z.boolean(),
});

export const digestConflictSchema = z.object({
  items: z.array(z.string()),
  parts: z.array(z.string()),
  outcome: z.string(),
});

/** Decision 58: an epic already In progress (or in Review) with Inbox or Planning tickets. */
export const digestUnshapedEpicSchema = z.object({
  id: z.string(),
  title: z.string(),
  unshaped: z.array(z.string()),
});

/** Decisions 64 and 67: an open epic with open bugs, and the Release they hold (null: none). */
export const digestReleaseBugsSchema = z.object({
  epic: z.string(),
  release: z.string().nullable(),
  bugs: z.array(z.string()),
});

/**
 * Decision 61: a lead that finished partly, until someone acts on the ticket:
 * moves the items, links the ticket that will finish them, starts work, asks
 * the owner or closes them with a note.
 */
export const digestFinishedPartlySchema = z.object({
  item_id: z.string(),
  title: z.string(),
  run_id: z.string(),
  label: z.string().nullable(),
  producer: z.string().optional(),
  via: z.enum(EXIT_VIAS),
  at: z.string(),
  left: z.array(exitLeftSchema),
});

/** Decision 62: an open epic with tickets added after it started that are still in Inbox. */
export const digestUntriagedEpicSchema = z.object({
  id: z.string(),
  title: z.string(),
  untriaged: z.array(z.object({ id: z.string(), type: z.string() })),
});

/** Decision 65: a ticket for a planner to shape: what it lacks, and who asked. */
export const digestNeedsShapingSchema = z.object({
  id: z.string(),
  title: z.string(),
  epic: z.string().nullable(),
  missing: z.array(z.enum(SHAPING_PARTS)),
  asked_by: z.enum(SHAPING_ASKERS),
  /** The owner's note to the planner. */
  note: z.string().nullable(),
});

export const digestChangeSchema = z.object({
  cursor: z.string(),
  item_id: z.string().nullable(),
  type: z.string(),
});

/**
 * DKT-153: an Inbox or Planning epic whose planning the owner requested, for a
 * producer to claim; `picked_up_by` once one did. Docket starts no agent.
 */
export const digestPlanningRequestedSchema = z.object({
  id: z.string(),
  title: z.string(),
  at: z.string(),
  note: z.string().nullable(),
  picked_up_by: z.string().optional(),
});

/** A legacy ticket dependency crossing two epic boundaries. */
export const crossEpicTicketLinkSchema = z.object({
  link_id: z.string(),
  from: z.string(),
  to: z.string(),
  from_epic: z.string(),
  to_epic: z.string(),
});

/** DKT-114: an explicitly producer-directed note, with its ticket route. */
export const digestProducerNoteSchema = z.object({
  item_id: z.string(),
  title: z.string().max(DIGEST_TEXT_CHARS),
  text: z.string().max(DIGEST_TEXT_CHARS),
  at: z.string(),
});

/**
 * DKT-301 (DKT-292 S2; BUILD_SPEC §5.65): the one advisory suggestion, the
 * first eligible ranked epic that needs a producer in this project's filtered
 * view of the global order, or null (rendered as "none"). The same value
 * Needs You carries for the same scope. Read-only: nothing is dispatched.
 */
export const digestNextToStartSchema = z.object({
  id: z.string(),
  /** The global rank, not renumbered by the project filter. */
  rank: z.number().int().min(1),
  reason: z.string(),
});

export const getDigestInput = readInput({
  project: projectKey,
  known: z.string().optional(),
  /** Only what changed after this change cursor (`cursor` from an earlier digest or get_changes). */
  cursor: cursor.optional(),
});

const digestBundleOutput = readOutput({
  project: z.string(),
  /** Decision 53: one plain line, only while the owner has this project paused. */
  paused: z.string().optional(),
  /** Decision 56: this project's installed files are behind, and how to take the update. */
  agent_files_update: z.string().optional(),
  /**
   * DKT-60 FR-202 (optional until DKT-75): the project has no notes of its
   * own and works from Docket's default, "RCP works from Docket's default
   * notes 1.0; switches stay owner-only until the owner approves the kit".
   */
  workflow: z.string().optional(),
  /**
   * DKT-60 FR-209 (optional until DKT-75): Docket's default notes are newer
   * than the ones this project's notes were based on; for the producer, "Docket
   * default 1.1 is out; RCP's notes are based on 1.0: propose its change".
   */
  workflow_default_update: z.string().optional(),
  /**
   * DKT-60 FR-408 (optional until DKT-91, then on every digest): each run
   * limit and its source, and the epic's active runs: "4 per epic (Workflow
   * notes) · 4 global (config) · RCP-3 2 active". The only limit to start
   * work against.
   */
  admission: z.string().optional(),
  worker_starter: z.literal("Docket starts this project's workers").optional(),
  /** The current change cursor: pass it to docket-wait, get_changes or the next digest. */
  cursor: z.string(),
  /** The cursor this digest is relative to; null for a full snapshot. */
  since: z.string().nullable(),
  next_work: section(digestNextWorkSchema),
  bottlenecks: section(digestBottleneckSchema),
  ready: section(digestReadySchema),
  runs: section(digestRunSchema),
  blocked: section(digestBlockedSchema),
  owner: section(digestOwnerSchema),
  problems: section(digestProblemSchema),
  leases: section(digestLeaseSchema),
  resource_inventory: z
    .object({
      queued: z.number().int(),
      active: z.number().int(),
      parked: z.number().int(),
      completed: z.number().int(),
      global_limit: z.number().int(),
      global_active: z.number().int(),
      per_epic_limit: z.number().int(),
      rows: section(digestResourceSchema),
    })
    .optional(),
  conflicts: section(digestConflictSchema),
  changed: section(digestChangeSchema),
  /** DKT-301: the advisory next epic to start, or null for an explicit none; on every digest. */
  next_to_start: digestNextToStartSchema.nullable(),
  /** DKT-114: only explicit `add_note to: producer` rows; newest first. */
  producer_notes: z
    .object({
      total: z.number().int(),
      rows: z.array(digestProducerNoteSchema).max(DIGEST_CAPS.producer_notes),
    })
    .optional(),
  /** DKT-153: epics whose planning the owner requested, waiting ones first; absent when none. */
  planning_requested: section(digestPlanningRequestedSchema).optional(),
  workflow_state: section(z.object({ id: z.string(), state: workflowStateSchema })).optional(),
  /** Existing cross-epic ticket blockers; producers resolve these at the epic boundary. */
  cross_epic_links: section(crossEpicTicketLinkSchema).optional(),
  /** Decision 58: "Started with N unshaped tickets", on full snapshots only; absent when none. */
  unshaped_epics: section(digestUnshapedEpicSchema).optional(),
  /** Decisions 64 and 67: open bugs holding each epic's Release; absent when none. */
  release_bugs: section(digestReleaseBugsSchema).optional(),
  /** Decision 61: partial exits nobody has acted on yet, on every digest; absent when none. */
  finished_partly: section(digestFinishedPartlySchema).optional(),
  /** Decision 65: "Needs shaping: N", tickets for the producer to give a planner; absent when none. */
  needs_shaping: section(digestNeedsShapingSchema).optional(),
  /** Decision 62: "Added since this epic started: N untriaged", for the producer to triage; absent when none. */
  untriaged_epics: section(digestUntriagedEpicSchema).optional(),
  /** Decision 67: how many tickets' types are still inferred, on full snapshots; absent at 0. */
  inferred_types: z.number().int().optional(),
});
export const getDigestOutput = digestBundleOutput
  .partial()
  .extend({
    token: z.string(),
    known_rejected: z.string().optional(),
    unchanged: z.literal(true).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      !!value.unchanged === !!value.project ||
      (value.known_rejected !== undefined && !value.project)
    )
      ctx.addIssue({ code: 'custom', message: 'Expected one digest branch.' });
  });
export type Digest = z.infer<typeof digestBundleOutput>;
