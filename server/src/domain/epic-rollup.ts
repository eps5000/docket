/** DKT-401: open ticket oversight folded into epics and per-project No epic groups. */
import type { EpicRollup, EpicRollupRow, OwnerStepAheadRow, Problem } from '@docket/shared';
import type { Config } from '../config.js';
import { storedExit, type OpenPartialExit, type StoredExit } from './exit-reports.js';
import { openGaps, storedGaps } from './epic-readiness.js';
import { type ItemRow, type RunRow } from './model.js';
import { PROBLEM_RESOLVERS } from './needs-you-routing.js';
import { ownerStepsAhead } from './owner-steps-ahead.js';
import { normalLine } from './ready-acceptance.js';
import type { pageWorkflowStates } from './workflow/page-states.js';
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
