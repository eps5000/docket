import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertProject, tempDir, type TempDir } from '../helpers.js';

function beforeRoadmap(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'before-roadmap');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  journal.entries = journal.entries.filter(({ tag }) => Number(tag.slice(0, 4)) < 54);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

describe('roadmap rank migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('backfills active epics globally by created_at then id without status changes, and is idempotent', () => {
    tmp = tempDir('docket-roadmap-migrate-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeRoadmap(tmp.dir) });
      insertProject(db, 'DKT');
      insertProject(db, 'GF');
      const rows = [
        ['DKT-2', 'DKT', 'ready', '2026-01-02T00:00:00.000Z', null],
        ['GF-1', 'GF', 'planning', '2026-01-01T00:00:00.000Z', null],
        ['DKT-1', 'DKT', 'progress', '2026-01-01T00:00:00.000Z', null],
        ['GF-2', 'GF', 'inbox', '2026-01-01T00:00:00.000Z', null],
        ['GF-3', 'GF', 'done', '2026-01-01T00:00:00.000Z', null],
        ['GF-4', 'GF', 'review', '2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z'],
      ] as const;
      for (const [id, project, status, created, archived] of rows)
        db.sqlite
          .prepare(
            `INSERT INTO items
          (id, project_key, type, title, status, archived_at, version, created_at, updated_at)
          VALUES (?, ?, 'Epic', ?, ?, ?, 1, ?, ?)`,
          )
          .run(id, project, id, status, archived, created, created);
      // A Jira-imported epic participates in the same bootstrap order.
      db.sqlite.prepare("UPDATE items SET imported = 1 WHERE id = 'GF-1'").run();
      const before = db.sqlite.prepare('SELECT id, status FROM items ORDER BY id').all();

      migrateDb(db);
      const ranked = db.sqlite
        .prepare('SELECT epic_id, rank, promoted_inbox FROM roadmap_entries ORDER BY rank')
        .all();
      expect(ranked).toEqual([
        { epic_id: 'DKT-1', rank: 1, promoted_inbox: 0 },
        { epic_id: 'GF-1', rank: 2, promoted_inbox: 0 },
        { epic_id: 'DKT-2', rank: 3, promoted_inbox: 0 },
      ]);
      expect(db.sqlite.prepare('SELECT id, status FROM items ORDER BY id').all()).toEqual(before);
      expect(db.sqlite.prepare('SELECT revision FROM roadmap_revision WHERE id = 1').get()).toEqual(
        { revision: 1 },
      );
      migrateDb(db);
      expect(
        db.sqlite
          .prepare('SELECT epic_id, rank, promoted_inbox FROM roadmap_entries ORDER BY rank')
          .all(),
      ).toEqual(ranked);
    } finally {
      db.sqlite.close();
    }
  });
});
