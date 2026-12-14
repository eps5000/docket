/**
 * `GET /api/roadmap` (DKT-292 S2; BUILD_SPEC §5.65, §7): the read side of the
 * one global roadmap order. A bounded page of ranked epics, a separate bounded
 * page of unranked Inbox candidates, and the one deterministic
 * `next_to_start` suggestion every surface reads (digest, Needs You, Overview).
 *
 * A read for the owner and for the digest: no MCP tool takes a rank. A project
 * filter narrows the rows but never renumbers them: `rank` is always the global
 * position. The two lists page independently, each with its own opaque cursor
 * that names the roadmap revision it was cut at; a cursor from another
 * revision is refused (`conflict`, with the current revision) rather than
 * silently skipping or repeating rows.
 */
import { z } from 'zod';
import { epicListHeadlineSchema } from './types.js';
import { SATISFIED_WHEN, STATUSES } from '../enums.js';
import { projectKey } from '../mcp/common.js';
import { input, queryInt } from './common.js';
import { json, route } from './route.js';

/** The default and largest page of each list. */
export const ROADMAP_PAGE_DEFAULT = 20;
export const ROADMAP_PAGE_MAX = 100;
/** Open blockers previewed per row; `blockers.total` counts them all. */
export const ROADMAP_BLOCKER_PREVIEW = 3;

/** `project=all` (default) or one project key; the order stays global either way. */
export const roadmapQuery = input({
  project: z.union([z.literal('all'), projectKey]).default('all'),
  /** The ranked list's cursor: the `next_cursor` of the previous ranked page. */
  cursor: z.string().min(1).max(200).optional(),
  /** The candidates list's cursor: the `next_cursor` of the previous candidates page. */
  candidate_cursor: z.string().min(1).max(200).optional(),
  limit: queryInt(1, ROADMAP_PAGE_MAX).default(ROADMAP_PAGE_DEFAULT),
  candidate_limit: queryInt(1, ROADMAP_PAGE_MAX).default(ROADMAP_PAGE_DEFAULT),
});
export type RoadmapQuery = z.output<typeof roadmapQuery>;

/** A part of a row the server could not establish; never a guess. */
export const ROADMAP_UNKNOWNS = ['workflow_state', 'progress'] as const;

const workflowSummary = z.object({
  phase: z.enum(['inbox', 'planning', 'build', 'release', 'closed']),
  substatus: z.string(),
  next_owner: z.string().nullable(),
  next_action: z.string().nullable(),
});

const blockerSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(STATUSES),
  satisfied_when: z.enum(SATISFIED_WHEN),
});

/** Additive ticket-derived waits; the legacy direct blocker shape stays exact. */
const derivedBlockerSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(STATUSES),
  ticket_pairs: z.array(
    z.object({ link_id: z.string(), from: z.string(), to: z.string(), cleared: z.boolean() }),
  ),
});

/** Tickets of the epic: finished, being worked, waiting their turn, and waiting on something. */
export const roadmapProgress = z.object({
  done: z.number().int().min(0),
  total: z.number().int().min(0),
  active: z.number().int().min(0),
  queued: z.number().int().min(0),
  blocked: z.number().int().min(0),
});

export const roadmapRowSchema = z.object({
  headline: epicListHeadlineSchema.optional(),
  id: z.string(),
  project: z.string(),
  title: z.string(),
  /** The global rank, whatever the project filter. */
  rank: z.number().int().min(1),
  status: z.enum(STATUSES),
  /** Null only when `unknown` names `workflow_state`. */
  workflow_state: workflowSummary.nullable(),
  /** The unresolved blockers of the epic: a capped preview and the full count. */
  blockers: z.object({ total: z.number().int().min(0), items: z.array(blockerSchema) }),
  /** Grouped unresolved cross-epic ticket waits, separate from direct epic blockers. */
  derived_blockers: z
    .object({ total: z.number().int().min(0), items: z.array(derivedBlockerSchema) })
    .optional(),
  /** DKT-406: computed signal for an open epic blocking other open epics. */
  stalled: z.string().nullable().optional(),
  progress: roadmapProgress,
  producer: z.object({
    state: z.enum(['none', 'recorded', 'epic_lead', 'ticket_run']),
    label: z.string().optional(),
  }),
  /** The project is paused (decision 53), or the owner pinned this epic's status. */
  paused: z.boolean(),
  held: z.boolean(),
  /** Facts the server could not establish; empty when every part is known. */
  unknown: z.array(z.enum(ROADMAP_UNKNOWNS)),
});
export type RoadmapRow = z.infer<typeof roadmapRowSchema>;

/** An unarchived Inbox epic with no rank. */
export const roadmapCandidateSchema = z.object({
  headline: epicListHeadlineSchema.optional(),
  id: z.string(),
  project: z.string(),
  title: z.string(),
  status: z.literal('inbox'),
  rank: z.null(),
});
export type RoadmapCandidate = z.infer<typeof roadmapCandidateSchema>;

/** The first eligible ranked epic that needs a producer; the one selector (§5.65). */
export const nextToStartSchema = z.object({
  id: z.string(),
  rank: z.number().int().min(1),
  reason: z.string(),
});
export type NextToStart = z.infer<typeof nextToStartSchema>;

/** The reason a suggestion carries today: the only reason an epic is chosen. */
export const NEXT_TO_START_REASON = 'needs a producer';
/** What every surface says when nothing is eligible. */
export const NEXT_TO_START_NONE = 'No committed epic needs a producer.';

const page = <T extends z.ZodType>(item: T) =>
  z.object({
    /** Rows in this list after the project filter, all pages. */
    total: z.number().int().min(0),
    rows: z.array(item),
    /** Pass as the list's cursor for the next page; null on the last page. */
    next_cursor: z.string().nullable(),
  });

export const roadmapResponse = z.object({
  /** `roadmap_revision`: the token a reorder or promote sends back. */
  revision: z.number().int().min(1),
  project: z.union([z.literal('all'), projectKey]),
  ranked: page(roadmapRowSchema),
  candidates: page(roadmapCandidateSchema),
  /** Chosen from the whole filtered order, not just this page; null when none qualifies. */
  next_to_start: nextToStartSchema.nullable(),
});
export type RoadmapRead = z.infer<typeof roadmapResponse>;

export const roadmapReadRoutes = {
  'roadmap.get': route({
    method: 'GET',
    path: '/api/roadmap',
    group: 'read',
    params: input({}),
    query: roadmapQuery,
    body: null,
    response: json(roadmapResponse),
  }),
} as const;
