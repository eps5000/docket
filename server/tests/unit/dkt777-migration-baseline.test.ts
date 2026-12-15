/**
 * DKT-777: a migration test must prove its own migration even after a later one merges.
 * A temp journal gets one migration after the real last one. Applying "all but mine" first
 * lets drizzle skip the named migration silently; the shared helper applies it, or says so.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrationsFolder, openDb, type Db } from '../../src/db/client.js';
import { tempDir, type TempDir } from '../helpers.js';
import { migrateBefore, migrateThrough, migrationsUpTo } from '../migration-baseline.js';

interface Journal {
  entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
}

/** The real migrations plus one later migration, as when another ticket's migration merges. */
function withLaterMigration(dir: string): { source: string; named: string; later: string } {
  const real = migrationsFolder();
  const source = join(dir, 'source');
  mkdirSync(join(source, 'meta'), { recursive: true });
  for (const file of readdirSync(real).filter((name) => name.endsWith('.sql')))
    copyFileSync(join(real, file), join(source, file));
  const journal = JSON.parse(readFileSync(join(real, 'meta', '_journal.json'), 'utf8')) as Journal;
  const last = journal.entries.at(-1)!;
  const idx = last.idx + 1;
  const later = `${String(idx).padStart(4, '0')}_dkt777_later`;
  journal.entries.push({ ...last, idx, when: last.when + 1_000, tag: later });
  writeFileSync(join(source, `${later}.sql`), 'CREATE TABLE `dkt777_later` (`id` integer);');
  writeFileSync(join(source, 'meta', '_journal.json'), JSON.stringify(journal));
  return { source, named: last.tag, later };
}

const applied = (db: Db, source: string, tag: string): boolean => {
  const files = readMigrationFiles({ migrationsFolder: source });
  const journal = JSON.parse(
    readFileSync(join(source, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  const file = files[journal.entries.findIndex((entry) => entry.tag === tag)]!;
  return !!db.sqlite
    .prepare('SELECT 1 FROM __drizzle_migrations WHERE hash = ? AND created_at = ?')
    .get(file.hash, file.folderMillis);
};

/** The old pattern: apply every migration except the one under test, then all of them. */
function allButMine(db: Db, dir: string, source: string, named: string): void {
  const folder = join(dir, 'all-but-mine');
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(
    readFileSync(join(source, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  journal.entries = journal.entries.filter((entry) => entry.tag !== named);
  for (const entry of journal.entries)
    copyFileSync(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  migrate(drizzle(db.sqlite), { migrationsFolder: folder });
}

describe('DKT-777 migration baseline', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('the old "all but mine" pattern skips the named migration once a later one exists', () => {
    tmp = tempDir('docket-dkt777-');
    const { source, named, later } = withLaterMigration(tmp.dir);
    const db = openDb(join(tmp.dir, 'old.db'));
    try {
      allButMine(db, tmp.dir, source, named);
      migrate(drizzle(db.sqlite), { migrationsFolder: source });
      expect(applied(db, source, later)).toBe(true);
      expect(applied(db, source, named)).toBe(false);
    } finally {
      db.sqlite.close();
    }
  });

  it('the helper applies the named migration on the schema before it, and nothing after it', () => {
    tmp = tempDir('docket-dkt777-');
    const { source, named, later } = withLaterMigration(tmp.dir);
    const db = openDb(join(tmp.dir, 'helper.db'));
    try {
      migrateBefore(db, tmp.dir, named, source);
      expect(applied(db, source, named)).toBe(false);
      migrateThrough(db, tmp.dir, named, source);
      expect(applied(db, source, named)).toBe(true);
      expect(applied(db, source, later)).toBe(false);
    } finally {
      db.sqlite.close();
    }
  });

  it('the helper fails loudly when a later migration would make drizzle skip the named one', () => {
    tmp = tempDir('docket-dkt777-');
    const { source, named } = withLaterMigration(tmp.dir);
    const db = openDb(join(tmp.dir, 'loud.db'));
    try {
      allButMine(db, tmp.dir, source, named);
      expect(() => migrateThrough(db, tmp!.dir, named, source)).toThrow(/would be skipped/);
      expect(() => migrateBefore(db, tmp!.dir, named, source)).toThrow(/already applied/);
      expect(() => migrationsUpTo(tmp!.dir, '9999_no_such_migration', false, source)).toThrow(
        /No migration 9999_no_such_migration/,
      );
    } finally {
      db.sqlite.close();
    }
  });
});
