/**
 * Orientation and finding tools (MCP_SPEC §5.1–5.2): input and output schemas.
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { AGENT_FILTERS } from '../enums.js';
import {
  agentLabel,
  cursor,
  itemId,
  nextCursor,
  pageLimit,
  projectKey,
  readInput,
  readOutput,
  text,
} from './common.js';
import { LABEL_NAME_RE, LIMITS, TEXT_LIMITS } from './limits.js';
import {
  contextBudgetSchema,
  contextBundleSchema,
  eventRowSchema,
  eventTypeSchema,
  itemSchema,
  itemSummarySchema,
  itemSummaryViewSchema,
  itemTypeInputSchema,
  itemViewSchema,
  statusSchema,
  workflowStateSchema,
} from './types.js';

const known = z.string();
const changedTicket = z.object({
  id: z.string(),
  title: z.string(),
  status: statusSchema,
  substatus: workflowStateSchema.shape.substatus,
  next_owner: workflowStateSchema.shape.next_owner,
  next_action: z.string().nullable(),
  token: z.string(),
});

const labelName = z.string().trim().max(LIMITS.label_name).regex(LABEL_NAME_RE, {
  error: 'Expected a label name: lowercase a-z, 0-9 and -.',
});

// ---- whoami ----

export const whoamiInput = readInput({});
export const whoamiOutput = readOutput({
  client: z.string(),
  session_id: z.string(),
  server_version: z.string(),
  server_time: z.string(),
  limits: z.object({
    page_max: z.number().int(),
    changes_max: z.number().int(),
    document_mcp_bytes: z.number().int(),
    text_limits: z.record(z.string(), z.number().int()),
  }),
  live_window_s: z.number().int(),
  stale_after_s: z.number().int(),
  lease_s: z.number().int(),
});

/** The limits `whoami` reports (§5.1). */
export const WHOAMI_LIMITS = {
  page_max: LIMITS.page_max,
  changes_max: LIMITS.changes_max,
  document_mcp_bytes: LIMITS.document_mcp_bytes,
  text_limits: {
    title: TEXT_LIMITS.title,
    step: TEXT_LIMITS.step,
    note: TEXT_LIMITS.note,
    question: TEXT_LIMITS.question,
    description_md: TEXT_LIMITS.markdown,
    outcome_md: TEXT_LIMITS.markdown,
    brief_md: TEXT_LIMITS.brief_md,
  },
} as const;

// ---- list_projects ----

export const listProjectsInput = readInput({});
export const listProjectsOutput = readOutput({
  projects: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      counts: z.object({
        open: z.number().int(),
        ready_to_start: z.number().int(),
        in_progress: z.number().int(),
        review: z.number().int(),
        blocked: z.number().int(),
      }),
    }),
  ),
});

// ---- search_items ----

/**
 * Decisions 65 and 67: `needs_shaping`, the inferred-type marks and `rollout`
 * come with every read that doesn't name its fields, and aren't fields to
 * pick: the text-only tool list is at its budget.
 */
const UNPICKED = ['needs_shaping', 'type_inferred', 'type_original', 'rollout'] as const;
type SummaryField = Exclude<keyof typeof itemSummarySchema.shape, (typeof UNPICKED)[number]>;
export const ITEM_SUMMARY_FIELDS = Object.keys(itemSummarySchema.shape).filter(
  (k) => !(UNPICKED as readonly string[]).includes(k),
) as [SummaryField, ...SummaryField[]];

export const searchItemsInput = readInput({
  project: projectKey.optional(),
  /** Matches ID, title, description, labels and Jira key. */
  text: text(TEXT_LIMITS.title).optional(),
  filter: z.enum(AGENT_FILTERS).optional(),
  status: z.array(statusSchema).min(1).optional(),
  type: z.array(itemTypeInputSchema).min(1).optional(),
  label: labelName.optional(),
  epic: itemId.optional(),
  include_archived: z.boolean().default(true),
  fields: z.array(z.enum(ITEM_SUMMARY_FIELDS)).min(1).optional(),
  /** Narrows filter `mine` to one agent label (B3 resolution 2). */
  agent_label: agentLabel.optional(),
  cursor: cursor.optional(),
  limit: pageLimit,
});
export const searchItemsOutput = readOutput({
  items: z.array(itemSummaryViewSchema),
  next_cursor: nextCursor,
});

// ---- get_item ----

type ItemField = Exclude<keyof typeof itemSchema.shape, 'needs_shaping'>;
export const ITEM_FIELDS = Object.keys(itemSchema.shape).filter((k) => k !== 'needs_shaping') as [
  ItemField,
  ...ItemField[],
];

export const itemViewNameSchema = z.enum(['summary', 'standard', 'full']);

export const getItemInput = readInput({
  id: itemId,
  known: known.optional(),
  view: itemViewNameSchema.default('standard'),
  fields: z.array(z.enum(ITEM_FIELDS)).min(1).optional(),
  /** Read one textual planning document in bounded byte chunks. */
  document_name: z.string().min(1).max(LIMITS.document_name).optional(),
  document_offset: z.number().int().min(0).optional(),
  /** Used to attribute delivery. */
  agent_label: z.string().trim().min(1).max(100).optional(),
  /** Exact recorded dispatch when a named coordinator reads another run's answer. */
  coordinator_dispatch_id: z
    .string()
    .regex(/^ctx_[A-Za-z0-9_-]{1,96}$/)
    .optional(),
});
const itemBundleOutput = readOutput({
  item: itemViewSchema,
  document_text: z
    .object({
      name: z.string(),
      document_version_id: z.string(),
      version_no: z.number().int(),
      offset: z.number().int(),
      content: z.string(),
      next_offset: z.number().int().nullable(),
    })
    .optional(),
});
/**
 * A known read has one of three branches: `unchanged`; changes only (`workflow_state`
 * and `changed_tickets`, with the parts that changed in `item` or `context`, DKT-571);
 * or the full read (`item` or `context` alone, with `known_rejected` when the token
 * couldn't be used).
 */
const knownBranch =
  (full: 'item' | 'context') =>
  (
    value: {
      unchanged?: true;
      workflow_state?: unknown;
      changed_tickets?: unknown;
      known_rejected?: string;
      item?: unknown;
      context?: unknown;
      document_text?: unknown;
    },
    ctx: z.RefinementCtx,
  ) => {
    const whole = !!value[full] && !value.workflow_state;
    if (
      Number(!!value.unchanged) + Number(!!value.workflow_state) + Number(whole) !== 1 ||
      !!value.workflow_state !== !!value.changed_tickets ||
      (value.known_rejected !== undefined && !whole) ||
      (value.document_text !== undefined && !whole)
    )
      ctx.addIssue({ code: 'custom', message: 'Expected exactly one known-read branch.' });
  };

export const getItemOutput = itemBundleOutput
  .partial()
  .extend({
    token: z.string(),
    known_rejected: z.string().optional(),
    unchanged: z.literal(true).optional(),
    workflow_state: workflowStateSchema.optional(),
    changed_tickets: z.array(changedTicket).optional(),
  })
  .superRefine(knownBranch('item'));

// ---- get_context ----

export const getContextInput = readInput({
  id: itemId,
  known: known.optional(),
  /** About 1k, 3k and 8k tokens. */
  budget: contextBudgetSchema.default('medium'),
});
const bundleItem = contextBundleSchema.shape.item;
/**
 * DKT-571: the parts of a context that changed since the token, each as the full
 * read shows it: the item's header, its questions (answers) and unread note count
 * (notes), the decisions and grants (decisions), the current step (checks), the
 * blockers and dependents (links), and the cut markers that belong to them.
 */
export const contextPartsSchema = z.object({
  item: bundleItem
    .pick({ id: true, title: true, type: true, status: true, priority: true, version: true })
    .extend({
      unread_owner_notes: bundleItem.shape.unread_owner_notes.optional(),
      open_question: bundleItem.shape.open_question.optional(),
      questions: bundleItem.shape.questions,
    }),
  decisions: contextBundleSchema.shape.decisions.optional(),
  grants: contextBundleSchema.shape.grants,
  grant_rejections: contextBundleSchema.shape.grant_rejections,
  blockers: contextBundleSchema.shape.blockers.optional(),
  dependents: contextBundleSchema.shape.dependents.optional(),
  wait_kind: contextBundleSchema.shape.wait_kind,
  current_step: contextBundleSchema.shape.current_step,
  truncated_sections: z.array(z.string()).optional(),
});
export type ContextParts = z.infer<typeof contextPartsSchema>;

export const getContextOutput = readOutput({
  context: z.union([contextBundleSchema, contextPartsSchema]).optional(),
  token: z.string(),
  known_rejected: z.string().optional(),
  unchanged: z.literal(true).optional(),
  workflow_state: workflowStateSchema.optional(),
  changed_tickets: z.array(changedTicket).optional(),
}).superRefine(knownBranch('context'));

// ---- dependency_subgraph ----

export const dependencySubgraphInput = readInput({
  id: itemId,
  depth: z.number().int().min(1).max(LIMITS.subgraph_depth_max).default(2),
  direction: z.enum(['up', 'down', 'both']).default('both'),
  delay_days: z.number().min(0).optional(),
});
export const dependencySubgraphOutput = readOutput({
  nodes: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: statusSchema,
      blocked: z.boolean(),
      planned_start: z.string().nullable(),
      planned_end: z.string().nullable(),
      date_source: z.enum(['entered', 'none']),
      effort: z.number().nullable(),
    }),
  ),
  edges: z.array(z.object({ from: z.string(), to: z.string(), type: z.literal('blocks') })),
  cycles: z.array(z.array(z.string())),
  at_risk: z.array(z.object({ id: z.string(), reason: z.string() })),
});

// ---- deferred_reviews ----

export const deferredReviewsInput = readInput({
  project: projectKey.optional(),
  cursor: cursor.optional(),
  limit: pageLimit,
});
export const deferredReviewsOutput = readOutput({
  items: z.array(
    z.object({
      item_id: z.string(),
      title: z.string(),
      hr_item_id: z.string(),
      text: z.string(),
      note: z.string().nullable(),
      deferred_at: z.string(),
      follow_up: z.object({ id: z.string(), status: statusSchema }).nullable(),
      moved_to: z
        .object({ item_id: z.string(), hr_item_id: z.string(), reason: z.string() })
        .optional(),
    }),
  ),
  next_cursor: nextCursor,
});

// ---- get_changes ----

export const getChangesInput = readInput({
  until: z.string().max(160).optional(),
  cursor: cursor.optional(),
  project: projectKey.optional(),
  item_id: itemId.optional(),
  types: z.array(eventTypeSchema).min(1).optional(),
  limit: z.number().int().min(1).max(LIMITS.changes_max).default(LIMITS.changes_default),
  /** Decision 40: hold the call up to this many seconds for a matching event (needs `cursor`). */
  wait_s: z.number().int().min(1).max(LIMITS.changes_wait_s).optional(),
});
export const getChangesOutput = readOutput({
  events: z.array(eventRowSchema),
  next_cursor: nextCursor,
  wait_result: z.string().optional(),
});
