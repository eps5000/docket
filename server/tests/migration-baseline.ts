/**
 * DKT-777 RED: the old pattern, kept as the helper's first shape. It applies every
 * migration except the named one, then the whole folder, and checks nothing.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { migrationsFolder, type Db } from '../src/db/client.js';

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
}

export function migrationsUpTo(
  dir: string,
  tag: string,
  through = false,
  source = migrationsFolder(),
): string {
  const journal = JSON.parse(
    readFileSync(join(source, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  if (!through) journal.entries = journal.entries.filter((entry) => entry.tag !== tag);
  const target = join(dir, `${through ? 'through' : 'before'}-${tag}`);
  mkdirSync(join(target, 'meta'), { recursive: true });
  for (const entry of journal.entries)
    copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

export function migrateBefore(db: Db, dir: string, tag: string, source = migrationsFolder()): void {
  migrate(drizzle(db.sqlite), { migrationsFolder: migrationsUpTo(dir, tag, false, source) });
}

export function migrateThrough(
  db: Db,
  dir: string,
  tag: string,
  source = migrationsFolder(),
): void {
  migrate(drizzle(db.sqlite), { migrationsFolder: migrationsUpTo(dir, tag, true, source) });
}
