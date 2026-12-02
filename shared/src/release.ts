/**
 * How an epic releases (owner decision 67, changed by DKT-151; BUILD_SPEC §5.47).
 *
 * - **On the epic itself:** an epic created from DKT-151 on has no Release
 *   ticket. The release gates run on the epic when it moves to Review or Done,
 *   and Done closes it. The owner follows them on the epic's Release tab.
 * - **Through its Release ticket (legacy):** an epic that still has a Release
 *   ticket (not canceled or archived) releases through it, as before: the
 *   Release waits for every other ticket in the epic, runs the same gates and
 *   closes the epic when Done. New Release tickets are refused; untouched
 *   generated placeholders were retired at startup.
 * - **Gates before Review or Done** (`release_gates`): every other ticket Done,
 *   canceled or moved out; no open bugs; no unsettled known gaps or partial
 *   exits; every ticket-bound register resource and declaration cleared;
 *   historical runs held until fresh absence proof or triage; its own checklist done; mid-flight
 *   reasons; the postmortem.
 */
import { z } from 'zod';

const openStatus = z.enum(['inbox', 'planning', 'ready', 'progress', 'review']);

/** An open bug in the epic. */
export const releaseBugSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: openStatus,
});
export type ReleaseBug = z.infer<typeof releaseBugSchema>;

/** On epic cards and Pick next epic: the Release, how many tickets it waits for, open bugs. */
export const epicReleaseSchema = z.object({
  /** The Release ticket; null when the epic releases on itself (DKT-151). */
  id: z.string().nullable(),
  /** Other tickets in the epic not yet Done or canceled, bugs included. */
  left: z.number().int(),
  open_bugs: z.number().int(),
});
export type EpicRelease = z.infer<typeof epicReleaseSchema>;

/** On the epic page: the Release, and what still holds it. */
export const releaseDetailSchema = z.object({
  id: z.string().nullable(),
  title: z.string().nullable(),
  status: z
    .enum(['inbox', 'planning', 'ready', 'progress', 'review', 'done', 'canceled'])
    .nullable(),
  /** Other open tickets in the epic, by ID (bugs included). */
  left: z.array(z.string()),
  open_bugs: z.array(releaseBugSchema),
});
export type ReleaseDetail = z.infer<typeof releaseDetailSchema>;

/** At most this many of the tickets a Release waits for are named; the rest are counted. */
export const RELEASE_NAMED_MAX = 10;

/** On a Release ticket while other tickets in its epic are open. */
export const releaseHoldSchema = z.object({
  epic: z.string(),
  /** How many other tickets in the epic are open. */
  left: z.number().int(),
  /** The first of them (at most `RELEASE_NAMED_MAX`), nearest to done first. */
  waiting_on: z.array(z.string()),
  open_bugs: z.array(releaseBugSchema),
});
export type ReleaseHold = z.infer<typeof releaseHoldSchema>;

/** The gates a Release passes before Review or Done, in the order a refusal lists them. */
export const RELEASE_GATES = [
  'open_tickets',
  'open_bugs',
  'unsettled',
  'resources_remaining',
  'checklist',
  // DKT-60 FR-402: every ticket added mid-flight has a reason (DKT-88)
  'midflight_unclassified',
  // DKT-60 FR-404: the epic's postmortem is set and answers every planning miss (DKT-89)
  'postmortem_incomplete',
] as const;
export type ReleaseGate = (typeof RELEASE_GATES)[number];

export const RELEASE_GATE_LABELS: Record<ReleaseGate, string> = {
  open_tickets: 'Every other ticket Done, canceled or moved out',
  open_bugs: 'No open bugs',
  unsettled: 'No unsettled known gaps or partial exits',
  resources_remaining: 'Every ticket resource cleared',
  checklist: 'Its own checklist done',
  midflight_unclassified: 'Every ticket added mid-flight has a reason',
  postmortem_incomplete: 'The postmortem is set and answers every planning miss',
};

export const bugCount = (n: number) => `${n} bug${n === 1 ? '' : 's'}`;
export const ticketCount = (n: number) => `${n} ticket${n === 1 ? '' : 's'}`;

/** "Waiting on 2 bugs", the Release's badge. */
export const waitingOnBugsText = (n: number) => `Waiting on ${bugCount(n)}`;

/**
 * The finish-wait wording (decision 67): a Release waits for the rest of its
 * epic to finish. "Waits for GF-3 and 4 more to finish".
 */
export function releaseWaitText(after: string, more: number): string {
  return more > 0
    ? `Waits for ${after} and ${more} more to finish`
    : `Waits for ${after} to finish`;
}

/** The ways forward for a ticket that holds a Release, in order. */
export const RELEASE_WAYS_FORWARD = [
  'finish it (Done)',
  'move it to another epic as a follow-up (update_item epic)',
  'cancel it with a reason (set_status canceled)',
] as const;

/** The Map's last column (decision 67): the Release alone, after everything else. */
export const RELEASE_COLUMN = { title: 'Release', sub: 'after everything else' } as const;

/** DKT-151 (BUILD_SPEC §5.47): retired generated Release placeholders say this in Activity. */
export const RELEASE_RETIRED_REASON = 'Release moved to the epic (DKT-151)';

/** One gate on the epic's Release tab: passed, or the tickets (or checklist lines) holding it. */
export const releaseGateStateSchema = z.object({
  gate: z.enum(RELEASE_GATES),
  label: z.string(),
  passed: z.boolean(),
  items: z.array(z.string()),
});
export type ReleaseGateState = z.infer<typeof releaseGateStateSchema>;

/**
 * The epic page's Release tab (DKT-151 FR-011): whether the epic releases on
 * itself or through its legacy Release ticket, and each gate's state, in order.
 */
export const epicReleaseStateSchema = z.object({
  on: z.enum(['epic', 'ticket']),
  /** The legacy Release ticket when `on` is `ticket`; else null. */
  release: z.string().nullable(),
  gates: z.array(releaseGateStateSchema),
});
export type EpicReleaseState = z.infer<typeof epicReleaseStateSchema>;
