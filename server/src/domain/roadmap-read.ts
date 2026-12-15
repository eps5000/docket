/**
 * The roadmap read (DKT-292 S2; BUILD_SPEC §5.65, §7): bounded ranked and
 * candidate pages over the one global order, and the one deterministic
 * selector that says which epic to start next.
 *
 * Pure read functions over a {@link ReadContext}: no service, no write, no
 * event. Cost is bounded by the page limit and the epics the selector must
 * pass before the first eligible one, never by the number of items or events:
 * every query is keyed by the unique `roadmap_entries.rank` index, the
 * `items_roadmap_candidates` index or an epic ID list (`json_each`), and the
 * workflow facts come from the existing batched page evaluator. Nothing here
 * scans events or issues a query per epic.
 */
import {
  NEXT_TO_START_REASON,
  ROADMAP_BLOCKER_PREVIEW,
  ToolError,
  type NextToStart,
  type RoadmapCandidate,
  type RoadmapQuery,
  type RoadmapRead,
  type RoadmapRow,
  type Status,
  type WorkflowState,
} from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { ReadContext } from './contracts.js';
import { QuestionFactsCache, type KeepsQuestionFacts } from './questions/state.js';
import { epicEdges } from './epic-edges.js';
import { epicHeadlines, listHeadline } from './epic-headline-read.js';
import type { ExistingHeadlineFacts, HeadlineReadOptions } from './epic-headline-facts.js';
import { stalledEpics } from './epic-rollup.js';
import { BlockIndex, OPEN_STORED_SQL } from './model.js';
import { projectPauses } from './project-pause.js';
import { definitionFor } from './workflow/definition-for.js';
import { evaluate, workflowPageDb } from './workflow/engine.js';
import { pageTicketFacts } from './workflow/facts.js';
import { primeParentOwnerPage } from './workflow/page-states.js';
import { primePlanningApprovalPage } from './workflow/planning-approval.js';

type WorkflowStates = Map<string, WorkflowState>;

/** Ranked epics the selector examines per batch before it stops at the first eligible one. */
const SELECTOR_CHUNK = 50;
/** Epics whose workflow state the selector evaluates together after the cheap exclusions. */
const SELECTOR_EVALUATE = 4;

interface EpicRow {
  id: string;
  project_key: string;
  title: string;
  status: Status;
  archived_at: string | null;
  status_pin: string | null;
  producer: string | null;
  rank: number;
}

type ProducerState = RoadmapRow['producer'];

// ---- Cursors ----

/**
 * `['r', revision, last rank, project]` and `['c', revision, created_at, id, project]`,
 * base64url JSON. The project is the filter the page was read under: a cursor cut under
 * one filter would skip or repeat rows under another.
 */
type Cursor = ['r', number, number, string] | ['c', number, string, string, string];

const encode = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');

function decode(raw: string, kind: Cursor[0], field: string, project: string): Cursor {
  const bad = () =>
    new ToolError('validation', `${field} isn't a roadmap cursor; start again without it.`, {
      details: { field },
    });
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw bad();
  }
  if (!Array.isArray(value) || value[0] !== kind || !Number.isInteger(value[1])) throw bad();
  if (kind === 'r') {
    if (value.length !== 4 || !Number.isInteger(value[2]) || (value[2] as number) < 0) throw bad();
  } else if (value.length !== 5 || typeof value[2] !== 'string' || typeof value[3] !== 'string') {
    throw bad();
  }
  const scope = value[value.length - 1];
  if (typeof scope !== 'string') throw bad();
  // Review X2: refuse a cursor read under another filter, never resume it silently.
  if (scope !== project)
    throw new ToolError(
      'validation',
      `${field} was issued for project ${scope}, not ${project}; start again without it.`,
      { details: { field, cursor_project: scope, project } },
    );
  return value as Cursor;
}

/** A cursor cut at another revision would skip or repeat rows: refuse it, naming the current one. */
function checkRevision(cursor: Cursor, revision: number): void {
  if (cursor[1] === revision) return;
  throw new ToolError(
    'conflict',
    'The roadmap order changed since this page was read. Reload it from the top.',
    { current: { revision } },
  );
}

// ---- Shared reads ----

const revisionOf = (db: Db): number =>
  (
    db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
      revision: number;
    }
  ).revision;

/** One project's ranked epics, in global rank order, after `afterRank`. */
function rankedAfter(db: Db, project: string, afterRank: number, limit: number): EpicRow[] {
  return db.sqlite
    .prepare(
      `SELECT i.id, i.project_key, i.title, i.status, i.archived_at, i.status_pin, i.producer, e.rank
       FROM roadmap_entries e JOIN items i ON i.id = e.epic_id
       WHERE e.rank > ? AND (? = 'all' OR i.project_key = ?)
       ORDER BY e.rank LIMIT ?`,
    )
    .all(afterRank, project, project, limit) as EpicRow[];
}

const jsonIds = (rows: readonly { id: string }[]) => JSON.stringify(rows.map((r) => r.id));

/** The producer of each epic, three batched reads: recorded, open epic lead, newest ticket run. */
function producersOf(db: Db, epics: readonly EpicRow[]): Map<string, ProducerState> {
  const out = new Map<string, ProducerState>();
  if (!epics.length) return out;
  const ids = jsonIds(epics);
  for (const e of epics) if (e.producer) out.set(e.id, { state: 'recorded', label: e.producer });
  for (const r of db.sqlite
    .prepare(
      `SELECT r.item_id, r.label FROM runs r
       WHERE r.is_lead = 1 AND r.state IN ${OPEN_STORED_SQL}
         AND r.item_id IN (SELECT value FROM json_each(?))
       ORDER BY r.created_at DESC, r.id DESC`,
    )
    .all(ids) as { item_id: string; label: string | null }[]) {
    if (out.has(r.item_id)) continue;
    out.set(r.item_id, {
      state: 'epic_lead',
      ...(r.label?.trim() ? { label: r.label } : {}),
    });
  }
  for (const r of db.sqlite
    .prepare(
      `SELECT t.epic_id, r.producer FROM runs r JOIN items t ON t.id = r.item_id
       WHERE t.epic_id IN (SELECT value FROM json_each(?))
         AND r.producer IS NOT NULL AND trim(r.producer) != ''
       ORDER BY r.created_at DESC, r.id DESC`,
    )
    .all(ids) as { epic_id: string; producer: string }[]) {
    if (!out.has(r.epic_id)) out.set(r.epic_id, { state: 'ticket_run', label: r.producer });
  }
  return out;
}

/**
 * The engine's state of each epic, over the batched page readers
 * (`pageTicketFacts`, the approval prime, one prepared-statement cache). It is
 * the page evaluator of workflow/page-states.ts without the state token: the
 * token sums event sequences over every ticket of the epic, which this read
 * never returns, so it isn't computed.
 */
function statesOf(
  r: ReadContext & KeepsQuestionFacts,
  config: Config | undefined,
  epics: readonly EpicRow[],
): WorkflowStates {
  const states: WorkflowStates = new Map();
  if (!epics.length) return states;
  const ids = epics.map((e) => e.id);
  try {
    const pageDb = workflowPageDb(r.db);
    // DKT-756: each question's facts once for the read, or for these epics.
    const questionFacts = r.questionFacts ?? new QuestionFactsCache();
    primePlanningApprovalPage(pageDb, ids);
    const snapshots = pageTicketFacts(r.db, ids, true, undefined, r.now, questionFacts);
    const owners = new Map<string, WorkflowState['next_owner']>();
    primeParentOwnerPage(pageDb, snapshots, owners, undefined, questionFacts);
    const definitions = new Map<string, ReturnType<typeof definitionFor>>();
    for (const e of epics) {
      let definition = definitions.get(e.project_key);
      if (!definition) {
        definition = definitionFor(pageDb, e.project_key);
        definitions.set(e.project_key, definition);
      }
      // `config` only gates Release-phase facts; without it those read as unmet, never as met.
      states.set(
        e.id,
        evaluate(pageDb, e.id, r.now, {
          config: config as Config,
          snapshot: snapshots.get(e.id),
          token_seq: 0,
          owner_cache: owners,
          definition,
          question_facts: questionFacts,
        }),
      );
    }
  } catch {
    // An epic the engine can't evaluate is unknown, never guessed.
    return new Map();
  }
  return states;
}

// ---- Rows ----

const workflowOf = (states: WorkflowStates, id: string): RoadmapRow['workflow_state'] => {
  const s = states.get(id);
  return s
    ? {
        phase: s.phase,
        substatus: s.substatus,
        next_owner: s.next_owner,
        next_action: s.next_action,
      }
    : null;
};

/** Epic ID → its tickets' counts, one query for the page. */
function progressOf(
  db: Db,
  index: BlockIndex,
  epics: readonly EpicRow[],
): Map<string, RoadmapRow['progress']> {
  const out = new Map<string, RoadmapRow['progress']>();
  for (const e of epics) out.set(e.id, { done: 0, total: 0, active: 0, queued: 0, blocked: 0 });
  if (!epics.length) return out;
  for (const t of db.sqlite
    .prepare(
      `SELECT id, epic_id, status FROM items
       WHERE epic_id IN (SELECT value FROM json_each(?)) AND archived_at IS NULL
         AND type != 'Epic' AND status != 'canceled'`,
    )
    .all(jsonIds(epics)) as { id: string; epic_id: string; status: Status }[]) {
    const p = out.get(t.epic_id)!;
    p.total++;
    if (t.status === 'done') {
      p.done++;
      continue;
    }
    if (index.state(t.id).blocked) p.blocked++;
    else if (t.status === 'progress' || t.status === 'review') p.active++;
    else if (t.status === 'ready') p.queued++;
  }
  return out;
}

function rowsOf(
  r: ReadContext & KeepsQuestionFacts,
  config: Config | undefined,
  epics: readonly EpicRow[],
  candidateIds: readonly string[],
  index: BlockIndex,
  pauses: ReturnType<typeof projectPauses>,
  headlineOptions?: Pick<
    HeadlineReadOptions,
    'problemsForMissing' | 'liveSessions' | 'sessionGraceMs'
  >,
): { rows: RoadmapRow[]; headlines: ReturnType<typeof epicHeadlines> } {
  const states = statesOf(r, config, epics);
  const stalled = config
    ? stalledEpics(
        r.db,
        config,
        r.now,
        epics.map((epic) => epic.id),
        epicEdges(
          r.db,
          {
            project:
              epics.length > 0 && epics.every((e) => e.project_key === epics[0]!.project_key)
                ? epics[0]!.project_key
                : undefined,
          },
          { index },
        ),
        states,
      )
    : new Map<string, string>();
  const partialGraph =
    epics.length > 0 && epics.every((epic) => epic.project_key === epics[0]!.project_key);
  const existing = new Map<string, ExistingHeadlineFacts>(
    epics.map((epic) => [
      epic.id,
      {
        workflowState: states.get(epic.id),
        // This list's stalled read uses project edges for a one-project page.
        // The headline follows the full chain and must fetch its own global edges.
        ...(!partialGraph ? { stalled: stalled.get(epic.id) ?? null } : {}),
        pause: pauses.get(epic.project_key) ?? null,
      },
    ]),
  );
  const headlines =
    config && headlineOptions
      ? epicHeadlines(r, [...epics.map((epic) => epic.id), ...candidateIds], {
          config,
          index,
          pauses,
          existing,
          ...headlineOptions,
        })
      : new Map();
  const producers = producersOf(r.db, epics);
  const progress = progressOf(r.db, index, epics);
  const derivedByTarget = new Map<string, ReturnType<typeof epicEdges>>();
  for (const edge of epicEdges(
    r.db,
    {
      project:
        epics.length > 0 && epics.every((e) => e.project_key === epics[0]!.project_key)
          ? epics[0]!.project_key
          : undefined,
    },
    { targetEpics: epics.map((e) => e.id), index, derivedOnly: true, includeNoEpic: true },
  )) {
    if (!edge.derived || edge.cleared) continue;
    const list = derivedByTarget.get(edge.to) ?? [];
    list.push(edge);
    derivedByTarget.set(edge.to, list);
  }
  const titles = new Map<string, string>();
  const rows = epics.map((e) => ({ e, block: index.state(e.id) }));
  const blockerIds = [
    ...new Set([
      ...rows.flatMap(({ block }) => block.blocked_by),
      ...[...derivedByTarget.values()].flatMap((edges) => edges.map((edge) => edge.from)),
    ]),
  ];
  if (blockerIds.length) {
    for (const t of r.db.sqlite
      .prepare('SELECT id, title FROM items WHERE id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(blockerIds)) as { id: string; title: string }[])
      titles.set(t.id, t.title);
  }
  const ranked: RoadmapRow[] = rows.map(({ e, block }) => {
    const state = workflowOf(states, e.id);
    const links = (index.blockers.get(e.id) ?? []).filter((l) =>
      block.blocked_by.includes(l.from_id),
    );
    const unique = [...new Map(links.map((l) => [l.from_id, l])).values()];
    const derived = derivedByTarget.get(e.id) ?? [];
    const blockers = unique.map((l) => ({
      id: l.from_id,
      title: titles.get(l.from_id) ?? l.from_id,
      status: index.status(l.from_id) ?? 'inbox',
      satisfied_when: index.rule(l),
    }));
    const derivedBlockers = derived.map((edge) => ({
      id: edge.from,
      title: edge.from.startsWith('no-epic:')
        ? `No epic · ${edge.from.slice('no-epic:'.length)}`
        : (titles.get(edge.from) ?? edge.from),
      status: index.status(edge.from) ?? ('inbox' as const),
      ticket_pairs: edge.ticket_pairs,
    }));
    return {
      id: e.id,
      ...(headlines.has(e.id) ? { headline: listHeadline(headlines.get(e.id)!) } : {}),
      project: e.project_key,
      title: e.title,
      rank: e.rank,
      status: e.status,
      workflow_state: state,
      blockers: {
        total: blockers.length,
        items: blockers.slice(0, ROADMAP_BLOCKER_PREVIEW),
      },
      derived_blockers: {
        total: derivedBlockers.length,
        items: derivedBlockers.slice(0, ROADMAP_BLOCKER_PREVIEW),
      },
      stalled: stalled.get(e.id) ?? null,
      progress: progress.get(e.id)!,
      producer: producers.get(e.id) ?? { state: 'none' },
      // The one pause fact the selector uses: a project pause or an owner status pin.
      paused: pauses.has(e.project_key) || e.status_pin !== null,
      held: e.status_pin !== null,
      unknown: state ? [] : ['workflow_state'],
    };
  });
  return { rows: ranked, headlines };
}

// ---- The selector ----

/**
 * The first eligible ranked epic that needs a producer (BUILD_SPEC §5.65): in
 * rank order, the first epic that is open and unarchived, in an unpaused project,
 * not held by an owner pin, without a producer or lead, with no unresolved
 * blocker, with no open owner question, and whose workflow next actor is the
 * producer in Planning or Build. A fact the server can't establish makes the
 * epic ineligible, never free. Cheap exclusions run first, so the workflow
 * evaluator only sees epics that could still win.
 */
function selectNext(
  r: ReadContext & KeepsQuestionFacts,
  config: Config | undefined,
  project: string,
  index: BlockIndex,
  pauses: ReadonlyMap<string, unknown>,
): NextToStart | null {
  let after = 0;
  for (;;) {
    const chunk = rankedAfter(r.db, project, after, SELECTOR_CHUNK);
    if (!chunk.length) return null;
    after = chunk[chunk.length - 1]!.rank;
    const open = chunk.filter(
      (e) =>
        e.archived_at === null &&
        !pauses.has(e.project_key) &&
        e.status_pin === null &&
        !index.state(e.id).blocked,
    );
    const producers = producersOf(r.db, open);
    const free = open.filter((e) => !producers.has(e.id));
    // Evaluate a few at a time: the first eligible epic ends the walk, and an
    // epic's workflow state costs more than every cheap exclusion above.
    for (let at = 0; at < free.length; at += SELECTOR_EVALUATE) {
      const batch = free.slice(at, at + SELECTOR_EVALUATE);
      const states = statesOf(r, config, batch);
      for (const e of batch) {
        const s = states.get(e.id);
        if (
          s &&
          (s.phase === 'planning' || s.phase === 'build') &&
          s.next_owner === 'producer' &&
          s.flags.owner_waits === 0
        ) {
          return { id: e.id, rank: e.rank, reason: NEXT_TO_START_REASON };
        }
      }
    }
  }
}

// ---- Candidates ----

interface CandidateRow {
  id: string;
  project_key: string;
  title: string;
  created_at: string;
}

const CANDIDATES_WHERE = `i.type = 'Epic' AND i.status = 'inbox' AND i.archived_at IS NULL
  AND (? = 'all' OR i.project_key = ?)
  AND NOT EXISTS (SELECT 1 FROM roadmap_entries e WHERE e.epic_id = i.id)`;

function candidatePage(
  db: Db,
  project: string,
  limit: number,
  after: { at: string; id: string } | null,
  revision: number,
): RoadmapRead['candidates'] {
  const total = (
    db.sqlite
      .prepare(`SELECT count(*) AS n FROM items i WHERE ${CANDIDATES_WHERE}`)
      .get(project, project) as { n: number }
  ).n;
  const rows = db.sqlite
    .prepare(
      `SELECT i.id, i.project_key, i.title, i.created_at FROM items i
       WHERE ${CANDIDATES_WHERE} AND (? IS NULL OR (i.created_at, i.id) > (?, ?))
       ORDER BY i.created_at, i.id LIMIT ?`,
    )
    .all(
      project,
      project,
      after?.at ?? null,
      after?.at ?? null,
      after?.id ?? null,
      limit + 1,
    ) as CandidateRow[];
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    total,
    rows: page.map((c): RoadmapCandidate => ({
      id: c.id,
      project: c.project_key,
      title: c.title,
      status: 'inbox',
      rank: null,
    })),
    next_cursor: more && last ? encode(['c', revision, last.created_at, last.id, project]) : null,
  };
}

// ---- The read ----

/**
 * Review X3: a filter naming no live project is `not_found`, never an authoritative
 * empty roadmap. The route and the service call this; Needs You and the digest pass a
 * scope they already resolved and keep their own answers.
 */
export function requireRoadmapProject(db: Db, project: string): void {
  if (project === 'all') return;
  const row = db.sqlite
    .prepare('SELECT 1 FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(project);
  if (!row)
    throw new ToolError('not_found', `No project ${project}. Check the key with list_projects.`);
}

/**
 * `GET /api/roadmap`: the ranked page, the candidates page and the suggestion,
 * all at one revision. `config` is optional: the route has none, and only
 * Release-phase workflow facts use it.
 */
export function readRoadmap(
  r: ReadContext & KeepsQuestionFacts,
  query: RoadmapQuery,
  config?: Config,
  headlineOptions?: Pick<
    HeadlineReadOptions,
    'problemsForMissing' | 'liveSessions' | 'sessionGraceMs'
  >,
): RoadmapRead {
  const db = r.db;
  const revision = revisionOf(db);
  const project = query.project;
  const rankedCursor = query.cursor ? decode(query.cursor, 'r', 'cursor', project) : null;
  const candidateCursor = query.candidate_cursor
    ? decode(query.candidate_cursor, 'c', 'candidate_cursor', project)
    : null;
  if (rankedCursor) checkRevision(rankedCursor, revision);
  if (candidateCursor) checkRevision(candidateCursor, revision);

  const index = new BlockIndex(db);
  const pauses = projectPauses(db);

  const total = (
    db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM roadmap_entries e JOIN items i ON i.id = e.epic_id
         WHERE ? = 'all' OR i.project_key = ?`,
      )
      .get(project, project) as { n: number }
  ).n;
  const fetched = rankedAfter(
    db,
    project,
    rankedCursor ? (rankedCursor[2] as number) : 0,
    query.limit + 1,
  );
  const page = fetched.slice(0, query.limit);
  const last = page[page.length - 1];
  const candidates = candidatePage(
    db,
    project,
    query.candidate_limit,
    candidateCursor ? { at: candidateCursor[2] as string, id: candidateCursor[3] as string } : null,
    revision,
  );
  const ranked = rowsOf(
    r,
    config,
    page,
    candidates.rows.map((candidate) => candidate.id),
    index,
    pauses,
    headlineOptions,
  );

  return {
    revision,
    project,
    ranked: {
      total,
      rows: ranked.rows,
      next_cursor:
        fetched.length > query.limit && last ? encode(['r', revision, last.rank, project]) : null,
    },
    candidates: {
      ...candidates,
      rows: candidates.rows.map((candidate) => ({
        ...candidate,
        ...(ranked.headlines.has(candidate.id)
          ? { headline: listHeadline(ranked.headlines.get(candidate.id)!) }
          : {}),
      })),
    },
    next_to_start: selectNext(r, config, project, index, pauses),
  };
}
