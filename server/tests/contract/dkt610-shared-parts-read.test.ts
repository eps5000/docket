import { afterEach, expect, it, vi } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { CONTRACT_NOW, expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('lists a production-sized registry with bounded lease and declaration reads', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  const sql = db.sqlite;
  insertProject(db, 'RCP');
  insertProject(db, 'GF');
  const now = CONTRACT_NOW.toISOString();
  const putPart = sql.prepare(
    `INSERT INTO shared_parts
     (id, project_key, key, kind, paths, created_by, created_at, updated_at, archived_at)
     VALUES (?, 'RCP', ?, ?, '[]', 'owner', ?, ?, ?)`,
  );
  sql.transaction(() => {
    for (let i = 0; i < 1_500; i++) {
      const key = `model:Part${String(i).padStart(4, '0')}`;
      putPart.run(`part-${i}`, key, 'model', now, now, null);
    }
    putPart.run('global-part', 'tool:shared-probe', 'tool', now, now, null);
    putPart.run('archived-part', 'model:Archived', 'model', now, now, now);
  })();
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  insertItem(db, { id: 'RCP-2', status: 'done' });
  insertItem(db, { id: 'GF-1', project: 'GF', status: 'ready' });
  const putChange = sql.prepare(
    `INSERT INTO item_shared_changes
     (id, item_id, part_key, change, note, declared_by, declared_at, created_at, updated_at, member)
     VALUES (?, ?, ?, 'change', NULL, 'owner', ?, ?, ?, ?)`,
  );
  putChange.run('change-local', 'RCP-1', 'model:Part0000.member', now, now, now, 'member');
  putChange.run('change-finished', 'RCP-2', 'model:Part0000', now, now, now, null);
  putChange.run('change-global', 'GF-1', 'tool:shared-probe', now, now, now, null);
  sql
    .prepare(
      `INSERT INTO part_leases
     (id, project_key, part_key, item_id, taken_at, expires_at, created_at, updated_at)
     VALUES ('lease-local', 'RCP', 'model:Part0000', 'RCP-1', ?, ?, ?, ?)`,
    )
    .run(now, '2026-11-07T11:00:00.000Z', now, now);

  const prepare = vi.spyOn(sql, 'prepare');
  const result = expectOk(await h.call('list_shared_parts', { project: 'RCP' }));
  const statements = prepare.mock.calls.map(([query]) => String(query));
  prepare.mockRestore();

  // The returned shape, ordering and cross-project global-part semantics stay intact.
  const parts = result.structured.parts as Array<{
    key: string;
    in_flight: Array<{ id: string; member?: string }>;
    lease: { item_id: string; held_until: string } | null;
  }>;
  expect(parts).toHaveLength(1_501);
  expect(parts.map((part) => part.key)).toEqual([...parts.map((part) => part.key)].sort());
  expect(parts[0]).toMatchObject({
    key: 'model:Part0000',
    in_flight: [{ id: 'RCP-1', member: 'member' }],
    lease: { item_id: 'RCP-1', held_until: '2026-11-07T11:00:00.000Z' },
  });
  expect(parts.find((part) => part.key === 'tool:shared-probe')?.in_flight).toEqual([
    expect.objectContaining({ id: 'GF-1' }),
  ]);
  expect(parts.find((part) => part.key === 'model:Archived')).toBeUndefined();

  const leaseReads = statements.filter((query) => query.includes('FROM part_leases'));
  const declarationReads = statements.filter((query) =>
    query.includes('FROM item_shared_changes c JOIN items i'),
  );
  expect(leaseReads, 'one lease read for the whole registry').toHaveLength(1);
  expect(declarationReads, 'one declaration read for the whole registry').toHaveLength(1);
});
