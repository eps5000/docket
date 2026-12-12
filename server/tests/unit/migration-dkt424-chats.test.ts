import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

describe('DKT-424 migration', () => {
  it('upgrades a populated previous database without changing its rows', () => {
    const tmp = tempDir('docket-chats-migration-');
    try {
      const source = migrationsFolder();
      const prior = join(tmp.dir, 'prior');
      mkdirSync(join(prior, 'meta'), { recursive: true });
      const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
        entries: { idx: number; tag: string }[];
      };
      journal.entries = journal.entries.filter(({ idx }) => idx < 65);
      for (const { tag } of journal.entries)
        copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
      writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        insertProject(db, 'RCP');
        insertItem(db, { id: 'RCP-1', status: 'planning' });
        const projectBefore = db.sqlite.prepare('SELECT * FROM projects WHERE key = ?').get('RCP');
        const itemBefore = db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get('RCP-1');
        migrateDb(db);
        expect(db.sqlite.prepare('SELECT * FROM projects WHERE key = ?').get('RCP')).toEqual(
          projectBefore,
        );
        expect(db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get('RCP-1')).toEqual(
          itemBefore,
        );
        for (const table of ['chats', 'chat_messages', 'chat_turns']) {
          expect(db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
        }
        expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
  });
});
