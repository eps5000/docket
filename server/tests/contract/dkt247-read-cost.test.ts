/** Reproducible STR (300-item) read comparison for the T3 PR body.
 * Run with DOCKET_READ_COST=1 pnpm --filter server exec vitest run tests/contract/dkt247-read-cost.test.ts.
 * The baseline stubs only the new evaluate call, approximating the old read path.
 */
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import * as engine from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ stress: true });
});
afterEach(() => h.close());

const median = (samples: number[]) =>
  samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;

describe('DKT-247 STR read cost', () => {
  it.skipIf(process.env.DOCKET_READ_COST !== '1')(
    'compares prior read work to workflow evaluation',
    async () => {
      const state = engine.evaluate(
        h.server.runtime.db,
        'STR-1',
        h.server.runtime.clock().toISOString(),
        { config: h.server.runtime.config },
      );
      const cases = [
        ['get_item', { id: 'STR-1' }],
        ['get_context', { id: 'STR-1', budget: 'small' }],
        ['search_items', { project: 'STR', limit: 50 }],
        ['get_digest', { project: 'STR' }],
      ] as const;
      for (const [name, args] of cases) {
        const baseline: number[] = [];
        const workflow: number[] = [];
        for (let n = 0; n < 7; n++) {
          const stub = vi.spyOn(engine, 'evaluate').mockReturnValue(state);
          let start = performance.now();
          expectOk(await h.call(name, args));
          baseline.push(performance.now() - start);
          stub.mockRestore();
          start = performance.now();
          expectOk(await h.call(name, args));
          workflow.push(performance.now() - start);
        }
        console.info(
          `STR 300 ${name}: baseline ${median(baseline).toFixed(1)} ms; workflow ${median(workflow).toFixed(1)} ms`,
        );
      }
    },
  );

  it.skipIf(process.env.DOCKET_READ_COST !== '1')(
    'measures paced concurrent search before and after event growth',
    async () => {
      const state = engine.evaluate(
        h.server.runtime.db,
        'STR-1',
        h.server.runtime.clock().toISOString(),
        { config: h.server.runtime.config },
      );
      const percentile = (samples: number[], p: number) => {
        const sorted = [...samples].sort((a, b) => a - b);
        return sorted[Math.ceil(p * sorted.length) - 1]!;
      };
      const load = async (baseline: boolean) => {
        const spy = baseline ? vi.spyOn(engine, 'evaluate').mockReturnValue(state) : null;
        const latencies: number[] = [];
        const cpuStart = process.cpuUsage();
        const wallStart = performance.now();
        try {
          for (let tick = 0; tick < 20; tick++) {
            await Promise.all(
              Array.from({ length: 4 }, async () => {
                const started = performance.now();
                expectOk(await h.call('search_items', { project: 'STR', limit: 50 }));
                latencies.push(performance.now() - started);
              }),
            );
            const remaining = wallStart + (tick + 1) * 75 - performance.now();
            if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
          }
        } finally {
          spy?.mockRestore();
        }
        const wallMs = performance.now() - wallStart;
        const cpu = process.cpuUsage(cpuStart);
        return {
          p50: percentile(latencies, 0.5),
          p95: percentile(latencies, 0.95),
          cpuPercent: ((cpu.user + cpu.system) / 1000 / wallMs) * 100,
        };
      };
      const beforeBaseline = await load(true);
      const beforeWorkflow = await load(false);
      const db = h.server.runtime.db.sqlite;
      const insert = db.prepare(
        "INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, mutation_id) VALUES (?, 'agent', 'STR', ?, 'note.added', 'History fixture', ?)",
      );
      const now = h.server.runtime.clock().toISOString();
      db.transaction(() => {
        for (let n = 0; n < 10_000; n++)
          insert.run(now, n % 2 ? 'STR-3' : 'STR-10', `load_history_${n}`);
      })();
      const afterBaseline = await load(true);
      const afterWorkflow = await load(false);
      for (const [label, result] of [
        ['before baseline', beforeBaseline],
        ['before workflow', beforeWorkflow],
        ['after baseline', afterBaseline],
        ['after workflow', afterWorkflow],
      ] as const)
        console.info(
          `STR paced 4x50/75ms ${label}: p50 ${result.p50.toFixed(1)} ms, p95 ${result.p95.toFixed(1)} ms, CPU ${result.cpuPercent.toFixed(0)}%`,
        );
    },
    20_000,
  );

  it.skipIf(process.env.DOCKET_READ_COST !== '1')(
    'measures append cost of materialized summaries',
    () => {
      const db = h.server.runtime.db.sqlite;
      const insert = db.prepare(
        "INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id) VALUES (?, 'agent', 'STR', 'STR-10', ?, 'Write fixture', ?, ?)",
      );
      const now = h.server.runtime.clock().toISOString();
      const batch = (prefix: string) => {
        const start = performance.now();
        db.transaction(() => {
          for (let n = 0; n < 10_000; n++) {
            const progress = n % 2 === 1;
            insert.run(
              now,
              progress ? 'item.status_changed' : 'item.updated',
              progress ? '{"status":{"new":"progress"}}' : '{"changed":{"effort":{"new":2}}}',
              `${prefix}_${n}`,
            );
          }
        })();
        return performance.now() - start;
      };
      const withSummary = batch('summary');
      for (const trigger of [
        'workflow_progress_summary',
        'workflow_join_summary',
        'workflow_planning_summary',
        'workflow_shape_summary',
      ])
        db.exec(`DROP TRIGGER ${trigger}`);
      const withoutSummary = batch('baseline');
      console.info(
        `STR 10,000 event append: indexes-only ${withoutSummary.toFixed(1)} ms; indexed summaries ${withSummary.toFixed(1)} ms`,
      );
    },
    10_000,
  );
});
