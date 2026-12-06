import { expect, it } from 'vitest';
import { createTestDb } from '../helpers.js';

it('keeps promotion eligibility reads indexed', async () => {
  const db = createTestDb();
  try {
    const queries = [
      ['SELECT type FROM items WHERE id = ?', ['example'], /SEARCH items/i],
      [
        'SELECT * FROM packets WHERE item_id = ? ORDER BY round DESC LIMIT 1',
        ['example'],
        /SEARCH packets USING INDEX packets_item_round/i,
      ],
      [
        "SELECT 1 FROM review_decisions WHERE id = ? AND packet_id = ? AND kind = 'approve'",
        ['example', 'example'],
        /SEARCH review_decisions/i,
      ],
    ] as const;
    for (const [query, args, indexed] of queries) {
      const plan = db.db.sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...args) as {
        detail: string;
      }[];
      expect(plan.filter(({ detail }) => /\bSCAN (?:items|events)\b/i.test(detail))).toEqual([]);
      expect(plan.some(({ detail }) => indexed.test(detail))).toBe(true);
    }
  } finally {
    await db.cleanup();
  }
});
