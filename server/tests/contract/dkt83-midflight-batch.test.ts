/** DKT-83 FR-307: apply_batch uses the same started-epic Inbox gate as create_item. */
import { afterEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('an agent batch create with Planning requested in a started epic lands in Inbox', async () => {
  h = await startHarness();
  const out = expectOk(
    await h.call('apply_batch', {
      operations: [
        {
          op: 'create_item',
          args: {
            project: 'RCP',
            type: 'Implementation',
            title: 'Synthetic late batch ticket',
            status: 'planning',
            epic: 'RCP-1',
          },
        },
      ],
    }),
  ).structured as {
    applied: number;
    results: { id: string; ok: boolean; warnings?: string[] }[];
  };
  expect(out.applied).toBe(1);
  expect(out.results[0]!.ok).toBe(true);
  expect(out.results[0]!.warnings).toContain('added mid-flight: stored in Inbox for triage');
  const id = out.results[0]!.id;
  const row = h.server.runtime.db.sqlite
    .prepare('SELECT status FROM items WHERE id = ?')
    .get(id) as { status: string };
  expect(row.status).toBe('inbox');
});
