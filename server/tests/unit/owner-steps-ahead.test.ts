import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OverviewResponse } from '@docket/shared';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN } from '../integration/harness.js';
import { askForm } from '../helpers.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
  // The sample project has an unrelated Planning Epic with a derived Ready step.
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-2'").run();
});
afterEach(() => h.close());

async function item(title: string, project = 'RCP') {
  const result = expectOk(
    await h.call('create_item', {
      project,
      type: 'Implementation',
      title,
      status: 'planning',
    }),
  ).structured.item as { id: string; version: number };
  return result;
}

function status(id: string, value: string) {
  h.server.runtime.db.sqlite.prepare('UPDATE items SET status = ? WHERE id = ?').run(value, id);
}

async function read(scope = 'RCP') {
  const response = await h.server.app.request(`${ORIGIN}/api/overview?scope=${scope}&window=7d`);
  expect(response.status).toBe(200);
  return response.json() as Promise<OverviewResponse>;
}

describe('Owner steps ahead', () => {
  it('returns an empty batch when no queued or in-progress work has a future step', async () => {
    expect((await read()).owner_steps_ahead).toEqual({
      count: 0,
      queued: 0,
      in_progress: 0,
      rows: [],
    });
  });

  it('orders scoped future steps and derives a missing host installation from shared paths', async () => {
    const queued = await item('Install sync');
    expectOk(
      await h.call('declare_shared_changes', {
        id: queued.id,
        changes: [{ part: 'file:sync-host', change: 'change' }],
        new_parts: [{ key: 'file:sync-host', paths: ['tools/docket-sync/lib/runner.mjs'] }],
      }),
    );
    status(queued.id, 'ready');
    const active = await item('Review launch');
    expectOk(
      await h.call('update_item', {
        id: active.id,
        expected_version: active.version,
        owner_steps: [{ kind: 'release_review', target: 'launch', text: 'Review the launch.' }],
      }),
    );
    status(active.id, 'progress');
    expectOk(await h.call('ask_owner', { id: active.id, ...askForm('Choose the current route?') }));
    const closed = await item('Already done');
    expectOk(
      await h.call('update_item', {
        id: closed.id,
        expected_version: closed.version,
        owner_steps: [
          { kind: 'host_install', target: 'tools/docket-relay', text: 'Install relay.' },
        ],
      }),
    );
    status(closed.id, 'done');
    const other = await item('Other project', 'DOC');
    expectOk(
      await h.call('update_item', {
        id: other.id,
        expected_version: other.version,
        owner_steps: [{ kind: 'owner_decision', target: 'direction', text: 'Choose direction.' }],
      }),
    );
    status(other.id, 'ready');

    const batch = (await read()).owner_steps_ahead;
    expect(batch.count).toBe(2);
    expect([batch.queued, batch.in_progress]).toEqual([1, 1]);
    expect(
      batch.rows.map(({ item_id, kind, target, source }) => ({ item_id, kind, target, source })),
    ).toEqual([
      {
        item_id: queued.id,
        kind: 'host_install',
        target: 'tools/docket-sync',
        source: 'shared_change',
      },
      { item_id: active.id, kind: 'release_review', target: 'launch', source: 'declared' },
    ]);
    expect(batch.rows.every((row) => row.waits_on.length > 0)).toBe(true);
    expect((await read('all')).owner_steps_ahead.rows.map((row) => row.item_id)).toContain(
      other.id,
    );
  });
});
