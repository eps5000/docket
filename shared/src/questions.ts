/**
 * Several questions, answered one at a time (DKT-306): what the server, the
 * agent contract and the owner's window call things, and the owner's routes.
 *
 * DKT-646 fixes these names; later tickets fill the answers. Nothing here is
 * in a reply yet: every field added to an existing response is optional, and
 * the routes answer "not available" until their ticket lands.
 * Shared contract file (tasks.md, Slice rules).
 */
import { z } from 'zod';
import { QUESTION_REACHES, QUESTION_STATES, STATUSES } from './enums.js';
import {
  expectedVersion,
  input,
  jsonResponse,
  noInput,
  ownerMutationOutput,
} from './api/common.js';
import { json, route } from './api/route.js';
import { planningDocumentLinkSchema } from './api/types.js';
import { itemId, objectId, text } from './mcp/common.js';
import { grantProposalFields } from './mcp/grant-proposal.js';
import { QUESTION_FORM, TEXT_LIMITS } from './mcp/limits.js';
import { questionChoiceSchema, questionFormSchema } from './mcp/question-form.js';

// ---- Words ----

/** How far an answer applies. Null in storage means an older question: "Reach not recorded". */
export { QUESTION_REACHES, QUESTION_STATES } from './enums.js';
export type QuestionReach = (typeof QUESTION_REACHES)[number];
export const questionReachSchema = z.enum(QUESTION_REACHES);

/** A reach of a project or wider sets a standing rule; there is no separate flag. */
export const RULE_REACHES = ['project', 'all'] as const satisfies readonly QuestionReach[];
export const isRuleReach = (reach: QuestionReach | null): boolean =>
  (RULE_REACHES as readonly (QuestionReach | null)[]).includes(reach);

/**
 * The name of the owner's built-in answer. Only a label: an agent's option can
 * have the same name, so nothing goes by it. The answer itself is `none: true`.
 */
export const NONE_OF_THESE = 'None of these';

/** What `waits_for` holds while a question waits and no ticket exists yet (planning only). */
export const WAITS_FOR_LATER = 'later';

export type QuestionState = (typeof QUESTION_STATES)[number];
export const questionStateSchema = z.enum(QUESTION_STATES);

/** Why a question that could wait is needed now. */
export const QUESTION_NEEDED_REASONS = [
  /** Its ticket is being built already. */
  'ticket_started',
  /** Everything still open before its ticket is being built. */
  'ticket_next',
  /** Nothing is before its ticket, and the epic is Ready or further. */
  'ticket_unblocked',
  'ticket_canceled',
  'ticket_done',
  /** Its ticket is in another epic now, or gone. */
  'ticket_left_epic',
  /** It waited for "later", and planning is over. */
  'no_ticket',
] as const;
export type QuestionNeededReason = (typeof QUESTION_NEEDED_REASONS)[number];
export const questionNeededReasonSchema = z.enum(QUESTION_NEEDED_REASONS);

/** What a question is, from its reach and its form. */
export const QUESTION_KINDS = [
  'plain',
  'rule',
  'permission',
  'outcomes',
  'approval',
  'scope',
  'known_gaps',
] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const questionKindSchema = z.enum(QUESTION_KINDS);

// ---- One question, as the owner's window shows it ----

export const questionDiscussionSchema = z.object({
  started_at: z.string(),
  /** What the owner wrote; null when they wrote nothing. */
  text: z.string().nullable(),
  /**
   * DKT-608: the epic's lead works in the epic's Docket chat, so the talk is there.
   * False for a ticket without an epic or a lead outside Docket's chat: the agent
   * reads the words with the question. Absent from an older server.
   */
  chat: z.boolean().optional(),
});
export type QuestionDiscussion = z.infer<typeof questionDiscussionSchema>;

/** The ticket a question waits for; `item_id` null is "later": no ticket exists yet. */
export const questionWaitSchema = z.object({
  item_id: z.string().nullable(),
  title: z.string().nullable(),
});

export const questionRuleSchema = z.object({
  /** The rule in one sentence. */
  text: z.string(),
  /** The open epics it affects (DKT-653). */
  affected: z.array(
    z.object({
      item_id: z.string(),
      title: z.string(),
      project: z.string(),
      status: z.enum(STATUSES),
    }),
  ),
  /** The decision, or the rule question that is still open, that it replaces. */
  replaces: z
    .object({ kind: z.enum(['decision', 'question']), id: z.string(), text: z.string() })
    .nullable(),
});

export const savedAnswerSchema = z.object({
  /**
   * Readable by itself: a picked choice reads "Chose: <label>", and "None of
   * these" reads "None of the offered options was chosen."
   */
  text: z.string(),
  /** The picked choice; null for a free text and for "None of these". */
  choice: questionChoiceSchema.nullable(),
  /** The owner answered with the built-in "None of these", not with an option. */
  none: z.boolean(),
  /**
   * What the owner wrote with it: the note of a choice, or the text of "None of
   * these" (DKT-668), so changing the answer starts from it. Null for neither.
   */
  note: z.string().nullable().optional(),
  /** How far the answer applies; smaller than the question's reach after "Only this epic". */
  reach: questionReachSchema.nullable(),
  answered_at: z.string(),
  /** An agent has it, so a change is told to the agent. */
  given: z.boolean(),
});
export type SavedAnswer = z.infer<typeof savedAnswerSchema>;

export const questionEntryItemSchema = z.object({
  id: z.string(),
  /** Send this back with an answer, a change, an undo, *Answer later* or *Let's discuss*. */
  version: z.number().int(),
  /** The ticket or epic that asked. */
  item_id: z.string(),
  item_title: z.string(),
  kind: questionKindSchema,
  state: questionStateSchema,
  /** Only on a question that waited and is needed now. */
  needed_reason: questionNeededReasonSchema.nullable(),
  text: z.string(),
  form: questionFormSchema.nullable(),
  documents: z.array(planningDocumentLinkSchema).optional(),
  asked_by: z.string(),
  asked_at: z.string(),
  /** The agent that asked has ended: the next agent on the item gets the answer. */
  asker_gone: z.boolean(),
  /** Null: "Reach not recorded". */
  reach: questionReachSchema.nullable(),
  rule: questionRuleSchema.nullable(),
  waits_for: questionWaitSchema.nullable(),
  discussion: questionDiscussionSchema.nullable(),
  /** What was agreed in the talk before it was asked again. */
  agreed: z.array(z.string()),
  /** The question this one replaced. */
  replaces: z.string().nullable(),
  answer: savedAnswerSchema.nullable(),
  /** Why it is no longer asked, and the question that replaced it, if any. */
  closed: z
    .object({
      at: z.string(),
      by: z.string(),
      reason: z.string(),
      replaced_by: z.string().nullable(),
    })
    .nullable(),
  can: z.object({
    /** Saving an answer, or changing the saved one, is possible. */
    answer: z.boolean(),
    /** Why not; null when it is. */
    answer_refusal: z.string().nullable(),
    /** *Only this epic* is offered. */
    only_epic: z.boolean(),
    /** *Take the recommendation* includes it. */
    recommendation: z.boolean(),
    /** *Answer later* is offered: an open question needed now, of a kind that can wait (DKT-655). */
    later: z.boolean(),
    /** Why it can't be put off now: no ticket is left to wait for. Null when it can; absent from an older server. */
    later_refusal: z.string().nullable().optional(),
    discuss: z.boolean(),
  }),
});
export type QuestionEntryItem = z.infer<typeof questionEntryItemSchema>;

// ---- The set one window shows: an epic with its tickets, or a ticket without an epic ----

export const questionSetSchema = z.object({
  item_id: z.string(),
  title: z.string(),
  project: z.string(),
  /** Needed now first, then those that can wait, in the order they were asked. */
  questions: z.array(questionEntryItemSchema),
  /** The tickets *Answer later* offers: in this epic, not started and not next yet (DKT-655). */
  tickets: z.array(z.object({ item_id: z.string(), title: z.string() })),
  /** What Docket can do for this set. The window never knows the switch. */
  can: z.object({ several: z.boolean(), later: z.boolean(), discuss: z.boolean() }),
  /** Saved answers the agent doesn't have yet, and when they go by themselves. */
  unsent: z.number().int(),
  next_ready_at: z.string().nullable(),
});
export type QuestionSet = z.infer<typeof questionSetSchema>;

// ---- One entry per epic: Needs you, the headers, the counts and the chat card ----

const questionLine = {
  id: z.string(),
  item_id: z.string(),
  text: z.string(),
  asked_by: z.string(),
  asked_at: z.string(),
};
export const questionGroupSchema = z.object({
  /** The epic, or the ticket without one. */
  item_id: z.string(),
  title: z.string(),
  project: z.string(),
  /** DKT-608: the entry is an epic's, so it has a chat tab. Absent from an older server. */
  epic: z.boolean().optional(),
  /** Each of these counts as one. */
  needed: z.array(
    z.object({
      ...questionLine,
      kind: questionKindSchema,
      reach: questionReachSchema.nullable(),
      needed_reason: questionNeededReasonSchema.nullable(),
      /** The ticket it could wait for, when it waited and is needed now (DKT-655); absent from an older server. */
      waits_for: questionWaitSchema.nullable().optional(),
    }),
  ),
  /** Listed apart and not counted. */
  waiting: z.array(z.object({ ...questionLine, waits_for: questionWaitSchema })),
  /** Questions and reviews being discussed: listed apart and not counted. */
  discussion: z.array(
    z.object({
      kind: z.enum(['question', 'packet']),
      id: z.string(),
      item_id: z.string(),
      text: z.string(),
      started_at: z.string(),
    }),
  ),
  /** Saved answers the agent doesn't have yet: *Send these now*. */
  unsent: z.number().int(),
});
export type QuestionGroup = z.infer<typeof questionGroupSchema>;

/** The answers of a ticket or epic, each with *Change*. */
export const itemAnswerSchema = z.object({
  question_id: z.string(),
  item_id: z.string(),
  question: z.string(),
  version: z.number().int(),
  answer: savedAnswerSchema,
  can_change: z.boolean(),
});
export type ItemAnswer = z.infer<typeof itemAnswerSchema>;

export const itemQuestionsSchema = z.object({
  group: questionGroupSchema.nullable(),
  answers: z.array(itemAnswerSchema),
});

/** What a decision that came from an answer adds to the owner's decision reads. */
export const decisionSourceFields = {
  question: z.object({ id: z.string(), item_id: z.string(), can_change: z.boolean() }).optional(),
  /** It applies to every project. */
  all_projects: z.boolean().optional(),
};

/** One line of a chat card with several questions. */
export const chatCardQuestionSchema = z.object({
  id: z.string(),
  text: z.string(),
  state: questionStateSchema,
  answer: z.string().nullable(),
});

// ---- Owner routes (server/src/api/routes/questions.ts) ----

const questionParams = input({ id: objectId });
const setParams = input({ id: itemId });
/** Every save replies with the new set, so the window never guesses. */
const savedSet = ownerMutationOutput({ set: questionSetSchema });

/** `open`: also show this question, when it is answered or closed. */
export const questionSetQuery = input({ open: objectId.optional() });
export const questionSetResponse = jsonResponse({ set: questionSetSchema });

/** One of: a choice, "None of these" (with an optional text), or a text (a question without choices). */
export const saveAnswerBody = input({
  expected_version: expectedVersion,
  option: text(QUESTION_FORM.label).optional(),
  none: z.literal(true).optional(),
  text: text(TEXT_LIMITS.question).optional(),
  note: text(QUESTION_FORM.note).optional(),
  /** *Only this epic*, on a rule. */
  reach: z.literal('epic').optional(),
  /** Only with the approving choice of a permission question. */
  grant: grantProposalFields.optional(),
}).superRefine((value, ctx) => {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message });
  if (value.option !== undefined && value.none) issue('none', 'Pass option or none, not both.');
  if (value.option !== undefined && value.text !== undefined)
    issue('text', 'Use note with a picked option.');
  if (value.option === undefined && !value.none && value.text === undefined)
    issue('option', 'Pass option, none or text.');
  if (value.option === undefined && value.note !== undefined)
    issue('note', 'A note goes with a picked option. Use text.');
});
export type SaveAnswerInput = z.infer<typeof saveAnswerBody>;

export const undoAnswerBody = input({ expected_version: expectedVersion });

/**
 * *Take the recommendation* (DKT-652): the plain questions the owner was shown,
 * each with the version read. Docket answers exactly these, or none of them.
 */
export const RECOMMEND_MAX = 50;
export const recommendBody = input({
  questions: z
    .array(z.object({ id: objectId, expected_version: expectedVersion }))
    .min(2)
    .max(RECOMMEND_MAX),
}).superRefine((value, ctx) => {
  if (new Set(value.questions.map((q) => q.id)).size !== value.questions.length)
    ctx.addIssue({ code: 'custom', path: ['questions'], message: 'Name each question once.' });
});
export type RecommendInput = z.infer<typeof recommendBody>;
export const answerLaterBody = input({ expected_version: expectedVersion, ticket_id: itemId });

/** What can be discussed. A review page and a question send the same request. */
export const discussRequestSchema = z.strictObject({
  kind: z.enum(['question', 'packet']),
  id: objectId,
});
export type DiscussRequest = z.infer<typeof discussRequestSchema>;
export const discussBody = input({
  request: discussRequestSchema,
  expected_version: expectedVersion,
  text: text(TEXT_LIMITS.question).optional(),
});

export const questionRoutes = {
  'questions.set': route({
    method: 'GET',
    path: '/api/items/:id/questions',
    group: 'steer',
    params: setParams,
    query: questionSetQuery,
    body: null,
    response: json(questionSetResponse),
  }),
  /** The first answer, or a change of the saved one. */
  'questions.answer': route({
    method: 'POST',
    path: '/api/questions/:id/answer',
    group: 'steer',
    params: questionParams,
    query: noInput,
    body: saveAnswerBody,
    response: json(savedSet),
  }),
  'questions.undo': route({
    method: 'POST',
    path: '/api/questions/:id/undo',
    group: 'steer',
    params: questionParams,
    query: noInput,
    body: undoAnswerBody,
    response: json(savedSet),
  }),
  /** Give the agent every saved answer of this epic or ticket now. */
  'questions.sendNow': route({
    method: 'POST',
    path: '/api/items/:id/questions/send',
    group: 'steer',
    params: setParams,
    query: noInput,
    body: noInput,
    response: json(savedSet),
  }),
  /** *Take the recommendation*: the recommended choice of each named plain question (DKT-652). */
  'questions.recommend': route({
    method: 'POST',
    path: '/api/items/:id/questions/recommend',
    group: 'steer',
    params: setParams,
    query: noInput,
    body: recommendBody,
    response: json(savedSet),
  }),
  'questions.later': route({
    method: 'POST',
    path: '/api/questions/:id/later',
    group: 'steer',
    params: questionParams,
    query: noInput,
    body: answerLaterBody,
    response: json(savedSet),
  }),
  'questions.discuss': route({
    method: 'POST',
    path: '/api/questions/discuss',
    group: 'steer',
    params: noInput,
    query: noInput,
    body: discussBody,
    response: json(savedSet),
  }),
} as const;
