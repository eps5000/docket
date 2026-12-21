import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

/** DKT-589 fills this seam with persisted plan-limit readings. */
export function ingestLimits(_db: Db, _rows: NonNullable<UsageSyncBody['plan_limits']>): void {}
