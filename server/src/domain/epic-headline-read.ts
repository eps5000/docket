import type { EpicHeadline, EpicListHeadline, EpicRollup, QuestionGroup } from '@docket/shared';
import type { ItemRow } from './model.js';
import { loadConfig } from '../config.js';
import type { ReadContext } from './contracts.js';
import { epicEdges } from './epic-edges.js';
import { epicWaits } from './epic-picks.js';
import { planningRequestOf } from './epic-planning.js';
import {
  isReleaseQuestion,
  isWorkingRun,
  readHeadlineFacts,
  type HeadlineFact,
  type HeadlineReadOptions,
} from './epic-headline-facts.js';
import { buildEpicHeadlineRows } from './epic-headline-rows.js';
import { entryWords } from './questions/entries.js';
import { classifyEpic } from './epic-headline.js';
import {
  epicWaitReason,
  type EpicHeadlineValues,
  PROBLEM_HEADLINE_TITLES,
  PROBLEM_HANDLER_WORDS,
  LATER_OWNER_STEP_DETAIL,
  EPIC_HEADLINE_WORDS,
} from './headline-words.js';
import { PROBLEM_RESOLVERS } from './needs-you-routing.js';
import { BlockIndex } from './model.js';

const itemPath = (id: string) => `/items/${encodeURIComponent(id)}`;

function chainValues(
  fact: HeadlineFact,
  overrides: Partial<EpicHeadlineValues>,
): EpicHeadlineValues {
  return {
    now: fact.now,
    closedAt: null,
    live: false,
    canceledReason: null,
    projectName: null,
    projectBuildsDocket: false,
    projectNote: null,
    target: null,
    targetTitle: null,
    targetProject: null,
    targetSentence: null,
    targets: [],
    doneTickets: 0,
    totalTickets: 0,
    activeTickets: 0,
    unshapedTickets: 0,
    ticketQuestions: 0,
    openPoints: 0,
    ownerThings: 0,
    waitingEpics: 0,
    openBugs: 0,
    findings: null,
    checkCount: null,
    reviewMinutes: null,
    reviewEnvironment: null,
    question: null,
    planningDocuments: [],
    moreChoices: 0,
    otherTicketsHeld: false,
    futureReview: false,
    firstOwnerBlocks: false,
    answerAt: null,
    otherAgents: 0,
    askedAt: null,
    noticeAt: null,
    quietAt: null,
    pausedOn: null,
    productionAt: null,
    acceptedInReview: false,
    releaseAlso: [],
    allBugsHeld: false,
    hasWait: true,
    needsOther: false,
    stuckOther: false,
    hasAgent: false,
    promoting: false,
    ...overrides,
  };
}

function releaseStep(fact: HeadlineFact): boolean {
  try {
    const steps = JSON.parse(fact.item.owner_steps ?? '[]') as { kind?: string; target?: string }[];
    return steps.some(
      (step) => step.kind === 'release_review' && step.target !== 'production_smoke',
    );
  } catch {
    return false;
  }
}

function recommendedReleaseAnswer(question: HeadlineFact['questions'][number]): boolean {
  try {
    const choice = JSON.parse(question.answer_choice ?? 'null') as { option?: string } | null;
    const form = JSON.parse(question.form ?? '{}') as {
      options?: { label?: string; recommended?: boolean }[];
    };
    return (
      !!choice?.option &&
      !!form.options?.some(
        (option) => option.label === choice.option && option.recommended === true,
      )
    );
  } catch {
    return false;
  }
}

/**
 * DKT-659: with several questions on, the roll-up as the epic's entry says it.
 * Questions that can wait and what the owner discusses ask nothing. Several
 * questions needed now, or some already answered, are one row on the epic
 * that counts each one (`extra` more than the row itself), and opens the window.
 */
export function entryRollup(
  rollup: EpicRollup,
  entry: QuestionGroup | null,
  epic: Pick<ItemRow, 'id' | 'title'>,
): { rollup: EpicRollup; extra: number } {
  const needed = entry?.needed ?? [];
  const discussed = new Set(
    entry?.discussion.filter((x) => x.kind === 'packet').map((x) => x.item_id) ?? [],
  );
  const rows = rollup.rows.filter(
    (row) =>
      (row.kind !== 'question' ||
        needed.some((q) => q.item_id === row.item_id && q.text === row.text)) &&
      (row.kind !== 'packet' || !discussed.has(row.item_id)),
  );
  if (!entry || !(needed.length > 1 || (needed.length === 1 && entry.unsent > 0)))
    return { rollup: { ...rollup, rows }, extra: 0 };
  const words = entryWords(entry);
  return {
    rollup: {
      ...rollup,
      rows: [
        {
          kind: 'question',
          item_id: epic.id,
          item_title: epic.title,
          text: words.text,
          action_label: words.action,
          action_href: `/items/${encodeURIComponent(epic.id)}`,
        },
        ...rows.filter((row) => row.kind !== 'question'),
      ],
    },
    extra: needed.length - 1,
  };
}

function withEntry(fact: HeadlineFact): { fact: HeadlineFact; extra: number } {
  if (fact.entry === undefined) return { fact, extra: 0 };
  const { rollup, extra } = entryRollup(fact.rollup, fact.entry, fact.item);
  return { fact: { ...fact, rollup }, extra };
}

function localHeadline(
  fact: HeadlineFact,
  waitingCount: number,
  hasWait: boolean,
  ownerRowCount: number,
  firstOwnerAction?: string,
  firstOwnerBlocks = false,
): EpicHeadline {
  const { item, workflowState: state, rollup } = fact;
  // DKT-659: with several questions on, only those needed now ask the owner.
  const needed = new Set(fact.entry?.needed.map((q) => q.id) ?? []);
  const questions = fact.questions.filter(
    (q) => !q.answered_at && (fact.entry === undefined || needed.has(q.id)),
  );
  const question = questions.find((q) => q.item_id === item.id);
  const ticketQuestions = questions.filter((q) => q.item_id !== item.id);
  const packet = fact.packetByItem?.get(item.id) ?? [...(fact.packetByItem?.values() ?? [])][0];
  const packetItemId = fact.packetByItem?.has(item.id)
    ? item.id
    : ([...(fact.packetByItem?.keys() ?? [])][0] ?? item.id);
  const countTickets = fact.children.filter((child) => child.status !== 'canceled');
  const tickets = countTickets.filter((child) => child.type !== 'Release' && !child.archived_at);
  const activeRuns = fact.runs.filter((run) => isWorkingRun(run, fact.now, fact.staleAfterMs));
  const holdingRuns = fact.runs.filter(
    (run) =>
      ['open', 'needs_input', 'parked', 'interrupted'].includes(run.state) &&
      !['done', 'canceled'].includes(run.item_status),
  );
  const active = activeRuns.length > 0;
  const planApprovedForStatus = item.status !== 'planning' || fact.planningApproved;
  const ticketsStillBeingMade = item.status === 'planning' || item.status === 'ready';
  const started =
    ['progress', 'review'].includes(item.status) ||
    tickets.some((ticket) => ['progress', 'review', 'done'].includes(ticket.status));
  const knownGaps = rollup.counts.known_gap;
  const ownerKinds = new Set(
    rollup.rows
      .filter(
        (row) =>
          row.when !== 'coming' &&
          ['question', 'packet', 'known_gap', 'owner_step'].includes(row.kind),
      )
      .map((row) => row.kind),
  );
  if (question) ownerKinds.add('question');
  const ownerThings =
    ownerRowCount +
    (question && !rollup.rows.some((row) => row.kind === 'question' && row.item_id === item.id)
      ? 1
      : 0);
  let form: { form?: { kind?: string; documents?: { name: string }[] }; options?: unknown[] } = {};
  try {
    form = question?.form ? JSON.parse(question.form) : {};
  } catch {
    /* old question without a form */
  }
  const approval = form.form?.kind === 'approve_planning_set';
  const releaseQuestion =
    !!question &&
    releaseStep(fact) &&
    isReleaseQuestion(question) &&
    tickets.every((ticket) => ticket.status === 'done');
  const relatedQuestion = tickets.every((ticket) => ticket.status === 'done')
    ? fact.relatedReleaseQuestions.find((candidate) => !candidate.answered_at)
    : undefined;
  const coveringQuestion = releaseQuestion ? question : relatedQuestion;
  const releaseAnswer =
    releaseStep(fact) && tickets.every((ticket) => ticket.status === 'done')
      ? [
          ...fact.questions.filter(
            (candidate) =>
              candidate.item_id === item.id &&
              candidate.answered_at &&
              isReleaseQuestion(candidate),
          ),
          ...fact.relatedReleaseQuestions.filter((candidate) => candidate.answered_at),
        ].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
      : undefined;
  const releaseApproved = !!releaseAnswer && recommendedReleaseAnswer(releaseAnswer);
  const epicHeld = activeRuns.some((run) => run.item_id === item.id);
  const releaseDeploying = releaseApproved && epicHeld && !question && !relatedQuestion;
  const noticeAt =
    fact.problems.find((problem) => problem.kind === 'stalled_chain' && problem.item_id === item.id)
      ?.observed_at ?? null;
  const staleRuns = holdingRuns.filter(
    (run) =>
      run.state !== 'parked' &&
      Date.parse(fact.now) - Date.parse(run.last_signal_at) >= fact.staleAfterMs,
  );
  let pausedOn: string | null = null;
  let pausedReview = false;
  let stoppedOn: string | null = null;
  let stoppedMore = 0;
  if (activeRuns.length && activeRuns.every((run) => run.state === 'parked')) {
    const targets = new Set<string>();
    let everyRunWaitsOnItems = true;
    for (const run of activeRuns) {
      try {
        const items = (JSON.parse(run.waiting_on ?? '{}') as { items?: unknown }).items;
        if (!Array.isArray(items) || !items.some((id) => typeof id === 'string')) {
          everyRunWaitsOnItems = false;
          break;
        }
        for (const id of items) if (typeof id === 'string') targets.add(id);
      } catch {
        everyRunWaitsOnItems = false;
        break;
      }
    }
    const unfinished = (everyRunWaitsOnItems ? [...targets] : [])
      .filter((id) => !['done', 'canceled'].includes(fact.waitedFor.get(id)?.status ?? ''))
      .sort();
    const unheld = unfinished.filter((id) => {
      const target = fact.waitedFor.get(id);
      return !!target && !target.held && !target.blocked && !target.needsYou;
    });
    if (unheld.length) {
      stoppedOn = unheld[0]!;
      stoppedMore = unheld.length - 1;
    } else if (unfinished.length) {
      pausedOn = unfinished[0]!;
      pausedReview = fact.waitedFor.get(pausedOn)?.status === 'review';
    }
  }
  const values: EpicHeadlineValues = {
    now: fact.now,
    closedAt: item.closed_at ?? fact.canceledAt,
    live: false,
    canceledReason: fact.canceledReason,
    projectName: fact.projectName,
    projectBuildsDocket: fact.projectBuildsDocket,
    projectNote: fact.pause?.reason ?? null,
    target: null,
    targetTitle: null,
    targetProject: null,
    targetSentence: null,
    targets: [],
    doneTickets: countTickets.filter((ticket) => ticket.status === 'done').length,
    totalTickets: countTickets.length,
    activeTickets: tickets.filter((ticket) => ['progress', 'review'].includes(ticket.status))
      .length,
    unshapedTickets: fact.unshaped,
    ticketQuestions: new Set(ticketQuestions.map((q) => q.item_id)).size,
    openPoints: knownGaps,
    ownerThings,
    waitingEpics: waitingCount,
    openBugs: fact.release.open_bugs.length,
    openBugHasAgent: fact.release.open_bugs.some((bug) =>
      activeRuns.some((run) => run.item_id === bug.id),
    ),
    openBuildTicket:
      tickets.find(
        (ticket) => ticket.type !== 'Bug' && !['done', 'canceled'].includes(ticket.status),
      )?.id ?? null,
    openBuildHasAgent: tickets.some(
      (ticket) =>
        ticket.type !== 'Bug' &&
        !['done', 'canceled'].includes(ticket.status) &&
        activeRuns.some((run) => run.item_id === ticket.id),
    ),
    findings: null,
    checkCount: packet?.to_verify ?? null,
    reviewMinutes:
      packet?.estimate && /^\d+\s*min/i.test(packet.estimate)
        ? Number.parseInt(packet.estimate, 10)
        : null,
    reviewEnvironment: null,
    question: question?.text ?? null,
    planningDocuments: form.form?.documents?.map((document) => document.name) ?? [],
    moreChoices: Math.max(0, (form.options?.length ?? 0) - 1),
    otherTicketsHeld: activeRuns.some(
      (run) => run.item_id !== item.id && !ticketQuestions.some((q) => q.item_id === run.item_id),
    ),
    futureReview: fact.futureReview,
    firstOwnerBlocks,
    answerAt: fact.pick?.answered_at ?? null,
    otherAgents: fact.pick?.candidates ?? 0,
    askedAt: planningRequestOf(item)?.at ?? null,
    noticeAt,
    quietAt: staleRuns.length
      ? staleRuns
          .map((run) => run.last_signal_at)
          .sort()
          .at(-1)!
      : null,
    pausedOn,
    pausedReview,
    stoppedOn,
    stoppedMore,
    productionAt: null,
    acceptedInReview: fact.acceptedInReview,
    epicDone: item.status === 'done',
    releaseAlso: coveringQuestion
      ? [...new Set(coveringQuestion.text.match(/[A-Za-z][A-Za-z0-9]*-\d+/g) ?? [])].filter(
          (id) => id !== item.id,
        )
      : [],
    allBugsHeld: fact.release.open_bugs.every((bug) =>
      activeRuns.some((run) => run.item_id === bug.id),
    ),
    hasWait,
    needsOther: false,
    stuckOther: false,
    hasAgent: active,
    promoting: state?.substatus === 'promoting',
  };
  const signals: string[] = [];
  if (
    item.status === 'done' &&
    tickets.every((ticket) => ticket.status === 'done') &&
    !fact.release.open_bugs.length
  )
    signals.push('done');
  if (item.status === 'canceled') signals.push('canceled');
  if (fact.pause) signals.push('projpause');
  if (fact.pick) signals.push('pick');
  if (
    (ownerKinds.size > 1 && ownerThings >= 2) ||
    (ownerKinds.has('owner_step') && ownerThings > 0)
  )
    signals.push('many');
  if (question)
    signals.push(releaseQuestion ? 'goahead' : approval ? 'approve' : !started ? 'planq' : 'tq');
  else if (ticketQuestions.length) signals.push('tq');
  if (relatedQuestion) signals.push('goahead');
  if (knownGaps) signals.push(started ? 'tq' : 'gaps');
  if (packet && state?.next_owner === 'owner') signals.push(packet.stale ? 'stale' : 'review');
  if (fact.unshaped && item.status !== 'inbox' && active && !started && planApprovedForStatus)
    signals.push('unshaped');
  if (pausedOn) signals.push('paused');
  if (stoppedOn) signals.push('alone');
  if (
    holdingRuns.length &&
    staleRuns.length === holdingRuns.length &&
    Date.parse(fact.now) - Date.parse(staleRuns[0]!.last_signal_at) < 24 * 60 * 60_000
  )
    signals.push('quiet');
  const request = planningRequestOf(item);
  const freshUnclaimedRequest =
    item.status === 'planning' &&
    !!request &&
    !request.picked_up_by &&
    Date.parse(fact.now) - Date.parse(request.at) < 4 * 60 * 60_000;
  if (
    !active &&
    !question &&
    (!packet || state?.next_owner !== 'owner') &&
    !hasWait &&
    !fact.pause &&
    item.status !== 'inbox' &&
    item.status !== 'done' &&
    state?.status !== 'done' &&
    state?.substatus !== 'released'
  ) {
    if (
      tickets.every((ticket) => ticket.status === 'done') &&
      (fact.releaseStepsLeft > 0 || releaseStep(fact))
    )
      signals.push('lastcheck');
    else if (
      !freshUnclaimedRequest &&
      (started ||
        item.status === 'planning' ||
        !!fact.stalled ||
        (request && Date.parse(fact.now) - Date.parse(request.at) >= 4 * 60 * 60_000))
    )
      signals.push('alone');
  }
  switch (state?.substatus) {
    case 'idea':
      if (item.status === 'inbox') signals.push('idea');
      break;
    case 'requested':
      if (!active && freshUnclaimedRequest) signals.push('asked');
      break;
    case 'shaping':
      if (active && !fact.planningApproved) signals.push('planning');
      break;
    case 'breakdown':
    case 'verify':
      if (active && ticketsStillBeingMade && planApprovedForStatus && !fact.unshaped)
        signals.push('tickets');
      break;
    case 'awaiting_approval':
      if (question && approval) signals.push('approve');
      break;
    case 'approved':
      if (active && ticketsStillBeingMade && planApprovedForStatus && !fact.unshaped)
        signals.push('tickets');
      break;
    case 'owner_review':
      if (packet && state?.next_owner === 'owner') signals.push(packet.stale ? 'stale' : 'review');
      break;
    case 'release_checks':
      if (active && !releaseDeploying) signals.push('checks');
      break;
    case 'fixing_findings':
      if (active) signals.push('fixing');
      break;
    case 'promoting':
      if (active && (!releaseAnswer || releaseDeploying)) signals.push('golive');
      break;
    case 'promote_failed':
      signals.push('failed');
      break;
  }
  if (
    (state?.status === 'done' || state?.substatus === 'released') &&
    item.status !== 'done' &&
    tickets.length > 0 &&
    !question &&
    !relatedQuestion &&
    !packet
  )
    signals.push('accepted');
  if (releaseAnswer && !question && !relatedQuestion) {
    if (epicHeld) signals.push(releaseApproved ? 'golive' : 'checks');
    else signals.push('lastcheck');
  }
  if (
    fact.release.open_bugs.length &&
    !releaseDeploying &&
    tickets.filter((ticket) => ticket.type !== 'Bug').every((ticket) => ticket.status === 'done')
  )
    signals.push('bugs');
  if (
    active &&
    !releaseDeploying &&
    state?.phase !== 'closed' &&
    tickets.length > 0 &&
    tickets.every((ticket) => ticket.status === 'done') &&
    !fact.release.open_bugs.length
  )
    signals.push('checks');
  if (
    ['progress', 'review', 'done'].includes(item.status) &&
    active &&
    tickets.some((ticket) => ticket.status !== 'done')
  )
    signals.push('building');
  if (item.status === 'done' && values.openBuildTicket) signals.push('building');
  if (item.status === 'ready') signals.push(item.status_pin === 'ready' ? 'hand' : 'ready');
  if (item.status === 'planning' && active && !fact.planningApproved) signals.push('planning');
  if (item.status === 'planning' && active && fact.planningApproved && !fact.unshaped)
    signals.push('tickets');
  if (freshUnclaimedRequest && !active) signals.push('asked');
  if (item.status === 'inbox') signals.push('idea');
  const headline = classifyEpic({
    signals,
    status: item.status,
    activeAgent: active && !stoppedOn,
    ordinaryWait: hasWait,
    ownerAsk:
      !!question ||
      !!relatedQuestion ||
      !!ticketQuestions.length ||
      knownGaps > 0 ||
      (!!packet && state?.next_owner === 'owner'),
    actionHref: fact.pick
      ? itemPath(fact.pick.item_id)
      : question
        ? itemPath(question.item_id)
        : relatedQuestion
          ? itemPath(relatedQuestion.item_id)
          : signals.includes('review')
            ? `/review/${encodeURIComponent(packetItemId)}`
            : (firstOwnerAction ?? itemPath(item.id)),
    ...(relatedQuestion ? { atEpic: relatedQuestion.item_id } : {}),
    values,
  });
  const href =
    headline.state === 'idea' || headline.state === 'projpause'
      ? itemPath(item.id)
      : headline.state === 'review' || headline.state === 'stale'
        ? `/review/${encodeURIComponent(packetItemId)}`
        : headline.state === 'failed'
          ? `${itemPath(item.id)}?tab=release`
          : headline.state === 'quiet' || headline.state === 'nobody'
            ? `${itemPath(item.id)}?tab=activity`
            : headline.state === 'gaps' || headline.state === 'many'
              ? (firstOwnerAction ?? itemPath(item.id))
              : headline.action?.href;
  return headline.action && href ? { ...headline, action: { ...headline.action, href } } : headline;
}

function sharedReleaseQuestion(
  blockers: readonly string[],
  facts: ReadonlyMap<string, HeadlineFact>,
  answered: boolean,
): { holder: string; question: HeadlineFact['questions'][number] } | null {
  if (
    blockers.length === 0 ||
    !blockers.every((id) => {
      const fact = facts.get(id)!;
      return (
        releaseStep(fact) &&
        fact.children
          .filter(
            (child) =>
              child.type !== 'Release' && child.status !== 'canceled' && !child.archived_at,
          )
          .every((child) => child.status === 'done')
      );
    })
  )
    return null;
  for (const holder of blockers) {
    const question = facts
      .get(holder)
      ?.questions.find(
        (q) =>
          Boolean(q.answered_at) === answered &&
          isReleaseQuestion(q) &&
          blockers.every((id) =>
            (q.text.match(/[A-Za-z][A-Za-z0-9]*-\d+/g) ?? ([] as string[])).includes(id),
          ),
      );
    if (question) return { holder, question };
  }
  return null;
}

function releaseWasApproved(
  question: HeadlineFact['questions'][number],
  blockers: readonly string[],
  facts: ReadonlyMap<string, HeadlineFact>,
): boolean {
  if (!recommendedReleaseAnswer(question)) return false;
  return blockers.every((id) => {
    const fact = facts.get(id);
    return (
      fact?.runs.some(
        (run) => run.item_id === id && isWorkingRun(run, fact.now, fact.staleAfterMs),
      ) ?? false
    );
  });
}

/** Follow uncleared blocks edges to their holder; the visited path bounds old malformed loops. */
export function epicHeadlines(
  context: ReadContext,
  epicIds: readonly string[],
  options?: HeadlineReadOptions,
): ReadonlyMap<string, EpicHeadline> {
  // DKT-528 moves the Work and Roadmap calls below their existing fact reads.
  if (!options || !epicIds.length) return new Map();
  const { facts, edges, index, titles, looseTickets } = readHeadlineFacts(
    context,
    epicIds,
    options,
  );
  const blockers = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  const looseBlockers = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.cleared) continue;
    if (edge.from.startsWith('no-epic:')) {
      const tickets = looseBlockers.get(edge.to) ?? [];
      tickets.push(...edge.ticket_pairs.filter((pair) => !pair.cleared).map((pair) => pair.from));
      looseBlockers.set(edge.to, tickets);
      continue;
    }
    if (facts.has(edge.from) && !edge.to.startsWith('no-epic:')) {
      const outgoing = dependents.get(edge.from) ?? [];
      outgoing.push(edge.to);
      dependents.set(edge.from, outgoing);
    }
    if (facts.has(edge.from) && facts.has(edge.to)) {
      const incoming = blockers.get(edge.to) ?? [];
      incoming.push(edge.from);
      blockers.set(edge.to, incoming);
    }
  }
  for (const values of [...blockers.values(), ...dependents.values()]) {
    const unique = [...new Set(values)].sort();
    values.splice(0, values.length, ...unique);
  }
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (blockers.get(from) ?? []).some((next) => reaches(next, target, seen));
  };
  const memo = new Map<string, EpicHeadline>();
  const resolving = new Set<string>();
  const resolve = (id: string): EpicHeadline => {
    const cached = memo.get(id);
    if (cached) return cached;
    if (resolving.has(id))
      return classifyEpic({
        signals: ['loop'],
        values: chainValues(facts.get(id)!, { target: id }),
      });
    resolving.add(id);
    const { fact, extra } = withEntry(facts.get(id)!);
    const upstream = blockers.get(id) ?? [];
    const loose = [...new Set(looseBlockers.get(id) ?? [])].sort();
    const waitingEpics = dependents.get(id) ?? [];
    const rows = buildEpicHeadlineRows({
      epicId: id,
      rollup: fact.rollup,
      problems: fact.problems,
      waitingEpics,
      packetByItem: fact.packetByItem,
      urgencyByItem: new Map(
        fact.rollup.rows.map((row) => [row.item_id, index.unblocks(row.item_id).length]),
      ),
    });
    const own = localHeadline(
      fact,
      waitingEpics.length,
      upstream.length > 0 || loose.length > 0,
      rows.owner_rows.length + extra,
      rows.owner_rows[0]?.action.href,
      rows.firstOwnerUrgency > 0,
    );
    let result = own;
    if (
      loose.length &&
      !upstream.length &&
      own.verdict !== 'needs_you' &&
      !(fact.activeAgent && ['progress', 'review'].includes(fact.item.status)) &&
      !['done', 'canceled', 'projpause'].includes(own.state)
    ) {
      const holder =
        loose.find(
          (ticket) =>
            looseTickets.get(ticket)?.item.status !== 'canceled' &&
            looseTickets.get(ticket)?.needsYou,
        ) ??
        loose.find((ticket) => looseTickets.get(ticket)?.item.status === 'canceled') ??
        loose.find((ticket) => !looseTickets.get(ticket)?.activeAgent) ??
        loose[0]!;
      const ticket = looseTickets.get(holder);
      const state =
        ticket?.item.status === 'canceled'
          ? 'cancelled'
          : ticket?.needsYou
            ? 'gf215'
            : ticket?.activeAgent
              ? 'waits'
              : 'nobody';
      result = classifyEpic({
        signals: [state],
        ordinaryWait: true,
        actionHref: state === 'gf215' || state === 'nobody' ? itemPath(holder) : undefined,
        values: chainValues(fact, {
          target: holder,
          targetSentence: ticket?.question ?? null,
          needsOther: state === 'gf215',
        }),
      });
    }
    if (
      upstream.length &&
      own.verdict !== 'needs_you' &&
      !(fact.activeAgent && ['progress', 'review'].includes(fact.item.status)) &&
      !['done', 'canceled', 'projpause'].includes(own.state)
    ) {
      const cycleBlocker = upstream.find((blocker) => reaches(blocker, id));
      if (cycleBlocker) {
        result = classifyEpic({
          signals: ['loop'],
          atEpic: cycleBlocker,
          values: chainValues(fact, { target: cycleBlocker }),
        });
      } else {
        const resolved = upstream.map((blocker) => ({ id: blocker, headline: resolve(blocker) }));
        const one = sharedReleaseQuestion(upstream, facts, false);
        const asked = resolved.find(({ headline }) => headline.verdict === 'needs_you');
        const canceled = resolved.find(
          ({ id: blocker }) => facts.get(blocker)?.item.status === 'canceled',
        );
        const stuck = resolved.find(({ headline }) => headline.verdict === 'stuck');
        const answered = sharedReleaseQuestion(upstream, facts, true);
        const approved = answered && releaseWasApproved(answered.question, upstream, facts);
        if (one || asked) {
          const holder = one?.holder ?? asked!.headline.at_epic ?? asked!.id;
          const group = one ? upstream : [holder];
          const terminal = resolve(holder);
          const release = one !== null || terminal.state === 'goahead';
          result = classifyEpic({
            signals: ['gf215'],
            atEpic: holder,
            actionHref: asked?.headline.action?.href ?? itemPath(holder),
            values: chainValues(fact, {
              target: holder,
              targets: group,
              targetTitle:
                facts.get(holder)?.item.project_key === fact.item.project_key
                  ? null
                  : (facts.get(holder)?.item.title ?? null),
              targetProject:
                facts.get(holder)?.item.project_key === fact.item.project_key
                  ? null
                  : (facts.get(holder)?.item.project_key ?? null),
              targetSentence: terminal.text,
              needsOther: !release,
            }),
          });
        } else if (canceled || stuck) {
          const holder =
            canceled?.id ??
            (stuck?.headline.state === 'loop' ? stuck.id : (stuck!.headline.at_epic ?? stuck!.id));
          const terminal = resolve(holder);
          const target = facts.get(holder)!;
          const kind = canceled || stuck?.headline.state === 'cancelled' ? 'cancelled' : 'nobody';
          result = classifyEpic({
            signals: [kind],
            atEpic: holder,
            actionHref: kind === 'nobody' ? itemPath(holder) : undefined,
            values: chainValues(fact, {
              target: holder,
              targetTitle:
                target.item.project_key === fact.item.project_key ? null : target.item.title,
              targetProject:
                target.item.project_key === fact.item.project_key ? null : target.item.project_key,
              targetSentence: terminal.text,
              stuckOther: kind === 'nobody' && terminal.state !== 'alone',
              noticeAt:
                facts
                  .get(holder)
                  ?.problems.find(
                    (problem) => problem.kind === 'stalled_chain' && problem.item_id === holder,
                  )?.observed_at ?? null,
            }),
          });
        } else if (approved && upstream.length > 1) {
          result = classifyEpic({
            signals: ['gf215b'],
            atEpic: upstream[0],
            values: chainValues(fact, { targets: upstream }),
          });
        } else {
          const holder = resolved[0]!.headline.at_epic ?? resolved[0]!.id;
          const target = facts.get(holder)!;
          result = classifyEpic({
            signals: ['waits'],
            ordinaryWait: true,
            atEpic: holder,
            values: chainValues(fact, {
              target: holder,
              targetTitle: target.item.title,
              targetProject:
                target.item.project_key === fact.item.project_key ? null : target.item.project_key,
              targetSentence: resolve(holder).text,
            }),
          });
        }
      }
    }
    result = {
      ...result,
      owner_rows: rows.owner_rows,
      counts: rows.counts,
      entries: {
        ...rows.entries,
        later: rows.entries.later.map((row) => ({
          ...row,
          text: `${row.text.trim()} ${LATER_OWNER_STEP_DETAIL}`,
        })),
        problems: rows.entries.problems.map((row) => {
          const problem = fact.problems.find(
            (candidate) =>
              candidate.item_id === row.item_id &&
              candidate.reason === row.text &&
              !candidate.acknowledged,
          )!;
          return {
            target: row.item_id,
            title: PROBLEM_HEADLINE_TITLES[problem.kind],
            text: PROBLEM_HANDLER_WORDS[PROBLEM_RESOLVERS[problem.kind][0]],
          };
        }),
        waiting_epics: rows.entries.waiting_epics.map((target) => ({
          target,
          title: titles.get(target) ?? target,
        })),
      },
    };
    resolving.delete(id);
    memo.set(id, result);
    return result;
  };
  return new Map(epicIds.filter((id) => facts.has(id)).map((id) => [id, resolve(id)]));
}

export function listHeadline(headline: EpicHeadline): EpicListHeadline {
  const { verdict, text, at_epic } = headline;
  const listVerdict = verdict === 'needs_you' && at_epic ? EPIC_HEADLINE_WORDS.waits : headline;
  return {
    verdict: listVerdict.verdict,
    verdict_word: listVerdict.verdict_word,
    text,
    ...(at_epic ? { at_epic } : {}),
  };
}

/** Each wait carries the headline of the epic that owns the work, including ticket links. */
export function epicWaitReasons(
  context: ReadContext,
  epicIds: readonly string[],
): ReadonlyMap<string, ReadonlyMap<string | null, string>> {
  if (!epicIds.length) return new Map();
  const index = new BlockIndex(context.db);
  const waits = epicWaits(context.db, index, epicIds);
  const ids = [
    ...new Set(
      [...waits.values()].flatMap((entries) =>
        entries.map((entry) => entry.epic).filter((id): id is string => !!id),
      ),
    ),
  ];
  if (!ids.length) return new Map();
  const byId = new Map(
    (
      context.db.sqlite
        .prepare('SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(ids)) as { id: string; status: string }[]
    ).map((row) => [row.id, row]),
  );
  const edges = epicEdges(context.db, {}, { index, includeMixed: true });
  const headlines = epicHeadlines(context, ids, { config: loadConfig(), edges, index });
  const out = new Map<string, Map<string | null, string>>();
  for (const [epic, entries] of waits) {
    const reasons = new Map<string | null, string>();
    for (const entry of entries) {
      if (!entry.epic) continue;
      const row = byId.get(entry.epic);
      const reason =
        row?.status === 'canceled'
          ? epicWaitReason('cancelled')
          : edges.some((edge) => !edge.cleared && edge.from === epic && edge.to === entry.epic)
            ? epicWaitReason('loop')
            : headlines.get(entry.epic)?.text;
      if (reason) reasons.set(entry.epic, reason);
    }
    out.set(epic, reasons);
  }
  return out;
}
