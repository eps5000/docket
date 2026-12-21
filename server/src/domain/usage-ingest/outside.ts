import { createHash } from 'node:crypto';
import { ulid } from 'ulid';
import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

type Total = NonNullable<UsageSyncBody['outside_totals']>[number];
const fields = ['responses', 'fresh_input', 'cached_input', 'cache_write', 'output'] as const;
type Counts = Pick<Total, (typeof fields)[number]>;
type Turn = Counts & { client: Total['client']; session_id: string; at: string };
const code = (id: string) => createHash('sha256').update(id).digest('hex');
const quarterMs = 900_000;
const quarter = (at: string) =>
  new Date(Math.floor(Date.parse(at) / quarterMs) * quarterMs).toISOString();

function turns(db: Db, records: UsageSyncBody['records']) {
  const lookup = db.sqlite.prepare(`SELECT client, session_id, at, 1 AS responses,
    fresh_input, cached_input, cache_write, output FROM usage_turns WHERE key = ?`);
  const found = new Map<string, Turn>();
  for (const key of new Set(records.map((record) => record.key))) {
    const row = lookup.get(key) as Turn | undefined;
    if (row) found.set(key, row);
  }
  return found;
}

/** Capture only this upload's keys, inside the transaction before the first upsert. */
export function beforePlacement(db: Db, records: UsageSyncBody['records']) {
  if (
    !records.length ||
    !db.sqlite.prepare("SELECT 1 FROM settings WHERE key GLOB 'usage_union:*' LIMIT 1").get()
  )
    return;
  return turns(db, records);
}

const empty = (): Counts => ({
  responses: 0,
  fresh_input: 0,
  cached_input: 0,
  cache_write: 0,
  output: 0,
});
type Ledger = {
  union: Counts;
  placed: Counts;
  covered: Counts;
  smallest: Counts;
  complete: Counts;
};
const nonzero = (counts: Counts) => fields.some((field) => counts[field] > 0);

/** Each committed batch independently conserves the anonymous source.
 * Only the placed side has identity. An overlap without union evidence
 * stays separately addressable, including across a failed final POST. */
export function ingestOutside(
  db: Db,
  body: UsageSyncBody,
  now: string,
  before?: Map<string, Turn>,
): void {
  if (!before && !body.outside_totals?.length) return;
  const get = db.sqlite.prepare('SELECT value FROM settings WHERE key = ?');
  const put = db.sqlite.prepare(`INSERT INTO settings (key,value,created_at,updated_at)
    VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
    WHERE value<>excluded.value`);
  const clear = db.sqlite.prepare('DELETE FROM settings WHERE key=?');
  const remove = db.sqlite.prepare(
    'DELETE FROM usage_outside WHERE session_code=? AND quarter_start=? AND provider=?',
  );
  const save = db.sqlite.prepare(`INSERT INTO usage_outside
    (id, provider, session_code, quarter_start, responses, fresh_input, cached_input,
     cache_write, output, created_at, updated_at)
    VALUES (@id,@client,@session_code,@quarter_start,@responses,@fresh_input,@cached_input,
     @cache_write,@output,@now,@now)
    ON CONFLICT(session_code, quarter_start) DO UPDATE SET
      responses=excluded.responses, fresh_input=excluded.fresh_input,
      cached_input=excluded.cached_input, cache_write=excluded.cache_write,
      output=excluded.output, updated_at=@now
    WHERE provider=excluded.provider AND (excluded.responses<>responses OR excluded.fresh_input<>fresh_input
      OR excluded.cached_input<>cached_input OR excluded.cache_write<>cache_write OR excluded.output<>output)`);
  const keyOf = (client: string, digest: string, start: string) =>
    client + ':' + digest + ':' + start;
  function read(key: string) {
    const row = get.get('usage_union:' + key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as Ledger) : undefined;
  }
  function persist(client: string, digest: string, start: string, ledger: Ledger) {
    const key = keyOf(client, digest, start);
    const confident = empty(),
      ambiguous = empty();
    // A completed union can separate an earlier anonymous contribution
    // from the placed share only if both fit in every dimension. A single
    // large unpaired snapshot is not evidence of distinct membership.
    // Once any key is paired, a smaller prefix may itself be that key.
    // Only contribution evidence can then settle the remaining overlap.
    const separate =
      !nonzero(ledger.covered) &&
      fields.every(
        (field) => ledger.complete[field] >= ledger.smallest[field] + ledger.placed[field],
      );
    for (const field of fields) {
      const overlap = Math.min(ledger.union[field], ledger.placed[field]);
      confident[field] = ledger.union[field] - overlap;
      ambiguous[field] = separate ? 0 : Math.max(0, overlap - ledger.covered[field]);
    }
    put.run('usage_union:' + key, JSON.stringify(ledger), now, now);
    if (nonzero(ambiguous)) put.run('usage_ambiguous:' + key, JSON.stringify(ambiguous), now, now);
    else clear.run('usage_ambiguous:' + key);
    if (nonzero(confident))
      save.run({
        ...confident,
        id: ulid(),
        client,
        session_code: digest,
        quarter_start: start,
        now,
      });
    else remove.run(digest, start, client);
  }

  const paired = new Map<string, Map<string, Turn>>();
  for (const [key, turn] of turns(db, body.records)) {
    const digest = code(turn.session_id),
      start = quarter(turn.at);
    const source = keyOf(turn.client, digest, start);
    if (body.outside_totals?.length) {
      const batch = paired.get(source) ?? new Map<string, Turn>();
      batch.set(key, turn);
      paired.set(source, batch);
    }
    if (!before) continue;
    const ledger = read(source);
    if (!ledger) continue;
    const old = before.get(key);
    for (const field of fields) ledger.placed[field] += turn[field] - (old?.[field] ?? 0);
    persist(turn.client, digest, start, ledger);
  }
  if (!body.outside_totals?.length) return;
  // An anonymous upload cannot supply raw session IDs. Stream the indexed
  // intervals once each, retaining only aggregates for submitted source keys.
  const placed = db.sqlite.prepare(`SELECT client, session_id, 1 AS responses,
    fresh_input, cached_input, cache_write, output
    FROM usage_turns WHERE at >= ? AND at < ?`);
  const grouped = new Map<string, Total[]>();
  for (const row of body.outside_totals) {
    const start = quarter(row.quarter_start);
    const rows = grouped.get(start) ?? [];
    rows.push(row);
    grouped.set(start, rows);
  }
  for (const [start, rows] of grouped) {
    const end = new Date(Date.parse(start) + quarterMs).toISOString();
    const known = new Map<string, Counts>();
    // Only mixed or unplaced quarters are sent. The snapshot covers the
    // union of responses in that session, including its already placed keys.
    const wanted = new Set(rows.map((row) => row.client + row.session_code));
    for (const turn of placed.iterate(start, end) as Iterable<Turn>) {
      const key = turn.client + code(turn.session_id);
      if (!wanted.has(key)) continue;
      const sum = known.get(key) ?? empty();
      for (const field of fields) sum[field] += turn[field];
      known.set(key, sum);
    }
    for (const snapshot of rows) {
      const { client, session_code: digest } = snapshot;
      const source = keyOf(client, digest, start);
      const ledger = read(source) ?? {
        union: empty(),
        placed: empty(),
        covered: empty(),
        complete: empty(),
        smallest: Object.fromEntries(fields.map((field) => [field, snapshot[field]])) as Counts,
      };
      ledger.placed = known.get(client + digest) ?? empty();
      for (const field of fields) {
        ledger.union[field] = Math.max(ledger.union[field], snapshot[field]);
        ledger.smallest[field] = Math.min(ledger.smallest[field], snapshot[field]);
        if (body.run.ok && !body.run.partial && body.run.coverage_complete)
          ledger.complete[field] = Math.max(ledger.complete[field], snapshot[field]);
      }
      // An overlapping session is not a pairing. Credit just the persisted
      // keys in this POST, once per contribution, even after a partial retry.
      for (const [key, turn] of paired.get(source) ?? []) {
        const evidence = 'usage_pair:' + source + ':' + code(key);
        const row = get.get(evidence) as { value: string } | undefined;
        const prior: Counts = row ? JSON.parse(row.value) : empty();
        for (const field of fields) {
          const delta = Math.max(0, Math.min(snapshot[field], turn[field]) - prior[field]);
          ledger.covered[field] += delta;
          prior[field] += delta;
        }
        put.run(evidence, JSON.stringify(prior), now, now);
      }
      persist(client, digest, start, ledger);
    }
  }
}
