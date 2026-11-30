/**
 * The epic's record of how it went (DKT-60 slice 4; FR-401–FR-405, FR-409;
 * DKT-57 feedback-loop.md v3; MCP_SPEC §5.18; BUILD_SPEC §5.49).
 *
 * - **Mid-flight reason:** every ticket added to an epic after it started
 *   says why (`update_item { midflight_reason, midflight_note }`). The Release
 *   gate `midflight_unclassified` holds the Release until each has one.
 * - **Postmortem:** one structured record per epic, written by the producer in
 *   the Release run (`update_item { id: <epic>, postmortem }`): up to 5
 *   lessons and an answer for every `planning_miss` ticket. The Release gate
 *   `postmortem_incomplete` holds the Release until it is set and complete.
 *
 * Every list agents choose from carries "use when" and "don't use when"
 * (fix 16), so the skills, the server's refusals and the epic page say the
 * same thing. The lists are fixed and stored as text, so a later trend
 * advisor can group by them without a migration. Shared contract file: the
 * contract (DKT-73) landed first; DKT-88 and DKT-89 add the behaviour.
 */
import { z } from 'zod';
import { itemId, objectId, text } from './mcp/common.js';

export const POSTMORTEM_LIMITS = {
  /** One sentence naming the plan item, gap or decision a mid-flight reason rests on. */
  midflight_note: 500,
  /** An epic keeps at most this many lessons. */
  lessons_max: 5,
  /** A lesson: one or two sentences. */
  lesson_text: 400,
  tags_max: 3,
  /** Ticket keys (or decision IDs) a lesson rests on. */
  evidence_max: 20,
  /** One sentence on why a planning miss needs no lesson. */
  answer_reason: 300,
  /** Planning-miss answers in one postmortem. */
  answers_max: 100,
} as const;

/** One choice in a fixed list, with when to pick it and when not to. */
export interface ListGuidance {
  use: string;
  dont: string;
}

// ---- Mid-flight reasons (FR-401) ----

export const MIDFLIGHT_REASONS = [
  'known_gap',
  'new_scope',
  'external',
  'planning_miss',
  'defect',
] as const;
export type MidflightReason = (typeof MIDFLIGHT_REASONS)[number];

export const MIDFLIGHT_REASON_GUIDANCE: Record<
  MidflightReason,
  ListGuidance & { planning_miss: boolean }
> = {
  known_gap: {
    use: "The epic's record named this gap before the ticket was created: an owner-approved known gap, a deferred decision, a planned split or a later-ticket note. The note cites that record.",
    dont: "You can't point to the earlier record (then it was found, not planned: planning_miss), or the ticket goes beyond the planned item.",
    planning_miss: false,
  },
  new_scope: {
    use: "The owner added an outcome outside the epic's agreed outcome and boundary, and the record shows the owner's decision (an answer, a decision, or the owner creating the ticket).",
    dont: 'An agent decided the work was needed, or the work is needed to meet the existing outcome (planning_miss or known_gap).',
    planning_miss: false,
  },
  external: {
    use: "Something outside this epic and its planning inputs changed after planning: a dependency's release or breakage, an environment or service change, another epic's change, or a new owner decision on other work. The note names the change and when.",
    dont: "The fact was already true and findable at planning (planning_miss), or the problem is in this epic's own code (defect), tests or tooling.",
    planning_miss: false,
  },
  planning_miss: {
    use: "Planning should have found it and didn't: a missing requirement or state, an unowned seam, a slice that was two, a missed dependency, a fact findable at planning time, or a coverage-gap Bug.",
    dont: 'The record shows it was planned (known_gap), the owner added it (new_scope), the cause came after planning (external), or the plan was right and the build was wrong (defect).',
    planning_miss: true,
  },
  defect: {
    use: "A Bug in work this epic delivered, where the ticket's acceptance criteria were right and the code doesn't meet them.",
    dont: "The criteria were wrong or missing (planning_miss), the bug is in another epic's code, or an outside change caused it (external).",
    planning_miss: false,
  },
};

/**
 * When two reasons seem to fit, apply these tests in order and take the first
 * that holds; a test whose evidence is missing or unclear doesn't hold, so
 * doubt ends at `planning_miss`, the reason that gets looked at.
 */
export const MIDFLIGHT_TIE_BREAK: readonly { test: string; reason: MidflightReason }[] = [
  { test: 'Is there an owner decision adding it?', reason: 'new_scope' },
  { test: 'Does an earlier record name it?', reason: 'known_gap' },
  { test: 'Did the cause arrive after planning, from outside the epic?', reason: 'external' },
  { test: 'Were the acceptance criteria right?', reason: 'defect' },
  { test: 'Otherwise.', reason: 'planning_miss' },
];

/** A `coverage-gap` Bug's reason until the producer confirms another (FR-401). */
export const COVERAGE_GAP_LABEL = 'coverage-gap';
export const COVERAGE_GAP_DEFAULT_REASON: MidflightReason = 'planning_miss';

// ---- Lessons (FR-403) ----

/** Where a problem started: the earliest step that could reasonably have caught it. */
export const LESSON_CAUSE_STEPS = [
  'spec',
  'clarify',
  'plan',
  'breakdown',
  'readiness_check',
  'implementation',
  'review',
  'release',
  'coordination',
  'other',
] as const;
export type LessonCauseStep = (typeof LESSON_CAUSE_STEPS)[number];

export const LESSON_CAUSE_STEP_GUIDANCE: Record<LessonCauseStep, ListGuidance> = {
  spec: {
    use: 'The requirement, state or user outcome was missing or wrong in the spec.',
    dont: 'The spec was right but a question about it went unasked (clarify).',
  },
  clarify: {
    use: 'An ambiguity a clarify scan should have raised was never asked, or was answered with an assumption.',
    dont: "The owner's answer later changed: that's a new decision, not a clarify miss.",
  },
  plan: {
    use: 'The plan missed a seam, data change, contract, dependency or file in the ownership map.',
    dont: 'The plan was right but tickets were cut badly (breakdown).',
  },
  breakdown: {
    use: 'Tickets were wrongly sized or sliced, two tickets owned one file, or links were missing or false.',
    dont: 'The underlying plan was missing the item (plan).',
  },
  readiness_check: {
    use: 'The gap was visible in the records at Ready and the check passed it.',
    dont: "The records didn't show it: it belongs to the step that should have put it there.",
  },
  implementation: {
    use: 'The criteria were right and the build missed them.',
    dont: 'The criteria were unclear or wrong (an earlier step).',
  },
  review: {
    use: "A reviewer or verifier passed work that didn't meet its criteria.",
    dont: "The criteria didn't cover the problem (an earlier step).",
  },
  release: {
    use: 'Integration, deploy or the integrated journey check missed it.',
    dont: "An individual ticket's own check should have caught it (implementation or review).",
  },
  coordination: {
    use: 'Dispatch, waits, ownership hand-offs or shared resources caused it (a stale claim, a missed wake, a collision).',
    dont: 'The collision came from an ownership map error (plan or breakdown).',
  },
  other: {
    use: 'None of the above fits once their "don\'t use" tests are applied; the lesson text says why.',
    dont: 'As a shortcut: other without that sentence is refused.',
  },
};

/** Up to 3 per lesson, only where the lesson text shows the tag applies. */
export const LESSON_TAGS = [
  'scope',
  'seams',
  'sizing',
  'dependencies',
  'evidence',
  'parking',
  'roles',
  'tooling',
  'environment',
] as const;
export type LessonTag = (typeof LESSON_TAGS)[number];

export const LESSON_TAG_GUIDANCE: Record<LessonTag, ListGuidance> = {
  scope: {
    use: "The lesson is about what the epic should or shouldn't include: outcome, boundary, scope added or dropped.",
    dont: 'The scope was right and only its tickets were cut badly (sizing or seams).',
  },
  seams: {
    use: 'Two pieces of work met at a shared file, contract, table or part that nobody owned or ordered.',
    dont: 'The work was simply larger than planned (sizing).',
  },
  sizing: {
    use: 'A ticket or slice was too big, too small, or turned out to be two.',
    dont: 'The size was right but a shared part collided (seams).',
  },
  dependencies: {
    use: 'An order between tickets, epics or outside systems was missing, wrong or held work up.',
    dont: 'The dependency was on a person or a wait for the owner (parking or roles).',
  },
  evidence: {
    use: 'Proof of done was missing, unclear, in the wrong place or too long.',
    dont: 'The work itself was wrong (the cause step says where).',
  },
  parking: {
    use: 'Runs waited, parked, or lost their claim, and that cost time.',
    dont: 'The wait was a missing dependency link (dependencies).',
  },
  roles: {
    use: 'Who did what went wrong: a producer implementing, an author checking its own work, an owner step done by an agent.',
    dont: 'The role was right and the tool or environment failed (tooling or environment).',
  },
  tooling: {
    use: 'Docket, CI, scripts or other tools this project runs behaved badly or lacked something.',
    dont: 'The machine, network or an outside service failed (environment).',
  },
  environment: {
    use: 'The host, network, a deploy target or an outside service failed or changed.',
    dont: 'A tool the project owns misbehaved (tooling).',
  },
};

/** What a lesson changes: `note` is kept on the postmortem; `project` became a proposal. */
export const LESSON_ROUTES = ['note', 'project'] as const;
export type LessonRoute = (typeof LESSON_ROUTES)[number];

export const LESSON_ROUTE_GUIDANCE: Record<LessonRoute, ListGuidance> = {
  note: {
    use: 'Worth remembering; no rule changes.',
    dont: 'The lesson changes how this project works: route it to project with its proposal.',
  },
  project: {
    use: 'It changes how this project works: a propose_agent_file_change (Workflow notes, a skill override, the AGENTS block) or a constitution amendment ticket, whose ID is proposal_id.',
    dont: 'No rule changes, or the change belongs to another project or to Docket itself.',
  },
};

// ---- update_item postmortem (FR-403): what the producer sends ----

/** One lesson as the producer writes it. The service checks `other` and `project` (FR-403). */
export const postmortemLessonInputSchema = z.strictObject({
  text: text(POSTMORTEM_LIMITS.lesson_text),
  cause_step: z.enum(LESSON_CAUSE_STEPS),
  tags: z.array(z.enum(LESSON_TAGS)).max(POSTMORTEM_LIMITS.tags_max).optional(),
  /** Ticket keys it rests on; an earlier epic's key marks it recurring. */
  evidence: z.array(itemId).max(POSTMORTEM_LIMITS.evidence_max).optional(),
  route: z.enum(LESSON_ROUTES),
  /** Required for `project`: the proposal (`agp_…`) or constitution amendment ticket. */
  proposal_id: z.union([objectId, itemId]).optional(),
});
export type PostmortemLessonInput = z.infer<typeof postmortemLessonInputSchema>;

/**
 * A `planning_miss` ticket's answer: the lesson (1-based position in
 * `lessons`) that covers it, or one sentence on why no lesson is needed.
 */
export const planningMissAnswerSchema = z.strictObject({
  item: itemId,
  lesson: z.number().int().min(1).max(POSTMORTEM_LIMITS.lessons_max).optional(),
  reason: text(POSTMORTEM_LIMITS.answer_reason).optional(),
});
export type PlanningMissAnswer = z.infer<typeof planningMissAnswerSchema>;

/**
 * The producer's postmortem. The mid-flight summary, coverage-gap count and
 * other signals are filled in by Docket from the epic's record, never typed.
 * An epic with nothing to report sends `{}` (FR-404).
 */
export const epicPostmortemInputSchema = z.strictObject({
  lessons: z.array(postmortemLessonInputSchema).max(POSTMORTEM_LIMITS.lessons_max).optional(),
  answers: z.array(planningMissAnswerSchema).max(POSTMORTEM_LIMITS.answers_max).optional(),
});
export type EpicPostmortemInput = z.infer<typeof epicPostmortemInputSchema>;

// ---- The stored postmortem, as get_context and the epic page show it (FR-405) ----

export const postmortemLessonSchema = z.object({
  id: z.string(),
  text: z.string(),
  cause_step: z.enum(LESSON_CAUSE_STEPS),
  tags: z.array(z.enum(LESSON_TAGS)),
  evidence: z.array(z.string()),
  route: z.enum(LESSON_ROUTES),
  proposal_id: z.string().nullable(),
  /** The proposal's state (`pending`, `approved`, `declined`…); null for a note. */
  proposal_state: z.string().nullable(),
  /** An earlier epic's lesson is in its evidence. */
  recurring: z.boolean(),
  /** DKT-89: the earlier epics (with lessons) its evidence names. */
  recurring_in: z.array(z.string()).optional(),
  /** DKT-89: what the proposal changes (`workflow`, `skill:<name>`, `agents_block`), or `ticket`. */
  proposal_target: z.string().nullable().optional(),
});
export type PostmortemLesson = z.infer<typeof postmortemLessonSchema>;

export const epicPostmortemSchema = z.object({
  epic: z.string(),
  /** Mid-flight tickets by reason, from the record; `none` counts tickets with no reason yet. */
  midflight: z.record(z.string(), z.number().int()),
  coverage_gaps: z.number().int(),
  /** Counts Docket records: refusals by code, partial exits, readiness re-runs, parked hours, send-backs. */
  signals: z.record(z.string(), z.number()),
  lessons: z.array(postmortemLessonSchema),
  answers: z.array(
    z.object({
      item: z.string(),
      lesson: z.number().int().nullable(),
      reason: z.string().nullable(),
    }),
  ),
  /** DKT-89: the `planning_miss` tickets with their notes, from the record. */
  planning_misses: z.array(z.object({ item: z.string(), note: z.string() })).optional(),
  /** DKT-89: planning misses with no lesson naming them and no answer: what holds the Release. */
  unanswered: z.array(z.string()).optional(),
  set_by: z.string(),
  set_at: z.string(),
});
export type EpicPostmortem = z.infer<typeof epicPostmortemSchema>;

/** FR-403: the refusal when a postmortem holds more than five lessons. */
export const LESSONS_MAX_MESSAGE = 'An epic keeps at most 5 lessons; merge or drop one.';
