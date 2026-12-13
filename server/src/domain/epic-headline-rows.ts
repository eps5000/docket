import type { EpicHeadline } from '@docket/shared';
import type { ReadContext } from './contracts.js';

/** DKT-487 seam: DKT-498 supplies the epic page's owner rows and counts. */
export function epicHeadlineRows(
  _context: ReadContext,
  _epicId: string,
): Pick<EpicHeadline, 'owner_rows' | 'counts'> | undefined {
  return undefined;
}
