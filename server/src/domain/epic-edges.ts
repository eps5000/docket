/** DKT-401: direct and ticket-derived epic dependencies, computed from live links. */
import type { EpicEdge } from '@docket/shared';
import type { Db } from '../db/client.js';
import { crossEpicTicketLinks } from './links.js';
import { BlockIndex } from './model.js';

export function epicEdges(db: Db, scope: { project?: string; epic?: string } = {}): EpicEdge[] {
  const index = new BlockIndex(db);
  const direct = db.sqlite
    .prepare(
      `
    SELECT l.id AS link_id, l.from_id AS "from", l.to_id AS "to"
    FROM links l JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
    WHERE l.type = 'blocks' AND a.type = 'Epic' AND b.type = 'Epic'
      AND (? IS NULL OR a.project_key = ? OR b.project_key = ?)
      AND (? IS NULL OR a.id = ? OR b.id = ?)
    ORDER BY l.from_id, l.to_id
  `,
    )
    .all(
      scope.project ?? null,
      scope.project ?? null,
      scope.project ?? null,
      scope.epic ?? null,
      scope.epic ?? null,
      scope.epic ?? null,
    ) as {
    link_id: string;
    from: string;
    to: string;
  }[];
  const edges: EpicEdge[] = direct.map((link) => ({
    ...link,
    derived: false,
    ticket_pairs: [],
    cleared: !index.state(link.to).blocked_by.includes(link.from),
  }));
  const derived = new Map<string, EpicEdge>();
  for (const link of crossEpicTicketLinks(db, scope)) {
    const key = `${link.from_epic}\0${link.to_epic}`;
    let edge = derived.get(key);
    if (!edge) {
      edge = {
        from: link.from_epic,
        to: link.to_epic,
        derived: true,
        cleared: true,
        ticket_pairs: [],
      };
      derived.set(key, edge);
    }
    const cleared = !index.state(link.to).blocked_by.includes(link.from);
    edge.ticket_pairs.push({ link_id: link.link_id, from: link.from, to: link.to, cleared });
    edge.cleared &&= cleared;
  }
  return [...edges, ...derived.values()].sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      Number(a.derived) - Number(b.derived),
  );
}
