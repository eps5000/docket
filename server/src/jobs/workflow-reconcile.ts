import type { Runtime } from '../runtime.js';

export function reconcileWorkflowBatch(
  _runtime: Runtime,
  opts: { after: string; limit: number },
): {
  after: string;
  scanned: number;
  moved: { id: string; from: string; to: string }[];
} {
  return { after: opts.after, scanned: 0, moved: [] };
}
