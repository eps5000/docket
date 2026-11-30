/**
 * Onboarding (MCP_SPEC §5.11; owner decision 31; BUILD_SPEC §5.20):
 * `onboard_project` (create or adopt a project, start an onboarding session,
 * return the guide) and `finish_onboarding` (hand the session to the owner
 * for review), and the arguments of the `onboard` prompt. Shared contract
 * file (tasks.md, Slice rules).
 *
 * B29 resolutions (listed in the B29 PR): `key` follows the project-key rule
 * (2–5 uppercase letters); `name` is 1–100 characters, trimmed, and required
 * only when the key is free (the service checks it: `validation`); `color`
 * is `#rrggbb`; the summary is 1–4,000 characters and up to 20 questions of
 * 1–500. Both tools are mutating and not retry-safe.
 */
import { z } from 'zod';
import { WORKFLOW_MODES } from '../enums.js';
import { mutationInput, mutationOutput, objectId, projectKey, text } from './common.js';
import { COLOR_RE, LIMITS } from './limits.js';

// ---- Building blocks ----

/** A project's name (B29: 1–100 characters, trimmed). */
export const projectName = text(LIMITS.project_name);

/** A project colour: `#rrggbb`. */
export const projectColor = z
  .string()
  .trim()
  .regex(COLOR_RE, { error: 'Expected a colour like #3b5bdb.' });

/** How many changes an onboarding session made (MCP_SPEC §5.11; the review card's counts). */
export const onboardingChangesSchema = z.object({
  created: z.number().int(),
  enriched: z.number().int(),
  documents: z.number().int(),
  decisions: z.number().int(),
  proposals: z.number().int(),
});
export type OnboardingChanges = z.infer<typeof onboardingChangesSchema>;

/**
 * DKT-60 FR-203: the workflow kit the agent reports at `finish_onboarding`.
 * `mode` is `fresh` or `existing` (any workflow material means existing);
 * `signals` are what decided it, each with its repo path, so the review card
 * can link them; `constitution_path` is where the starter constitution will
 * be seeded (`docs/CONSTITUTION.md` unless the repo has a more obvious home);
 * `inputs` (existing mode) is the inventory the reconciliation reads, each
 * with the version or commit it was read at.
 */
export const onboardingKitInputSchema = z.strictObject({
  mode: z.enum(WORKFLOW_MODES),
  signals: z
    .array(z.strictObject({ kind: text(LIMITS.kit_kind), path: text(LIMITS.kit_path) }))
    .max(LIMITS.kit_signals_max),
  constitution_path: text(LIMITS.kit_path),
  inputs: z
    .array(
      z.strictObject({
        path: text(LIMITS.kit_path),
        kind: text(LIMITS.kit_kind),
        version: text(LIMITS.kit_kind).optional(),
      }),
    )
    .max(LIMITS.kit_inputs_max)
    .optional(),
});
export type OnboardingKitInput = z.infer<typeof onboardingKitInputSchema>;

/**
 * DKT-60 FR-203: what `onboard_project` reports about the kit: the current
 * default versions (the bundled templates' labels), the project's Workflow
 * notes version (0 when it has none) and the agent files it has its own
 * copies of. Optional until DKT-77 fills it.
 */
export const onboardingKitSchema = z.object({
  defaults: z.object({
    /** "Docket default 1.0" */
    workflow: z.string(),
    /** "starter 1.0.0" */
    constitution: z.string(),
    /** "paragraph 1.0" */
    agents_paragraph: z.string(),
  }),
  notes_version: z.number().int(),
  /** Agent file keys the project has its own copy of (`skill:docket-worker`, `agents_block`…). */
  project_copies: z.array(z.string()),
});
export type OnboardingKit = z.infer<typeof onboardingKitSchema>;

// ---- onboard_project ----

export const onboardProjectInput = mutationInput({
  /** The project's key. Free: the project is created. Taken: the project is adopted. */
  key: projectKey,
  /** Required when the key is free; ignored when adopting. */
  name: projectName.optional(),
  color: projectColor.optional(),
});

export const onboardProjectOutput = mutationOutput({
  project: z.object({
    key: z.string(),
    name: z.string(),
    /** True when this call created the project; false when it adopted an existing one. */
    created: z.boolean(),
  }),
  /** Pass it to finish_onboarding. The same client calling again while it is in progress gets it back. */
  session_id: z.string(),
  /** The onboarding guide in effect for the project, with the key filled in. */
  guide: z.string(),
  /** What the project already holds, so the agent reconciles before creating. */
  existing: z.object({
    items: z.number().int(),
    jira_items: z.number().int(),
    documents: z.number().int(),
  }),
  /** DKT-60 FR-203: the kit to fill in. Optional until DKT-77 fills it. */
  kit: onboardingKitSchema.optional(),
});
export type OnboardProjectResult = z.infer<typeof onboardProjectOutput>;

// ---- finish_onboarding ----

export const finishOnboardingInput = mutationInput({
  session_id: objectId,
  summary: text(LIMITS.onboarding_summary),
  questions: z
    .array(text(LIMITS.onboarding_question))
    .max(LIMITS.onboarding_questions_max)
    .optional(),
  /**
   * DKT-60 FR-203: the mode, its signals, the constitution path and
   * (existing) the inputs. Lean in the tool list, with only `mode` shown: the
   * service validates the rest against `onboardingKitInputSchema`, and the
   * onboarding guide shows the shape.
   */
  kit: z.looseObject({ mode: z.enum(WORKFLOW_MODES) }).optional(),
});

export const finishOnboardingOutput = mutationOutput({
  session_id: z.string(),
  state: z.literal('ready_for_review'),
  changes: onboardingChangesSchema,
});
export type FinishOnboardingResult = z.infer<typeof finishOnboardingOutput>;

// ---- The `onboard` prompt (MCP_SPEC §5.11) ----

/** `prompts/get` arguments (MCP prompt arguments are strings). */
export const onboardPromptArgs = z.strictObject({
  project_key: projectKey,
  project_name: projectName.optional(),
});
export type OnboardPromptArgs = z.infer<typeof onboardPromptArgs>;
