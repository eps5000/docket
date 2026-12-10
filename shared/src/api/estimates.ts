/**
 * DKT-367 (epic DKT-359): a ticket's actuals per phase, computed from its
 * history (BUILD_SPEC §5.70). The phase rules, the accuracy band and the
 * bigger-than-intended rule live here once, for the ticket row, the report
 * and the Overview card (plan.md §7).
 */
import { z } from 'zod';

/** Every measured phase, in order; `total` is first lead claim to Done. */
export const ACTUAL_PHASES = ['wait', 'build', 'review', 'land', 'release', 'total'] as const;
export type ActualPhase = (typeof ACTUAL_PHASES)[number];
/** The phases a shaper estimates (DKT-365). */
export const BANDED_PHASES = ['build', 'review', 'land'] as const;

/** On estimate: actual between 0.67 and 1.5 times the estimate (owner decision 7). */
export const ACCURACY_BAND = { on_min: 0.67, on_max: 1.5 } as const;
/** Bigger than intended: the estimated phases took over twice the estimate, or the changes exceed the size rule. */
export const BIGGER_THAN_INTENDED = { estimate_ratio: 2, changed_lines: 1500 } as const;
/** Deploy artifact states that end the release phase. */
export const RELEASE_DEPLOY_STATES = ['passed', 'verified'] as const;

export const ACCURACY_BANDS = ['under', 'on', 'over', 'not_estimated'] as const;
export type AccuracyBand = (typeof ACCURACY_BANDS)[number];

/**
 * `done`: both ends known. `running`: started, not ended yet (hours so far).
 * `not_started`: its start hasn't happened yet. `skipped`: the phase does not
 * apply (land with no merge queue). `unknown`: a source is missing or the
 * times disagree; `reason` says which. Unknown is never zero.
 */
export const PHASE_STATES = ['done', 'running', 'not_started', 'skipped', 'unknown'] as const;
export type PhaseState = (typeof PHASE_STATES)[number];

export const phaseActualSchema = z.object({
  state: z.enum(PHASE_STATES),
  start: z.string().nullable(),
  end: z.string().nullable(),
  /** Elapsed hours; so far when running; null unless done or running. */
  hours: z.number().nullable(),
  /** Why it is unknown or skipped, or what its end fell back to ("ended at Done"). */
  reason: z.string().nullable(),
  /** Against the baseline estimate; null for wait and release (not estimated). */
  band: z.enum(ACCURACY_BANDS).nullable(),
});
export type PhaseActual = z.infer<typeof phaseActualSchema>;

/** A count, or null with the reason it is unknown. */
export const actualCountSchema = z.object({
  value: z.number().int().nullable(),
  reason: z.string().nullable(),
});
export type ActualCount = z.infer<typeof actualCountSchema>;

export const ticketActualsSchema = z.object({
  /** available: every phase reached so far is known; partial: some are unknown; unavailable: none is known. */
  source: z.enum(['available', 'partial', 'unavailable']),
  /** How the ticket ended, or null while it is open. */
  ended: z.enum(['done', 'canceled']).nullable(),
  phases: z.object({
    wait: phaseActualSchema,
    build: phaseActualSchema,
    review: phaseActualSchema,
    land: phaseActualSchema,
    release: phaseActualSchema,
    total: phaseActualSchema,
  }),
  /** Pushed heads after the first PR opened and before the first queue entry, plus one. */
  review_rounds: actualCountSchema,
  /** Queue entries after the first. */
  dequeues: actualCountSchema,
  /** Additions plus deletions of the ticket's merged primary PRs. */
  changed_lines: actualCountSchema,
  /** Lead runs' parked time, from the first claim to Done (or now). */
  parked_hours: z.number(),
  /** Declared waits (ci, review, handoff) over the same span. */
  declared_wait_hours: z.number(),
  /** Priced usage of the ticket and its child runs; usd null with a reason when unknown. */
  cost: z.object({
    usd: z.number().nullable(),
    reason: z.string().nullable(),
    unpriced_tokens: z.number().int(),
  }),
  bigger_than_intended: z.object({
    flag: z.boolean(),
    reasons: z.array(z.enum(['over_twice_estimate', 'over_size_rule'])),
  }),
});
export type TicketActuals = z.infer<typeof ticketActualsSchema>;

/** The band of `actual` hours against `estimate` hours (FR-006). */
export function accuracyBand(actual: number, estimate: number | null | undefined): AccuracyBand {
  if (estimate === null || estimate === undefined) return 'not_estimated';
  if (estimate <= 0) return actual <= 0 ? 'on' : 'over';
  const ratio = actual / estimate;
  if (ratio < ACCURACY_BAND.on_min) return 'under';
  if (ratio > ACCURACY_BAND.on_max) return 'over';
  return 'on';
}

/** Hours to quarter-hour-ish text: "0.7 h", "12 h", "<0.1 h". */
export function formatActualHours(hours: number): string {
  if (hours > 0 && hours < 0.05) return '<0.1 h';
  return `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10} h`;
}
