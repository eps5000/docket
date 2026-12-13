import { expect, it, vi } from 'vitest';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { WaitReader } from '../../src/domain/wait.js';
import { createTestServer } from './harness.js';

it('primes latest Work activity with bounded indexed seeks and unchanged answers', async () => {
  const server = createTestServer();
  try {
    loadSampleSeed(server.runtime.db, {
      now: server.clock.now(),
      docsDir: server.runtime.config.paths.docs,
    });
    const db = server.runtime.db;
    const ids = (
      db.sqlite.prepare('SELECT id FROM items ORDER BY id LIMIT 3').all() as { id: string }[]
    ).map((row) => row.id);
    const now = server.clock.now().toISOString();
    const expected = ids.map((id) => new WaitReader(db, now).lastActivity(id));

    const spy = vi.spyOn(db.sqlite, 'prepare');
    const reader = new WaitReader(db, now);
    reader.primeWorkFacts(ids);
    const activitySql = spy.mock.calls
      .map(([query]) => String(query))
      .find((query) => query.includes('FROM events') && query.includes('json_each(?)'));
    spy.mockRestore();
    expect(ids.map((id) => reader.lastActivity(id))).toEqual(expected);
    expect(activitySql, 'the primed activity query').toBeDefined();

    // A grouped scan grows with every historical event. The query planner
    // must instead seek the latest matching event for each requested item.
    const plan = db.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${activitySql!}`)
      .all(JSON.stringify(ids), JSON.stringify(ids)) as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('CORRELATED SCALAR SUBQUERY'))).toBe(true);
    expect(plan.some((row) => row.detail.includes('events_item_at'))).toBe(true);
  } finally {
    await server.cleanup();
  }
});
