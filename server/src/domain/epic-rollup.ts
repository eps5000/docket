/** DKT-401: open ticket oversight folded into epics and per-project No epic groups. */
import type { EpicRollup, EpicRollupRow, OwnerStepAheadRow, Problem } from '@docket/shared';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import type { EpicEdge } from '@docket/shared';
import { epicEdges } from './epic-edges.js';
import { storedExit, type OpenPartialExit, type StoredExit } from './exit-reports.js';
import { openGaps, storedGaps } from './epic-readiness.js';
import { OPEN_STORED_SQL, type ItemRow, type RunRow } from './model.js';
import { PROBLEM_RESOLVERS } from './needs-you-routing.js';
import { projectPauses } from './project-pause.js';
import { ownerStepsAhead } from './owner-steps-ahead.js';
import { normalLine } from './ready-acceptance.js';
import { pageWorkflowStates } from './workflow/page-states.js';
import type { Scoped } from './views.js';

const kinds = [
  'question',
  'packet',
  'owner_step',
  'known_gap',
  'problem',
  'outside_blocker',
  'partial_exit',
] as const;
type Kind = (typeof kinds)[number];
const empty = (): EpicRollup => ({
  rows: [],
  counts: Object.fromEntries(kinds.map((kind) => [kind, 0])) as EpicRollup['counts'],
});
const open = (item: ItemRow) =>
  item.type !== 'Epic' &&
  item.archived_at === null &&
  item.status !== 'done' &&
  item.status !== 'canceled';
export const groupOf = (item: Pick<ItemRow, 'epic_id' | 'project_key'>) =>
  item.epic_id ?? `no-epic:${item.project_key}`;
const itemPath = (id: string, query = '') => `/items/${encodeURIComponent(id)}${query}`;

/** One edge pass with batched reads for the requested epic set. */
export function stalledEpics(
  db: Db,
  config: Config,
  now: string,
  epicIds: readonly string[],
  edges: readonly EpicEdge[] = epicEdges(db),
  knownStates: ReturnType<typeof pageWorkflowStates> = new Map(),
  observedAt?: Map<string, string>,
  knownOnsets?: ReadonlyMap<string, string>,
): Map<string, string> {
  const result = new Map<string, string>();
  if (!epicIds.length) return result;
  const wanted = new Set(epicIds);
  const targetIds = [
    ...new Set(
      edges.filter((edge) => !edge.cleared && wanted.has(edge.from)).map((edge) => edge.to),
    ),
  ];
  if (!targetIds.length) return result;
  // Include incoming sources even when the requested epics are a Roadmap page.
  const blockerIds = edges
    .filter((edge) => !edge.cleared && wanted.has(edge.to))
    .map((edge) => edge.from);
  const openEpics = new Set(
    (
      db.sqlite
        .prepare(
          `SELECT id FROM items WHERE type = 'Epic' AND archived_at IS NULL
      AND status NOT IN ('done', 'canceled')
      AND id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify([...new Set([...targetIds, ...blockerIds])])) as { id: string }[]
    ).map((row) => row.id),
  );
  const blocked = new Set(
    edges
      .filter((edge) => !edge.cleared && wanted.has(edge.to) && openEpics.has(edge.from))
      .map((edge) => edge.to),
  );
  const holds = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.cleared || !wanted.has(edge.from) || blocked.has(edge.from) || !openEpics.has(edge.to))
      continue;
    const group = holds.get(edge.from) ?? new Set<string>();
    group.add(edge.to);
    holds.set(edge.from, group);
  }
  if (!holds.size) return result;
  const ids = JSON.stringify([...holds.keys()]);
  const live = new Set(
    (
      db.sqlite
        .prepare(
          `SELECT DISTINCT COALESCE(i.epic_id, i.id) AS epic_id
      FROM runs r JOIN items i ON i.id = r.item_id
      WHERE r.state IN ${OPEN_STORED_SQL}
        AND (r.lease_expires_at > ? OR (i.epic_id IS NOT NULL AND r.lease_expires_at IS NULL))
        AND (i.id IN (SELECT value FROM json_each(?))
          OR i.epic_id IN (SELECT value FROM json_each(?)))`,
        )
        .all(now, ids, ids) as { epic_id: string }[]
    ).map((row) => row.epic_id),
  );
  const asked = new Set(
    (
      db.sqlite
        .prepare(
          `SELECT DISTINCT COALESCE(i.epic_id, i.id) AS epic_id
      FROM items i LEFT JOIN questions q ON q.item_id = i.id
      LEFT JOIN packets p ON p.item_id = i.id
      WHERE (i.id IN (SELECT value FROM json_each(?))
          OR i.epic_id IN (SELECT value FROM json_each(?)))
        AND ((q.answered_at IS NULL AND q.withdrawn_at IS NULL AND q.id IS NOT NULL)
          OR p.state = 'open')`,
        )
        .all(ids, ids) as { epic_id: string }[]
    ).map((row) => row.epic_id),
  );
  // A held or already-asked step cannot be stalled. Avoid evaluating its
  // workflow state, which is the most expensive part of this read.
  const missing = [...holds.keys()].filter(
    (id) => !live.has(id) && !asked.has(id) && !knownStates.has(id),
  );
  const states = missing.length ? pageWorkflowStates(db, missing, now, config) : new Map();
  for (const [id, state] of states) knownStates.set(id, state);
  const pauses = projectPauses(db);
  const projects = new Map(
    (
      db.sqlite
        .prepare('SELECT id, project_key FROM items WHERE id IN (SELECT value FROM json_each(?))')
        .all(ids) as { id: string; project_key: string }[]
    ).map((row) => [row.id, row.project_key]),
  );
  for (const [id, downstream] of holds) {
    const state = knownStates.get(id);
    if (!state || live.has(id) || asked.has(id)) continue;
    // A current owner step is an ask even when the workflow's next agent is
    // the producer (for example, release acceptance before production smoke).
    // Start planning is also an intentional owner choice. A release step with
    // no owner ask is still a gap; DKT-402 normally supplies that ask.
    if (state.owner_step || (state.next_owner === 'owner' && state.phase !== 'release')) continue;
    const count = downstream.size;
    const prefix = `Stalled: holds up ${count} ${count === 1 ? 'epic' : 'epics'}`;
    result.set(
      id,
      pauses.has(projects.get(id)!)
        ? `${prefix}; project paused`
        : state.next_owner === 'owner'
          ? `${prefix}; waiting on ${state.next_action ?? 'the next step'}, nobody has asked you`
          : `${prefix}; waiting on ${state.next_action ?? 'the next step'}, nobody holds or has asked for it`,
    );
  }
  if (observedAt && result.size) {
    // A change unrelated to this project's workflow still requires a fresh
    // stalled predicate. If every resulting stall was already present, its
    // onset cannot move: no relevant transition was committed.
    if (knownOnsets && [...result.keys()].every((id) => knownOnsets.has(id))) {
      for (const id of result.keys()) observedAt.set(id, knownOnsets.get(id)!);
      return result;
    }
    // A stall starts when the last condition making it unheld becomes true.
    // Use transition records rather than generic updated_at fields: edits to
    // titles, link reasons and closed runs must not move the escalation clock.
    // Read these records in sets, never once per epic.
    const stalledIds = [...result.keys()];
    const marks = (values: readonly unknown[]) => values.map(() => '?').join(', ');
    const member = `(i.id IN (${marks(stalledIds)}) OR i.epic_id IN (${marks(stalledIds)}))`;
    const memberArgs = [...stalledIds, ...stalledIds];
    const latest = (id: string, at: string | null) => {
      if (at && at <= now && at > (observedAt.get(id) ?? '')) observedAt.set(id, at);
    };
    const linkOwners = new Map<string, Set<string>>();
    const statusOwners = new Map<string, Set<string>>();
    const runOwners = new Map<string, Set<string>>();
    const askOwners = new Map<string, Set<string>>();
    const own = (map: Map<string, Set<string>>, itemId: string, epicId: string) => {
      const owners = map.get(itemId) ?? new Set<string>();
      owners.add(epicId);
      map.set(itemId, owners);
    };
    for (const id of stalledIds) {
      own(runOwners, id, id);
      own(askOwners, id, id);
    }
    for (const edge of edges) {
      if (!result.has(edge.from) || edge.cleared || !openEpics.has(edge.to)) continue;
      own(statusOwners, edge.from, edge.from);
      own(statusOwners, edge.to, edge.from);
      if (edge.derived) {
        for (const pair of edge.ticket_pairs.filter((pair) => !pair.cleared)) {
          own(statusOwners, pair.from, edge.from);
          own(statusOwners, pair.to, edge.from);
        }
      }
      const linkIds = edge.derived
        ? edge.ticket_pairs.filter((pair) => !pair.cleared).map((pair) => pair.link_id)
        : edge.link_id
          ? [edge.link_id]
          : [];
      for (const linkId of linkIds) {
        const owners = linkOwners.get(linkId) ?? new Set<string>();
        owners.add(edge.from);
        linkOwners.set(linkId, owners);
      }
    }
    if (linkOwners.size) {
      const linkIds = [...linkOwners.keys()];
      const rows = db.sqlite
        .prepare(
          `SELECT l.id, l.created_at AS link_at
           FROM links l
           WHERE l.id IN (${marks(linkIds)})`,
        )
        .all(...linkIds) as {
        id: string;
        link_at: string;
      }[];
      for (const row of rows) {
        for (const id of linkOwners.get(row.id) ?? []) {
          latest(id, row.link_at);
        }
      }
    }
    // Run rows supply expiry times and the IDs of ended child runs. An end
    // timestamp is an event, not the mutable runs.updated_at column.
    const runs = db.sqlite
      .prepare(
        `SELECT r.item_id, COALESCE(i.epic_id, i.id) AS epic_id,
                r.state, r.lease_expires_at
         FROM items i JOIN runs r INDEXED BY runs_item ON r.item_id = i.id
         WHERE ${member}
           AND (r.state NOT IN ${OPEN_STORED_SQL}
             OR (r.state IN ${OPEN_STORED_SQL} AND r.lease_expires_at <= ?))`,
      )
      .all(...memberArgs, now) as {
      item_id: string;
      epic_id: string;
      state: string;
      lease_expires_at: string | null;
    }[];
    for (const row of runs) {
      if (row.state === 'open' || row.state === 'needs_input' || row.state === 'parked')
        latest(row.epic_id, row.lease_expires_at);
      else own(runOwners, row.item_id, row.epic_id);
    }
    const questions = db.sqlite
      .prepare(
        `SELECT COALESCE(i.epic_id, i.id) AS epic_id,
                MAX(COALESCE(q.answered_at, q.withdrawn_at)) AS last_at
         FROM items i JOIN questions q ON q.item_id = i.id
         WHERE ${member}
           AND (q.answered_at IS NOT NULL OR q.withdrawn_at IS NOT NULL)
         GROUP BY COALESCE(i.epic_id, i.id)`,
      )
      .all(...memberArgs) as { epic_id: string; last_at: string | null }[];
    for (const row of questions) latest(row.epic_id, row.last_at);
    const packets = db.sqlite
      .prepare(
        `SELECT DISTINCT p.item_id, COALESCE(i.epic_id, i.id) AS epic_id
         FROM items i JOIN packets p ON p.item_id = i.id
         WHERE ${member} AND p.state <> 'open'`,
      )
      .all(...memberArgs) as { item_id: string; epic_id: string }[];
    for (const row of packets) own(askOwners, row.item_id, row.epic_id);

    const eventIds = [
      ...new Set([...statusOwners.keys(), ...runOwners.keys(), ...askOwners.keys()]),
    ];
    const linkIds = [...linkOwners.keys()];
    const linkBranch = linkIds.length
      ? `UNION ALL
         SELECT item_id, type, seq FROM events INDEXED BY events_item_type_seq
         WHERE item_id IN (${marks(eventIds)}) AND type = 'link.updated'
           AND json_extract(data, '$.link_id') IN (${marks(linkIds)})
           AND COALESCE(json_array_length(json_extract(data, '$.reblocked')), 0) > 0`
      : '';
    const eventGroups = db.sqlite
      .prepare(
        `SELECT item_id, type, MAX(seq) AS seq
         FROM events INDEXED BY events_item_type_seq
         WHERE item_id IN (${marks(eventIds)})
           AND type IN ('item.status_changed', 'run.ended', 'run.parked',
                        'claim.released', 'packet.withdrawn', 'review.decided')
         GROUP BY item_id, type
         ${linkBranch}`,
      )
      .all(...eventIds, ...(linkIds.length ? [...eventIds, ...linkIds] : [])) as {
      item_id: string;
      type: string;
      seq: number;
    }[];
    if (eventGroups.length) {
      const seqs = eventGroups.map((row) => row.seq);
      const times = new Map(
        (
          db.sqlite
            .prepare(`SELECT seq, at, data FROM events WHERE seq IN (${marks(seqs)})`)
            .all(...seqs) as {
            seq: number;
            at: string;
            data: string | Record<string, unknown> | null;
          }[]
        ).map((row) => [row.seq, row]),
      );
      for (const group of eventGroups) {
        const event = times.get(group.seq);
        if (!event) continue;
        if (group.type === 'item.status_changed') {
          for (const id of statusOwners.get(group.item_id) ?? []) latest(id, event.at);
        } else if (group.type === 'link.updated') {
          const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          const linkId = data && typeof data === 'object' ? data.link_id : undefined;
          if (typeof linkId === 'string')
            for (const id of linkOwners.get(linkId) ?? []) latest(id, event.at);
        } else if (
          group.type === 'run.ended' ||
          group.type === 'run.parked' ||
          group.type === 'claim.released'
        ) {
          for (const id of runOwners.get(group.item_id) ?? []) latest(id, event.at);
        } else {
          for (const id of askOwners.get(group.item_id) ?? []) latest(id, event.at);
        }
      }
    }
    for (const id of result.keys()) if (!observedAt.has(id)) observedAt.set(id, now);
  }
  return result;
}

/** A future declaration has no owner control yet. Never point it at Checklist
 * as though it did; an actual open packet is the review action. */
export function ownerStepAction(
  id: string,
  kind: OwnerStepAheadRow['kind'],
  packetReady: boolean,
): { label: string; href: string } {
  if (kind === 'release_review' && packetReady)
    return { label: 'Open packet', href: `/review/${encodeURIComponent(id)}` };
  if (kind === 'epic_ready') return { label: 'Move to Ready', href: itemPath(id) };
  return { label: 'View ticket', href: itemPath(id) };
}

/** One latest-exit read and one indexed settlement read for the selected tickets. */
function scopedPartialExits(s: Scoped, items: readonly ItemRow[]): OpenPartialExit[] {
  if (!items.length) return [];
  const rows = s.db.sqlite
    .prepare(
      `SELECT * FROM (
         SELECT r.*, i.epic_id AS child_epic, i.ready_acceptance AS child_ready,
           row_number() OVER (
             PARTITION BY r.item_id ORDER BY json_extract(r.exit_report, '$.seq') DESC
           ) AS rank
         FROM runs r JOIN json_each(?) wanted ON wanted.value = r.item_id
         JOIN items i ON i.id = r.item_id
         WHERE r.is_lead = 1 AND r.exit_report IS NOT NULL
       ) WHERE rank = 1 AND state NOT IN ('open', 'needs_input')
         AND json_extract(exit_report, '$.outcome') = 'partial'`,
    )
    .all(JSON.stringify(items.map((item) => item.id))) as (RunRow & {
    child_epic: string | null;
    child_ready: string | null;
  })[];
  const candidates: {
    run: RunRow;
    exit: StoredExit;
    note_settles: boolean;
    epic_id: string | null;
  }[] = [];
  for (const row of rows) {
    const exit = storedExit(row);
    if (!exit || exit.outcome !== 'partial') continue;
    let readyLines: string[] = [];
    if (exit.ready_lines === undefined && row.child_ready) {
      try {
        const ready = JSON.parse(row.child_ready) as { lines?: string[] };
        readyLines = Array.isArray(ready.lines) ? ready.lines : [];
      } catch {
        // A malformed legacy snapshot has no protected lines.
      }
    }
    const keys = readyLines.map(normalLine).filter(Boolean);
    const namesReadyLine = exit.left.some((left) => {
      const text = normalLine(left.text);
      return (
        text !== '' && keys.some((key) => key === text || key.includes(text) || text.includes(key))
      );
    });
    candidates.push({
      run: row,
      exit,
      note_settles: !(exit.ready_lines ?? namesReadyLine),
      epic_id: row.child_epic,
    });
  }
  if (!candidates.length) return [];
  const wanted = JSON.stringify(
    candidates.map(({ run, exit, note_settles, epic_id }) => ({
      id: run.id,
      item_id: run.item_id,
      seq: exit.seq,
      note_settles,
      epic_id,
    })),
  );
  const settled = new Set(
    (
      s.db.sqlite
        .prepare(
          `SELECT json_extract(w.value, '$.id') AS id FROM json_each(?) w
         WHERE EXISTS (
           SELECT 1 FROM events e INDEXED BY events_item_type_seq
           WHERE e.item_id = json_extract(w.value, '$.item_id')
             AND e.seq > json_extract(w.value, '$.seq')
             AND (e.run_id IS NULL OR e.run_id <> json_extract(w.value, '$.id'))
             AND (
               (e.type = 'item.updated' AND json_extract(e.data, '$.changed.acceptance') IS NOT NULL)
               OR e.type IN ('item.split', 'link.added', 'claim.granted', 'question.asked')
               OR (e.type = 'review.decided' AND json_extract(e.data, '$.settles_partial_exit') = json_extract(w.value, '$.id'))
               OR (e.type = 'item.status_changed' AND json_extract(e.data, '$.status.new') IN ('done', 'canceled'))
               OR (json_extract(w.value, '$.note_settles') = 1
                 AND e.type IN ('note.added', 'producer_note.added', 'owner_note.added'))
             )
         ) OR EXISTS (
           SELECT 1 FROM events e INDEXED BY events_item_type_seq
           WHERE e.item_id = json_extract(w.value, '$.epic_id') AND e.type = 'question.asked'
             AND e.seq > json_extract(w.value, '$.seq')
             AND (e.run_id IS NULL OR e.run_id <> json_extract(w.value, '$.id'))
         ) OR EXISTS (
           SELECT 1 FROM events e INDEXED BY events_settle_link_from
           WHERE e.type = 'link.added'
             AND json_extract(e.data, '$.from') = json_extract(w.value, '$.item_id')
             AND e.seq > json_extract(w.value, '$.seq')
             AND (e.run_id IS NULL OR e.run_id <> json_extract(w.value, '$.id'))
         )`,
        )
        .all(wanted) as { id: string }[]
    ).map((row) => row.id),
  );
  return candidates
    .filter(({ run }) => !settled.has(run.id))
    .map(({ run, exit }) => ({ run, exit }));
}

/**
 * One pass over open tickets, then set-based reads per record kind. The caller
 * supplies the Needs you problem set, so resolver and escalation are identical
 * to that view. No query is issued for each epic.
 */
export function epicRollups(
  s: Scoped,
  _config: Config,
  problems: readonly Problem[],
  targetGroup?: string,
  workflowStates?: ReturnType<typeof pageWorkflowStates>,
  targetItems?: readonly ItemRow[],
): Map<string, EpicRollup> {
  const items = [...(targetItems ?? s.items.values())].filter(
    (item) => open(item) && (!targetGroup || groupOf(item) === targetGroup),
  );
  const byId = new Map(items.map((item) => [item.id, item]));
  const groups = new Map<string, EpicRollup>();
  const add = (id: string, row: EpicRollupRow) => {
    const item = byId.get(id);
    if (!item) return;
    const key = groupOf(item);
    const rollup = groups.get(key) ?? empty();
    rollup.rows.push(row);
    rollup.counts[row.kind]++;
    groups.set(key, rollup);
  };
  const epicIds = [...s.items.values()]
    .filter(
      (item) =>
        item.type === 'Epic' &&
        item.archived_at === null &&
        item.status !== 'done' &&
        item.status !== 'canceled' &&
        (!targetGroup || item.id === targetGroup),
    )
    .map((item) => item.id);
  const stalled = new Map(
    problems
      .filter((problem) => problem.kind === 'stalled_chain' && problem.item_id)
      .map((problem) => [problem.item_id!, problem.reason]),
  );
  for (const id of epicIds) groups.set(id, { ...empty(), stalled: stalled.get(id) ?? null });
  if (!items.length) return groups;
  const ids = JSON.stringify(items.map((item) => item.id));
  const sql = s.db.sqlite;
  const named = (
    id: string,
    kind: Kind,
    text: string,
    action_label: string,
    action_href: string,
    extra: Partial<Pick<EpicRollupRow, 'when' | 'resolver'>> = {},
  ): EpicRollupRow => ({
    kind,
    item_id: id,
    item_title: byId.get(id)!.title,
    text,
    action_label,
    action_href,
    ...extra,
  });

  for (const q of sql
    .prepare(
      `SELECT q.id, q.item_id, q.text FROM questions q
    JOIN json_each(?) wanted ON wanted.value = q.item_id
    WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL
    ORDER BY q.created_at, q.id`,
    )
    .all(ids) as { id: string; item_id: string; text: string }[]) {
    add(q.item_id, named(q.item_id, 'question', q.text, 'Answer', itemPath(q.item_id)));
  }
  const packetReady = new Set<string>();
  for (const p of sql
    .prepare(
      `SELECT p.item_id, p.round FROM packets p
    JOIN json_each(?) wanted ON wanted.value = p.item_id
    WHERE p.state = 'open' ORDER BY p.created_at, p.id`,
    )
    .all(ids) as { item_id: string; round: number }[]) {
    packetReady.add(p.item_id);
    add(
      p.item_id,
      named(
        p.item_id,
        'packet',
        `Review packet ready · round ${p.round}`,
        'Open packet',
        `/review/${encodeURIComponent(p.item_id)}`,
      ),
    );
  }
  for (const item of items) {
    for (const gap of openGaps(storedGaps(item.known_gaps)).filter((g) => !g.approved)) {
      add(
        item.id,
        named(item.id, 'known_gap', gap.gap, 'Review gap', itemPath(item.id, '?tab=details')),
      );
    }
  }

  // Supplied workflow states can provide current owner steps.
  // The workflow engine currently emits owner_step only for Epics. This fold
  // contains open tickets, so a full workflow page for every ticket cannot
  // contribute a current owner step. Keep supplied states for callers that
  // already projected them, and let ownerStepsAhead supply coming steps.
  const current = workflowStates ?? new Map();
  const activeSteps = new Set<string>();
  for (const item of items) {
    const step = current.get(item.id)?.owner_step;
    if (!step || step.source === 'question') continue; // questions have their own rows
    activeSteps.add(`${item.id}/${step.kind}/${step.target}`);
    const action = ownerStepAction(item.id, step.kind, packetReady.has(item.id));
    add(
      item.id,
      named(item.id, 'owner_step', step.text, action.label, action.href, {
        when: 'now',
      }),
    );
  }
  // The roll-up only admits open tickets in byId. Scope the future-step read
  // to those same tickets, including when all epics are requested at once.
  const stepScope: Scoped = { ...s, items: byId };
  for (const step of ownerStepsAhead(stepScope, Number.POSITIVE_INFINITY, true).rows) {
    if (!byId.has(step.item_id) || activeSteps.has(step.key)) continue;
    const action = ownerStepAction(step.item_id, step.kind, packetReady.has(step.item_id));
    add(
      step.item_id,
      named(step.item_id, 'owner_step', step.text, action.label, action.href, { when: 'coming' }),
    );
  }
  for (const problem of problems) {
    const id = problem.item_id;
    if (!id || !byId.has(id) || problem.acknowledged) continue;
    const resolver = PROBLEM_RESOLVERS[problem.kind]?.[0] ?? 'producer';
    add(
      id,
      named(
        id,
        'problem',
        problem.reason,
        'Open problem',
        itemPath(id, problem.id ? `?problem=${encodeURIComponent(problem.id)}` : ''),
        { resolver },
      ),
    );
  }

  const index = s.index;
  for (const link of sql
    .prepare(
      `SELECT l.from_id, l.to_id, a.project_key AS from_project,
      a.epic_id AS from_epic, b.project_key AS to_project, b.epic_id AS to_epic
    FROM links l JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
    JOIN json_each(?) wanted ON wanted.value = l.to_id WHERE l.type = 'blocks'`,
    )
    .all(ids) as {
    from_id: string;
    to_id: string;
    from_project: string;
    from_epic: string | null;
    to_project: string;
    to_epic: string | null;
  }[]) {
    if (link.from_project === link.to_project && link.from_epic === link.to_epic) continue;
    if (!index.state(link.to_id).blocked_by.includes(link.from_id)) continue;
    add(
      link.to_id,
      named(
        link.to_id,
        'outside_blocker',
        `${link.from_id} blocks this ticket`,
        'Open blockers',
        itemPath(link.to_id, '?tab=deps'),
      ),
    );
  }
  for (const partial of scopedPartialExits(s, items)) {
    for (const left of partial.exit.left) {
      add(
        partial.run.item_id,
        named(
          partial.run.item_id,
          'partial_exit',
          `${left.text}: ${left.why}`,
          'Open partial exit',
          itemPath(partial.run.item_id, '?tab=activity'),
        ),
      );
    }
  }
  for (const rollup of groups.values()) {
    rollup.rows.sort(
      (a, b) =>
        kinds.indexOf(a.kind) - kinds.indexOf(b.kind) ||
        a.item_id.localeCompare(b.item_id) ||
        a.text.localeCompare(b.text),
    );
  }
  return groups;
}

export function rollupFor(groups: Map<string, EpicRollup>, key: string): EpicRollup {
  return groups.get(key) ?? empty();
}
