/**
 * The roadmap read (DKT-301, DKT-292 S2; BUILD_SPEC §5.65, §7): bounded pages
 * of the one global ranked order and the unranked Inbox candidates, with each
 * epic's authoritative state, open blockers and ticket progress, plus the one
 * advisory "next to start" that `get_digest` and Needs You also show.
 *
 * Read-only for everyone. A project filter keeps global ranks: it never
 * renumbers. The two lanes page independently. A ranked cursor is bound to the
 * `revision` it was read at, so a reorder in between refuses it (`conflict`)
 * instead of silently repeating or skipping rows; reload from the first page.
 */
import { z } from 'zod';
import { nextToStartSchema } from '../mcp/digest.js';
import { satisfiedWhenSchema, statusSchema } from '../mcp/types.js';
import { input, jsonResponse, noInput, queryInt, scopeSchema } from './common.js';
import { json, route } from './route.js';

/** Rows per lane: default and maximum (BUILD_SPEC §6 list limits). */
export const ROADMAP_PAGE = { default: 25, max: 50 } as const;
/** Open blockers previewed per epic; `total` keeps the full count. */
export const ROADMAP_BLOCKER_PREVIEW = 3;

/** An opaque lane cursor from a previous page's `next_cursor`. */
const laneCursor = z.string().min(1).max(200);

export const roadmapQuery = input({
  /** `all` (default) or one project key; global ranks are kept either way. */
  project: scopeSchema,
  /** Rows per lane, 1 to 50; each lane pages on its own. */
  limit: queryInt(1, ROADMAP_PAGE.max).default(ROADMAP_PAGE.default),
  ranked_cursor: laneCursor.optional(),
  candidates_cursor: laneCursor.optional(),
});
export type RoadmapQuery = z.output<typeof roadmapQuery>;

/** The facts the selector skips an epic for, in the order it checks them. */
export const ROADMAP_SKIPS = [
  'paused',
  'held',
  'blocked',
  'owner_waiting',
  'producer_active',
  'unknown',
  'not_producer_next',
] as const;
export type RoadmapSkip = (typeof ROADMAP_SKIPS)[number];

/** Who produces the epic now: an open lead run, a held one, a picked-up request, or nobody. */
export const ROADMAP_PRODUCER_STATES = ['none', 'active', 'held', 'picked_up'] as const;

export const roadmapBlockerSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: statusSchema,
  satisfied_when: satisfiedWhenSchema,
});

/** The epic's open, unarchived tickets and its done ones; canceled tickets don't count. */
export const roadmapProgressSchema = z.object({
  done: z.number().int(),
  total: z.number().int(),
  /** In progress or in review. */
  active: z.number().int(),
  /** Inbox, Planning or Ready, with no open blocker. */
  queued: z.number().int(),
  /** Inbox, Planning or Ready, held by an open blocker. */
  blocked: z.number().int(),
});

export const roadmapWorkflowSchema = z.object({
  phase: z.string(),
  substatus: z.string(),
  next_owner: z.string().nullable(),
  next_action: z.string().nullable(),
});

export const roadmapRowSchema = z.object({
  id: z.string(),
  project: z.string(),
  title: z.string(),
  /** Global rank, kept under a project filter. */
  rank: z.number().int().min(1),
  status: statusSchema,
  /** Committed by the owner while still Inbox ("Committed · Planning not started"). */
  promoted_inbox: z.boolean(),
  /** The workflow engine's state; null when it couldn't be evaluated (see `unknown`). */
  workflow_state: roadmapWorkflowSchema.nullable(),
  blockers: z.object({
    total: z.number().int(),
    rows: z.array(roadmapBlockerSchema).max(ROADMAP_BLOCKER_PREVIEW),
  }),
  progress: roadmapProgressSchema,
  producer: z.object({
    state: z.enum(ROADMAP_PRODUCER_STATES),
    label: z.string().nullable(),
  }),
  /** The owner pinned this epic's status (an owner-held override), or paused its project. */
  paused: z.boolean(),
  /** An open owner question or owner step on the epic. */
  owner_waiting: z.boolean(),
  /** Why the selector passed over this epic; null when it is eligible. */
  skip: z.enum(ROADMAP_SKIPS).nullable(),
  /** Facts Docket could not establish, named rather than guessed; empty when none. */
  unknown: z.array(z.string()),
});
export type RoadmapRow = z.infer<typeof roadmapRowSchema>;

export const roadmapCandidateSchema = z.object({
  id: z.string(),
  project: z.string(),
  title: z.string(),
  status: z.literal('inbox'),
  priority: z.number().int(),
  created_at: z.string(),
});
export type RoadmapCandidate = z.infer<typeof roadmapCandidateSchema>;

const lane = <T extends z.ZodType>(row: T) =>
  z.object({
    /** Every row in this lane under the filter, not just this page. */
    total: z.number().int(),
    rows: z.array(row).max(ROADMAP_PAGE.max),
    /** Pass as this lane's cursor for the next page; null on the last page. */
    next_cursor: z.string().nullable(),
  });

export const roadmapPageResponse = jsonResponse({
  project: z.string(),
  /** The `roadmap_revision` this page was read at; reorder and promote send it back. */
  revision: z.number().int().min(1),
  ranked: lane(roadmapRowSchema),
  candidates: lane(roadmapCandidateSchema),
  /** The same advisory suggestion as get_digest and Needs You; null says none qualifies. */
  next_to_start: nextToStartSchema.nullable(),
});
export type RoadmapPage = z.infer<typeof roadmapPageResponse>;

export const roadmapReadRoutes = {
  'roadmap.get': route({
    method: 'GET',
    path: '/api/roadmap',
    group: 'read',
    params: noInput,
    query: roadmapQuery,
    body: null,
    response: json(roadmapPageResponse),
  }),
} as const;
