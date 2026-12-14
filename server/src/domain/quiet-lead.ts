/**
 * DKT-179: one read-time liveness rule for the quiet clock and stale-run problem.
 * Run-bound writes leave events; Orca presence is observed separately. A child
 * run or another active ticket run in the epic also shows that work is moving.
 * An MCP read or heartbeat by itself is not treated as productive work here.
 */
import type { QuietLead } from '@docket/shared';
import type { Db } from '../db/client.js';
import { ms, type RunRow } from './model.js';

const placeholders = (n: number) => `(${Array.from({ length: n }, () => '?').join(', ')})`;
const ownWriteCache = new WeakMap<
  Db,
  { seq: number; dataVersion: number; sets: Map<string, Map<string, string>> }
>();

function ownWritesOf(db: Db, ids: readonly string[]): Map<string, string> {
  const readWrites = () => {
    const writes = new Map<string, string>();
    for (const e of db.sqlite
      .prepare(
        `SELECT run_id, max(at) AS at FROM events WHERE run_id IN ${placeholders(ids.length)}
         GROUP BY run_id`,
      )
      .all(...ids) as { run_id: string; at: string }[]) {
      writes.set(e.run_id, e.at);
    }
    return writes;
  };
  // A write can be rolled back and its event sequence reused. Read the open
  // transaction without changing the shared cursor or cached result.
  if (db.sqlite.inTransaction) return readWrites();
  const seq =
    (db.sqlite.prepare('SELECT max(seq) AS seq FROM events').get() as { seq: number | null }).seq ??
    0;
  const dataVersion = db.sqlite.pragma('data_version', { simple: true }) as number;
  let cache = ownWriteCache.get(db);
  if (!cache || seq < cache.seq || cache.dataVersion !== dataVersion) {
    cache = { seq, dataVersion, sets: new Map() };
    ownWriteCache.set(db, cache);
  } else if (seq > cache.seq) {
    // Chat output appends events but cannot change a run's own write time.
    // Only a new run-bound event invalidates these grouped lookups.
    if (
      db.sqlite
        .prepare('SELECT 1 FROM events WHERE seq > ? AND run_id IS NOT NULL LIMIT 1')
        .get(cache.seq)
    )
      cache.sets.clear();
    cache.seq = seq;
  }
  const key = [...ids].sort().join('\0');
  const prior = cache.sets.get(key);
  if (prior) return prior;
  const writes = readWrites();
  cache.sets.set(key, writes);
  return writes;
}

/** UI-only evidence. An absent entry means at least one recent activity signal. */
export function quietLeadsOf(
  db: Db,
  runIds: readonly string[],
  now: string,
  staleAfterMs: number,
): Map<string, QuietLead> {
  const out = new Map<string, QuietLead>();
  const ids = [...new Set(runIds)];
  if (!ids.length) return out;
  const cutoff = new Date(ms(now) - staleAfterMs).toISOString();
  const leads = db.sqlite
    .prepare(
      `SELECT r.*, i.epic_id, i.type AS item_type FROM runs r
       JOIN items i ON i.id = r.item_id
       WHERE r.id IN ${placeholders(ids.length)} AND r.is_lead = 1 AND r.state = 'open'`,
    )
    .all(...ids) as (RunRow & { epic_id: string | null; item_type: string })[];
  const ownWrites = ownWritesOf(db, ids);
  const ownAt = (r: RunRow) =>
    ownWrites.get(r.id) && ownWrites.get(r.id)! > r.created_at
      ? ownWrites.get(r.id)!
      : r.created_at;
  const candidates = leads.filter(
    (r) => ownAt(r) <= cutoff && (!r.orca_presence_at || r.orca_presence_at <= cutoff),
  );
  if (!candidates.length) return out;

  // One read handles all candidate leads, including children on a standalone
  // ticket. Parked and ended runs do not count as active work.
  const recent = db.sqlite
    .prepare(
      `SELECT r.id, r.parent_run_id, i.epic_id FROM runs r
       JOIN items i ON i.id = r.item_id
       WHERE r.state = 'open' AND (r.last_signal_at > ? OR r.orca_presence_at > ?)`,
    )
    .all(cutoff, cutoff) as {
    id: string;
    parent_run_id: string | null;
    epic_id: string | null;
  }[];
  const candidateIds = new Set(candidates.map((r) => r.id));
  const others = recent.filter((r) => !candidateIds.has(r.id));
  const activeParents = new Set(others.map((r) => r.parent_run_id).filter((id) => id !== null));
  const activeEpics = new Set(others.map((r) => r.epic_id).filter((id) => id !== null));
  for (const lead of candidates) {
    const epic = lead.item_type === 'Epic' ? lead.item_id : lead.epic_id;
    if (activeParents.has(lead.id) || (epic && activeEpics.has(epic))) continue;
    out.set(lead.item_id, {
      silent_since:
        lead.orca_presence_at && lead.orca_presence_at > ownAt(lead)
          ? lead.orca_presence_at
          : ownAt(lead),
      lease_expires_at: lead.lease_expires_at,
      holder: lead.label ? `${lead.client} · ${lead.label}` : lead.client,
    });
  }
  return out;
}
