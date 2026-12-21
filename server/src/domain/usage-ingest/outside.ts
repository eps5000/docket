import { createHash } from 'node:crypto';
import { ulid } from 'ulid';
import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

const fields = ['responses', 'fresh_input', 'cached_input', 'cache_write', 'output'] as const;
type Total = NonNullable<UsageSyncBody['outside_totals']>[number];
type Counts = Pick<Total, (typeof fields)[number]>;
type Turn = Counts & { session_id: string; client: Total['client']; at: string };
type Source = { key: string; source: string; counts: number[] };
type Scope = {
  scope: string;
  generation: string | null;
  attempt: number | null;
  time: number;
  outcome: 'resolved' | 'unresolved';
};
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const quarterMs = 900_000;
const quarter = (date: string) =>
  new Date(Math.floor(Date.parse(date) / quarterMs) * quarterMs).toISOString();
const empty = (): Counts => ({
  responses: 0,
  fresh_input: 0,
  cached_input: 0,
  cache_write: 0,
  output: 0,
});
const amount = (row: Counts) => fields.map((k) => row[k]);
const nonzero = (row: Counts) => fields.some((k) => row[k] > 0);

// Only a reader sequence in the selected identity epoch can witness coverage.
// No server clock, arrival ID or upload ordering participates in this fold.
export function resolvedScope(facts: Scope[], scope: string, generation: string | null) {
  if (!generation) return false;
  const valid = facts.filter(
    (f) =>
      f.scope === scope &&
      f.generation === generation &&
      f.attempt !== null &&
      Number.isSafeInteger(f.attempt) &&
      f.attempt > 0,
  );
  const latest = valid.reduce((n, f) => Math.max(n, f.attempt!), 0);
  return latest > 0 && valid.every((f) => f.attempt !== latest || f.outcome === 'resolved');
}

// Equal values for an independently identified source group agree. A
// disagreement retains its witnesses; this never establishes multiplicity.
export function classifySources(rows: Source[]) {
  const set = new Map<string, Source>();
  for (const row of rows) {
    if (
      row.key !== rows[0]?.key ||
      row.counts.length !== fields.length ||
      !row.counts.every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw Error('invalid_usage_source');
    set.set(JSON.stringify([row.source, row.counts]), row);
  }
  const sources = [...set.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v);
  const distinct = new Set(sources.map((s) => JSON.stringify(s.counts)));
  return { kind: distinct.size === 1 ? 'covered' : 'ambiguous', sources };
}

const putSql = `INSERT INTO settings(key,value,created_at,updated_at) VALUES (?,?,?,?)
 ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
 WHERE value<>excluded.value`;

// The old wire carries no reader attempt or generation. Recording a server
// attempt is useful for diagnostics, but cannot authorize a reader success.
export function admitInventory(db: Db, body: UsageSyncBody, now: string) {
  if (body.outside_totals === undefined) return;
  const fact: Scope = {
    scope: 'inventory',
    attempt: null,
    generation: null,
    time: Date.parse(now),
    outcome: 'unresolved',
  };
  db.sqlite
    .prepare(putSql)
    .run('usage_radar_scope:inventory', JSON.stringify({ ...fact, ingest: ulid() }), now, now);
  return resolvedScope([fact], fact.scope, fact.generation);
}

// A fold of anonymous facts is a conservative summary fact, never pairing
// credit. Per-field maxima are the minimum historical usage compatible with
// every snapshot. A second witness retains the part that even all placed
// keys in the same packet could not have supplied. The entire observation
// remains uncertain: excess multiplicity cannot be bounded by a row hash.
type Summary = {
  key: string;
  generation: null;
  source: 'outside';
  floor: Counts;
  unmatched: Counts;
  multiplicity: 'unavailable';
};
function admit(prior: Summary | undefined, key: string, snapshot: Total, packet: Counts) {
  const floor = empty(),
    unmatched = empty();
  for (const k of fields) {
    floor[k] = Math.max(prior?.floor[k] ?? 0, snapshot[k]);
    unmatched[k] = Math.max(prior?.unmatched[k] ?? 0, snapshot[k] - packet[k]);
  }
  return {
    key,
    generation: null,
    source: 'outside',
    floor,
    unmatched,
    multiplicity: 'unavailable',
  } satisfies Summary;
}
function project(fact: Summary, current: Counts) {
  const residual = empty(),
    pending = empty();
  for (const k of fields) {
    residual[k] = Math.max(0, fact.floor[k] - current[k]);
    pending[k] = residual[k] || fact.unmatched[k] || fact.floor[k];
  }
  const comparison = classifySources([
    { key: fact.key, source: 'placed', counts: amount(current) },
    { key: fact.key, source: 'outside', counts: amount(fact.floor) },
  ]);
  return {
    residual,
    envelope: {
      ...pending,
      current,
      observation: fact.floor,
      multiplicity: fact.multiplicity,
      comparison: comparison.kind,
      basis: hash(JSON.stringify([fact, current])),
    },
  };
}

type Group = {
  client: Total['client'];
  digest: string;
  start: string;
  key: string;
  fact?: Summary;
  packet: Counts;
  placed: Counts;
  session?: string;
};

export function ingestOutside(db: Db, body: UsageSyncBody, now: string) {
  const sql = db.sqlite;
  if (
    !body.outside_totals?.length &&
    (!body.records.length ||
      !sql.prepare("SELECT 1 FROM settings WHERE key GLOB 'usage_evidence:*' LIMIT 1").get())
  )
    return;
  const get = sql.prepare('SELECT value FROM settings WHERE key=?').pluck();
  const put = sql.prepare(putSql);
  const groups = new Map<string, Group>();
  function source(client: Total['client'], digest: string, start: string) {
    const key = client + ':' + digest + ':' + start;
    const existing = groups.get(key);
    if (existing) return existing;
    const stored = get.get('usage_evidence:' + key) as string | undefined;
    const group: Group = {
      key,
      client,
      digest,
      start,
      packet: empty(),
      placed: empty(),
      fact: stored ? JSON.parse(stored) : undefined,
    };
    groups.set(key, group);
    return group;
  }

  // The persisted turn is authoritative for time, provider, and identity.
  // A duplicate upload key cannot contribute twice to a packet.
  const columns = 'client,session_id,at,1 AS responses,fresh_input,cached_input,cache_write,output';
  const lookup = sql.prepare('SELECT ' + columns + ' FROM usage_turns WHERE key=?');
  for (const key of new Set(body.records.map((r) => r.key))) {
    const turn = lookup.get(key) as Turn | undefined;
    if (!turn) continue;
    const group = source(turn.client, hash(turn.session_id), quarter(turn.at));
    group.session = turn.session_id;
    for (const k of fields) group.packet[k] += turn[k];
  }
  for (const row of body.outside_totals ?? []) {
    const group = source(row.client, row.session_code, quarter(row.quarter_start));
    group.fact = admit(group.fact, group.key, row, group.packet);
  }

  // At most one indexed interval stream per anonymous quarter. When a
  // placed key supplies the session, use its narrower session/time index.
  const intervals = new Map<string, Map<string, Group>>();
  const bySession = sql.prepare(
    'SELECT ' + columns + ' FROM usage_turns WHERE session_id=? AND at>=? AND at<? AND client=?',
  );
  const byTime = sql.prepare('SELECT ' + columns + ' FROM usage_turns WHERE at>=? AND at<?');
  const end = (start: string) => new Date(Date.parse(start) + quarterMs).toISOString();
  for (const g of groups.values()) {
    if (!g.fact) continue;
    if (g.session) {
      for (const row of bySession.iterate(
        g.session,
        g.start,
        end(g.start),
        g.client,
      ) as Iterable<Turn>)
        for (const k of fields) g.placed[k] += row[k];
    } else {
      const map = intervals.get(g.start) ?? new Map<string, Group>();
      map.set(g.client + g.digest, g);
      intervals.set(g.start, map);
    }
  }
  for (const [start, map] of intervals) {
    for (const row of byTime.iterate(start, end(start)) as Iterable<Turn>) {
      const group = map.get(row.client + hash(row.session_id));
      if (group) for (const k of fields) group.placed[k] += row[k];
    }
  }

  const remove = sql.prepare(
    'DELETE FROM usage_outside WHERE session_code=? AND quarter_start=? AND provider=?',
  );
  const save = sql.prepare(`INSERT INTO usage_outside(id,provider,session_code,quarter_start,
    responses,fresh_input,cached_input,cache_write,output,created_at,updated_at)
    VALUES(@id,@client,@digest,@start,@responses,@fresh_input,@cached_input,@cache_write,@output,@now,@now)
    ON CONFLICT(session_code,quarter_start) DO UPDATE SET responses=excluded.responses,
    fresh_input=excluded.fresh_input,cached_input=excluded.cached_input,cache_write=excluded.cache_write,
    output=excluded.output,updated_at=@now WHERE provider=excluded.provider AND
    (responses<>excluded.responses OR fresh_input<>excluded.fresh_input OR cached_input<>excluded.cached_input
    OR cache_write<>excluded.cache_write OR output<>excluded.output)`);
  for (const { key, fact, client, digest, start, placed } of groups.values()) {
    if (!fact) continue;
    const { residual, envelope } = project(fact, placed);
    put.run('usage_evidence:' + key, JSON.stringify(fact), now, now);
    put.run('usage_ambiguous:' + key, JSON.stringify(envelope), now, now);
    if (nonzero(residual)) save.run({ ...residual, client, digest, start, now, id: ulid() });
    else remove.run(digest, start, client);
  }
}
