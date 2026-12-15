import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb } from '../../src/db/client.js';
import { ownerReady } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const db = () => h!.server.runtime.db.sqlite;
const path = 'tools/docket-deliver/docket-deliver.mjs';

function legacyPart(key: string, paths: string[]) {
  db()
    .prepare(
      `INSERT INTO shared_parts
       (id, project_key, key, kind, paths, single_writer, append_only, note,
        created_by, archived_at, version, created_at, updated_at)
       VALUES (?, 'RCP', ?, 'file', ?, 0, 0, NULL, 'fixture', NULL, 1, ?, ?)`,
    )
    .run(`spt_${key.replaceAll(/[^a-z0-9]/gi, '_')}`, key, JSON.stringify(paths),
      '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z');
}

async function readyTicket(title: string, part: string) {
  const created = expectOk(
    await h!.call('create_item', { project: 'RCP', type: 'Task', title, status: 'planning' }),
  );
  const id = (created.structured.item as { id: string }).id;
  const declared = expectOk(
    await h!.call('declare_shared_changes', {
      id,
      changes: [{ part, change: 'change' }],
    }),
  );
  ownerReady(h!.server.runtime, id);
  return { id, declared };
}

describe('DKT-752 shared file identity', () => {
  it('reports two legacy aliases by path and converges their list without losing declarations', async () => {
    h = await startHarness();
    legacyPart('file:docket-deliver', [path]);
    legacyPart(`file:${path}`, [path]);

    const first = await readyTicket('First delivery change', 'file:docket-deliver');
    expectOk(await h.call('claim_lead', { id: first.id }, h.a));
    const second = await readyTicket('Second delivery change', `file:${path}`);
    expect(second.declared.structured.overlaps).toEqual(
      expect.arrayContaining([expect.objectContaining({ with: expect.objectContaining({ id: first.id }) })]),
    );
    expectOk(await h.call('claim_lead', { id: second.id }, h.b));
    const pair = [first.id, second.id].sort();
    expect(
      db()
        .prepare('SELECT outcome FROM part_overlaps WHERE item_a = ? AND item_b = ?')
        .get(...pair),
    ).toMatchObject({ outcome: 'parallel' });

    const context = expectOk(await h.call('get_context', { id: second.id, budget: 'large' }));
    expect(context.structured.context.shared.overlapping).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: first.id })]),
    );

    // Re-running migration represents the next startup after legacy rows were found.
    migrateDb(h.server.runtime.db);
    const listed = expectOk(await h.call('list_shared_parts', { project: 'RCP' }));
    const matching = (listed.structured.parts as { key: string; paths: string[]; in_flight: { id: string }[] }[])
      .filter((part) => part.paths.length === 1 && part.paths[0] === path);
    expect(matching).toHaveLength(1);
    expect(matching[0]!.in_flight.map((entry) => entry.id).sort()).toEqual(pair);
  });

  it('reports a file inside another ticket\'s multi-path part', async () => {
    h = await startHarness();
    legacyPart('file:delivery-group', ['tools/another.mjs', path]);
    legacyPart(`file:${path}`, [path]);
    const first = await readyTicket('First grouped change', 'file:delivery-group');
    const second = await readyTicket('Second exact change', `file:${path}`);
    expect(second.declared.structured.overlaps).toEqual(
      expect.arrayContaining([expect.objectContaining({ with: expect.objectContaining({ id: first.id }) })]),
    );
  });

  it('keeps the latest declaration when one ticket named both aliases', async () => {
    h = await startHarness();
    legacyPart('file:docket-deliver', [path]);
    legacyPart(`file:${path}`, [path]);
    const item = await readyTicket('Both old aliases', 'file:docket-deliver');
    const later = '2026-12-15T00:01:00.000Z';
    db().prepare(
      `INSERT INTO item_shared_changes
       (id, item_id, part_key, change, note, declared_by, declared_at, member,
        design_impact, design_note, disputed, created_at, updated_at)
       VALUES ('isc_dkt752_later', ?, ?, 'change', 'latest', 'fixture', ?, NULL,
               'none', NULL, 0, ?, ?)`,
    ).run(item.id, `file:${path}`, later, later, later);
    migrateDb(h.server.runtime.db);
    const declaration = expectOk(await h.call('get_context', { id: item.id, budget: 'large' }));
    const rows = db().prepare('SELECT part_key, note FROM item_shared_changes WHERE item_id = ?').all(item.id);
    expect(rows).toEqual([{ part_key: `file:${path}`, note: 'latest' }]);
    expect(declaration.structured.context.shared.declaration.changes).toHaveLength(1);
  });

  it('defers a two-live-lease group without blocking startup, then converges it', async () => {
    h = await startHarness();
    legacyPart('file:docket-deliver', [path]);
    legacyPart(`file:${path}`, [path]);
    const first = await readyTicket('First lease', 'file:docket-deliver');
    const second = await readyTicket('Second lease', `file:${path}`);
    const lease = (key: string, id: string, item: string) => db().prepare(
      `INSERT INTO part_leases
       (id, project_key, part_key, item_id, run_id, taken_at, expires_at,
        ended_at, end_reason, created_at, updated_at)
       VALUES (?, 'RCP', ?, ?, NULL, '2026-11-06T00:00:00.000Z',
               '2026-12-15T00:00:00.000Z', NULL, NULL,
               '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z')`,
    ).run(id, key, item);
    lease('file:docket-deliver', 'pls_dkt752_a', first.id);
    lease(`file:${path}`, 'pls_dkt752_b', second.id);
    expect(() => migrateDb(h!.server.runtime.db)).not.toThrow();
    expect(db().prepare('SELECT key FROM shared_parts WHERE project_key = ? AND archived_at IS NULL AND paths = ?').all('RCP', JSON.stringify([path]))).toHaveLength(2);
    db().prepare("UPDATE part_leases SET ended_at = '2026-11-07T00:00:00.000Z', end_reason = 'released' WHERE id = 'pls_dkt752_b'").run();
    migrateDb(h.server.runtime.db);
    expect(db().prepare('SELECT key FROM shared_parts WHERE project_key = ? AND archived_at IS NULL AND paths = ?').all('RCP', JSON.stringify([path]))).toHaveLength(1);
    expect(db().prepare("SELECT part_key, item_id FROM part_leases WHERE id = 'pls_dkt752_a'").get()).toMatchObject({item_id:first.id});
  });
});
