import { describe, expect, it, vi } from 'vitest';
import { startSweeper } from '../../src/jobs/sweeper.js';
import { startDomain } from '../us1-helpers.js';

describe('DKT-393 recovery sweep responsiveness', () => {
  it('yields the event loop between lease and recovery flag phases', async () => {
    const d = startDomain();
    d.clock.advance(61 * 60_000); // Give the bounded lease phase a real expired candidate.
    let worker: ReturnType<typeof startSweeper> | undefined;
    try {
      let yielded = false;
      let seenAtRecovery: boolean | null = null;
      const original = d.server.runtime.services.runs.expireLeases.bind(
        d.server.runtime.services.runs,
      );
      vi.spyOn(d.server.runtime.services.runs, 'expireLeases').mockImplementation((w) => {
        queueMicrotask(() => {
          yielded = true;
        });
        return original(w);
      });
      const prepare = d.sql.prepare.bind(d.sql);
      vi.spyOn(d.sql, 'prepare').mockImplementation((sql) => {
        if (
          seenAtRecovery === null &&
          String(sql).includes("SELECT * FROM runs WHERE state = 'parked'")
        )
          seenAtRecovery = yielded;
        return prepare(sql);
      });
      worker = startSweeper(d.server.runtime, { sweepMs: 20, pingMs: 60_000 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(seenAtRecovery).toBe(true);
    } finally {
      await worker?.stop();
      vi.restoreAllMocks();
      await d.cleanup();
    }
  });
});
