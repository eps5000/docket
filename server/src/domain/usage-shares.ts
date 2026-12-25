import { usageShareKeys, type UsageShares, type UsageTokens } from '@docket/shared';
import type { Db } from '../db/client.js';
import { observedEmptyUsageHistory } from '../jobs/usage-slots.js';
import { usageGaps } from './notices/service.js';
import { HISTORY_KEY, quarterStart, readUsageSlots } from './usage-slots.js';

type Placed = UsageTokens & {
  item_id: string | null;
  role: string | null;
  ambiguous_tokens: number;
  ambiguous_responses: number;
};
const unavailable = { state: 'unavailable' } as const;
const kinds = ['fresh_input', 'cached_input', 'cache_write', 'output'] as const;

export function usageShares(placed: Placed[], outside: UsageTokens[]): UsageShares {
  const tokens = { fresh_input: 0, cached_input: 0, cache_write: 0, output: 0 };
  const amounts = usageShareKeys.map(() => 0n);
  function add(row: UsageTokens, index: number) {
    for (const k of kinds) {
      if (!Number.isSafeInteger(row[k]) || row[k] < 0 || !Number.isSafeInteger(tokens[k] + row[k]))
        return false;
      tokens[k] += row[k];
      amounts[index] = amounts[index]! + BigInt(row[k]);
    }
    return true;
  }
  for (const row of placed) {
    const index = row.item_id
      ? 0
      : usageShareKeys.findIndex((key) => key !== 'tickets' && key === row.role);
    if (index < 0 || row.ambiguous_tokens || row.ambiguous_responses || !add(row, index))
      return unavailable;
  }
  for (const row of outside) if (!add(row, usageShareKeys.indexOf('outside'))) return unavailable;
  const total = amounts.reduce((a, b) => a + b, 0n);
  if (!total) return { state: 'empty' };
  // Largest remainder. Stable sort retains contract order on exact ties.
  const parts = amounts.flatMap((n, i) =>
    n
      ? [
          {
            key: usageShareKeys[i]!,
            pct: Number((n * 100n) / total),
            remainder: (n * 100n) % total,
          },
        ]
      : [],
  );
  const left = 100 - parts.reduce((sum, row) => sum + row.pct, 0);
  const ranked = [...parts].sort((a, b) => Number(b.remainder - a.remainder));
  for (const row of ranked.slice(0, left)) row.pct++;
  return { state: 'ready', tokens, rows: parts.map(({ key, pct }) => ({ key, pct })) };
}

export function readUsageShares(
  db: Db,
  from: string,
  to: string,
  scope: string,
  now: string,
): UsageShares {
  const setting = db.sqlite.prepare('SELECT value FROM settings WHERE key=?').pluck();
  function read<T>(key: string): T | undefined {
    const value = setting.get(key);
    return value === undefined ? undefined : JSON.parse(String(value));
  }
  const start = quarterStart(new Date(Date.parse(from) + 1).toISOString());
  const end = new Date(Date.parse(to) + 1).toISOString();
  const seen = read<string>('usage_helper_seen_at');
  const pass = read<Parameters<typeof usageGaps>[2]>('usage_helper_pass');
  const history = read<{ done?: boolean }>(HISTORY_KEY);
  const historyComplete =
    history === undefined ? observedEmptyUsageHistory(db) : history?.done === true;
  if (
    !historyComplete ||
    !seen ||
    !pass ||
    pass.at !== seen ||
    pass.state === 'failed' ||
    (pass.backlog_files ?? 0) > 0
  )
    return unavailable;
  const gaps = usageGaps(
    read<Parameters<typeof usageGaps>[0]>('usage_notice_progress') ?? { gaps: [] },
    seen,
    pass,
    seen,
    now,
  );
  if (gaps.some((g) => g.start < end && (!g.end || g.end > start))) return unavailable;
  const placed = readUsageSlots(db, start, end).filter(
    (row) => scope === 'all' || row.project_key === scope,
  );
  // DKT-590 maintains the residual after placed counts. Pending evidence overlaps it.
  const outside =
    scope === 'all'
      ? (db.sqlite
          .prepare(
            `SELECT fresh_input,cached_input,cache_write,output FROM usage_outside WHERE quarter_start>=? AND quarter_start<?`,
          )
          .all(start, end) as UsageTokens[])
      : [];
  const result = usageShares(placed, outside);
  // Modern anonymous snapshots can contribute observed counts without proving inventory.
  if (result.state === 'empty' && (pass.backlog_files !== 0 || pass.state !== 'complete'))
    return unavailable;
  return result;
}
