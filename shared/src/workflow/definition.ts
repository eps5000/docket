import type { Status } from '../enums.js';
import type { FactExpr, FactName, WorkflowFactName } from './facts.js';
import type {
  EpicSubstatus,
  NextOwner,
  PendingWorkflowStep,
  Phase,
  TicketSubstatus,
} from './state.js';

/** Dynamic actors are resolved from the epic, blocking item or named park. */
export type NextOwnerRule =
  | NextOwner
  | null
  | { if: FactName; then: NextOwnerRule; else: NextOwnerRule }
  | { from: 'epic' | 'blocker' | 'park' };

export type NextActionRule =
  | string
  | null
  | { text: string; pending_steps: Omit<PendingWorkflowStep, 'actor'>[] }
  | { if: WorkflowFactName; then: NextActionRule; else: NextActionRule };

export interface StepDef<S extends string> {
  substatus: S;
  status: Status;
  phase: Phase;
  /** The first matching step wins. Rows are ordered from furthest to earliest. */
  when: FactExpr;
  next_owner: NextOwnerRule;
  /** Facts actually holding this step; ordinary progress is not a blocker. */
  blocking?: { present?: FactName[]; missing?: FactName[] };
  /** Only {id} and {blocking} may be substituted by the engine. */
  next_action: NextActionRule;
}

export interface WorkflowDefinition {
  id: 'docket-default';
  version: number;
  epic: StepDef<EpicSubstatus>[];
  release: StepDef<EpicSubstatus>[];
  ticket: StepDef<TicketSubstatus>[];
  standalone: StepDef<TicketSubstatus>[];
  switches: {
    review_env: string;
    promote_command: string | null;
    smoke_command: string | null;
  };
}

const all = (...facts: FactExpr[]): FactExpr => ({ all: facts });
const any = (...facts: FactExpr[]): FactExpr => ({ any: facts });
const not = (fact: FactExpr): FactExpr => ({ not: fact });
const always = all();
export const RELEASE_DIRECT_CLEAR = all(
  'open_bugs_none',
  'midflight_reasons_set',
  'release_unsettled_none',
  'release_review_checklist_complete',
);
export const RELEASE_ENTRY_CLEAR = all('all_build_tickets_done', RELEASE_DIRECT_CLEAR);
const RELEASE_BUILD_CLEAR = all(
  RELEASE_ENTRY_CLEAR,
  not('owner_scope_findings_open'),
  not('owner_bug_findings_open'),
  not('owner_bug_findings_since_packet'),
);
export const RELEASE_CLEAR = all(RELEASE_BUILD_CLEAR, not('review_bug_closed_since_packet'));
const planningExited = any(
  'grandfathered',
  'epic_past_planning',
  all('approval_current', 'verifier_pass_current'),
);

/**
 * DKT-247 spec v4 §3.7. Progression wins over earlier steps; explicit
 * regressions (scope findings, stale approval, promote failure) take precedence.
 * Project-specific commands are supplied by the project's Workflow switches.
 */
export const DOCKET_DEFAULT: WorkflowDefinition = {
  id: 'docket-default',
  version: 24,
  switches: { review_env: 'merge', promote_command: null, smoke_command: null },
  epic: [
    {
      substatus: 'canceled',
      status: 'canceled',
      phase: 'closed',
      when: 'item_canceled',
      next_owner: {
        if: 'owner_question_open',
        then: 'owner',
        else: { if: 'terminal_cleanup_pending', then: 'producer', else: null },
      },
      blocking: { present: ['owner_question_open', 'terminal_cleanup_pending'] },
      next_action: {
        if: 'owner_question_open',
        then: 'Answer the open owner question on {id}',
        else: {
          if: 'terminal_cleanup_pending',
          then: 'Resolve pending cleanup or audit hold on {id}',
          else: null,
        },
      },
    },
    {
      substatus: 'released',
      status: 'done',
      phase: 'closed',
      when: all(
        planningExited,
        any(
          all(
            RELEASE_CLEAR,
            not('owner_question_open'),
            'no_undecided_human_review',
            not('terminal_cleanup_pending'),
            any(not('checkpoint_named'), 'review_resolved'),
            'postmortem_recorded',
            'resources_cleared',
            'release_checklist_complete',
            'open_bugs_none',
            'midflight_reasons_set',
          ),
          all(
            'grandfathered',
            'item_done',
            not('owner_question_open'),
            'no_undecided_human_review',
            not('terminal_cleanup_pending'),
            'open_bugs_none',
          ),
        ),
      ),
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'postmortem_pending',
      status: 'done',
      phase: 'closed',
      when: all(
        planningExited,
        RELEASE_CLEAR,
        not('owner_question_open'),
        'no_undecided_human_review',
        any(not('checkpoint_named'), 'review_resolved'),
        'open_bugs_none',
        'midflight_reasons_set',
        'release_checklist_complete',
      ),
      next_owner: { if: 'owner_question_open', then: 'owner', else: 'producer' },
      blocking: {
        present: ['owner_question_open', 'terminal_cleanup_pending'],
      },
      next_action: {
        if: 'owner_question_open',
        then: 'Answer the open owner question on {id}',
        else: 'Record the postmortem and clear remaining resources for {id}',
      },
    },
    {
      substatus: 'fixing_findings',
      status: 'review',
      phase: 'release',
      when: all(
        planningExited,
        not('owner_scope_findings_open'),
        any('owner_bug_findings_open', 'owner_bug_findings_since_packet'),
      ),
      next_owner: { if: 'owner_bug_findings_open', then: 'implementer', else: 'producer' },
      blocking: { present: ['owner_bug_findings_open'] },
      next_action: {
        if: 'owner_bug_findings_open',
        then: 'Fix the owner review findings for {id}',
        else: 'Re-walk the integrated journeys and send a new packet for {id}',
      },
    },
    {
      substatus: 'owner_review',
      status: 'review',
      phase: 'release',
      when: all(
        planningExited,
        RELEASE_CLEAR,
        any('release_packet_sent', 'legacy_consent_pending'),
      ),
      next_owner: 'owner',
      next_action: {
        if: 'legacy_consent_pending',
        then: 'Review the failed-check addendum for {id}',
        else: 'Test and accept or return findings on {id}',
      },
    },
    {
      substatus: 'release_checks',
      status: 'progress',
      phase: 'release',
      when: all(
        planningExited,
        'all_build_tickets_done',
        not('owner_scope_findings_open'),
        not('owner_bug_findings_open'),
      ),
      next_owner: 'producer',
      next_action: {
        if: 'checkpoint_named',
        then: 'Check integrated journeys and send the release packet for {id}',
        else: 'For {id}, finish the remaining review-environment release checks; the engine closes it',
      },
    },
    {
      substatus: 'building',
      status: 'progress',
      phase: 'build',
      when: all(planningExited, any('any_build_ticket_claimed', 'owner_scope_findings_open')),
      next_owner: 'implementer',
      blocking: {
        present: ['owner_scope_findings_open'],
        missing: ['all_build_tickets_done'],
      },
      next_action: 'Complete the Build tickets for {id}; {blocking}',
    },
    {
      substatus: 'approved',
      status: 'ready',
      phase: 'build',
      when: all('verifier_pass_current', 'approval_current'),
      next_owner: 'implementer',
      next_action: 'Claim an available Build ticket for {id}',
    },
    {
      substatus: 'awaiting_approval',
      status: 'planning',
      phase: 'planning',
      when: all('legacy_planning_cohort', 'verifier_pass_current', not('legacy_planning_engine')),
      next_owner: 'owner',
      next_action: 'Review the existing planning verification for {id}',
    },
    {
      substatus: 'verify',
      status: 'planning',
      phase: 'planning',
      when: all('all_tickets_shaped', any('approval_current', 'legacy_planning_cohort')),
      next_owner: 'verifier',
      next_action: 'Verify every Build ticket for {id} against the approved set',
    },
    {
      substatus: 'breakdown',
      status: 'planning',
      phase: 'planning',
      when: 'approval_current',
      next_owner: 'planner',
      next_action: 'Write and shape Build tickets for {id}',
    },
    {
      substatus: 'awaiting_approval',
      status: 'planning',
      phase: 'planning',
      when: 'planning_set_submitted',
      next_owner: 'owner',
      next_action: 'Approve the current spec, plan and prototype for {id}',
    },
    {
      substatus: 'shaping',
      status: 'planning',
      phase: 'planning',
      when: any(
        'owner_outcomes_confirmed',
        all('legacy_planning_cohort', not('legacy_planning_engine')),
      ),
      next_owner: { if: 'owner_question_open', then: 'owner', else: 'planner' },
      next_action: 'Resolve questions and prepare the spec, plan and prototype for {id}',
    },
    {
      substatus: 'clarify',
      status: 'planning',
      phase: 'planning',
      when: any('lead_claimed', 'legacy_planning_engine'),
      next_owner: { if: 'owner_question_open', then: 'owner', else: 'planner' },
      next_action: 'Confirm outcomes, scope, red lines and risks with the owner for {id}',
    },
    {
      substatus: 'requested',
      status: 'planning',
      phase: 'planning',
      when: 'planning_requested',
      next_owner: 'producer',
      next_action: 'Claim {id} and begin planning',
    },
    {
      substatus: 'idea',
      status: 'inbox',
      phase: 'inbox',
      when: always,
      next_owner: 'owner',
      next_action: 'Start planning {id} when you want it shaped',
    },
  ],
  release: [
    {
      substatus: 'canceled',
      status: 'canceled',
      phase: 'closed',
      when: 'item_canceled',
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'released',
      status: 'done',
      phase: 'release',
      when: all('item_done', 'postmortem_recorded', 'resources_cleared', 'open_bugs_none'),
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'postmortem_pending',
      status: 'done',
      phase: 'release',
      when: 'item_done',
      next_owner: 'producer',
      next_action: 'Record the postmortem and clear remaining resources for {id}',
    },
    {
      substatus: 'owner_review',
      status: 'review',
      phase: 'release',
      when: 'release_ticket_review',
      next_owner: 'owner',
      next_action: 'Review the Release packet for {id}',
    },
    {
      substatus: 'release_checks',
      status: 'progress',
      phase: 'release',
      when: 'release_ticket_progress',
      next_owner: 'producer',
      next_action: 'Complete Release checks for {id}',
    },
    {
      substatus: 'release_checks',
      status: 'ready',
      phase: 'release',
      when: always,
      next_owner: 'producer',
      next_action: 'Claim and complete Release checks for {id}',
    },
  ],
  ticket: [
    {
      substatus: 'canceled',
      status: 'canceled',
      phase: 'closed',
      when: 'item_canceled',
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'delivered',
      status: 'done',
      phase: 'closed',
      when: any(
        'item_done',
        all(
          'reached_review_env',
          'agent_checks_evidenced',
          'no_undecided_human_review',
          not('open_current_packet'),
          any(not('checkpoint_named'), 'checkpoint_decided'),
        ),
      ),
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'checkpoint',
      status: 'review',
      phase: 'build',
      when: any(
        'open_current_packet',
        all('reached_review_env', 'pr_merged', 'checkpoint_named', not('checkpoint_decided')),
      ),
      next_owner: 'owner',
      next_action: 'Review the planned checkpoint on {id}',
    },
    {
      substatus: 'regression_evidence',
      status: 'progress',
      phase: 'build',
      when: all('pr_merged', 'bug_regression_incomplete'),
      next_owner: 'implementer',
      blocking: { present: ['bug_regression_incomplete'] },
      next_action: 'Record RED <sha>; GREEN <sha> on the Regression test check for {id}',
    },
    {
      substatus: 'reaching_review_env',
      status: 'progress',
      phase: 'build',
      when: 'pr_merged',
      next_owner: 'implementer',
      next_action: 'Confirm {id} reached the review environment with evidence',
    },
    {
      substatus: 'in_merge',
      status: 'progress',
      phase: 'build',
      when: all('pr_open', not('run_parked')),
      next_owner: 'implementer',
      blocking: { missing: ['pr_merged'] },
      next_action: 'Review and merge the PR for {id}',
    },
    {
      substatus: 'parked',
      status: 'progress',
      phase: 'build',
      when: 'run_parked',
      next_owner: { from: 'park' },
      blocking: { present: ['run_parked'] },
      next_action: 'Resolve the named wait on {id}',
    },
    {
      substatus: 'working',
      status: 'progress',
      phase: 'build',
      when: any('lead_active', 'work_in_progress'),
      next_owner: 'implementer',
      blocking: { missing: ['pr_open'] },
      next_action: 'Build and verify {id}',
    },
    {
      // DKT-365: Ready would follow, but the ticket has no estimate; it stays in Planning.
      substatus: 'drafting',
      status: 'planning',
      phase: 'planning',
      when: all(
        'epic_build_open',
        'known_gaps_cleared',
        any(not('added_mid_flight'), all('scope_passed', 'readiness_current')),
        'estimate_missing',
      ),
      next_owner: 'planner',
      blocking: { present: ['estimate_missing'] },
      next_action: 'Set the build, review and land estimate in hours on {id} with update_item',
    },
    {
      substatus: 'waiting_on_dependency',
      status: 'ready',
      phase: 'build',
      when: all(
        'epic_build_open',
        'known_gaps_cleared',
        any(not('added_mid_flight'), all('scope_passed', 'readiness_current')),
        'blocker_open',
      ),
      next_owner: { from: 'blocker' },
      blocking: { present: ['blocker_open'] },
      next_action: 'Wait for {blocking} before claiming {id}',
    },
    {
      substatus: 'claimable',
      status: 'ready',
      phase: 'build',
      when: all(
        'epic_build_open',
        'known_gaps_cleared',
        any(not('added_mid_flight'), all('scope_passed', 'readiness_current')),
        not('blocker_open'),
      ),
      next_owner: 'implementer',
      next_action: 'Claim and build {id}',
    },
    {
      substatus: 'owner_scope_decision',
      status: 'planning',
      phase: 'planning',
      when: all('added_mid_flight', 'scope_failed', not('owner_scope_answered')),
      next_owner: 'owner',
      blocking: { present: ['scope_failed'] },
      next_action: 'Decide whether to add, defer or drop {id}',
    },
    {
      substatus: 'readiness_check',
      status: 'planning',
      phase: 'planning',
      when: all('added_mid_flight', 'ticket_shaped', 'scope_passed', not('readiness_current')),
      next_owner: 'verifier',
      blocking: { present: ['readiness_failed'], missing: ['readiness_current'] },
      next_action: {
        if: 'readiness_failed',
        then: 'Verifier: recheck {id} after the failed readiness check’s gaps are fixed',
        else: {
          if: 'readiness_recorded',
          then: 'Recheck readiness for {id} after its planning changed',
          else: 'Check readiness for {id}',
        },
      },
    },
    {
      substatus: 'scope_check',
      status: 'planning',
      phase: 'planning',
      when: all('added_mid_flight', 'ticket_shaped', not('scope_passed')),
      next_owner: 'verifier',
      next_action: 'Check {id} against the approved scope',
    },
    {
      substatus: 'triage',
      status: 'inbox',
      phase: 'inbox',
      when: 'added_mid_flight',
      next_owner: 'producer',
      next_action: 'Write up and classify the mid-flight ticket {id}',
    },
    {
      substatus: 'shaped',
      status: 'planning',
      phase: 'planning',
      when: 'ticket_shaped',
      next_owner: { from: 'epic' },
      next_action: 'Wait for the epic verification and Ready move for {id}',
    },
    {
      substatus: 'drafting',
      status: 'planning',
      phase: 'planning',
      when: always,
      next_owner: 'planner',
      next_action: 'Write the outcome, acceptance and shared declaration for {id}',
    },
  ],
  standalone: [
    {
      substatus: 'canceled',
      status: 'canceled',
      phase: 'closed',
      when: 'item_canceled',
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'delivered',
      status: 'done',
      phase: 'closed',
      when: any(
        'item_done',
        all(
          'reached_review_env',
          'agent_checks_evidenced',
          'no_undecided_human_review',
          not('open_current_packet'),
          any(not('checkpoint_named'), 'checkpoint_decided'),
        ),
      ),
      next_owner: null,
      next_action: null,
    },
    {
      substatus: 'checkpoint',
      status: 'review',
      phase: 'build',
      when: any(
        'open_current_packet',
        all('reached_review_env', 'pr_merged', 'checkpoint_named', not('checkpoint_decided')),
      ),
      next_owner: 'owner',
      next_action: 'Review the planned checkpoint on {id}',
    },
    {
      substatus: 'regression_evidence',
      status: 'progress',
      phase: 'build',
      when: all('pr_merged', 'bug_regression_incomplete'),
      next_owner: 'implementer',
      blocking: { present: ['bug_regression_incomplete'] },
      next_action: 'Record RED <sha>; GREEN <sha> on the Regression test check for {id}',
    },
    {
      substatus: 'reaching_review_env',
      status: 'progress',
      phase: 'build',
      when: 'pr_merged',
      next_owner: 'implementer',
      next_action: 'Confirm {id} reached the review environment with evidence',
    },
    {
      substatus: 'in_merge',
      status: 'progress',
      phase: 'build',
      when: all('pr_open', not('run_parked')),
      next_owner: 'implementer',
      blocking: { missing: ['pr_merged'] },
      next_action: 'Review and merge the PR for {id}',
    },
    {
      substatus: 'parked',
      status: 'progress',
      phase: 'build',
      when: 'run_parked',
      next_owner: { from: 'park' },
      blocking: { present: ['run_parked'] },
      next_action: 'Resolve the named wait on {id}',
    },
    {
      substatus: 'working',
      status: 'progress',
      phase: 'build',
      when: any('lead_active', 'work_in_progress'),
      next_owner: 'implementer',
      blocking: { missing: ['pr_open'] },
      next_action: 'Build and verify {id}',
    },
    {
      substatus: 'waiting_on_dependency',
      status: 'ready',
      phase: 'build',
      when: all('standalone_ready', 'blocker_open'),
      next_owner: { from: 'blocker' },
      blocking: { present: ['blocker_open'] },
      next_action: 'Wait for {blocking} before claiming {id}',
    },
    {
      substatus: 'claimable',
      status: 'ready',
      phase: 'build',
      when: all('standalone_ready', not('blocker_open')),
      next_owner: 'implementer',
      next_action: 'Claim and build {id}',
    },
    {
      substatus: 'triage',
      status: 'inbox',
      phase: 'inbox',
      when: any('ticket_inbox', 'added_mid_flight'),
      next_owner: 'producer',
      next_action: 'Write up and classify {id}',
    },
    {
      substatus: 'drafting',
      status: 'planning',
      phase: 'planning',
      when: always,
      next_owner: 'planner',
      next_action: 'Write the outcome and acceptance for {id}',
    },
  ],
};

/** Worker restarts after the initial attempt, shared by dispatch and finish recovery. */
export const MAX_RESTARTS = 2;

/** DKT-609, List A. First match wins. A wait never hides unsafe work or exhausted restarts. */
export function finishDisposition(input: {
  outputComplete: boolean;
  unpushed: boolean;
  restartLimitReached: boolean;
  blocker: string | null;
}) {
  const rules = [
    ['closes', input.outputComplete],
    ['problem', input.unpushed || input.restartLimitReached],
    ['waits', !!input.blocker],
    ['back_to_ready', true],
  ] as const;
  return rules.find(([, matches]) => matches)![0];
}
