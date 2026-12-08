import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER_NAME } from '@docket/shared';
import { BlockIndex } from '../../src/domain/model.js';
import { insertProject } from '../helpers.js';
import { ORIGIN, ownerReady, parseSetCookies } from '../integration/harness.js';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
import { expectOk, startHarness, textOf, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
async function item(title: string, project = 'RCP') {
  const out = expectOk(
    await h.call('create_item', { project, type: 'Task', title, status: 'planning' }),
  );
  return (out.structured.item as { id: string }).id;
}
async function declare(
  id: string,
  changes: { part: string; change: 'change' }[],
  new_parts: { key: string; paths: string[] }[] = [],
) {
  return expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes,
      ...(new_parts.length ? { new_parts } : {}),
    }),
  );
}
const context = async (id: string) =>
  expectOk(await h.call('get_context', { id, budget: 'large' }));
async function ownerPost(path: string, body: unknown) {
  const app = h.server.app;
  const unlocked = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlocked);
  const csrf = cookies.docket_csrf!.value;
  return app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`,
      'content-type': 'application/json',
      [CSRF_HEADER_NAME]: csrf,
    },
    body: JSON.stringify(body),
  });
}

describe('DKT-309 get_context.shared catalog result', () => {
  it('names missing K1 and K2 declarations with a bounded correction', async () => {
    const id = await item('Tool change');
    await declare(
      id,
      [{ part: 'tool:declare_shared_changes', change: 'change' }],
      [{ key: 'tool:declare_shared_changes', paths: ['shared/src/mcp-copy.ts'] }],
    );
    const result = await context(id);
    const shared = (
      result.structured.context as { shared: { knock_on_check: Record<string, unknown> } }
    ).shared;
    expect(shared.knock_on_check).toMatchObject({
      runtime: 'computed',
      migration_detection: 'catalogued',
      state: 'missing',
    });
    expect(shared.knock_on_check.missing as { required: string; declare: string }[]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          required: 'doc:global/docs/MCP_SPEC.md#5.15',
          declare: 'declare_shared_changes: add doc:global/docs/MCP_SPEC.md#5.15',
        }),
        expect.objectContaining({ required: 'budget:tool-list' }),
      ]),
    );
    expect(shared.knock_on_check.shown as number).toBeLessThanOrEqual(20);
    expect(textOf(await h.call('get_context', { id, budget: 'large' }))).toContain(
      'knock-ons: missing',
    );
  });

  it('uses the external migration registry and reports missing mapping, not a guessed fixture', async () => {
    const id = await item('External migration');
    await declare(
      id,
      [{ part: 'file:db/migrations/001.sql', change: 'change' }],
      [{ key: 'file:db/migrations/001.sql', paths: ['db/migrations/001.sql'] }],
    );
    const shared = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: Record<string, unknown> };
      }
    ).shared;
    expect(shared.knock_on_check).toMatchObject({
      migration_detection: 'catalogued',
      state: 'mapping_needed',
      unmapped: ['file:db/migrations/001.sql'],
    });
  });

  it('reports absent changed-file evidence as unknown even when declarations have no knock-ons', async () => {
    const id = await item('Ordinary file');
    await declare(
      id,
      [{ part: 'file:src/ordinary.ts', change: 'change' }],
      [{ key: 'file:src/ordinary.ts', paths: ['src/ordinary.ts'] }],
    );
    const shared = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: Record<string, unknown> };
      }
    ).shared;
    expect(shared.knock_on_check).toMatchObject({
      state: 'unknown_files',
      total_missing: 0,
      shown: 0,
    });
  });
});

describe('DKT-309 global sequence and review files', () => {
  it('records a cross-epic internal merged wait after claim, without a ticket link; owner overrule clears it', async () => {
    const first = await item('First global file');
    const second = await item('Second global file');
    const new_parts = [{ key: AGENT_KEY, paths: [AGENT_PATH] }];
    await declare(first, [{ part: AGENT_KEY, change: 'change' }], new_parts);
    expectOk(await h.call('declare_shared_changes', { id: second, none: true }));
    ownerReady(h.server.runtime, first);
    ownerReady(h.server.runtime, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expectOk(await h.call('claim_lead', { id: second }, h.b));
    const epicA = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Epic A',
        status: 'planning',
      }),
    ).structured.item as { id: string };
    const epicB = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Epic B',
        status: 'planning',
      }),
    ).structured.item as { id: string };
    sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(epicA.id, first);
    sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(epicB.id, second);
    expectOk(
      await h.call(
        'declare_shared_changes',
        { id: second, changes: [{ part: AGENT_KEY, change: 'change' }] },
        h.b,
      ),
    );
    const row = sql()
      .prepare(
        "SELECT * FROM part_overlaps WHERE (item_a = ? OR item_b = ?) AND state = 'sequenced'",
      )
      .get(first, first) as { id: string; link_id: string | null };
    expect(row).toBeDefined();
    expect(row.link_id).toBeNull();
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([first]);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM links WHERE type = 'blocks' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))",
        )
        .get(first, second, second, first),
    ).toEqual({ n: 0 });
    const overrule = await ownerPost(`/api/overlaps/${row.id}/overrule`, { decision: 'parallel' });
    expect(overrule.status).toBe(200);
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([]);
  });

  it('sequences the same global budget across projects once with no cross-project link, then clears on cancel', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await item('First budget');
    const second = await item('Second budget', 'ALT');
    const budget = 'budget:tool-list';
    await declare(
      first,
      [{ part: budget, change: 'change' }],
      [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
    );
    await declare(
      second,
      [{ part: budget, change: 'change' }],
      [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
    );
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    const row = sql()
      .prepare(
        "SELECT * FROM part_overlaps WHERE (item_a = ? OR item_b = ?) AND state = 'sequenced'",
      )
      .get(first, first) as { link_id: string | null };
    expect(row.link_id).toBeNull();
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([first]);
    expect(
      sql()
        .prepare('SELECT count(*) AS n FROM links WHERE from_id = ? AND to_id = ?')
        .get(first, second),
    ).toEqual({ n: 0 });
    const ready = expectOk(
      await h.call('search_items', { project: 'ALT', filter: 'ready_to_start' }),
    ).structured.items as { id: string }[];
    expect(ready.map((item) => item.id)).not.toContain(second);
    expectOk(
      await h.call(
        'set_status',
        { id: first, status: 'canceled', reason: 'Canceled fixture work' },
        h.a,
      ),
    );
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toEqual([]);
  });

  it('set_status done adds an undeclared registered file and respects a typed alias', async () => {
    const id = await item('Review file');
    await declare(
      id,
      [{ part: AGENT_KEY, change: 'change' }],
      [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    );
    ownerReady(h.server.runtime, id);
    expectOk(await h.call('claim_lead', { id }));
    expectOk(await h.call('set_status', { id, status: 'done', changed_files: [AGENT_PATH] }));
    const rows = sql()
      .prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?')
      .all(id) as { part_key: string }[];
    expect(rows.map((r) => r.part_key)).toEqual([AGENT_KEY]);
  });

  it('a stored broad file key overlaps the typed target without changing the stored declaration', async () => {
    const broad = `file:${AGENT_PATH}`;
    const first = await item('Broad file');
    const second = await item('Typed agent file');
    await declare(
      first,
      [{ part: broad, change: 'change' }],
      [{ key: broad, paths: [AGENT_PATH] }],
    );
    await declare(
      second,
      [{ part: AGENT_KEY, change: 'change' }],
      [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    );
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expect((await h.call('claim_lead', { id: second }, h.b)).isError).toBe(true);
    expect(
      sql().prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?').all(first),
    ).toEqual([{ part_key: broad }]);
    const row = sql()
      .prepare(
        "SELECT outcome FROM part_overlaps WHERE (item_a = ? OR item_b = ?) AND state = 'sequenced'",
      )
      .get(first, first) as { outcome: string };
    expect(row.outcome).toBe('sequence');
  });

  it('set_status done flags an omitted typed registered file', async () => {
    const registry = await item('Agent registry');
    await declare(
      registry,
      [{ part: AGENT_KEY, change: 'change' }],
      [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    );
    const id = await item('Omitted agent file');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    ownerReady(h.server.runtime, id);
    expectOk(await h.call('claim_lead', { id }));
    expectOk(await h.call('set_status', { id, status: 'done', changed_files: [AGENT_PATH] }));
    expect(
      sql()
        .prepare('SELECT part_key, declared_by FROM item_shared_changes WHERE item_id = ?')
        .all(id),
    ).toEqual([{ part_key: AGENT_KEY, declared_by: 'docket' }]);
  });

  it('submit_packet flags an undeclared registered file while a typed sibling declaration covers its file', async () => {
    const registry = await item('Registry owner');
    await declare(
      registry,
      [{ part: AGENT_KEY, change: 'change' }],
      [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
    );
    const id = await item('Packet handoff');
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    ownerReady(h.server.runtime, id);
    const run_id = expectOk(await h.call('claim_lead', { id })).structured.run_id as string;
    expectOk(await h.call('declare_human_review', { id, items: ['Judge the work.'], run_id }));
    expectOk(await h.call('report_commit', { id, run_id, sha: 'abc1234', branch: 'test/packet' }));
    const packet = expectOk(
      await h.call('submit_packet', {
        id,
        run_id,
        built_from_commit: 'abc1234',
        estimate: '5 min',
        how: ['Verify target: http://127.0.0.1:7421.', 'Judge the work.'],
        checked: [],
        changed_files: [AGENT_PATH],
        branch: 'test/packet',
      }),
    );
    expect(packet.structured.item).toMatchObject({ status: 'review' });
    expect(
      sql()
        .prepare('SELECT part_key, declared_by FROM item_shared_changes WHERE item_id = ?')
        .all(id),
    ).toEqual([{ part_key: AGENT_KEY, declared_by: 'docket' }]);
    const after = (
      (await context(id)).structured.context as {
        shared: { knock_on_check: Record<string, unknown> };
      }
    ).shared;
    expect(after.knock_on_check).toMatchObject({ state: 'missing' }); // K2 needs its skill budget.
  });
});
