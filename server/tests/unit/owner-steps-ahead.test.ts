import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OverviewResponse } from '@docket/shared';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN } from '../integration/harness.js';
import { askForm } from '../helpers.js';
import { ownerStepsAhead } from '../../src/domain/owner-steps-ahead.js';
import { readContext } from '../../src/domain/contracts.js';
import { windowsOf } from '../../src/domain/model.js';
import { scoped } from '../../src/domain/views.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';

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
    // Legacy child keys still inherit their declared parent part's host path.
    h.server.runtime.db.sqlite
      .prepare('UPDATE item_shared_changes SET part_key = ? WHERE item_id = ?')
      .run('file:sync-host.member', queued.id);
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

  it('separates declared, derived, current, and closed steps across workflow phases', async () => {
    const epic = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Plan release',
        status: 'planning',
      }),
    ).structured.item as { id: string };
    const review = expectOk(
      await h.call('declare_human_review', {
        id: epic.id,
        items: ['Review release.'],
      }),
    ).structured.human_review as { id: string }[];
    const readyReview = await item('Current review');
    const current = expectOk(
      await h.call('declare_human_review', {
        id: readyReview.id,
        items: ['Accept release.'],
      }),
    ).structured.human_review as { id: string }[];
    h.server.runtime.db.sqlite
      .prepare("UPDATE hr_items SET kind = 'release_accept', state = 'ready' WHERE id = ?")
      .run(current[0]!.id);
    h.server.runtime.db.sqlite.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
      JSON.stringify([
        {
          kind: 'release_review',
          target: current[0]!.id,
          text: 'Accept release.',
          source: 'declared',
        },
      ]),
      readyReview.id,
    );
    status(readyReview.id, 'ready');

    const host = await item('Install relay');
    expectOk(
      await h.call('update_item', {
        id: host.id,
        expected_version: host.version,
        owner_steps: [
          { kind: 'host_install', target: 'tools/docket-relay', text: 'Install relay.' },
        ],
      }),
    );
    status(host.id, 'review');

    const canceled = await item('Canceled installation');
    expectOk(
      await h.call('update_item', {
        id: canceled.id,
        expected_version: canceled.version,
        owner_steps: [
          { kind: 'host_install', target: 'tools/docket-promote', text: 'Install promote.' },
        ],
      }),
    );
    status(canceled.id, 'canceled');

    const rows = (await read()).owner_steps_ahead.rows;
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item_id: epic.id,
          kind: 'epic_ready',
          phase: 'queued',
          key: `${epic.id}/epic_ready/${epic.id}`,
        }),
        expect.objectContaining({
          item_id: epic.id,
          kind: 'release_review',
          target: review[0]!.id,
          source: 'human_review',
        }),
        expect.objectContaining({
          item_id: host.id,
          kind: 'host_install',
          source: 'declared',
          phase: 'in_progress',
        }),
      ]),
    );
    expect(rows.some((row) => row.item_id === readyReview.id)).toBe(false);
    expect(rows.some((row) => row.item_id === canceled.id)).toBe(false);
  });

  it('runs two projection queries regardless of the 300-item stress seed', async () => {
    h.close();
    h = await startHarness({ stress: true });
    const db = h.server.runtime.db;
    const scope = scoped(
      readContext(db, OWNER_ACTOR, new Date()),
      windowsOf(h.server.runtime.config),
      'all',
    );
    const queries: string[] = [];
    const sqlite = new Proxy(db.sqlite, {
      get(target, prop) {
        if (prop === 'prepare')
          return (sql: string) => {
            queries.push(sql);
            return target.prepare(sql);
          };
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    ownerStepsAhead({ ...scope, db: { ...db, sqlite } });
    expect(queries).toHaveLength(2);
    expect(queries.some((sql) => sql.includes('FROM hr_items'))).toBe(true);
    expect(queries.some((sql) => sql.includes('FROM item_shared_changes'))).toBe(true);
  }, 15_000);

  it('seeks only changed shared keys and ancestors through the project/key index', async () => {
    const changed = await item('Change host helper');
    expectOk(
      await h.call('declare_shared_changes', {
        id: changed.id,
        changes: [{ part: 'file:sync-host', change: 'change' }],
        new_parts: [{ key: 'file:sync-host', paths: ['tools/docket-sync/lib/runner.mjs'] }],
      }),
    );
    h.server.runtime.db.sqlite
      .prepare('UPDATE item_shared_changes SET part_key = ? WHERE item_id = ?')
      .run('file:sync-host.member', changed.id);
    status(changed.id, 'ready');
    const db = h.server.runtime.db;
    const scope = scoped(
      readContext(db, OWNER_ACTOR, new Date()),
      windowsOf(h.server.runtime.config),
      'RCP',
    );
    const queries: string[] = [];
    const sqlite = new Proxy(db.sqlite, {
      get(target, prop) {
        if (prop === 'prepare')
          return (sql: string) => {
            queries.push(sql);
            return target.prepare(sql);
          };
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const batch = ownerStepsAhead({ ...scope, db: { ...db, sqlite } });
    expect(batch.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item_id: changed.id,
          kind: 'host_install',
          source: 'shared_change',
        }),
      ]),
    );
    const partRead = queries.find((sql) => sql.includes('JOIN shared_parts'));
    expect(partRead).toBeDefined();
    const plan = db.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${partRead}`)
      .all(JSON.stringify([{ project_key: 'RCP', key: 'file:sync-host' }])) as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('shared_parts_project_key'))).toBe(true);
    expect(plan.some((row) => row.detail.includes('SCAN p'))).toBe(false);
  });
});
