/** DKT-401: direct and ticket-derived epic dependencies, computed from live links. */
import type { EpicEdge } from '@docket/shared';
import type { Db } from '../db/client.js';
import { crossEpicTicketLinks } from './links.js';
import { BlockIndex } from './model.js';

interface EpicEdgeOptions {
  /** Only edges arriving at these epics; useful for a bounded Roadmap page. */
  targetEpics?: readonly string[];
  /** Reuse the read's blocker snapshot when one already exists. */
  index?: BlockIndex;
  /** Roadmap already reads direct blockers from BlockIndex. */
  derivedOnly?: boolean;
  /** Project loose-ticket endpoints to the computed No epic group. */
  includeNoEpic?: boolean;
  /** Headline readers also follow ticket-to-epic and epic-to-ticket links. */
  includeMixed?: boolean;
}

/** Private mark: the Work API strips these before exposing epic_links. */
export type HeadlineEpicEdge = EpicEdge & { mixed?: true };

export function epicEdges(
  db: Db,
  scope: { project?: string; epic?: string } = {},
  options: EpicEdgeOptions = {},
): HeadlineEpicEdge[] {
  if (options.targetEpics?.length === 0) return [];
  const index = options.index ?? new BlockIndex(db);
  const targetIds = options.targetEpics ? JSON.stringify(options.targetEpics) : null;
  const fromGroup = options.includeNoEpic
    ? "COALESCE(a.epic_id, 'no-epic:' || a.project_key)"
    : 'a.epic_id';
  const toGroup = options.includeNoEpic
    ? "COALESCE(b.epic_id, 'no-epic:' || b.project_key)"
    : 'b.epic_id';
  const groupBoundary = options.includeNoEpic
    ? `${fromGroup} <> ${toGroup}`
    : 'a.epic_id IS NOT NULL AND b.epic_id IS NOT NULL AND a.epic_id <> b.epic_id';
  const direct = options.derivedOnly
    ? []
    : (db.sqlite
        .prepare(
          `
    SELECT l.id AS link_id, l.from_id AS "from", l.to_id AS "to"
    FROM links l JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
    WHERE l.type = 'blocks' AND a.type = 'Epic' AND b.type = 'Epic'
      AND (? IS NULL OR a.project_key = ? OR b.project_key = ?)
      AND (? IS NULL OR a.id = ? OR b.id = ?)
      ${targetIds ? 'AND l.to_id IN (SELECT value FROM json_each(?))' : ''}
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
          ...(targetIds ? [targetIds] : []),
        ) as {
        link_id: string;
        from: string;
        to: string;
      }[]);
  const edges: HeadlineEpicEdge[] = direct.map((link) => ({
    ...link,
    derived: false,
    ticket_pairs: [],
    cleared: !index.state(link.to).blocked_by.includes(link.from),
  }));
  const derived = new Map<string, HeadlineEpicEdge>();
  const headlineFrom =
    "CASE WHEN a.type = 'Epic' THEN a.id ELSE COALESCE(a.epic_id, 'no-epic:' || a.project_key) END";
  const headlineTo =
    "CASE WHEN b.type = 'Epic' THEN b.id ELSE COALESCE(b.epic_id, 'no-epic:' || b.project_key) END";
  const derivedFrom = options.includeMixed ? headlineFrom : fromGroup;
  const derivedTo = options.includeMixed ? headlineTo : toGroup;
  const derivedBoundary = options.includeMixed
    ? `${derivedFrom} <> ${derivedTo} AND (a.type = 'Epic' OR b.type = 'Epic' OR ${options.includeNoEpic ? '1' : '(a.epic_id IS NOT NULL AND b.epic_id IS NOT NULL)'})`
    : groupBoundary;
  const derivedKinds = options.includeMixed
    ? "(a.type <> 'Epic' OR b.type <> 'Epic')"
    : "a.type <> 'Epic' AND b.type <> 'Epic'";
  const ticketLinks = targetIds
    ? (db.sqlite
        .prepare(
          `SELECT l.id AS link_id, l.from_id AS "from", l.to_id AS "to",
                  (a.type = 'Epic') <> (b.type = 'Epic') AS mixed,
                  ${derivedFrom} AS from_epic, ${derivedTo} AS to_epic
           FROM links l INDEXED BY links_to
           JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
           WHERE (l.to_id IN (
             SELECT id FROM items INDEXED BY items_epic
             WHERE epic_id IN (SELECT value FROM json_each(?))
           ) ${options.includeMixed ? 'OR l.to_id IN (SELECT value FROM json_each(?))' : ''})
             AND l.type = 'blocks' AND ${derivedKinds}
             AND ${derivedBoundary}
             AND (? IS NULL OR a.project_key = ? OR b.project_key = ?)
             AND (? IS NULL OR ${derivedFrom} = ? OR ${derivedTo} = ?)
           ORDER BY l.from_id, l.to_id`,
        )
        .all(
          targetIds,
          ...(options.includeMixed ? [targetIds] : []),
          scope.project ?? null,
          scope.project ?? null,
          scope.project ?? null,
          scope.epic ?? null,
          scope.epic ?? null,
          scope.epic ?? null,
        ) as ReturnType<typeof crossEpicTicketLinks>)
    : options.includeNoEpic || options.includeMixed
      ? (db.sqlite
          .prepare(
            `SELECT l.id AS link_id, l.from_id AS "from", l.to_id AS "to",
                    (a.type = 'Epic') <> (b.type = 'Epic') AS mixed,
                    ${derivedFrom} AS from_epic, ${derivedTo} AS to_epic
             FROM links l JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
             WHERE l.type = 'blocks' AND ${derivedKinds}
               AND ${derivedBoundary}
               AND (? IS NULL OR a.project_key = ? OR b.project_key = ?)
               AND (? IS NULL OR ${derivedFrom} = ? OR ${derivedTo} = ?)
             ORDER BY l.from_id, l.to_id`,
          )
          .all(
            scope.project ?? null,
            scope.project ?? null,
            scope.project ?? null,
            scope.epic ?? null,
            scope.epic ?? null,
            scope.epic ?? null,
          ) as ReturnType<typeof crossEpicTicketLinks>)
      : crossEpicTicketLinks(db, scope);
  for (const link of ticketLinks) {
    const mixed = 'mixed' in link && Boolean(link.mixed);
    const key = `${link.from_epic}\0${link.to_epic}\0${mixed}`;
    let edge = derived.get(key);
    if (!edge) {
      edge = {
        from: link.from_epic,
        to: link.to_epic,
        derived: true,
        cleared: true,
        ticket_pairs: [],
        ...(mixed ? { mixed: true } : {}),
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
