/** Stable DKT-539 notice vocabulary. A later check adds a check, not a new UI contract. */
export const NOTICE_CHECKS = ['usage'] as const;
export type NoticeCheck = (typeof NOTICE_CHECKS)[number];

export const NOTICE_KINDS = ['expected', 'unexpected', 'missing'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** plan.md v1 §6; order is the rule's first-match priority after missing data. */
export const NOTICE_REASONS = [
  'more_work',
  'longer_conversations',
  'more_steps',
  'very_long_conversation',
  'same_call_repeated',
  'very_large_outputs',
  'many_failures_in_a_row',
  'many_helpers_started',
  'outside_your_tickets',
  'limit_faster_than_work',
  'not_clear',
] as const;
export type NoticeReason = (typeof NOTICE_REASONS)[number];

/** First matching role wins: worker/run, Docket chat, coordinator folder, outside. */
export const NOTICE_ROLES = [
  'producer',
  'reviewer',
  'verifier',
  'orchestrator',
  'implementer',
  'investigator',
  'planner',
  'advisor',
  'coordinator',
  'outside',
] as const;
export type NoticeRole = (typeof NOTICE_ROLES)[number];

export * from './wording.js';
