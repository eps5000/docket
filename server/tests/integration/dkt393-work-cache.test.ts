import { describe, expect, it, vi } from 'vitest';
import { startDomain } from '../us1-helpers.js';
import { parseSetCookies } from './harness.js';

describe('DKT-393 Work burst bounds', () => {
  it('builds an unchanged Work view once for repeated full responses', async () => {
    const d = startDomain();
    try {
      const unlocked = await d.server.request('/api/session/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: d.server.runtime.secrets.ownerKey() }),
      });
      const cookies = parseSetCookies(unlocked);
      const cookie = Object.entries(cookies)
        .map(([name, value]) => `${name}=${value.value}`)
        .join('; ');
      const work = vi.spyOn(d.server.runtime.services.views, 'work');
      const path = '/api/work?scope=all&layout=list';
      for (let n = 0; n < 2; n++) {
        const response = await d.server.request(path, { headers: { cookie } });
        expect(response.status).toBe(200);
        await response.json();
      }
      expect(work).toHaveBeenCalledTimes(1);
      d.sql.prepare("UPDATE items SET title = title || ' changed' WHERE id = 'RCP-17'").run();
      const changed = await d.server.request(path, { headers: { cookie } });
      expect(changed.status).toBe(200);
      await changed.json();
      expect(work).toHaveBeenCalledTimes(2);
    } finally {
      await d.cleanup();
    }
  });
});
