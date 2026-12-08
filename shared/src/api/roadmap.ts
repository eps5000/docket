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
import { input, noInput, ownerMutationOutput } from './common.js';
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

/** `POST /api/roadmap/reorder`: move a ranked epic; exactly one anchor. */
export const roadmapReorderBody = input(placement);
export type RoadmapReorderInput = z.output<typeof roadmapReorderBody>;

/** `POST /api/roadmap/promote`: rank an unranked Inbox epic; no anchor appends. Status stays Inbox. */
export const roadmapPromoteBody = input(placement);
export type RoadmapPromoteInput = z.output<typeof roadmapPromoteBody>;

/** The whole global order: epic IDs by rank (rank = index + 1), and its revision. */
export const roadmapOrderSchema = z.object({
  revision: z.number().int().min(1),
  order: z.array(z.string()),
});
export type RoadmapOrder = z.infer<typeof roadmapOrderSchema>;

/** The result of a gesture: the moved epic's new global rank and the new order. `mutation_id` is for Undo. */
export const roadmapMutationResult = ownerMutationOutput({
  epic_id: z.string(),
  rank: z.number().int().min(1),
  ...roadmapOrderSchema.shape,
});
export type RoadmapMutationResult = z.infer<typeof roadmapMutationResult>;
/** What the domain returns inside the write; the route adds `mutation_id`. */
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
