import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, migrationStatus, openDb } from '../../src/db/client.js';
import {
  expectedMigrationCount,
  insertItem,
  insertProject,
  tempDir,
  type TempDir,
} from '../helpers.js';

const stamp = '2026-12-08T00:00:00.000Z';
const oldKeys = [
  ['spt_table', 'table:decks', 'table', '["server/src/db/schema.ts"]'],
  ['spt_model', 'model:Token', 'model', '["shared/src/token.ts"]'],
  ['spt_endpoint', 'endpoint:POST /decks', 'endpoint', '["server/src/api/decks.ts"]'],
  [
    'spt_file',
    'file:server/src/db/migrations/0054_roadmap_rank.sql',
    'file',
    '["server/src/db/migrations/0054_roadmap_rank.sql"]',
  ],
  ['spt_other', 'other:workflow-notes-dkt', 'other', '[]'],
] as const;

function beforeKnockOn(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'before-knock-on');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string; idx: number }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 54);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

const rows = (db: ReturnType<typeof openDb>, table: string) =>
  db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all();

describe('0056_knock_on_parts migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('preserves registered IDs, keys, paths and declarations from an old populated database', () => {
    tmp = tempDir('docket-knock-on-migration-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeKnockOn(tmp.dir) });
      insertProject(db, 'DKT');
      insertItem(db, { id: 'DKT-1', status: 'progress' });
      const part = db.sqlite.prepare(`INSERT INTO shared_parts
        (id, project_key, key, kind, paths, single_writer, note, created_by, version, created_at, updated_at)
        VALUES (?, 'DKT', ?, ?, ?, 0, NULL, 'fixture', 1, ?, ?)`);
      const declaration = db.sqlite.prepare(`INSERT INTO item_shared_changes
        (id, item_id, part_key, change, declared_by, declared_at, created_at, updated_at)
        VALUES (?, 'DKT-1', ?, 'change', 'fixture', ?, ?, ?)`);
      for (const [id, key, kind, paths] of oldKeys) {
        part.run(id, key, kind, paths, stamp, stamp);
        declaration.run(`isc_${id}`, key, stamp, stamp, stamp);
      }
      db.sqlite
        .prepare(
          "UPDATE shared_parts SET single_writer = 1, note = 'serialized work' WHERE id = 'spt_model'",
        )
        .run();
      db.sqlite
        .prepare('UPDATE shared_parts SET archived_at = ? WHERE id = ?')
        .run(stamp, 'spt_other');
      const before = {
        parts: rows(db, 'shared_parts'),
        declarations: rows(db, 'item_shared_changes'),
      };
      expect(before.parts).toHaveLength(5);
      expect(before.declarations).toHaveLength(5);
      expect(
        (before.parts as { id: string; single_writer: number; note: string | null }[]).find(
          ({ id }) => id === 'spt_model',
        ),
      ).toMatchObject({ single_writer: 1, note: 'serialized work' });
      expect(
        (before.parts as { id: string; archived_at: string | null }[]).find(
          ({ id }) => id === 'spt_other',
        ),
      ).toMatchObject({ archived_at: stamp });
      expect(
        (before.parts as { id: string; key: string; paths: string }[]).map(({ id, key, paths }) => [
          id,
          key,
          paths,
        ]),
      ).toEqual(
        oldKeys
          .map(([id, key, , paths]) => [id, key, paths])
          .sort((a, b) => a[0]!.localeCompare(b[0]!)),
      );

      migrateDb(db);
      expect(migrationStatus(db)).toEqual({
        current: true,
        applied: expectedMigrationCount(),
        expected: expectedMigrationCount(),
      });
      expect(rows(db, 'shared_parts')).toEqual(
        (before.parts as Record<string, unknown>[]).map((part) => ({
          ...part,
          append_only: 0,
          canonical_key: null,
        })),
      );
      expect(rows(db, 'item_shared_changes')).toEqual(before.declarations);
      expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
      expect(
        (db.sqlite.pragma('index_list(shared_parts)') as { name: string }[]).map(
          ({ name }) => name,
        ),
      ).toContain('shared_parts_project_key');
      const insert = db.sqlite.prepare(`INSERT INTO shared_parts
        (id, project_key, key, kind, paths, single_writer, note, created_by, version, created_at, updated_at)
        VALUES (?, 'DKT', ?, ?, '[]', 0, NULL, 'fixture', 1, ?, ?)`);
      for (const [kind, key] of [
        ['agent_file', 'agent_file:global/skill:docket-worker'],
        ['workflow', 'workflow:DKT'],
        ['tool', 'tool:declare_shared_changes'],
        ['budget', 'budget:tool-list'],
        ['doc', 'doc:global/docs/BUILD_SPEC.md#5.21'],
      ])
        insert.run(`spt_${kind}`, key, kind, stamp, stamp);
      expect(rows(db, 'shared_parts')).toHaveLength(10);
      expect(rows(db, 'item_shared_changes')).toHaveLength(5);
      expect(() => insert.run('spt_bad', 'unknown:x', 'unknown', stamp, stamp)).toThrow();
    } finally {
      db.sqlite.close();
    }
  });
});
