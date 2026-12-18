/**
 * Evidence, review and decisions (MCP_SPEC §5.6–5.8): input and output schemas.
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import {
  ARTIFACT_KINDS,
  DECISION_PROVENANCES,
  DECISION_PLACES,
  PACKET_STATES,
  READINESS_RESULTS,
  RELAYED_FROM_MAX,
  REVIEW_FOLLOW,
  REVIEW_INTO,
} from '../enums.js';
import { QUESTION_REACHES, WAITS_FOR_LATER } from '../questions.js';
import {
  commitSha,
  cursor,
  idempotencyKey,
  itemId,
  mutationInput,
  mutationOutput,
  nextCursor,
  objectId,
  pageLimit,
  projectKey,
  readInput,
  readOutput,
  text,
} from './common.js';
import { LIMITS, QUESTION_FORM, TEXT_LIMITS } from './limits.js';
import {
  checkQuestionForm,
  exactActionField,
  ownerGapSchema,
  planningFormInputSchema,
  questionOptionInput,
} from './question-form.js';
import { branchInput, changedFilesInput, designHoldSchema } from './shared-changes.js';
import {
  artifactSchema,
  decisionRecordSchema,
  eventRowSchema,
  itemSummarySchema,
  ownerGrantSchema,
  provenanceSchema,
  reviewKindSchema,
} from './types.js';

const sha = commitSha;
const url = z.url().max(LIMITS.url);

// ---- add_note ----

export const addNoteInput = mutationInput({
  id: itemId,
  text: text(TEXT_LIMITS.note),
  /** Route a worker note to its producer or a producer reply to the worker. */
  to: z.enum(['producer', 'worker']).optional(),
  /**
   * DKT-60 FR-305: this note records a readiness check: `pass`, or `gaps`
   * with the findings in `text`. Needs a label (your run's or your
   * session's); the Ready gate reads the newest result per ticket.
   */
  readiness: z.enum(READINESS_RESULTS).optional(),
  /**
   * DKT-60 FR-305: on an epic, the tickets the check covered; Docket stores
   * one result for each at its current version, and the note stays the
   * readable summary.
   */
  tickets: z.array(itemId).max(LIMITS.readiness_tickets_max).optional(),
  scope: z.enum(['pass', 'fail']).optional(),
  scope_reasons: z
    .array(z.enum(['letter', 'spirit', 'clarity', 'pain', 'liberties']))
    .max(5)
    .optional(),
});
export const addNoteOutput = mutationOutput({ event: eventRowSchema });

// ---- put_document ----

const BASE64_MAX = Math.ceil(LIMITS.document_mcp_bytes / 3) * 4;

export const putDocumentInput = mutationInput({
  item_id: itemId.optional(),
  project: projectKey.optional(),
  /** A file name. */
  name: text(LIMITS.document_name),
  kind: z.enum(['planning', 'packet_attachment', 'other']),
  content_text: z.string().min(1).max(LIMITS.document_mcp_bytes).optional(),
  content_base64: z.base64().min(1).max(BASE64_MAX).optional(),
  /** Guessed from the name if omitted. */
  mime: text(LIMITS.artifact_label).optional(),
  reopen_approval: z.boolean().optional(),
  reason: text(LIMITS.shared_decision_note).optional(),
}).superRefine((value, ctx) => {
  if ((value.item_id === undefined) === (value.project === undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['item_id'],
      message: 'Pass item_id or project (one of the two).',
    });
  }
  if ((value.content_text === undefined) === (value.content_base64 === undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['content_text'],
      message: 'Pass content_text or content_base64 (one of the two).',
    });
  }
  if (value.reopen_approval && !value.reason?.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'Give a reason when reopening planning approval.',
    });
  }
});
export const putDocumentOutput = mutationOutput({
  document_id: z.string(),
  version_no: z.number().int(),
  document_version_id: z.string(),
  sha256: z.string(),
  size: z.number().int(),
});

// ---- link_artifact ----

export const linkArtifactInput = mutationInput({
  id: itemId,
  kind: z.enum(ARTIFACT_KINDS),
  label: text(LIMITS.artifact_label),
  url: url.optional(),
  /** For example `passed`, `merged`. */
  state: text(LIMITS.artifact_state).optional(),
});
export const linkArtifactOutput = mutationOutput({ artifact: artifactSchema });

// ---- report_commit ----

export const reportCommitInput = mutationInput({
  id: itemId,
  sha,
  branch: text(LIMITS.branch).optional(),
  /** First line. */
  message: text(LIMITS.commit_message).optional(),
  pr_url: url.optional(),
  /** True once the commit is on the remote; it updates the run's `pushed_sha` (§5.16). */
  pushed: z.boolean().default(false),
  /**
   * DKT-158: a triage agent, with its own run, verified the ticket's worktree is clean and
   * this commit is its pushed head; recorded on the ticket's lead run (needs pushed: true).
   */
  clean: z.boolean().optional(),
});
export const reportCommitOutput = mutationOutput({
  recorded: z.literal(true),
  stale_packets: z.array(
    z.object({ item_id: z.string(), packet_id: z.string(), round: z.number().int() }),
  ),
});

// ---- submit_packet ----

const packetLine = text(LIMITS.packet_line);

export const submitPacketInput = mutationInput({
  id: itemId,
  /** Recorded with report_commit if not already. Required unless built_from_documents. */
  built_from_commit: sha.optional(),
  /**
   * DKT-60 FR-115: instead of a commit, the document versions the work is
   * (Design, Exploration, or a Release whose epic changed no code).
   */
  built_from_documents: z
    .array(z.strictObject({ name: text(LIMITS.document_name), version: z.number().int() }))
    .optional(),
  /** For example "10 min". */
  estimate: text(LIMITS.estimate),
  /** Defaults to every declared or stale-approved item. Moved items stay decided. */
  hr_item_ids: z.array(objectId).min(1).optional(),
  how: z.array(packetLine).min(1).max(LIMITS.packet_how_max),
  checked: z
    .array(
      z.strictObject({
        text: packetLine,
        provenance: provenanceSchema,
        evidence: text(LIMITS.evidence),
      }),
    )
    .max(LIMITS.packet_checked_max),
  gaps: z.array(packetLine).max(LIMITS.packet_gaps_max).optional(),
  /** DKT-802: producer proposals only. The owner separately consents to exact failed checks. */
  failed_check_proposals: z
    .array(
      z.strictObject({
        check_id: objectId,
        gap_index: z.number().int().min(0),
      }),
    )
    .max(LIMITS.packet_gaps_max)
    .optional(),
  attachments: z
    .array(
      z.strictObject({
        document_version_id: objectId,
        caption: packetLine.optional(),
      }),
    )
    .optional(),
  /**
   * Decision 36 (MCP_SPEC §5.15): every file the work changed (repo-relative,
   * ≤ 2,000), mapped through the shared parts' paths, and the branch.
   */
  changed_files: changedFilesInput.optional(),
  branch: branchInput.optional(),
  /** DKT-657: after the owner discussed the open packet, what was agreed, in plain words. */
  agreed: z.array(text(QUESTION_FORM.agreed)).max(QUESTION_FORM.agreed_max).optional(),
}).superRefine((value, ctx) => {
  if ((value.built_from_commit === undefined) === (value.built_from_documents === undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['built_from_commit'],
      message:
        'Pass built_from_commit, or built_from_documents for work with no commit (one of the two).',
    });
  }
});
export const submitPacketOutput = mutationOutput({
  packet_id: z.string(),
  round: z.number().int(),
  /** For example `pkt-9c0e`. */
  display_id: z.string(),
  item: itemSummarySchema,
  /**
   * Decision 36: shared parts the changed files touch that the item didn't
   * declare. Present only when the packet is held for the owner.
   */
  held_undeclared: z.array(z.string()).optional(),
  /**
   * Decision 39: present when the item's change to an approved design is
   * unapproved, so the packet's review gate stays closed until the owner decides.
   */
  held_design: designHoldSchema.optional(),
});

// ---- get_review ----

export const getReviewInput = readInput({ id: itemId });
export const getReviewOutput = readOutput({
  rounds: z.array(
    z.object({
      packet_id: z.string(),
      round: z.number().int(),
      state: z.enum(PACKET_STATES),
      stale: z.boolean(),
      built_from_commit: z.string(),
      submitted_at: z.string(),
      decided_at: z.string().nullable(),
      /**
       * DKT-657: the owner is discussing this open round; `text` is what they wrote,
       * only for the run that answers for the review, else null.
       */
      discussion: z.object({ started_at: z.string(), text: z.string().nullable() }).optional(),
      /** DKT-657: what was agreed in the talk about the round before. */
      agreed: z.array(z.string()).optional(),
      items: z.array(
        z.object({
          hr_item_id: z.string(),
          text: z.string(),
          decision: z
            .object({
              kind: reviewKindSchema,
              note: z.string().nullable(),
              into: z.enum(REVIEW_INTO).nullable(),
              follow: z.enum(REVIEW_FOLLOW).nullable(),
              result_ref: z.string().nullable(),
            })
            .nullable(),
        }),
      ),
    }),
  ),
});

// ---- ask_owner ----

export const askOwnerInput = mutationInput({
  id: itemId,
  question: text(QUESTION_FORM.question),
  context: text(QUESTION_FORM.context),
  why_it_matters: text(QUESTION_FORM.why_it_matters),
  options: z
    .array(questionOptionInput)
    .min(QUESTION_FORM.options_min)
    .max(QUESTION_FORM.options_max),
  recommendation_reason: text(QUESTION_FORM.recommendation_reason),
  details: text(QUESTION_FORM.details).optional(),
  /**
   * DKT-306: how far the answer applies. Optional here because it is required
   * only with several questions on; the service refuses a question without it then.
   */
  reach: z.enum(QUESTION_REACHES).optional(),
  /** Only with a reach of `project` or `all`; `replaces` is a decision or an open rule question. */
  rule: z
    .strictObject({ text: text(QUESTION_FORM.rule), replaces: objectId.optional() })
    .optional(),
  /** The ticket of the epic that needs the answer, or `later` while planning. */
  can_wait: z
    .string()
    .trim()
    .refine((value) => value === WAITS_FOR_LATER || itemId.safeParse(value).success, {
      error: `Expected a ticket ID like RCP-14, or "${WAITS_FOR_LATER}".`,
    })
    .optional(),
  /** The question this one replaces, and what was agreed about it (DKT-666). */
  replaces: objectId.optional(),
  agreed: z.array(text(QUESTION_FORM.agreed)).max(QUESTION_FORM.agreed_max).optional(),
  /** Only on a question that asks permission for an action. */
  gap: ownerGapSchema.optional(),
  /** Full shape is checked by the service; keep the tools/list definition bounded. */
  proposed_grant: z.any().optional(),
  form: planningFormInputSchema.optional(),
  mid_epic_cause: z.enum(['planning_gap', 'execution_miss']).optional(),
}).superRefine(checkQuestionForm);
export const askOwnerOutput = mutationOutput({
  question_id: z.string().optional(),
  covered: z.object({ grant_id: z.string(), version: z.number().int() }).optional(),
  /** A bounded preflight match; no question was stored. A narrowed question may be retried. */
  settled: z
    .object({
      matches: z
        .array(
          z.object({
            kind: z.enum(['decision', 'approved_design']),
            id: z.string(),
            title: z.string().max(120),
            excerpt: z.string().max(240),
          }),
        )
        .min(1)
        .max(3),
      next: z.string().max(160),
    })
    .optional(),
});

export const listGrantsInput = readInput({ item_id: itemId });
export const listGrantsOutput = readOutput({ grants: z.array(ownerGrantSchema) });
export const reserveGrantInput = mutationInput({
  item_id: itemId,
  operation: exactActionField,
  target: exactActionField,
  environment: exactActionField,
  role: exactActionField,
  action_key: exactActionField,
});
export const reserveGrantOutput = mutationOutput({
  reservation_id: z.string(),
  grant_id: z.string(),
  status: z.enum(['reserved', 'committed', 'uncertain', 'canceled']),
  lease_expires_at: z.string(),
});
export const reconcileGrantInput = mutationInput({
  reservation_id: objectId,
  status: z.enum(['committed', 'uncertain']),
  receipt: z.string().trim().min(1).max(500).optional(),
});
export const reconcileGrantOutput = mutationOutput({
  reservation_id: z.string(),
  status: z.enum(['reserved', 'committed', 'uncertain', 'canceled']),
});
export const recordDelegatedChoiceInput = mutationInput({
  reservation_id: objectId,
  choice_index: z.number().int().min(0).max(49),
  reason_code: z.enum(['fit', 'clarity', 'reversibility', 'owner_preference']),
});
export const recordDelegatedChoiceOutput = mutationOutput({
  reservation_id: z.string(),
  grant_id: z.string(),
  grant_version: z.number().int(),
  choice_index: z.number().int(),
  recorded: z.literal(true),
});
// Coordinator acknowledgment also must never signal the implementer run.
export const ackQuestionRelayInput = z.strictObject({
  question_id: objectId,
  coordinator: z.string().trim().min(1).max(100),
  agent_label: z.string().trim().min(1).max(100),
  dispatch_id: z.string().regex(/^ctx_[A-Za-z0-9_-]{1,96}$/),
  idempotency_key: idempotencyKey.optional(),
});
// Coordinator bookkeeping must reject run_id: a mutating call naming a parked
// implementer run would resume it before the tool handler executes.
export const recordQuestionRelayAttemptInput = z.strictObject({
  relay_id: objectId,
  attempt_key: z.string().trim().min(1).max(100),
  dispatch_id: z.string().regex(/^ctx_[A-Za-z0-9_-]{1,96}$/),
  idempotency_key: idempotencyKey.optional(),
});
export const recordQuestionRelayAttemptOutput = mutationOutput({
  relay_id: z.string(),
  attempt_count: z.number().int(),
  state: z.enum(['pending', 'acknowledged', 'withdrawn']),
});
/** Host-only boundary: the feed cursor and anchor come from the durable skip audit. */
export const recordQuestionRelayDiscardInput = z.strictObject({
  audit_id: z.string().uuid(),
  through_cursor: z.string().regex(/^\d{1,15}$/),
  anchor_at: z.string().nullable(),
  relay_id: objectId.optional(),
  dispatch_id: z
    .string()
    .regex(/^ctx_[A-Za-z0-9_-]{1,96}$/)
    .optional(),
  idempotency_key: idempotencyKey.optional(),
});
export const recordQuestionRelayDiscardOutput = mutationOutput({
  audit_id: z.string(),
  through_cursor: z.string(),
  anchor_at: z.string().nullable(),
  discarded_count: z.number().int().nonnegative(),
  detached_count: z.number().int().nonnegative(),
});
export const ackQuestionRelayOutput = mutationOutput({
  question_id: z.string(),
  coordinator: z.string(),
  acknowledged_at: z.string(),
});

// ---- publish_decision ----

/** DKT-570: `all` is every project, the owner's only (an answer of that reach). */
export const decisionScopeInputSchema = z
  .strictObject({
    kind: z.enum(DECISION_PLACES),
    /** Required except for `project` and `all`. */
    id: objectId.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind !== 'project' && value.kind !== 'all' && value.id === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: `Required for scope kind ${value.kind}.`,
      });
    }
  });

export const publishDecisionInput = mutationInput({
  project: projectKey,
  scope: decisionScopeInputSchema,
  title: text(LIMITS.decision_title),
  /** Markdown. */
  decision: text(LIMITS.decision_md),
  rationale: text(LIMITS.rationale_md).optional(),
  supersedes: objectId.optional(),
  building_ticket_id: itemId.optional(),
  build_kind: z.enum(['code', 'agent_file']).optional(),
  /**
   * DKT-60 FR-406: `relayed` records an owner instruction you passed on; it
   * shows "(relayed, unconfirmed)" until the owner confirms it and never
   * unlocks a protected action. Default `agent`.
   */
  provenance: z.enum(DECISION_PROVENANCES).optional(),
  /** Required when relayed: who said it, when and where ("owner in chat to the coordinator, 2026-11-27"). */
  relayed_from: text(RELAYED_FROM_MAX).optional(),
});
export const publishDecisionOutput = mutationOutput({ decision: decisionRecordSchema });

/** Attach an existing decision to the ticket that builds it, or clear the link. */
export const setDecisionBuildInput = mutationInput({
  decision_id: objectId,
  building_ticket_id: itemId.nullable(),
  build_kind: z.enum(['code', 'agent_file']).optional(),
  expected_version: z.number().int().nonnegative().optional(),
});
export const setDecisionBuildOutput = mutationOutput({ decision: decisionRecordSchema });

// ---- list_decisions ----

export const listDecisionsInput = readInput({
  project: projectKey,
  scope: decisionScopeInputSchema.optional(),
  /** Everything that applies to this item (B3 resolution 5: top-level). */
  in_scope_of: itemId.optional(),
  include_inactive: z.boolean().default(false),
  cursor: cursor.optional(),
  limit: pageLimit,
});
export const listDecisionsOutput = readOutput({
  items: z.array(decisionRecordSchema),
  next_cursor: nextCursor,
});

// ---- withdraw_decision ----

export const withdrawDecisionInput = mutationInput({
  decision_id: objectId.optional(),
  /** DKT-384: withdraw an unanswered question or close an answered, unread one without a lead. */
  question_id: objectId.optional(),
  /** DKT-254: retract your own pending agent-file proposal. */
  proposal_id: objectId.optional(),
  /** DKT-657: withdraw a review packet the owner is discussing. */
  packet_id: objectId.optional(),
  reason: text(LIMITS.withdraw_reason),
  /** Your name, when you withdraw a question as a coordinator. */
  coordinator: text(LIMITS.orchestrator_name).optional(),
}).superRefine((value, ctx) => {
  if (
    [value.decision_id, value.question_id, value.proposal_id, value.packet_id].filter(
      (id) => id !== undefined,
    ).length !== 1
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['decision_id'],
      message: 'Pass decision_id, question_id, proposal_id or packet_id (one).',
    });
  }
  if (value.coordinator !== undefined && value.question_id === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['coordinator'],
      message: 'coordinator goes with question_id.',
    });
  }
});
export const withdrawDecisionOutput = mutationOutput({
  decision: decisionRecordSchema.optional(),
  question: z.object({ id: z.string(), text: z.string(), withdrawn_at: z.string() }).optional(),
  proposal: z.object({ id: z.string(), state: z.literal('withdrawn') }).optional(),
  packet: z.object({ id: z.string(), state: z.literal('withdrawn') }).optional(),
});
