import type { Db } from '../db/client.js';

interface LinkEvent {
  seq: number;
  data: string | null;
  mutation_id: string;
}

interface LinkCache {
  throughSeq: number;
  byDecision: Map<string, number[]>;
  byMutation: Map<string, Set<string>>;
}

const committed = new WeakMap<Db, LinkCache>();

function emptyCache(): LinkCache {
  return { throughSeq: 0, byDecision: new Map(), byMutation: new Map() };
}

function copyCache(cache: LinkCache): LinkCache {
  return {
    throughSeq: cache.throughSeq,
    byDecision: new Map([...cache.byDecision].map(([id, seqs]) => [id, [...seqs]])),
    byMutation: new Map([...cache.byMutation].map(([id, decisions]) => [id, new Set(decisions)])),
  };
}

function add(cache: LinkCache, decisionId: string, seq: number): void {
  const seqs = cache.byDecision.get(decisionId) ?? [];
  seqs.push(seq);
  cache.byDecision.set(decisionId, seqs);
}

/** Incrementally index the tiny build-link subset of the append-only event log. */
function links(db: Db): LinkCache {
  const latest = (
    db.sqlite.prepare('SELECT coalesce(max(seq), 0) AS n FROM events').get() as { n: number }
  ).n;
  const prior = committed.get(db);
  // A write can call this before commit. Never let a rolled-back event poison
  // the cache used by later readers.
  const cache = db.sqlite.inTransaction
    ? prior && latest >= prior.throughSeq
      ? copyCache(prior)
      : emptyCache()
    : prior && latest >= prior.throughSeq
      ? prior
      : emptyCache();
  if (latest === cache.throughSeq) return cache;

  const rows = db.sqlite
    .prepare(
      `SELECT seq, data, mutation_id FROM events
       WHERE seq > ? AND seq <= ? AND type = 'decision.build_linked' ORDER BY seq`,
    )
    .all(cache.throughSeq, latest) as LinkEvent[];
  for (const row of rows) {
    let data: { decision_id?: unknown; undo_of?: unknown };
    try {
      data = JSON.parse(row.data ?? 'null') ?? {};
    } catch {
      continue;
    }
    if (typeof data.decision_id === 'string') {
      add(cache, data.decision_id, row.seq);
      const ids = cache.byMutation.get(row.mutation_id) ?? new Set<string>();
      ids.add(data.decision_id);
      cache.byMutation.set(row.mutation_id, ids);
    } else if (typeof data.undo_of === 'string') {
      for (const id of cache.byMutation.get(data.undo_of) ?? []) add(cache, id, row.seq);
    }
  }
  cache.throughSeq = latest;
  if (!db.sqlite.inTransaction) committed.set(db, cache);
  return cache;
}

/** Count recorded build-link writes and Undo after a source event. */
export function buildLinkVersionBumps(db: Db, decisionId: string, afterSeq = 0): number {
  const seqs = links(db).byDecision.get(decisionId) ?? [];
  let lo = 0;
  let hi = seqs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (seqs[mid]! <= afterSeq) lo = mid + 1;
    else hi = mid;
  }
  return seqs.length - lo;
}
