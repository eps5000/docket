import { describe, expect, it, vi } from 'vitest';
import { endedAt } from '../../src/domain/recovery-model.js';
import type { RunRow } from '../../src/domain/model.js';
import { startDomain } from '../us1-helpers.js';

describe('DKT-393 run end query bounds', () => {
  it('limits end-event reads to the items holding requested runs', async () => {
    const d = startDomain();
    try {
      const runId = d.write(d.agent('codex'), (w, s) =>
        s.runs.claim(w, { id: 'RCP-17', agent_label: 'perf-worker' }),
      ).run_id;
      d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(runId);
      const seq = d.write(d.agent('codex'), (w) =>
        w.event({
          type: 'run.ended',
          item_id: 'RCP-17',
          project_key: 'RCP',
          summary: 'Test run ended',
          data: { run_id: runId, end_reason: 'finished' },
        }),
      );
      const at = (d.sql.prepare('SELECT at FROM events WHERE seq = ?').get(seq) as { at: string })
        .at;
      const run = d.sql.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow;
      const prepare = vi.spyOn(d.sql, 'prepare');
      expect(endedAt(d.server.runtime.db, [run]).get(runId)).toBe(at);
      const eventQueries = prepare.mock.calls
        .map(([sql]) => String(sql))
        .filter((sql) => sql.includes("'run.ended'"));
      expect(eventQueries).toHaveLength(1);
      expect(eventQueries[0]).toMatch(/events INDEXED BY events_item_type_seq/);
      expect(eventQueries[0]).toMatch(/item_id IN/);
    } finally {
      await d.cleanup();
    }
  });
});
