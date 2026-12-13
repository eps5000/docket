/** Set-based inputs for the epic headline. Callers supply facts they have already read. */
import type { EpicEdge, EpicRollup, Problem, ProjectPause, WorkflowState } from '@docket/shared';
import type { Config } from '../config.js';
import type { ReadContext } from './contracts.js';
import { epicEdges } from './epic-edges.js';
import { unshapedByEpic } from './epic-readiness.js';
import { epicRollups, rollupFor, stalledEpics } from './epic-rollup.js';
import { midflightByEpic } from './midflight.js';
import { BlockIndex, OPEN_STORED_SQL, windowsOf, type ItemRow } from './model.js';
import { projectPauses } from './project-pause.js';
import { releaseDetails } from './release.js';
import { openPackets, type Scoped } from './views.js';
import { pageWorkflowStates } from './workflow/page-states.js';

interface QuestionFact {
  id: string;
  item_id: string;
  epic_id: string;
  text: string;
  answered_at: string | null;
  read_by_agent_at: string | null;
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
    { judgments: readonly string[]; to_verify: number; estimate: string | null }
  >;
}

export interface HeadlineReadOptions {
  config: Config;
  index?: BlockIndex;
  edges?: readonly EpicEdge[];
  pauses?: ReadonlyMap<string, ProjectPause>;
  existing?: ReadonlyMap<string, ExistingHeadlineFacts>;
  /** The views closure owns problemSet; call it once over all missing epic rows. */
  problemsForMissing?: (scope: Scoped) => readonly Problem[];
}

export interface HeadlineFact {
  item: ItemRow;
  children: readonly ItemRow[];
  rollup: EpicRollup;
  problems: readonly Problem[];
  workflowState?: WorkflowState;
  questions: readonly QuestionFact[];
  activeAgent: boolean;
  stalled: string | null;
  release: ReturnType<typeof releaseDetails> extends Map<string, infer T> ? T : never;
  unshaped: number;
  midflight: number;
  packetByItem: ExistingHeadlineFacts['packetByItem'];
  pause: ReturnType<typeof projectPauses> extends Map<string, infer T> ? T | undefined : never;
}

export interface HeadlineFactBatch {
  facts: ReadonlyMap<string, HeadlineFact>;
  edges: readonly EpicEdge[];
  index: BlockIndex;
  titles: ReadonlyMap<string, string>;
}

/** Every query here takes an ID set. No recursive query or one-epic reader is called. */
export function readHeadlineFacts(
  context: ReadContext,
  epicIds: readonly string[],
  options: HeadlineReadOptions,
): HeadlineFactBatch {
  const { db, now } = context;
  const index = options.index ?? new BlockIndex(db);
  const edges = options.edges ?? epicEdges(db, {}, { index });
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.cleared) continue;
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
  const dependentIds = [
    ...new Set(edges.filter((edge) => !edge.cleared && all.has(edge.from)).map((edge) => edge.to)),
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
    missingItems.length || missingChildren.length
      ? (db.sqlite
          .prepare(
            `SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))
             OR epic_id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(missingItems), JSON.stringify(missingChildren)) as ItemRow[])
      : [];
  const items = new Map<string, ItemRow>();
  const children = new Map<string, ItemRow[]>();
  for (const [id, fact] of options.existing ?? []) {
    if (!all.has(id)) continue;
    if (fact.item) items.set(id, fact.item);
    if (fact.children) children.set(id, [...fact.children]);
  }
  for (const row of rows) {
    if (row.type === 'Epic') items.set(row.id, row);
    if (row.epic_id && all.has(row.epic_id)) {
      const list = children.get(row.epic_id) ?? [];
      list.push(row);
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
  const missingProblems = rollupRows.length ? (options.problemsForMissing?.(scope) ?? []) : [];
  const rollups = rollupRows.length
    ? epicRollups(scope, options.config, missingProblems)
    : new Map();
  const states = pageWorkflowStates(
    db,
    ids.filter((id) => !options.existing?.get(id)?.workflowState),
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
  const stalled = stalledEpics(
    db,
    options.config,
    now,
    ids.filter((id) => options.existing?.get(id)?.stalled === undefined),
    edges,
    states,
  );
  const packetIds = ids
    .filter((id) => !options.existing?.get(id)?.packetByItem)
    .flatMap((id) => (children.get(id) ?? []).map((child) => child.id));
  const packets = packetIds.length ? openPackets(db, packetIds) : new Map();
  const wanted = JSON.stringify(ids);
  const questions = db.sqlite
    .prepare(
      `SELECT q.id, q.item_id, COALESCE(i.epic_id, i.id) AS epic_id, q.text,
              q.answered_at, q.read_by_agent_at
       FROM questions q JOIN items i ON i.id = q.item_id
       WHERE (i.id IN (SELECT value FROM json_each(?)) OR i.epic_id IN (SELECT value FROM json_each(?)))
         AND q.withdrawn_at IS NULL
       ORDER BY q.created_at DESC, q.id DESC`,
    )
    .all(wanted, wanted) as QuestionFact[];
  const questionsByEpic = new Map<string, QuestionFact[]>();
  for (const question of questions) {
    const list = questionsByEpic.get(question.epic_id) ?? [];
    list.push(question);
    questionsByEpic.set(question.epic_id, list);
  }
  const live = db.sqlite
    .prepare(
      `SELECT DISTINCT COALESCE(i.epic_id, i.id) AS epic_id
       FROM runs r JOIN items i ON i.id = r.item_id
       WHERE r.state IN ${OPEN_STORED_SQL}
         AND (r.lease_expires_at > ? OR r.lease_expires_at IS NULL)
         AND (i.id IN (SELECT value FROM json_each(?)) OR i.epic_id IN (SELECT value FROM json_each(?)))`,
    )
    .all(now, wanted, wanted) as { epic_id: string }[];
  const active = new Set(live.map((row) => row.epic_id));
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
      activeAgent: existing?.activeAgent ?? active.has(id),
      stalled: existing?.stalled !== undefined ? existing.stalled : (stalled.get(id) ?? null),
      release: existing?.release ?? releases.get(id)!,
      unshaped: existing?.unshaped ?? unshaped.get(id)?.length ?? 0,
      midflight: existing?.midflight ?? midflight.get(id)?.added.length ?? 0,
      packetByItem: existing?.packetByItem ?? packets,
      pause:
        existing?.pause === null ? undefined : (existing?.pause ?? pauses.get(item.project_key)),
    });
  }
  return { facts, edges, index, titles };
}
