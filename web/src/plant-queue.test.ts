import { expect, it } from 'vitest';

// Planted queue-only failure for the DKT-97 bisection proof. Never merged: it passes on the PR
// run and fails only on a Mergify queue draft, so the queue must dequeue it.
it('passes outside the merge queue (DKT-97 planted failure, never merged)', () => {
  expect(process.env.GITHUB_HEAD_REF ?? '').not.toMatch(/^mergify\/merge-queue\//);
});
