/** DKT-401: open ticket oversight folded into epics and per-project No epic groups. */
import type { EpicRollup, EpicRollupRow, Problem } from '@docket/shared';
import type { Config } from '../config.js';
import { openPartialExits } from './exit-reports.js';
import { openGaps, storedGaps } from './epic-readiness.js';
import { BlockIndex, type ItemRow } from './model.js';
import { PROBLEM_RESOLVERS } from './needs-you-routing.js';
import { ownerStepsAhead } from './owner-steps-ahead.js';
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

/**
 * One pass over open tickets, then set-based reads per record kind. The caller
 * supplies the Needs you problem set, so resolver and escalation are identical
 * to that view. No query is issued for each epic.
 */
export function epicRollups(
  s: Scoped,
  config: Config,
  problems: readonly Problem[],
  targetGroup?: string,
  workflowStates?: ReturnType<typeof pageWorkflowStates>,
): Map<string, EpicRollup> {
  const items = [...s.items.values()].filter(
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
  for (const p of sql
    .prepare(
      `SELECT p.item_id, p.round FROM packets p
    JOIN json_each(?) wanted ON wanted.value = p.item_id
    WHERE p.state = 'open' ORDER BY p.created_at, p.id`,
    )
    .all(ids) as { item_id: string; round: number }[]) {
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

  // DKT-351's step projection is intentionally unbounded for this internal
  // fold; Overview still uses its 30-row response limit.
  const current =
    workflowStates ??
    pageWorkflowStates(
      s.db,
      items.map((item) => item.id),
      s.now,
      config,
    );
  const activeSteps = new Set<string>();
  for (const item of items) {
    const step = current.get(item.id)?.owner_step;
    if (!step || step.source === 'question') continue; // questions have their own rows
    activeSteps.add(`${item.id}/${step.kind}/${step.target}`);
    add(
      item.id,
      named(item.id, 'owner_step', step.text, 'Open step', itemPath(item.id, '?tab=checklist'), {
        when: 'now',
      }),
    );
  }
  const stepScope: Scoped = targetGroup ? { ...s, items: byId } : s;
  for (const step of ownerStepsAhead(stepScope, Number.POSITIVE_INFINITY).rows) {
    if (!byId.has(step.item_id) || activeSteps.has(step.key)) continue;
    add(
      step.item_id,
      named(
        step.item_id,
        'owner_step',
        step.text,
        'Open step',
        itemPath(step.item_id, '?tab=checklist'),
        { when: 'coming' },
      ),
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

  const index = new BlockIndex(s.db);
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
  for (const project of new Set(items.map((item) => item.project_key))) {
    for (const partial of openPartialExits(s.db, project)) {
      if (!byId.has(partial.run.item_id)) continue;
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
