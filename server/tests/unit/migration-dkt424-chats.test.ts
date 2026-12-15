import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrateDb, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { migrateBefore, migrateThrough } from '../migration-baseline.js';

describe('DKT-424 migration', () => {
  it('upgrades a populated previous database without changing its rows', () => {
    const tmp = tempDir('docket-chats-migration-');
    try {
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrateBefore(db, tmp.dir, '0065_dkt424_chats');
        insertProject(db, 'RCP');
        insertItem(db, { id: 'RCP-1', status: 'planning' });
        const projectBefore = db.sqlite.prepare('SELECT * FROM projects WHERE key = ?').get('RCP');
        const itemBefore = db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get('RCP-1');
        migrateThrough(db, tmp.dir, '0065_dkt424_chats');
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
