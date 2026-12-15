import { afterEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER_NAME } from '@docket/shared';
import { migrateDb } from '../../src/db/client.js';
import { ORIGIN, ownerReady, parseSetCookies } from '../integration/harness.js';
import { expectOk, expectValidation, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const db = () => h!.server.runtime.db.sqlite;
const path = 'tools/docket-deliver/docket-deliver.mjs';

async function ownerApi() {
  const app = h!.server.app;
  const unlocked = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h!.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlocked);
  const csrf = cookies.docket_csrf!.value;
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${csrf}`;
  return async (method: string, route: string, body: object) => {
    const response = await app.request(`${ORIGIN}${route}`, {
      method,
      headers: { cookie, 'content-type': 'application/json', [CSRF_HEADER_NAME]: csrf },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

function legacyPart(key: string, paths: string[]) {
  db()
    .prepare(
      `INSERT INTO shared_parts
       (id, project_key, key, kind, paths, single_writer, append_only, note,
        created_by, archived_at, version, created_at, updated_at)
       VALUES (?, 'RCP', ?, 'file', ?, 0, 0, NULL, 'fixture', NULL, 1, ?, ?)`,
    )
    .run(
      `spt_${key.replaceAll(/[^a-z0-9]/gi, '_')}`,
      key,
      JSON.stringify(paths),
      '2026-12-15T00:00:00.000Z',
      '2026-12-15T00:00:00.000Z',
    );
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
    legacyPart(`file:${path}`, []); // The normal exact key can rely on its key as its path.

    const first = await readyTicket('First delivery change', 'file:docket-deliver');
    expectOk(await h.call('claim_lead', { id: first.id }, h.a));
    const second = await readyTicket('Second delivery change', `file:${path}`);
    expect(second.declared.structured.overlaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ with: expect.objectContaining({ id: first.id }) }),
      ]),
    );
    expectOk(await h.call('claim_lead', { id: second.id }, h.b));
    const pair = [first.id, second.id].sort();
    expect(
      db()
        .prepare('SELECT outcome FROM part_overlaps WHERE item_a = ? AND item_b = ?')
        .get(...pair),
    ).toMatchObject({ outcome: 'parallel' });

    const context = expectOk(await h.call('get_context', { id: second.id, budget: 'large' }));
    const shared = (context.structured.context as { shared: { overlapping: { id: string }[] } })
      .shared;
    expect(shared.overlapping).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: first.id })]),
    );

    // Re-running migration represents the next startup after legacy rows were found.
    migrateDb(h.server.runtime.db);
    const listed = expectOk(await h.call('list_shared_parts', { project: 'RCP' }));
    const matching = (
      listed.structured.parts as { key: string; paths: string[]; in_flight: { id: string }[] }[]
    ).filter((part) => part.paths.length === 1 && part.paths[0] === path);
    expect(matching).toHaveLength(1);
    expect(matching[0]!.in_flight.map((entry) => entry.id).sort()).toEqual(pair);
    const stale = await readyTicket('Stale client alias', 'file:docket-deliver');
    expect(stale.declared.structured.declaration).toMatchObject({
      changes: [{ part: `file:${path}` }],
    });
    const extra = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title: 'Another alias',
        status: 'planning',
      }),
    );
    const extraId = (extra.structured.item as { id: string }).id;
    expect(
      expectValidation(
        await h.call('declare_shared_changes', {
          id: extraId,
          new_parts: [{ key: 'file:another-deliver', paths: [path] }],
          changes: [{ part: 'file:another-deliver', change: 'change' }],
        }),
      ).message,
    ).toContain(`file:${path}`);
  });

  it("reports a file inside another ticket's multi-path part", async () => {
    h = await startHarness();
    legacyPart('file:delivery-group', ['tools/another.mjs', path]);
    legacyPart(`file:${path}`, [path]);
    const first = await readyTicket('First grouped change', 'file:delivery-group');
    const second = await readyTicket('Second exact change', `file:${path}`);
    expect(second.declared.structured.overlaps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ with: expect.objectContaining({ id: first.id }) }),
      ]),
    );
  });

  it('keeps the latest declaration when one ticket named both aliases', async () => {
    h = await startHarness();
    legacyPart('file:docket-deliver', [path]);
    legacyPart(`file:${path}`, [path]);
    const item = await readyTicket('Both old aliases', 'file:docket-deliver');
    const later = '2026-12-15T00:01:00.000Z';
    db()
      .prepare(
        `INSERT INTO item_shared_changes
       (id, item_id, part_key, change, note, declared_by, declared_at, member,
        design_impact, design_note, disputed, created_at, updated_at)
       VALUES ('isc_dkt752_later', ?, ?, 'change', 'latest', 'fixture', ?, NULL,
               'none', NULL, 0, ?, ?)`,
      )
      .run(item.id, `file:${path}`, later, later, later);
    const tied = await readyTicket('Two aliases at the same time', 'file:docket-deliver');
    const tieTime = (
      db()
        .prepare('SELECT declared_at FROM item_shared_changes WHERE item_id = ?')
        .get(tied.id) as { declared_at: string }
    ).declared_at;
    db()
      .prepare(
        `INSERT INTO item_shared_changes
       (id, item_id, part_key, change, note, declared_by, declared_at, member,
        design_impact, design_note, disputed, created_at, updated_at)
       VALUES ('isc_0000_tie', ?, ?, 'change', 'key tie break', 'fixture', ?, NULL,
               'none', NULL, 0, ?, ?)`,
      )
      .run(tied.id, `file:${path}`, tieTime, tieTime, tieTime);
    migrateDb(h.server.runtime.db);
    const declaration = expectOk(await h.call('get_context', { id: item.id, budget: 'large' }));
    const rows = db()
      .prepare('SELECT part_key, note FROM item_shared_changes WHERE item_id = ?')
      .all(item.id);
    expect(rows).toEqual([{ part_key: `file:${path}`, note: 'latest' }]);
    const shared = (
      declaration.structured.context as { shared: { declaration: { changes: unknown[] } } }
    ).shared;
    expect(shared.declaration.changes).toHaveLength(1);
    expect(
      db().prepare('SELECT part_key, note FROM item_shared_changes WHERE item_id = ?').get(tied.id),
    ).toEqual({ part_key: `file:${path}`, note: 'key tie break' });
  });

  it('defers a two-live-lease group without blocking startup, then converges it', async () => {
    h = await startHarness();
    legacyPart('file:docket-deliver', [path]);
    legacyPart(`file:${path}`, [path]);
    const first = await readyTicket('First lease', 'file:docket-deliver');
    const second = await readyTicket('Second lease', `file:${path}`);
    const lease = (key: string, id: string, item: string) =>
      db()
        .prepare(
          `INSERT INTO part_leases
       (id, project_key, part_key, item_id, run_id, taken_at, expires_at,
        ended_at, end_reason, created_at, updated_at)
       VALUES (?, 'RCP', ?, ?, NULL, '2026-11-06T00:00:00.000Z',
               '2026-12-15T00:00:00.000Z', NULL, NULL,
               '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z')`,
        )
        .run(id, key, item);
    lease('file:docket-deliver', 'pls_dkt752_a', first.id);
    lease(`file:${path}`, 'pls_dkt752_b', second.id);
    const notices: string[] = [];
    expect(() =>
      migrateDb(h!.server.runtime.db, { log: (line) => notices.push(line) }),
    ).not.toThrow();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`${first.id}, ${second.id}`);
    expect(
      db()
        .prepare(
          'SELECT key FROM shared_parts WHERE project_key = ? AND archived_at IS NULL AND paths = ?',
        )
        .all('RCP', JSON.stringify([path])),
    ).toHaveLength(2);
    db()
      .prepare(
        "UPDATE part_leases SET ended_at = '2026-11-07T00:00:00.000Z', end_reason = 'released' WHERE id = 'pls_dkt752_b'",
      )
      .run();
    migrateDb(h.server.runtime.db);
    expect(
      db()
        .prepare(
          'SELECT key FROM shared_parts WHERE project_key = ? AND archived_at IS NULL AND paths = ?',
        )
        .all('RCP', JSON.stringify([path])),
    ).toHaveLength(1);
    expect(
      db()
        .prepare(
          "SELECT part_key, item_id, run_id, taken_at, expires_at FROM part_leases WHERE id = 'pls_dkt752_a'",
        )
        .get(),
    ).toEqual({
      part_key: `file:${path}`,
      item_id: first.id,
      run_id: null,
      taken_at: '2026-11-06T00:00:00.000Z',
      expires_at: '2026-12-15T00:00:00.000Z',
    });
  });

  it('bounds the startup notice to five deferred groups while reporting the total', async () => {
    h = await startHarness();
    legacyPart('file:holder', ['tools/holder.mjs']);
    const a = await readyTicket('Notice holder A', 'file:holder');
    const b = await readyTicket('Notice holder B', 'file:holder');
    for (let i = 0; i < 6; i++) {
      const file = `tools/dkt752-${i}.mjs`;
      legacyPart(`file:alias-${i}`, [file]);
      legacyPart(`file:${file}`, [file]);
      for (const [suffix, key, item] of [
        ['a', `file:alias-${i}`, a.id],
        ['b', `file:${file}`, b.id],
      ]) {
        db()
          .prepare(
            `INSERT INTO part_leases
           (id, project_key, part_key, item_id, run_id, taken_at, expires_at,
            ended_at, end_reason, created_at, updated_at)
           VALUES (?, 'RCP', ?, ?, NULL, '2026-11-06T00:00:00.000Z',
                   '2099-01-01T00:00:00.000Z', NULL, NULL,
                   '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z')`,
          )
          .run(`pls_dkt752_${i}_${suffix}`, key, item);
      }
    }
    const notices: string[] = [];
    migrateDb(h.server.runtime.db, { log: (line) => notices.push(line) });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('6 group(s)');
    expect(notices[0]).toContain('RCP:tools/dkt752-4.mjs');
    expect(notices[0]).not.toContain('RCP:tools/dkt752-5.mjs');
    expect(notices[0]).toContain('and more');
  });

  it('refuses an owner-created alias and an owner path edit into an existing file', async () => {
    h = await startHarness();
    legacyPart(`file:${path}`, [path]);
    const api = await ownerApi();
    const duplicate = await api('POST', '/api/projects/RCP/shared-parts', {
      key: 'file:second-deliver',
      paths: [path],
    });
    expect(duplicate.status).toBe(400);
    expect(JSON.stringify(duplicate.body)).toContain(`file:${path}`);
    const created = await api('POST', '/api/projects/RCP/shared-parts', {
      key: 'file:unrelated',
      paths: ['tools/unrelated.mjs'],
    });
    expect(created.status).toBe(200);
    const part = created.body.part as { id: string; version: number };
    const edited = await api('PATCH', `/api/shared-parts/${part.id}`, {
      expected_version: part.version,
      paths: [path],
    });
    expect(edited.status).toBe(400);
    expect(JSON.stringify(edited.body)).toContain(`file:${path}`);
  });
});
