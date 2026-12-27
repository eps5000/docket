import { registry } from '../tools/docket-sync/sources/usage-outside.mjs';
import assert from 'node:assert/strict';
const paired = [1, 2, 3].map((i) => 'runtime:00000000-0000-4000-8000-00000000000' + i);
const hostScope = {
  hostIds: ['local'],
  omittedHostIds: paired,
  omittedHostSelectors: paired.map((hostId, i) => ({ hostId, selector: '--environment box-' + i })),
};
const rows = Array.from({ length: 5001 }, (_, i) => {
  const path = 'C:/orchard/folder' + i;
  return {
    hostId: 'local',
    path,
    id: 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa::' + path,
    branch: null,
  };
});
for (const [size, totalCount, truncated, expected] of [
  [200, 619, true, true],
  [619, 619, false, false],
  [5000, 5000, false, false],
  [5001, 5001, false, true],
]) {
  const reply = {
    ok: true,
    result: { hostScope, totalCount, truncated, worktrees: rows.slice(0, size) },
  };
  const known = registry([rows[0].path], { reply });
  console.log({ size, totalCount, truncated, ambiguous: known.ambiguous });
  assert.equal(known.ambiguous, expected);
}
