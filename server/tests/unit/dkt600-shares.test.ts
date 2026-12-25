import { expect, it } from 'vitest';
import { NOTICE_ROLES } from '@docket/shared';
import { usageShares } from '../../src/domain/usage-shares.js';

const one = { fresh_input: 1, cached_input: 0, cache_write: 0, output: 0 };
const placed = (role: string, item_id: string | null = null) => ({
  ...one,
  role,
  item_id,
  ambiguous_tokens: 0,
  ambiguous_responses: 0,
});
it('breaks equal remainders ticket first even for a producer, then role, then outside', () => {
  expect(usageShares([placed('producer'), placed('producer', 'OV-1')], [one])).toEqual({
    state: 'ready',
    tokens: { ...one, fresh_input: 3 },
    rows: [
      { key: 'tickets', pct: 34 },
      { key: 'producer', pct: 33 },
      { key: 'outside', pct: 33 },
    ],
  });
});
it('serializes every role and four kinds identically across permutations and awards exactly 100 points', () => {
  const rows = NOTICE_ROLES.map((role, i) => ({ ...placed(role), cached_input: i, output: i + 1 }));
  const outside = [one, { ...one, cache_write: 19 }];
  const result = usageShares(rows, outside);
  if (result.state !== 'ready') throw Error('expected shares');
  expect(result.rows.map((r) => r.key)).toEqual(NOTICE_ROLES);
  expect(result.rows.reduce((n, r) => n + r.pct, 0)).toBe(100);
  for (let i = 0; i < rows.length; i++) {
    const shuffled = [...rows.slice(i), ...rows.slice(0, i)].reverse();
    expect(JSON.stringify(usageShares(shuffled, [...outside].reverse()))).toBe(
      JSON.stringify(result),
    );
  }
});
