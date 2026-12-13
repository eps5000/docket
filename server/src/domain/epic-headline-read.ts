import type { EpicHeadline, EpicListHeadline } from '@docket/shared';
import type { ReadContext } from './contracts.js';

/** DKT-487 seam: DKT-490 supplies batched record reads and classification. */
export function epicHeadlines(
  _context: ReadContext,
  _epicIds: readonly string[],
): ReadonlyMap<string, EpicHeadline> {
  return new Map();
}

/** Work and Roadmap carry only the verdict, its word, the sentence and chain end. */
export function listHeadline(headline: EpicHeadline): EpicListHeadline {
  const { verdict, verdict_word, text, at_epic } = headline;
  return { verdict, verdict_word, text, ...(at_epic ? { at_epic } : {}) };
}

/** DKT-487 seam: DKT-490 supplies reasons for epic-page wait rows. */
export function epicWaitReasons(
  _context: ReadContext,
  _epicIds: readonly string[],
): ReadonlyMap<string, ReadonlyMap<string | null, string>> {
  return new Map();
}
