import { describe, expect, it, vi } from 'vitest';
import { heldResourceTriage } from '../../src/domain/held-resource-triage.js';
import { startDomain } from '../us1-helpers.js';

describe('DKT-393 held resource query bounds', () => {
  it('reads resource events once through the item/type index instead of scanning all events per hold', async () => {
    const d = startDomain();
    try {
      const run = d.write(d.agent('codex'), (w, s) =>
        s.runs.claim(w, { id: 'RCP-17', agent_label: 'perf-worker' }),
      ).run_id;
      const now = d.clock.now().toISOString();
      const heldAt = new Date(Date.parse(now) - 25 * 60 * 60_000).toISOString();
      d.sql.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-17'").run();
      d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run);
      for (const id of ['rrg_perf_1', 'rrg_perf_2']) {
        d.sql
          .prepare(
            `INSERT INTO resource_register
           (id, request_key, request_hash, kind, state, custody, item_id, run_id, host_id,
            identity_key, identity, receipt_boundary, lease_holder, lease_expires_at,
            hold_reason, created_at, updated_at)
           VALUES (?, ?, '', 'container', 'unknown', 'held', 'RCP-17', ?, 'local',
            ?, '{}', 'before_use', ?, ?, 'host state unknown', ?, ?)`,
          )
          .run(id, id, run, id, run, now, heldAt, heldAt);
        d.write(d.agent('codex'), (w) =>
          w.event({
            type: 'resource.register_changed',
            item_id: 'RCP-17',
            project_key: 'RCP',
            summary: `Resource ${id}: held`,
            data: { resource_id: id, action: 'host_unknown', state: 'unknown', custody: 'held' },
          }),
        );
      }
      d.sql
        .prepare(
          "UPDATE events SET at = ? WHERE type = 'resource.register_changed' AND item_id = 'RCP-17'",
        )
        .run(heldAt);
      const prepare = vi.spyOn(d.sql, 'prepare');
      const rows = heldResourceTriage(d.server.runtime.db, now);
      expect(rows).toHaveLength(2);
      const resourceEventQueries = prepare.mock.calls
        .map(([sql]) => String(sql))
        .filter((sql) => sql.includes('resource.register_changed'));
      expect(resourceEventQueries).toHaveLength(1);
      expect(resourceEventQueries[0]).toMatch(/events INDEXED BY events_item_type_seq/);
      expect(resourceEventQueries[0]).toMatch(/item_id = \?/);
    } finally {
      await d.cleanup();
    }
  });
});
