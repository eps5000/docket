import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';
import { ingestLimits } from './limits.js';
import { ingestOutside } from './outside.js';
import { ingestSession } from './session.js';

/** Call each independent ingest seam once in the existing upload transaction. */
export function ingestUsageExtras(db: Db, body: UsageSyncBody, now: string): void {
  if (body.plan_limits) ingestLimits(db, body.plan_limits, now);
  if (body.outside_totals) ingestOutside(db, body.outside_totals);
  if (body.session_check) ingestSession(db, body.session_check);
}
