import type { Db } from '../db/client.js';

export function backfillUsageStep(_db: Db, _now: string): boolean {
  return false;
}
