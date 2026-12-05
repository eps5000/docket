import type { InverseOp, WriteContext } from '../write.js';

/** Temporary single writer for the existing event-driven status paths.
 * Keep each caller's event, inverse and transaction unchanged. DKT-265 removes
 * the engine-owned callers and this bridge at the final cutover. Manual owner
 * overrides and agent cancellation remain available through the same path. */
export function legacyStatusWrite(
  w: WriteContext,
  id: string,
  to: string,
  otherFields: Record<string, unknown> = {},
): InverseOp {
  return w.update('items', id, { status: to, ...otherFields });
}
