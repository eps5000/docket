/** Owner decision provenance from the append-only event log, indexed once per DB. */
import type { Db } from '../db/client.js';

interface EventRow {
  seq: number;
  at: string;
  actor_kind: string;
  project_key: string | null;
  type: string;
  data: string | null;
  mutation_id: string;
}

interface SourceEvent {
  seq: number;
  at: string;
  project: string | null;
  kind: 'published' | 'confirmed';
  mutation: string;
}

interface AckEvent {
  seq: number;
  mutation: string;
}

interface SourceIndex {
  throughSeq: number;
  undone: Set<string>;
  sources: Map<string, SourceEvent[]>;
  acknowledgments: Map<string, AckEvent[]>;
}

const committed = new WeakMap<Db, SourceIndex>();

function empty(): SourceIndex {
  return { throughSeq: 0, undone: new Set(), sources: new Map(), acknowledgments: new Map() };
}

function copy(index: SourceIndex): SourceIndex {
  return {
    throughSeq: index.throughSeq,
    undone: new Set(index.undone),
    sources: new Map([...index.sources].map(([id, rows]) => [id, [...rows]])),
    acknowledgments: new Map([...index.acknowledgments].map(([id, rows]) => [id, [...rows]])),
  };
}

function append<T>(map: Map<string, T[]>, id: string, value: T): void {
  const rows = map.get(id) ?? [];
  rows.push(value);
  map.set(id, rows);
}

function dataOf(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Only newly appended events are examined after the first read. */
function indexOf(db: Db): SourceIndex {
  const latest = (
    db.sqlite.prepare('SELECT coalesce(max(seq), 0) AS n FROM events').get() as { n: number }
  ).n;
  const prior = committed.get(db);
  // A write may read provenance before commit. Its private copy cannot leak
  // rolled-back events into subsequent reads.
  const index = db.sqlite.inTransaction
    ? prior && latest >= prior.throughSeq
      ? copy(prior)
      : empty()
    : prior && latest >= prior.throughSeq
      ? prior
      : empty();
  if (latest === index.throughSeq) return index;

  const rows = db.sqlite
    .prepare(
      `SELECT seq, at, actor_kind, project_key, type, data, mutation_id FROM events
       WHERE seq > ? AND seq <= ? AND (
         type IN ('decision.published', 'decision.confirmed', 'decision.acknowledged')
         OR (json_valid(data) AND json_type(data, '$.undo_of') IS NOT NULL)
       ) ORDER BY seq`,
    )
    .all(index.throughSeq, latest) as EventRow[];
  for (const row of rows) {
    const data = dataOf(row.data);
    if (!data) continue;
    if (typeof data.undo_of === 'string') index.undone.add(data.undo_of);
    const id = data.decision_id;
    if (typeof id !== 'string') continue;
    if (
      row.type === 'decision.published' &&
      row.actor_kind === 'owner' &&
      data.authority === 'owner'
    ) {
      append(index.sources, id, {
        seq: row.seq,
        at: row.at,
        project: row.project_key,
        kind: 'published',
        mutation: row.mutation_id,
      });
    } else if (
      row.type === 'decision.confirmed' &&
      row.actor_kind === 'owner' &&
      data.authority &&
      typeof data.authority === 'object' &&
      !Array.isArray(data.authority) &&
      (data.authority as Record<string, unknown>).new === 'owner'
    ) {
      append(index.sources, id, {
        seq: row.seq,
        at: row.at,
        project: row.project_key,
        kind: 'confirmed',
        mutation: row.mutation_id,
      });
    } else if (row.type === 'decision.acknowledged') {
      append(index.acknowledgments, id, { seq: row.seq, mutation: row.mutation_id });
    }
  }
  index.throughSeq = latest;
  if (!db.sqlite.inTransaction) committed.set(db, index);
  return index;
}

export function ownerDecisionProvenance(
  db: Db,
  decision: {
    id: string;
    project_key: string;
    authority: string;
    status: string;
    created_at: string;
    confirmed_at: string | null;
  },
): { sourceEventSeq: number | null; acknowledgments: number } {
  if (decision.authority !== 'owner' || decision.status !== 'active')
    return { sourceEventSeq: null, acknowledgments: 0 };
  const index = indexOf(db);
  const kind = decision.confirmed_at ? 'confirmed' : 'published';
  const at = decision.confirmed_at ?? decision.created_at;
  const sources = index.sources.get(decision.id) ?? [];
  const source = [...sources]
    .reverse()
    .find(
      (row) =>
        row.kind === kind &&
        row.project === decision.project_key &&
        row.at === at &&
        !index.undone.has(row.mutation),
    );
  if (!source) return { sourceEventSeq: null, acknowledgments: 0 };
  const acknowledgments = decision.confirmed_at
    ? (index.acknowledgments.get(decision.id) ?? []).filter(
        (ack) => ack.seq < source.seq && !index.undone.has(ack.mutation),
      ).length
    : 0;
  return { sourceEventSeq: source.seq, acknowledgments };
}
