import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

/** DKT-585 fills this seam with one bounded session check. */
export function ingestSession(_db: Db, _check: NonNullable<UsageSyncBody['session_check']>): void {}
