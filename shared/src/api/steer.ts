/**
 * Steering a ticket: answers, notes, lead actions, and the owner's own
 * checklist entries (BUILD_SPEC §5.3, §5.5, §5.7, §7; contracts/ui-api.md
 * US6). Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { SPLIT_RELATIONS } from '../enums.js';
import { IDLE_ACTIONS } from '../midflight.js';
import { itemId, objectId, text } from '../mcp/common.js';
import { splitCarry } from '../mcp/items.js';
import { LIMITS, QUESTION_FORM, TEXT_LIMITS } from '../mcp/limits.js';
import { grantProposalFields } from '../mcp/grant-proposal.js';
import { getStepOutput, stepDetails } from '../mcp/checklist.js';
import {
  checkSchema,
  humanReviewItemSchema,
  itemSummarySchema,
  questionSchema,
  workStepSchema,
} from '../mcp/types.js';
import { expectedVersion, input, jsonResponse, noInput, ownerMutationOutput } from './common.js';
import { json, route } from './route.js';

const itemParams = input({ id: itemId });
const removed = ownerMutationOutput({ removed: z.literal(true) });

// ---- Messages ----

/**
 * Either `text` (a free-text answer) or `option` (the label of one of the
 * question's options, with an optional `note`; decision 47). The service
 * checks which, because only it knows the question's options.
 */
export const answerBody = input({
  question_id: objectId,
  /** The question's version as the dialog read it: an older one is refused (DKT-656). */
  expected_version: expectedVersion.optional(),
  text: text(TEXT_LIMITS.question).optional(),
  option: text(QUESTION_FORM.label).optional(),
  note: text(QUESTION_FORM.note).optional(),
  grant: grantProposalFields.optional(),
});
export const answerResponse = ownerMutationOutput({ question: questionSchema });
export const dismissQuestionParams = input({ id: objectId });
export const dismissQuestionBody = input({ reason: text(LIMITS.withdraw_reason).optional() });
export const dismissQuestionResponse = ownerMutationOutput({
  question: z.object({ id: objectId, text: z.string(), withdrawn_at: z.string() }),
});

/** Decision 48: split this ticket; the same fields as `create_item`'s `split_from`. */
export const splitItemBody = input({
  expected_version: expectedVersion,
  type: z.enum(['Exploration', 'Design', 'Implementation', 'Bug']),
  title: text(TEXT_LIMITS.title),
  move: z.array(z.number().int()),
  copy: z.array(z.number().int()).optional(),
  relation: z.enum(SPLIT_RELATIONS),
  also: z.array(splitCarry).optional(),
});
export const splitItemResponse = ownerMutationOutput({
  /** The new ticket. */
  item: itemSummarySchema,
  /** The original, after the split. */
  source: itemSummarySchema,
});

export const noteBody = input({ text: text(TEXT_LIMITS.note) });
export const noteResponse = ownerMutationOutput({
  note: z.object({ id: z.string(), text: z.string(), at: z.string() }),
});

// ---- Lead and runs ----

/** *Release lead claim* and *Return to Ready*: confirmed in the UI, focus on Cancel. */
export const leadActionBody = input({
  expected_version: expectedVersion.optional(),
  reason: text(TEXT_LIMITS.note).optional(),
});
export const leadActionResponse = ownerMutationOutput({ item: itemSummarySchema });

/**
 * Decision 62: what the owner does with an idle ticket (In progress, no live
 * run, no activity for 3 days): move it to Ready, Planning or Inbox, cancel
 * it, or clear its branches so the radar stops using them. Undoable.
 */
export const settleIdleBody = input({
  action: z.enum(IDLE_ACTIONS),
  reason: text(TEXT_LIMITS.note).optional(),
});
export const settleIdleResponse = ownerMutationOutput({ item: itemSummarySchema });

/**
 * DKT-60 FR-306: the owner acknowledges a ticket added mid-flight and readied
 * by the label that created it (the Needs you card's *Acknowledge*; *Back to
 * Planning* and *Cancel* are ordinary status moves). Owner only, undoable;
 * writes `item.self_ready_acknowledged`. It never blocked a claim (DKT-88).
 */
export const acknowledgeSelfReadyBody = input({ expected_version: expectedVersion.optional() });
export const acknowledgeSelfReadyResponse = ownerMutationOutput({ item: itemSummarySchema });

// ---- Owner work steps and checks ----

export const addStepBody = input({
  text: text(TEXT_LIMITS.step),
  /** Insert after this step; otherwise at the end. */
  after: objectId.optional(),
});
export const addStepResponse = ownerMutationOutput({ step: workStepSchema });
export const stepParams = input({ id: itemId, stepId: objectId });

/**
 * The step dialog's *Edit details* (decision 33; UI_SPEC §6.3.1a): the new
 * Markdown (`null` or empty clears it) and the `details_version` the owner
 * opened, checked like any `expected_version` (a stale one is `409 conflict`).
 */
export const stepDetailsBody = input({
  details: stepDetails,
  expected_version: expectedVersion,
});
/** The step with its details (`details_md`, `details_version`). */
export const stepDetailsResponse = ownerMutationOutput({ step: workStepSchema });

/**
 * The step dialog's contents (decision 33; UI_SPEC §6.3.1a; B34): the step
 * with its details and its history, exactly as `get_step` reads them, plus
 * the project's Jira site, the normalised origin its latest Jira import
 * recorded (`https://example.atlassian.net`), so a Jira key in `source`
 * links to the issue. Null when the project wasn't imported from Jira.
 */
export const stepResponse = jsonResponse({
  step: getStepOutput.shape.step,
  history: getStepOutput.shape.history,
  jira_site: z.string().nullable(),
});
export type StepResponse = z.infer<typeof stepResponse>;

export const addCheckBody = input({ text: text(TEXT_LIMITS.step) });
export const addCheckResponse = ownerMutationOutput({ check: checkSchema });
export const checkParams = input({ id: itemId, checkId: objectId });

// ---- Human review items ----

export const addHumanReviewBody = input({
  text: text(TEXT_LIMITS.step),
  must_pass_reason: text(TEXT_LIMITS.step).optional(),
});
export const humanReviewParams = input({ id: itemId, hrId: objectId });
export const updateHumanReviewBody = input({
  expected_version: expectedVersion,
  text: text(TEXT_LIMITS.step).optional(),
  must_pass_before_release: z.boolean().optional(),
  must_pass_reason: text(TEXT_LIMITS.step).optional(),
}).superRefine((value, ctx) => {
  if ((value.text === undefined) === (value.must_pass_before_release === undefined))
    ctx.addIssue({
      code: 'custom',
      path: ['text'],
      message: 'Change the text or the Must pass mark.',
    });
  if (value.must_pass_before_release === true && !value.must_pass_reason)
    ctx.addIssue({
      code: 'custom',
      path: ['must_pass_reason'],
      message: 'Give a reason for Must pass before release.',
    });
  if (value.must_pass_before_release !== true && value.must_pass_reason !== undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['must_pass_reason'],
      message: 'Only a Must pass mark takes a reason.',
    });
});
export const removeHumanReviewBody = input({ expected_version: expectedVersion.optional() });
export const humanReviewResponse = ownerMutationOutput({ hr_item: humanReviewItemSchema });

export const steerRoutes = {
  'items.answer': route({
    method: 'POST',
    path: '/api/items/:id/answer',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: answerBody,
    response: json(answerResponse),
    undoable: true,
  }),
  'questions.dismiss': route({
    method: 'POST',
    path: '/api/questions/:id/dismiss',
    group: 'steer',
    params: dismissQuestionParams,
    query: noInput,
    body: dismissQuestionBody,
    response: json(dismissQuestionResponse),
    undoable: true,
  }),
  'items.split': route({
    method: 'POST',
    path: '/api/items/:id/split',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: splitItemBody,
    response: json(splitItemResponse),
    undoable: true,
  }),
  'items.addNote': route({
    method: 'POST',
    path: '/api/items/:id/notes',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: noteBody,
    response: json(noteResponse),
    undoable: true,
  }),
  'items.release': route({
    method: 'POST',
    path: '/api/items/:id/release',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: leadActionBody,
    response: json(leadActionResponse),
    undoable: true,
  }),
  /** Owner handoff of a live Epic producer; the Epic stays In progress. */
  'items.handoffEpic': route({
    method: 'POST',
    path: '/api/items/:id/handoff-epic',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: leadActionBody,
    response: json(leadActionResponse),
    undoable: false,
  }),
  'items.returnToReady': route({
    method: 'POST',
    path: '/api/items/:id/return-to-ready',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: leadActionBody,
    response: json(leadActionResponse),
    undoable: true,
  }),
  /** Decision 62: settle an idle ticket from its problem (undoable). */
  'items.settleIdle': route({
    method: 'POST',
    path: '/api/items/:id/idle',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: settleIdleBody,
    response: json(settleIdleResponse),
    undoable: true,
  }),
  /** DKT-60 FR-306: acknowledge a self-readied mid-flight ticket (undoable). */
  'items.acknowledgeSelfReady': route({
    method: 'POST',
    path: '/api/items/:id/self-ready/acknowledge',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: acknowledgeSelfReadyBody,
    response: json(acknowledgeSelfReadyResponse),
    undoable: true,
  }),
  'steps.add': route({
    method: 'POST',
    path: '/api/items/:id/work',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: addStepBody,
    response: json(addStepResponse),
    undoable: true,
  }),
  /** The step dialog: one step in full, with its history and the project's Jira site (decision 33; B34). */
  'steps.get': route({
    method: 'GET',
    path: '/api/items/:id/work/:stepId',
    group: 'steer',
    params: stepParams,
    query: noInput,
    body: null,
    response: json(stepResponse),
  }),
  /** The owner's own undone steps only (BUILD_SPEC §5.5). */
  'steps.remove': route({
    method: 'DELETE',
    path: '/api/items/:id/work/:stepId',
    group: 'steer',
    params: stepParams,
    query: noInput,
    body: noInput,
    response: json(removed),
    undoable: true,
  }),
  /** Edit a step's details from the step dialog, any step on the current plan (decision 33). */
  'steps.details': route({
    method: 'PATCH',
    path: '/api/items/:id/work/:stepId/details',
    group: 'steer',
    params: stepParams,
    query: noInput,
    body: stepDetailsBody,
    response: json(stepDetailsResponse),
    undoable: true,
  }),
  'checks.add': route({
    method: 'POST',
    path: '/api/items/:id/checks',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: addCheckBody,
    response: json(addCheckResponse),
    undoable: true,
  }),
  /** The owner's own checks while still todo (BUILD_SPEC §5.5). */
  'checks.remove': route({
    method: 'DELETE',
    path: '/api/items/:id/checks/:checkId',
    group: 'steer',
    params: checkParams,
    query: noInput,
    body: noInput,
    response: json(removed),
    undoable: true,
  }),
  'humanReview.add': route({
    method: 'POST',
    path: '/api/items/:id/human-review',
    group: 'steer',
    params: itemParams,
    query: noInput,
    body: addHumanReviewBody,
    response: json(humanReviewResponse),
    undoable: true,
  }),
  'humanReview.update': route({
    method: 'PATCH',
    path: '/api/items/:id/human-review/:hrId',
    group: 'steer',
    params: humanReviewParams,
    query: noInput,
    body: updateHumanReviewBody,
    response: json(humanReviewResponse),
    undoable: true,
  }),
  'humanReview.remove': route({
    method: 'DELETE',
    path: '/api/items/:id/human-review/:hrId',
    group: 'steer',
    params: humanReviewParams,
    query: noInput,
    body: removeHumanReviewBody,
    response: json(removed),
    undoable: true,
  }),
} as const;
