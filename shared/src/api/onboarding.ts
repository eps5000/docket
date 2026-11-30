/**
 * New project and onboarding review (owner decision 31; BUILD_SPEC §4,
 * §5.20, §7; UI_SPEC §6.7d; contracts/ui-api.md US15): the owner's *New
 * project* in Settings, and the review of an agent's onboarding from one
 * card on Needs you. Shared contract file (tasks.md, Slice rules).
 *
 * B29 resolutions (listed in the B29 PR):
 * - `POST /api/projects` is in the `settings` group, follows the key and
 *   tombstone rules (§5.12, US9), and is not undoable.
 * - `GET /api/onboarding`: `project` omitted lists every project; `state`
 *   omitted lists every state. Newest first.
 * - *Mark reviewed* is not undoable.
 */
import { z } from 'zod';
import { ONBOARDING_STATES, WORKFLOW_MODES } from '../enums.js';
import { objectId, projectKey, text } from '../mcp/common.js';
import {
  onboardingChangesSchema,
  onboardingKitInputSchema,
  projectColor,
  projectName,
} from '../mcp/onboarding.js';
import { AGENT_SETUP_LIMITS, installSeedsSchema } from './agent-setup.js';
import { input, jsonResponse, noInput, ownerMutationOutput } from './common.js';
import { json, route } from './route.js';
import { satisfiedWhenSchema } from '../mcp/types.js';
import { projectSchema } from './types.js';

// ---- Shapes ----

/**
 * DKT-60 FR-203, FR-207: the kit an onboarding reported (`finish_onboarding
 * kit`), with what Docket made of it: the planning documents holding the
 * proposed constitution and paragraph, and (existing mode) the reconciliation
 * ticket the server created. Each is null until it exists.
 */
export const onboardingSessionKitSchema = onboardingKitInputSchema.extend({
  constitution_document_id: z.string().nullable(),
  paragraph_document_id: z.string().nullable(),
  reconciliation_item_id: z.string().nullable(),
  /** When the owner approved the kit (*Approve and install*); null before. */
  approved_at: z.string().nullable(),
});
export type OnboardingSessionKit = z.infer<typeof onboardingSessionKitSchema>;

/** One onboarding session (UI_SPEC §6.7d, the Needs you review card). */
export const onboardingSessionSchema = z.object({
  id: z.string(),
  project: z.string(),
  project_name: z.string(),
  /** `claude · orca-w3`: who started it. */
  started_by: z.string(),
  /** The run it was started under, if any. */
  run_id: z.string().nullable(),
  state: z.enum(ONBOARDING_STATES),
  /** The agent's summary; null while in progress. */
  summary: z.string().nullable(),
  questions: z.array(z.string()),
  /** What the session changed: the card's counts, each linking to a filtered view. */
  changes: onboardingChangesSchema,
  /** The proposed Workflow notes, linking to the proposal; null when none was proposed. */
  workflow_proposal_id: z.string().nullable(),
  /** DKT-60 FR-207: the workflow kit; absent when the agent reported none (or before DKT-77). */
  kit: onboardingSessionKitSchema.optional(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  reviewed_at: z.string().nullable(),
});
export type OnboardingSession = z.infer<typeof onboardingSessionSchema>;

// ---- POST /api/projects ----

export const createProjectBody = input({
  /** 2–5 uppercase letters; the UI uppercases as you type. */
  key: projectKey,
  name: projectName,
  color: projectColor.optional(),
  /** *Blockers clear when*; the default is done. */
  default_satisfied_when: satisfiedWhenSchema.optional(),
});
export const createProjectResponse = ownerMutationOutput({ project: projectSchema });
export type CreateProjectResponse = z.infer<typeof createProjectResponse>;

// ---- GET /api/onboarding?project&state ----

export const onboardingQuery = input({
  project: projectKey.optional(),
  state: z.enum(ONBOARDING_STATES).optional(),
});
export const onboardingListResponse = jsonResponse({
  sessions: z.array(onboardingSessionSchema),
});
export type OnboardingListResponse = z.infer<typeof onboardingListResponse>;

// ---- POST /api/onboarding/:id/reviewed ----

export const onboardingParams = input({ id: objectId });
export const onboardingReviewedResponse = ownerMutationOutput({ session: onboardingSessionSchema });
export type OnboardingReviewedResponse = z.infer<typeof onboardingReviewedResponse>;

// ---- POST /api/onboarding/:id/kit ----

/**
 * DKT-60 FR-207: the owner's *Approve and install* (or *Approve without
 * installing*) on the review card's Workflow kit. `mode` switches fresh and
 * existing before approval only (Docket then creates or cancels the
 * reconciliation ticket and adds or removes the Transition section);
 * `constitution` and `agents_paragraph` carry the owner's inline edits. It
 * approves the notes proposal, records the project's mode, kit date and
 * constitution path, readies the reconciliation ticket as the owner, and
 * returns the install prefill with the one-time seeds. Not undoable. Until
 * DKT-78 lands it answers `501`.
 */
export const onboardingKitBody = input({
  mode: z.enum(WORKFLOW_MODES).optional(),
  constitution: text(AGENT_SETUP_LIMITS.agent_file_content).optional(),
  agents_paragraph: text(AGENT_SETUP_LIMITS.workflow_md).optional(),
});
export const onboardingKitResponse = ownerMutationOutput({
  session: onboardingSessionSchema,
  /** The install dialog's prefill: the project, its seeds, and the readied reconciliation ticket. */
  install: z.object({
    project: z.string(),
    seeds: installSeedsSchema,
  }),
  reconciliation_item_id: z.string().nullable(),
});
export type OnboardingKitResponse = z.infer<typeof onboardingKitResponse>;

// ---- Routes ----

export const onboardingRoutes = {
  /** *New project* (Settings). Not undoable. */
  'projects.create': route({
    method: 'POST',
    path: '/api/projects',
    group: 'settings',
    params: noInput,
    query: noInput,
    body: createProjectBody,
    response: json(createProjectResponse),
  }),
  'onboarding.list': route({
    method: 'GET',
    path: '/api/onboarding',
    group: 'onboarding',
    params: noInput,
    query: onboardingQuery,
    body: null,
    response: json(onboardingListResponse),
  }),
  /** *Mark reviewed* on the review card. Not undoable. */
  'onboarding.reviewed': route({
    method: 'POST',
    path: '/api/onboarding/:id/reviewed',
    group: 'onboarding',
    params: onboardingParams,
    query: noInput,
    body: noInput,
    response: json(onboardingReviewedResponse),
  }),
  /** DKT-60 FR-207: *Approve and install* on the Workflow kit. Not undoable. */
  'onboarding.kit': route({
    method: 'POST',
    path: '/api/onboarding/:id/kit',
    group: 'onboarding',
    params: onboardingParams,
    query: noInput,
    body: onboardingKitBody,
    response: json(onboardingKitResponse),
  }),
} as const;
