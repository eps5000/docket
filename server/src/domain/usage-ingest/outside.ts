import type { UsageSyncBody } from '@docket/shared';
import type { Db } from '../../db/client.js';

/** DKT-590 fills this seam with anonymous outside totals. */
export function ingestOutside(_db: Db, _rows: NonNullable<UsageSyncBody['outside_totals']>): void {}
