import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as engine from '../../src/domain/workflow/engine.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { definitionFor } from '../../src/domain/workflow/definition-for.js';
import {
  planningApprovalFacts,
  planningOwnerWaits,
  primePlanningApprovalPage,
  usesLegacyPlanningBridge,
} from '../../src/domain/workflow/planning-approval.js';
import { stateSeqs } from '../../src/domain/workflow/token.js';
import { BlockIndex } from '../../src/domain/model.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { seedFreshGithubSource } from './fresh-github-source.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ stress: true });
});
afterEach(() => h.close());

describe('DKT-247 workflow state reads', () => {
  it('does not write while serving item, context, search or digest reads', async () => {
    const db = h.server.runtime.db.sqlite;
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    for (const [name, args] of [
      ['get_item', { id: 'STR-1' }],
      ['get_context', { id: 'STR-1', budget: 'small' }],
      ['search_items', { project: 'STR', limit: 50 }],
      ['get_digest', { project: 'STR' }],
    ] as const)
      expectOk(await h.call(name, args));
    expect(changes()).toBe(before);
  });

  it('batches approval facts for 25 and 50 epic rows in a fixed five queries', () => {
    const db = h.server.runtime.db;
    const sql = db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    const insertEpic = sql.prepare(
      `INSERT INTO items (id, project_key, type, title, description_md, outcome_md,
        status, priority, imported, version, created_at, updated_at)
       VALUES (?, 'STR', 'Epic', 'Approval page fixture', '', '', 'planning', 2, 0, 1, ?, ?)`,
    );
    const insertApproval = sql.prepare(
      `INSERT INTO planning_approvals (id, epic_id, kind, documents_json, created_at, updated_at)
       VALUES (?, ?, 'outcomes', '[]', ?, ?)`,
    );
    const ids = Array.from({ length: 50 }, (_, n) => `STR-${1000 + n}`);
    sql.transaction(() => {
      for (const [n, id] of ids.entries()) {
        insertEpic.run(id, now, now);
        insertApproval.run(`pap_page_${n}`, id, now, now);
      }
    })();
    const original = sql.prepare.bind(sql);
    const measured = (subset: string[]) => {
      let queries = 0;
      const plans: string[] = [];
      const explained = new Set<string>();
      const proxySql = new Proxy(sql, {
        get(target, property) {
          if (property !== 'prepare') return Reflect.get(target, property);
          return (query: string) =>
            new Proxy(original(query), {
              get(statement, action) {
                if (action === 'get' || action === 'all')
                  return (...args: unknown[]) => {
                    queries++;
                    if (!explained.has(query)) {
                      explained.add(query);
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
      const pageDb = { ...db, sqlite: proxySql };
      primePlanningApprovalPage(pageDb, subset);
      for (const id of subset) {
        expect(planningApprovalFacts(pageDb, id).has_rows).toBe(true);
        expect(planningOwnerWaits(pageDb, id)).toBe(0);
        expect(usesLegacyPlanningBridge(pageDb, id)).toBe(false);
      }
      return { queries, plans };
    };
    const half = measured(ids.slice(0, 25));
    const full = measured(ids);
    expect(half.queries).toBe(5);
    expect(full.queries).toBe(5);
    expect(full.plans.some((detail) => detail.includes('planning_approvals_latest_kind'))).toBe(
      true,
    );
    expect(
      full.plans.some((detail) => detail.includes('planning_approvals_latest_approved_set')),
    ).toBe(true);
    expect(full.plans.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual(
      [],
    );
  });
  it('uses a bounded number of fact reads for a realistic 50-ticket page', async () => {
    const db = h.server.runtime.db;
    const sql = db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    seedFreshGithubSource(h.server.runtime.db, now, 'realistic/repo');
    sql
      .prepare(
        `INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at)
         VALUES ('STR', 'realistic/repo', 'off', ?, ?)
         ON CONFLICT(project_key) DO UPDATE SET github_repo = excluded.github_repo`,
      )
      .run(now, now);
    const page = expectOk(await h.call('search_items', { project: 'STR', limit: 50 })).structured
      .items as { id: string }[];
    const ids = page.map((item) => item.id);
    const blockers = sql
      .prepare(
        "SELECT id FROM items WHERE project_key = 'STR' AND type NOT IN ('Epic', 'Release') AND id NOT IN (SELECT value FROM json_each(?)) LIMIT 50",
      )
      .all(JSON.stringify(ids)) as { id: string }[];
    expect(blockers).toHaveLength(50);
    sql.transaction(() => {
      for (const [index, id] of ids.entries()) {
        sql
          .prepare(
            "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES (?, ?, 'test', 1, ?, ?, 'report', ?, ?)",
          )
          .run(`realistic-run-${index}`, id, index % 11 === 0 ? 'open' : 'finished', now, now, now);
        if (index % 3 === 0)
          sql
            .prepare(
              "INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, 'Decision?', 'test', ?, ?)",
            )
            .run(`realistic-question-${index}`, id, now, now);
        if (index % 2 === 0)
          sql
            .prepare(
              "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, added_by, created_at, updated_at) VALUES (?, ?, 0, 'Build proof', 'pass', ?, 'test', ?, ?)",
            )
            .run(`realistic-check-${index}`, id, index % 4 === 0 ? 'Verified' : null, now, now);
        if (index % 3 === 1) {
          const blockerId = blockers[index]!.id;
          const rule = index % 9 === 1 ? 'merged' : index % 9 === 4 ? 'verified' : null;
          if (rule) sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(blockerId);
          sql
            .prepare(
              "INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, created_at, updated_at) VALUES (?, ?, ?, 'blocks', ?, 'test', ?, ?)",
            )
            .run(`realistic-link-${index}`, blockerId, id, rule, now, now);
          if (rule === 'merged') {
            const [itemA, itemB] = [blockerId, id].sort();
            sql
              .prepare(
                `INSERT INTO part_overlaps (id, project_key, item_a, item_b, claimed_first, parts,
                   state, link_id, evidence, raised_at, decided_by, decided_at,
                   created_at, updated_at, version)
                 VALUES (?, 'STR', ?, ?, ?, '["file:shared.ts"]', 'sequenced', ?,
                   '{}', ?, 'docket', ?, ?, ?, 1)`,
              )
              .run(
                `realistic-overlap-${index}`,
                itemA,
                itemB,
                blockerId,
                `realistic-link-${index}`,
                now,
                now,
                now,
                now,
              );
            const prId = `realistic/repo#${100 + index}`;
            sql
              .prepare(
                `INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci,
                   merged_sha, base_branch, default_branch, merged_at, opened_at,
                   remote_updated_at, created_at, updated_at)
                 VALUES (?, 'realistic/repo', ?, 'Blocker PR', 'blocker', 'merged', 'passed',
                   ?, 'main', 'main', ?, ?, ?, ?, ?)`,
              )
              .run(prId, 100 + index, String(index).padStart(40, 'a'), now, now, now, now, now);
            sql
              .prepare(
                `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
                 VALUES (?, ?, ?, 'primary', ?, ?)`,
              )
              .run(`realistic-blocker-pr-${index}`, prId, blockerId, now, now);
          }
        }
        if (index % 4 !== 3) {
          const prId = `realistic/repo#${index + 1}`;
          sql
            .prepare(
              "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'realistic/repo', ?, 'Fixture', 'fixture', 'merged', 'passed', ?, ?, ?, ?)",
            )
            .run(prId, index + 1, now, now, now, now);
          sql
            .prepare(
              "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
            )
            .run(`realistic-pr-link-${index}`, prId, id, now, now);
        }
        if (index % 5 === 0) {
          const reviewId = `realistic-review-${index}`;
          const packetId = `realistic-packet-${index}`;
          sql
            .prepare(
              "INSERT INTO hr_items (id, item_id, position, text, added_by, created_at, updated_at) VALUES (?, ?, 1, 'Owner review', 'test', ?, ?)",
            )
            .run(reviewId, id, now, now);
          sql
            .prepare(
              "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES (?, ?, 1, ?, 'test', 'decided', ?, ?)",
            )
            .run(packetId, id, `realistic-hash-${index}`, now, now);
          sql
            .prepare(
              "INSERT INTO review_decisions (id, packet_id, hr_item_id, kind, decided_at, created_at, updated_at) VALUES (?, ?, ?, 'approve', ?, ?, ?)",
            )
            .run(`realistic-decision-${index}`, packetId, reviewId, now, now, now);
        }
      }
    })();
    const definition = definitionFor(db, 'STR');
    const measured = (subset: string[]) => {
      let queries = 0;
      const original = sql.prepare.bind(sql);
      const plans: string[] = [];
      const explained = new Set<string>();
      const spy = vi.spyOn(sql, 'prepare').mockImplementation((query: string) => {
        const statement = original(query);
        return new Proxy(statement, {
          get(target, property) {
            if (property !== 'get' && property !== 'all') return Reflect.get(target, property);
            return (...args: unknown[]) => {
              queries++;
              if (
                !explained.has(query) &&
                (query.includes('workflow_event_summary') ||
                  query.includes('FROM links l INDEXED BY links_to') ||
                  query.includes('FROM scope_results') ||
                  query.includes('FROM project_workflows WHERE project_key'))
              ) {
                explained.add(query);
                plans.push(
                  ...(
                    original(`EXPLAIN QUERY PLAN ${query}`).all(...args) as {
                      detail: string;
                    }[]
                  ).map((row) => row.detail),
                );
              }
              return Reflect.apply(target[property], target, args);
            };
          },
        }) as typeof statement;
      });
      try {
        const snapshots = pageTicketFacts(db, subset, true, undefined, now);
        const tokenSeqs = stateSeqs(db, subset);
        const ownerCache = new Map<string, ReturnType<typeof engine.evaluate>['next_owner']>();
        for (const id of subset) {
          if (process.env.DOCKET_READ_COUNT_FAULT === '1')
            db.sqlite.prepare('SELECT id FROM items WHERE id = ?').get(id);
          engine.evaluate(db, id, now, {
            config: h.server.runtime.config,
            snapshot: snapshots.get(id),
            token_seq: tokenSeqs.get(id),
            definition,
            owner_cache: ownerCache,
          });
        }
        return { queries, snapshots, plans };
      } finally {
        spy.mockRestore();
      }
    };
    const half = measured(ids.slice(0, 25));
    const full = measured(ids);
    expect(full.snapshots.size).toBe(50);
    expect(half.queries).toBe(full.queries);
    expect(full.queries).toBeLessThanOrEqual(25);
    // The cached blocker index must not read PR evidence once per overlap.
    let indexQueries = 0;
    const indexOriginal = sql.prepare.bind(sql);
    const indexSpy = vi.spyOn(sql, 'prepare').mockImplementation((query: string) => {
      const statement = indexOriginal(query);
      return new Proxy(statement, {
        get(target, property) {
          if (property !== 'get' && property !== 'all') return Reflect.get(target, property);
          return (...args: unknown[]) => {
            indexQueries++;
            return Reflect.apply(target[property], target, args);
          };
        },
      }) as typeof statement;
    });
    let indexHalf: number;
    let indexFull: number;
    try {
      const index = new BlockIndex(db, undefined, now);
      for (const id of ids.slice(0, 25)) index.state(id, now);
      indexHalf = indexQueries;
      for (const id of ids.slice(25)) index.state(id, now);
      indexFull = indexQueries;
    } finally {
      indexSpy.mockRestore();
    }
    expect(indexFull - indexHalf).toBeLessThanOrEqual(1);
    expect(full.plans.length).toBeGreaterThan(0);
    expect(full.plans.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual(
      [],
    );
    expect(full.plans.some((detail) => detail.includes('agent_checks_item'))).toBe(true);
    expect(full.plans.some((detail) => detail.includes('hr_items_item'))).toBe(true);
    expect(full.plans.some((detail) => detail.includes('scope_results_item_seq'))).toBe(true);
    expect(full.plans.some((detail) => detail.includes('project_workflows_project_version'))).toBe(
      true,
    );
    if (process.env.DOCKET_READ_COST === '1')
      console.info(
        `STR realistic page fact reads: 25 rows ${half.queries}; 50 rows ${full.queries}`,
      );
    for (const id of ids)
      expect(
        engine.evaluate(db, id, now, {
          config: h.server.runtime.config,
          snapshot: full.snapshots.get(id),
          token_seq: stateSeqs(db, [id]).get(id),
          definition,
        }),
      ).toEqual(engine.evaluate(db, id, now, { config: h.server.runtime.config }));
    if (process.env.DOCKET_READ_COST === '1') {
      const median = (samples: number[]) =>
        samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
      const baseline: number[] = [];
      const workflow: number[] = [];
      const state = engine.evaluate(db, ids[0]!, now, { config: h.server.runtime.config });
      for (let n = 0; n < 7; n++) {
        const stub = vi.spyOn(engine, 'evaluate').mockReturnValue(state);
        let start = performance.now();
        expectOk(await h.call('search_items', { project: 'STR', limit: 50 }));
        baseline.push(performance.now() - start);
        stub.mockRestore();
        start = performance.now();
        expectOk(await h.call('search_items', { project: 'STR', limit: 50 }));
        workflow.push(performance.now() - start);
      }
      console.info(
        `STR realistic 50-row search: baseline ${median(baseline).toFixed(1)} ms; workflow ${median(workflow).toFixed(1)} ms`,
      );
      const itemBaseline: number[] = [];
      const itemWorkflow: number[] = [];
      const itemState = engine.evaluate(db, 'STR-300', now, { config: h.server.runtime.config });
      for (let n = 0; n < 7; n++) {
        const stub = vi.spyOn(engine, 'evaluate').mockReturnValue(itemState);
        let start = performance.now();
        expectOk(await h.call('get_item', { id: 'STR-300', view: 'full' }));
        itemBaseline.push(performance.now() - start);
        stub.mockRestore();
        start = performance.now();
        expectOk(await h.call('get_item', { id: 'STR-300', view: 'full' }));
        itemWorkflow.push(performance.now() - start);
      }
      console.info(
        `STR-300 full item: baseline ${median(itemBaseline).toFixed(1)} ms; workflow ${median(itemWorkflow).toFixed(1)} ms`,
      );
      const latencies: number[] = [];
      const cpuStart = process.cpuUsage();
      const wallStart = performance.now();
      for (let tick = 0; tick < 20; tick++) {
        await Promise.all(
          Array.from({ length: 4 }, async () => {
            const start = performance.now();
            expectOk(await h.call('search_items', { project: 'STR', limit: 50 }));
            latencies.push(performance.now() - start);
          }),
        );
        const remaining = wallStart + (tick + 1) * 75 - performance.now();
        if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      }
      const wallMs = performance.now() - wallStart;
      const cpu = process.cpuUsage(cpuStart);
      const sorted = latencies.sort((a, b) => a - b);
      console.info(
        `STR realistic paced 4x50/75ms: p50 ${sorted[39]!.toFixed(1)} ms, p95 ${sorted[75]!.toFixed(1)} ms, CPU ${(((cpu.user + cpu.system) / 1000 / wallMs) * 100).toFixed(0)}%`,
      );
    }
  });
  it('matches full facts and state for every eligible STR ticket', () => {
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    const ids = (
      db.sqlite
        .prepare(
          "SELECT id FROM items WHERE project_key = 'STR' AND type NOT IN ('Epic', 'Release')",
        )
        .all() as { id: string }[]
    ).map((row) => row.id);
    const originalPrepare = db.sqlite.prepare.bind(db.sqlite);
    const plans: string[] = [];
    const spy = vi.spyOn(db.sqlite, 'prepare').mockImplementation((query: string) => {
      const statement = originalPrepare(query);
      if (!query.includes('workflow_event_summary')) return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (property !== 'all') return Reflect.get(target, property);
          return (...args: unknown[]) => {
            const explain = originalPrepare(`EXPLAIN QUERY PLAN ${query}`);
            plans.push(
              ...(Reflect.apply(explain.all, explain, args) as { detail: string }[]).map(
                (row) => row.detail,
              ),
            );
            return Reflect.apply(target.all, target, args);
          };
        },
      }) as typeof statement;
    });
    let snapshots: ReturnType<typeof pageTicketFacts>;
    try {
      snapshots = pageTicketFacts(db, ids);
    } finally {
      spy.mockRestore();
    }
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual([]);
    const definition = definitionFor(db, 'STR');
    expect(snapshots.size).toBeGreaterThan(200);
    for (const [id, snapshot] of snapshots) {
      expect(snapshot.facts).toEqual(
        computeFacts(db, id, now, { config: h.server.runtime.config }),
      );
      expect(
        engine.evaluate(db, id, now, { config: h.server.runtime.config, snapshot, definition }),
      ).toEqual(engine.evaluate(db, id, now, { config: h.server.runtime.config }));
    }
  });
  it('reuses one epic owner evaluation for tickets sharing that epic', () => {
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    const epic = db.sqlite
      .prepare(
        "SELECT epic_id FROM items WHERE project_key = 'STR' AND epic_id IS NOT NULL GROUP BY epic_id HAVING count(*) >= 2 LIMIT 1",
      )
      .get() as { epic_id: string };
    const ids = (
      db.sqlite
        .prepare(
          "SELECT id FROM items WHERE epic_id = ? AND type NOT IN ('Epic', 'Release') LIMIT 2",
        )
        .all(epic.epic_id) as { id: string }[]
    ).map((row) => row.id);
    db.sqlite
      .prepare(
        `INSERT INTO planning_approvals
       (id, epic_id, kind, documents_json, created_at, updated_at)
       VALUES ('pap_page_memo', ?, 'outcomes', '[]', ?, ?)`,
      )
      .run(epic.epic_id, now, now);
    const snapshots = pageTicketFacts(db, ids);
    const shaped = ids.map((id) => {
      const original = snapshots.get(id)!;
      return {
        ...original,
        item: { ...original.item, status: 'planning' as const },
        facts: {
          ...original.facts,
          item_canceled: false,
          item_done: false,
          lead_active: false,
          run_parked: false,
          owner_question_open: false,
          blocker_open: false,
          pr_open: false,
          pr_merged: false,
          reached_review_env: false,
          epic_build_open: false,
          added_mid_flight: false,
          ticket_shaped: true,
        },
      };
    });
    const ownerCache = new Map<string, ReturnType<typeof engine.evaluate>['next_owner']>();
    const definition = definitionFor(db, 'STR');
    const tokenSeqs = stateSeqs(db, ids);
    const prepare = vi.spyOn(db.sqlite, 'prepare');
    try {
      const first = engine.evaluate(db, ids[0]!, now, {
        config: h.server.runtime.config,
        snapshot: shaped[0],
        definition,
        owner_cache: ownerCache,
        token_seq: tokenSeqs.get(ids[0]!),
      });
      expect(first.substatus).toBe('shaped');
      expect(ownerCache.has(epic.epic_id)).toBe(true);
      const readsAfterFirst = prepare.mock.calls.length;
      const second = engine.evaluate(db, ids[1]!, now, {
        config: h.server.runtime.config,
        snapshot: shaped[1],
        definition,
        owner_cache: ownerCache,
        token_seq: tokenSeqs.get(ids[1]!),
      });
      expect(second.substatus).toBe('shaped');
      expect(prepare.mock.calls.length).toBe(readsAfterFirst);
    } finally {
      prepare.mockRestore();
    }
  });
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
    expect(item.workflow_state).toMatchObject({
      definition: { id: 'docket-default', version: 23 },
    });
    expect(context.workflow_state).toMatchObject({
      definition: { id: 'docket-default', version: 23 },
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
      // Cross-project owner Planning candidates need state evaluation to decide
      // whether they are owner rows. No handled or invisible item earns one.
      const stateIds = new Set(section.rows.map((row) => row.id));
      const ownerIds = new Set(
        (digest.owner as { rows: { item_id: string | null }[] }).rows
          .map((row) => row.item_id)
          .filter((id): id is string => id !== null),
      );
      const evaluated = spy.mock.calls.map((call) => call[1]);
      const extra = evaluated.filter((id) => !stateIds.has(id));
      expect(extra.every((id) => ownerIds.has(id))).toBe(true);
      expect(new Set(evaluated).size).toBe(evaluated.length);
      expect(evaluated.length).toBe(section.rows.length + extra.length);
    } finally {
      spy.mockRestore();
    }
  });

  it('never writes during item reads', async () => {
    const sql = h.server.runtime.db.sqlite;
    const before = (sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    expectOk(await h.call('get_item', { id: 'RCP-1' }));
    expectOk(await h.call('get_context', { id: 'RCP-1' }));
    expectOk(await h.call('search_items', { project: 'RCP', limit: 50 }));
    expectOk(await h.call('get_digest', { project: 'RCP' }));
    const after = (sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    expect(after).toBe(before);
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
    const historyWalks: string[] = [];
    const evaluateSpy = vi
      .spyOn(engine, 'evaluate')
      .mockImplementation((workflowDb, id, at, opts) => {
        const prepareSpy = vi.spyOn(db, 'prepare').mockImplementation((query: string) => {
          const statement = originalPrepare(query);
          if (
            /SELECT (?:min|max)\(e\.(?:at|seq)\).*FROM events e/i.test(query) &&
            !query.includes('e.item_id = i.id')
          )
            historyWalks.push(query);
          if (/WHERE e\.item_id = \? AND[\s\S]*question\.withdrawn/i.test(query))
            historyWalks.push(query);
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
          if (process.env.DOCKET_HISTORY_WALK_FAULT === '1')
            db.prepare('SELECT max(e.at) FROM events e WHERE e.item_id = ?').get(id);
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
    expect(historyWalks).toEqual([]);
    if (process.env.DOCKET_ENGINE_PLAN === '1')
      for (const detail of [...new Set(details)]) console.info(`capped read EXPLAIN: ${detail}`);
    expect(details.filter((detail) => /\bSCAN (?:items|events|i|e)\b/i.test(detail))).toEqual([]);
  });
});
