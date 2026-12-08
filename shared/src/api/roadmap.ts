/**
 * The owner's roadmap gestures (DKT-292 S1b; BUILD_SPEC §5.65, §7): reorder a
 * ranked epic and promote an Inbox candidate in the one global order.
 *
 * Both routes are owner-browser only. Agents, MCP sessions and scripts may read
 * the order but never write it: no MCP tool takes a rank (MCP_SPEC §3.2, §5.2).
 * Every write names the `roadmap_revision` it was computed from; a stale one is
 * `409 conflict` whose `current` is {@link roadmapOrderSchema}.
 */
import { z } from 'zod';
import { itemId } from '../mcp/common.js';
import { input, noInput } from './common.js';
import { json, route } from './route.js';

/**
 * The placement of a move: exactly one of `before_id` (just before that ranked
 * epic) or `after_id` (just after it). The anchor is a global neighbour, so a
 * project-filtered view sends the nearest visible row and hidden projects keep
 * their positions. Promote also accepts no anchor, which appends.
 */
const placement = {
  /** The `roadmap_revision` the order was read at. */
  expected_revision: z.number().int().min(1),
  epic_id: itemId,
  before_id: itemId.optional(),
  after_id: itemId.optional(),
};

/** The fields the anchor rule reads. */
type Anchored = { epic_id: string; before_id?: string; after_id?: string };

/** No anchor may be the epic itself, and at most one anchor is sent. */
function checkAnchors(body: Anchored, ctx: z.core.$RefinementCtx<Anchored>, required: boolean) {
  const both = body.before_id !== undefined && body.after_id !== undefined;
  const none = body.before_id === undefined && body.after_id === undefined;
  if (both) {
    ctx.addIssue({
      code: 'custom',
      path: ['after_id'],
      message: 'Send one of before_id or after_id, not both.',
    });
  } else if (none && required) {
    ctx.addIssue({
      code: 'custom',
      path: ['before_id'],
      message: 'Send before_id or after_id: the ranked epic to place this one next to.',
    });
  }
  for (const field of ['before_id', 'after_id'] as const) {
    if (body[field] === body.epic_id) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `${body.epic_id} can't be placed next to itself; choose a different neighbour.`,
      });
    }
  }
}

/** `POST /api/roadmap/reorder`: move a ranked epic; exactly one anchor, not the epic itself. */
export const roadmapReorderBody = input(placement).superRefine((body, ctx) =>
  checkAnchors(body, ctx, true),
);
export type RoadmapReorderInput = z.output<typeof roadmapReorderBody>;

/**
 * `POST /api/roadmap/promote`: rank an unranked Inbox epic; at most one anchor,
 * not the epic itself; none appends. Status stays Inbox.
 */
export const roadmapPromoteBody = input(placement).superRefine((body, ctx) =>
  checkAnchors(body, ctx, false),
);
export type RoadmapPromoteInput = z.output<typeof roadmapPromoteBody>;

/** The whole global order: epic IDs by rank (rank = index + 1), and its revision. */
export const roadmapOrderSchema = z.object({
  revision: z.number().int().min(1),
  order: z.array(z.string()),
});
export type RoadmapOrder = z.infer<typeof roadmapOrderSchema>;

/**
 * The result of a gesture: the moved epic's global rank and the whole order.
 * A change carries `mutation_id`, for Undo. A move to the epic's present
 * position changes nothing (no event, same revision) and says `unchanged: true`
 * instead, so nothing presents as undoable.
 */
export const roadmapMutationResult = z
  .object({
    mutation_id: z.string().optional(),
    unchanged: z.literal(true).optional(),
    /** Write-check warnings (MCP_SPEC §3.4); the UI shows them in the toast. */
    warnings: z.array(z.string()).optional(),
    epic_id: z.string(),
    rank: z.number().int().min(1),
    ...roadmapOrderSchema.shape,
  })
  .refine((r) => (r.mutation_id === undefined) !== (r.unchanged === undefined), {
    message: 'A gesture result carries either mutation_id or unchanged: true.',
    path: ['mutation_id'],
  });
export type RoadmapMutationResult = z.infer<typeof roadmapMutationResult>;
/** What the domain returns inside the write; the route adds `mutation_id` unless unchanged. */
export type RoadmapMutation = Omit<RoadmapMutationResult, 'mutation_id' | 'warnings'>;

export const roadmapRoutes = {
  'roadmap.reorder': route({
    method: 'POST',
    path: '/api/roadmap/reorder',
    group: 'planning',
    params: noInput,
    query: noInput,
    body: roadmapReorderBody,
    response: json(roadmapMutationResult),
    undoable: true,
  }),
  'roadmap.promote': route({
    method: 'POST',
    path: '/api/roadmap/promote',
    group: 'planning',
    params: noInput,
    query: noInput,
    body: roadmapPromoteBody,
    response: json(roadmapMutationResult),
    undoable: true,
  }),
} as const;
