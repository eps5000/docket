/** Record states in the approved DKT-470 prototype, excluding its old-header comparison
 * and the loading/error states handled by the page shell. No owner-facing words live here. */
export const EPIC_HEADLINE_STATES = [
  'gf215',
  'gf215b',
  'idea',
  'asked',
  'planning',
  'planq',
  'approve',
  'tickets',
  'gaps',
  'ready',
  'unshaped',
  'waits',
  'nobody',
  'cancelled',
  'loop',
  'building',
  'paused',
  'tq',
  'quiet',
  'alone',
  'checks',
  'bugs',
  'review',
  'stale',
  'fixing',
  'accepted',
  'goahead',
  'lastcheck',
  'golive',
  'failed',
  'done',
  'canceled',
  'projpause',
  'many',
  'probs',
  'later',
  'pick',
  'hand',
] as const;

export type EpicHeadlineState = (typeof EPIC_HEADLINE_STATES)[number];

export const EPIC_VERDICTS = [
  'needs_you',
  'stuck',
  'waiting',
  'agents_on_it',
  'not_started',
  'done',
] as const;

export type EpicVerdict = (typeof EPIC_VERDICTS)[number];
