import { describe, expect, it, vi } from 'vitest';
import { quietLeadsOf } from '../../src/domain/quiet-lead.js';
import { startDomain } from '../us1-helpers.js';

describe('DKT-393 quiet lead event lookup', () => {
  it('queries run write times once per database revision for the same run set', async () => {
    const d = startDomain();
    try {
      const runId = d.write(d.agent('codex'), (w, s) =>
        s.runs.claim(w, { id: 'RCP-17', agent_label: 'perf-worker' }),
      ).run_id;
      const prepare = vi.spyOn(d.sql, 'prepare');
      const read = () =>
        quietLeadsOf(d.server.runtime.db, [runId], d.clock.now().toISOString(), 60_000);
      read();
      read();
      const eventScans = () =>
        prepare.mock.calls.filter(([sql]) =>
          String(sql).includes('SELECT run_id, max(at) AS at FROM events'),
        ).length;
      expect(eventScans()).toBe(1);

      d.write(d.agent('codex', { run_id: runId }), (w) =>
        w.event({ type: 'note.added', item_id: 'RCP-17', project_key: 'RCP', summary: 'Progress' }),
      );
      read();
      expect(eventScans()).toBe(2);
    } finally {
      await d.cleanup();
    }
  });
});
