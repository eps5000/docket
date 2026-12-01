/**
 * Planning on the epic (DKT-151 T1, DKT-153; BUILD_SPEC §5.51).
 *
 * - **The request.** The owner's *Start planning* on an Inbox or Planning epic
 *   with no lead records a planning request on the epic (`type_info`), moves
 *   Inbox to Planning, and writes `epic.planning_requested`. Docket starts,
 *   schedules or messages no agent (constitution I): coordinators read the
 *   request in `get_digest` (`planning_requested`), the change feed and
 *   `get_context` on the epic, and a producer acts on it.
 * - **Pickup.** A producer's `claim_lead` on the epic marks the request picked
 *   up, by its label and when.
 * - **Withdraw.** The owner withdraws a request nobody has picked up
 *   (`epic.planning_request_withdrawn`); undo reverses the request itself.
 * - **On the page.** The epic's Planning section shows the request or lead,
 *   the planning documents, the epic's work steps, the latest readiness result
 *   recorded on the epic and how many tickets are Ready (`epic_planning`).
 */
import { z } from 'zod';

/** The owner's note to the producer, at most this long. */
export const PLANNING_NOTE_MAX = 500;

/** A planning request, as stored on the epic and read by agents and the page. */
export const planningRequestSchema = z.object({
  /** Only the owner records one. */
  by: z.literal('owner'),
  at: z.string(),
  note: z.string().nullable(),
  /** The producer's agent label once it claimed the epic; null while it waits. */
  picked_up_by: z.string().nullable(),
  picked_up_at: z.string().nullable(),
});
export type PlanningRequest = z.infer<typeof planningRequestSchema>;

/**
 * Where an epic's planning stands, for the page:
 * - `unplanned`: Inbox or Planning, no lead, no open request, no planning documents;
 * - `requested`: the owner's request waits for a producer;
 * - `planning`: Inbox or Planning with a lead, a picked-up request or planning documents;
 * - `planned`: the owner made it Ready (or it started or closed).
 */
export const EPIC_PLANNING_STATES = ['unplanned', 'requested', 'planning', 'planned'] as const;
export type EpicPlanningState = (typeof EPIC_PLANNING_STATES)[number];

/** The latest readiness result recorded on the epic (`add_note { readiness, tickets }`). */
export const epicReadinessResultSchema = z.object({
  result: z.enum(['pass', 'gaps']),
  /** The verifier's label. */
  label: z.string(),
  at: z.string(),
  /**
   * The tickets it covered, at the versions checked; `current` while nothing
   * the readiness check reads (outcome, acceptance, type, known gaps, shared
   * changes) changed since.
   */
  tickets: z.array(z.object({ id: z.string(), version: z.number().int(), current: z.boolean() })),
});
export type EpicReadinessResult = z.infer<typeof epicReadinessResultSchema>;

/** `epic_planning` on an epic's item detail (UI API). */
export const epicPlanningSchema = z.object({
  state: z.enum(EPIC_PLANNING_STATES),
  /** The request, unless withdrawn; null when there is none. */
  request: planningRequestSchema.nullable(),
  /** Whether *Start planning* is offered: Inbox or Planning, no lead, no request waiting. */
  can_request: z.boolean(),
  readiness: epicReadinessResultSchema.nullable(),
  /** "n of N tickets Ready": tickets at least Ready, of those not canceled. */
  tickets: z.object({ ready: z.number().int(), total: z.number().int() }),
});
export type EpicPlanning = z.infer<typeof epicPlanningSchema>;

/** Whether a (not withdrawn) request still waits for a producer. */
export const planningRequestWaits = (r: PlanningRequest | null | undefined): boolean =>
  !!r && r.picked_up_by === null;
