import { afterEach, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { CONTRACT_NOW, startHarness, textOf, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('keeps every key and live claim in a bounded default text reply, with full detail on demand', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  const sql = db.sqlite;
  insertProject(db, 'RCP');
  insertProject(db, 'GF');
  const now = CONTRACT_NOW.toISOString();
  const putPart = sql.prepare(
    `INSERT INTO shared_parts
     (id, project_key, key, kind, paths, note, created_by, created_at, updated_at)
     VALUES (?, 'RCP', ?, 'model', ?, ?, 'owner', ?, ?)`,
  );
  sql.transaction(() => {
    for (let i = 0; i < 1_500; i++) {
      const n = String(i).padStart(4, '0');
      putPart.run(
        `part-${n}`,
        `model:Part${n}`,
        JSON.stringify([`server/src/domain/part${n}.ts`]),
        'n'.repeat(280),
        now,
        now,
      );
    }
  })();
  sql
    .prepare(
      `INSERT INTO shared_parts
       (id, project_key, key, kind, paths, note, created_by, created_at, updated_at)
       VALUES ('global-part', 'RCP', 'tool:shared-probe', 'tool', '[]', 'global', 'owner', ?, ?)`,
    )
    .run(now, now);
  putPart.run('archived-part', 'model:Archived', '[]', 'archived', now, now);
  sql.prepare(`UPDATE shared_parts SET archived_at = ? WHERE id = 'archived-part'`).run(now);
  const putChange = sql.prepare(
    `INSERT INTO item_shared_changes
     (id, item_id, part_key, change, declared_by, declared_at, created_at, updated_at, member)
     VALUES (?, ?, ?, 'change', 'owner', ?, ?, ?, ?)`,
  );
  for (let i = 0; i < 20; i++) {
    const id = `RCP-${i + 1}`;
    insertItem(db, { id, status: 'progress' });
    putChange.run(
      `active-${i}`,
      id,
      `model:Part${String(i).padStart(4, '0')}`,
      now,
      now,
      now,
      null,
    );
  }
  insertItem(db, { id: 'RCP-121', status: 'progress' });
  putChange.run('member', 'RCP-121', 'model:Part0020.member', now, now, now, 'member');
  insertItem(db, { id: 'GF-1', project: 'GF', status: 'ready' });
  putChange.run('global', 'GF-1', 'tool:shared-probe', now, now, now, null);
  for (let i = 20; i < 120; i++) {
    const id = `RCP-${i + 1}`;
    insertItem(db, { id, status: 'done' });
    putChange.run(
      `finished-${i}`,
      id,
      `model:Part${String(i).padStart(4, '0')}`,
      now,
      now,
      now,
      null,
    );
  }
  sql
    .prepare(
      `INSERT INTO part_leases
     (id, project_key, part_key, item_id, taken_at, expires_at, created_at, updated_at)
     VALUES ('lease-1', 'RCP', 'model:Part0000', 'RCP-1', ?, ?, ?, ?)`,
    )
    .run(now, '2026-11-07T11:00:00.000Z', now, now);

  const summaryResult = await h.call('list_shared_parts', { project: 'RCP' });
  const summary = textOf(summaryResult);
  const summaryParts = (summaryResult.structuredContent as { parts: Array<{ key: string }> }).parts;
  expect(summaryParts).toHaveLength(1_501);
  expect(summaryParts[0]).toMatchObject({ key: 'model:Part0000', lease: { item_id: 'RCP-1' } });
  expect(summaryParts.find((part) => part.key === 'model:Part0020')).toMatchObject({
    in_flight: [{ id: 'RCP-121', member: 'member' }],
  });
  expect(summaryParts.find((part) => part.key === 'tool:shared-probe')).toMatchObject({
    in_flight: [{ id: 'GF-1' }],
  });
  expect(summaryParts[123]).toEqual({ key: 'model:Part0123' });
  expect(
    Buffer.byteLength(JSON.stringify(summaryResult.structuredContent)),
    'default structured reply with 1,500 parts',
  ).toBeLessThan(100_000);
  expect(summary.match(/^- model:Part\d{4}/gm)).toHaveLength(1_500);
  expect(summary.includes('lease RCP-1')).toBe(true);
  expect(summary.includes('RCP-1 Item RCP-1')).toBe(true);
  expect(summary.includes('RCP-21 Item RCP-21')).toBe(false);
  expect(summary.includes('GF-1 Item GF-1')).toBe(true);
  expect(Buffer.byteLength(summary), 'default reply with 1,500 parts').toBeLessThan(100_000);
  expect(summary.includes('server/src/domain/part0123.ts')).toBe(false);
  const withArchived = await h.call('list_shared_parts', {
    project: 'RCP',
    include_archived: true,
  });
  const archivedParts = (withArchived.structuredContent as { parts: Array<{ key: string }> }).parts;
  expect(archivedParts.find((part) => part.key === 'model:Archived')).toEqual({
    key: 'model:Archived',
    archived: true,
  });
  expect(textOf(withArchived)).toContain('- model:Archived · archived');

  const fullResult = await h.call('list_shared_parts', { project: 'RCP', full: true });
  const full = textOf(fullResult);
  expect(
    (fullResult.structuredContent as { parts: Array<{ paths: string[] }> }).parts[123]?.paths,
  ).toEqual(['server/src/domain/part0123.ts']);
  expect(full.match(/^- model:Part\d{4}/gm)).toHaveLength(1_500);
  expect(full.includes('server/src/domain/part0123.ts')).toBe(true);
  expect(full.includes('n'.repeat(100))).toBe(true);
  expect(Buffer.byteLength(full), 'full reply remains available').toBeGreaterThan(300_000);
  console.info(
    `DKT-610 synthetic reply: text ${Buffer.byteLength(summary)} / ${Buffer.byteLength(full)} bytes; structured ${Buffer.byteLength(JSON.stringify(summaryResult.structuredContent))} / ${Buffer.byteLength(JSON.stringify(fullResult.structuredContent))} bytes (default/full)`,
  );
});

it('keeps the previous default detail through 100 parts, then summarizes at 101', async () => {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  insertProject(db, 'RCP');
  const put = db.sqlite.prepare(
    `INSERT INTO shared_parts
     (id, project_key, key, kind, paths, note, created_by, created_at, updated_at)
     VALUES (?, 'RCP', ?, 'model', '["server/src/small.ts"]',
             'Small registry note', 'owner', ?, ?)`,
  );
  const now = CONTRACT_NOW.toISOString();
  for (let i = 0; i < 100; i++) put.run(`part-${i}`, `model:Small${i}`, now, now);
  const automatic = await h.call('list_shared_parts', { project: 'RCP' });
  const full = await h.call('list_shared_parts', { project: 'RCP', full: true });
  expect(automatic.structuredContent).toEqual(full.structuredContent);
  expect(textOf(automatic)).toBe(textOf(full));
  expect(textOf(automatic).includes('server/src/small.ts')).toBe(true);
  put.run('part-100', 'model:Small100', now, now);
  const short = await h.call('list_shared_parts', { project: 'RCP' });
  expect((short.structuredContent as { parts: Array<{ key: string }> }).parts).toHaveLength(101);
  expect((short.structuredContent as { parts: Array<{ key: string }> }).parts[0]).toEqual({
    key: 'model:Small0',
  });
  expect(textOf(short)).not.toContain('server/src/small.ts');
});
