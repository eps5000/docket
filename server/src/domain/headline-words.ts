import type { EPIC_HEADLINE_STATES, EPIC_VERDICTS, Problem } from '@docket/shared';

type EpicHeadlineState = (typeof EPIC_HEADLINE_STATES)[number];
type EpicVerdict = (typeof EPIC_VERDICTS)[number];

/** Plain owner-facing words for every problem kind; a new kind must get a sentence. */
export const PROBLEM_HEADLINE_TITLES = {
  stale_run: 'An agent stopped responding.',
  failed_run: 'An agent stopped before finishing.',
  cleanup_failed: 'Docket could not clear an expired claim or hold.',
  github_sync: 'Updates from the code host are delayed.',
  merge_queue_failure: 'A change could not pass its final checks.',
  cycle: 'Two items each wait for the other.',
  cross_epic_link: 'A link crosses between epics without a clear route.',
  stalled_chain: 'The next step has no active holder.',
  date_risk: 'The planned date may slip.',
  canceled_blocker: 'This waits for work that was canceled.',
  deferred_verified_blocker: 'A needed check was put off.',
  extra_backup_failed: 'An extra safety copy did not finish.',
  backup_missed: 'The scheduled safety copy is late.',
  orphaned_resources: 'Resources were left after work ended.',
  unpushed_work: 'An agent has work that has not been shared.',
  parked_too_long: 'A ticket has waited longer than usual.',
  resume_unattended: 'An agent is ready to continue but has not returned.',
  agent_files_drift: 'Agent instructions changed outside the approved path.',
  radar_conflict: 'Two branches change the same files.',
  append_only_bare: 'A change names a shared list but not its own entry.',
  wait_no_next_step: 'A wait has no next step.',
  wait_owner_unasked: 'Your decision is needed but nobody has asked you yet.',
  wait_missing_wake: 'An agent may not be told when it can continue.',
  dispatch_custody: 'Who holds this work is unclear.',
  dispatch_resources: 'Resources remain tied to an old assignment.',
  idle_ticket: 'Work has been idle longer than usual.',
  workflow_missing: 'This project is missing its working instructions.',
  workflow_switch_unreadable: 'A project setting cannot be read.',
  workflow_transition_stale: 'An old project change is still marked active.',
  promote_failed: 'The latest update did not reach its destination.',
  check_in_overdue: 'An agent missed its promised check-in.',
  missed_pickup: 'Nobody picked up the next assignment.',
} as const satisfies Record<Problem['kind'], string>;

export const PROBLEM_HANDLER_WORDS = {
  coordinator: 'The coordinator is checking it.',
  producer: 'The agent leading this epic is on it.',
  docket: 'Docket is cleaning this up.',
} as const;

export const LATER_OWNER_STEP_DETAIL = "Docket asks you when it's time.";

type HeadlineWords = {
  verdict: EpicVerdict;
  verdict_word: string;
  text: string;
  detail: string;
  action?: string;
};

/** Owner-approved prototype v3 copy. Record-specific names, counts and dates are replaced by the reader. */
export const EPIC_HEADLINE_WORDS = {
  gf215: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: "Can't start until you release two finished epics.",
    detail:
      'GF-538 and GF-539 are built and need your go-ahead for production. One answer covers both.',
    action: 'Answer on GF-538',
  },
  gf215b: {
    verdict: 'waiting',
    verdict_word: 'Waiting',
    text: 'Starts after GF-538 and GF-539 are live.',
    detail: 'You released both. An agent is putting them live now.',
  },
  idea: {
    verdict: 'not_started',
    verdict_word: 'Not started',
    text: 'This is only an idea so far.',
    detail: 'Nothing happens until you start planning.',
    action: 'Start planning',
  },
  asked: {
    verdict: 'waiting',
    verdict_word: 'Waiting',
    text: 'You asked for a plan. No agent has picked it up yet.',
    detail: 'Asked 20 minutes ago.',
  },
  planning: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'An agent is working out the plan.',
    detail: "You'll get one set of questions, then one approval.",
  },
  planq: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Planning needs your answer.',
    detail: '“Which header layout should agents build?” and 3 more choices.',
    action: 'Answer',
  },
  approve: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'The plan is ready for you to approve.',
    detail: 'A prototype, a spec and a plan.',
    action: 'Review the plan',
  },
  tickets: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'You approved the plan. Agents are turning it into tickets.',
    detail: 'Building starts by itself after a final check.',
  },
  gaps: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Ready to build, with 2 open points for you to accept.',
    detail: 'Agents want to settle these while building.',
    action: 'Review open points',
  },
  ready: {
    verdict: 'not_started',
    verdict_word: 'Not started',
    text: 'Ready to build. No agent has started yet.',
    detail: '7 tickets are planned and nothing is in the way.',
  },
  unshaped: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Almost ready: 1 ticket still needs its details.',
    detail: 'An agent is finishing it. Building starts after that.',
  },
  waits: {
    verdict: 'waiting',
    verdict_word: 'Waiting',
    text: 'Starts after GF-233 Assets.',
    detail: 'Agents are on GF-233: 6 of 10 tickets are done.',
  },
  nobody: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: "Can't start: it needs GF-230, and no agent is working on that.",
    detail: 'The coordinator was told 4 hours ago.',
    action: 'Open GF-230',
  },
  cancelled: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: "Can't start: it waits for GF-102, which was canceled.",
    detail: 'An agent has to remove that link.',
  },
  loop: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: "Can't start: GF-233 and this epic each wait for the other.",
    detail: 'An agent has to remove one of the two links.',
  },
  building: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Being built: 3 tickets in progress.',
    detail: 'Nothing for you right now.',
  },
  paused: {
    verdict: 'waiting',
    verdict_word: 'Waiting',
    text: 'Building is paused until DKT-444 is checked.',
    detail: 'The same agent carries on after that.',
  },
  tq: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Two tickets need your answer.',
    detail: 'Other tickets carry on meanwhile.',
  },
  quiet: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: 'The agent on this stopped responding 3 hours ago.',
    detail: 'Its work so far is saved. You can give it to another agent.',
    action: 'Hand over',
  },
  alone: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: 'No agent is working on this, and 1 epic waits for it.',
    detail: 'The coordinator was told 4 hours ago.',
  },
  checks: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Everything is built. Final checks are running.',
    detail: "You'll be asked to try it next.",
  },
  bugs: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Built, but 2 bugs must be fixed before release.',
    detail: 'Agents are on both.',
  },
  review: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Ready for you to try.',
    detail: '2 things to check on docket-dev, about 20 minutes.',
    action: 'Open review',
  },
  stale: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Ready for you to try, but it changed after it was sent.',
    detail: 'An agent should refresh the review. You can start now or wait.',
    action: 'Open review',
  },
  fixing: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Agents are fixing the 2 things you found.',
    detail: "You'll get a new review when they're done.",
  },
  accepted: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Accepted. Press Update to put it live.',
    detail: 'Production still runs the version from Dec 11.',
    action: 'Open Update',
  },
  goahead: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'Built and checked. Release it to production?',
    detail: '18 epics wait for this. Your answer also covers GF-539.',
    action: 'Answer',
  },
  lastcheck: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: 'Built, but nobody is doing the last production check.',
    detail: 'The coordinator was told 1 hour ago.',
  },
  golive: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Going live now.',
    detail: 'Docket is checking that production works.',
  },
  failed: {
    verdict: 'stuck',
    verdict_word: 'Stuck',
    text: 'The release failed. Production still runs the version before it.',
    detail: 'An agent is looking into it.',
    action: 'See what failed',
  },
  done: {
    verdict: 'done',
    verdict_word: 'Done',
    text: 'Done and live since Dec 11.',
    detail: 'All 7 tickets finished.',
  },
  canceled: {
    verdict: 'done',
    verdict_word: 'Closed',
    text: 'Canceled on Dec 3.',
    detail: 'Your reason: “Playtest feedback moves to V2.”',
  },
  projpause: {
    verdict: 'waiting',
    verdict_word: 'Waiting',
    text: 'You paused Gameflow. Nothing starts until you resume it.',
    detail: 'Your note: “Finish the CI cleanup first.”',
    action: 'Resume Gameflow',
  },
  many: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: '3 things need you.',
    detail: 'The first one holds up the most work.',
  },
  probs: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Being built: 1 ticket in progress.',
    detail: 'Nothing for you right now.',
  },
  later: {
    verdict: 'agents_on_it',
    verdict_word: 'Agents on it',
    text: 'Being built: 3 tickets in progress.',
    detail: 'Nothing for you right now.',
  },
  pick: {
    verdict: 'needs_you',
    verdict_word: 'Needs you',
    text: 'The agent that asked you is gone. Who should get your answer?',
    detail: 'You answered on Dec 3. Two other agents are on this epic now.',
    action: 'Choose',
  },
  hand: {
    verdict: 'not_started',
    verdict_word: 'Not started',
    text: 'Ready to build. No agent has started yet.',
    detail: 'You set this status yourself.',
  },
} as const satisfies Record<EpicHeadlineState, HeadlineWords>;

export type EpicWaitReasonKind = 'nobody' | 'cancelled' | 'loop' | 'building';

/** The same plain words appear in Details for an epic this one waits for. */
export function epicWaitReason(
  kind: EpicWaitReasonKind,
  counts?: { done: number; total: number },
): string {
  switch (kind) {
    case 'nobody':
      return 'No agent is working on it.';
    case 'cancelled':
      return 'Canceled.';
    case 'loop':
      return 'Waits for this epic.';
    case 'building':
      return `Being built: ${counts?.done ?? 0} of ${counts?.total ?? 0} tickets done.`;
  }
}
