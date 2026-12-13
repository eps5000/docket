import type { PlanningDocumentLink } from '@docket/shared';
import type { Db } from '../db/client.js';

export type OpenQuestionLink = { itemId: string; questionId: string };

/** DKT-487 seam: DKT-492 supplies the pinned or latest planning documents. */
export function planningDocumentLinks(
  _db: Db,
  _questions: readonly OpenQuestionLink[],
): ReadonlyMap<string, readonly PlanningDocumentLink[]> {
  return new Map();
}
