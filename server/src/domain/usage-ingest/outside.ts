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
  if (!records.length || !db.sqlite.prepare('SELECT 1 FROM usage_outside LIMIT 1').get()) return;
  return turns(db, records);
}

function subtract(row: Counts, placed: Counts, prior?: Counts) {
  for (const field of fields) {
    row[field] = Math.max(0, row[field] - (placed[field] - (prior?.[field] ?? 0)));
  }
}

/** A retry, ignored record or duplicate key transfers no additional usage. */
function reconcile(
  db: Db,
  records: UsageSyncBody['records'],
  before: Map<string, Turn>,
  now: string,
) {
  const get = db.sqlite
    .prepare(`SELECT id, responses, fresh_input, cached_input, cache_write, output
    FROM usage_outside WHERE session_code = ? AND quarter_start = ? AND provider = ?`);
  const remove = db.sqlite.prepare('DELETE FROM usage_outside WHERE id = ?');
  const update = db.sqlite.prepare(`UPDATE usage_outside SET responses=@responses,
    fresh_input=@fresh_input, cached_input=@cached_input, cache_write=@cache_write,
    output=@output, updated_at=@now WHERE id=@id`);
  for (const [key, turn] of turns(db, records)) {
    const prior = before.get(key);
    if (prior && fields.every((field) => turn[field] === prior[field])) continue;
    const row = get.get(code(turn.session_id), quarter(turn.at), turn.client) as
      (Counts & { id: string }) | undefined;
    if (!row) continue;
    subtract(row, turn, prior);
    if (fields.every((field) => !row[field])) remove.run(row.id);
    else update.run({ ...row, now });
  }
}

export function ingestOutside(
  db: Db,
  body: UsageSyncBody,
  now: string,
  before?: Map<string, Turn>,
): void {
  if (before) reconcile(db, body.records, before, now);
  if (!body.outside_totals?.length) return;

  // A lost reader cursor can replay an old prefix even after placement. Match
  // only the indexed UTC intervals in this batch, once per distinct quarter.
  const placed = db.sqlite.prepare(`SELECT client, session_id, 1 AS responses,
    fresh_input, cached_input, cache_write, output
    FROM usage_turns WHERE at >= ? AND at < ?`);
  const save = db.sqlite.prepare(`INSERT INTO usage_outside
    (id, provider, session_code, quarter_start, responses, fresh_input, cached_input,
     cache_write, output, created_at, updated_at)
    VALUES (@id,@client,@session_code,@quarter_start,@responses,@fresh_input,@cached_input,
     @cache_write,@output,@now,@now)
    ON CONFLICT(session_code, quarter_start) DO UPDATE SET
      responses=max(responses,excluded.responses), fresh_input=max(fresh_input,excluded.fresh_input),
      cached_input=max(cached_input,excluded.cached_input), cache_write=max(cache_write,excluded.cache_write),
      output=max(output,excluded.output), updated_at=@now
    WHERE provider=excluded.provider AND (excluded.responses>responses OR excluded.fresh_input>fresh_input
      OR excluded.cached_input>cached_input OR excluded.cache_write>cache_write OR excluded.output>output)`);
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
      const sum = known.get(key);
      if (!sum) known.set(key, turn);
      else for (const field of fields) sum[field] += turn[field];
    }
    for (const snapshot of rows) {
      const row = { ...snapshot, quarter_start: start };
      const counted = known.get(row.client + row.session_code);
      if (counted) subtract(row, counted);
      if (fields.some((field) => row[field])) save.run({ ...row, id: ulid(), now });
    }
  }
}
