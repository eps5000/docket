import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';
import { ingestLimits } from './limits.js';
import { beforePlacement, ingestOutside } from './outside.js';
import { ingestSession } from './session.js';

export { beforePlacement };

/** Call each independent ingest seam once in the existing upload transaction. */
export function ingestUsageExtras(
  db: Db,
  body: UsageSyncBody,
  now: string,
  before: ReturnType<typeof beforePlacement>,
): void {
  if (body.plan_limits) ingestLimits(db, body.plan_limits, now);
  ingestOutside(db, body, now, before);
  if (body.session_check) ingestSession(db, body.session_check);
}
