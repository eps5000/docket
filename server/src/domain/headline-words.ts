import type { EPIC_HEADLINE_STATES, EPIC_VERDICTS, Problem } from '@docket/shared';

type EpicHeadlineState = (typeof EPIC_HEADLINE_STATES)[number];
type EpicVerdict = (typeof EPIC_VERDICTS)[number];

/** Plain owner-facing words for every problem kind; a new kind must get a sentence. */
export const PROBLEM_HEADLINE_TITLES = {
  stale_run: 'An agent stopped responding.',
  failed_run: 'An agent stopped before finishing.',
  worker_restart_exhausted: 'The worker reached the restart limit without opening a pull request.',
  cleanup_failed: 'Docket could not clear expired work.',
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
  discussion_quiet: 'A discussion with you has been quiet for a day.',
  start_stopped: 'Docket stopped starting a ticket by itself.',
  requested_worker_lost: 'A worker your producer asked for was lost for good.',
} as const satisfies Record<Problem['kind'], string>;

export const PROBLEM_HANDLER_WORDS = {
  coordinator: 'The coordinator is checking it.',
  producer: 'The agent leading this epic is on it.',
  docket: 'Docket is cleaning this up.',
} as const;

export const LATER_OWNER_STEP_DETAIL = "Docket asks you when it's time.";

export type HeadlineWords = {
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
    verdict: 'done',
    verdict_word: 'Done',
    text: 'You accepted it. The work is finished.',
    detail: '',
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
    text: 'Agents are finishing the release.',
    detail: 'They are completing the review environment checks.',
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

/** Values the reader has proved from records. Null means the clause is absent. */
export interface EpicHeadlineValues {
  now: string;
  closedAt: string | null;
  live: boolean;
  canceledReason: string | null;
  projectName: string | null;
  projectBuildsDocket: boolean;
  projectNote: string | null;
  target: string | null;
  targetTitle: string | null;
  targetProject: string | null;
  targetSentence: string | null;
  targets: readonly string[];
  doneTickets: number;
  totalTickets: number;
  activeTickets: number;
  unshapedTickets: number;
  ticketQuestions: number;
  openPoints: number;
  ownerThings: number;
  waitingEpics: number;
  openBugs: number;
  openBugHasAgent?: boolean;
  openBuildTicket?: string | null;
  openBuildHasAgent?: boolean;
  findings: number | null;
  checkCount: number | null;
  reviewMinutes: number | null;
  reviewEnvironment: string | null;
  question: string | null;
  planningDocuments: readonly string[];
  moreChoices: number;
  otherTicketsHeld: boolean;
  futureReview: boolean;
  firstOwnerBlocks: boolean;
  answerAt: string | null;
  otherAgents: number;
  askedAt: string | null;
  noticeAt: string | null;
  quietAt: string | null;
  pausedOn: string | null;
  pausedReview?: boolean;
  stoppedOn?: string | null;
  stoppedMore?: number;
  productionAt: string | null;
  acceptedInReview: boolean;
  epicDone?: boolean;
  releaseAlso: readonly string[];
  allBugsHeld: boolean;
  hasWait: boolean;
  needsOther: boolean;
  stuckOther: boolean;
  hasAgent: boolean;
  promoting: boolean;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const verb = (n: number, singular: string, plural: string) => (n === 1 ? singular : plural);
const day = (at: string | null) =>
  at && !Number.isNaN(Date.parse(at))
    ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
        new Date(at),
      )
    : null;
const elapsed = (at: string | null, now: string) => {
  if (!at || Number.isNaN(Date.parse(at))) return null;
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(at)) / 60_000));
  return minutes === 0
    ? 'just now'
    : minutes < 60
      ? count(minutes, 'minute')
      : minutes < 48 * 60
        ? count(Math.floor(minutes / 60), 'hour')
        : count(Math.floor(minutes / (24 * 60)), 'day');
};
const sentence = (text: string) => (text.endsWith('.') || text.endsWith('?') ? text : `${text}.`);

/** Owner-approved words, filled from records. The prototype table above is only for the kit. */
export function epicHeadlineWords(state: EpicHeadlineState, v: EpicHeadlineValues): HeadlineWords {
  const prototype: HeadlineWords = EPIC_HEADLINE_WORDS[state];
  const base = (text: string, detail = '', action?: string): HeadlineWords => ({
    verdict: prototype.verdict,
    verdict_word: prototype.verdict_word,
    text,
    detail,
    ...(action ? { action } : {}),
  });
  const target = v.target ?? '';
  const targetName = `${target}${v.targetTitle ? ` ${v.targetTitle}` : ''}${v.targetProject ? ` (${v.targetProject})` : ''}`;
  const when = day(v.closedAt);
  const notice = elapsed(v.noticeAt, v.now);
  const noticeSentence = notice
    ? notice === 'just now'
      ? 'The coordinator was told just now.'
      : `The coordinator was told ${notice} ago.`
    : '';
  const active = v.activeTickets;
  const buildText = active
    ? `Being built: ${count(active, 'ticket')} in progress.`
    : `Being built: ${v.doneTickets} of ${v.totalTickets} tickets are done.`;
  switch (state) {
    case 'done':
      return base(
        v.live
          ? `Done and live${when ? ` since ${when}` : ''}.`
          : `Done${when ? ` since ${when}` : ''}.`,
        v.totalTickets === 0
          ? ''
          : v.doneTickets === 1
            ? '1 ticket finished.'
            : `All ${count(v.doneTickets, 'ticket')} finished.`,
      );
    case 'canceled':
      return base(
        `Canceled${when ? ` on ${when}` : ''}.`,
        v.canceledReason ? `Your reason: “${v.canceledReason}”` : '',
      );
    case 'projpause':
      return base(
        v.projectName
          ? `You paused ${v.projectName}. Nothing starts until you resume it.`
          : 'This project is paused. Nothing starts until you resume it.',
        v.projectNote ? `Your note: “${v.projectNote}”` : '',
        v.projectName ? `Resume ${v.projectName}` : 'Resume project',
      );
    case 'pick':
      return base(
        prototype.text,
        [
          day(v.answerAt) ? `You answered on ${day(v.answerAt)}.` : '',
          v.otherAgents
            ? `${count(v.otherAgents, 'other agent')} ${verb(v.otherAgents, 'is', 'are')} on this epic now.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
        'Choose',
      );
    case 'many':
      return base(
        `${count(v.ownerThings, 'thing')} ${verb(v.ownerThings, 'needs', 'need')} you.`,
        v.firstOwnerBlocks ? prototype.detail : '',
        'Open task',
      );
    case 'approve': {
      const names = [...v.planningDocuments]
        .sort(
          (a, b) =>
            (/(prototype)/i.test(a) ? 0 : /spec/i.test(a) ? 1 : /plan/i.test(a) ? 2 : 3) -
            (/(prototype)/i.test(b) ? 0 : /spec/i.test(b) ? 1 : /plan/i.test(b) ? 2 : 3),
        )
        .map((name) =>
          /prototype/i.test(name)
            ? 'a prototype'
            : /spec/i.test(name)
              ? 'a spec'
              : /plan/i.test(name)
                ? 'a plan'
                : name,
        );
      const list =
        names.length < 2
          ? (names[0] ?? '')
          : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
      return base(
        prototype.text,
        list ? sentence(list[0]!.toUpperCase() + list.slice(1)) : '',
        'Review the plan',
      );
    }
    case 'planq':
      return base(
        prototype.text,
        v.question ? `“${v.question.replace(/[?!.]$/, '')}?”` : '',
        'Answer',
      );
    case 'gaps':
      return base(
        `Ready to build, with ${count(v.openPoints, 'open point')} for you to accept.`,
        prototype.detail,
        prototype.action,
      );
    case 'tq':
      return v.question && !v.ticketQuestions
        ? base('It needs your answer.', `“${v.question}”`, 'Answer')
        : v.openPoints && !v.ticketQuestions
          ? base(
              `${count(v.openPoints, 'open point')} ${verb(v.openPoints, 'needs', 'need')} your yes.`,
              prototype.detail,
              'Review',
            )
          : base(
              `${count(v.ticketQuestions, 'ticket')} ${verb(v.ticketQuestions, 'needs', 'need')} your answer.`,
              v.otherTicketsHeld ? prototype.detail : '',
              'Answer',
            );
    case 'review':
    case 'stale': {
      const reviewDetail = [
        v.checkCount === null ? '' : `${count(v.checkCount, 'thing')} to check`,
        v.reviewEnvironment ? `on ${v.reviewEnvironment}` : '',
        v.reviewMinutes === null ? '' : `about ${count(v.reviewMinutes, 'minute')}`,
      ]
        .filter(Boolean)
        .join(' ');
      return base(
        prototype.text,
        state === 'stale' ? prototype.detail : reviewDetail ? sentence(reviewDetail) : '',
        'Open review',
      );
    }
    case 'accepted':
      return base(
        v.acceptedInReview ? prototype.text : 'Built and checked. The work is finished.',
        '',
      );
    case 'goahead':
      return base(
        prototype.text,
        [
          v.waitingEpics
            ? `${count(v.waitingEpics, 'epic')} ${verb(v.waitingEpics, 'waits', 'wait')} for this.`
            : '',
          v.releaseAlso.length ? `Your answer also covers ${v.releaseAlso.join(' and ')}.` : '',
        ]
          .filter(Boolean)
          .join(' '),
        'Answer',
      );
    case 'gf215': {
      if (v.needsOther)
        return base(
          `Can't start: ${targetName} needs you first.`,
          v.targetSentence ?? '',
          `Answer on ${target}`,
        );
      const n = v.targets.length;
      const names = n === 1 ? targetName : v.targets.join(' and ');
      return base(
        `Can't start until you release ${n === 2 ? 'two finished epics' : names}.`,
        `${names} ${verb(n, 'is built and needs', 'are built and need')} your go-ahead for production.${n > 1 ? ' One answer covers both.' : ''}`,
        `Answer on ${v.target ?? v.targets[0] ?? ''}`,
      );
    }
    case 'gf215b':
      return base(
        `Starts after ${v.targets.join(' and ')} ${verb(v.targets.length, 'is', 'are')} live.`,
        v.targets.length > 1
          ? 'You released both. An agent is putting them live now.'
          : 'An agent is putting it live now.',
      );
    case 'failed':
      return base(prototype.text, v.hasAgent ? prototype.detail : '', prototype.action);
    case 'cancelled':
      return base(`Can't start: it waits for ${target}, which was canceled.`, prototype.detail);
    case 'loop':
      return base(
        `Can't start: ${target} and this epic each wait for the other.`,
        prototype.detail,
      );
    case 'nobody':
      return base(
        v.stuckOther
          ? `Can't start: it needs ${targetName}.`
          : `Can't start: it needs ${target}, and no agent is working on that.`,
        v.stuckOther ? (v.targetSentence ?? '') : noticeSentence,
        `Open ${target}`,
      );
    case 'quiet':
      return base(
        `The agent on this stopped responding${elapsed(v.quietAt, v.now) === 'just now' ? ' just now' : elapsed(v.quietAt, v.now) ? ` ${elapsed(v.quietAt, v.now)} ago` : ''}.`,
        prototype.detail,
        prototype.action,
      );
    case 'lastcheck':
      return base(prototype.text, noticeSentence);
    case 'alone':
      return base(
        v.stoppedOn
          ? `Building has stopped: no agent is working on ${v.stoppedOn}${v.stoppedMore ? ` and ${v.stoppedMore} more` : ''}.`
          : `No agent is working on this${v.waitingEpics ? `, and ${count(v.waitingEpics, 'epic')} ${verb(v.waitingEpics, 'waits', 'wait')} for it` : ''}.`,
        noticeSentence,
      );
    case 'waits':
      return base(
        `Starts after ${targetName}.`,
        v.targetSentence && v.targetSentence.startsWith('Being built:')
          ? `Agents are on ${target}: ${v.targetSentence.slice('Being built: '.length)}`
          : (v.targetSentence ?? ''),
      );
    case 'paused':
      return base(
        v.pausedOn
          ? `Building is paused until ${v.pausedOn} is ${v.pausedReview ? 'checked' : 'done'}.`
          : 'Building is paused.',
        prototype.detail,
      );
    case 'fixing':
      return base(
        v.findings === null
          ? 'Agents are fixing what you found.'
          : `Agents are fixing the ${count(v.findings, 'thing')} you found.`,
        prototype.detail,
      );
    case 'bugs':
      return {
        ...base(
          v.epicDone
            ? `${count(v.openBugs, 'bug')} found after the work finished. ${v.openBugHasAgent ? `Agents are fixing ${v.openBugs === 1 ? 'it' : 'them'}.` : 'No agent is fixing it yet.'}`
            : `Built, but ${count(v.openBugs, 'bug')} must be fixed before release.`,
          v.openBugs === 2 && v.allBugsHeld ? 'Agents are on both.' : '',
        ),
        ...(v.epicDone && !v.openBugHasAgent
          ? { verdict: 'stuck' as const, verdict_word: 'Stuck' }
          : {}),
      };
    case 'unshaped':
      return base(
        `Almost ready: ${count(v.unshapedTickets, 'ticket')} ${verb(v.unshapedTickets, 'still needs its', 'still need their')} details.`,
        prototype.detail,
      );
    case 'building':
    case 'probs':
    case 'later':
      return v.epicDone && v.openBuildTicket
        ? {
            ...base(
              `${v.openBuildTicket} is open after this epic finished. ${v.openBuildHasAgent ? 'An agent is working on it.' : 'No agent is working on it yet.'}`,
              '',
            ),
            ...(!v.openBuildHasAgent ? { verdict: 'stuck' as const, verdict_word: 'Stuck' } : {}),
          }
        : base(buildText, prototype.detail);
    case 'ready':
      return base(
        prototype.text,
        `${count(v.totalTickets, 'ticket')} ${verb(v.totalTickets, 'is', 'are')} planned${v.hasWait ? '' : ' and nothing is in the way'}.`,
      );
    case 'hand':
      return base(prototype.text, prototype.detail);
    case 'asked':
      return base(
        prototype.text,
        elapsed(v.askedAt, v.now) === 'just now'
          ? 'Asked just now.'
          : elapsed(v.askedAt, v.now)
            ? `Asked ${elapsed(v.askedAt, v.now)} ago.`
            : '',
      );
    case 'planning':
    case 'tickets':
    case 'idea':
      return base(
        prototype.text,
        prototype.detail,
        'action' in prototype ? prototype.action : undefined,
      );
    case 'golive':
      return base(prototype.text, v.promoting ? prototype.detail : '');
    case 'checks':
      return base(prototype.text, v.futureReview ? prototype.detail : '');
  }
}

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
