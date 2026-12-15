/** Set-based inputs for the epic headline. Callers supply facts they have already read. */
import type {
  EpicEdge,
  EpicRollup,
  Problem,
  ProjectPause,
  QuestionGroup,
  WorkflowState,
} from '@docket/shared';
import type { Config } from '../config.js';
import type { LiveQuestionSession, ReadContext } from './contracts.js';
import { epicEdges, type HeadlineEpicEdge } from './epic-edges.js';
import { unshapedByEpic } from './epic-readiness.js';
import { epicRollups, rollupFor, stalledEpics } from './epic-rollup.js';
import { midflightByEpic } from './midflight.js';
import { lostAnsweredQuestions } from './messages.js';
import { questionEntriesOf } from './questions/entries.js';
import { severalOn } from './questions/switch.js';
import { BlockIndex, windowsOf, type ItemRow } from './model.js';
import { projectPauses } from './project-pause.js';
import { DOCKET_REPO } from './production-pending.js';
import { compareKeys, releaseDetails } from './release.js';
import { openPackets, type Scoped } from './views.js';
import { workflowPageDb } from './workflow/engine.js';
import { pageWorkflowStates } from './workflow/page-states.js';
import { planningApprovalFacts, primePlanningApprovalPage } from './workflow/planning-approval.js';

export interface QuestionFact {
  id: string;
  item_id: string;
  epic_id: string;
  text: string;
  answered_at: string | null;
  read_by_agent_at: string | null;
  run_id: string | null;
  successor_reviewed_at: string | null;
  form: string | null;
  answer_choice: string | null;
  created_at: string;
  asking_session_id: string | null;
  withdrawn_at: string | null;
  item_status: string;
  item_archived_at: string | null;
}

export interface AnswerPick {
  question_id: string;
  item_id: string;
  answered_at: string;
  candidates: number;
}

/** A declared release step can coexist with unrelated owner questions. */
export function isReleaseQuestion(question: Pick<QuestionFact, 'text' | 'form'>): boolean {
  if (/^\s*release\b/i.test(question.text)) return true;
  try {
    const form = JSON.parse(question.form ?? '{}') as {
      options?: { label?: string; recommended?: boolean }[];
    };
    return (
      form.options?.some(
        (option) => option.recommended && /^\s*release\b/i.test(option.label ?? ''),
      ) ?? false
    );
  } catch {
    return false;
  }
}

interface RunFact {
  id: string;
  item_id: string;
  epic_id: string;
  state: string;
  last_signal_at: string;
  lease_expires_at: string | null;
  waiting_on: string | null;
  item_status: string;
}

/** A parked run is still holding its work; an open run is working only while
 * it has signaled recently. Quiet reporting keeps the broader run set. */
export function isWorkingRun(run: RunFact, now: string, staleAfterMs: number): boolean {
  return (
    ['open', 'needs_input', 'parked'].includes(run.state) &&
    !['done', 'canceled'].includes(run.item_status) &&
    (run.lease_expires_at === null || run.lease_expires_at > now) &&
    (run.state === 'parked' || Date.parse(run.last_signal_at) > Date.parse(now) - staleAfterMs)
  );
}

export interface ExistingHeadlineFacts {
  item?: ItemRow;
  children?: readonly ItemRow[];
  rollup?: EpicRollup;
  problems?: readonly Problem[];
  workflowState?: WorkflowState;
  unshaped?: number;
  midflight?: number;
  release?: ReturnType<typeof releaseDetails> extends Map<string, infer T> ? T : never;
  stalled?: string | null;
  pause?: ProjectPause | null;
  activeAgent?: boolean;
  packetByItem?: ReadonlyMap<
    string,
    { judgments: readonly string[]; to_verify: number; estimate: string | null; stale?: boolean }
  >;
}

export interface HeadlineReadOptions {
  config: Config;
  index?: BlockIndex;
  edges?: readonly HeadlineEpicEdge[];
  pauses?: ReadonlyMap<string, ProjectPause>;
  existing?: ReadonlyMap<string, ExistingHeadlineFacts>;
  /** The views closure owns problemSet; call it once over all missing epic rows. */
  problemsForMissing?: (
    scope: Scoped,
    knownStates: Map<string, WorkflowState>,
  ) => readonly Problem[];
  liveSessions?: () => readonly LiveQuestionSession[];
  sessionGraceMs?: number;
  /** The item page reuses the headline's chosen question for its local dialog. */
  pickByEpic?: Map<string, AnswerPick>;
}

export interface HeadlineFact {
  item: ItemRow;
  /**
   * DKT-659: the epic's one entry of questions with several questions on (null
   * when it has none); undefined while they are off, so today's counts hold.
   */
  entry?: QuestionGroup | null;
  children: readonly ItemRow[];
  rollup: EpicRollup;
  problems: readonly Problem[];
  workflowState?: WorkflowState;
  questions: readonly QuestionFact[];
  relatedReleaseQuestions: readonly QuestionFact[];
  activeAgent: boolean;
  stalled: string | null;
  release: ReturnType<typeof releaseDetails> extends Map<string, infer T> ? T : never;
  unshaped: number;
  midflight: number;
  packetByItem: ExistingHeadlineFacts['packetByItem'];
  pause: ReturnType<typeof projectPauses> extends Map<string, infer T> ? T | undefined : never;
  now: string;
  projectName: string | null;
  projectBuildsDocket: boolean;
  planningApproved: boolean;
  runs: readonly RunFact[];
  waitedFor: ReadonlyMap<
    string,
    { status: string; held: boolean; blocked: boolean; needsYou: boolean }
  >;
  staleAfterMs: number;
  canceledAt: string | null;
  canceledReason: string | null;
  releaseStepsLeft: number;
  acceptedInReview: boolean;
  futureReview: boolean;
  pick?: AnswerPick;
}

export interface HeadlineFactBatch {
  facts: ReadonlyMap<string, HeadlineFact>;
  edges: readonly EpicEdge[];
  index: BlockIndex;
  titles: ReadonlyMap<string, string>;
  looseTickets: ReadonlyMap<
    string,
    { item: ItemRow; needsYou: boolean; question: string | null; activeAgent: boolean }
  >;
}

/** Every query here takes an ID set. No recursive query or one-epic reader is called. */
export function readHeadlineFacts(
  context: ReadContext,
  epicIds: readonly string[],
  options: HeadlineReadOptions,
): HeadlineFactBatch {
  const { db, now } = context;
  const index = options.index ?? new BlockIndex(db);
  const edges = options.edges ?? epicEdges(db, {}, { index, includeMixed: true });
  const ordinaryEdges = edges.filter((edge) => !edge.mixed);
  const looseIds = [
    ...new Set(
      edges
        .filter((edge) => !edge.cleared && edge.from.startsWith('no-epic:'))
        .flatMap((edge) =>
          edge.ticket_pairs.filter((pair) => !pair.cleared).map((pair) => pair.from),
        ),
    ),
  ];
  const looseIdSet = new Set(looseIds);
  const looseWanted = JSON.stringify(looseIds);
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.cleared || edge.from.startsWith('no-epic:')) continue;
    const list = incoming.get(edge.to) ?? [];
    list.push(edge.from);
    incoming.set(edge.to, list);
  }
  const all = new Set(epicIds);
  const pending = [...all];
  while (pending.length) {
    for (const blocker of incoming.get(pending.pop()!) ?? []) {
      if (all.has(blocker)) continue;
      all.add(blocker);
      pending.push(blocker);
    }
  }
  const ids = [...all].sort();
  const wanted = JSON.stringify(ids);
  // Read the holder of every ticket waited on by a live run in this epic or
  // one of its tickets. A waited-for epic can be held through its child runs.
  const runs = db.sqlite
    .prepare(
      `WITH waited(id) AS (
         SELECT DISTINCT waiting.value FROM runs owner
         JOIN items oi ON oi.id = owner.item_id,
           json_each(CASE WHEN json_valid(owner.waiting_on) THEN owner.waiting_on ELSE '{}' END, '$.items') waiting
         WHERE (oi.id IN (SELECT value FROM json_each(?)) OR oi.epic_id IN (SELECT value FROM json_each(?)))
           AND owner.state = 'parked' AND oi.status NOT IN ('done', 'canceled')
           AND (owner.lease_expires_at IS NULL OR owner.lease_expires_at > ?)
           AND waiting.type = 'text'
       )
       SELECT r.id, r.item_id, COALESCE(i.epic_id, i.id) AS epic_id,
              r.state, r.last_signal_at, r.lease_expires_at, r.waiting_on, i.status AS item_status
       FROM runs r JOIN items i ON i.id = r.item_id
       WHERE (i.id IN (SELECT value FROM json_each(?)) OR i.epic_id IN (SELECT value FROM json_each(?))
              OR i.id IN (SELECT value FROM json_each(?))
              OR i.id IN (SELECT id FROM waited) OR i.epic_id IN (SELECT id FROM waited))
       ORDER BY r.last_signal_at DESC`,
    )
    .all(wanted, wanted, now, wanted, wanted, looseWanted) as RunFact[];
  const epicIdSet = new Set(ids);
  const waitedIds = new Set<string>();
  for (const run of runs) {
    if (
      run.state !== 'parked' ||
      !epicIdSet.has(run.epic_id) ||
      ['done', 'canceled'].includes(run.item_status) ||
      (run.lease_expires_at !== null && run.lease_expires_at <= now)
    )
      continue;
    try {
      const items = (JSON.parse(run.waiting_on ?? '{}') as { items?: unknown }).items;
      if (Array.isArray(items))
        for (const id of items) if (typeof id === 'string') waitedIds.add(id);
    } catch {
      /* Invalid old wait data cannot identify a ticket. */
    }
  }
  const waitedWanted = JSON.stringify([...waitedIds]);
  const dependentIds = [
    ...new Set(
      edges
        .filter((edge) => !edge.cleared && all.has(edge.from) && !edge.to.startsWith('no-epic:'))
        .map((edge) => edge.to),
    ),
  ];
  const titles = new Map(
    dependentIds.length
      ? (
          db.sqlite
            .prepare('SELECT id, title FROM items WHERE id IN (SELECT value FROM json_each(?))')
            .all(JSON.stringify(dependentIds)) as { id: string; title: string }[]
        ).map((row) => [row.id, row.title] as const)
      : [],
  );
  const missingItems = ids.filter((id) => !options.existing?.get(id)?.item);
  const missingChildren = ids.filter((id) => !options.existing?.get(id)?.children);
  const rows =
    missingItems.length || missingChildren.length || looseIds.length || waitedIds.size
      ? (db.sqlite
          .prepare(
            `SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))
             OR epic_id IN (SELECT value FROM json_each(?))
             OR id IN (SELECT value FROM json_each(?))
             OR id IN (SELECT value FROM json_each(?))`,
          )
          .all(
            JSON.stringify(missingItems),
            JSON.stringify(missingChildren),
            looseWanted,
            waitedWanted,
          ) as ItemRow[])
      : [];
  const items = new Map<string, ItemRow>();
  const looseItems = new Map<string, ItemRow>();
  const children = new Map<string, ItemRow[]>();
  const childIds = new Map<string, Set<string>>();
  const waitedItems = new Map<string, ItemRow>();
  for (const [id, fact] of options.existing ?? []) {
    if (!all.has(id)) continue;
    if (fact.item) items.set(id, fact.item);
    if (fact.children) {
      children.set(id, [...fact.children]);
      childIds.set(id, new Set(fact.children.map((child) => child.id)));
    }
  }
  for (const row of rows) {
    if (row.type === 'Epic') items.set(row.id, row);
    if (looseIdSet.has(row.id)) looseItems.set(row.id, row);
    if (waitedIds.has(row.id)) waitedItems.set(row.id, row);
    if (row.epic_id && all.has(row.epic_id)) {
      const seen = childIds.get(row.epic_id) ?? new Set<string>();
      const list = children.get(row.epic_id) ?? [];
      if (!seen.has(row.id)) {
        list.push(row);
        seen.add(row.id);
      }
      childIds.set(row.epic_id, seen);
      children.set(row.epic_id, list);
    }
  }
  const notProvided = ids.filter((id) => !options.existing?.get(id)?.rollup);
  const rollupRows = notProvided
    .flatMap((id) => [items.get(id), ...(children.get(id) ?? [])])
    .filter((row): row is ItemRow => !!row);
  const scope: Scoped = {
    db,
    now,
    windows: windowsOf(options.config),
    index,
    items: new Map(rollupRows.map((row) => [row.id, row])),
    inScope: (key) => !!key,
  };
  // Work has already read these problems for every epic on its page. Only a
  // newly reached upstream epic needs the broader read.
  const existingProblems =
    ids.length && ids.every((id) => options.existing?.has(id))
      ? options.existing?.get(ids[0]!)?.problems
      : undefined;
  const knownProblemStates = new Map(
    ids.flatMap((id) => {
      const state = options.existing?.get(id)?.workflowState;
      return state ? [[id, state] as const] : [];
    }),
  );
  const missingProblems = rollupRows.length
    ? (existingProblems ?? options.problemsForMissing?.(scope, knownProblemStates) ?? [])
    : [];
  const rollups = rollupRows.length
    ? epicRollups(scope, options.config, missingProblems)
    : new Map();
  const runsByEpic = new Map<string, RunFact[]>();
  const active = new Set<string>();
  const heldItems = new Set<string>();
  for (const run of runs) {
    const list = runsByEpic.get(run.epic_id) ?? [];
    list.push(run);
    runsByEpic.set(run.epic_id, list);
    if (isWorkingRun(run, now, options.config.staleAfterMs)) {
      active.add(run.epic_id);
      heldItems.add(run.item_id);
    }
  }
  const waitedFor = new Map<
    string,
    { status: string; held: boolean; blocked: boolean; needsYou: boolean }
  >(
    [...waitedItems].map(
      ([id, item]) =>
        [
          id,
          {
            status: item.status,
            held: heldItems.has(id) || (item.type === 'Epic' && active.has(id)),
            blocked: index.state(id, now).blocked,
            needsYou: false,
          },
        ] as const,
    ),
  );
  const states = pageWorkflowStates(
    db,
    ids.filter((id) => {
      const status = items.get(id)?.status;
      return (
        (status === 'progress' || status === 'review' || (status === 'ready' && active.has(id))) &&
        !options.existing?.get(id)?.workflowState
      );
    }),
    now,
    options.config,
  );
  for (const [id, fact] of options.existing ?? []) {
    if (fact.workflowState) states.set(id, fact.workflowState);
  }
  const missingUnshaped = ids.filter((id) => options.existing?.get(id)?.unshaped === undefined);
  const unshaped = missingUnshaped.length ? unshapedByEpic(db, missingUnshaped) : new Map();
  const midflight = midflightByEpic(
    db,
    ids.filter((id) => options.existing?.get(id)?.midflight === undefined),
  );
  const missingRelease = ids.filter((id) => !options.existing?.get(id)?.release);
  const releases = missingRelease.length ? releaseDetails(db, missingRelease) : new Map();
  const pauses = options.pauses ?? projectPauses(db);
  const canHoldAnotherEpic = new Set(
    edges.filter((edge) => !edge.cleared).map((edge) => edge.from),
  );
  const missingStalledIds = ids.filter(
    (id) => canHoldAnotherEpic.has(id) && options.existing?.get(id)?.stalled === undefined,
  );
  const stalled = options.problemsForMissing
    ? new Map(
        missingProblems
          .filter((problem) => problem.kind === 'stalled_chain' && problem.item_id)
          .map((problem) => [problem.item_id!, problem.reason]),
      )
    : missingStalledIds.length
      ? stalledEpics(db, options.config, now, missingStalledIds, ordinaryEdges, states)
      : new Map<string, string>();
  const packetIds = [
    ...new Set([
      ...looseIds,
      ...waitedIds,
      ...ids.flatMap((id) => [
        id,
        ...(options.existing?.get(id)?.packetByItem
          ? []
          : (children.get(id) ?? []).map((child) => child.id)),
      ]),
    ]),
  ];
  const packets = packetIds.length ? openPackets(db, packetIds) : new Map();
  const questions = db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, COALESCE(i.epic_id, i.id) AS epic_id, q.text,
              q.answered_at, q.read_by_agent_at, q.run_id, q.successor_reviewed_at,
              q.form, q.answer_choice, q.created_at, q.asking_session_id,
              q.withdrawn_at, i.status AS item_status, i.archived_at AS item_archived_at
       FROM questions q JOIN items i ON i.id = q.item_id
       WHERE (i.id IN (SELECT value FROM json_each(?)) OR i.epic_id IN (SELECT value FROM json_each(?))
              OR i.id IN (SELECT value FROM json_each(?))
              OR i.id IN (SELECT value FROM json_each(?)))
         AND q.withdrawn_at IS NULL
       ORDER BY q.created_at DESC, q.id DESC`,
    )
    .all(wanted, wanted, looseWanted, waitedWanted) as QuestionFact[];
  const ownerWaitIds = new Set([
    ...packets.keys(),
    ...questions.filter((question) => !question.answered_at).map((question) => question.item_id),
  ]);
  for (const id of waitedIds) {
    const target = waitedFor.get(id);
    if (target && ownerWaitIds.has(id)) waitedFor.set(id, { ...target, needsYou: true });
  }
  const possiblePicks = questions.filter(
    (q) =>
      q.run_id === null &&
      q.asking_session_id !== null &&
      q.answered_at !== null &&
      q.read_by_agent_at === null &&
      q.item_archived_at === null &&
      items.get(q.epic_id)?.status !== 'done' &&
      !['done', 'canceled'].includes(q.item_status),
  );
  const picks = new Map<string, AnswerPick>();
  if (possiblePicks.length && options.liveSessions) {
    for (const answer of lostAnsweredQuestions(
      db,
      possiblePicks,
      options.liveSessions(),
      now,
      options.sessionGraceMs,
    )) {
      if (!answer.candidates || picks.has(answer.epic_id)) continue;
      const pick = {
        question_id: answer.id,
        item_id: answer.item_id,
        answered_at: answer.answered_at!,
        candidates: answer.candidates,
      };
      picks.set(answer.epic_id, pick);
      options.pickByEpic?.set(answer.epic_id, pick);
    }
  }
  const questionsByEpic = new Map<string, QuestionFact[]>();
  for (const question of questions) {
    const list = questionsByEpic.get(question.epic_id) ?? [];
    list.push(question);
    questionsByEpic.set(question.epic_id, list);
  }
  // A release answer on one epic may explicitly cover another epic. Read once for the batch.
  const relatedByEpic = new Map<string, QuestionFact[]>();
  const releaseQuestions = db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, i.id AS epic_id, q.text, q.answered_at,
            q.read_by_agent_at, q.run_id, q.successor_reviewed_at, q.form, q.answer_choice, q.created_at,
            i.owner_steps
     FROM questions q JOIN items i ON i.id = q.item_id
     WHERE i.type = 'Epic' AND q.withdrawn_at IS NULL
     ORDER BY q.created_at DESC, q.id DESC`,
    )
    .all() as (QuestionFact & { owner_steps: string | null })[];
  const unfinishedSources = new Set(
    (
      (releaseQuestions.length
        ? db.sqlite
            .prepare(
              `SELECT DISTINCT epic_id FROM items WHERE epic_id IN (SELECT value FROM json_each(?))
       AND type <> 'Release' AND archived_at IS NULL AND status NOT IN ('done', 'canceled')`,
            )
            .all(JSON.stringify(releaseQuestions.map((q) => q.epic_id)))
        : []) as { epic_id: string }[]
    ).map((row) => row.epic_id),
  );
  for (const question of releaseQuestions) {
    if (unfinishedSources.has(question.epic_id)) continue;
    let release = false;
    try {
      release = (
        JSON.parse(question.owner_steps ?? '[]') as { kind?: string; target?: string }[]
      ).some((step) => step.kind === 'release_review' && step.target !== 'production_smoke');
    } catch {
      /* invalid old steps cannot prove a release question */
    }
    if (!release || !isReleaseQuestion(question)) continue;
    for (const target of new Set(question.text.match(/[A-Za-z][A-Za-z0-9]*-\d+/g) ?? [])) {
      if (target === question.epic_id || !all.has(target)) continue;
      const list = relatedByEpic.get(target) ?? [];
      list.push(question);
      relatedByEpic.set(target, list);
    }
  }
  const projectFacts = new Map(
    (
      db.sqlite
        .prepare(
          'SELECT p.key, p.name, g.github_repo FROM projects p LEFT JOIN project_git g ON g.project_key = p.key',
        )
        .all() as { key: string; name: string; github_repo: string | null }[]
    ).map((project) => [project.key, project] as const),
  );
  // Only an active Planning epic needs approval to choose its headline.
  // Prime the whole set with five fixed queries when one is present.
  const planningIds = ids.filter((id) => items.get(id)?.status === 'planning' && active.has(id));
  const planningIdSet = new Set(planningIds);
  const approvalDb = planningIds.length ? workflowPageDb(db) : null;
  if (approvalDb) primePlanningApprovalPage(approvalDb, planningIds);
  const canceled = new Map<string, { at: string; reason: string | null; actor_kind: string }>();
  const canceledIds = ids.filter((id) => items.get(id)?.status === 'canceled');
  for (const event of (canceledIds.length
    ? db.sqlite
        .prepare(
          `SELECT item_id, at, actor_kind, json_extract(data, '$.reason') AS reason FROM events
     WHERE type = 'item.status_changed' AND json_extract(data, '$.status.new') = 'canceled'
       AND item_id IN (SELECT value FROM json_each(?)) ORDER BY seq DESC`,
        )
        .all(JSON.stringify(canceledIds))
    : []) as { item_id: string; at: string; reason: string | null; actor_kind: string }[]) {
    if (!canceled.has(event.item_id)) canceled.set(event.item_id, event);
  }
  const releaseStepsLeft = new Map(
    (
      db.sqlite
        .prepare(
          `SELECT item_id, count(*) AS n FROM work_steps
       WHERE item_id IN (SELECT value FROM json_each(?)) AND state NOT IN ('done', 'skipped')
       GROUP BY item_id`,
        )
        .all(wanted) as { item_id: string; n: number }[]
    ).map((row) => [row.item_id, row.n]),
  );
  // Both flags are set membership checks over the same epic batch. One query
  // restores the 33-query reader bound after DKT-538 added the review check.
  const reviewSignals = db.sqlite
    .prepare(
      `SELECT DISTINCT p.item_id AS epic_id, 'accepted' AS kind
       FROM review_decisions r JOIN packets p ON p.id = r.packet_id
       WHERE p.item_id IN (SELECT value FROM json_each(?)) AND p.state = 'decided'
         AND r.kind = 'approve'
         AND p.round = (SELECT max(latest.round) FROM packets latest WHERE latest.item_id = p.item_id)
         AND NOT EXISTS (
           SELECT 1 FROM review_decisions unresolved
           WHERE unresolved.packet_id = p.id AND unresolved.kind IN ('changes', 'defer')
         )
       UNION ALL
       SELECT DISTINCT COALESCE(i.epic_id, i.id) AS epic_id, 'future' AS kind
       FROM hr_items h JOIN items i ON i.id = h.item_id
       WHERE (i.id IN (SELECT value FROM json_each(?)) OR i.epic_id IN (SELECT value FROM json_each(?)))
         AND h.state = 'declared'`,
    )
    .all(wanted, wanted, wanted) as { epic_id: string; kind: 'accepted' | 'future' }[];
  const acceptedInReview = new Set(
    reviewSignals.filter((row) => row.kind === 'accepted').map((row) => row.epic_id),
  );
  const futureReview = new Set(
    reviewSignals.filter((row) => row.kind === 'future').map((row) => row.epic_id),
  );
  const entries = severalOn(db)
    ? new Map(questionEntriesOf(context, options, ids).map((g) => [g.item_id, g]))
    : null;
  const facts = new Map<string, HeadlineFact>();
  for (const id of ids) {
    const item = items.get(id);
    if (!item) continue;
    const existing = options.existing?.get(id);
    facts.set(id, {
      item,
      children: children.get(id) ?? [],
      rollup: existing?.rollup ?? rollupFor(rollups, id),
      problems: existing?.problems ?? missingProblems,
      workflowState: existing?.workflowState ?? states.get(id),
      questions: questionsByEpic.get(id) ?? [],
      ...(entries ? { entry: entries.get(id) ?? null } : {}),
      relatedReleaseQuestions: relatedByEpic.get(id) ?? [],
      // The supplied activity flag may count a quiet but leased run.
      activeAgent: active.has(id),
      stalled: existing?.stalled !== undefined ? existing.stalled : (stalled.get(id) ?? null),
      release: existing?.release ?? releases.get(id)!,
      unshaped: existing?.unshaped ?? unshaped.get(id)?.length ?? 0,
      midflight: existing?.midflight ?? midflight.get(id)?.added.length ?? 0,
      // The headline opens the first of these: the epic's own, else the oldest ticket's.
      packetByItem: new Map(
        [id, ...(children.get(id) ?? []).map((child) => child.id)]
          .flatMap((itemId) => {
            const packet = packets.get(itemId) ?? existing?.packetByItem?.get(itemId);
            return packet ? [[itemId, packet] as const] : [];
          })
          .sort(([x], [y]) => Number(y === id) - Number(x === id) || compareKeys(x, y)),
      ),
      pause:
        existing?.pause === null ? undefined : (existing?.pause ?? pauses.get(item.project_key)),
      now,
      projectName: projectFacts.get(item.project_key)?.name ?? null,
      projectBuildsDocket:
        projectFacts.get(item.project_key)?.github_repo?.toLowerCase() === DOCKET_REPO,
      planningApproved:
        !!approvalDb &&
        planningIdSet.has(id) &&
        planningApprovalFacts(approvalDb, id).approval_current,
      runs: runsByEpic.get(id) ?? [],
      waitedFor,
      staleAfterMs: options.config.staleAfterMs,
      canceledAt: canceled.get(id)?.at ?? null,
      canceledReason:
        canceled.get(id)?.actor_kind === 'owner' ? (canceled.get(id)?.reason ?? null) : null,
      releaseStepsLeft: releaseStepsLeft.get(id) ?? 0,
      acceptedInReview: acceptedInReview.has(id),
      futureReview: futureReview.has(id),
      ...(picks.has(id) ? { pick: picks.get(id)! } : {}),
    });
  }
  const looseTickets = new Map(
    [...looseItems].map(([id, item]) => {
      const question = questionsByEpic.get(id)?.find((q) => !q.answered_at)?.text ?? null;
      return [
        id,
        {
          item,
          needsYou: !!question || packets.has(id),
          question,
          activeAgent: active.has(id),
        },
      ] as const;
    }),
  );
  return { facts, edges, index, titles, looseTickets };
}
