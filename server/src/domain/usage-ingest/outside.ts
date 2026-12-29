import { createHash } from 'node:crypto';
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

const inventoryKey = 'usage_radar_scope:inventory';

// Only the maximum reserved attempt is live. Supersession discards its
// predecessor's receipts: no packet for that predecessor can count again.
type Receipts = {
  total?: number;
  batches: Record<number, string>;
  success?: UsageSyncBody['run'];
  failed?: true;
};
type Inventory = Scope & {
  basis?: string;
  gap?: number;
  receipts?: Receipts;
  since?: string;
  forwardBasis?: string;
  verifiedAt?: string;
  sourceGap?: string;
  previousSeen?: string | null;
};

function currentInventory(db: Db): Inventory | undefined {
  const value = db.sqlite
    .prepare('SELECT value FROM settings WHERE key=?')
    .pluck()
    .get(inventoryKey) as string | undefined;
  return value ? JSON.parse(value) : undefined;
}

export function inventoryBasis(db: Db, workspaces: string[], current = currentInventory(db)) {
  return {
    floor: current?.attempt ?? 0,
    basis: hash(JSON.stringify([workspaces, current?.gap])),
  };
}

// A confirmed, possibly still catching-up pass can carry its original
// reservation time. An interrupted upload has no durable successor.
function forwardStart(current?: Inventory) {
  return current?.forwardBasis && projectInventory(current).finished
    ? (current.since ?? null)
    : null;
}

export function interruptForward(db: Db, now: string) {
  const current = currentInventory(db);
  if (!current?.forwardBasis) return;
  const reset: Inventory = {
    scope: 'inventory',
    time: Date.parse(now),
    generation: null,
    attempt: current.attempt,
    gap: current.attempt ?? undefined,
    outcome: 'unresolved',
  };
  db.sqlite.prepare(putSql).run(inventoryKey, JSON.stringify(reset), now, now);
}

export function coverageStart(db: Db) {
  return forwardStart(currentInventory(db));
}

// Union by position, with an absorbing failure for inconsistent evidence.
// Retain digests only. An identical retry cannot fill a missing position.
function join(receipts: Receipts, body: UsageSyncBody): Receipts {
  if (receipts.failed) return receipts;
  const failed = { batches: {}, failed: true } as const;
  const { batch, run } = body;
  if (run.error) return failed;
  if (batch) {
    const { index, total } = batch;
    if (run.ok || !run.partial || (receipts.total !== undefined && receipts.total !== total))
      return failed;
    const digest = hash(JSON.stringify(body));
    const prior = receipts.batches[index];
    if (prior) return prior === digest ? receipts : failed;
    return { batches: { ...receipts.batches, [index]: digest }, total, success: receipts.success };
  }
  if (!run.ok || run.partial || body.records.length || body.outside_totals?.length) return failed;
  if (receipts.success)
    return JSON.stringify(receipts.success) === JSON.stringify(run) ? receipts : failed;
  return { ...receipts, success: run };
}

function projectInventory(inventory: Inventory) {
  const facts = inventory.receipts;
  const finished =
    facts?.total !== undefined && Object.keys(facts.batches).length === facts.total
      ? facts.success
      : undefined;
  const complete = finished?.coverage_complete === true && finished.backlog_files === 0;
  const at = new Date(inventory.time).toISOString();
  return {
    finished: !!finished,
    seenAt: finished ? at : (inventory.previousSeen ?? null),
    pass: {
      at,
      inventory_attempt: inventory.attempt,
      ...(inventory.sourceGap && !complete ? { source_gap: inventory.sourceGap } : {}),
      state: facts?.failed ? 'failed' : complete ? 'complete' : 'partial',
      coverage_start_at: complete ? (inventory.since ?? at) : null,
      backlog_files: finished?.backlog_files ?? null,
      provider_scan: finished?.provider_scan ?? null,
    },
  };
}

// undefined selects the original legacy contract. null leaves the projection
// alone. Otherwise the transaction publishes exactly the folded pass.
export function admitInventory(
  db: Db,
  body: UsageSyncBody,
  now: string,
  workspaces: string[],
  since?: string,
  seenAt?: string | null,
) {
  const current = currentInventory(db);
  const { floor, basis } = inventoryBasis(db, workspaces, current);
  const save = (fact: Inventory) => {
    const result = projectInventory(fact);
    fact.outcome = result.pass.state === 'complete' ? 'resolved' : 'unresolved';
    db.sqlite.prepare(putSql).run(inventoryKey, JSON.stringify(fact), now, now);
    return result;
  };
  const unresolved = { scope: 'inventory', time: Date.parse(now), outcome: 'unresolved' } as const;
  const interrupt = (gap?: number) =>
    save({
      ...unresolved,
      time: current?.time ?? unresolved.time,
      attempt: floor,
      generation: null,
      gap,
      previousSeen: current?.previousSeen,
    });
  const reservation = body.reservation;
  if (reservation) {
    if (reservation.attempt < floor) return null;
    // A forward reader commits to the GET and the exact predecessor saved
    // locally. Keep the original basis protocol for full-reading helpers.
    const start = forwardStart(current);
    const proof = (generation: string | null) =>
      hash(JSON.stringify(['forward', basis, floor, start, generation]));
    // The helper can report loss, but only server observations date the gap.
    const verifiedAt =
      current?.outcome === 'resolved' ? new Date(current.time).toISOString() : current?.verifiedAt;
    const openGap = current?.outcome === 'resolved' ? undefined : current?.sourceGap;
    const lost =
      reservation.basis === hash(JSON.stringify(['forward-gap', basis, floor, start, null]));
    const fresh = lost || reservation.basis === proof(null);
    const continuing =
      start && current?.generation && reservation.basis === proof(current.generation);
    if (reservation.basis !== basis) {
      if (
        reservation.attempt === floor &&
        reservation.generation === current?.generation &&
        reservation.basis === current.basis
      )
        return null;
      if ((!fresh && !continuing) || reservation.attempt !== floor + 1) return interrupt(floor);
      return save({
        ...unresolved,
        ...reservation,
        forwardBasis: basis,
        verifiedAt,
        sourceGap: openGap ?? (lost ? (verifiedAt ?? start ?? seenAt ?? now) : undefined),
        gap: current?.gap,
        receipts: { batches: {} },
        since: continuing ? start : now,
        previousSeen: seenAt,
      });
    }
    if (reservation.attempt === floor) {
      if (!current?.generation || reservation.generation === current.generation) return null;
      return interrupt(current.gap);
    }
    return save({
      ...unresolved,
      ...reservation,
      gap: current?.gap,
      receipts: { batches: {} },
      since,
      previousSeen: seenAt,
    });
  }
  if (body.outside_totals === undefined && !body.inventory)
    return floor || body.batch ? null : undefined;
  const witness = body.inventory;
  if (!witness) {
    // Before the first reservation keep old helper diagnostics, without
    // certifying outside totals as evidence of complete inventory.
    if (!floor) return 'unwitnessed' as const;
    // A modern unwitnessed upload closes the entire reservation epoch.
    if (current?.gap === floor && !current.generation) return null;
    return interrupt(floor);
  }
  if (
    !current?.receipts ||
    witness.attempt !== floor ||
    witness.generation !== current.generation ||
    witness.basis !== current.basis
  )
    return null;
  if ((current.forwardBasis ?? witness.basis) !== basis) return interrupt(floor);
  if (body.outside_totals === undefined && body.run.ok && !body.run.error) return null;
  const receipts = join(current.receipts, body);
  if (receipts === current.receipts) return null;
  return save({ ...current, receipts });
}

// Immutable numeric observations, with the keys and counts actually sent
// alongside each snapshot. A later correction to usage_turns must never
// rewrite the inputs to a prior packet. Neither row equality nor a packet
// boundary proves that a placed response belonged to an anonymous total.
type Witness = { id: string; counts: Counts };
type Observation = { snapshot: Counts; packet: Witness[] };
const countsOf = (row: Counts): Counts =>
  Object.fromEntries(fields.map((k) => [k, row[k]])) as Counts;
function ordered<T>(values: T[]) {
  const unique = new Map(values.map((v) => [JSON.stringify(v), v]));
  return [...unique.keys()].sort().map((k) => unique.get(k)!);
}

function project(key: string, ledger: Observation[], current: Counts) {
  const floor = empty(),
    unmatched = empty();
  for (const { snapshot, packet } of ledger) {
    const turns = new Map<string, Counts>();
    for (const witness of packet) {
      const turn = turns.get(witness.id) ?? empty();
      for (const k of fields) turn[k] = Math.max(turn[k], witness.counts[k]);
      turns.set(witness.id, turn);
    }
    const together = empty();
    for (const turn of turns.values()) for (const k of fields) together[k] += turn[k];
    for (const k of fields) {
      floor[k] = Math.max(floor[k], snapshot[k]);
      unmatched[k] = Math.max(unmatched[k], snapshot[k] - together[k]);
    }
  }
  const fact = { key, floor, unmatched, multiplicity: 'unavailable' };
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
      basis: hash(JSON.stringify([key, ledger, current])),
    },
  };
}

type Group = {
  client: Total['client'];
  digest: string;
  start: string;
  key: string;
  ledger: Observation[];
  packet: Witness[];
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
      packet: [],
      placed: empty(),
      ledger: stored ? JSON.parse(stored).observations : [],
    };
    groups.set(key, group);
    return group;
  }

  // The persisted turn is authoritative for time, provider, and identity.
  // A duplicate upload key cannot contribute twice to a packet.
  const columns = 'client,session_id,at,1 AS responses,fresh_input,cached_input,cache_write,output';
  const lookup = sql.prepare('SELECT ' + columns + ' FROM usage_turns WHERE key=?');
  for (const record of body.records) {
    const key = record.key;
    const turn = lookup.get(key) as Turn | undefined;
    if (!turn) continue;
    const group = source(turn.client, hash(turn.session_id), quarter(turn.at));
    group.session = turn.session_id;
    group.packet.push({ id: hash(key), counts: countsOf({ responses: 1, ...record }) });
  }
  for (const row of body.outside_totals ?? []) {
    const group = source(row.client, row.session_code, quarter(row.quarter_start));
    group.ledger.push({ snapshot: countsOf(row), packet: ordered(group.packet) });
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
    if (!g.ledger.length) continue;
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
  for (const { key, ledger, client, digest, start, placed } of groups.values()) {
    if (!ledger.length) continue;
    const observations = ordered(ledger);
    const { residual, envelope } = project(key, observations, placed);
    put.run(
      'usage_evidence:' + key,
      JSON.stringify({ key, generation: null, source: 'outside', observations }),
      now,
      now,
    );
    put.run('usage_ambiguous:' + key, JSON.stringify(envelope), now, now);
    if (nonzero(residual)) save.run({ ...residual, client, digest, start, now, id: hash(key) });
    else remove.run(digest, start, client);
  }
}
