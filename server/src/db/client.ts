/**
 * Opening the database and running migrations (BUILD_SPEC §2; MCP_SPEC §9).
 * better-sqlite3 is synchronous: handlers run on the main thread and never
 * await inside a transaction. Writes use BEGIN IMMEDIATE, and a busy lock
 * waits up to 5 s before the write path reports `unavailable`.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { bindBoxInstance } from '../domain/box-instance.js';
import * as schema from './schema.js';

export const BUSY_TIMEOUT_MS = 5_000;

export interface Db {
  sqlite: Database.Database;
  orm: BetterSQLite3Database<typeof schema>;
  path: string;
}

export interface OpenOptions {
  busyTimeoutMs?: number;
  /** DKT-789: this Docket's instance, read once at startup, for the box reads' `docket_own_box`. */
  instance?: string;
}

export function openDb(path: string, opts: OpenOptions = {}): Db {
  const sqlite = new Database(path);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma(`busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs ?? BUSY_TIMEOUT_MS))}`);
  bindBoxInstance(sqlite, opts.instance);
  return { sqlite, orm: drizzle(sqlite, { schema }), path };
}

/**
 * The migrations folder. In the workspace this module runs from src/db, next
 * to migrations/; built, it runs from dist/db and the SQL ships in
 * src/db/migrations (package.json "files").
 */
export function migrationsFolder(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, 'migrations'), join(here, '..', '..', 'src', 'db', 'migrations')];
  const found = candidates.find((dir) => existsSync(join(dir, 'meta', '_journal.json')));
  if (!found) throw new Error(`Migrations folder not found (looked in ${candidates.join(', ')})`);
  return found;
}

/**
 * Apply pending migrations.
 *
 * Drizzle runs them all in one transaction, where `PRAGMA foreign_keys` is a
 * no-op, so a migration that rebuilds a parent table (SQLite's only way to
 * change a CHECK constraint; 0002 rebuilds `runs` and `documents`) would fire
 * the children's ON DELETE actions on `DROP TABLE`. Foreign keys are
 * therefore off for the migration run, as SQLite's table-rebuild procedure
 * prescribes, and `PRAGMA foreign_key_check` must come back clean before
 * they're turned on again.
 */
export interface MigrationOptions {
  now?: string;
  log?: (line: string) => void;
}

interface FilePart {
  id: string;
  project_key: string;
  key: string;
  paths: string;
  single_writer: number;
  created_at: string;
}

/** Exact file aliases share a registry identity. Broad and directory parts keep theirs. */
function reconcileFileAliases(db: Db, now: string): { path: string; items: string[] }[] {
  const rows = db.sqlite
    .prepare(
      "SELECT id, project_key, key, paths, single_writer, created_at FROM shared_parts WHERE kind = 'file' AND archived_at IS NULL",
    )
    .all() as FilePart[];
  const paths = rows.map((row) => {
    const registered = JSON.parse(row.paths) as string[];
    return { row, paths: registered.length ? registered : [row.key.slice(5)] };
  });
  const groups = new Map<string, FilePart[]>();
  for (const entry of paths) {
    if (entry.paths.length !== 1) continue;
    const path = entry.paths[0]!;
    if (/[?*]/.test(path)) continue;
    // An unpatterned directory is a prefix part, not a file identity.
    if (
      paths.some(
        (other) =>
          other.row.project_key === entry.row.project_key &&
          other.paths.some((candidate) => candidate.startsWith(`${path}/`)),
      )
    )
      continue;
    const group = `${entry.row.project_key}\u0000${path}`;
    groups.set(group, [...(groups.get(group) ?? []), entry.row]);
  }
  const deferred: { path: string; items: string[] }[] = [];
  db.sqlite
    .transaction(() => {
      for (const [group, parts] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
        if (parts.length < 2) continue;
        const [project, path] = group.split('\u0000') as [string, string];
        const keys = parts.map((part) => part.key);
        const marks = keys.map(() => '?').join(', ');
        const leases = db.sqlite
          .prepare(
            `SELECT id, part_key, item_id FROM part_leases WHERE project_key = ? AND part_key IN (${marks}) AND ended_at IS NULL`,
          )
          .all(project, ...keys) as { id: string; part_key: string; item_id: string }[];
        if (leases.length > 1) {
          const declarations = db.sqlite
            .prepare(
              `SELECT DISTINCT c.item_id FROM item_shared_changes c
               JOIN items i ON i.id = c.item_id
               WHERE i.project_key = ? AND c.part_key IN (${marks})`,
            )
            .all(project, ...keys) as { item_id: string }[];
          deferred.push({
            path: `${project}:${path}`,
            items: [
              ...new Set([
                ...leases.map((lease) => lease.item_id),
                ...declarations.map((row) => row.item_id),
              ]),
            ].sort(),
          });
          continue;
        }
        const canonical = [...parts].sort(
          (a, b) =>
            Number(b.key === `file:${path}`) - Number(a.key === `file:${path}`) ||
            a.created_at.localeCompare(b.created_at) ||
            a.key.localeCompare(b.key),
        )[0]!;
        if ((JSON.parse(canonical.paths) as string[]).length === 0)
          db.sqlite
            .prepare('UPDATE shared_parts SET paths = ?, updated_at = ? WHERE id = ?')
            .run(JSON.stringify([path]), now, canonical.id);
        const declarations = db.sqlite
          .prepare(
            `SELECT c.id, c.item_id, c.part_key, c.declared_at FROM item_shared_changes c
             JOIN items i ON i.id = c.item_id
             WHERE i.project_key = ? AND c.part_key IN (${marks})
             ORDER BY c.item_id, c.declared_at DESC, c.part_key DESC, c.id DESC`,
          )
          .all(project, ...keys) as {
          id: string;
          item_id: string;
          part_key: string;
          declared_at: string;
        }[];
        const winners = new Set<string>();
        for (const row of declarations) {
          if (winners.has(row.item_id))
            db.sqlite.prepare('DELETE FROM item_shared_changes WHERE id = ?').run(row.id);
          else winners.add(row.item_id);
        }
        db.sqlite
          .prepare(
            `UPDATE item_shared_changes SET part_key = ?, updated_at = ?
             WHERE item_id IN (SELECT id FROM items WHERE project_key = ?)
               AND part_key IN (${marks}) AND part_key <> ?`,
          )
          .run(canonical.key, now, project, ...keys, canonical.key);
        if (leases.length === 1 && leases[0]!.part_key !== canonical.key)
          db.sqlite
            .prepare('UPDATE part_leases SET part_key = ?, updated_at = ? WHERE id = ?')
            .run(canonical.key, now, leases[0]!.id);
        if (parts.some((part) => part.single_writer))
          db.sqlite
            .prepare('UPDATE shared_parts SET single_writer = 1, updated_at = ? WHERE id = ?')
            .run(now, canonical.id);
        for (const part of parts) {
          if (part.id === canonical.id) continue;
          db.sqlite
            .prepare(
              'UPDATE shared_parts SET canonical_key = ?, archived_at = ?, updated_at = ?, version = version + 1 WHERE id = ?',
            )
            .run(canonical.key, now, now, part.id);
        }
      }
    })
    .immediate();
  return deferred;
}

export function migrateDb(db: Db, opts: MigrationOptions = {}): void {
  const wasOn = db.sqlite.pragma('foreign_keys', { simple: true }) === 1;
  db.sqlite.pragma('foreign_keys = OFF');
  try {
    migrate(db.orm, { migrationsFolder: migrationsFolder() });
    const violations = db.sqlite.pragma('foreign_key_check') as unknown[];
    if (violations.length > 0) {
      throw new Error(
        `Migration left ${violations.length} foreign key violation(s): ${JSON.stringify(violations.slice(0, 5))}`,
      );
    }
  } finally {
    if (wasOn) db.sqlite.pragma('foreign_keys = ON');
  }
  const deferred = reconcileFileAliases(db, opts.now ?? new Date().toISOString());
  if (deferred.length && opts.log) {
    const shown = deferred
      .slice(0, 5)
      .map(
        (group) =>
          `${group.path} [${group.items.slice(0, 5).join(', ')}${group.items.length > 5 ? `, +${group.items.length - 5} more` : ''}]`,
      )
      .join('; ');
    opts.log(
      `Shared-file aliases: ${deferred.length} group(s) deferred because more than one lease is still open. ${shown}${deferred.length > 5 ? '; and more' : ''}. Release a lease or let it expire, then restart to converge them.`,
    );
  }
}

export interface MigrationStatus {
  current: boolean;
  applied: number;
  expected: number;
}

/** Whether every migration shipped with this build has been applied, and nothing newer. */
export function migrationStatus(db: Pick<Db, 'sqlite'>): MigrationStatus {
  const expected = readMigrationFiles({ migrationsFolder: migrationsFolder() });
  let applied: { hash: string }[] = [];
  const hasTable = db.sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (hasTable) {
    applied = db.sqlite
      .prepare('SELECT hash FROM __drizzle_migrations ORDER BY created_at, id')
      .all() as { hash: string }[];
  }
  const current =
    applied.length === expected.length && applied.every((row, i) => row.hash === expected[i]?.hash);
  return { current, applied: applied.length, expected: expected.length };
}

/** Run `fn` in a BEGIN IMMEDIATE transaction: it takes the write lock up front. */
export function immediate<T>(db: Db, fn: () => T): T {
  return db.sqlite.transaction(fn).immediate();
}
