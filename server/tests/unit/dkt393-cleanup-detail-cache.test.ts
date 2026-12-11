import { describe, expect, it, vi } from 'vitest';
import { cleanupDetail } from '../../src/domain/resource-cleanup.js';
import { startDomain } from '../us1-helpers.js';

describe('DKT-393 cleanup detail reuse', () => {
  it('parses unchanged sync detail once and refreshes when the payload changes', async () => {
    const d = startDomain();
    try {
      const now = d.clock.now().toISOString();
      const setDetail = (rows: Record<string, unknown>) =>
        d.sql
          .prepare(
            `INSERT INTO sync_sources (name, detail, created_at, updated_at)
           VALUES ('resource-cleanup', ?, ?, ?)
           ON CONFLICT(name) DO UPDATE SET detail = excluded.detail, updated_at = excluded.updated_at`,
          )
          .run(JSON.stringify({ rows, register_rows: {} }), now, now);
      setDetail({ first: { state: 'triage' } });
      const parse = vi.spyOn(JSON, 'parse');
      expect(cleanupDetail(d.server.runtime.db).rows).toHaveProperty('first');
      expect(cleanupDetail(d.server.runtime.db).rows).toHaveProperty('first');
      expect(parse).toHaveBeenCalledTimes(1);
      setDetail({ second: { state: 'clean' } });
      expect(cleanupDetail(d.server.runtime.db).rows).toHaveProperty('second');
      expect(parse).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      await d.cleanup();
    }
  });
});
