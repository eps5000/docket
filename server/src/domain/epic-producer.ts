/**
 * An epic's recorded producer (DKT-60 FR-112, FR-113, FR-114; BUILD_SPEC §5.44;
 * guardrails.md G1): `update_item { id: <epic>, producer }` records the name,
 * the time and the caller's session fingerprint in `items.producer`,
 * `producer_at` and `producer_session`.
 *
 * DKT-63 (the slice-1 contract) adds this seam as a stub that answers
 * "not available yet"; DKT-68 owns this file and builds the rule here, with
 * the producer fallbacks and the claim check that read it.
 */
import { notAvailableYet } from './contracts.js';
import type { WriteContext } from './write.js';

export interface SetEpicProducerInput {
  id: string;
  /** An agent label; null clears it (the owner's `PATCH /api/items/:id` only). */
  producer: string | null;
}

/** `update_item` `producer`, and the owner's set or clear. Not available until DKT-68 lands. */
export function setEpicProducer(_w: WriteContext, _input: SetEpicProducerInput): void {
  notAvailableYet('update_item producer');
}
