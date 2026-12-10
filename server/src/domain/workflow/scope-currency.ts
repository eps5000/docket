import type { Db } from '../../db/client.js';

/** Scope judges the ticket's deliverable, not its execution bookkeeping. */
export const SCOPE_CONTENT_EVENT_SQL = `(
  e.type = 'shared.declared'
  OR (e.type = 'item.split' AND json_array_length(json_extract(e.data, '$.moved')) > 0)
  OR (e.type = 'item.updated' AND (
    json_extract(e.data, '$.changed.outcome_md') IS NOT NULL
    OR json_extract(e.data, '$.changed.acceptance') IS NOT NULL
    OR json_extract(e.data, '$.changed.type') IS NOT NULL
    OR json_extract(e.data, '$.changed.epic_id') IS NOT NULL
  ))
)`;

export const SCOPE_DESIGN_EVENT_SQL = `(
  e.type = 'document.added'
  AND json_extract(e.data, '$.scope_design_changed') = 1
)`;

export interface ScopeChange {
  seq: number;
  at: string;
  type: string;
  data: string;
}

/** Two indexed, bounded reads serve all tickets on a workflow page. */
export function scopeChangeSeqs(
  db: Db,
  itemIds: readonly string[],
  epicIds: readonly string[],
): { tickets: Map<string, number>; designs: Map<string, number> } {
  const tickets = new Map<string, number>();
  const designs = new Map<string, number>();
  if (itemIds.length)
    for (const row of db.sqlite
      .prepare(
        `SELECT e.item_id, max(e.seq) AS seq FROM events e INDEXED BY events_item_type_seq
         WHERE e.item_id IN (SELECT value FROM json_each(?)) AND ${SCOPE_CONTENT_EVENT_SQL}
         GROUP BY e.item_id`,
      )
      .all(JSON.stringify(itemIds)) as { item_id: string; seq: number }[])
      tickets.set(row.item_id, row.seq);
  if (epicIds.length)
    for (const row of db.sqlite
      .prepare(
        `SELECT e.item_id, max(e.seq) AS seq FROM events e INDEXED BY events_item_type_seq
         WHERE e.item_id IN (SELECT value FROM json_each(?)) AND ${SCOPE_DESIGN_EVENT_SQL}
         GROUP BY e.item_id`,
      )
      .all(JSON.stringify([...new Set(epicIds)])) as { item_id: string; seq: number }[])
      designs.set(row.item_id, row.seq);
  return { tickets, designs };
}

export function scopeChangeSeq(db: Db, itemId: string, epicId: string | null): number {
  const changes = scopeChangeSeqs(db, [itemId], epicId ? [epicId] : []);
  return Math.max(changes.tickets.get(itemId) ?? 0, changes.designs.get(epicId ?? '') ?? 0);
}

/** The cause is read only when a stale result needs an actionable message. */
export function latestScopeChange(
  db: Db,
  itemId: string,
  epicId: string | null,
  afterSeq: number,
): ScopeChange | null {
  const ticket = db.sqlite
    .prepare(
      `SELECT e.seq, e.at, e.type, e.data FROM events e INDEXED BY events_item_type_seq
       WHERE e.item_id = ? AND e.seq > ? AND ${SCOPE_CONTENT_EVENT_SQL}
       ORDER BY e.seq DESC LIMIT 1`,
    )
    .get(itemId, afterSeq) as ScopeChange | undefined;
  const design = epicId
    ? (db.sqlite
        .prepare(
          `SELECT e.seq, e.at, e.type, e.data FROM events e INDEXED BY events_item_type_seq
           WHERE e.item_id = ? AND e.seq > ? AND ${SCOPE_DESIGN_EVENT_SQL}
           ORDER BY e.seq DESC LIMIT 1`,
        )
        .get(epicId, afterSeq) as ScopeChange | undefined)
    : undefined;
  if (!ticket) return design ?? null;
  if (!design) return ticket;
  return ticket.seq > design.seq ? ticket : design;
}

export function scopeChangeLabel(change: ScopeChange): string {
  if (change.type === 'shared.declared') return 'shared parts';
  if (change.type === 'item.split') return 'acceptance';
  if (change.type === 'document.added') return 'approved epic design';
  const changed = (JSON.parse(change.data) as { changed?: Record<string, unknown> }).changed ?? {};
  if ('epic_id' in changed) return 'epic';
  if ('type' in changed) return 'type';
  if ('acceptance' in changed) return 'acceptance';
  if ('outcome_md' in changed) return 'outcome';
  return 'scoped content';
}
