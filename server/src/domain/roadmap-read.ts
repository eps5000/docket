/**
 * The roadmap read and the one "next to start" selector (DKT-301, DKT-292 S2;
 * BUILD_SPEC §5.65). Pure reads: nothing here writes, claims or dispatches.
 *
 * **Pages.** `roadmapPage` returns a bounded page of the global ranked order
 * and, separately, of the unranked Inbox candidates. A project filter keeps
 * global ranks (it filters, never renumbers). Each lane pages by keyset: the
 * ranked lane by rank under the revision it was read at, so a reorder refuses
 * an old cursor with `conflict` rather than repeating or skipping a row; the
 * candidates lane by `(created_at, id)`, which a promotion can't disturb.
 *
 * **Row facts.** Every fact comes from the readers that already own it, batched
 * over the page's epic IDs: the workflow engine (`pageWorkflowStates`), the one
 * blocker evaluator (`BlockIndex`), lead runs, owner questions and the status
 * pin. Nothing reads the event journal per epic. A fact that can't be read is
 * named in `unknown`, never guessed.
 *
 * **Selector.** `nextToStart` walks ranked epics in rank order and returns the
 * first one that needs a producer: not paused (the owner's status pin on the
 * epic, or a paused project), not
 * held by a producer, not blocked by an open epic blocker, nothing waiting on
 * the owner, no producer on it, and the engine's next owner is the producer in
 * planning or Build. It answers `{id, rank, reason}` or null. `get_digest`,
 * Needs You and `GET /api/roadmap` all call it, so they can't disagree.
 */
import {
  ROADMAP_BLOCKER_PREVIEW,
  ToolError,
  type NextToStart,
  type RoadmapCandidate,
  type RoadmapPage,
  type RoadmapQuery,
  type RoadmapRow,
  type RoadmapSkip,
  type Status,
  type WorkflowState,
} from '@docket/shared';
import type { Config } from '../config.js';
import type { ReadContext } from './contracts.js';
import { planningRequestOf } from './epic-planning.js';
import { BlockIndex, OPEN_STORED_SQL, ms, type ItemRow } from './model.js';
import { projectPauses } from './project-pause.js';
import { pageWorkflowStates } from './workflow/page-states.js';

/** The selector's one reason: what the owner sees beside the link. */
export const NEXT_TO_START_REASON = 'needs a producer';

/** How many epics the selector evaluates per batch while walking the rank. */
const SELECTOR_BATCH = 8;

const RANKED_CURSOR = /^r~([1-9]\d{0,15})~([1-9]\d{0,15})$/;
const CANDIDATES_CURSOR = /^c~(\d{4}-\d{2}-\d{2}T[\d:.]+Z)~([A-Za-z0-9_-]{1,120})$/;

interface Entry {
  id: string;
  type: string;
  rank: number;
  promoted_inbox: number;
  title: string;
  status: Status;
  project_key: string;
  status_pin: string | null;
  type_info: string | null;
}

/** One request's shared readers: the blocker index is built once and reused. */
class Reader {
  private index: BlockIndex | null = null;
  private pauses: Set<string> | null = null;

  constructor(
    readonly r: ReadContext,
    readonly config: Config,
  ) {}

  blocks(): BlockIndex {
    this.index ??= new BlockIndex(this.r.db);
    return this.index;
  }

  /** Decision 53: nothing starts in a paused project. */
  projectPaused(project: string): boolean {
    this.pauses ??= new Set(projectPauses(this.r.db).keys());
    return this.pauses.has(project);
  }
}

const ENTRY_COLUMNS = `i.id, i.type, re.rank, re.promoted_inbox, i.title, i.status, i.project_key, i.status_pin, i.type_info`;

/**
 * Ranked, unarchived epics in live projects, in global rank order, after
 * `afterRank`. `project` null means every project. Walks the unique rank index.
 */
function rankedEntries(
  r: ReadContext,
  project: string | null,
  afterRank: number,
  limit: number,
): Entry[] {
  return r.db.sqlite
    .prepare(
      `SELECT ${ENTRY_COLUMNS}
       FROM roadmap_entries re INDEXED BY roadmap_entries_rank
       JOIN items i ON i.id = re.epic_id
       JOIN projects p ON p.key = i.project_key AND p.deleted_at IS NULL
       WHERE re.rank > ? AND i.archived_at IS NULL AND (? IS NULL OR i.project_key = ?)
       ORDER BY re.rank LIMIT ?`,
    )
    .all(afterRank, project, project, limit) as Entry[];
}

function rankedTotal(r: ReadContext, project: string | null): number {
  return (
    r.db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM roadmap_entries re
         JOIN items i ON i.id = re.epic_id
         JOIN projects p ON p.key = i.project_key AND p.deleted_at IS NULL
         WHERE i.archived_at IS NULL AND (? IS NULL OR i.project_key = ?)`,
      )
      .get(project, project) as { n: number }
  ).n;
}

export function roadmapRevision(r: ReadContext): number {
  return (
    r.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
      revision: number;
    }
  ).revision;
}

/** Batched per-epic facts the selector and the rows share. */
interface Facts {
  /** Open, unarchived, non-epic tickets and done ones, by epic. */
  tickets: Map<string, { id: string; status: Status }[]>;
  /** The newest lead run per epic that is open or holds the epic for its producer. */
  leads: Map<string, { label: string | null; held: boolean }>;
  questions: Set<string>;
}

function factsFor(reader: Reader, ids: readonly string[], withTickets: boolean): Facts {
  const sql = reader.r.db.sqlite;
  const json = JSON.stringify(ids);
  const tickets = new Map<string, { id: string; status: Status }[]>();
  if (withTickets) {
    for (const t of sql
      .prepare(
        `SELECT i.id, i.epic_id, i.status FROM json_each(?) e
         JOIN items i INDEXED BY items_epic ON i.epic_id = e.value
         WHERE i.type <> 'Epic' AND i.archived_at IS NULL AND i.status <> 'canceled'
         ORDER BY i.id`,
      )
      .all(json) as { id: string; epic_id: string; status: Status }[]) {
      const list = tickets.get(t.epic_id) ?? [];
      list.push({ id: t.id, status: t.status });
      tickets.set(t.epic_id, list);
    }
  }
  const leads = new Map<string, { label: string | null; held: boolean }>();
  for (const run of sql
    .prepare(
      `SELECT ru.item_id, ru.label, ru.state, ru.producer_hold_until FROM json_each(?) e
       JOIN runs ru ON ru.item_id = e.value
       WHERE ru.is_lead = 1 AND (ru.state IN ${OPEN_STORED_SQL} OR ru.producer_hold_until IS NOT NULL)
       ORDER BY ru.created_at, ru.id`,
    )
    .all(json) as {
    item_id: string;
    label: string | null;
    state: string;
    producer_hold_until: string | null;
  }[]) {
    const held = !!run.producer_hold_until && ms(run.producer_hold_until) > ms(reader.r.now);
    const open = ['open', 'needs_input', 'parked'].includes(run.state);
    if (!open && !held) continue;
    const prior = leads.get(run.item_id);
    leads.set(run.item_id, { label: run.label, held: held || (prior?.held ?? false) });
  }
  const questions = new Set(
    (
      sql
        .prepare(
          `SELECT DISTINCT q.item_id FROM json_each(?) e JOIN questions q ON q.item_id = e.value
           WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL`,
        )
        .all(json) as { item_id: string }[]
    ).map((q) => q.item_id),
  );
  return { tickets, leads, questions };
}

function workflowOf(
  reader: Reader,
  ids: readonly string[],
): { states: Map<string, WorkflowState> } {
  try {
    return { states: pageWorkflowStates(reader.r.db, ids, reader.r.now, reader.config) };
  } catch {
    // An epic the engine can't evaluate is reported unknown, never assumed free.
    return { states: new Map() };
  }
}

/** What the selector reads about one epic, in the order it checks. */
interface Judged {
  paused: boolean;
  producer: RoadmapRow['producer'];
  owner_waiting: boolean;
  blockers: string[];
  state: WorkflowState | null;
  skip: RoadmapSkip | null;
}

function judge(
  reader: Reader,
  entry: Entry,
  facts: Facts,
  state: WorkflowState | undefined,
): Judged {
  const lead = facts.leads.get(entry.id);
  const request = planningRequestOf(entry as Pick<ItemRow, 'type' | 'type_info'>);
  const producer: RoadmapRow['producer'] = lead
    ? { state: lead.held ? 'held' : 'active', label: lead.label }
    : request?.picked_up_by
      ? { state: 'picked_up', label: request.picked_up_by }
      : { state: 'none', label: null };
  // The owner's status pin holds this epic; a project pause holds all of them.
  const paused = entry.status_pin !== null || reader.projectPaused(entry.project_key);
  const blockers = reader.blocks().state(entry.id).blocked_by;
  const owner_waiting =
    facts.questions.has(entry.id) ||
    (state?.flags.owner_waits ?? 0) > 0 ||
    state?.next_owner === 'owner';
  const skip: RoadmapSkip | null = paused
    ? 'paused'
    : producer.state === 'held'
      ? 'held'
      : blockers.length > 0
        ? 'blocked'
        : owner_waiting
          ? 'owner_waiting'
          : producer.state !== 'none'
            ? 'producer_active'
            : !state
              ? 'unknown'
              : state.next_owner !== 'producer' ||
                  (state.phase !== 'planning' && state.phase !== 'build')
                ? 'not_producer_next'
                : null;
  return { paused, producer, owner_waiting, blockers, state: state ?? null, skip };
}

/**
 * The first ranked epic (in `project`, or every project for null) that needs a
 * producer. Cheap batched facts rule epics out first; the engine runs only on
 * the survivors, a few at a time in rank order, and stops at the first match.
 */
function select(reader: Reader, project: string | null): NextToStart | null {
  const entries = rankedEntries(reader.r, project, 0, -1);
  if (entries.length === 0) return null;
  const facts = factsFor(
    reader,
    entries.map((e) => e.id),
    false,
  );
  // Without a workflow state, an epic that passes every other check judges
  // 'unknown': those are the only ones worth running the engine on.
  const survivors = entries.filter((e) => judge(reader, e, facts, undefined).skip === 'unknown');
  for (let i = 0; i < survivors.length; i += SELECTOR_BATCH) {
    const batch = survivors.slice(i, i + SELECTOR_BATCH);
    const { states } = workflowOf(
      reader,
      batch.map((e) => e.id),
    );
    for (const entry of batch) {
      if (judge(reader, entry, facts, states.get(entry.id)).skip === null) {
        return { id: entry.id, rank: entry.rank, reason: NEXT_TO_START_REASON };
      }
    }
  }
  return null;
}

/** The advisory "next to start" for a project, or across every project for `all`. */
export function nextToStart(r: ReadContext, config: Config, project: string): NextToStart | null {
  return select(new Reader(r, config), project === 'all' ? null : project);
}

/**
 * Whether a digest delta since `since` must carry `next_to_start` again: an
 * epic or an epic's blocker in this project was touched, a project-level event
 * (a pause) landed, or a roadmap change in any project (a reorder, promotion or
 * lifecycle move) may have shifted ranks. Otherwise a delta leaves it out, which
 * means unchanged, so a quiet delta stays small.
 */
export function nextToStartMoved(
  r: ReadContext,
  project: string,
  since: number,
  touched: ReadonlySet<string>,
): boolean {
  const sql = r.db.sqlite;
  if (
    touched.size > 0 &&
    sql
      .prepare(
        `SELECT 1 FROM json_each(?) t JOIN items i ON i.id = t.value
         WHERE i.type = 'Epic' OR EXISTS (SELECT 1 FROM links l
           JOIN roadmap_entries re ON re.epic_id = l.to_id
           WHERE l.from_id = i.id AND l.type = 'blocks') LIMIT 1`,
      )
      .get(JSON.stringify([...touched]))
  )
    return true;
  if (
    sql
      .prepare('SELECT 1 FROM events WHERE project_key = ? AND seq > ? AND item_id IS NULL LIMIT 1')
      .get(project, since)
  )
    return true;
  return !!sql
    .prepare(
      `SELECT 1 FROM events WHERE seq > ? AND json_extract(data, '$.roadmap') IS NOT NULL LIMIT 1`,
    )
    .get(since);
}

function progressOf(
  reader: Reader,
  tickets: readonly { id: string; status: Status }[],
): RoadmapRow['progress'] {
  const out = { done: 0, total: tickets.length, active: 0, queued: 0, blocked: 0 };
  for (const t of tickets) {
    if (t.status === 'done') out.done++;
    else if (t.status === 'progress' || t.status === 'review') out.active++;
    else if (reader.blocks().state(t.id).blocked_by.length > 0) out.blocked++;
    else out.queued++;
  }
  return out;
}

function rowsFor(reader: Reader, entries: readonly Entry[]): RoadmapRow[] {
  if (entries.length === 0) return [];
  const ids = entries.map((e) => e.id);
  const facts = factsFor(reader, ids, true);
  const { states } = workflowOf(reader, ids);
  const index = reader.blocks();
  const blockerIds = new Set<string>();
  const judged = entries.map((entry) => {
    const j = judge(reader, entry, facts, states.get(entry.id));
    for (const b of j.blockers.slice(0, ROADMAP_BLOCKER_PREVIEW)) blockerIds.add(b);
    return j;
  });
  const titles = new Map(
    (
      reader.r.db.sqlite
        .prepare(
          `SELECT i.id, i.title, i.status FROM json_each(?) e JOIN items i ON i.id = e.value`,
        )
        .all(JSON.stringify([...blockerIds])) as { id: string; title: string; status: Status }[]
    ).map((x) => [x.id, x]),
  );
  return entries.map((entry, n) => {
    const j = judged[n]!;
    const links = index.blockers.get(entry.id) ?? [];
    const unknown = j.state ? [] : ['workflow_state'];
    return {
      id: entry.id,
      project: entry.project_key,
      title: entry.title,
      rank: entry.rank,
      status: entry.status,
      promoted_inbox: entry.promoted_inbox === 1,
      workflow_state: j.state
        ? {
            phase: j.state.phase,
            substatus: j.state.substatus,
            next_owner: j.state.next_owner,
            next_action: j.state.next_action,
          }
        : null,
      blockers: {
        total: j.blockers.length,
        rows: j.blockers.slice(0, ROADMAP_BLOCKER_PREVIEW).map((id) => {
          const blocker = titles.get(id);
          const link = links.find((l) => l.from_id === id)!;
          return {
            id,
            title: blocker?.title ?? id,
            status: blocker?.status ?? index.status(id) ?? 'inbox',
            satisfied_when: index.rule(link),
          };
        }),
      },
      progress: progressOf(reader, facts.tickets.get(entry.id) ?? []),
      producer: j.producer,
      paused: j.paused,
      owner_waiting: j.owner_waiting,
      skip: j.skip,
      unknown,
    };
  });
}

function invalidCursor(field: string): ToolError {
  return new ToolError(
    'validation',
    `That ${field} isn't one this page gave. Pass next_cursor from the same lane, or omit it for the first page.`,
    { details: { fields: { [field]: 'not a roadmap cursor' } } },
  );
}

function candidatesPage(
  r: ReadContext,
  project: string | null,
  cursor: string | undefined,
  limit: number,
): RoadmapPage['candidates'] {
  let after: { created_at: string; id: string } | null = null;
  if (cursor !== undefined) {
    const m = CANDIDATES_CURSOR.exec(cursor);
    if (!m) throw invalidCursor('candidates_cursor');
    after = { created_at: m[1]!, id: m[2]! };
  }
  const where = `i.type = 'Epic' AND i.status = 'inbox' AND i.archived_at IS NULL
    AND (? IS NULL OR i.project_key = ?)
    AND NOT EXISTS (SELECT 1 FROM roadmap_entries re WHERE re.epic_id = i.id)`;
  const total = (
    r.db.sqlite
      .prepare(
        `SELECT count(*) AS n FROM items i INDEXED BY items_roadmap_candidates
         JOIN projects p ON p.key = i.project_key AND p.deleted_at IS NULL WHERE ${where}`,
      )
      .get(project, project) as { n: number }
  ).n;
  const rows = r.db.sqlite
    .prepare(
      `SELECT i.id, i.project_key AS project, i.title, i.status, i.priority, i.created_at
       FROM items i INDEXED BY items_roadmap_candidates
       JOIN projects p ON p.key = i.project_key AND p.deleted_at IS NULL
       WHERE ${where} AND (? IS NULL OR i.created_at > ? OR (i.created_at = ? AND i.id > ?))
       ORDER BY i.created_at, i.id LIMIT ?`,
    )
    .all(
      project,
      project,
      after?.created_at ?? null,
      after?.created_at ?? null,
      after?.created_at ?? null,
      after?.id ?? null,
      limit + 1,
    ) as RoadmapCandidate[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    total,
    rows: page,
    next_cursor: rows.length > limit && last ? `c~${last.created_at}~${last.id}` : null,
  };
}

/** `GET /api/roadmap`: one page of each lane and the shared suggestion. */
export function roadmapPage(r: ReadContext, config: Config, input: RoadmapQuery): RoadmapPage {
  const project = input.project === 'all' ? null : input.project;
  if (
    project !== null &&
    !r.db.sqlite.prepare('SELECT 1 FROM projects WHERE key = ? AND deleted_at IS NULL').get(project)
  ) {
    throw new ToolError(
      'not_found',
      `No project ${project}. Choose All projects or a project key.`,
    );
  }
  const revision = roadmapRevision(r);
  let afterRank = 0;
  if (input.ranked_cursor !== undefined) {
    const m = RANKED_CURSOR.exec(input.ranked_cursor);
    if (!m) throw invalidCursor('ranked_cursor');
    if (Number(m[1]) !== revision) {
      throw new ToolError(
        'conflict',
        `The roadmap changed since that page (now revision ${revision}). Reload it from the first page.`,
        { current: { revision } },
      );
    }
    afterRank = Number(m[2]);
  }
  const reader = new Reader(r, config);
  const entries = rankedEntries(r, project, afterRank, input.limit + 1);
  const page = entries.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    project: input.project,
    revision,
    ranked: {
      total: rankedTotal(r, project),
      rows: rowsFor(reader, page),
      next_cursor: entries.length > input.limit && last ? `r~${revision}~${last.rank}` : null,
    },
    candidates: candidatesPage(r, project, input.candidates_cursor, input.limit),
    next_to_start: select(reader, project),
  };
}
