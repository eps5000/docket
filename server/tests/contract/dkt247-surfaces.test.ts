import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { pageWorkflowStates } from '../../src/domain/workflow/page-states.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ stress: true });
});
afterEach(() => h.close());

const read = () => readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock());

describe('DKT-247 owner surfaces', () => {
  it('keeps realistic Work page workflow reads fixed and indexed as rows grow', () => {
    const db = h.server.runtime.db;
    const sql = db.sqlite;
    const ids = (
      sql
        .prepare(
          "SELECT id FROM items WHERE project_key = 'STR' AND type NOT IN ('Epic', 'Release') ORDER BY id LIMIT 50",
        )
        .all() as { id: string }[]
    ).map((row) => row.id);
    expect(ids).toHaveLength(50);
    const original = sql.prepare.bind(sql);
    const measured = (chosen: string[]) => {
      let queries = 0;
      const plans: string[] = [];
      const seen = new Set<string>();
      const proxySql = new Proxy(sql, {
        get(target, property) {
          if (property !== 'prepare') return Reflect.get(target, property);
          return (query: string) =>
            new Proxy(original(query), {
              get(statement, action) {
                if (action === 'get' || action === 'all')
                  return (...args: unknown[]) => {
                    queries++;
                    if (/^\s*(SELECT|WITH)/i.test(query) && !seen.has(query)) {
                      seen.add(query);
                      plans.push(
                        ...(
                          original(`EXPLAIN QUERY PLAN ${query}`).all(...args) as {
                            detail: string;
                          }[]
                        ).map((row) => row.detail),
                      );
                    }
                    return Reflect.apply(statement[action], statement, args);
                  };
                return Reflect.get(statement, action);
              },
            });
        },
      });
      const states = pageWorkflowStates(
        { ...db, sqlite: proxySql },
        chosen,
        h.server.runtime.clock().toISOString(),
        h.server.runtime.config,
      );
      return { queries, plans, states };
    };
    const half = measured(ids.slice(0, 25));
    const full = measured(ids);
    expect(full.states.size).toBe(50);
    expect(full.queries).toBeLessThanOrEqual(half.queries + 2);
    expect(full.plans.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual(
      [],
    );
    if (process.env.DOCKET_READ_COST === '1') {
      console.info(
        `DKT-263 Work workflow page: 25 rows ${half.queries} queries; 50 rows ${full.queries} queries`,
      );
      for (const detail of full.plans.filter((line) => /\b(items|events)\b/i.test(line)))
        console.info(`DKT-263 EXPLAIN: ${detail}`);
    }
  });

  it('supplies the engine state in batched Work rows', () => {
    const work = h.server.runtime.services.views.work(read(), { scope: 'STR', layout: 'list' });
    const row = work.items.find((item) => item.id === 'STR-300');
    expect(row?.workflow_state?.substatus).toBeTruthy();
    expect(row?.workflow_state?.next_owner).toBeDefined();
    expect(row?.workflow_state?.next_action).toBeDefined();
  });

  it('supplies the engine state beside routed Needs You actions and handled rows', () => {
    const needs = h.server.runtime.services.views.needsYou(read(), { scope: 'all' });
    const routed = [...(needs.owner_actions ?? []), ...(needs.handled_by_others ?? [])].filter(
      (row) => row.item_id,
    );
    expect(routed.length).toBeGreaterThan(0);
    expect(routed.every((row) => row.workflow_state?.substatus)).toBe(true);
  });

  it('returns an epic planning set with its pinned document versions', () => {
    const sql = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    sql
      .prepare(
        `INSERT INTO planning_approvals
         (id, epic_id, kind, documents_json, created_at, updated_at)
         VALUES ('pap_surface', 'RCP-1', 'set', ?, ?, ?)`,
      )
      .run(
        JSON.stringify([
          { name: 'spec.md', document_version_id: 'dv_spec1' },
          { name: 'plan.md', document_version_id: 'dv_plan2' },
        ]),
        now,
        now,
      );
    const detail = h.server.runtime.services.views.itemDetail(read(), { id: 'RCP-1' });
    expect(detail.planning_set?.documents).toEqual([
      { name: 'spec.md', document_version_id: 'dv_spec1' },
      { name: 'plan.md', document_version_id: 'dv_plan2' },
    ]);
  });

  it('routes a planning epic by the engine next owner and action', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Planning route fixture',
          status: 'planning',
          outcome_md: 'Plan the fixture.',
        }),
      ).structured.item as { id: string }
    ).id;
    const needs = h.server.runtime.services.views.needsYou(read(), { scope: 'RCP' });
    const row = [...(needs.owner_actions ?? []), ...(needs.handled_by_others ?? [])].find(
      (item) => item.item_id === id,
    );
    expect(row).toBeDefined();
    const state = row!.workflow_state!;
    expect(state).toBeDefined();
    if (state.next_owner === 'owner') {
      expect(needs.owner_actions).toContainEqual(row);
      expect((row as { action_text: string }).action_text).toBe(state.next_action);
    } else {
      expect(needs.handled_by_others).toContainEqual(row);
      expect((row as { next_step: string }).next_step).toBe(state.next_action);
    }
  });
});
