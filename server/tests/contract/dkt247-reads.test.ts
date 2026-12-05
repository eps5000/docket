import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '../../src/domain/workflow/engine.js';
import { reconcileWorkflowShadowBatch } from '../../src/jobs/workflow-shadow.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ stress: true });
});
afterEach(() => h.close());

describe('DKT-247 workflow state reads', () => {
  it('includes one item workflow state in get_item and get_context', async () => {
    const spy = vi.spyOn(engine, 'evaluate');
    const item = expectOk(await h.call('get_item', { id: 'RCP-1' })).structured.item as Record<
      string,
      unknown
    >;
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    const context = expectOk(await h.call('get_context', { id: 'RCP-1' })).structured
      .context as Record<string, unknown>;
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(item.workflow_state).toMatchObject({ definition: { id: 'docket-default', version: 1 } });
    expect(context.workflow_state).toMatchObject({
      definition: { id: 'docket-default', version: 1 },
    });
  });

  it('evaluates at most one state for each of 50 returned search rows', async () => {
    const spy = vi.spyOn(engine, 'evaluate');
    try {
      const rows = expectOk(await h.call('search_items', { project: 'STR', limit: 50 })).structured
        .items as { workflow_state?: unknown }[];
      expect(rows).toHaveLength(50);
      expect(rows.every((row) => row.workflow_state !== undefined)).toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(50);
    } finally {
      spy.mockRestore();
    }
  });

  it('includes states only for the digest rows it returns', async () => {
    const spy = vi.spyOn(engine, 'evaluate');
    try {
      const digest = expectOk(await h.call('get_digest', { project: 'STR' })).structured as Record<
        string,
        unknown
      >;
      const section = digest.workflow_state as {
        total: number;
        rows: { id: string; state: unknown }[];
      };
      expect(section.rows.length).toBeGreaterThan(0);
      expect(section.rows.length).toBeLessThanOrEqual(50);
      expect(section.rows.every((row) => row.id && row.state)).toBe(true);
      expect(spy.mock.calls.length).toBe(section.rows.length);
    } finally {
      spy.mockRestore();
    }
  });

  it('never changes shadow diagnostics during item reads', async () => {
    const sql = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    sql
      .prepare(
        "INSERT INTO workflow_shadow_mismatches (item_id, project_key, field, legacy, engine, observed_at) VALUES ('RCP-1', 'RCP', 'planning_substatus', 'shaping', 'clarify', ?)",
      )
      .run(now);
    const before = (sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    expectOk(await h.call('get_item', { id: 'RCP-1' }));
    expectOk(await h.call('get_context', { id: 'RCP-1' }));
    expectOk(await h.call('search_items', { project: 'RCP', limit: 50 }));
    expectOk(await h.call('get_digest', { project: 'RCP' }));
    const after = (sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    expect(after).toBe(before);
    const batch = reconcileWorkflowShadowBatch(
      h.server.runtime.db,
      h.server.runtime.config,
      now,
      'RCP-0',
      1,
    );
    expect(batch.processed).toBe(1);
    expect(
      sql.prepare('SELECT 1 FROM workflow_shadow_mismatches WHERE item_id = ?').get('RCP-1'),
    ).toBeUndefined();
  });

  it('uses indexed workflow reads for event-rich epics and capped search and digest rows', async () => {
    const db = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    const insert = db.prepare(
      "INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id) VALUES (?, 'agent', 'STR', ?, 'note.added', 'History fixture', ?)",
    );
    db.transaction(() => {
      for (let n = 0; n < 300; n++) insert.run(now, n % 2 ? 'STR-3' : 'STR-10', `history_${n}`);
    })();
    const originalEvaluate = engine.evaluate;
    const originalPrepare = db.prepare.bind(db);
    const seen = new Set<string>();
    const details: string[] = [];
    const evaluateSpy = vi
      .spyOn(engine, 'evaluate')
      .mockImplementation((workflowDb, id, at, opts) => {
        const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation((query: string) => {
          const statement = originalPrepare(query);
          if (!/^\s*(SELECT|WITH)\b/i.test(query) || seen.has(query)) return statement;
          return new Proxy(statement, {
            get(target, property) {
              if (!['get', 'all', 'iterate'].includes(String(property)))
                return Reflect.get(target, property);
              return (...args: unknown[]) => {
                const explain = originalPrepare(`EXPLAIN QUERY PLAN ${query}`);
                details.push(
                  ...(Reflect.apply(explain.all, explain, args) as { detail: string }[]).map(
                    (row) => row.detail,
                  ),
                );
                seen.add(query);
                return Reflect.apply(
                  Reflect.get(target, property) as (...args: unknown[]) => unknown,
                  target,
                  args,
                );
              };
            },
          }) as typeof statement;
        });
        try {
          return originalEvaluate(workflowDb, id, at, opts);
        } finally {
          prepareSpy.mockRestore();
        }
      });
    try {
      engine.evaluate(h.server.runtime.db, 'STR-3', now, { config: h.server.runtime.config });
      const search = expectOk(await h.call('search_items', { project: 'STR', limit: 50 }))
        .structured.items as unknown[];
      const digest = expectOk(await h.call('get_digest', { project: 'STR' })).structured
        .workflow_state as { rows: unknown[] };
      expect(search).toHaveLength(50);
      expect(digest.rows.length).toBeLessThanOrEqual(50);
    } finally {
      evaluateSpy.mockRestore();
    }
    expect(details.length).toBeGreaterThan(0);
    if (process.env.DOCKET_ENGINE_PLAN === '1')
      for (const detail of [...new Set(details)]) console.info(`capped read EXPLAIN: ${detail}`);
    expect(details.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual([]);
  });
});
