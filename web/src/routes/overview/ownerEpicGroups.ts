import type { OwnerAction, OwnerEpic, OwnerStepAheadRow } from '@docket/shared';

type Groupable = { epic?: OwnerEpic; project?: string; item_id?: string | null };

function epicFor(row: Groupable): OwnerEpic {
  return (
    row.epic ?? {
      group: 'no-epic',
      project: row.project ?? row.item_id?.split('-')[0] ?? 'DKT',
    }
  );
}

export function epicKey(epic: OwnerEpic): string {
  return 'id' in epic ? epic.id : `no-epic:${epic.project}`;
}

export function epicLabel(epic: OwnerEpic): string {
  return 'id' in epic ? `${epic.id} · ${epic.title}` : `No epic · ${epic.project}`;
}

export function epicHref(epic: OwnerEpic): string {
  return 'id' in epic
    ? `/items/${encodeURIComponent(epic.id)}`
    : `/projects/${encodeURIComponent(epic.project)}/no-epic`;
}

const urgency = (action: OwnerAction) =>
  action.kind === 'production'
    ? 0
    : action.kind === 'question'
      ? 1
      : action.kind === 'review'
        ? 2
        : 3;

export function groupOwnerActions(actions: readonly OwnerAction[]) {
  const byKey = new Map<string, { epic: OwnerEpic; actions: OwnerAction[]; rank: number }>();
  for (const action of actions) {
    const epic = epicFor(action);
    const key = epicKey(epic);
    const group = byKey.get(key) ?? { epic, actions: [], rank: urgency(action) };
    group.actions.push(action);
    group.rank = Math.min(group.rank, urgency(action));
    byKey.set(key, group);
  }
  return [...byKey.values()]
    .map((group) => ({ ...group, actions: group.actions.sort((a, b) => urgency(a) - urgency(b)) }))
    .sort((a, b) => a.rank - b.rank || epicKey(a.epic).localeCompare(epicKey(b.epic)));
}

export function groupOwnerSteps(rows: readonly OwnerStepAheadRow[]) {
  const byKey = new Map<string, { epic: OwnerEpic; rows: OwnerStepAheadRow[] }>();
  for (const row of rows) {
    const epic = epicFor(row);
    const key = epicKey(epic);
    const group = byKey.get(key) ?? { epic, rows: [] };
    group.rows.push(row);
    byKey.set(key, group);
  }
  return [...byKey.values()];
}
