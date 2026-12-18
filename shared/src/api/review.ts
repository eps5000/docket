/**
 * The packet screen and owner review decisions (BUILD_SPEC §5.6, §7;
 * contracts/ui-api.md US3). Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import {
  PACKET_STATES,
  REVIEW_FOLLOW,
  REVIEW_INTO,
  REVIEW_KEEP,
  REVIEW_MOVE_DECISIONS,
  REVIEW_MOVE_STATES,
} from '../enums.js';
import { itemId, objectId, projectKey, text } from '../mcp/common.js';
import { LIMITS, TEXT_LIMITS } from '../mcp/limits.js';
import {
  humanReviewStateSchema,
  itemSummarySchema,
  provenanceSchema,
  reviewKindSchema,
} from '../mcp/types.js';
import { input, jsonResponse, noInput, ownerMutationOutput, queryInt } from './common.js';
import { questionDiscussionSchema } from '../questions.js';
import { json, route } from './route.js';

// ---- GET /api/review/:id ----

export const reviewParams = input({ id: itemId });
export const reviewQuery = input({
  /** Defaults to the latest round. */
  round: queryInt(1, 10_000).optional(),
});

export const reviewVerdictSchema = z.object({
  kind: reviewKindSchema,
  note: z.string().nullable(),
  into: z.enum(REVIEW_INTO).nullable(),
  follow: z.enum(REVIEW_FOLLOW).nullable(),
  /**
   * An approval with a note (owner decision 35): where the note was kept;
   * null otherwise. `epic` and `project` also published an owner decision.
   */
  keep: z.enum(REVIEW_KEEP).nullable(),
  /** The owner decision a kept note became (`epic` or `project`), else null. */
  decision_id: z.string().nullable(),
  /** "→ bug RCP-30", "→ test ticket RCP-29", "→ checklist item", "→ decision for the epic". */
  result_ref: z.string().nullable(),
  moved_to: z
    .object({ item_id: z.string(), hr_item_id: z.string(), reason: z.string() })
    .optional(),
  decided_at: z.string(),
});

/** DKT-60 FR-115: a document version a commitless packet was built from. */
export const packetDocumentSchema = z.object({
  name: z.string(),
  version: z.number().int(),
  document_version_id: z.string(),
});

export const packetViewSchema = z.object({
  packet_id: z.string(),
  /** `pkt-9c0e`. */
  display_id: z.string(),
  round: z.number().int(),
  state: z.enum(PACKET_STATES),
  stale: z.boolean(),
  /** Decision 48: a split moved acceptance criteria after this packet was built. */
  criteria_changed: z.boolean().optional(),
  built_from_commit: z.string(),
  /**
   * DKT-60 FR-115: the document versions a commitless packet was built from
   * (Design, Exploration, or a Release whose epic changed no code); then
   * `built_from_commit` is empty. Optional: absent for commit packets.
   */
  built_from_documents: z.array(packetDocumentSchema).optional(),
  estimate: z.string(),
  /** `codex · orca-w3`. */
  created_by: z.string(),
  created_at: z.string(),
  /** DKT-551: the producer replaced an open round after Build changed. */
  replaces_round: z.number().int().optional(),
  /**
   * DKT-657: `withdrawn`, its agent withdrew it after a talk, saying why
   * (`withdrawn_text`); `after_talk`, its agent sent the next round with what was agreed.
   */
  withdrawn_reason: z.enum(['replaced', 'fresh_packet', 'withdrawn', 'after_talk']).optional(),
  withdrawn_text: z.string().optional(),
  /**
   * DKT-657: the version the owner read, for *Let's discuss*. Only while several
   * questions are on, so its absence means the page offers no talk.
   */
  version: z.number().int().optional(),
  items: z.array(
    z.object({
      hr_item_id: z.string(),
      /** The text as it was in this round. */
      text: z.string(),
      state: humanReviewStateSchema,
      kind: z.enum(['release_accept']).optional(),
      must_pass_before_release: z.boolean().optional(),
      must_pass_reason: z.string().nullable().optional(),
      decision: reviewVerdictSchema.nullable(),
    }),
  ),
  how: z.array(z.string()),
  checked: z.array(
    z.object({ text: z.string(), provenance: provenanceSchema, evidence: z.string() }),
  ),
  gaps: z.array(z.string()),
  /** Frozen proposals or read-only legacy candidates; consent starts unchecked. */
  failed_check_waivers: z
    .object({
      token: z.string(),
      decision_version: z.number().int(),
      current: z.boolean(),
      checks: z.array(
        z.object({
          check_id: z.string(),
          check_text: z.string(),
          check_version: z.number().int(),
          fail_evidence: z.string(),
          gap_index: z.number().int(),
          gap_text: z.string(),
          source: z.enum(['submitted', 'owner_addendum', 'legacy_candidate']),
          valid: z.boolean(),
          consent: z.enum(['pending', 'confirm', 'decline', 'withdraw']),
          decided_at: z.string().nullable(),
          decided_by: z.string().nullable(),
        }),
      ),
    })
    .optional(),
  /** DKT-306: the owner is discussing this review (several questions on; DKT-657). */
  discussion: questionDiscussionSchema.optional(),
  /** DKT-306: what was agreed in the talk about the packet before (DKT-657). */
  agreed: z.array(z.string()).optional(),
  attachments: z.array(
    z.object({
      document_version_id: z.string(),
      name: z.string(),
      mime: z.string(),
      caption: z.string().nullable(),
    }),
  ),
  /**
   * Decision 36 (B39; BUILD_SPEC §5.21 Hand-off): the changed files and branch
   * as reported; `held_undeclared` lists the parts they touch that the item
   * didn't declare (the review gate stays closed until the owner decides the
   * hold `hold_id`); `not_reported` is "Changed files not reported" on an
   * item with declarations. Optional: absent from older responses.
   */
  shared: z
    .object({
      changed_files: z.array(z.string()).nullable(),
      branch: z.string().nullable(),
      held_undeclared: z.array(z.string()).nullable(),
      hold_id: z.string().nullable(),
      not_reported: z.boolean(),
    })
    .optional(),
});
export type PacketView = z.infer<typeof packetViewSchema>;

export const reviewResponse = jsonResponse({
  item: itemSummarySchema,
  /** This epic uses the opt-in built-in Release writer. */
  release_engine: z.boolean().optional(),
  /** "Ready for you · N": other open packets. */
  queue: z.array(
    z.object({
      item_id: z.string(),
      title: z.string(),
      round: z.number().int(),
      estimate: z.string(),
      stale: z.boolean(),
      /** DKT-657: the owner is discussing it: listed, but not counted in "Ready for you". */
      discussed: z.boolean().optional(),
    }),
  ),
  rounds: z.array(
    z.object({
      round: z.number().int(),
      state: z.enum(PACKET_STATES),
      outcome: z.enum(['sent_back', 'approved', 'closed_with_deferred']).nullable(),
    }),
  ),
  packet: packetViewSchema,
  /** Items that finishing this one would unblock ("which unblocks RCP-22, RCP-23"). */
  unblocks: z.array(z.string()),
});
export type ReviewResponse = z.infer<typeof reviewResponse>;

// ---- POST /api/review/:id/decisions ----

export const reviewMoveInput = z.strictObject({
  reason: text(500),
  destination: z.union([
    z.strictObject({ create_ticket: z.literal(true) }),
    z.strictObject({ item_id: z.string().min(1), covered_by_hr_item_id: objectId.optional() }),
  ]),
});

export const verdictInputSchema = z
  .strictObject({
    hr_item_id: objectId,
    kind: reviewKindSchema,
    /**
     * Required for `changes`, optional for a named move and `approve`. On an
     * approval it's a note for later (owner decision 35): stored on the
     * verdict and posted to the item's agent as an owner note.
     */
    note: text(TEXT_LIMITS.note).optional(),
    /** `changes` only: a checklist item on this ticket, or a new Bug in Ready. */
    into: z.enum(REVIEW_INTO).optional(),
    /** Legacy field on stored defer verdicts; a new move still needs `move`. */
    follow: z.enum(REVIEW_FOLLOW).optional(),
    /** New deferred decisions are moves to named later work. */
    move: reviewMoveInput.optional(),
    /**
     * `approve` with a note only: keep the note for this item (the default),
     * or also publish it as an owner decision for the item's epic or the
     * whole project, so agents on future tickets get it (owner decision 35).
     */
    keep: z.enum(REVIEW_KEEP).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'changes') {
      if (v.note === undefined)
        ctx.addIssue({ code: 'custom', path: ['note'], message: 'Required for changes.' });
      if (v.into === undefined)
        ctx.addIssue({ code: 'custom', path: ['into'], message: 'Required for changes.' });
    }
    if (v.kind !== 'changes' && v.into !== undefined)
      ctx.addIssue({ code: 'custom', path: ['into'], message: 'Only for changes.' });
    if (v.kind !== 'defer' && v.follow !== undefined)
      ctx.addIssue({ code: 'custom', path: ['follow'], message: 'Only for defer.' });
    if (v.move !== undefined && v.kind !== 'defer')
      ctx.addIssue({ code: 'custom', path: ['move'], message: 'Only for Move to later work.' });
    if (v.kind === 'defer' && !v.move)
      ctx.addIssue({
        code: 'custom',
        path: ['move'],
        message: 'Reload this page to move the review to named later work.',
      });
    if (v.keep !== undefined && (v.kind !== 'approve' || v.note === undefined))
      ctx.addIssue({ code: 'custom', path: ['keep'], message: 'Only for approve with a note.' });
  });

/** One atomic call with a verdict for every `ready` item (BUILD_SPEC §5.6). */
export const decideBody = input({
  /** The round being decided; a different open round is `conflict`. */
  round: z.number().int().min(1),
  verdicts: z.array(verdictInputSchema).min(1).max(50),
  /** Owner-only reason when approving a Bug without its RED/GREEN evidence. */
  override_reason: text(LIMITS.shared_decision_note).optional(),
  accepted_failed_check_ids: z.array(objectId).max(LIMITS.packet_gaps_max).optional(),
  waiver_token: z.string().optional(),
  expected_waiver_decision_version: z.number().int().min(0).optional(),
});
export const decideResponse = ownerMutationOutput({
  /** `progress` for changes or a built-in Release awaiting promotion; `done` only when closed. */
  outcome: z.enum(['progress', 'done']),
  item: itemSummarySchema,
  /** Bugs, new-scope implementation tickets, and test tickets the decision created. */
  created: z.array(
    z.object({ id: z.string(), kind: z.enum(['bug', 'test_ticket', 'implementation']) }),
  ),
  /** Items this close unblocked. */
  unblocked: z.array(z.string()),
});
export type DecideResponse = z.infer<typeof decideResponse>;

/** Explicit owner addendum on the latest fully approved Release packet. */
export const failedCheckWaiverBody = input({
  packet_id: objectId,
  token: z.string().min(1),
  expected_decision_version: z.number().int().min(0),
  check_ids: z.array(objectId).min(1).max(LIMITS.packet_gaps_max),
  decision: z.enum(['confirm', 'decline', 'withdraw']),
});
export const failedCheckWaiverResponse = ownerMutationOutput({ item: itemSummarySchema });

// ---- POST /api/review/:id/refresh ----

/** Ask for a fresh packet: withdraw it, `ready` → `declared`, item → progress, post an owner note. */
export const refreshBody = input({ packet_id: objectId });
export const refreshResponse = ownerMutationOutput({ item: itemSummarySchema });

// ---- POST /api/deferred/:hrId/follow-up ----

export const followUpParams = input({ hrId: objectId });
// An old tab's empty body reaches the domain's actionable Reload refusal.
export const followUpBody = input({
  move: reviewMoveInput.optional(),
  replace_existing: z.literal(true).optional(),
});
export const followUpResponse = ownerMutationOutput({
  /** The named destination, whether newly created or already present. */
  item: itemSummarySchema,
  /** The actual live review copy moved when the request followed a chain. */
  moved_live_copy: z.object({ from_item_id: z.string(), to_item_id: z.string() }).optional(),
});

// ---- Review moves (DKT-60 FR-107) ----

/**
 * An agent's pending move of a human review item to an agent check, as the
 * owner's Needs you card shows it: the step, the replacement check and the
 * reason, with Approve, Keep as review and (several pending in a project)
 * Approve all.
 */
export const reviewMoveRowSchema = z.object({
  /** `rvm_…` */
  id: z.string(),
  project: z.string(),
  item_id: z.string(),
  item_title: z.string(),
  hr_item_id: z.string(),
  /** The review step as it reads now. */
  step: z.string(),
  /** The agent check that replaces it. */
  check: z.string(),
  reason: z.string(),
  state: z.enum(REVIEW_MOVE_STATES),
  /** `codex · dkt-3-producer`. */
  requested_by: z.string(),
  requested_at: z.string(),
  version: z.number().int(),
});
export type ReviewMoveRow = z.infer<typeof reviewMoveRowSchema>;

// ---- POST /api/review-moves/:moveId/decision ----

export const reviewMoveParams = input({ moveId: objectId });
/**
 * Approve: remove the item as the owner and add the check as a pending agent
 * check, in one undoable write. Keep: leave it as review.
 */
export const reviewMoveDecideBody = input({
  decision: z.enum(REVIEW_MOVE_DECISIONS),
  expected_version: z.number().int().min(1).optional(),
});
export const reviewMoveDecideResponse = ownerMutationOutput({
  move: reviewMoveRowSchema,
  item: itemSummarySchema,
  /** The agent check Approve added; null for Keep. */
  check_id: z.string().nullable(),
});
export type ReviewMoveDecideResponse = z.infer<typeof reviewMoveDecideResponse>;

// ---- POST /api/projects/:key/review-moves/approve-all ----

export const reviewMovesProjectParams = input({ key: projectKey });
/** Approve every listed pending move in one undoable write (the ones the card showed). */
export const reviewMovesApproveAllBody = input({
  move_ids: z.array(objectId).min(1).max(100),
});
export const reviewMovesApproveAllResponse = ownerMutationOutput({
  approved: z.array(z.object({ move_id: z.string(), item_id: z.string(), check_id: z.string() })),
});
export type ReviewMovesApproveAllResponse = z.infer<typeof reviewMovesApproveAllResponse>;

export const reviewRoutes = {
  'review.get': route({
    method: 'GET',
    path: '/api/review/:id',
    group: 'review',
    params: reviewParams,
    query: reviewQuery,
    body: null,
    response: json(reviewResponse),
  }),
  'review.decide': route({
    method: 'POST',
    path: '/api/review/:id/decisions',
    group: 'review',
    params: reviewParams,
    query: noInput,
    body: decideBody,
    response: json(decideResponse),
    undoable: true,
  }),
  'review.decideWithFailedChecks': route({
    method: 'POST',
    path: '/api/review/:id/decisions-with-failed-checks',
    group: 'review',
    params: reviewParams,
    query: noInput,
    body: decideBody,
    response: json(decideResponse),
  }),
  'review.failedCheckWaivers': route({
    method: 'POST',
    path: '/api/review/:id/failed-check-waivers',
    group: 'review',
    params: reviewParams,
    query: noInput,
    body: failedCheckWaiverBody,
    response: json(failedCheckWaiverResponse),
  }),
  'review.refresh': route({
    method: 'POST',
    path: '/api/review/:id/refresh',
    group: 'review',
    params: reviewParams,
    query: noInput,
    body: refreshBody,
    response: json(refreshResponse),
    undoable: true,
  }),
  'deferred.followUp': route({
    method: 'POST',
    path: '/api/deferred/:hrId/follow-up',
    group: 'review',
    params: followUpParams,
    query: noInput,
    body: followUpBody,
    response: json(followUpResponse),
    undoable: true,
  }),
  'reviewMoves.decide': route({
    method: 'POST',
    path: '/api/review-moves/:moveId/decision',
    group: 'review',
    params: reviewMoveParams,
    query: noInput,
    body: reviewMoveDecideBody,
    response: json(reviewMoveDecideResponse),
    undoable: true,
  }),
  'reviewMoves.approveAll': route({
    method: 'POST',
    path: '/api/projects/:key/review-moves/approve-all',
    group: 'review',
    params: reviewMovesProjectParams,
    query: noInput,
    body: reviewMovesApproveAllBody,
    response: json(reviewMovesApproveAllResponse),
    undoable: true,
  }),
} as const;
