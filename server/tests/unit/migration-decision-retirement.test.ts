/** Migration 0044 preserves self-references with foreign keys enabled. */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { migrationsFolder, openDb } from '../../src/db/client.js';
import { insertProject, tempDir } from '../helpers.js';

it('adds decision build columns without dropping a referenced decision', () => {
  const tmp = tempDir('docket-decision-migrate-');
  const folder = join(tmp.dir, 'before-0044');
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const source = migrationsFolder();
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 43);
  for (const entry of journal.entries) {
    copyFileSync(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  const db = openDb(join(tmp.dir, 'docket.db'));
  try {
    db.sqlite.pragma('foreign_keys = OFF');
    migrate(db.orm, { migrationsFolder: folder });
    db.sqlite.pragma('foreign_keys = ON');
    insertProject(db, 'RCP');
    const at = '2026-01-01T00:00:00.000Z';
    const insert = db.sqlite.prepare(`INSERT INTO decision_records
      (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,supersedes_id,created_at,updated_at)
      VALUES (?, 'RCP', 'project', NULL, ?, 'A decision.', 'owner', 'owner', ?, ?, ?, ?)`);
    insert.run('dec_original', 'Original', 'superseded', null, at, at);
    insert.run('dec_successor', 'Successor', 'active', 'dec_original', at, at);
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);

    // Direct Drizzle migration keeps foreign keys on inside its transaction.
    migrate(db.orm, { migrationsFolder: source });
    const rows = db.sqlite
      .prepare(
        'SELECT id, supersedes_id, building_ticket_id, build_kind FROM decision_records ORDER BY id',
      )
      .all();
    expect(rows).toEqual([
      { id: 'dec_original', supersedes_id: null, building_ticket_id: null, build_kind: null },
      {
        id: 'dec_successor',
        supersedes_id: 'dec_original',
        building_ticket_id: null,
        build_kind: null,
      },
    ]);
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.sqlite.close();
    tmp.cleanup();
  }
});
