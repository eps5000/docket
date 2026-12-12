import { ownerNeedsYouCount, type NeedsYouResponse, type OverviewResponse } from '@docket/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-2'").run();
});
afterEach(() => h.close());

async function get<T>(path: string): Promise<T> {
  const response = await h.server.app.request(`${ORIGIN}${path}`);
  expect(response.status).toBe(200);
  return response.json() as Promise<T>;
}

it('returns one bounded typed batch without changing current Needs You actions', async () => {
  const before = await get<NeedsYouResponse>('/api/needs-you?scope=RCP');
  const steps = Array.from({ length: 12 }, (_, n) => ({
    kind: 'owner_decision',
    target: `later-${n}`,
    text: `Decide later ${n}.`,
  }));
  const ids: string[] = [];
  for (let n = 0; n < 3; n++) {
    const item = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: `Future ${n}`,
        status: 'planning',
      }),
    ).structured.item as { id: string; version: number };
    ids.push(item.id);
    expectOk(
      await h.call('update_item', {
        id: item.id,
        expected_version: item.version,
        owner_steps: steps.map((step) => ({ ...step, target: `${n}-${step.target}` })),
      }),
    );
    h.server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'ready' WHERE id = ?")
      .run(item.id);
  }
  const batch = (await get<OverviewResponse>('/api/overview?scope=RCP&window=7d'))
    .owner_steps_ahead;
  expect(batch.count).toBeGreaterThanOrEqual(36);
  expect(batch.rows).toHaveLength(30);
  expect(batch.rows.slice(0, 3).map((row) => row.item_id)).toEqual([ids[0], ids[0], ids[0]]);
  expect(batch.rows[0]).toMatchObject({
    key: `${ids[0]}/owner_decision/0-later-0`,
    item_id: ids[0],
    item_title: 'Future 0',
    epic: { group: 'no-epic', project: 'RCP' },
    kind: 'owner_decision',
    target: '0-later-0',
    source: 'declared',
    phase: 'queued',
    waits_on: 'the agent to bring the decision to you.',
  });
  const after = await get<NeedsYouResponse>('/api/needs-you?scope=RCP');
  expect(after.owner_actions).toEqual(before.owner_actions);
  expect(ownerNeedsYouCount(after)).toBe(ownerNeedsYouCount(before));
});

it('keeps a host-install row key when its source becomes declared', async () => {
  const item = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type: 'Implementation',
      title: 'Host sync',
      status: 'planning',
    }),
  ).structured.item as { id: string; version: number };
  expectOk(
    await h.call('declare_shared_changes', {
      id: item.id,
      changes: [{ part: 'file:sync-host', change: 'change' }],
      new_parts: [{ key: 'file:sync-host', paths: ['tools/docket-sync/lib/runner.mjs'] }],
    }),
  );
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(item.id);
  const before = (
    await get<OverviewResponse>('/api/overview?scope=RCP&window=7d')
  ).owner_steps_ahead.rows.find((row) => row.item_id === item.id);
  expect(before?.source).toBe('shared_change');
  h.server.runtime.db.sqlite.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
    JSON.stringify([
      {
        kind: 'host_install',
        target: 'tools/docket-sync',
        text: 'Install sync.',
        source: 'declared',
      },
    ]),
    item.id,
  );
  const after = (
    await get<OverviewResponse>('/api/overview?scope=RCP&window=7d')
  ).owner_steps_ahead.rows.find((row) => row.item_id === item.id);
  expect(after?.source).toBe('declared');
  expect(after?.key).toBe(before?.key);
});
