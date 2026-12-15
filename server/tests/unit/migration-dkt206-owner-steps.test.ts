import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';
import { migrateBefore, migrateThrough } from '../migration-baseline.js';

describe('DKT-206 owner-step migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('upgrades populated item rows and preserves owner steps after reopening', () => {
    tmp = tempDir('docket-owner-steps-migration-');
    const file = join(tmp.dir, 'docket.db');
    const db = openDb(file);
    try {
      migrateBefore(db, tmp.dir, '0060_dkt206_owner_steps');
      insertProject(db, 'DKT');
      insertItem(db, { id: 'DKT-206', status: 'planning' });
      db.sqlite.prepare("UPDATE items SET title = 'Existing ticket' WHERE id = 'DKT-206'").run();
      migrateThrough(db, tmp.dir, '0060_dkt206_owner_steps');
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
