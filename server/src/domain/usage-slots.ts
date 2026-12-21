import type { Db } from '../db/client.js';
import type { usage_slots } from '../db/schema.js';

export function readUsageSlots(
  _db: Db,
  _from: string,
  _to: string,
): (typeof usage_slots.$inferSelect)[] {
  return [];
}
