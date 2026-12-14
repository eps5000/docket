import { describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { startDomain } from '../us1-helpers.js';

/** A quiet child run makes every item detail in its project route through producer presence. */
describe('DKT-582 producer event read cost', () => {
  it.each([
    ['standalone ticket', 'RCP-1'],
    ['epic', 'RCP-2'],
  ])('uses the bounded producer-event index when opening a %s', async (_kind, id) => {
    const d = startDomain({ seed: false });
    try {
      insertProject(d.server.runtime.db);
      insertItem(d.server.runtime.db, { id: 'RCP-1' });
      insertItem(d.server.runtime.db, { id: 'RCP-2', status: 'progress' });
      insertItem(d.server.runtime.db, { id: 'RCP-3', status: 'progress' });
      d.sql
        .prepare(
          "UPDATE items SET type='Epic', producer='dkt_582_producer', producer_at='2026-11-01T00:00:00.000Z' WHERE id='RCP-2'",
        )
        .run();
      d.sql.prepare("UPDATE items SET epic_id='RCP-2' WHERE id='RCP-3'").run();
      const at = '2026-11-01T00:00:00.000Z';
      d.sql
        .prepare(
          "INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_dkt582','RCP-3','codex',1,'failed',?,'report',?,?)",
        )
        .run(at, at, at);
      d.sql
        .prepare(
          "INSERT INTO events (at,actor_kind,label,project_key,item_id,type,summary,mutation_id) VALUES (?,'agent','DKT-582-Producer','RCP','RCP-2','note.added','Producer seen','mut_dkt582')",
        )
        .run(at);

      const original = d.sql.prepare.bind(d.sql);
      let producerQuery: string | undefined;
      d.sql.prepare = ((query: string) => {
        if (query.includes('GROUP BY normalized_name')) producerQuery = query;
        return original(query);
      }) as typeof d.sql.prepare;
      try {
        expect(d.services.views.itemDetail(d.read(), { id }).item.id).toBe(id);
      } finally {
        d.sql.prepare = original;
      }
      expect(producerQuery).toBeDefined();
      const plan = original(`EXPLAIN QUERY PLAN ${producerQuery}`).all('RCP') as {
        detail: string;
      }[];
      expect(plan.some((row) => row.detail.includes('events_producer_last_seen'))).toBe(true);
      expect(plan.some((row) => row.detail.includes('USE TEMP B-TREE FOR GROUP BY'))).toBe(false);
    } finally {
      await d.cleanup();
    }
  });
});
