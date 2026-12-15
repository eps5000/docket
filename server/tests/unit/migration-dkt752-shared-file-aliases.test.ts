import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

function beforeDkt752(folder: string): string {
  const source = migrationsFolder();
  const prior = join(folder, 'prior');
  mkdirSync(join(prior, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  journal.entries = journal.entries.filter(({ tag }) => tag < '0085_dkt752_shared_file_aliases');
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
  writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
  return prior;
}

describe('DKT-752 upgrade from the prior schema', () => {
  it('adds the alias marker and preserves two in-flight declarations', () => {
    const tmp = tempDir('dkt752-upgrade-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeDkt752(tmp.dir) });
      insertProject(db, 'RCP');
      insertItem(db, { id: 'RCP-752A', status: 'ready' });
      insertItem(db, { id: 'RCP-752B', status: 'ready' });
      const path = 'tools/docket-deliver/docket-deliver.mjs';
      const ts = '2026-11-06T00:00:00.000Z';
      for (const [key, id, item] of [
        ['file:docket-deliver', 'spt_752a', 'RCP-752A'],
        [`file:${path}`, 'spt_752b', 'RCP-752B'],
      ]) {
        db.sqlite
          .prepare(
            `INSERT INTO shared_parts
           (id, project_key, key, kind, paths, single_writer, append_only, note,
            created_by, archived_at, version, created_at, updated_at)
           VALUES (?, 'RCP', ?, 'file', ?, 0, 0, NULL, 'fixture', NULL, 1, ?, ?)`,
          )
          .run(id, key, JSON.stringify([path]), ts, ts);
        db.sqlite
          .prepare(
            `INSERT INTO item_shared_changes
           (id, item_id, part_key, change, note, declared_by, declared_at, member,
            design_impact, design_note, disputed, created_at, updated_at)
           VALUES (?, ?, ?, 'change', NULL, 'fixture', ?, NULL, 'none', NULL, 0, ?, ?)`,
          )
          .run(`isc_${id}`, item, key, ts, ts, ts);
      }
      insertProject(db, 'GF');
      insertItem(db, { id: 'GF-752', status: 'ready' });
      db.sqlite
        .prepare(
          `INSERT INTO shared_parts
           (id, project_key, key, kind, paths, single_writer, append_only, note,
            created_by, archived_at, version, created_at, updated_at)
           VALUES ('spt_gf_alias', 'GF', 'file:docket-deliver', 'file',
                   '["gameflow/delivery.mjs"]', 0, 0, NULL, 'fixture', NULL, 1, ?, ?)`,
        )
        .run(ts, ts);
      db.sqlite
        .prepare(
          `INSERT INTO item_shared_changes
           (id, item_id, part_key, change, note, declared_by, declared_at, member,
            design_impact, design_note, disputed, created_at, updated_at)
           VALUES ('isc_gf_alias', 'GF-752', 'file:docket-deliver', 'change', NULL,
                   'fixture', ?, NULL, 'none', NULL, 0, ?, ?)`,
        )
        .run(ts, ts, ts);
      migrateDb(db);
      const active = db.sqlite
        .prepare("SELECT key FROM shared_parts WHERE project_key = 'RCP' AND archived_at IS NULL")
        .all();
      expect(active).toEqual([{ key: `file:${path}` }]);
      expect(
        db.sqlite
          .prepare(
            "SELECT canonical_key FROM shared_parts WHERE project_key = 'RCP' AND key = 'file:docket-deliver'",
          )
          .get(),
      ).toEqual({ canonical_key: `file:${path}` });
      expect(
        db.sqlite
          .prepare('SELECT item_id, part_key FROM item_shared_changes ORDER BY item_id')
          .all(),
      ).toEqual([
        { item_id: 'GF-752', part_key: 'file:docket-deliver' },
        { item_id: 'RCP-752A', part_key: `file:${path}` },
        { item_id: 'RCP-752B', part_key: `file:${path}` },
      ]);
      expect(
        db.sqlite.prepare("SELECT archived_at FROM shared_parts WHERE id = 'spt_gf_alias'").get(),
      ).toEqual({ archived_at: null });
    } finally {
      db.sqlite.close();
      tmp.cleanup();
    }
  });

  it('leaves an already unique registry unchanged', () => {
    const tmp = tempDir('dkt752-unique-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeDkt752(tmp.dir) });
      insertProject(db, 'RCP');
      db.sqlite
        .prepare(
          `INSERT INTO shared_parts
         (id, project_key, key, kind, paths, single_writer, append_only, note,
          created_by, archived_at, version, created_at, updated_at)
         VALUES ('spt_752_unique', 'RCP', 'file:src/unique.ts', 'file',
                 '["src/unique.ts"]', 0, 0, NULL, 'fixture', NULL, 1,
                 '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z')`,
        )
        .run();
      migrateDb(db);
      expect(
        db.sqlite
          .prepare(
            "SELECT key, canonical_key, archived_at, version, updated_at FROM shared_parts WHERE id = 'spt_752_unique'",
          )
          .get(),
      ).toEqual({
        key: 'file:src/unique.ts',
        canonical_key: null,
        archived_at: null,
        version: 1,
        updated_at: '2026-11-06T00:00:00.000Z',
      });
    } finally {
      db.sqlite.close();
      tmp.cleanup();
    }
  });
});
