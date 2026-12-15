import type { Db } from '../../db/client.js';
import { requireItem } from '../model.js';
import { decisionPrint } from '../decisions.js';
import { definitionFor } from './definition-for.js';

/** A terminal transition must remain visible after its child leaves the open set. */
export const STATE_SEQS_SQL = `WITH roots AS (SELECT value AS id FROM json_each(?)),
  github AS (SELECT max(seq) AS seq FROM events INDEXED BY events_item_type_seq
    WHERE item_id IS NULL AND type IN ('sync.ingested', 'github.sync_health_changed', 'github.settings_changed'))
  SELECT roots.id,
    max(
      coalesce((SELECT max(seq) FROM events WHERE item_id = roots.id), 0),
      coalesce((SELECT github.seq FROM github WHERE EXISTS
        (SELECT 1 FROM github_pr_links l INDEXED BY github_pr_links_item
         WHERE l.item_id = roots.id AND l.kind = 'primary' LIMIT 1)), 0),
      coalesce((SELECT max(CASE WHEN child.status NOT IN ('done', 'canceled')
        THEN coalesce((SELECT max(seq) FROM events WHERE item_id = child.id), 0)
        ELSE max(
          coalesce((SELECT max(seq) FROM events WHERE item_id = child.id AND type = 'item.created'), 0),
          coalesce((SELECT max(seq) FROM events WHERE item_id = child.id AND type = 'item.status_changed'), 0),
          coalesce((SELECT max(seq) FROM events WHERE item_id = child.id AND type = 'mutation.undone'), 0)
        ) END) FROM items child INDEXED BY items_epic WHERE child.epic_id = roots.id), 0)
    ) AS seq
  FROM roots`;

export function stateSeqs(db: Db, ids: readonly string[]): Map<string, number> {
  if (ids.length === 0) return new Map();
  const rows = db.sqlite.prepare(STATE_SEQS_SQL).all(JSON.stringify(ids)) as {
    id: string;
    seq: number;
  }[];
  return new Map(rows.map((row) => [row.id, row.seq]));
}

export function tokenFor(itemId: string, version: number, seq: number): string {
  return `ws1.${version}.${itemId}.${seq}`;
}

/**
 * DKT-571: a read's token also carries `.d<print>` of the decisions its reader sees
 * (`decisionPrint`), since they can change with no event on the item. A token
 * without it (`workflow_state.token`) is still accepted, and its decisions count
 * as changed.
 */
const PRINTED = /^(.*)\.d([0-9a-f]{8})$/;

export function withPrint(token: string, print: string): string {
  return `${PRINTED.exec(token)?.[1] ?? token}.d${print}`;
}

/** The token without its print, and the print, or null when it has none. */
export function splitPrint(token: string): { bare: string; print: string | null } {
  const match = PRINTED.exec(token);
  return match ? { bare: match[1]!, print: match[2]! } : { bare: token, print: null };
}

/** The token a read gives an agent now. */
export function stateToken(db: Db, itemId: string, forAgent = true): string {
  const item = requireItem(db, itemId);
  const definition = definitionFor(db, item.project_key);
  return withPrint(
    tokenFor(itemId, definition.version, stateSeqs(db, [itemId]).get(itemId) ?? 0),
    decisionPrint(db, itemId, forAgent),
  );
}

export type TokenRejection = 'malformed' | 'foreign' | 'old_definition' | 'pruned' | 'future';

export function parseKnown(
  known: string,
  itemId: string,
  definitionVersion: number,
  currentSeq: number,
  prunedThroughSeq: number,
): { seq: number; rejected?: undefined } | { seq?: undefined; rejected: TokenRejection } {
  const match = /^ws1\.(0|[1-9]\d*)\.([A-Za-z0-9_-]+)\.(0|[1-9]\d*)$/.exec(known);
  if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[3])))
    return { rejected: 'malformed' };
  if (match[2] !== itemId) return { rejected: 'foreign' };
  if (Number(match[1]) !== definitionVersion) return { rejected: 'old_definition' };
  const seq = Number(match[3]);
  if (seq <= prunedThroughSeq && prunedThroughSeq > 0) return { rejected: 'pruned' };
  if (seq > currentSeq) return { rejected: 'future' };
  return { seq };
}
