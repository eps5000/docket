/** DKT-430 RED scaffold: event projection and batching are added after the tests fail. */
import type { WritePath } from './write.js';

export function flushDueWakes(_write: WritePath): number {
  return 0;
}
