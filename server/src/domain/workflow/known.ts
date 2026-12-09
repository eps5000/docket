import type { WorkflowState } from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { requireItem } from '../model.js';
import { definitionFor } from './definition-for.js';
import { evaluate, workflowPageDb } from './engine.js';
import { pageTicketFacts } from './facts.js';
import { parseKnown, stateSeqs, tokenFor, type TokenRejection } from './token.js';
import { AUDIT_LIFECYCLE_KEY } from '../audit-evidence-lifecycle.js';
import type { Config } from '../../config.js';

export type KnownState =
  | { kind: 'unchanged'; token: string }
  | { kind: 'delta'; token: string; ids: string[]; since: number }
  | { kind: 'full'; token: string; rejected?: TokenRejection };

/** The retained audit boundary, read without walking event history on every poll. */
function prunedThrough(r: ReadContext): number {
  const row = r.db.sqlite
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(AUDIT_LIFECYCLE_KEY) as { value: string } | undefined;
  if (!row) return 0;
  try {
    const value = JSON.parse(row.value) as { pruned_through_seq?: unknown };
    return typeof value.pruned_through_seq === 'number' &&
      Number.isSafeInteger(value.pruned_through_seq) &&
      value.pruned_through_seq >= 0
      ? value.pruned_through_seq
      : Number.MAX_SAFE_INTEGER;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

const CHANGE_LIMIT = 100;

/** A known item read never writes, and replays only a bounded set of relevant events. */
export function inspectItemKnown(r: ReadContext, id: string, known?: string): KnownState {
  const item = requireItem(r.db, id);
  const version = definitionFor(r.db, item.project_key).version;
  const currentSeq = stateSeqs(r.db, [id]).get(id) ?? 0;
  const token = tokenFor(id, version, currentSeq);
  if (known === undefined) return { kind: 'full', token };
  const parsed = parseKnown(known, id, version, currentSeq, prunedThrough(r));
  if (parsed.rejected) return { kind: 'full', token, rejected: parsed.rejected };
  if (parsed.seq === currentSeq) return { kind: 'unchanged', token };

  const events = r.db.sqlite
    .prepare(
      `WITH watched AS (
    SELECT id FROM items WHERE id = ?
    UNION ALL SELECT id FROM items INDEXED BY items_epic WHERE epic_id = ?
  ) SELECT e.seq, e.item_id, e.type FROM watched
    JOIN events e INDEXED BY events_item ON e.item_id = watched.id
    WHERE e.seq > ? ORDER BY e.seq LIMIT ?`,
    )
    .all(id, id, parsed.seq, CHANGE_LIMIT + 1) as {
    seq: number;
    item_id: string;
    type: string;
  }[];
  if (events.length > CHANGE_LIMIT || events.some((event) => event.type !== 'item.status_changed'))
    return { kind: 'full', token };
  return {
    kind: 'delta',
    token,
    ids: [...new Set(events.map((event) => event.item_id))],
    since: parsed.seq,
  };
}

export function knownDelta(
  r: ReadContext,
  config: Config,
  id: string,
  state: Extract<KnownState, { kind: 'delta' }>,
): {
  token: string;
  workflow_state: WorkflowState;
  changed_tickets: {
    id: string;
    title: string;
    status: WorkflowState['status'];
    substatus: WorkflowState['substatus'];
    next_owner: WorkflowState['next_owner'];
    next_action: string | null;
    token: string;
  }[];
} {
  const db = workflowPageDb(r.db);
  const ids = [...new Set([id, ...state.ids])];
  const snapshots = pageTicketFacts(r.db, ids, true, undefined, r.now);
  const seqs = stateSeqs(r.db, ids);
  const definition = definitionFor(db, requireItem(db, id).project_key);
  const owner_cache = new Map<string, WorkflowState['next_owner']>();
  const evaluated = new Map(
    ids.map((itemId) => [
      itemId,
      evaluate(db, itemId, r.now, {
        config,
        snapshot: snapshots.get(itemId),
        definition,
        owner_cache,
        token_seq: seqs.get(itemId),
      }),
    ]),
  );
  const rows = r.db.sqlite
    .prepare(
      `SELECT id, title, status, type FROM items
    WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(state.ids)) as {
    id: string;
    title: string;
    status: WorkflowState['status'];
    type: string;
  }[];
  return {
    token: state.token,
    workflow_state: evaluated.get(id)!,
    changed_tickets: rows
      .filter((row) => row.type !== 'Epic')
      .map((row) => {
        const state = evaluated.get(row.id)!;
        return {
          id: row.id,
          title: row.title,
          status: row.status,
          substatus: state.substatus,
          next_owner: state.next_owner,
          next_action: state.next_action,
          token: state.token,
        };
      }),
  };
}

/**
 * The digest token is the project's workflow token plus `.r<roadmap revision>`
 * (DKT-301; BUILD_SPEC §5.65). The roadmap is one global order, so a reorder
 * written under another project renumbers this project's ranks without an event
 * of its own; the revision (one primary-key read) makes the old token stale.
 *
 * A blocker that lives in another project is the same kind of outside change: its
 * status moves under that project's events, yet it can unblock a ranked epic here
 * and change `next_to_start`. So the token also carries `.b<newest event of those
 * blockers>`, left off while the project has none. It is compared for equality only,
 * so a link that goes away (the number falls or vanishes) still reads as changed.
 */
const REVISION_SUFFIX = /^(.*)\.r(0|[1-9]\d*)(?:\.b(0|[1-9]\d*))?$/;

/**
 * The newest event on any item in another project that blocks one of this project's
 * ranked epics, or 0. One indexed read per such blocker (`links_to`, `events_item`);
 * bounded by the project's roadmap entries, never by events.
 */
const OUTSIDE_BLOCKER_SEQ_SQL = `SELECT coalesce(max(
    (SELECT coalesce(max(e.seq), 0) FROM events e WHERE e.item_id = l.from_id)
  ), 0) AS seq
  FROM roadmap_entries re
  JOIN items epic ON epic.id = re.epic_id AND epic.project_key = ?
  JOIN links l INDEXED BY links_to ON l.to_id = re.epic_id AND l.type = 'blocks'
  JOIN items blocker ON blocker.id = l.from_id AND blocker.project_key != ?`;

export function digestKnown(r: ReadContext, project: string, known?: string): KnownState {
  const exists = r.db.sqlite
    .prepare('SELECT 1 FROM projects WHERE key = ? AND deleted_at IS NULL')
    .get(project);
  if (!exists) {
    // Preserve get_digest's ordinary project refusal before a token can short-circuit it.
    return { kind: 'full', token: tokenFor(project, 1, 0) };
  }
  const version = definitionFor(r.db, project).version;
  const latest = (
    r.db.sqlite
      .prepare('SELECT coalesce(max(seq), 0) AS seq FROM events WHERE project_key = ?')
      .get(project) as { seq: number }
  ).seq;
  const revision = (
    r.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as
      { revision: number } | undefined
  )?.revision;
  const outside = (
    r.db.sqlite.prepare(OUTSIDE_BLOCKER_SEQ_SQL).get(project, project) as { seq: number }
  ).seq;
  const token = `${tokenFor(project, version, latest)}.r${revision ?? 0}${
    outside > 0 ? `.b${outside}` : ''
  }`;
  if (known === undefined) return { kind: 'full', token };
  // A token without the suffix (from before the roadmap) can't prove the ranks are current.
  const suffixed = REVISION_SUFFIX.exec(known);
  const sameRevision =
    suffixed !== null &&
    Number(suffixed[2]) === (revision ?? 0) &&
    Number(suffixed[3] ?? 0) === outside;
  const parsed = parseKnown(
    suffixed ? suffixed[1]! : known,
    project,
    version,
    latest,
    prunedThrough(r),
  );
  if (parsed.rejected) return { kind: 'full', token, rejected: parsed.rejected };
  if (parsed.seq === latest)
    return sameRevision
      ? { kind: 'unchanged', token }
      : { kind: 'delta', token, ids: [], since: parsed.seq };
  const bounded = r.db.sqlite
    .prepare('SELECT seq FROM events WHERE project_key = ? AND seq > ? ORDER BY seq LIMIT ?')
    .all(project, parsed.seq, CHANGE_LIMIT + 1) as { seq: number }[];
  return bounded.length > CHANGE_LIMIT
    ? { kind: 'full', token }
    : { kind: 'delta', token, ids: [], since: parsed.seq };
}

/** Read-only known-token operations behind the domain service boundary. */
export function createKnownService(deps: ServiceDeps) {
  return {
    inspectItem: inspectItemKnown,
    delta: (r: ReadContext, id: string, state: Extract<KnownState, { kind: 'delta' }>) =>
      knownDelta(r, deps.config, id, state),
    inspectDigest: digestKnown,
  };
}
