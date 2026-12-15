import { afterEach, describe, expect, it } from 'vitest';
import { spawnIn } from '../spawn-in.js';

// DKT-729: a server integration shard failed after every test passed, on an uncaught
// `write EPIPE` from spawnIn's `child.stdin.end(...)`: the update script refused a plain
// folder and exited before its (empty) stdin was written. A child that exits without reading
// its stdin is the child's answer, which the test reads from its status and output.
describe('a child that exits before it reads its stdin', () => {
  const uncaught: unknown[] = [];
  const catchIt = (error: unknown) => uncaught.push(error);
  afterEach(() => {
    process.off('uncaughtException', catchIt);
  });

  it('answers with its status, and the closed pipe raises nothing', async () => {
    process.prependListener('uncaughtException', catchIt);
    // More than any pipe buffer holds, so the write is still under way when the child is gone.
    const stdin = 'x'.repeat(8 * 1024 * 1024);
    const r = await spawnIn(process.execPath, ['-e', 'process.exit(3)'], process.cwd(), {}, stdin);
    expect(r.status).toBe(3);
    expect(uncaught).toEqual([]);
  });
});
