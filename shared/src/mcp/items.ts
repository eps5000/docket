/**
 * Creating and editing items (MCP_SPEC §5.3): input and output schemas.
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { LINK_TYPES, SPLIT_CARRY_KINDS, SPLIT_RELATIONS, STATUS_WARNING_CODES } from '../enums.js';
import { MIDFLIGHT_REASONS, POSTMORTEM_LIMITS } from '../postmortem.js';
import {
  date,
  itemId,
  longText,
  mutationInput,
  mutationOutput,
  objectId,
  projectKey,
  text,
} from './common.js';
import { KNOWN_GAPS } from '../epic-readiness.js';
import { LABEL_NAME_RE, LIMITS, TEXT_LIMITS } from './limits.js';
import { branchInput, changedFilesInput, sharedPartKey } from './shared-changes.js';
import {
  estimateHoursSchema,
  itemSummarySchema,
  itemTypeInputSchema,
  ownerStepKindSchema,
  prioritySchema,
  satisfiedWhenSchema,
  statusSchema,
} from './types.js';

export const labelNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(LIMITS.label_name)
  .regex(LABEL_NAME_RE, { error: 'Expected a label name: lowercase a-z, 0-9 and -.' });

const acceptance = z.array(text(TEXT_LIMITS.step));
const labels = z.array(labelNameSchema);
const expectedVersion = z.number().int().min(0);
const ownerStepInput = z.strictObject({
  kind: ownerStepKindSchema,
  target: text(200),
  text: text(TEXT_LIMITS.step),
});

// ---- Splitting a ticket (decision 48; MCP_SPEC §5.3) ----

/** 1-based positions in the original's acceptance list, as `get_item` shows them. */
const criteria = z.array(z.number().int());

export const splitCarry = z.strictObject({
  kind: z.enum(SPLIT_CARRY_KINDS),
  /** The blocker's item ID, the shared part's key, or the step's ID. */
  id: text(LIMITS.shared_part_key),
  /** Copy instead of move. */
  copy: z.boolean().optional(),
});

export const splitFromInput = z.strictObject({
  id: itemId,
  expected_version: expectedVersion,
  move: criteria,
  copy: criteria.optional(),
  relation: z.enum(SPLIT_RELATIONS),
  also: z.array(splitCarry).optional(),
  /** Your name, when you split a claimed ticket as its coordinator. */
  coordinator: text(LIMITS.orchestrator_name).optional(),
});

// ---- create_item ----

export const createItemInput = mutationInput({
  project: projectKey,
  /** Decision 67: Story and Task are still accepted, stored as Implementation. */
  type: itemTypeInputSchema,
  title: text(TEXT_LIMITS.title),
  description_md: longText(TEXT_LIMITS.markdown).optional(),
  outcome_md: longText(TEXT_LIMITS.markdown).optional(),
  acceptance: acceptance.optional(),
  /** Defaults to 2, or to the original's priority in a split. */
  priority: prioritySchema.optional(),
  /** An Epic in the same project. */
  epic: itemId.optional(),
  /** Created if missing. */
  labels: labels.optional(),
  status: z.enum(['inbox', 'planning']).default('inbox'),
  planned_start: date.optional(),
  planned_end: date.optional(),
  effort: z.number().min(0).optional(),
  /** DKT-365: hours per phase; Implementation and Bug need it before Ready. */
  estimate: estimateHoursSchema.optional(),
  /** Creates `blocks` links; cycle-checked. */
  blocked_by: z.array(itemId).optional(),
  /** Decision 48: create this ticket by splitting an existing one, in one step. */
  split_from: splitFromInput.optional(),
  /**
   * Decision 65: the shared parts it changes (registered or new keys, each a
   * `change`), or `none`. Left out, the ticket is Needs shaping. Precise
   * changes, members and notes go through declare_shared_changes.
   */
  shared: z.union([z.literal('none'), z.array(sharedPartKey)]).optional(),
  /** Decision 67, Implementation only: it changes a shared environment others depend on. */
  rollout: z.boolean().optional(),
}).superRefine((v, ctx) => {
  const parts = Array.isArray(v.shared) ? v.shared : [];
  if (Array.isArray(v.shared) && parts.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['shared'],
      message: "Name at least one part, or pass 'none'.",
    });
  }
  if (parts.length > LIMITS.shared_changes_max) {
    ctx.addIssue({
      code: 'custom',
      path: ['shared'],
      message: `At most ${LIMITS.shared_changes_max} parts.`,
    });
  }
  if (new Set(parts).size !== parts.length) {
    ctx.addIssue({ code: 'custom', path: ['shared'], message: 'Lists a part twice.' });
  }
});
export const createItemOutput = mutationOutput({ item: itemSummarySchema });

// ---- update_item ----

export const updateItemInput = mutationInput({
  id: itemId,
  expected_version: expectedVersion,
  title: text(TEXT_LIMITS.title).optional(),
  description_md: longText(TEXT_LIMITS.markdown).optional(),
  outcome_md: longText(TEXT_LIMITS.markdown).optional(),
  acceptance: acceptance.optional(),
  /** DKT-206: explicit future owner work; current source-backed steps are derived on reads. */
  owner_steps: z.array(ownerStepInput).max(12).optional(),
  /** Required for an append after Planning; earlier steps are protected. */
  owner_steps_reason: text(TEXT_LIMITS.note).optional(),
  priority: prioritySchema.optional(),
  /** `null` clears it. */
  epic: itemId.nullable().optional(),
  /** Replaces the set. */
  labels: labels.optional(),
  add_labels: labels.optional(),
  remove_labels: labels.optional(),
  /** `null` clears. */
  planned_start: date.nullable().optional(),
  planned_end: date.nullable().optional(),
  effort: z.number().min(0).nullable().optional(),
  /** DKT-365: replaces the estimate; the first Ready's stays as the baseline. */
  estimate: estimateHoursSchema.optional(),
  /**
   * Decision 58 and DKT-335: what implementation will settle. Planning
   * replaces the list; an active lead or child may append gaps in progress or
   * review with a reason and plan. Existing entries only settle.
   */
  known_gaps: z
    .array(
      z.strictObject({
        gap: text(KNOWN_GAPS.gap),
        reason: text(KNOWN_GAPS.reason).optional(),
        settlement_plan: text(KNOWN_GAPS.settlement_plan).optional(),
        settled: text(KNOWN_GAPS.settled).optional(),
      }),
    )
    .max(KNOWN_GAPS.max)
    .optional(),
  /** Decision 67: the type, which also clears an inferred mark. Story and Task mean Implementation. */
  type: itemTypeInputSchema.optional(),
  /** Decision 67, Implementation only: it changes a shared environment others depend on. */
  rollout: z.boolean().optional(),
  /**
   * DKT-60 FR-112, Epic only: record yourself as its producer (your agent
   * label). The same name refreshes it; another while the recorded producer is
   * live is `conflict`. The owner clears it on the epic page.
   */
  producer: text(LIMITS.agent_label).optional(),
  /**
   * DKT-60 FR-110: move acceptance lines set at Ready (1-based positions, as
   * get_item shows them) and their snapshot to another open ticket in the
   * project; a matching partial exit is settled as moved. The service checks
   * the positions (lean schema: MCP_SPEC §3.2).
   */
  move_acceptance: z.strictObject({ lines: z.array(z.number().int()), to: itemId }).optional(),
  /**
   * DKT-60 FR-401: why a ticket added after its epic started joined it
   * (postmortem.ts MIDFLIGHT_REASON_GUIDANCE: use when, don't use when, and
   * the tie-break). `midflight_note` is required with it: one sentence naming
   * the evidence (`known_gap` cites the earlier record). The owner may correct
   * it. The service checks the pairing (lean schema).
   */
  midflight_reason: z.enum(MIDFLIGHT_REASONS).optional(),
  midflight_note: text(POSTMORTEM_LIMITS.midflight_note).optional(),
  /**
   * DKT-60 FR-403, Epic only: the producer's postmortem, up to 5 lessons and
   * an answer for each planning miss. `{}` when there is nothing to report.
   * Editable until the epic closes, then owner only. Lean in the tool list
   * (like apply_batch's operation args): the service validates it against
   * postmortem.ts `epicPostmortemInputSchema`, and the producer's `lessons`
   * reference shows the shape and the lists.
   */
  postmortem: z.looseObject({}).optional(),
});
export const updateItemOutput = mutationOutput({ item: itemSummarySchema });

// ---- set_status ----

export const setStatusInput = mutationInput({
  id: itemId,
  status: statusSchema,
  expected_version: expectedVersion.optional(),
  /** Required for canceled and reopen. */
  reason: text(TEXT_LIMITS.note).optional(),
  /** Owner-only, recorded when overriding a Bug's regression gate at Ready or Done. */
  override_reason: text(LIMITS.shared_decision_note).optional(),
  /**
   * Decision 36 (MCP_SPEC §5.15): when closing as done, the files the work
   * changed (repo-relative, ≤ 2,000) and its branch. Ignored for other moves.
   */
  changed_files: changedFilesInput.optional(),
  branch: branchInput.optional(),
});
/**
 * A coded warning on a successful set_status (DKT-111's Done-without-merged-PR
 * warning): what to do, and the tickets it concerns. Write-check warnings stay
 * plain strings, so `warnings` holds either.
 */
export const statusWarningSchema = z.object({
  code: z.enum(STATUS_WARNING_CODES),
  text: z.string(),
  items: z.array(z.string()),
});
export type StatusWarning = z.infer<typeof statusWarningSchema>;

export const setStatusOutput = mutationOutput({ item: itemSummarySchema }).extend({
  /** Write-check warnings (§3.4), and coded ones (`{ code, text, items }`; DKT-111). */
  warnings: z.array(z.union([z.string(), statusWarningSchema])).optional(),
});

// ---- link_items ----

export const linkItemsInput = mutationInput({
  from: itemId,
  to: itemId,
  type: z.enum(LINK_TYPES),
  reason: z.string().trim().min(1).max(200).optional(),
  /** Blocks only; omit to use the project default. */
  satisfied_when: satisfiedWhenSchema.optional(),
}).superRefine((value, ctx) => {
  if (value.type === 'relates' && !value.reason) {
    ctx.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'Give a reason for a relates link.',
    });
  }
});
export const linkItemsOutput = mutationOutput({
  link_id: z.string(),
  from: z.string(),
  to: z.string(),
  type: z.enum(LINK_TYPES),
  reason: z.string().nullable(),
  /** Null for relates links. */
  satisfied_when: satisfiedWhenSchema.nullable(),
  updated: z.boolean(),
});

// ---- unlink_items ----

export const unlinkItemsInput = mutationInput({
  link_id: objectId.optional(),
  from: itemId.optional(),
  to: itemId.optional(),
  type: z.enum(LINK_TYPES).optional(),
}).superRefine((value, ctx) => {
  const byId = value.link_id !== undefined;
  const byEnds = value.from !== undefined || value.to !== undefined || value.type !== undefined;
  if (byId && byEnds) {
    ctx.addIssue({
      code: 'custom',
      path: ['link_id'],
      message: 'Pass link_id or (from, to, type), not both.',
    });
  } else if (!byId) {
    for (const key of ['from', 'to', 'type'] as const) {
      if (value[key] === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'Required unless link_id is given.',
        });
      }
    }
  }
});
export const unlinkItemsOutput = mutationOutput({ removed: z.literal(true) });

// ---- upsert_label ----

export const upsertLabelInput = mutationInput({
  project: projectKey,
  name: labelNameSchema,
  brief_md: longText(TEXT_LIMITS.brief_md).optional(),
});
export const upsertLabelOutput = mutationOutput({
  project: z.string(),
  name: z.string(),
  brief_md: z.string().nullable(),
});
