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
});
