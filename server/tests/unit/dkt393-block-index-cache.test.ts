import { describe, expect, it, vi } from 'vitest';
import { BlockIndex } from '../../src/domain/model.js';
import { startDomain } from '../us1-helpers.js';

describe('DKT-393 BlockIndex read cursor', () => {
  it('builds the global index once per database change and invalidates on direct writes', async () => {
    const d = startDomain();
    try {
      const prepare = vi.spyOn(d.sql, 'prepare');
      const first = new BlockIndex(d.server.runtime.db);
      const second = new BlockIndex(d.server.runtime.db);
      expect(second).toBe(first);
      const itemScans = () =>
        prepare.mock.calls.filter(([sql]) =>
          String(sql).includes('SELECT id, project_key, status, type FROM items'),
        ).length;
      expect(itemScans()).toBe(1);

      d.sql.prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-17'").run();
      const third = new BlockIndex(d.server.runtime.db);
      expect(third).not.toBe(first);
      expect(itemScans()).toBe(2);
    } finally {
      await d.cleanup();
    }
  });
});
