/**
 * Tickets added to an epic after it started (owner decision 62; BUILD_SPEC
 * §5.45).
 *
 * An epic *started* when work on it began: the later of its first move to
 * In progress (its first `item.status_changed` to `progress`, or its creation
 * for an import) and its first ticket's. A ticket *joined* the epic when
 * it was created in it, or at its latest `update_item epic` into it, as its
 * events record; one with no such event (imported or seeded) never counts. A
 * ticket that joined after the epic started was **added mid-flight**. A split
 * joins at its own creation, even when the original predates Build (DKT-561).
 * Computed from events on read without a migration.
 *
 * New tickets land in Inbox, so one still in Inbox is **untriaged**. The
 * producer triages it (a bug to Ready in this epic, or to the epic it belongs
 * in; a story to the owner: add, defer or drop). Until then:
 * - `get_digest` lists "Added since this epic started: N untriaged";
 * - epic cards, the epic page and the map mark the tickets added mid-flight;
 * - the epic can't move to Done (`assertEpicTriaged`).
 *
 * **The record (DKT-60 FR-306, FR-401, FR-402; feedback-loop.md v3 §1,
 * guardrails.md G3c).** Each ticket added mid-flight carries a reason
 * (`items.midflight_reason`, `midflight_note`), set with `update_item` by the
 * producer at triage and corrected by the owner (`item.midflight_reason_set`;
 * an owner change of an existing reason is a counted correction). Until one
 * is set, a `coverage-gap` Bug defaults to `planning_miss` and a ticket whose
 * text cites an owner-approved known gap in its epic to `known_gap`; a ticket
 * with neither is *unclassified* and holds the Release
 * (`midflight_unclassified`). One moved to Ready by the label that created it
 * is *self-readied*: shown to the owner until acknowledged
 * (`item.self_ready_acknowledged`, undoable), never blocking a claim.
 */
import {
  COVERAGE_GAP_DEFAULT_REASON,
  COVERAGE_GAP_LABEL,
  MIDFLIGHT_REASON_GUIDANCE,
  ToolError,
  midflightReasonWords,
  type EpicMidflight,
  type MidflightReason,
  type MidflightTicket,
  type SelfReadiedRow,
} from '@docket/shared';
import type { Db } from '../db/client.js';
import { agentStatus, seenByAgents } from './decisions.js';
import { storedGaps } from './epic-readiness.js';
import { activeLead, callerName, requireItem, type ItemRow } from './model.js';
import type { WriteContext } from './write.js';

/**
 * Open epics where work has begun, with when: the later of the epic's first
 * move to In progress (or its creation, for an import) and its first ticket's.
 * An epic none of whose tickets has started yet has nothing mid-flight, so an
 * old-style breakdown (claim the epic, then create its tickets) isn't new work.
 */
function startedEpics(db: Db, epicIds?: readonly string[]): Map<string, string> {
  const rows = db.sqlite
    .prepare(
      `SELECT ep.id, coalesce(es.first_progress_at, ep.created_at) AS epic_at,
         (SELECT min(ts.first_progress_at) FROM items t
          JOIN workflow_event_summary ts ON ts.item_id = t.id
          WHERE t.epic_id = ep.id) AS ticket_at
       FROM items ep
       LEFT JOIN workflow_event_summary es ON es.item_id = ep.id
       WHERE ep.type = 'Epic' AND ep.status IN ('progress', 'review') AND ep.archived_at IS NULL
         ${epicIds ? 'AND ep.id IN (SELECT value FROM json_each(?))' : ''}`,
    )
    .all(...(epicIds ? [JSON.stringify(epicIds)] : [])) as {
    id: string;
    epic_at: string;
    ticket_at: string | null;
  }[];
  return new Map(
    rows
      .filter((r) => r.ticket_at !== null)
      .map((r) => [r.id, r.ticket_at! > r.epic_at ? r.ticket_at! : r.epic_at]),
  );
}

/** When `epicId` started (DKT-60 FR-307: agents' new tickets there land in Inbox); null if it hasn't. */
export function epicStartedAt(db: Db, epicId: string): string | null {
  return startedEpics(db, [epicId]).get(epicId) ?? null;
}

/**
 * Each started epic's tickets added after it started, oldest addition first.
 * Decision 67: never its Release, which a migration may create in a running epic.
 */
export function midflightByEpic(db: Db, epicIds?: readonly string[]): Map<string, EpicMidflight> {
  const out = new Map<string, EpicMidflight>();
  if (epicIds && epicIds.length === 0) return out;
  const started = startedEpics(db, epicIds);
  if (started.size === 0) return out;
  const rows = db.sqlite
    .prepare(
      `SELECT i.id, i.title, i.type, i.status, i.epic_id,
         CASE WHEN s.last_join_epic_id = i.epic_id THEN s.last_join_at ELSE NULL END AS added_at
       FROM items i
       LEFT JOIN workflow_event_summary s ON s.item_id = i.id
       WHERE i.epic_id IN (SELECT value FROM json_each(?)) AND i.type NOT IN ('Epic', 'Release')
         AND i.archived_at IS NULL AND i.status <> 'canceled'`,
    )
    .all(JSON.stringify([...started.keys()])) as (Omit<
    MidflightTicket,
    'untriaged' | 'added_at'
  > & {
    epic_id: string;
    added_at: string | null;
  })[];
  for (const r of rows) {
    const since = started.get(r.epic_id)!;
    const added = r.added_at;
    if (added === null || added <= since) continue;
    const m = out.get(r.epic_id) ?? { started_at: since, added: [], untriaged: 0 };
    const untriaged = r.status === 'inbox';
    m.added.push({
      id: r.id,
      title: r.title,
      type: r.type,
      status: r.status,
      added_at: added,
      untriaged,
    });
    if (untriaged) m.untriaged += 1;
    out.set(r.epic_id, m);
  }
  for (const m of out.values()) {
    m.added.sort((a, b) => a.added_at.localeCompare(b.added_at) || a.id.localeCompare(b.id));
  }
  enrich(db, out);
  return out;
}

interface RecordRow {
  id: string;
  epic_id: string;
  status: string;
  midflight_reason: MidflightReason | null;
  midflight_note: string | null;
  text: string;
  coverage_gap: number;
  created_by: string | null;
  /** The newest move to Ready by an agent: `{seq, at, by}` as JSON. */
  readied: string | null;
  /** The newest acknowledgement (or its undo) after that move: 1 when it stands. */
  acked: number | null;
}

/** An agent event's label: the call's, else its run's. */
const LABEL_OF = `coalesce(e.label, (SELECT r.label FROM runs r WHERE r.id = e.run_id))`;

/**
 * Each mid-flight ticket's reason (stored, else a default) and whether it was
 * self-readied and still unacknowledged; each epic's count of unclassified.
 */
function enrich(db: Db, out: Map<string, EpicMidflight>): void {
  const ids = [...out.values()].flatMap((m) => m.added.map((t) => t.id));
  if (ids.length === 0) return;
  const rows = db.sqlite
    .prepare(
      `SELECT i.id, i.epic_id, i.status, i.midflight_reason, i.midflight_note,
         coalesce(i.description_md, '') || char(10) || coalesce(i.outcome_md, '') AS text,
         EXISTS (SELECT 1 FROM item_labels il JOIN labels l ON l.id = il.label_id
                 WHERE il.item_id = i.id AND l.name = ?) AS coverage_gap,
         (SELECT ${LABEL_OF} FROM events e WHERE e.item_id = i.id AND e.type = 'item.created'
            AND e.actor_kind = 'agent' ORDER BY e.seq LIMIT 1) AS created_by,
         (SELECT json_object('seq', e.seq, 'at', e.at, 'by', ${LABEL_OF}) FROM events e INDEXED BY events_ready_item_seq
          WHERE e.item_id = i.id AND e.type = 'item.status_changed'
            AND json_extract(e.data, '$.status.new') = 'ready' ORDER BY e.seq DESC LIMIT 1
         ) AS readied,
         (SELECT json_extract(a.data, '$.undo_of') IS NULL FROM events a
          WHERE a.item_id = i.id AND a.type = 'item.self_ready_acknowledged'
            AND a.seq > (SELECT max(e.seq) FROM events e INDEXED BY events_ready_item_seq WHERE e.item_id = i.id
              AND e.type = 'item.status_changed' AND json_extract(e.data, '$.status.new') = 'ready')
          ORDER BY a.seq DESC LIMIT 1) AS acked
       FROM items i WHERE i.id IN (SELECT value FROM json_each(?))`,
    )
    .all(COVERAGE_GAP_LABEL, JSON.stringify(ids)) as RecordRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const gaps = approvedGaps(db, [...out.keys()]);
  for (const [epic, m] of out) {
    let unclassified = 0;
    for (const t of m.added) {
      const r = byId.get(t.id);
      if (!r) continue;
      const reason = r.midflight_reason
        ? { reason: r.midflight_reason, note: r.midflight_note ?? '' }
        : defaultReason(r, gaps.get(epic) ?? []);
      if (reason) Object.assign(t, reason);
      else unclassified += 1;
      const self = selfReadied(r);
      if (self) t.self_readied = self;
    }
    if (unclassified > 0) m.unclassified = unclassified;
  }
}

/** Created and moved to Ready by the same agent label, not acknowledged, and still past Planning. */
function selfReadied(r: RecordRow): MidflightTicket['self_readied'] {
  if (!r.created_by || !r.readied || r.acked === 1) return undefined;
  if (r.status === 'inbox' || r.status === 'planning') return undefined;
  const readied = JSON.parse(r.readied) as { at: string; by: string | null };
  return readied.by === r.created_by ? { label: r.created_by, readied_at: readied.at } : undefined;
}

interface ApprovedGap {
  item: string;
  gap: string;
}

/** Owner-approved known gaps on each epic and its tickets (what a `known_gap` default cites). */
function approvedGaps(db: Db, epicIds: readonly string[]): Map<string, ApprovedGap[]> {
  const out = new Map<string, ApprovedGap[]>();
  for (const r of db.sqlite
    .prepare(
      `SELECT id, coalesce(epic_id, id) AS epic, known_gaps FROM items
       WHERE known_gaps IS NOT NULL AND (id IN (SELECT value FROM json_each(?))
         OR epic_id IN (SELECT value FROM json_each(?)))`,
    )
    .all(JSON.stringify(epicIds), JSON.stringify(epicIds)) as {
    id: string;
    epic: string;
    known_gaps: string;
  }[]) {
    const s = storedGaps(r.known_gaps);
    if (!s?.gaps.some((g) => g.approved)) continue;
    const list = out.get(r.epic) ?? [];
    for (const g of s.gaps) if (g.approved) list.push({ item: r.id, gap: g.gap });
    out.set(r.epic, list);
  }
  return out;
}

/** Gap text short enough to be a word or two doesn't count as a citation. */
const CITED_MIN = 12;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** FR-401 defaults, until the producer confirms or changes them. */
function defaultReason(
  r: RecordRow,
  gaps: readonly ApprovedGap[],
): Pick<MidflightTicket, 'reason' | 'note' | 'reason_default'> | null {
  if (r.coverage_gap) {
    return {
      reason: COVERAGE_GAP_DEFAULT_REASON,
      note: `A ${COVERAGE_GAP_LABEL} Bug: the coverage check found what planning missed.`,
      reason_default: true,
    };
  }
  const text = norm(r.text);
  const cited = gaps.find(
    (g) => g.item !== r.id && norm(g.gap).length >= CITED_MIN && text.includes(norm(g.gap)),
  );
  if (!cited) return null;
  return {
    reason: 'known_gap',
    note: clip(`Cites ${cited.item}'s approved known gap: ${cited.gap}`, NOTE_MAX),
    reason_default: true,
  };
}

const NOTE_MAX = 500;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The ticket's own entry, when it was added to its epic after the epic started. */
export function midflightTicketOf(
  db: Db,
  item: Pick<ItemRow, 'id' | 'epic_id'>,
): MidflightTicket | null {
  if (!item.epic_id) return null;
  return (
    midflightByEpic(db, [item.epic_id])
      .get(item.epic_id)
      ?.added.find((t) => t.id === item.id) ?? null
  );
}

/** FR-402: the epic's mid-flight tickets with no reason, stored or default. */
export function unclassifiedOf(db: Db, epicId: string): string[] {
  const m = midflightByEpic(db, [epicId]).get(epicId);
  return m ? m.added.filter((t) => !t.reason).map((t) => t.id) : [];
}

/** FR-306: Needs you's cards, a ticket each, in the scope's started epics. */
export function selfReadiedRows(db: Db, scope: 'all' | string): SelfReadiedRow[] {
  const epics = (
    db.sqlite
      .prepare(
        `SELECT id FROM items WHERE type = 'Epic' AND status IN ('progress', 'review')
         AND archived_at IS NULL ${scope === 'all' ? '' : 'AND project_key = ?'}`,
      )
      .all(...(scope === 'all' ? [] : [scope])) as { id: string }[]
  ).map((e) => e.id);
  const rows: SelfReadiedRow[] = [];
  for (const [epic, m] of midflightByEpic(db, epics)) {
    for (const t of m.added) {
      if (!t.self_readied) continue;
      const item = requireItem(db, t.id);
      rows.push({
        item_id: t.id,
        title: t.title,
        project: item.project_key,
        epic,
        label: t.self_readied.label,
        readied_at: t.self_readied.readied_at,
        version: item.version,
        status: item.status,
        lead: activeLead(db, t.id)?.client ?? null,
      });
    }
  }
  return rows.sort(
    (a, b) => a.readied_at.localeCompare(b.readied_at) || a.item_id.localeCompare(b.item_id),
  );
}

// ---- Writes ----

const KEY_RE = /\b[A-Z][A-Z0-9]*-\d+\b/g;
const DECISION_RE = /\bdec_[A-Za-z0-9]+\b/g;

/** A `known_gap` note's citation: another ticket's key, a decision ID, or a known gap's text. */
function citesRecord(db: Db, item: ItemRow, note: string, owner: boolean): boolean {
  const keys = [...note.matchAll(KEY_RE)].map((x) => x[0]).filter((k) => k !== item.id);
  if (keys.length > 0) {
    const hit = db.sqlite
      .prepare('SELECT 1 FROM items WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1')
      .get(JSON.stringify(keys));
    if (hit) return true;
  }
  const decisions = [...note.matchAll(DECISION_RE)].map((x) => x[0]);
  if (decisions.length > 0) {
    const hit = db.sqlite
      .prepare(
        `SELECT 1 FROM decision_records d WHERE d.id IN (SELECT value FROM json_each(?))
         AND d.project_key = ? AND (? OR ${seenByAgents('d')}) LIMIT 1`,
      )
      .get(JSON.stringify(decisions), item.project_key, owner ? 1 : 0);
    if (hit) return true;
  }
  const text = norm(note);
  return (
    db.sqlite
      .prepare(
        `SELECT known_gaps FROM items WHERE known_gaps IS NOT NULL AND id <> ?
         AND (id = ? OR epic_id = ?)`,
      )
      .all(item.id, item.epic_id, item.epic_id) as { known_gaps: string }[]
  ).some((r) =>
    (storedGaps(r.known_gaps)?.gaps ?? []).some(
      (g) => norm(g.gap).length >= CITED_MIN && text.includes(norm(g.gap)),
    ),
  );
}

/** `new_scope` needs the owner on record: the owner created it, an owner decision, or an answer. */
function ownerOnRecord(db: Db, item: ItemRow, note: string): boolean {
  const created = db.sqlite
    .prepare(
      "SELECT 1 FROM events WHERE item_id = ? AND type = 'item.created' AND actor_kind = 'owner' LIMIT 1",
    )
    .get(item.id);
  if (created) return true;
  const decisions = [...note.matchAll(DECISION_RE)].map((x) => x[0]);
  if (
    decisions.length > 0 &&
    db.sqlite
      .prepare(
        // DKT-570: only by an agent (the owner skips this check), so the agent's rule applies.
        `SELECT 1 FROM decision_records d WHERE d.id IN (SELECT value FROM json_each(?))
         AND d.project_key = ? AND d.authority = 'owner' AND ${agentStatus('d')} = 'active'
         AND ${seenByAgents('d')} LIMIT 1`,
      )
      .get(JSON.stringify(decisions), item.project_key)
  )
    return true;
  return !!db.sqlite
    .prepare(
      `SELECT 1 FROM questions WHERE item_id IN (?, ?) AND answered_at IS NOT NULL
       AND withdrawn_at IS NULL LIMIT 1`,
    )
    .get(item.id, item.epic_id ?? item.id);
}

/** An item row as `SELECT *` reads it, with the DKT-81 columns. */
export type MidflightItemRow = ItemRow & {
  midflight_reason?: MidflightReason | null;
  midflight_note?: string | null;
};

function invalid(field: string, why: string, message: string): never {
  throw new ToolError('validation', message, { details: { fields: { [field]: why } } });
}

/**
 * FR-401: set (or, for the owner, correct) a mid-flight ticket's reason and
 * note. Refused with `validation` when the ticket wasn't added mid-flight,
 * the note is missing, a `known_gap` note cites no earlier record, or an
 * agent's `new_scope` has no owner decision on record. One event, undoable.
 */
export function setMidflightReason(
  w: WriteContext,
  item: MidflightItemRow,
  input: { midflight_reason?: MidflightReason | undefined; midflight_note?: string | undefined },
): number | null {
  const owner = w.actor.kind === 'owner';
  const entry = midflightTicketOf(w.db, item);
  if (!entry) {
    invalid(
      'midflight_reason',
      'not added mid-flight',
      `${item.id} wasn't added to ${item.epic_id ? `epic ${item.epic_id}` : 'an epic'} after it started, so it has no mid-flight reason to set.`,
    );
  }
  const reason = input.midflight_reason ?? item.midflight_reason;
  const note = input.midflight_note?.trim();
  if (!reason) {
    invalid(
      'midflight_reason',
      'required with midflight_note',
      'Send midflight_reason with midflight_note: known_gap, new_scope, external, planning_miss or defect.',
    );
  }
  if (!note) {
    invalid(
      'midflight_note',
      'required',
      `midflight_note is required: one sentence naming the plan item, gap or decision that ${midflightReasonWords(reason!)} rests on.`,
    );
  }
  if (reason === 'known_gap' && !citesRecord(w.db, item, note!, owner)) {
    invalid(
      'midflight_note',
      'cites no earlier record',
      `known_gap must cite the earlier record (a ticket key, decision ID or known-gap text); if there is none, the gap was found, not planned: ${MIDFLIGHT_REASON_GUIDANCE.planning_miss.use}`,
    );
  }
  if (reason === 'new_scope' && !owner && !ownerOnRecord(w.db, item, note!)) {
    invalid(
      'midflight_reason',
      'no owner decision on record',
      "new_scope needs the owner's decision on record: the owner created the ticket, an answered question, or an owner decision ID in the note. Without it, it isn't new scope: an agent decided the work was needed (planning_miss, or known_gap with the earlier record).",
    );
  }
  const was = entry!.reason ?? null;
  if (item.midflight_reason === reason && item.midflight_note === note) return null;
  const correction = owner && was !== null && was !== reason;
  const inverse = w.update('items', item.id, { midflight_reason: reason, midflight_note: note });
  const words = midflightReasonWords(reason!);
  return w.event({
    type: 'item.midflight_reason_set',
    summary: correction
      ? `You corrected ${item.id}'s mid-flight reason from ${midflightReasonWords(was!)} to ${words}: ${note}`
      : `${owner ? 'You' : callerName(w.db, w.actor)} set ${item.id}'s mid-flight reason: ${words}: ${note}`,
    item_id: item.id,
    project_key: item.project_key,
    data: {
      reason: { old: was, new: reason },
      note: { old: item.midflight_note, new: note },
      ...(entry!.reason_default ? { was_default: true } : {}),
      ...(correction ? { correction: true } : {}),
    },
    inverse: [inverse],
  });
}

/** FR-306: the owner acknowledges a self-readied ticket; undo brings the card back. */
export function acknowledgeSelfReady(
  w: WriteContext,
  input: { id: string; expected_version?: number | undefined },
): void {
  if (w.actor.kind !== 'owner') {
    throw new ToolError('forbidden', 'Only the owner can acknowledge a self-readied ticket.');
  }
  const item = w.checkVersion('items', input.id, input.expected_version) as unknown as ItemRow;
  const entry = midflightTicketOf(w.db, item);
  if (!entry?.self_readied) {
    throw new ToolError(
      'conflict',
      `${item.id} isn't waiting for an acknowledgement: it wasn't added mid-flight and readied by its creator, or you already acknowledged it.`,
    );
  }
  w.event({
    type: 'item.self_ready_acknowledged',
    summary: `You acknowledged ${item.id}, added mid-flight and readied by ${entry.self_readied.label}`,
    item_id: item.id,
    project_key: item.project_key,
    data: { label: entry.self_readied.label, readied_at: entry.self_readied.readied_at },
    // Nothing but the event changes; undo writes its "Undid" twin, which the read honours.
    inverse: [{ op: 'update', table: 'items', id: item.id, set: {} }],
  });
}

/** One epic's, or null when it hasn't started or nothing was added. */
export function epicMidflight(db: Db, epic: Pick<ItemRow, 'id' | 'type'>): EpicMidflight | null {
  if (epic.type !== 'Epic') return null;
  return midflightByEpic(db, [epic.id]).get(epic.id) ?? null;
}

/**
 * Refuse moving an epic to Done while it holds untriaged tickets added
 * mid-flight, listing them and how to triage each.
 */
export function assertEpicTriaged(db: Db, item: Pick<ItemRow, 'id' | 'type'>): void {
  const m = epicMidflight(db, item);
  const open = m?.added.filter((t) => t.untriaged) ?? [];
  if (open.length === 0) return;
  const n = open.length;
  const shown = open
    .slice(0, 5)
    .map((t) => `${t.id} (${t.type.toLowerCase()})`)
    .join(', ');
  const more = n > 5 ? ` and ${n - 5} more` : '';
  throw new ToolError(
    'validation',
    `Can't close epic ${item.id}: ${n} ${n === 1 ? 'ticket was' : 'tickets were'} added after it started and ${n === 1 ? "hasn't" : "haven't"} been triaged: ${shown}${more}. Triage each one: a bug that belongs here goes to Ready (or to the epic it belongs in, or the owner decides whether to close it if it can't be reproduced); a story needs the owner (add it to this epic, defer it to a follow-up, or drop it).`,
    {
      details: {
        reason: 'untriaged tickets added after the epic started',
        untriaged: open.map((t) => ({ id: t.id, title: t.title, type: t.type })),
      },
    },
  );
}
