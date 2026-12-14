import { afterEach, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import {
  CONTRACT_NOW,
  PRODUCT_RESULT_MODES,
  startHarness,
  textOf,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('keeps every key and live claim in a bounded default text reply, with full detail on demand', async () => {
  h = await startHarness({ seed: false, env: PRODUCT_RESULT_MODES });
  const db = h.server.runtime.db;
  const sql = db.sqlite;
  insertProject(db, 'RCP');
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
  const putChange = sql.prepare(
    `INSERT INTO item_shared_changes
     (id, item_id, part_key, change, declared_by, declared_at, created_at, updated_at)
     VALUES (?, ?, ?, 'change', 'owner', ?, ?, ?)`,
  );
  for (let i = 0; i < 20; i++) {
    const id = `RCP-${i + 1}`;
    insertItem(db, { id, status: 'progress' });
    putChange.run(`active-${i}`, id, `model:Part${String(i).padStart(4, '0')}`, now, now, now);
  }
  for (let i = 20; i < 120; i++) {
    const id = `RCP-${i + 1}`;
    insertItem(db, { id, status: 'done' });
    putChange.run(`finished-${i}`, id, `model:Part${String(i).padStart(4, '0')}`, now, now, now);
  }
  sql
    .prepare(
      `INSERT INTO part_leases
     (id, project_key, part_key, item_id, taken_at, expires_at, created_at, updated_at)
     VALUES ('lease-1', 'RCP', 'model:Part0000', 'RCP-1', ?, ?, ?, ?)`,
    )
    .run(now, '2026-11-07T11:00:00.000Z', now, now);

  const summary = textOf(await h.call('list_shared_parts', { project: 'RCP' }));
  expect(summary.match(/^- model:Part\d{4}/gm)).toHaveLength(1_500);
  expect(summary.includes('lease RCP-1')).toBe(true);
  expect(summary.includes('RCP-1 Item RCP-1')).toBe(true);
  expect(summary.includes('RCP-21 Item RCP-21')).toBe(false);
  expect(Buffer.byteLength(summary), 'default reply with 1,500 parts').toBeLessThan(100_000);
  expect(summary.includes('server/src/domain/part0123.ts')).toBe(false);

  const full = textOf(await h.call('list_shared_parts', { project: 'RCP', detail: 'full' }));
  expect(full.match(/^- model:Part\d{4}/gm)).toHaveLength(1_500);
  expect(full.includes('server/src/domain/part0123.ts')).toBe(true);
  expect(full.includes('n'.repeat(100))).toBe(true);
  expect(Buffer.byteLength(full), 'full reply remains available').toBeGreaterThan(300_000);
});
