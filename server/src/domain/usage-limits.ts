import type { UsageLimitsResponse } from '@docket/shared';
import type { ReadContext } from './contracts.js';
import { usageSetting } from './usage.js';

/** Global plan usage is independent of the selected project and token window. */
export function latestUsageLimits(read: ReadContext): UsageLimitsResponse {
  const enabled = usageSetting(read.db).enabled;
  const limits: UsageLimitsResponse['limits'] = enabled
    ? (read.db.sqlite
        .prepare(
          `
   SELECT provider AS client, 'account ' || account_number AS account, window_minutes,
          percentage_used AS percent_used, source, read_at, reset_at AS resets_at
   FROM (
     SELECT *, row_number() OVER (
       PARTITION BY provider, account_number, window_minutes ORDER BY read_at DESC
     ) AS position FROM usage_limit_readings WHERE read_at <= ?
   ) WHERE position=1 AND reset_at > ?
   ORDER BY provider DESC, account_number, window_minutes
 `,
        )
        .all(read.now, read.now) as UsageLimitsResponse['limits'])
    : [];
  for (const client of ['codex', 'claude-code'] as const) {
    if (!limits.some((l) => l.client === client)) limits.push({ client, percent_used: null });
  }
  return { enabled, limits };
}
