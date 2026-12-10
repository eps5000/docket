import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

function beforeOwnerSteps(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'before-owner-steps');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string; idx: number }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 59);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

describe('DKT-206 owner-step migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('upgrades populated item rows and preserves owner steps after reopening', () => {
    tmp = tempDir('docket-owner-steps-migration-');
    const file = join(tmp.dir, 'docket.db');
    const db = openDb(file);
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeOwnerSteps(tmp.dir) });
      insertProject(db, 'DKT');
      insertItem(db, { id: 'DKT-206', status: 'planning' });
      db.sqlite.prepare("UPDATE items SET title = 'Existing ticket' WHERE id = 'DKT-206'").run();
      migrateDb(db);
      expect(
        db.sqlite.prepare('SELECT title, owner_steps FROM items WHERE id = ?').get('DKT-206'),
      ).toMatchObject({ title: 'Existing ticket', owner_steps: null });
      db.sqlite
        .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
        .run(
          '[{"kind":"host_install","target":"tools/docket-sync","text":"Install helper"}]',
          'DKT-206',
        );
    } finally {
      db.sqlite.close();
    }
    const reopened = openDb(file);
    try {
      expect(
        reopened.sqlite.prepare('SELECT title, owner_steps FROM items WHERE id = ?').get('DKT-206'),
      ).toMatchObject({
        title: 'Existing ticket',
        owner_steps:
          '[{"kind":"host_install","target":"tools/docket-sync","text":"Install helper"}]',
      });
      expect(reopened.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      reopened.sqlite.close();
    }
  });
});
