/**
 * Response types the UI API shares across route groups (tasks.md T044).
 * They extend the MCP shared types (MCP_SPEC §4) where the shapes match,
 * so the owner and agents read the same records (constitution Principle II).
 *
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { ACTOR_KINDS, SIGNAL_KINDS } from '../enums.js';
import {
  eventRowSchema,
  itemSummarySchema,
  runStateSchema,
  satisfiedWhenSchema,
  runActivitySchema,
  statusSchema,
  waitingOnSchema,
} from '../mcp/types.js';
import { itemWaitSchema } from '../wait-kind.js';
import { epicReadinessSchema } from '../epic-readiness.js';
import { epicReleaseSchema } from '../release.js';
import { epicMidflightSchema } from '../midflight.js';
import { EPIC_HEADLINE_STATES, EPIC_VERDICTS } from '../epic-headline.js';
export { EPIC_HEADLINE_STATES, EPIC_VERDICTS } from '../epic-headline.js';

/** Decision 53: the owner's pause on a project, read from its active pause decision. */
export const projectPauseSchema = z.object({
  decision_id: z.string(),
  reason: z.string(),
  paused_by: z.string(),
  paused_at: z.string(),
});
export type ProjectPause = z.infer<typeof projectPauseSchema>;

/** A project as the shell knows it (BUILD_SPEC §4 `projects`). */
export const projectSchema = z.object({
  key: z.string(),
  name: z.string(),
  short_name: z.string(),
  color: z.string(),
  default_satisfied_when: satisfiedWhenSchema,
  version: z.number().int(),
  /**
   * The agent that created it through onboard_project (`claude · orca-w3`); null
   * when the owner, the seed or a Jira import did. Drives the "created by <agent>
   * · review" chip (decision 31; UI_SPEC §6.7d; optional; B29).
   */
  created_by: z.string().nullable().optional(),
  /** Decision 42: coordinators the owner registered, who may use `update_run_status` here. */
  coordinators: z.array(z.string()).optional(),
  /** Decision 53: present only while the owner has this project paused. */
  paused: projectPauseSchema.optional(),
});
export type Project = z.infer<typeof projectSchema>;

/** A label and its brief (BUILD_SPEC §4 `labels`). */
export const labelSchema = z.object({
  project: z.string(),
  name: z.string(),
  brief_md: z.string().nullable(),
  brief_by: z.string().nullable(),
  brief_at: z.string().nullable(),
});
export type Label = z.infer<typeof labelSchema>;

/** An item summary plus the text fields the owner edits inline (decision 22). */
export const itemTextSchema = itemSummarySchema.extend({
  description_md: z.string(),
  outcome_md: z.string(),
  acceptance: z.array(z.string()),
});
export type ItemText = z.infer<typeof itemTextSchema>;

/**
 * What a parked lead waits on, for the one-line run state on cards, the epic's
 * Tickets list and Agents rows ("parked · waiting on the coordinator · claude";
 * UI_SPEC §5). UI API only (B20): agents read `Run.parked` through get_item.
 * Null when the lead isn't parked.
 */
export const leadParkedSchema = z.object({
  waiting_on: waitingOnSchema,
  since: z.string(),
  resume_ready: z.boolean(),
  /** Decision 42: newer activity while it is parked. */
  activity: runActivitySchema.optional(),
});
export type LeadParked = z.infer<typeof leadParkedSchema>;

/**
 * DKT-135 (UI_SPEC §5 "Activity lines"): the one activity classification Work,
 * Map and item detail show, separate from workflow status. `live` is the only
 * kind with the live mark, and only on fresh observed agent evidence.
 */
export const CARD_ACTIVITY_KINDS = [
  'live',
  'waiting',
  'overdue',
  'on_hold',
  'queued',
  'blocked',
  'unknown',
] as const;
export type CardActivityKind = (typeof CARD_ACTIVITY_KINDS)[number];

/**
 * A piece of an activity line, in fixed server words. `age` is shown as its
 * age after the text ("Orca 42s"; on line 1 "· 12m"); `clock` as a local time
 * ("check-in 14:40"). The web formats times; it never re-classifies.
 */
export const cardActivityPartSchema = z.object({
  text: z.string(),
  age: z.string().optional(),
  clock: z.string().optional(),
  /** Whole layout pieces supplied by the server when one phrase may be shortened. */
  segments: z.array(z.string()).max(3).optional(),
});
export type CardActivityPart = z.infer<typeof cardActivityPartSchema>;

/** A fresh, owner-facing reading of run and wait evidence, separate from workflow status. */
export const cardActivitySchema = z.object({
  kind: z.enum(CARD_ACTIVITY_KINDS),
  /** The live mark: a fresh same-session or Orca observation only (FR-002). */
  live: z.boolean(),
  /** Line 1: the action or wait, or "Current activity unknown". */
  line1: cardActivityPartSchema,
  /** Line 2: the source and its age, then the next event or actor. */
  line2: z.array(cardActivityPartSchema).max(3),
  /** The evidence disclosure: each fact with its source and exact time. */
  details: z
    .array(
      z.object({
        label: z.string(),
        text: z.string(),
        at: z.string().optional(),
        url: z.url().optional(),
      }),
    )
    .max(12),
  /** DKT-179: derived quiet-lead evidence for the amber clock, never an owner action. */
  quiet_lead: z
    .object({
      silent_since: z.string(),
      lease_expires_at: z.string().nullable(),
      holder: z.string(),
    })
    .optional(),
});
export type CardActivity = z.infer<typeof cardActivitySchema>;
export type QuietLead = NonNullable<CardActivity['quiet_lead']>;

/** A workflow run whose identity and source SHA were observed, never inferred from PR checks. */
export const githubWorkflowRunSchema = z.strictObject({
  phase: z.enum(['pr_head', 'combined', 'main']),
  run_id: z.number().int().positive(),
  attempt: z.number().int().positive(),
  head_sha: z.string().regex(/^[0-9a-f]{40}$/i),
  status: z.enum(['pending', 'passed', 'failed']),
  observed_at: z.iso.datetime({ offset: true }),
  /** Attempt start from GitHub; omitted when the source did not provide it. */
  started_at: z.iso.datetime({ offset: true }).optional(),
  completed_at: z.iso.datetime({ offset: true }).optional(),
  jobs: z
    .strictObject({
      total: z.number().int().nonnegative().max(100000),
      completed: z.number().int().nonnegative().max(100),
      running: z.number().int().nonnegative().max(100),
      partial: z.boolean(),
      names: z.array(z.string().max(80)).max(6),
      /** When this attempt's job page was actually read, separate from the run observation. */
      observed_at: z.iso.datetime({ offset: true }).optional(),
      started_at: z.iso.datetime({ offset: true }).optional(),
      completed_at: z.iso.datetime({ offset: true }).optional(),
    })
    .optional(),
});
export type GithubWorkflowRun = z.infer<typeof githubWorkflowRunSchema>;

/** One linked PR for compact Work cards. An absent workflow phase is Unknown. */
export const cardGithubSchema = z.object({
  item_id: z.string(),
  repo: z.string(),
  number: z.number().int().positive(),
  state: z.enum(['open', 'closed', 'merged']),
  checks_status: z.enum(['passed', 'failed', 'pending', 'none']),
  workflow_runs: z.array(githubWorkflowRunSchema).max(3),
  stale: z.boolean(),
});
export type CardGithub = z.infer<typeof cardGithubSchema>;

/** A Work row keeps only fields rendered by Board, List or Map; the item page owns details. */
export const workItemSchema = itemSummarySchema
  .omit({
    unblocks: true,
    planned_start: true,
    planned_end: true,
    effort: true,
    jira_key: true,
    version: true,
    updated_at: true,
  })
  .extend({
    activity: cardActivitySchema.nullable().optional(),
    github: cardGithubSchema.nullable().optional(),
    /** The lead's park, when it is parked (B20). */
    lead_parked: leadParkedSchema.nullable().optional(),
    /**
     * Decision 61: the lead's partial exit, while it waits on the producer: the
     * card's "Finished partly: N items left", with each item's why. Absent otherwise.
     */
    finished_partly: z.object({ left: z.number().int(), reasons: z.array(z.string()) }).optional(),
    /** Decision 42: the story's producer, and whether it is between workers. */
    producer: z.object({ name: z.string(), between_workers: z.boolean() }).optional(),
    /** Review cards with a ready packet open the packet screen directly (UI_SPEC §6.2.1). */
    packet_ready: z.boolean(),
    for_you: z.boolean(),
    last_activity_at: z.string(),
    /**
     * Decision 36 (UI_SPEC §6.3.6; B39): the card's small markers, "overlap" (an
     * undecided overlap question) and "conflict ahead" (an open radar finding).
     * Present only when one is true.
     */
    shared_flags: z.object({ overlap: z.boolean(), conflict: z.boolean() }).optional(),
    /**
     * Decision 48, on Ready items only: whether it can start now, and if not,
     * what it waits on in words. Derived; the stored status doesn't change.
     */
    ready_state: z.object({ startable: z.boolean(), waiting_on: z.string().nullable() }).optional(),
    /**
     * Decision 57, on open items with an open blocker only: Queued, Blocked (and
     * why) or Held, from the server's one classification. Derived; display only.
     */
    wait: itemWaitSchema.optional(),
    /** Decision 62: it joined its epic after the epic started (the map marks it). Present only when true. */
    added_midflight: z.literal(true).optional(),
  });
export type WorkItem = z.infer<typeof workItemSchema>;

/** An Activity row: the event row agents see, plus who kind of actor it was. */
export const activityRowSchema = eventRowSchema.extend({
  actor_kind: z.enum(ACTOR_KINDS),
  project: z.string().nullable(),
  /** New receipt-only notes carry their exact structured identity and detail route. */
  receipt: z
    .object({
      kind: z.enum(['check', 'run', 'commit', 'artifact', 'github-pr', 'github-action']),
      identity: z.string(),
      target: z.string(),
    })
    .optional(),
  /**
   * A review that kept approval notes as owner decisions (owner decision 35):
   * those decisions' IDs, so the row links to them. Absent otherwise.
   */
  decision_ids: z.array(z.string()).optional(),
  /** DKT-453: a note that is a message to the worker or to its producer. */
  to: z.enum(['worker', 'producer']).optional(),
  grant_choice: z
    .strictObject({
      grant_id: z.string(),
      grant_version: z.number().int().positive(),
      reason_code: z.enum(['fit', 'clarity', 'reversibility', 'owner_preference']),
    })
    .optional(),
});
export type ActivityRow = z.infer<typeof activityRowSchema>;

/** Decision 54: another epic, or "no epic" (`epic: null`), that an epic's open chain depends on. */
export const epicWaitSchema = z.object({
  epic: z.string().nullable(),
  title: z.string().nullable(),
  /** Distinct open tickets there that this epic's chain depends on. */
  tickets: z.number().int(),
});
export type EpicWait = z.infer<typeof epicWaitSchema>;

/** A short list headline. The verdict word is supplied by the server's one words table. */
export const epicListHeadlineSchema = z.strictObject({
  verdict: z.enum(EPIC_VERDICTS),
  verdict_word: z.string().min(1),
  text: z.string(),
  at_epic: z.string().optional(),
});
export type EpicListHeadline = z.infer<typeof epicListHeadlineSchema>;

/** The epic page adds the state, second line, owner actions and counts. */
export const epicHeadlineSchema = epicListHeadlineSchema.extend({
  state: z.enum(EPIC_HEADLINE_STATES),
  detail: z.string().optional(),
  action: z.strictObject({ label: z.string(), href: z.string(), primary: z.boolean() }).optional(),
  owner_rows: z.array(
    z.strictObject({
      target: z.string(),
      text: z.string(),
      action: z.strictObject({ label: z.string(), href: z.string() }),
      tickets: z.number().int().nonnegative(),
    }),
  ),
  counts: z.strictObject({
    later: z.number().int().nonnegative(),
    problems: z.number().int().nonnegative(),
    waiting_epics: z.number().int().nonnegative(),
  }),
  /** The epic page can open every count without a second read. Lists omit these entries. */
  entries: z
    .strictObject({
      later: z.array(
        z.strictObject({
          target: z.string(),
          text: z.string(),
          action: z.strictObject({ label: z.string(), href: z.string() }),
          tickets: z.number().int().nonnegative(),
        }),
      ),
      problems: z.array(
        z.strictObject({ target: z.string(), title: z.string(), text: z.string() }),
      ),
      waiting_epics: z.array(z.strictObject({ target: z.string(), title: z.string() })),
    })
    .optional(),
});
export type EpicHeadline = z.infer<typeof epicHeadlineSchema>;

/** Planning-document links belong to an open question, never to an agent's input. */
export const planningDocumentLinkSchema = z.strictObject({
  name: z.string(),
  document_version_id: z.string(),
  role: z.enum(['prototype', 'spec', 'plan', 'other']),
});
export type PlanningDocumentLink = z.infer<typeof planningDocumentLinkSchema>;

/** An epic on the Epics row and the epic page header. */
export const epicCardSchema = itemSummarySchema.extend({
  headline: epicListHeadlineSchema.optional(),
  /** DKT-403: computed open-ticket oversight on epic-level Work reads. */
  rollup: z.lazy(() => epicRollupSchema).optional(),
  /** DKT-378: matching child tickets under a non-default epic filter. */
  matched: z.number().int().nonnegative().optional(),
  activity: cardActivitySchema.nullable().optional(),
  /** A live child action alongside the Epic producer, when one is visible. */
  child_activity: cardActivitySchema.nullable().optional(),
  github: cardGithubSchema.nullable().optional(),
  children: z.object({
    total: z.number().int(),
    done: z.number().int(),
    by_status: z.partialRecord(statusSchema, z.number().int()),
    /** Children with a packet ready or an open question ("N for you", UI_SPEC §4). */
    for_you: z.number().int(),
    /** Decision 57: open children waiting their turn, and those whose wait needs attention. */
    queued: z.number().int(),
    blocked: z.number().int(),
  }),
  /** Decision 54: what it waits on; empty means none. Absent unless it's open with open tickets. */
  waits_on: z.array(epicWaitSchema).optional(),
  /** Decision 58: Not ready to start, or Started with N unshaped tickets; absent when all are Ready. */
  readiness: epicReadinessSchema.optional(),
  /** Decision 62: tickets added after it started, and how many are untriaged; absent when none. */
  midflight: epicMidflightSchema.optional(),
  /** Decision 67: its Release, the tickets it waits for, and open bugs; absent on a closed epic. */
  release: epicReleaseSchema.optional(),
});
export type EpicCard = z.infer<typeof epicCardSchema>;

/** DKT-401: computed oversight of open tickets; every row opens its ticket action. */
export const epicRollupKindSchema = z.enum([
  'question',
  'packet',
  'owner_step',
  'known_gap',
  'problem',
  'outside_blocker',
  'partial_exit',
]);
export const epicRollupRowSchema = z.object({
  kind: epicRollupKindSchema,
  item_id: z.string(),
  item_title: z.string(),
  text: z.string(),
  action_label: z.string(),
  action_href: z.string(),
  when: z.enum(['now', 'coming']).optional(),
  resolver: z.string().optional(),
});
export const epicRollupSchema = z.object({
  rows: z.array(epicRollupRowSchema),
  counts: z.record(epicRollupKindSchema, z.number().int().nonnegative()),
  /** DKT-406 supplies this computed flag after the edge and roll-up slice. */
  stalled: z.string().nullable().optional(),
});
export type EpicRollup = z.infer<typeof epicRollupSchema>;
export type EpicRollupRow = z.infer<typeof epicRollupRowSchema>;

/** One direct epic link or one grouped edge for ticket links crossing a pair. */
export const epicEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  derived: z.boolean(),
  cleared: z.boolean(),
  link_id: z.string().optional(),
  ticket_pairs: z.array(
    z.object({
      link_id: z.string(),
      from: z.string(),
      to: z.string(),
      cleared: z.boolean(),
    }),
  ),
});
export type EpicEdge = z.infer<typeof epicEdgeSchema>;

/** A link between two items on the map and the Dependencies tab. */
export const linkEdgeSchema = z.object({
  link_id: z.string(),
  reason: z.string().nullable().optional(),
  from: z.string(),
  to: z.string(),
  type: z.enum(['blocks', 'relates']),
  /** Blocks links only. */
  satisfied_when: satisfiedWhenSchema.nullable(),
  cleared: z.boolean().nullable(),
});
export type LinkEdge = z.infer<typeof linkEdgeSchema>;

/** `/readyz` checks, also shown by the sidebar health line. */
export const healthSchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.record(z.string(), z.string()),
});
export type Health = z.infer<typeof healthSchema>;

/** Counts per displayed run state (Needs you agents strip, sidebar). */
export const runStateCountsSchema = z.partialRecord(runStateSchema, z.number().int());

/** P50/P85 forecast, or why there is none yet (BUILD_SPEC §5.9; decision T11). */
export const forecastSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    p50: z.string(),
    p85: z.string(),
    /** Effort per week over the window. */
    rate_per_week: z.number(),
    window_weeks: z.number().int(),
    /** Completed estimated items in the window. */
    n: z.number().int(),
    excludes_unestimated: z.number().int(),
  }),
  z.object({
    available: z.literal(false),
    /** "No forecast yet: needs 8 completed items with effort (have N)". */
    reason: z.string(),
    have: z.number().int(),
  }),
]);
export type Forecast = z.infer<typeof forecastSchema>;

/** Signal kinds, re-exported for the agents table. */
export const signalKindSchema = z.enum(SIGNAL_KINDS);
