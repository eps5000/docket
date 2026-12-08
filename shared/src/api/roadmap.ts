/**
 * The owner's roadmap writes (DKT-292 S1b, FR-001, FR-003; BUILD_SPEC §5.65):
 * reorder a ranked epic and promote an Inbox candidate. Typed owner JSON
 * routes for the browser only: no MCP tool, no `set_status`, `update_item`,
 * `apply_batch` or import field carries a rank.
 *
 * - `expected_revision` is the `roadmap_revision` the owner read; a stale one
 *   is a `409 conflict` carrying the current revision and order.
 * - Placement names one global neighbour (`before_id` or `after_id`), even
 *   under a project filter, so hidden projects are never scrambled. The
 *   server computes the full order and validates every ID in the write.
 * - Bodies are strict: any other field (an actor, a rank, a `via`) is a
 *   `validation` error. The server takes the actor from the session, never
 *   from the body.
 *
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { itemId } from '../mcp/common.js';
import { input, noInput, ownerMutationOutput } from './common.js';
import { json, route } from './route.js';

/** The monotonic `roadmap_revision` the owner last read (starts at 1). */
export const roadmapRevision = z.number().int().min(1);

/** The most epics one response lists in `order`. */
export const ROADMAP_ORDER_MAX = 1000;

const anchors = {
  /** Place directly above this ranked epic. */
  before_id: itemId.optional(),
  /** Place directly below this ranked epic. */
  after_id: itemId.optional(),
};

const placed = (b: { before_id?: string | undefined; after_id?: string | undefined }) =>
  (b.before_id === undefined ? 0 : 1) + (b.after_id === undefined ? 0 : 1);
const notSelf = (b: {
  epic_id: string;
  before_id?: string | undefined;
  after_id?: string | undefined;
}) => b.before_id !== b.epic_id && b.after_id !== b.epic_id;

/**
 * `POST /api/roadmap/reorder`: move one ranked epic next to a global
 * neighbour. Exactly one of `before_id` and `after_id`.
 */
export const roadmapReorderBody = input({
  expected_revision: roadmapRevision,
  epic_id: itemId,
  ...anchors,
})
  .refine((b) => placed(b) === 1, {
    error: 'Give exactly one of before_id and after_id.',
    path: ['before_id'],
  })
  .refine(notSelf, { error: 'An epic cannot be placed next to itself.', path: ['epic_id'] });
export type RoadmapReorderBody = z.infer<typeof roadmapReorderBody>;

/**
 * `POST /api/roadmap/promote`: rank an unranked Inbox epic. No anchor
 * appends; one anchor inserts. It changes no status.
 */
export const roadmapPromoteBody = input({
  expected_revision: roadmapRevision,
  epic_id: itemId,
  ...anchors,
})
  .refine((b) => placed(b) <= 1, {
    error: 'Give at most one of before_id and after_id.',
    path: ['before_id'],
  })
  .refine(notSelf, { error: 'An epic cannot be placed next to itself.', path: ['epic_id'] });
export type RoadmapPromoteBody = z.infer<typeof roadmapPromoteBody>;

/** One ranked epic in the order a write returns. */
export const roadmapOrderEntry = z.object({
  epic_id: itemId,
  /** Global, positive and gap-free: the entry's 1-based position. */
  rank: z.number().int().min(1),
});
export type RoadmapOrderEntry = z.infer<typeof roadmapOrderEntry>;

/**
 * The result of either write: the new `revision`, the full global `order`
 * and the `mutation_id` the Undo toast sends to `POST /api/mutations/:id/undo`.
 */
export const roadmapWriteResponse = ownerMutationOutput({
  revision: roadmapRevision,
  order: z.array(roadmapOrderEntry).max(ROADMAP_ORDER_MAX),
});
export type RoadmapWriteResponse = z.infer<typeof roadmapWriteResponse>;

export const roadmapRoutes = {
  'roadmap.reorder': route({
    method: 'POST',
    path: '/api/roadmap/reorder',
    group: 'planning',
    params: noInput,
    query: noInput,
    body: roadmapReorderBody,
    response: json(roadmapWriteResponse),
    undoable: true,
  }),
  'roadmap.promote': route({
    method: 'POST',
    path: '/api/roadmap/promote',
    group: 'planning',
    params: noInput,
    query: noInput,
    body: roadmapPromoteBody,
    response: json(roadmapWriteResponse),
    undoable: true,
  }),
} as const;
