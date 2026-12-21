import { ulid } from 'ulid';
import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

const QUARTER = 15 * 60_000;
const MAX_CLOCK_SKEW_MS = 3 * 60_000;
const RESET_DRIFT = 90 * 60_000;

/** The log names no account. Match overlapping cycles by reset, then reuse a
 * number only once its reset quarter has closed. A delayed upload can still
 * fill the previous cycle's last quarter even after the next cycle has begun. */
export function ingestLimits(
  db: Db,
  rows: NonNullable<UsageSyncBody['plan_limits']>,
  now: string,
): void {
  if (!rows.length) return;
  const serverTime = Date.parse(now);
  const match = db.sqlite.prepare(`
    SELECT account_number FROM usage_limit_readings
    WHERE provider = @client AND window_minutes = @window_minutes
      AND reset_at BETWEEN @low AND @high AND reset_at > @read_at AND read_at < @reset_at
    ORDER BY abs(julianday(reset_at) - julianday(@reset_at)), read_at DESC LIMIT 1`);
  const accounts = db.sqlite.prepare(`
    SELECT account_number, max(reset_at) AS last_reset
    FROM usage_limit_readings WHERE provider = ? AND window_minutes = ?
    GROUP BY account_number ORDER BY account_number`);
  const save = db.sqlite.prepare(`
    INSERT INTO usage_limit_readings
      (id, provider, account_number, window_minutes, reset_at, percentage_used, source,
       read_at, quarter_start, created_at, updated_at)
    VALUES (@id, @client, @number, @window_minutes, @reset_at, @percent_used, @source,
            @read_at, @quarter, @read_at, @read_at)
    ON CONFLICT(provider, account_number, window_minutes, quarter_start) DO UPDATE SET
      reset_at = excluded.reset_at, percentage_used = excluded.percentage_used,
      source = excluded.source, read_at = excluded.read_at, updated_at = excluded.updated_at
    WHERE excluded.read_at > usage_limit_readings.read_at`);
  for (const row of [...rows].sort((a, b) => Date.parse(a.read_at) - Date.parse(b.read_at))) {
    if (!row.resets_at) continue;
    const observed = Date.parse(row.read_at);
    const reset = Date.parse(row.resets_at);
    if (!(reset > observed) || observed > serverTime + MAX_CLOCK_SKEW_MS) continue;
    // A fast client cannot displace a reading already stored at server time.
    const at = Math.min(observed, serverTime);
    const quarter = new Date(Math.floor(at / QUARTER) * QUARTER).toISOString();
    const reading = {
      ...row,
      read_at: new Date(at).toISOString(),
      reset_at: new Date(reset).toISOString(),
    };
    const found = match.get({
      ...reading,
      low: new Date(reset - RESET_DRIFT).toISOString(),
      high: new Date(Math.min(reset + RESET_DRIFT, 253402300799999)).toISOString(),
    }) as { account_number: number } | undefined;
    let number = found?.account_number;
    if (number === undefined) {
      const used = accounts.all(row.client, row.window_minutes) as {
        account_number: number;
        last_reset: string;
      }[];
      number =
        used.find((a) => a.last_reset <= quarter)?.account_number ??
        (used.at(-1)?.account_number ?? 0) + 1;
    }
    save.run({ ...reading, quarter, number, id: 'ulr_' + ulid(at) });
  }
}
