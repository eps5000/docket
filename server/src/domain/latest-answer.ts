import type { ItemDetailResponse } from '@docket/shared';
import type { Db } from '../db/client.js';

/** DKT-487 seam: DKT-488 supplies the last answer for an epic's Details tab. */
export function latestAnswer(
  _db: Db,
  _epicId: string,
): NonNullable<ItemDetailResponse['latest_answer']> | undefined {
  return undefined;
}
