import type { Status } from '../enums.js';
import type { OwnerStep } from '../mcp/types.js';
import type { FactName } from './facts.js';

export type Phase = 'inbox' | 'planning' | 'build' | 'release' | 'closed';
export type NextOwner =
  'owner' | 'producer' | 'planner' | 'verifier' | 'implementer' | 'coordinator' | 'promote_runner';

export const EPIC_SUBSTATUSES = [
  'idea',
  'requested',
  'clarify',
  'shaping',
  'awaiting_approval',
  'breakdown',
  'verify',
  'approved',
  'building',
  'release_checks',
  'owner_review',
  'fixing_findings',
  'promoting',
  'promote_failed',
  'postmortem_pending',
  'released',
  'canceled',
] as const;
export type EpicSubstatus = (typeof EPIC_SUBSTATUSES)[number];

export const TICKET_SUBSTATUSES = [
  'drafting',
  'shaped',
  'triage',
  'scope_check',
  'readiness_check',
  'owner_scope_decision',
  'claimable',
  'waiting_on_dependency',
  'working',
  'parked',
  'in_merge',
  'reaching_review_env',
  'regression_evidence',
  'checkpoint',
  'delivered',
  'canceled',
] as const;
export type TicketSubstatus = (typeof TICKET_SUBSTATUSES)[number];

export interface PendingWorkflowStep {
  kind: string;
  label: string;
  satisfied_by: string;
  actor: NextOwner | null;
}

export interface WorkflowState {
  phase: Phase;
  status: Status;
  substatus: EpicSubstatus | TicketSubstatus;
  next_owner: NextOwner | null;
  next_action: string | null;
  next_reason?: 'review_placement';
  /** Requirements selected by the same definition branch as next_action. */
  pending_steps?: PendingWorkflowStep[];
  /** A declared owner action that must precede the selected pending release step. */
  owner_step?: OwnerStep;
  blocking: FactName[];
  /** The evidence currently determining this ticket's PR facts. */
  pr_fact_source?: 'sync' | 'reported' | 'unknown';
  flags: {
    owner_waits: number;
    problems: number;
    pinned: boolean;
    disagrees: boolean;
    grandfathered: boolean;
    planning_historical: boolean;
    planning_legacy: boolean;
  };
  definition: { id: string; version: number };
  token: string;
}
