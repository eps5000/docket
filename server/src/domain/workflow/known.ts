import type { ContextBundle, ContextParts, WorkflowState } from '@docket/shared';
import type { ReadContext, ServiceDeps } from '../contracts.js';
import { requireItem } from '../model.js';
import { definitionFor } from './definition-for.js';
import { evaluate, workflowPageDb } from './engine.js';
import { pageTicketFacts } from './facts.js';
import { parseKnown, stateSeqs, tokenFor, type TokenRejection } from './token.js';
import { AUDIT_LIFECYCLE_KEY } from '../audit-evidence-lifecycle.js';
import type { Config } from '../../config.js';

/**
 * DKT-571: the parts of an item a changes-only read returns, in this order. A part
 * comes back whole, as a full read shows it; nothing within a part is diffed.
 */
export const KNOWN_PARTS = ['answers', 'decisions', 'notes', 'checks', 'links', 'status'] as const;
export type KnownPart = (typeof KNOWN_PARTS)[number];

export type KnownState =
  | { kind: 'unchanged'; token: string }
  /** `ids`: the items whose status moved; `parts`: what changed on the item itself. */
  | { kind: 'delta'; token: string; ids: string[]; since: number; parts: KnownPart[] }
  | { kind: 'full'; token: string; rejected?: TokenRejection };

/** Event types by prefix, then by name. Any other event on the item makes the read full. */
const PART_BY_PREFIX: [string, KnownPart][] = [
  ['question.', 'answers'],
  ['decision.', 'decisions'],
  ['grant.', 'decisions'],
  ['human_review.', 'checks'],
  ['review_move.', 'checks'],
  ['link.', 'links'],
  ['claim.', 'status'],
  ['run.', 'status'],
  ['resource.', 'status'],
];
const PART_BY_TYPE: Record<string, KnownPart> = {
  'owner_note.added': 'notes',
  'note.added': 'notes',
  'producer_note.added': 'notes',
  'plan.updated': 'checks',
  'step.updated': 'checks',
  'subagent.logged': 'checks',
  'checks.updated': 'checks',
  'check.updated': 'checks',
  'artifact.linked': 'links',
  'commit.reported': 'links',
  'branch.reported': 'links',
  'item.status_changed': 'status',
  'item.archived': 'status',
  'item.unarchived': 'status',
  'item.producer_recorded': 'status',
};

/** The part an event on the item changes, or null when only a full read shows it. */
export function partOf(type: string): KnownPart | null {
  return (
    PART_BY_TYPE[type] ?? PART_BY_PREFIX.find(([prefix]) => type.startsWith(prefix))?.[1] ?? null
  );
}

const inOrder = (parts: Iterable<KnownPart>): KnownPart[] => {
  const set = new Set(parts);
  return KNOWN_PARTS.filter((part) => set.has(part));
};

/**
 * Parts that changed without an event since the token (a ready answer, an unread
 * owner note) join a changes-only read; an unchanged one becomes changes-only.
 */
export function withParts(state: KnownState, extra: readonly KnownPart[]): KnownState {
  if (extra.length === 0 || state.kind === 'full') return state;
  if (state.kind === 'delta') return { ...state, parts: inOrder([...state.parts, ...extra]) };
  const seq = Number(state.token.slice(state.token.lastIndexOf('.') + 1));
  return { kind: 'delta', token: state.token, ids: [], since: seq, parts: inOrder(extra) };
}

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
  ) SELECT e.seq, e.item_id, e.type,
    CASE WHEN e.type LIKE 'decision.%' THEN (SELECT d.question_id FROM decision_records d
      WHERE d.id = json_extract(e.data, '$.decision_id')) END AS question_id
    FROM watched
    JOIN events e INDEXED BY events_item ON e.item_id = watched.id
    WHERE e.seq > ? ORDER BY e.seq LIMIT ?`,
    )
    .all(id, id, parsed.seq, CHANGE_LIMIT + 1) as {
    seq: number;
    item_id: string;
    type: string;
    question_id: string | null;
  }[];
  if (events.length > CHANGE_LIMIT) return { kind: 'full', token };
  const parts = new Set<KnownPart>();
  for (const event of events) {
    // A child of an epic shows in its read only by its status (`changed_tickets`).
    // An answer's decision (DKT-570) is that answer kept as the owner's: it travels as the
    // answer, and agents see the record only once the answer is given.
    const part = event.item_id !== id ? null : event.question_id ? 'answers' : partOf(event.type);
    if (event.type !== 'item.status_changed' && part === null) return { kind: 'full', token };
    parts.add(part ?? 'status');
  }
  return {
    kind: 'delta',
    token,
    ids: [
      ...new Set(
        events.filter((event) => event.type === 'item.status_changed').map((e) => e.item_id),
      ),
    ],
    since: parsed.seq,
    parts: inOrder(parts),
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
      : { kind: 'delta', token, ids: [], since: parsed.seq, parts: [] };
  const bounded = r.db.sqlite
    .prepare('SELECT seq FROM events WHERE project_key = ? AND seq > ? ORDER BY seq LIMIT ?')
    .all(project, parsed.seq, CHANGE_LIMIT + 1) as { seq: number }[];
  return bounded.length > CHANGE_LIMIT
    ? { kind: 'full', token }
    : { kind: 'delta', token, ids: [], since: parsed.seq, parts: [] };
}

/** The `get_item` fields each part brings. Status travels in `workflow_state`. */
const ITEM_FIELDS: Record<KnownPart, string[]> = {
  answers: ['open_question'],
  decisions: ['decisions'],
  notes: ['unread_owner_notes'],
  checks: ['checklist'],
  links: ['links', 'artifacts', 'commits'],
  status: [],
};

/**
 * The `get_item` fields of the parts that changed, within those the agent asked
 * for; null when only the status changed, which `workflow_state` carries alone.
 */
export function itemPartFields(
  parts: readonly KnownPart[],
  requested?: readonly string[],
): string[] | null {
  if (parts.every((part) => part === 'status')) return null;
  const fields = parts
    .flatMap((part) => ITEM_FIELDS[part])
    .filter((field) => !requested || requested.includes(field));
  // `id` and `version` always come; the title only when the agent named no fields.
  return requested ? (fields.length > 0 ? fields : ['id']) : ['title', ...fields];
}

/** The cut markers that belong to a part (context.ts `assemble`). */
const MARKERS: Partial<Record<KnownPart, RegExp>> = {
  answers: /ready answer|more question/,
  decisions: /decision|typed grant/,
  checks: /current step/,
  links: /cleared blocker|dependent/,
};

/** The sections of a full context that belong to the parts that changed, as it shows them. */
export function contextParts(bundle: ContextBundle, parts: readonly KnownPart[]): ContextParts {
  const has = (part: KnownPart) => parts.includes(part);
  const it = bundle.item;
  const cuts = bundle.truncated_sections.filter((marker) =>
    parts.some((part) => MARKERS[part]?.test(marker)),
  );
  return {
    item: {
      id: it.id,
      title: it.title,
      type: it.type,
      status: it.status,
      priority: it.priority,
      version: it.version,
      ...(has('answers')
        ? { open_question: it.open_question, ...(it.questions ? { questions: it.questions } : {}) }
        : {}),
      ...(has('notes') ? { unread_owner_notes: it.unread_owner_notes } : {}),
    },
    ...(has('decisions')
      ? {
          decisions: bundle.decisions,
          ...(bundle.grants?.length ? { grants: bundle.grants } : {}),
          ...(bundle.grant_rejections ? { grant_rejections: bundle.grant_rejections } : {}),
        }
      : {}),
    ...(has('checks') ? { current_step: bundle.current_step ?? null } : {}),
    ...(has('links')
      ? {
          blockers: bundle.blockers,
          dependents: bundle.dependents,
          ...(bundle.wait_kind ? { wait_kind: bundle.wait_kind } : {}),
        }
      : {}),
    ...(cuts.length > 0 ? { truncated_sections: cuts } : {}),
  };
}

/** Read-only known-token operations behind the domain service boundary. */
export function createKnownService(deps: ServiceDeps) {
  return {
    inspectItem: inspectItemKnown,
    delta: (r: ReadContext, id: string, state: Extract<KnownState, { kind: 'delta' }>) =>
      knownDelta(r, deps.config, id, state),
    inspectDigest: digestKnown,
    withParts,
    itemPartFields,
    contextParts,
  };
}
