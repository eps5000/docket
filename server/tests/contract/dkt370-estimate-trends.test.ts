import { describe, expect, it } from 'vitest';
import { estimateTrendsResponse } from '@docket/shared';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { createTestServer } from '../integration/harness.js';
import { TestClock } from '../helpers.js';
import { ticketActuals } from '../../src/domain/ticket-actuals.js';

const now = new Date('2026-12-10T12:00:00.000Z');
const start = '2026-06-11T12:00:00.000Z'; // Exactly 26 weeks before now
const end = now.toISOString();

describe('DKT-370 estimates route', () => {
  it('serves a parsed, read-only response with project and all-project scopes', async () => {
    const s = createTestServer({ clock: new TestClock(now) });
    try {
      loadSampleSeed(s.runtime.db, { now, docsDir: s.runtime.config.paths.docs, stress: true });
      const priced = s.runtime.db.sqlite
        .prepare(
          "SELECT id FROM items WHERE project_key = 'STR' AND type IN ('Implementation','Bug') AND status = 'done' AND closed_at >= ? AND closed_at < ? LIMIT 1",
        )
        .get(start, end) as { id: string };
      s.runtime.db.sqlite
        .prepare('INSERT INTO settings (key,value,created_at,updated_at) VALUES (?,?,?,?)')
        .run('usage_source', '{"enabled":true,"coordinator_folders":[]}', end, end);
      s.runtime.db.sqlite
        .prepare(
          `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,
         fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
         VALUES (?,'STR',?,'ticket','claude-code',?,?,'c:/work','claude-sonnet-4-5',0,0,0,0,?,?)`,
        )
        .run('dkt370-priced', priced.id, 'dkt370-session', end, 1000, end);
      const before = (
        s.runtime.db.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }
      ).n;
      const path = `/api/reports/estimates?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
      const all = await s.request(path);
      expect(all.status).toBe(200);
      const body = estimateTrendsResponse.parse(await all.json());
      expect(body.ticket_rows.find((r) => r.id === priced.id)?.actuals).toEqual(
        ticketActuals(s.runtime.db, priced.id, end),
      );
      expect(body.ticket_rows.find((r) => r.id === priced.id)?.actuals.cost.usd).toBeGreaterThan(0);
      expect(body.projects.some((r) => r.project === 'all')).toBe(true);
      expect(body.verdicts.some((r) => r.project === 'all')).toBe(true);
      const one = await s.request(`${path}&project=STR`);
      expect(one.status).toBe(200);
      const scoped = estimateTrendsResponse.parse(await one.json());
      expect(scoped.projects.map((p) => p.project)).toEqual(['STR']);
      for (const ticket of scoped.ticket_rows.slice(0, 20))
        expect(ticket.actuals).toEqual(ticketActuals(s.runtime.db, ticket.id, end));
      const explicitAll = await s.request(`${path}&project=all`);
      expect(explicitAll.status).toBe(200);
      expect(
        estimateTrendsResponse
          .parse(await explicitAll.json())
          .projects.some((p) => p.project === 'all'),
      ).toBe(true);
      expect(
        (s.runtime.db.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n,
      ).toBe(before);
      const bad = await s.request(
        `/api/reports/estimates?start=${encodeURIComponent(end)}&end=${encodeURIComponent(start)}`,
      );
      expect(bad.status).toBe(400);
      const tooLong = await s.request(
        `/api/reports/estimates?start=2026-06-01T00%3A00%3A00.000Z&end=${encodeURIComponent(end)}`,
      );
      expect(tooLong.status).toBe(400);
      const future = await s.request(
        `/api/reports/estimates?start=${encodeURIComponent(start)}&end=2026-12-11T00%3A00%3A00.000Z`,
      );
      expect(future.status).toBe(400);
    } finally {
      await s.cleanup();
    }
  });

  it('keeps p95 under 300 ms over 26 weeks on DOCKET_SEED_STRESS=1', async () => {
    const s = createTestServer({ clock: new TestClock(now), env: { DOCKET_SEED_STRESS: '1' } });
    try {
      loadSampleSeed(s.runtime.db, { now, docsDir: s.runtime.config.paths.docs, stress: true });
      const path = `/api/reports/estimates?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
      const times: number[] = [];
      for (let n = 0; n < 20; n++) {
        const began = performance.now();
        const response = await s.request(path);
        expect(response.status).toBe(200);
        await response.text();
        times.push(performance.now() - began);
      }
      const p95 = times.sort((a, b) => a - b)[18]!;
      console.info(`DKT-370 stress seed (300 STR items, 26 weeks): p95 ${p95.toFixed(1)} ms`);
      expect(p95).toBeLessThan(300);
    } finally {
      await s.cleanup();
    }
  });
});
