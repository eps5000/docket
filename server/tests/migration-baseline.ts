/**
 * DKT-777: a migration test proves its migration on the schema just before it. Cut the
 * journal at the migration's tag, never at an index (migrations are renumbered on merge)
 * and never "all but mine": drizzle applies only migrations newer than the last one applied,
 * so a later migration applied first makes it skip the named one without a word.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrationsFolder, type Db } from '../src/db/client.js';

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

/** A copy of `source` in `dir` with every migration before `tag`, and `tag` too when `through`. */
export function migrationsUpTo(
  dir: string,
  tag: string,
  through = false,
  source = migrationsFolder(),
): string {
  const journal = JSON.parse(
    readFileSync(join(source, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  const at = journal.entries.findIndex((entry) => entry.tag === tag);
  if (at < 0) throw new Error(`No migration ${tag} in ${source}`);
  journal.entries = journal.entries.slice(0, at + (through ? 1 : 0));
  const target = join(dir, `${through ? 'through' : 'before'}-${tag}`);
  mkdirSync(join(target, 'meta'), { recursive: true });
  for (const entry of journal.entries)
    copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

const lastApplied = (db: Db): number | null => {
  const table = db.sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!table) return null;
  const row = db.sqlite.prepare('SELECT MAX(created_at) AS at FROM __drizzle_migrations').get() as {
    at: number | null;
  };
  return row.at === null ? null : Number(row.at);
};

/** Apply every migration before `tag` (`dir` is a temp folder): the schema `tag` meets. */
export function migrateBefore(db: Db, dir: string, tag: string, source = migrationsFolder()): void {
  const named = lastOf(migrationsUpTo(dir, tag, true, source));
  const at = lastApplied(db);
  if (at !== null && at >= named.folderMillis)
    throw new Error(`${tag}: a migration at or after it is already applied`);
  apply(db, migrationsUpTo(dir, tag, false, source));
}

/** Apply `tag` on the schema before it, and fail unless it ran. */
export function migrateThrough(
  db: Db,
  dir: string,
  tag: string,
  source = migrationsFolder(),
): void {
  const folder = migrationsUpTo(dir, tag, true, source);
  const named = lastOf(folder);
  const at = lastApplied(db);
  if (at !== null && at >= named.folderMillis)
    throw new Error(
      `${tag} would be skipped: a migration from ${at} is already applied, and drizzle applies only migrations newer than the last one`,
    );
  apply(db, folder);
  const ran = db.sqlite
    .prepare('SELECT 1 FROM __drizzle_migrations WHERE hash = ? AND created_at = ?')
    .get(named.hash, named.folderMillis);
  if (!ran) throw new Error(`${tag} was not applied`);
}

/** Migrate with foreign keys off, as `migrateDb` does, then restore them. */
function apply(db: Db, folder: string): void {
  const wasOn = db.sqlite.pragma('foreign_keys', { simple: true }) === 1;
  db.sqlite.pragma('foreign_keys = OFF');
  try {
    migrate(drizzle(db.sqlite), { migrationsFolder: folder });
  } finally {
    if (wasOn) db.sqlite.pragma('foreign_keys = ON');
  }
}

/** The last migration in `folder`: the named one, in a folder cut through it. */
const lastOf = (folder: string) => readMigrationFiles({ migrationsFolder: folder }).at(-1)!;
