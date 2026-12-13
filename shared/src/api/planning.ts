/**
 * Planning and housekeeping: quick capture, the owner's field and text edits,
 * cancel, archive, the label page and document content (BUILD_SPEC §5.1,
 * §5.8, §5.10, §7; contracts/ui-api.md US7; decisions 22 and 23).
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { itemId, longText, objectId, projectKey, text } from '../mcp/common.js';
import { labelNameSchema } from '../mcp/items.js';
import { LIMITS, TEXT_LIMITS } from '../mcp/limits.js';
import {
  decisionRecordSchema,
  itemSummarySchema,
  itemTypeInputSchema,
  prioritySchema,
} from '../mcp/types.js';
import { expectedVersion, input, jsonResponse, noInput, ownerMutationOutput } from './common.js';
import { json, route } from './route.js';
import { SHAPING_NOTE_MAX } from '../shaping.js';
import { MIDFLIGHT_REASONS, POSTMORTEM_LIMITS, epicPostmortemInputSchema } from '../postmortem.js';
import { cardActivitySchema, itemTextSchema, labelSchema } from './types.js';
import { itemWaitSchema } from '../wait-kind.js';
import { PLANNING_NOTE_MAX } from '../epic-planning.js';

const itemParams = input({ id: itemId });
const itemResult = ownerMutationOutput({ item: itemSummarySchema });

// ---- POST /api/items (quick capture) ----

export const createItemBody = input({
  title: text(TEXT_LIMITS.title),
  type: itemTypeInputSchema,
  project: projectKey,
  /** An Epic in the same project. */
  epic: itemId.optional(),
  /** Becomes the description. */
  notes: longText(TEXT_LIMITS.markdown).optional(),
});
export const createItemResponse = itemResult;

// ---- PATCH /api/items/:id ----

const PATCH_FIELDS = [
  'priority',
  'status',
  'title',
  'description_md',
  'outcome_md',
  'acceptance',
  'type',
  'rollout',
  'request_shaping',
  'producer',
  'midflight_reason',
  'midflight_note',
  'postmortem',
] as const;

/**
 * Priority, the owner's status moves, and inline text edits (decision 22).
 * Same limits, secret checks and conflict handling as agents; a stale
 * `expected_version` is `409` with `current`.
 */
export const patchItemBody = input({
  expected_version: expectedVersion,
  priority: prioritySchema.optional(),
  status: z.enum(['planning', 'ready', 'done']).optional(),
  title: text(TEXT_LIMITS.title).optional(),
  description_md: longText(TEXT_LIMITS.markdown).optional(),
  outcome_md: longText(TEXT_LIMITS.markdown).optional(),
  acceptance: z.array(text(TEXT_LIMITS.step)).optional(),
  /**
   * Owner reason for an undeclared shared-change move to Ready (decision 36)
   * or a Bug regression override at Ready or Done (DKT-328), recorded in Activity.
   */
  override_reason: text(LIMITS.shared_decision_note).optional(),
  /**
   * Decision 58: moving a Planning ticket with open known gaps to Ready
   * approves them, recorded as an owner decision on the ticket.
   */
  approve_gaps: z.literal(true).optional(),
  /** Decision 67: the type (an Epic stays an Epic); setting it clears an inferred mark. */
  type: itemTypeInputSchema.optional(),
  /** Decision 67, Implementation only: the rollout marker. */
  rollout: z.boolean().optional(),
  /**
   * Decision 65: *Ask a planner to shape this*, from a refused Move to Ready.
   * Marks the ticket Needs shaping with the owner's note; not with `status`.
   */
  request_shaping: z.strictObject({ note: text(SHAPING_NOTE_MAX).optional() }).optional(),
  /** DKT-60 FR-112, Epic only: set the recorded producer (an agent label), or clear it with null. */
  producer: text(LIMITS.agent_label).nullable().optional(),
  /**
   * DKT-60 FR-401: the owner sets or corrects a mid-flight ticket's reason
   * (recorded as a correction), with its note (DKT-88).
   */
  midflight_reason: z.enum(MIDFLIGHT_REASONS).optional(),
  midflight_note: text(POSTMORTEM_LIMITS.midflight_note).optional(),
  /**
   * DKT-60 FR-403, Epic only: the owner edits the postmortem (the only one
   * who can once the epic is closed; DKT-89).
   */
  postmortem: epicPostmortemInputSchema.optional(),
}).superRefine((v, ctx) => {
  if (v.request_shaping !== undefined && v.status !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['request_shaping'],
      message: 'Ask for shaping without moving the ticket.',
    });
  }
  if (v.approve_gaps !== undefined && v.status !== 'ready') {
    ctx.addIssue({
      code: 'custom',
      path: ['approve_gaps'],
      message: 'Approving known gaps goes with status ready.',
    });
  }
  if (v.override_reason !== undefined && v.status !== 'ready' && v.status !== 'done') {
    ctx.addIssue({
      code: 'custom',
      path: ['override_reason'],
      message: 'An override reason goes with status ready or done.',
    });
  }
  if (!PATCH_FIELDS.some((f) => v[f] !== undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: [],
      message: `Pass at least one of ${PATCH_FIELDS.join(', ')}`,
    });
  }
});
export const patchItemResponse = ownerMutationOutput({ item: itemTextSchema });

// ---- Archive and cancel ----

export const archiveManyBody = input({ ids: z.array(itemId).min(1).max(500) });
export const archiveManyResponse = ownerMutationOutput({ archived: z.array(z.string()) });

/** *Cancel item…* (owner decision 23): reason optional; undo restores the status, not the run. */
export const cancelItemBody = input({
  expected_version: expectedVersion,
  reason: text(TEXT_LIMITS.note).optional(),
});

// ---- POST and DELETE /api/items/:id/planning-request (DKT-153) ----

/**
 * The owner's *Start planning* on an Inbox or Planning epic with no lead: a
 * request a producer picks up (Docket starts no agent). The browser only.
 */
export const planningRequestBody = input({
  expected_version: expectedVersion,
  note: text(PLANNING_NOTE_MAX).optional(),
});
/** Withdraws a request nobody has picked up. */
export const planningWithdrawBody = input({ expected_version: expectedVersion });

// ---- The label page ----

export const labelParams = input({ project: projectKey, name: labelNameSchema });
export const labelPageResponse = jsonResponse({
  label: labelSchema,
  counts: z.object({
    total: z.number().int(),
    done: z.number().int(),
    planning: z.number().int(),
  }),
  by_epic: z.array(
    z.object({
      epic: z.object({ id: z.string(), title: z.string() }).nullable(),
      done: z.number().int(),
      total: z.number().int(),
      items: z.array(
        itemSummarySchema.extend({
          wait: itemWaitSchema.optional(),
          activity: cardActivitySchema.nullable().optional(),
        }),
      ),
    }),
  ),
  decisions: z.array(decisionRecordSchema),
});
export type LabelPageResponse = z.infer<typeof labelPageResponse>;
export const moveToReadyResponse = ownerMutationOutput({ moved: z.array(z.string()) });

// ---- Document metadata and content ----

export const documentParams = input({ versionId: objectId });
export const documentMetadataResponse = jsonResponse({
  document_version_id: z.string(),
  name: z.string(),
  mime: z.string(),
  size: z.number().int().nonnegative(),
});

export const planningRoutes = {
  'items.create': route({
    method: 'POST',
    path: '/api/items',
    group: 'planning',
    params: noInput,
    query: noInput,
    body: createItemBody,
    response: json(createItemResponse),
    undoable: true,
  }),
  'items.patch': route({
    method: 'PATCH',
    path: '/api/items/:id',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: patchItemBody,
    response: json(patchItemResponse),
    undoable: true,
  }),
  'items.clearStatusPin': route({
    method: 'DELETE',
    path: '/api/items/:id/status-pin',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: noInput,
    response: json(patchItemResponse),
    undoable: true,
  }),
  'items.archive': route({
    method: 'POST',
    path: '/api/items/:id/archive',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: noInput,
    response: json(itemResult),
    undoable: true,
  }),
  'items.unarchive': route({
    method: 'POST',
    path: '/api/items/:id/unarchive',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: noInput,
    response: json(itemResult),
    undoable: true,
  }),
  /** *Archive all* on the Done column. */
  'archive.many': route({
    method: 'POST',
    path: '/api/archive',
    group: 'planning',
    params: noInput,
    query: noInput,
    body: archiveManyBody,
    response: json(archiveManyResponse),
    undoable: true,
  }),
  'items.cancel': route({
    method: 'POST',
    path: '/api/items/:id/cancel',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: cancelItemBody,
    response: json(itemResult),
    undoable: true,
  }),
  /** DKT-153: the owner's browser only; a script is `forbidden`. */
  'items.planningRequest': route({
    method: 'POST',
    path: '/api/items/:id/planning-request',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: planningRequestBody,
    response: json(itemResult),
    undoable: true,
  }),
  'items.planningWithdraw': route({
    method: 'DELETE',
    path: '/api/items/:id/planning-request',
    group: 'planning',
    params: itemParams,
    query: noInput,
    body: planningWithdrawBody,
    response: json(itemResult),
    undoable: true,
  }),
  'labels.get': route({
    method: 'GET',
    path: '/api/labels/:project/:name',
    group: 'planning',
    params: labelParams,
    query: noInput,
    body: null,
    response: json(labelPageResponse),
  }),
  'labels.moveToReady': route({
    method: 'POST',
    path: '/api/labels/:project/:name/move-to-ready',
    group: 'planning',
    params: labelParams,
    query: noInput,
    body: noInput,
    response: json(moveToReadyResponse),
    undoable: true,
  }),
  /** Resolve a version's stored name and MIME before choosing a preview. */
  'documents.get': route({
    method: 'GET',
    path: '/api/documents/:versionId',
    group: 'planning',
    params: documentParams,
    query: noInput,
    body: null,
    response: json(documentMetadataResponse),
  }),
  /** Preview or download; `Content-Disposition` and `nosniff` (BUILD_SPEC §5.10). */
  'documents.content': route({
    method: 'GET',
    path: '/api/documents/:versionId/content',
    group: 'planning',
    params: documentParams,
    query: noInput,
    body: null,
    response: { kind: 'file' },
  }),
} as const;
