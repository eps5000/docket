/**
 * Decision records for the owner (BUILD_SPEC §5.14, §7; contracts/ui-api.md
 * US5). The fields match `publish_decision`, `list_decisions` and
 * `withdraw_decision` (MCP_SPEC §5.8); the owner's records carry
 * `authority=owner`. Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { DECISION_PLACES } from '../enums.js';
import { cursor, itemId, objectId, projectKey, text } from '../mcp/common.js';
import { LIMITS } from '../mcp/limits.js';
import { decisionScopeInputSchema } from '../mcp/review.js';
import { decisionRecordSchema, ownerGrantSchema } from '../mcp/types.js';
import { chatId } from './chats.js';
import { grantProposalFields } from '../mcp/grant-proposal.js';
import { decisionSourceFields } from '../questions.js';
import { PREAPPROVABLE_HOST_TARGETS } from './overview.js';
import {
  expectedVersion,
  input,
  jsonResponse,
  noInput,
  ownerMutationOutput,
  queryBool,
} from './common.js';
import { json, route } from './route.js';

export const decisionsQuery = input({
  project: projectKey,
  /** DKT-570: `all` lists the decisions for every project, from any project. */
  scope_kind: z.enum(DECISION_PLACES).optional(),
  /** Required with `scope_kind` other than `project`. */
  scope_id: objectId.optional(),
  include_inactive: queryBool.default(false),
  cursor: cursor.optional(),
}).superRefine((v, ctx) => {
  if (v.scope_id !== undefined && v.scope_kind === undefined) {
    ctx.addIssue({ code: 'custom', path: ['scope_kind'], message: 'Required with scope_id.' });
  }
  if (
    v.scope_kind !== undefined &&
    v.scope_kind !== 'project' &&
    v.scope_kind !== 'all' &&
    v.scope_id === undefined
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['scope_id'],
      message: `Required for scope kind ${v.scope_kind}.`,
    });
  }
});
/** Owner REST read only; the MCP decision schema and tool fields stay unchanged. */
export const ownerDecisionRecordSchema = decisionRecordSchema.extend({
  /** DKT-306: the question it came from, and "every project" (optional; filled by DKT-570). */
  ...decisionSourceFields,
  chat_provenance: z
    .strictObject({
      kind: z.literal('owner_words_via_chat'),
      message_id: z.string().regex(/^cm_[A-Za-z0-9]+$/),
      chat_id: chatId,
      project: projectKey,
      item_id: itemId.nullable(),
    })
    .optional(),
});
export type OwnerDecisionRead = z.infer<typeof ownerDecisionRecordSchema>;
export const decisionsResponse = jsonResponse({
  items: z.array(ownerDecisionRecordSchema),
  next_cursor: z.string().nullable(),
});

export const publishDecisionBody = input({
  project: projectKey,
  scope: decisionScopeInputSchema,
  title: text(LIMITS.decision_title),
  decision: text(LIMITS.decision_md),
  rationale: text(LIMITS.rationale_md).optional(),
  /** The owner may supersede any record. */
  supersedes: objectId.optional(),
  building_ticket_id: itemId.optional(),
  build_kind: z.enum(['code', 'agent_file']).optional(),
});
export const decisionResponse = ownerMutationOutput({ decision: ownerDecisionRecordSchema });
export const setDecisionBuildBody = input({
  building_ticket_id: itemId.nullable(),
  build_kind: z.enum(['code', 'agent_file']).optional(),
  expected_version: expectedVersion.optional(),
});

export const decisionParams = input({ id: objectId });
export const confirmDecisionBody = input({ expected_version: expectedVersion.optional() });
export const withdrawDecisionBody = input({
  reason: text(LIMITS.withdraw_reason),
  expected_version: expectedVersion.optional(),
});

export const confirmGrantBody = input({
  ...grantProposalFields.shape,
  source_event_seq: z.number().int().positive(),
  source_version: z.number().int().positive(),
  source_ref: objectId,
  source_kind: z.enum(['decision', 'answer', 'ready', 'instruction']),
});
export const grantResponse = ownerMutationOutput({ grant: ownerGrantSchema });
export const grantListQuery = input({ item_id: objectId });
export const grantListResponse = jsonResponse({ grants: z.array(ownerGrantSchema) });
/** Redacted owner history; active grant matching and MCP reads retain their existing shape. */
export const grantHistoryQuery = input({ item_id: objectId, cursor: cursor.optional() });
export const grantHistoryRowSchema = z.strictObject({
  id: objectId,
  version: z.number().int().positive(),
  status: z.enum(['active', 'superseded', 'withdrawn', 'expired', 'invalid_source']),
  reason: z.enum(['current', 'superseded', 'withdrawn', 'expired', 'source_changed']),
  scope: z.strictObject({ kind: z.enum(['project', 'epic', 'item']), id: objectId.nullable() }),
  source_kind: z.enum(['decision', 'answer', 'ready', 'instruction', 'owner_step']),
  source_ref: objectId,
  source_event_seq: z.number().int().positive(),
  source_version: z.number().int().positive(),
  max_uses: z.number().int().positive(),
  uses_taken: z.number().int().nonnegative(),
  expires_at: z.iso.datetime(),
  confirmed_at: z.iso.datetime(),
  supersedes_id: objectId.nullable(),
});
export type GrantHistoryRow = z.infer<typeof grantHistoryRowSchema>;
export const grantHistoryResponse = jsonResponse({
  grants: z.array(grantHistoryRowSchema).max(100),
  next_cursor: cursor.nullable(),
});

/** The handle is opaque and valid only for this question's current live candidates. */
export const questionSuccessorBody = input({
  handle: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const questionSuccessorCandidatesResponse = jsonResponse({
  question: z.object({
    id: objectId,
    item_id: objectId,
    client: z.string(),
    label: z.string(),
    since: z.iso.datetime(),
  }),
  status: z.enum([
    'lost',
    'asker_live',
    'successor_live',
    'delivered',
    'unanswered',
    'withdrawn',
    'not_session_bound',
    'routed_to_lead',
  ]),
  note: z.string().nullable(),
  candidates: z.array(
    z.object({
      handle: z.string(),
      client: z.string(),
      label: z.string(),
      item_id: objectId.nullable(),
      run_id: objectId,
      location: z.string(),
      recommended: z.boolean(),
      connected_since: z.iso.datetime(),
    }),
  ),
});
export const questionSuccessorResponse = ownerMutationOutput({
  question_id: objectId,
  successor_client: z.string(),
  reviewed_at: z.iso.datetime(),
});

/**
 * *Acknowledge* on Needs you (owner decision 38; B44): keep agents'
 * project-wide records as agent decisions and take them off Needs you. One
 * record from its card, or every record of a grouped card.
 */
export const acknowledgeDecisionsBody = input({
  // A grouped card sends all its records (one project's, at most a few hundred).
  decision_ids: z.array(objectId).min(1).max(500),
});
export const acknowledgeDecisionsResponse = ownerMutationOutput({
  decisions: z.array(ownerDecisionRecordSchema),
});

export const decisionsRoutes = {
  'questionSuccessors.list': route({
    method: 'GET',
    path: '/api/questions/:id/successor',
    group: 'decisions',
    params: decisionParams,
    query: noInput,
    body: null,
    response: json(questionSuccessorCandidatesResponse),
  }),
  'questionSuccessors.review': route({
    method: 'POST',
    path: '/api/questions/:id/successor',
    group: 'decisions',
    params: decisionParams,
    query: noInput,
    body: questionSuccessorBody,
    response: json(questionSuccessorResponse),
    undoable: true,
  }),
  'grants.list': route({
    method: 'GET',
    path: '/api/grants',
    group: 'decisions',
    params: noInput,
    query: grantListQuery,
    body: null,
    response: json(grantListResponse),
  }),
  'grants.history': route({
    method: 'GET',
    path: '/api/grants/history',
    group: 'decisions',
    params: noInput,
    query: grantHistoryQuery,
    body: null,
    response: json(grantHistoryResponse),
  }),
  'grants.confirm': route({
    method: 'POST',
    path: '/api/grants',
    group: 'decisions',
    params: noInput,
    query: noInput,
    body: confirmGrantBody,
    response: json(grantResponse),
    undoable: true,
  }),
  'ownerSteps.preapprove': route({
    method: 'POST',
    path: '/api/items/:id/owner-steps/preapprove',
    group: 'decisions',
    params: input({ id: itemId }),
    query: noInput,
    body: input({
      kind: z.literal('host_install'),
      target: z.enum(PREAPPROVABLE_HOST_TARGETS),
      declared_at: z.iso.datetime(),
    }),
    response: json(grantResponse),
    undoable: true,
  }),
  'grants.withdraw': route({
    method: 'POST',
    path: '/api/grants/:id/withdraw',
    group: 'decisions',
    params: decisionParams,
    query: noInput,
    body: input({ expected_version: expectedVersion }),
    response: json(grantResponse),
    undoable: true,
  }),
  'decisions.list': route({
    method: 'GET',
    path: '/api/decisions',
    group: 'decisions',
    params: noInput,
    query: decisionsQuery,
    body: null,
    response: json(decisionsResponse),
  }),
  'decisions.create': route({
    method: 'POST',
    path: '/api/decisions',
    group: 'decisions',
    params: noInput,
    query: noInput,
    body: publishDecisionBody,
    response: json(decisionResponse),
    undoable: true,
  }),
  'decisions.setBuild': route({
    method: 'POST',
    path: '/api/decisions/:id/build',
    group: 'decisions',
    params: decisionParams,
    query: noInput,
    body: setDecisionBuildBody,
    response: json(decisionResponse),
    undoable: true,
  }),
  /** Sets `authority=owner` and `confirmed_at` on an agent record. */
  'decisions.confirm': route({
    method: 'POST',
    path: '/api/decisions/:id/confirm',
    group: 'decisions',
    params: decisionParams,
    query: noInput,
    body: confirmDecisionBody,
    response: json(decisionResponse),
    undoable: true,
  }),
  'decisions.withdraw': route({
    method: 'POST',
    path: '/api/decisions/:id/withdraw',
    group: 'decisions',
    params: decisionParams,
    query: noInput,
    body: withdrawDecisionBody,
    response: json(decisionResponse),
    undoable: true,
  }),
  /** Decision 38: sets `acknowledged_at`; the records stay agent decisions. */
  'decisions.acknowledge': route({
    method: 'POST',
    path: '/api/decisions/acknowledge',
    group: 'decisions',
    params: noInput,
    query: noInput,
    body: acknowledgeDecisionsBody,
    response: json(acknowledgeDecisionsResponse),
    undoable: true,
  }),
} as const;
