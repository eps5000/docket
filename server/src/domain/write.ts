/**
 * The one write path (constitution Principle II; BUILD_SPEC §2, §5.11).
 *
 * Every mutation, from MCP or the UI API, runs through `WritePath.run`:
 * 1. secret check on every text field of the arguments (MCP_SPEC §3.4):
 *    a rejected write is not stored and not logged; after the change, the
 *    item-reference check (references.ts) adds warnings for IDs that don't
 *    exist;
 * 2. one BEGIN IMMEDIATE transaction holding the idempotency lookup, the
 *    change itself (with version checks), the event append and the
 *    idempotency record; a mutation that changes no row (an explicit
 *    no-op) records no event, and one that changes a row must record one;
 * 3. after commit, subscribers (the live stream) hear about the new events.
 *
 * Domain services receive a `WriteContext`. Its row helpers return the
 * inverse operation of each change, which the service stores on the event
 * so owner undo can reverse it (§5.11).
 *
 * Every event an agent writes during its onboarding session carries
 * `data.onboarding_session` (decision 31; onboarding-tag.ts has the rule).
 */
import { createHash } from 'node:crypto';
import {
  EVENT_TYPES,
  ToolError,
  assertNoSecrets,
  maskSecretLikeText,
  type ActorKind,
  type EventType,
  type ObjectKind,
} from '@docket/shared';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { is } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import * as schema from '../db/schema.js';
import { newId } from './ids.js';
import { sessionForEvent } from './onboarding-tag.js';
import { referenceWarnings } from './references.js';
import { endQueuedDispatchForRun, endRequestedChildrenForItem } from './run-children.js';

// ---- Actors and events ----

export interface Actor {
  kind: ActorKind;
  /** Normalised client name for agents (`claude`, `codex`, …); null for the owner and system. */
  client: string | null;
  label: string | null;
  session_id?: string | null;
  run_id?: string | null;
  /** How an owner action was made (decision 32): stored on its events as `data.via`. */
  via?: OwnerVia;
}

// MCP sessions are process-local. A restarted server cannot receive events from
// a prior transport session, so registrations need no database warm-up.
const activeChatSessions = new WeakMap<Db, Set<string>>();
export function registerChatSession(db: Db, sessionId: string): void {
  const active = activeChatSessions.get(db) ?? new Set<string>();
  active.add(sessionId);
  activeChatSessions.set(db, active);
}
export function unregisterChatSession(db: Db, sessionId: string | null, now: string): void {
  if (!sessionId) return;
  const stillRunning = db.sqlite
    .prepare(
      "SELECT 1 FROM chat_turns WHERE mcp_session_id = ? AND state = 'running' AND lease_until > ? LIMIT 1",
    )
    .get(sessionId, now);
  if (!stillRunning) activeChatSessions.get(db)?.delete(sessionId);
}

/** Resolve the bridge session inside the same transaction as the event write. */
export function runningChatTurn(
  db: Db,
  actor: Actor,
  now: string,
): { id: string; chat_id: string; message_id: string | null } | null {
  if (actor.kind !== 'agent' || !actor.session_id) return null;
  if (!activeChatSessions.get(db)?.has(actor.session_id)) return null;
  const rows = db.sqlite
    .prepare(
      `SELECT id, chat_id, trigger_json, retry_of FROM chat_turns
       WHERE mcp_session_id = ? AND state = 'running' AND lease_until > ? LIMIT 2`,
    )
    .all(actor.session_id, now) as {
    id: string;
    chat_id: string;
    trigger_json: string;
    retry_of: string | null;
  }[];
  // A bridge session accidentally registered to two turns cannot safely attribute either.
  if (rows.length !== 1) return null;
  const turn = rows[0]!;
  const triggers = JSON.parse(turn.trigger_json) as { type?: string; message_id?: string }[];
  const message = triggers.find((trigger) => {
    if (trigger.type !== 'owner_message' || !trigger.message_id) return false;
    return !!db.sqlite
      .prepare(
        "SELECT 1 FROM chat_messages WHERE id = ? AND chat_id = ? AND turn_id IN (?, ?) AND author = 'owner'",
      )
      .get(trigger.message_id, turn.chat_id, turn.id, turn.retry_of);
  });
  return { id: turn.id, chat_id: turn.chat_id, message_id: message?.message_id ?? null };
}

/** A prior or current owner message in this turn's chat; queued future turns do not count. */
export function ownerMessageInChat(
  db: Db,
  turn: { id: string; chat_id: string },
  messageId: string,
): boolean {
  return !!db.sqlite
    .prepare(
      `SELECT 1 FROM chat_messages source
     JOIN chat_turns source_turn ON source_turn.id = source.turn_id
     JOIN chat_turns current_turn ON current_turn.id = ?
     WHERE source.id = ? AND source.chat_id = ? AND source.author = 'owner'
       AND source_turn.rowid <= current_turn.rowid`,
    )
    .get(turn.id, messageId, turn.chat_id);
}

/**
 * How an owner mutation reached the API (owner decision 32; BUILD_SPEC §3):
 * from the browser UI, or from a script, with the first token of its user
 * agent. Its events carry `data.via` and, for a script, `data.user_agent`.
 */
export type OwnerVia = { via: 'browser' } | { via: 'script'; agent: string };

export const OWNER_ACTOR: Actor = Object.freeze({ kind: 'owner', client: null, label: null });
export const SYSTEM_ACTOR: Actor = Object.freeze({ kind: 'system', client: null, label: null });

export interface ObjectRef {
  kind: ObjectKind;
  id: string;
}

/** A row operation that reverses part of a mutation. */
export type InverseOp =
  | { op: 'update'; table: string; id: string; set: Record<string, unknown> }
  | { op: 'delete'; table: string; id: string }
  | { op: 'insert'; table: string; row: Record<string, unknown> };

export interface EventInput {
  type: EventType;
  /** The one line shown in Activity. */
  summary: string;
  item_id?: string | null;
  project_key?: string | null;
  /** Old and new values that matter. Stored, never sent to agents. */
  data?: Record<string, unknown>;
  /** How to reverse this event; omit or null when it can't be undone. */
  inverse?: InverseOp[] | null;
  /** Objects touched besides `item_id` (which is added automatically). */
  objects?: ObjectRef[];
}

export type Row = Record<string, unknown>;

type RoadmapEntry = {
  rank: number;
  promoted_inbox: number;
  committed_at: string;
  updated_at: string;
};
type RoadmapChange = {
  before: RoadmapEntry | null;
  after: RoadmapEntry | null;
  revision: { old: number; new: number };
  shifted_count: number;
};

// ---- Table metadata (row helpers only touch known tables and columns) ----

interface TableMeta {
  pk: string;
  columns: Set<string>;
  versioned: boolean;
  timestamped: boolean;
}

const MANAGED = new Set(['version', 'agent_version', 'created_at', 'updated_at']);
let decisionAgentFingerprint: ((db: Db, id: string) => string | null) | undefined;
/** DKT-776: decisions registers its agent projection without a write/decisions import cycle. */
export function registerDecisionAgentFingerprint(
  read: (db: Db, id: string) => string | null,
): void {
  decisionAgentFingerprint = read;
}

const TABLES: ReadonlyMap<string, TableMeta> = new Map(
  Object.values(schema as Record<string, unknown>)
    .filter((value): value is SQLiteTable => is(value, SQLiteTable))
    .map((table) => {
      const config = getTableConfig(table);
      const columns = new Set(config.columns.map((c) => c.name));
      const pk = config.columns.find((c) => c.primary)?.name ?? 'id';
      return [
        config.name,
        { pk, columns, versioned: columns.has('version'), timestamped: columns.has('updated_at') },
      ] as const;
    })
    // Events are appended only through `WriteContext.event`.
    .filter(([name]) => name !== 'events'),
);

function tableMeta(table: string): TableMeta {
  const meta = TABLES.get(table);
  if (!meta) throw new Error(`Unknown table for the write path: ${table}`);
  return meta;
}

function checkColumns(table: string, meta: TableMeta, keys: string[]): void {
  for (const key of keys) {
    if (!meta.columns.has(key)) throw new Error(`Unknown column ${table}.${key}`);
  }
}

/** Encode a JS value for a SQLite parameter. */
function encode(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

const NOUNS: Record<string, string> = {
  items: 'item',
  projects: 'project',
  hr_items: 'human review item',
  work_steps: 'work step',
  agent_checks: 'check',
  runs: 'run',
  questions: 'question',
  links: 'link',
  labels: 'label',
  documents: 'document',
  document_versions: 'document version',
  packets: 'packet',
  decision_records: 'decision record',
  owner_notes: 'note',
};

export function notFound(table: string, id: string): ToolError {
  const noun = NOUNS[table] ?? table.replace(/_/g, ' ').replace(/s$/, '');
  const hint = table === 'items' ? ' Check the ID with search_items.' : '';
  return new ToolError('not_found', `No ${noun} ${id}.${hint}`);
}

// ---- Canonical JSON (idempotency hashes) ----

export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// ---- The context a mutation runs in ----

export interface WriteContext {
  readonly actor: Actor;
  /** The mutation's timestamp (ISO-8601 UTC). */
  readonly now: string;
  readonly mutationId: string;
  /** The caller's idempotency key, applied by the write path that built this context; null without one. */
  readonly idempotencyKey: string | null;
  readonly db: Db;
  /** Mask both patterned and service-owned secret values before storing agent output. */
  maskAgentText(text: string): string;
  get(table: string, id: string): Row | undefined;
  /** The row, or `not_found`. */
  require(table: string, id: string): Row;
  /** The row, or `not_found`; `conflict` with `current` when `expected` is given and stale. */
  checkVersion(table: string, id: string, expected?: number): Row;
  /** Update columns, bump `version` and `updated_at`; returns the inverse. */
  update(table: string, id: string, set: Row): InverseOp;
  /** Insert a row (timestamps filled in); returns the inverse. */
  insert(table: string, row: Row): InverseOp;
  /** Delete a row; returns the inverse. */
  remove(table: string, id: string): InverseOp;
  /** Restore a row exactly as it was (used by undo). */
  restore(table: string, row: Row): void;
  /** Append an event in this transaction; returns its seq. */
  event(input: EventInput): number;
  /** An advisory line for the caller's result (`! …`). It never stops the write. */
  warn(text: string): void;
}

class Context implements WriteContext {
  readonly seqs: number[] = [];
  readonly advisories: string[] = [];
  private readonly roadmapChanges = new Map<string, RoadmapChange>();

  constructor(
    readonly db: Db,
    readonly actor: Actor,
    readonly now: string,
    readonly mutationId: string,
    readonly idempotencyKey: string | null,
    private readonly knownSecrets: () => readonly string[],
    private readonly onItemUpdate?: (w: WriteContext, before: Row, set: Row) => void,
    private readonly onEvent?: (w: WriteContext, input: EventInput, seq: number) => void,
    private readonly undoOf?: string | null,
    private readonly onRowChange?: (w: WriteContext, change: RowChange) => void,
  ) {}

  /** DKT-658: every row this write updates or inserts, for the runtime's hook. */
  private rowChanged(change: RowChange): void {
    this.onRowChange?.(this, change);
  }

  maskAgentText(text: string): string {
    return maskSecretLikeText(text, { known: this.knownSecrets() });
  }

  assertRoadmapUndoRevision(): void {
    if (!this.undoOf) return;
    const row = this.db.sqlite
      .prepare(
        `SELECT max(json_extract(data, '$.roadmap.revision.new')) AS revision
      FROM events WHERE mutation_id = ? AND json_extract(data, '$.roadmap') IS NOT NULL`,
      )
      .get(this.undoOf) as { revision: number | null };
    if (row.revision === null) return;
    const current = (
      this.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
        revision: number;
      }
    ).revision;
    if (current !== row.revision)
      throw new ToolError(
        'conflict',
        'The roadmap order changed since this action. Reload it before undoing.',
      );
  }

  warn(text: string): void {
    if (!this.advisories.includes(text)) this.advisories.push(text);
  }

  get(table: string, id: string): Row | undefined {
    const meta = tableMeta(table);
    return this.db.sqlite.prepare(`SELECT * FROM "${table}" WHERE "${meta.pk}" = ?`).get(id) as
      Row | undefined;
  }

  require(table: string, id: string): Row {
    const row = this.get(table, id);
    if (!row) throw notFound(table, id);
    return row;
  }

  checkVersion(table: string, id: string, expected?: number): Row {
    const row = this.require(table, id);
    if (expected !== undefined && row.version !== expected) {
      throw new ToolError(
        'conflict',
        `${id} changed since you read it (now v${String(row.version)}, you sent v${expected}). Read the current state and retry only if your change still makes sense.`,
        { current: row },
      );
    }
    return row;
  }

  update(table: string, id: string, set: Row): InverseOp {
    const meta = tableMeta(table);
    const keys = Object.keys(set).filter((k) => set[k] !== undefined);
    checkColumns(table, meta, keys);
    if (keys.some((k) => k === meta.pk || MANAGED.has(k))) {
      throw new Error(`${table}: the key, version and timestamps are managed by the write path`);
    }
    const before = this.require(table, id);
    const agentBefore =
      table === 'decision_records' ? decisionAgentFingerprint?.(this.db, id) : null;
    const roadmapBefore =
      table === 'items' && before.type === 'Epic' ? this.roadmapEntry(id) : null;
    const assignments = keys.map((k) => `"${k}" = ?`);
    if (meta.versioned) assignments.push(`"version" = "version" + 1`);
    if (meta.timestamped) assignments.push(`"updated_at" = ?`);
    if (assignments.length > 0) {
      const params = keys.map((k) => encode(set[k]));
      if (meta.timestamped) params.push(this.now);
      this.db.sqlite
        .prepare(`UPDATE "${table}" SET ${assignments.join(', ')} WHERE "${meta.pk}" = ?`)
        .run(...params, id);
    }
    if (table === 'decision_records' && agentBefore !== decisionAgentFingerprint?.(this.db, id))
      this.db.sqlite
        .prepare('UPDATE decision_records SET agent_version = agent_version + 1 WHERE id = ?')
        .run(id);
    if (
      table === 'runs' &&
      keys.includes('state') &&
      ['finished', 'failed', 'interrupted'].includes(String(set.state)) &&
      !['finished', 'failed', 'interrupted'].includes(String(before.state))
    )
      endQueuedDispatchForRun(this, id, String(set.end_reason ?? 'run_ended'));
    if (
      table === 'items' &&
      ((keys.includes('status') && ['done', 'canceled'].includes(String(set.status))) ||
        (keys.includes('archived_at') && set.archived_at != null))
    )
      endRequestedChildrenForItem(
        this,
        { id, project_key: String(before.project_key) },
        set.status === 'canceled'
          ? 'canceled'
          : set.status === 'done'
            ? 'finished'
            : 'owner_released',
      );
    // Every owner status-pin clear, including workflow review and Undo, passes
    // through this row write. Reconsider a held task on the next complete usage
    // pass without scanning other items or runs.
    if (
      table === 'items' &&
      before.status_pin != null &&
      keys.includes('status_pin') &&
      set.status_pin === null
    ) {
      this.db.sqlite
        .prepare(
          `UPDATE usage_budget_pending SET state = 'pending', reason = NULL
         WHERE state = 'released' AND reason = 'owner_pin'
           AND run_id IN (SELECT id FROM runs WHERE item_id = ?
             AND state IN ('open', 'needs_input', 'parked'))`,
        )
        .run(id);
    }
    if (table === 'items' && (keys.includes('status') || keys.includes('epic_id')))
      this.onItemUpdate?.(this, before, set);
    if (table === 'items' && (keys.includes('status') || keys.includes('archived_at')))
      this.syncRoadmap(id, before, this.require(table, id), roadmapBefore);
    this.rowChanged({ table, id, keys, inserted: false });
    return { op: 'update', table, id, set: Object.fromEntries(keys.map((k) => [k, before[k]])) };
  }

  insert(table: string, row: Row): InverseOp {
    const meta = tableMeta(table);
    const full: Row = { ...row };
    if (meta.columns.has('created_at') && full.created_at === undefined) full.created_at = this.now;
    if (meta.timestamped && full.updated_at === undefined) full.updated_at = this.now;
    const id = full[meta.pk];
    if (typeof id !== 'string' || !id) throw new Error(`${table}: insert needs ${meta.pk}`);
    this.insertRow(table, meta, full);
    if (table === 'items') this.syncRoadmap(String(id), null, full, null);
    this.rowChanged({ table, id, keys: Object.keys(full), inserted: true });
    return { op: 'delete', table, id };
  }

  remove(table: string, id: string): InverseOp {
    const meta = tableMeta(table);
    const before = this.require(table, id);
    const roadmapBefore =
      table === 'items' && before.type === 'Epic' ? this.roadmapEntry(id) : null;
    this.db.sqlite.prepare(`DELETE FROM "${table}" WHERE "${meta.pk}" = ?`).run(id);
    if (table === 'items') this.syncRoadmap(id, before, null, roadmapBefore);
    return { op: 'insert', table, row: before };
  }

  restore(table: string, row: Row): void {
    this.insertRow(table, tableMeta(table), row);
    if (table === 'items') this.syncRoadmap(String(row.id), null, row, null);
  }

  private roadmapEntry(id: string): RoadmapEntry | null {
    return (
      (this.db.sqlite
        .prepare(
          'SELECT rank, promoted_inbox, committed_at, updated_at FROM roadmap_entries WHERE epic_id = ?',
        )
        .get(id) as RoadmapEntry | undefined) ?? null
    );
  }

  private roadmapUndoBefore(id: string): RoadmapEntry | null {
    if (!this.undoOf) return null;
    const row = this.db.sqlite
      .prepare(
        `SELECT json_extract(data, '$.roadmap.before') AS before
      FROM events WHERE mutation_id = ? AND item_id = ?
        AND json_extract(data, '$.roadmap') IS NOT NULL ORDER BY seq LIMIT 1`,
      )
      .get(this.undoOf, id) as { before: string | null } | undefined;
    return row?.before ? (JSON.parse(row.before) as RoadmapEntry) : null;
  }

  /** Reconcile membership in the caller's BEGIN IMMEDIATE transaction, for every item writer. */
  private syncRoadmap(
    id: string,
    before: Row | null,
    after: Row | null,
    previous: RoadmapEntry | null,
  ): void {
    if (before?.type !== 'Epic' && after?.type !== 'Epic') return;
    const status = after?.status;
    const undoBefore = this.roadmapUndoBefore(id);
    const active =
      after?.type === 'Epic' &&
      !after.archived_at &&
      (status === 'planning' || status === 'ready' || status === 'progress' || status === 'review');
    const promotedInbox =
      after?.type === 'Epic' &&
      !after.archived_at &&
      status === 'inbox' &&
      (undoBefore?.promoted_inbox === 1 || (previous?.promoted_inbox === 1 && !this.undoOf));
    let next: RoadmapEntry | null = previous;
    let shiftedCount = 0;
    if (!active && !promotedInbox && previous) {
      // The item may already have cascaded away in remove(). Decrement in ascending order
      // so the unique rank index never sees a temporary collision.
      this.db.sqlite.prepare('DELETE FROM roadmap_entries WHERE epic_id = ?').run(id);
      const higher = this.db.sqlite
        .prepare('SELECT epic_id, rank FROM roadmap_entries WHERE rank > ? ORDER BY rank')
        .all(previous.rank) as { epic_id: string; rank: number }[];
      for (const row of higher) {
        this.db.sqlite
          .prepare('UPDATE roadmap_entries SET rank = rank - 1, updated_at = ? WHERE epic_id = ?')
          .run(this.now, row.epic_id);
        shiftedCount += 1;
      }
      next = null;
    } else if ((active || promotedInbox) && !previous) {
      const max = this.db.sqlite
        .prepare('SELECT coalesce(max(rank), 0) AS rank FROM roadmap_entries')
        .get() as { rank: number };
      const rank = undoBefore?.rank ?? max.rank + 1;
      if (rank < 1 || rank > max.rank + 1)
        throw new ToolError(
          'conflict',
          'The roadmap order changed since this action. Reload it before undoing.',
        );
      const higher = this.db.sqlite
        .prepare('SELECT epic_id, rank FROM roadmap_entries WHERE rank >= ? ORDER BY rank DESC')
        .all(rank) as { epic_id: string; rank: number }[];
      for (const row of higher) {
        this.db.sqlite
          .prepare('UPDATE roadmap_entries SET rank = rank + 1, updated_at = ? WHERE epic_id = ?')
          .run(this.now, row.epic_id);
        shiftedCount += 1;
      }
      next = {
        rank,
        promoted_inbox: promotedInbox ? 1 : 0,
        committed_at: undoBefore?.committed_at ?? this.now,
        updated_at: this.now,
      };
      this.db.sqlite
        .prepare(
          `INSERT INTO roadmap_entries
        (epic_id, rank, promoted_inbox, committed_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(id, next.rank, next.promoted_inbox, next.committed_at, this.now);
    } else if (
      previous &&
      ((active && previous.promoted_inbox === 1) ||
        (promotedInbox && previous.promoted_inbox === 0))
    ) {
      const promoted = promotedInbox ? 1 : 0;
      this.db.sqlite
        .prepare('UPDATE roadmap_entries SET promoted_inbox = ?, updated_at = ? WHERE epic_id = ?')
        .run(promoted, this.now, id);
      next = { ...previous, promoted_inbox: promoted, updated_at: this.now };
    }
    if (previous?.rank === next?.rank && previous?.promoted_inbox === next?.promoted_inbox) return;
    const oldRevision = (
      this.db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get() as {
        revision: number;
      }
    ).revision;
    this.db.sqlite
      .prepare('UPDATE roadmap_revision SET revision = revision + 1 WHERE id = 1')
      .run();
    const pending = this.roadmapChanges.get(id);
    this.roadmapChanges.set(id, {
      before: pending ? pending.before : previous,
      after: next,
      revision: { old: pending ? pending.revision.old : oldRevision, new: oldRevision + 1 },
      shifted_count: (pending?.shifted_count ?? 0) + shiftedCount,
    });
  }

  private insertRow(table: string, meta: TableMeta, row: Row): void {
    const keys = Object.keys(row).filter((k) => row[k] !== undefined);
    checkColumns(table, meta, keys);
    this.db.sqlite
      .prepare(
        `INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      )
      .run(...keys.map((k) => encode(row[k])));
  }

  event(input: EventInput): number {
    if (!(EVENT_TYPES as readonly string[]).includes(input.type)) {
      throw new Error(`Unknown event type: ${input.type}`);
    }
    const objects: ObjectRef[] = [];
    const add = (ref: ObjectRef) => {
      if (!objects.some((o) => o.kind === ref.kind && o.id === ref.id)) objects.push(ref);
    };
    if (input.item_id) add({ kind: 'item', id: input.item_id });
    for (const ref of input.objects ?? []) add(ref);
    // Decision 31 (B30): an agent's event during its onboarding session carries the session's ID.
    const session =
      input.data?.onboarding_session === undefined
        ? sessionForEvent(this.db, this.actor, input)
        : null;
    // Decision 32: an owner event records how the owner made it (browser, or a script and its agent).
    const via = this.actor.kind === 'owner' ? this.actor.via : undefined;
    const roadmap = input.item_id ? this.roadmapChanges.get(input.item_id) : undefined;
    const chatTurn = runningChatTurn(this.db, this.actor, this.now);
    const inputData = { ...(input.data ?? {}) };
    const requestedMessage = inputData.chat_message;
    delete inputData.chat_turn;
    delete inputData.chat_message;
    const sourceMessage =
      chatTurn &&
      typeof requestedMessage === 'string' &&
      ownerMessageInChat(this.db, chatTurn, requestedMessage)
        ? requestedMessage
        : chatTurn?.message_id;
    const data = {
      ...inputData,
      ...(chatTurn
        ? { chat_turn: chatTurn.id, ...(sourceMessage ? { chat_message: sourceMessage } : {}) }
        : {}),
      ...(roadmap ? { roadmap } : {}),
      ...(session ? { onboarding_session: session } : {}),
      ...(via ? { via: via.via, ...(via.via === 'script' ? { user_agent: via.agent } : {}) } : {}),
      objects,
    };
    const inverse = input.inverse && input.inverse.length > 0 ? input.inverse : null;
    const row = this.db.sqlite
      .prepare(
        `INSERT INTO events (at, actor_kind, client, label, run_id, project_key, item_id, type, summary, data, inverse, mutation_id, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
      )
      .get(
        this.now,
        this.actor.kind,
        this.actor.client,
        this.actor.label,
        this.actor.run_id ?? null,
        input.project_key ?? null,
        input.item_id ?? null,
        input.type,
        input.summary,
        JSON.stringify(data),
        inverse ? JSON.stringify(inverse) : null,
        this.mutationId,
        this.idempotencyKey,
      ) as { seq: number };
    this.seqs.push(row.seq);
    if (chatTurn) {
      const id = (key: string) =>
        typeof inputData[key] === 'string' ? (inputData[key] as string) : null;
      const record = (() => {
        switch (input.type) {
          case 'decision.published':
            return { kind: 'decision', id: id('decision_id') };
          case 'question.asked':
            return { kind: 'question', id: id('question_id') };
          case 'document.added':
            return { kind: 'document', id: id('document_id') };
          case 'item.created':
            return { kind: 'item', id: input.item_id };
          case 'item.updated':
            return {
              kind:
                inputData.changed &&
                typeof inputData.changed === 'object' &&
                'owner_steps' in inputData.changed
                  ? 'owner_step'
                  : 'item',
              id: input.item_id,
            };
          case 'link.added':
            return { kind: 'link', id: id('link_id') };
          default:
            return null;
        }
      })();
      if (record?.id) {
        this.db.sqlite
          .prepare(
            `INSERT INTO chat_record_events (chat_id, turn_id, record_kind, record_id, event_seq)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(turn_id, record_kind, record_id)
           DO UPDATE SET event_seq = excluded.event_seq`,
          )
          .run(chatTurn.chat_id, chatTurn.id, record.kind, record.id, row.seq);
      }
    }
    this.onEvent?.(this, input, row.seq);
    if (roadmap && input.item_id) this.roadmapChanges.delete(input.item_id);
    return row.seq;
  }
}

// ---- The write path ----

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_MAX = 100;
export const BUSY_RETRY_AFTER_S = 2;

export interface WriteOptions {
  actor: Actor;
  /** The tool or route name; part of the idempotency hash. */
  operation: string;
  /** The caller's arguments: secret-checked, and hashed for idempotency. */
  args: unknown;
  idempotencyKey?: string | null;
  /** Internal timer: do not reserve a key when a precondition left the write empty. */
  idempotencyOnNoop?: boolean;
}

export interface WriteResult<T> {
  result: T;
  mutation_id: string;
  replayed: boolean;
  /** Write-check warnings (MCP_SPEC §3.4), e.g. "RCP-99 doesn't exist". */
  warnings: string[];
}

export interface WritePathOptions {
  db: Db;
  clock?: () => Date;
  /** The service's own secrets (agent token, owner key), rejected by value. */
  knownSecrets?: () => readonly string[];
  /** Called after commit with the new events' seq numbers. */
  onCommit?: (seqs: number[]) => void;
  /** Reconcile workflow-owned questions after any item status or epic move, including undo. */
  onItemUpdate?: (w: WriteContext, before: Row, set: Row) => void;
  /** Project eligible events inside the source transaction, after their append. */
  onEvent?: (w: WriteContext, input: EventInput, seq: number) => void;
  /**
   * DKT-658: called for every row a write updates or inserts, inside its
   * transaction. Like `onEvent`, it is kept per database, so a write path built
   * later without it (an import's) calls it too.
   */
  onRowChange?: (w: WriteContext, change: RowChange) => void;
}

/** A row a write updated (`keys` it set) or inserted (every key it has). */
export interface RowChange {
  table: string;
  id: string;
  keys: readonly string[];
  inserted: boolean;
}

/** The idempotency scope of an actor: its client, or `owner` / `system`. */
function clientScope(actor: Actor): string {
  if (actor.kind === 'agent') return actor.client ?? 'agent';
  return actor.kind;
}

/** The domain helper and the real owner route use different write envelopes. */
function undoTarget(opts: WriteOptions): string | null {
  if (typeof opts.args !== 'object' || opts.args === null) return null;
  if (opts.operation === 'undo') {
    const id = (opts.args as { mutation_id?: unknown }).mutation_id;
    return typeof id === 'string' ? id : null;
  }
  if (opts.operation === 'POST /api/mutations/:id/undo') {
    const id = (opts.args as { params?: { id?: unknown } }).params?.id;
    return typeof id === 'string' ? id : null;
  }
  return null;
}

/** Map low-level SQLite failures to the shared error codes. */
export function mapDbError(err: unknown): unknown {
  if (err instanceof ToolError) return err;
  const code = (err as { code?: unknown }).code;
  if (typeof code !== 'string') return err;
  if (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED')) {
    return new ToolError(
      'unavailable',
      'Docket is busy; retry in a few seconds with the same idempotency_key.',
      { details: { retry_after_s: BUSY_RETRY_AFTER_S } },
    );
  }
  if (code === 'SQLITE_FULL') {
    return new ToolError('unavailable', 'The data volume is full; free some space, then retry.', {
      details: { retry_after_s: 60 },
    });
  }
  if (code === 'SQLITE_CONSTRAINT_CHECK') {
    const name = /CHECK constraint failed: (\w+)/.exec(String((err as Error).message))?.[1];
    return new ToolError(
      'validation',
      `A value is outside its allowed limits${name ? ` (${name})` : ''}. Shorten or correct it and retry.`,
      name ? { details: { constraint: name } } : {},
    );
  }
  return err;
}

/**
 * The commit listener of each database's main write path (the runtime's, which
 * feeds the SSE bus). A write path built later without its own `onCommit`, as
 * services do for writes after a commit (for example a Jira import's
 * attachments), uses it, so open screens still hear about those writes (B18).
 */
const commitListeners = new WeakMap<Db, (seqs: number[]) => void>();
const eventProjectors = new WeakMap<
  Db,
  (w: WriteContext, input: EventInput, seq: number) => void
>();
const rowChangeHooks = new WeakMap<Db, (w: WriteContext, change: RowChange) => void>();

export class WritePath {
  readonly db: Db;
  private readonly clock: () => Date;
  private readonly knownSecrets: () => readonly string[];
  private readonly onCommit?: (seqs: number[]) => void;
  private readonly onItemUpdate?: (w: WriteContext, before: Row, set: Row) => void;
  private readonly onEvent?: (w: WriteContext, input: EventInput, seq: number) => void;
  private readonly onRowChange?: (w: WriteContext, change: RowChange) => void;

  constructor(opts: WritePathOptions) {
    this.db = opts.db;
    this.clock = opts.clock ?? (() => new Date());
    this.knownSecrets = opts.knownSecrets ?? (() => []);
    if (opts.onCommit) commitListeners.set(opts.db, opts.onCommit);
    if (opts.onEvent) eventProjectors.set(opts.db, opts.onEvent);
    if (opts.onRowChange) rowChangeHooks.set(opts.db, opts.onRowChange);
    this.onCommit = opts.onCommit;
    this.onItemUpdate = opts.onItemUpdate;
    this.onEvent = opts.onEvent;
    this.onRowChange = opts.onRowChange;
  }

  now(): Date {
    return this.clock();
  }

  /** Rows changed on this connection so far (SQLite `total_changes()`). */
  private totalChanges(): number {
    return (this.db.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  }

  run<T>(opts: WriteOptions, fn: (ctx: WriteContext) => T): WriteResult<T> {
    const key = opts.idempotencyKey ?? null;
    if (key !== null && (key.length === 0 || key.length > IDEMPOTENCY_KEY_MAX)) {
      throw new ToolError(
        'validation',
        `idempotency_key must be 1–${IDEMPOTENCY_KEY_MAX} characters.`,
        { details: { field: 'idempotency_key' } },
      );
    }
    // Before anything touches the database: a rejected write leaves no trace.
    assertNoSecrets(opts.args, { known: this.knownSecrets() });

    const now = this.clock();
    const nowIso = now.toISOString();
    const client = clientScope(opts.actor);
    const requestHash = key
      ? sha256(canonicalJson({ operation: opts.operation, args: opts.args }))
      : '';

    let outcome: {
      response: { result: T; mutation_id: string; warnings?: string[] };
      seqs: number[];
      replayed: boolean;
    };
    try {
      outcome = this.db.sqlite
        .transaction(() => {
          if (key) {
            this.db.sqlite.prepare('DELETE FROM idempotency WHERE expires_at <= ?').run(nowIso);
            const stored = this.db.sqlite
              .prepare(
                'SELECT request_hash, response FROM idempotency WHERE client = ? AND key = ?',
              )
              .get(client, key) as { request_hash: string; response: string } | undefined;
            if (stored) {
              if (stored.request_hash !== requestHash) {
                throw new ToolError(
                  'validation',
                  'This idempotency_key was already used with different arguments; use a new key for a new operation.',
                  { details: { field: 'idempotency_key' } },
                );
              }
              return {
                response: JSON.parse(stored.response) as {
                  result: T;
                  mutation_id: string;
                  warnings?: string[];
                },
                seqs: [],
                replayed: true,
              };
            }
          }

          const ctx = new Context(
            this.db,
            opts.actor,
            nowIso,
            newId('mut', now.getTime()),
            key,
            this.knownSecrets,
            this.onItemUpdate,
            this.onEvent ?? eventProjectors.get(this.db),
            undoTarget(opts),
            this.onRowChange ?? rowChangeHooks.get(this.db),
          );
          ctx.assertRoadmapUndoRevision();
          const changesBefore = this.totalChanges();
          const result = fn(ctx);
          // A mutation that changed nothing (an explicit no-op, such as reporting a commit
          // already recorded) has nothing to record. Anything that changed a row needs an event.
          if (ctx.seqs.length === 0 && this.totalChanges() !== changesBefore) {
            throw new ToolError(
              'internal',
              `Mutation "${opts.operation}" recorded no event; every mutation must append one.`,
            );
          }
          // Item IDs in the text that don't exist: accepted, with a warning (§3.4). After
          // the change, so an item this call created counts as existing.
          const warnings = [...ctx.advisories, ...referenceWarnings(this.db, opts.args)];
          const response = {
            result,
            mutation_id: ctx.mutationId,
            ...(warnings.length > 0 ? { warnings } : {}),
          };
          if (key && (opts.idempotencyOnNoop !== false || ctx.seqs.length > 0)) {
            this.db.sqlite
              .prepare(
                `INSERT INTO idempotency (id, key, client, request_hash, response, expires_at, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                newId('idem', now.getTime()),
                key,
                client,
                requestHash,
                JSON.stringify(response),
                new Date(now.getTime() + IDEMPOTENCY_TTL_MS).toISOString(),
                nowIso,
                nowIso,
              );
          }
          return { response, seqs: ctx.seqs, replayed: false };
        })
        .immediate();
    } catch (err) {
      throw mapDbError(err);
    }

    if (outcome.seqs.length > 0) (this.onCommit ?? commitListeners.get(this.db))?.(outcome.seqs);
    const { warnings, ...rest } = outcome.response;
    return { ...rest, warnings: warnings ?? [], replayed: outcome.replayed };
  }
}
