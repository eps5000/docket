/**
 * DKT-135 (UI_SPEC §5 "Activity lines"; BUILD_SPEC §5.51): the one activity
 * reading Work, Map and item detail show. It composes the item's dependency
 * wait (§5.40, unchanged) with its lead run's `current_activity` (DKT-134),
 * in this order: a held or Blocked dependency, the run's own actionable
 * problem (failed, check-in overdue), a deliberate hold, a Queued dependency,
 * then the run's observed or declared activity. Only a fresh observation
 * earns `live` and its mark (FR-002); everything else says what is known,
 * its source and age, and who moves next, or that activity is unknown.
 *
 * A read adapter: views.ts keeps the run-state rules, current-activity.ts the
 * classification. Fixed words only: run summaries, labels, paths and free
 * text never reach these owner-facing lines; item IDs are echoed only when
 * they look like item IDs.
 */
import {
  BLOCKED_REASON_LABELS,
  STATUS_LABELS,
  type ActivityNextActor,
  type ActivityPhase,
  type BlockedReason,
  type CardActivity,
  type CardActivityKind,
  type CardActivityPart,
  type CardGithub,
  type CurrentActivity,
  type EpicCard,
  type ItemDetailResponse,
  type LabelPageResponse,
  type QuietLead,
  type ItemSummary,
  type ItemWait,
  type WaitingOn,
  type WorkResponse,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { checkInRoute, checkInScan, type CheckInRoute } from './check-ins.js';
import { currentActivityOf, observationsOf, type ActivityObservation } from './current-activity.js';
import { producerPresence } from './epic-producer.js';
import { BlockIndex, OPEN_STORED_SQL, type RunRow, type RunWindows } from './model.js';
import { parkInfo } from './recovery-model.js';
import { quietLeadsOf } from './quiet-lead.js';
import { producersByItem } from './run-activity.js';
import { waitCoordinator } from './wait.js';

/** What the card needs from the lead run, read once per response. */
export interface RunFacts {
  id: string;
  item_id: string;
  state: string;
  current: CurrentActivity;
  observations: ActivityObservation[];
  last_signal_at: string;
  last_signal_kind: string;
  waiting_on: WaitingOn | null;
  parked_at: string | null;
  /** A parked run whose wait has cleared (recovery-model.ts `parkInfo`). */
  resume_ready: boolean;
  producer: string | null;
  updated_at: string;
}

/**
 * The item fields the reading uses, which every surface has: Work rows, epic
 * cards, map children, 1-hop cards and the item itself. Everything else
 * (park, producer, problems) comes from `ActivityFacts`, read from the
 * database the same way for every surface, so they can't disagree (FR-010).
 */
export type ActivitySubject = Pick<ItemSummary, 'id' | 'type' | 'status' | 'lead'> & {
  wait?: ItemWait | undefined;
};

/** Everything the reading needs beyond the subject, read once per response. */
export interface ActivityFacts {
  runs: ReadonlyMap<string, RunFacts>;
  quiet?: ReadonlyMap<string, QuietLead>;
  triage: ReadonlyMap<string, Triage>;
  /** Lead runs quiet as declared (DKT-136 `checkInScan` calm): a picked-up handoff among them. */
  calm: ReadonlySet<string>;
  /** Each item's producer, and whether the story is between workers (run-activity.ts). */
  producers: ReadonlyMap<string, { name: string; between_workers: boolean }>;
}

export function activityFactsOf(
  db: Db,
  config: { liveWindowMs: number; staleAfterMs: number; producerGraceMs: number },
  now: string,
  subjects: readonly Pick<ItemSummary, 'id' | 'lead'>[],
): ActivityFacts {
  const windows: RunWindows = {
    liveWindowMs: config.liveWindowMs,
    staleAfterMs: config.staleAfterMs,
  };
  const { triage, calm } = triageOf(
    db,
    now,
    config,
    subjects.map((s) => s.id),
  );
  return {
    runs: runFactsOf(db, windows, now, leadRunIds(subjects)),
    quiet: quietLeadsOf(db, leadRunIds(subjects), now, config.staleAfterMs),
    triage,
    calm,
    producers: producersByItem(db),
  };
}

const placeholders = (n: number) => `(${Array.from({ length: n }, () => '?').join(', ')})`;

const ITEM_ID = /^[A-Z][A-Z0-9]{0,15}-\d{1,9}$/;
const itemRef = (id: string | null | undefined): string | null =>
  id && ITEM_ID.test(id) ? id : null;

const parse = <T>(json: string | null): T | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
};

/** The lead runs' facts, by run ID, in one query. */
export function runFactsOf(
  db: Db,
  windows: RunWindows,
  now: string,
  runIds: readonly string[],
): Map<string, RunFacts> {
  const out = new Map<string, RunFacts>();
  const ids = [...new Set(runIds)];
  if (ids.length === 0) return out;
  const rows = db.sqlite
    .prepare(`SELECT * FROM runs WHERE id IN ${placeholders(ids.length)}`)
    .all(...ids) as RunRow[];
  const index = rows.some((r) => r.state === 'parked') ? new BlockIndex(db) : null;
  for (const row of rows) {
    out.set(row.id, {
      id: row.id,
      item_id: row.item_id,
      state: row.state,
      current: currentActivityOf(row, windows, now),
      observations: observationsOf(row),
      last_signal_at: row.last_signal_at,
      last_signal_kind: row.last_signal_kind,
      waiting_on: parse<WaitingOn>(row.waiting_on),
      parked_at: row.parked_at,
      resume_ready: index ? parkInfo(db, row, now, index).resume_ready : false,
      producer: row.producer,
      updated_at: row.updated_at,
    });
  }
  return out;
}

/**
 * DKT-136's Problems that make a ticket actionable (BUILD_SPEC §5.53), by
 * item: a confirmed missed pickup or an overdue check-in from its scan, and a
 * failed lead run nobody picked up, each with its triage owner from the same
 * producer-first route. Read, never re-derived: `checkInScan` and
 * `checkInRoute` decide; the failed run is the Problems rule (views.ts
 * `failedRuns`: the latest lead run failed, In progress, no open lead).
 */
export interface Triage {
  kind: 'missed_pickup' | 'check_in_overdue' | 'failed_run';
  since: string;
  actor: CheckInRoute['actor'];
}

export function triageOf(
  db: Db,
  now: string,
  config: { liveWindowMs: number; staleAfterMs: number; producerGraceMs: number },
  itemIds: readonly string[],
): { triage: Map<string, Triage>; calm: Set<string> } {
  const out = new Map<string, Triage>();
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return { triage: out, calm: new Set() };
  const scan = checkInScan(db, now, config, new Set(ids));
  for (const o of scan.overdue) {
    out.set(o.run.item_id, {
      kind: o.pickup ? 'missed_pickup' : 'check_in_overdue',
      since: o.due_at,
      actor: o.route.actor,
    });
  }
  const failed = db.sqlite
    .prepare(
      `SELECT r.*, i.epic_id AS epic_id, i.project_key AS project_key FROM runs r
       JOIN items i ON i.id = r.item_id
       WHERE r.item_id IN ${placeholders(ids.length)} AND r.is_lead = 1 AND r.state = 'failed'
         AND i.status = 'progress'
         AND r.created_at = (SELECT max(r2.created_at) FROM runs r2
                             WHERE r2.item_id = r.item_id AND r2.is_lead = 1)
         AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.item_id = r.item_id AND o.is_lead = 1
                         AND o.state IN ${OPEN_STORED_SQL})`,
    )
    .all(...ids) as (RunRow & { epic_id: string | null; project_key: string })[];
  for (const r of failed) {
    if (out.has(r.item_id)) continue;
    const route = checkInRoute({
      item: r.item_id,
      producer: r.epic_id ? producerPresence(db, r.epic_id, now) : null,
      coordinator: waitCoordinator(db, r, r.project_key),
      since: r.updated_at,
      now,
      graceMs: config.producerGraceMs,
    });
    out.set(r.item_id, { kind: 'failed_run', since: r.updated_at, actor: route.actor });
  }
  return { triage: out, calm: scan.calm };
}

/** Line 2's triage owner: who checks first (DKT-136's route). */
const TRIAGE_WORDS: Record<CheckInRoute['actor'], string> = {
  producer: 'producer checking',
  coordinator: 'coordinator checking',
  owner: 'owner next',
};
const TRIAGE_ACTION: Record<CheckInRoute['actor'], string> = {
  producer: 'The epic’s producer checks first; you see it only if it stays unresolved',
  coordinator: 'The coordinator checks first; you see it only if it stays unresolved',
  owner: 'Yours: no producer or coordinator is on it',
};

/**
 * Line 1 stays whole on a 200px map card (at most 24 characters with its
 * prefix, UI_SPEC §5), so a Blocked reason has its own short words; the
 * Details row keeps the full label.
 */
const BLOCKED_WORDS: Record<BlockedReason, string> = {
  canceled: 'canceled',
  cycle: 'blocker loop',
  owner_unasked: 'ask the owner',
  stalled: 'stalled',
  no_next_step: 'no next step',
};

const LIVE_WORDS: Record<ActivityPhase, string> = {
  implementing: 'Implementing',
  checks: 'Running checks',
  ci: 'Watching PR CI',
  review: 'In review',
  handoff: 'Handing off',
  investigating: 'Investigating',
};

const WAIT_WORDS: Partial<Record<ActivityPhase, string>> = {
  ci: 'Waiting for PR CI',
  review: 'Waiting for review',
  handoff: 'Waiting on producer',
};

const KIND_WORDS: Record<CardActivityKind, string> = {
  live: 'live, observed now',
  waiting: 'a declared wait',
  overdue: 'check-in overdue',
  on_hold: 'on hold',
  queued: 'queued behind a dependency',
  blocked: 'blocked',
  unknown: 'current activity unknown',
};

const SOURCE_WORDS: Record<NonNullable<CurrentActivity['source']>, string> = {
  session: 'Session',
  orca: 'Orca',
  worker: 'Agent claim',
  coordinator: 'Coordinator',
};

const NEXT_WORDS: Record<ActivityNextActor, string> = {
  worker: 'worker next',
  producer: 'producer next',
  reviewer: 'reviewer next',
};

type Detail = CardActivity['details'][number];

/** The newest exact GitHub observation the card can cite, unless the source is out of date. */
function githubSeen(github: CardGithub | null | undefined): string | null {
  if (!github || github.stale) return null;
  const times = github.workflow_runs.map((run) => run.observed_at).sort();
  return times.at(-1) ?? null;
}

function githubDetails(github: CardGithub | null | undefined): Detail[] {
  if (!github) return [];
  if (github.stale)
    return [
      { label: 'PR checks', text: 'CI details unavailable: the GitHub source is out of date' },
    ];
  const seen = githubSeen(github);
  const state =
    github.state === 'open' ? `PR checks ${github.checks_status}` : `PR ${github.state}`;
  const details: Detail[] = [{ label: 'GitHub', text: state, ...(seen ? { at: seen } : {}) }];
  const run = github.workflow_runs.find(
    (r) => r.phase === (github.state === 'merged' ? 'main' : 'pr_head'),
  );
  if (run) {
    details.push({
      label: 'Exact CI',
      text: `${github.repo} PR #${github.number}, run ${run.run_id}, attempt ${run.attempt}, ${run.status}`,
      at: run.observed_at,
      url: `https://github.com/${github.repo}/actions/runs/${run.run_id}/attempts/${run.attempt}`,
    });
    details.push({
      label: 'CI jobs',
      text: run.jobs
        ? `${run.jobs.completed}/${run.jobs.total} completed, ${run.jobs.running} running${run.jobs.partial ? '; partial page' : ''}${run.jobs.names.length ? `; running: ${run.jobs.names.join(', ')}` : ''}`
        : 'Job details unavailable',
      at: run.jobs?.observed_at ?? run.observed_at,
    });
  }
  return details;
}

function ciLine(github: CardGithub | null | undefined): CardActivityPart | null {
  if (!github) return null;
  if (github.stale) return { text: 'CI out of date' };
  const phase = github.state === 'merged' ? 'main' : 'pr_head';
  const run = github.workflow_runs.find((entry) => entry.phase === phase);
  if (!run) return { text: 'Exact CI run unknown' };
  const prefix = `${phase === 'main' ? 'Main' : 'PR'} CI ${run.status}`;
  const count = run.jobs
    ? `${run.jobs.completed}/${run.jobs.total} jobs${run.jobs.partial ? ' (partial)' : ''}`
    : 'jobs unavailable';
  return {
    text: `${prefix} · ${count}`,
    segments: [prefix, count],
    ...(run.status === 'pending' && run.started_at ? { age: run.started_at } : {}),
  };
}

const OBSERVED_WORDS = (o: ActivityObservation): string =>
  o.state === 'idle'
    ? 'Orca reported the dispatch stopped'
    : o.source === 'orca'
      ? 'Orca saw the agent working'
      : 'The agent’s own Docket session signalled';

/** The evidence disclosure, the same everywhere the reading shows. */
function detailsOf(
  subject: ActivitySubject,
  kind: CardActivityKind,
  facts: RunFacts | undefined,
  next: CardActivityPart | undefined,
  extra: Detail[],
  github: CardGithub | null | undefined,
  now: string,
): Detail[] {
  const out: Detail[] = [
    { label: 'Status', text: `${STATUS_LABELS[subject.status]} · ${KIND_WORDS[kind]}` },
  ];
  if (facts) {
    for (const o of facts.observations)
      out.push({ label: 'Observed', text: OBSERVED_WORDS(o), at: o.at });
    if (facts.last_signal_kind !== 'session')
      out.push({
        label: 'Reported',
        text:
          facts.last_signal_kind === 'relayed'
            ? 'Relayed by its lead, not observed'
            : 'Agent report, not observed',
        at: facts.last_signal_at,
      });
    const d = facts.current.declared;
    if (d) {
      out.push({
        label: 'Declared',
        text: `${d.phase} by ${d.source === 'coordinator' ? 'the coordinator' : 'the agent'}`,
        at: d.at,
      });
      if (d.due_at)
        out.push({
          label: 'Check-in',
          text: kind === 'overdue' ? 'Passed with no signal since' : 'Expected by',
          at: d.due_at,
        });
    }
    if (facts.current.conflict)
      out.push({
        label: 'Conflict',
        text: 'Orca says the agent stopped while other evidence says it is active; neither is assumed',
      });
  }
  // Exact CI details stay ahead of optional context when the disclosure is
  // long enough to hit the bounded row limit.
  out.push(...githubDetails(github));
  out.push(...extra);
  if (next)
    out.push({
      label: 'Next',
      text: next.clock ? `${next.text} by` : next.text,
      ...(next.clock ? { at: next.clock } : {}),
    });
  const checked = { label: 'Docket checked', text: 'This reading', at: now };
  return out.length < 12 ? [...out, checked] : [...out.slice(0, 11), checked];
}

/** Line 1 text for a Held, Blocked or Queued dependency wait (§5.40). */
function dependencyLines(wait: ItemWait): {
  kind: CardActivityKind;
  text: string;
  next: string | null;
  detail: string;
} {
  const after = itemRef(wait.after);
  const on = itemRef(wait.on);
  const named = after ? `${after}${wait.more > 0 ? ` +${wait.more}` : ''}` : 'another item';
  if (wait.kind === 'held') {
    const paused = wait.reason === 'paused';
    return {
      kind: 'on_hold',
      text: paused ? 'On hold · project paused' : 'On hold · owner decision',
      next: 'owner next',
      detail: paused
        ? 'The project is paused'
        : `Held for an owner decision${on ? ` on ${on}` : ''}`,
    };
  }
  if (wait.kind === 'blocked') {
    const reason = wait.reason
      ? (BLOCKED_REASON_LABELS as Record<string, string>)[wait.reason]
      : undefined;
    return {
      kind: 'blocked',
      text: `Blocked · ${wait.reason ? BLOCKED_WORDS[wait.reason as BlockedReason] : 'dependency'}`,
      next: wait.reason === 'owner_unasked' ? 'owner next' : 'producer next',
      detail: `Blocked${on ? ` by ${on}` : ''}${reason ? `: ${reason.toLowerCase()}` : ''}`,
    };
  }
  return {
    kind: 'queued',
    text: `Queued · after ${named}`,
    next: after ? `${after} next` : null,
    detail: `Starts after ${named}`,
  };
}

/** What a deliberate hold waits on, in fixed words, and who moves it. */
function holdLines(facts: RunFacts): { text: string; next: CardActivityPart | null } {
  if (facts.state === 'needs_input')
    return { text: 'On hold · your answer', next: { text: 'owner next' } };
  if (facts.resume_ready) return { text: 'On hold · can resume', next: { text: 'worker next' } };
  const w = facts.waiting_on ?? {};
  const item = itemRef(w.items?.[0]);
  if (item) return { text: `On hold · for ${item}`, next: { text: `${item} next` } };
  if (w.items?.length) return { text: 'On hold · another item', next: null };
  if (w.orchestrator) return { text: 'On hold · coordinator', next: { text: 'coordinator next' } };
  if (w.person) return { text: 'On hold · a person', next: { text: 'person next' } };
  if (w.until) return { text: 'On hold · until a time', next: { text: 'resumes', clock: w.until } };
  if (w.wake)
    return { text: 'On hold · scheduled wake', next: { text: 'wakes', clock: w.wake.due_at } };
  return { text: 'On hold', next: facts.producer ? { text: 'producer next' } : null };
}

/** The reading for one item, or null when it has no run and no wait to describe. */
export function cardActivityOf(
  subject: ActivitySubject,
  facts: ActivityFacts,
  github: CardGithub | null | undefined,
  now: string,
): CardActivity | null {
  const { runs, triage } = facts;
  const producer = facts.producers.get(subject.id);
  const docket: CardActivityPart = { text: 'Docket', age: now };
  const make = (
    kind: CardActivityKind,
    line1: CardActivityPart,
    line2: (CardActivityPart | null)[],
    runFacts?: RunFacts,
    extra: Detail[] = [],
  ): CardActivity => {
    const parts = line2.filter((p): p is CardActivityPart => p !== null).slice(0, 3);
    const next = parts.find((p) => p.text.endsWith(' next') || p.clock !== undefined);
    return {
      kind,
      live: kind === 'live',
      line1,
      line2: parts,
      details: detailsOf(subject, kind, runFacts, next, extra, github, now),
      ...(facts.quiet?.has(subject.id) ? { quiet_lead: facts.quiet.get(subject.id)! } : {}),
    };
  };

  const lead = subject.lead;
  const leadFacts = lead ? runs.get(lead.run_id) : undefined;
  const ownFacts = leadFacts && leadFacts.item_id === subject.id ? leadFacts : undefined;
  const wait = subject.wait;

  // 1. A held project or decision, and a Blocked dependency keep their priority (§5.40).
  if (wait && wait.kind !== 'queued') {
    const dep = dependencyLines(wait);
    return make(
      dep.kind,
      { text: dep.text },
      [docket, dep.next ? { text: dep.next } : null],
      ownFacts,
      [{ label: 'Dependency', text: dep.detail }],
    );
  }

  const current = ownFacts?.current;
  const producerNext = ownFacts?.producer || producer ? { text: 'producer next' } : null;

  // 2. The run's own actionable problem: DKT-136's Blocked Problems, with their triage owner.
  const problem = triage.get(subject.id);
  if (problem && problem.kind !== 'check_in_overdue') {
    const pickup = problem.kind === 'missed_pickup';
    return make(
      'blocked',
      { text: pickup ? 'Blocked · pickup missed' : 'Blocked · run failed' },
      [{ text: 'Docket', age: problem.since }, { text: TRIAGE_WORDS[problem.actor] }],
      ownFacts,
      [
        {
          label: 'Problem',
          text: pickup
            ? 'Handoff not picked up since its check-in'
            : 'The lead run failed; nothing retries automatically',
          at: problem.since,
        },
        { label: 'Action', text: TRIAGE_ACTION[problem.actor] },
      ],
    );
  }
  if (ownFacts && current?.state === 'overdue') {
    const handoff = current.phase === 'handoff';
    // DKT-136: someone worked on the ticket since the handoff, so the producer picked it up.
    if (handoff && !problem && facts.calm.has(ownFacts.id)) {
      return make(
        'waiting',
        { text: 'Handoff picked up' },
        [
          {
            text: current.source ? SOURCE_WORDS[current.source] : 'Agent claim',
            ...(current.at ? { age: current.at } : {}),
          },
          producerNext,
        ],
        ownFacts,
        [
          {
            label: 'Action',
            text: 'Picked up: someone has worked on the ticket since the handoff',
          },
        ],
      );
    }
    const source = current.source ? SOURCE_WORDS[current.source] : 'Agent claim';
    return make(
      'overdue',
      handoff
        ? { text: 'Waiting on producer', ...(current.at ? { age: current.at } : {}) }
        : { text: 'Current activity unknown' },
      [
        { text: source, ...(current.at ? { age: current.at } : {}) },
        { text: handoff ? 'pickup late' : 'check-in late' },
      ],
      ownFacts,
      [
        {
          label: 'Action',
          text: problem
            ? TRIAGE_ACTION[problem.actor]
            : 'No producer action raised: the project is paused or the lease ran out',
        },
      ],
    );
  }

  // 3. A deliberate hold: parked, or a question for the owner.
  if (ownFacts && current?.state === 'on_hold') {
    const hold = holdLines(ownFacts);
    return make(
      'on_hold',
      { text: hold.text },
      [
        {
          text: 'Docket',
          age: ownFacts.parked_at ?? ownFacts.updated_at,
        },
        hold.next,
      ],
      ownFacts,
    );
  }

  // 4. An ordinary dependency.
  if (wait) {
    const dep = dependencyLines(wait);
    return make(
      dep.kind,
      { text: dep.text },
      [docket, dep.next ? { text: dep.next } : null],
      ownFacts,
      [{ label: 'Dependency', text: dep.detail }],
    );
  }

  // Between workers: the producer holds the story until its next worker claims it.
  if (!lead) {
    // An epic's activity is its producer's lead run; without one, its tickets speak for it.
    if (subject.type === 'Epic') return null;
    if (producer?.between_workers)
      return make('waiting', { text: 'Waiting on producer' }, [docket, { text: 'producer next' }]);
    // Handed to the owner: the review is the next step, not an unknown agent.
    if (subject.status === 'review')
      return make('waiting', { text: 'Waiting on owner review' }, [docket, { text: 'owner next' }]);
    if (subject.status === 'progress')
      return make('unknown', { text: 'Current activity unknown' }, [
        { text: 'No agent on this' },
        producerNext,
      ]);
    return null;
  }
  if (!ownFacts || !current) {
    return make('unknown', { text: 'Current activity unknown' }, [
      { text: 'No fresh source' },
      producerNext,
    ]);
  }

  const gh = githubSeen(github);
  // A recent MCP read can refresh the session signal without producing work.
  // The quiet clock's stricter observation wins over that legacy live mark.
  const quiet = facts.quiet?.get(subject.id);
  if (quiet && current.state === 'live')
    return make(
      'unknown',
      { text: 'Current activity unknown' },
      [{ text: 'Lead quiet', age: quiet.silent_since }, producerNext],
      ownFacts,
    );
  // 5. Fresh observed work: the only live mark.
  if (current.state === 'live') {
    const failedCi = github?.state === 'open' && github.checks_status === 'failed' && !github.stale;
    const phase = current.phase;
    const words =
      failedCi && (phase === null || phase === 'implementing' || phase === 'investigating')
        ? 'Fixing failed CI'
        : phase
          ? LIVE_WORDS[phase]
          : 'Working';
    const second: CardActivityPart | null =
      (phase === 'ci' || failedCi) && gh
        ? { text: 'GitHub', age: gh }
        : current.due_at
          ? { text: 'next', clock: current.due_at }
          : null;
    return make(
      'live',
      { text: `Live · ${words}` },
      [
        {
          text: current.source ? SOURCE_WORDS[current.source] : 'Session',
          ...(current.at ? { age: current.at } : {}),
        },
        second,
      ],
      ownFacts,
    );
  }
  // 6. A declared wait inside its check-in: named, sourced, no live mark.
  if (current.state === 'expected_wait' && current.phase) {
    const handoff = current.phase === 'handoff';
    const exactCi = current.phase === 'ci' ? ciLine(github) : null;
    const ciRun =
      current.phase === 'ci' && !github?.stale
        ? github?.workflow_runs.find(
            (run) => run.phase === (github.state === 'merged' ? 'main' : 'pr_head'),
          )
        : undefined;
    const source =
      current.phase === 'ci' && gh
        ? { text: 'GitHub', age: gh }
        : {
            text: current.source ? SOURCE_WORDS[current.source] : 'Agent claim',
            ...(current.at ? { age: current.at } : {}),
          };
    return make(
      'waiting',
      exactCi ?? {
        text: WAIT_WORDS[current.phase] ?? 'Waiting',
        ...(current.at ? { age: current.at } : {}),
      },
      [
        source,
        ciRun?.jobs
          ? { text: 'jobs checked', age: ciRun.jobs.observed_at ?? ciRun.observed_at }
          : null,
        current.due_at
          ? { text: handoff ? 'pickup' : 'check-in', clock: current.due_at }
          : current.next_actor
            ? { text: NEXT_WORDS[current.next_actor] }
            : null,
      ],
      ownFacts,
    );
  }
  // 7. Unknown: say what Docket last heard and from whom, never "reported" alone (FR-003).
  if (current.conflict)
    return make(
      'unknown',
      { text: 'Current activity unknown' },
      [{ text: 'Sources conflict' }, producerNext],
      ownFacts,
    );
  const declared = current.declared;
  if (declared)
    return make(
      'unknown',
      { text: 'Current activity unknown' },
      [
        { text: SOURCE_WORDS[declared.source], age: declared.at },
        // Late only in the overdue branch above: a check-in still ahead, or already met, isn't.
        declared.due_at && Date.parse(declared.due_at) > Date.parse(now)
          ? { text: 'check-in', clock: declared.due_at }
          : producerNext,
      ],
      ownFacts,
    );
  const ageMs = Date.parse(now) - Date.parse(ownFacts.last_signal_at);
  const recent = Number.isFinite(ageMs) && ageMs <= RECENT_MS;
  return make(
    'unknown',
    { text: 'Current activity unknown' },
    [
      recent
        ? {
            text: ownFacts.last_signal_kind === 'relayed' ? 'Relayed' : 'Agent report',
            age: ownFacts.last_signal_at,
          }
        : { text: 'No fresh source' },
      producerNext,
    ],
    ownFacts,
  );
}

/** A report older than this is no fresh source (the STALE_AFTER default, §5.4). */
const RECENT_MS = 30 * 60_000;

/** The lead run IDs a Work response or item detail needs. */
export function leadRunIds(subjects: readonly Pick<ItemSummary, 'lead'>[]): string[] {
  return subjects.flatMap((s) => (s.lead ? [s.lead.run_id] : []));
}

/** Work: every row and epic card, plus an epic's first live child. */
export function withCardActivity(
  work: WorkResponse,
  facts: ActivityFacts,
  github: { tickets: Map<string, CardGithub>; epics: Map<string, CardGithub> } | null,
  now: string,
): WorkResponse {
  const items = work.items.map((item) => {
    const gh = github ? (github.tickets.get(item.id) ?? null) : item.github;
    return {
      ...item,
      activity: cardActivityOf(item, facts, gh, now),
      ...(github ? { github: gh } : {}),
    };
  });
  const childActivity = new Map<string, CardActivity>();
  for (const item of items) {
    if (item.epic && item.activity?.live && !childActivity.has(item.epic)) {
      childActivity.set(item.epic, {
        ...item.activity,
        line1: {
          ...item.activity.line1,
          text: item.activity.line1.text.replace(/^Live · /, `Live · ${item.id} · `),
        },
      });
    }
  }
  const epics = work.epics.map((epic: EpicCard) => {
    const gh = github ? (github.epics.get(epic.id) ?? null) : epic.github;
    return {
      ...epic,
      activity: cardActivityOf(epic, facts, gh, now),
      child_activity: childActivity.get(epic.id) ?? null,
      ...(github ? { github: gh } : {}),
    };
  });
  return { ...work, items, epics };
}

/** Item detail: the item itself, an epic's children (its map) and the 1-hop neighbours. */
export function withDetailActivity(
  detail: ItemDetailResponse,
  facts: ActivityFacts,
  github: Map<string, CardGithub> | null,
  now: string,
): ItemDetailResponse {
  const gh = (id: string) => github?.get(id) ?? null;
  const item = detail.item;
  const subject: ActivitySubject = {
    id: item.id,
    type: item.type,
    status: item.status,
    lead: item.lead,
    ...(detail.item_wait ? { wait: detail.item_wait } : {}),
  };
  return {
    ...detail,
    card_activity: cardActivityOf(subject, facts, gh(item.id), now),
    children: detail.children.map((c) => ({
      ...c,
      activity: cardActivityOf(c, facts, gh(c.id), now),
    })),
    outside: detail.outside.map((o) => ({
      ...o,
      activity: cardActivityOf(o, facts, gh(o.id), now),
    })),
  };
}

/** Label-page map: reuse the same per-item reading as Work and the epic map. */
export function withLabelActivity(
  page: LabelPageResponse,
  facts: ActivityFacts,
  github: { tickets: Map<string, CardGithub>; epics: Map<string, CardGithub> },
  now: string,
): LabelPageResponse {
  return {
    ...page,
    by_epic: page.by_epic.map((group) => ({
      ...group,
      items: group.items.map((item) => ({
        ...item,
        activity: cardActivityOf(
          item,
          facts,
          item.type === 'Epic' ? github.epics.get(item.id) : github.tickets.get(item.id),
          now,
        ),
      })),
    })),
  };
}
