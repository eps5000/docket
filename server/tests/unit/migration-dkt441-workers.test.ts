import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

it('upgrades populated data without changing prior rows and removes worker records with the project', () => {
  const tmp = tempDir('docket-workers-migration-');
  try {
    const source = migrationsFolder();
    const prior = join(tmp.dir, 'prior');
    mkdirSync(join(prior, 'meta'), { recursive: true });
    const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter(({ idx }) => idx < 68);
    for (const { tag } of journal.entries)
      copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
    writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: prior });
      insertProject(db, 'RCP');
      insertItem(db, { id: 'RCP-1', status: 'planning' });
      const priorTables = (
        db.sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations'",
          )
          .all() as { name: string }[]
      ).map(({ name }) => name);
      const before = new Map(
        priorTables.map((name) => [name, db.sqlite.prepare(`SELECT * FROM "${name}"`).all()]),
      );
      migrateDb(db);
      for (const [name, rows] of before)
        expect(db.sqlite.prepare(`SELECT * FROM "${name}"`).all(), name).toEqual(rows);
      for (const table of [
        'worker_machines',
        'dispatches',
        'worker_sessions',
        'worker_messages',
        'capacity_facts',
      ])
        expect(db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      expect(
        db.sqlite.prepare("SELECT started_by FROM worker_settings WHERE project_key = 'RCP'").get(),
      ).toEqual({ started_by: 'orca' });
      db.sqlite
        .prepare(
          "INSERT INTO worker_machines (id, project_key, name, kind, slots, sort, state) VALUES ('wm_test','RCP','This PC','local',2,0,'ready')",
        )
        .run();
      db.sqlite
        .prepare(
          "INSERT INTO dispatches (id, project_key, item_id, role, machine_id, state, reason, requested_by, created_at) VALUES ('dp_test','RCP','RCP-1','implementer','wm_test','ended','test','owner','2026-01-01T00:00:00Z')",
        )
        .run();
      db.sqlite
        .prepare(
          "INSERT INTO worker_sessions (id, dispatch_id, agent, started_at) VALUES ('ws_test','dp_test','codex','2026-01-01T00:00:00Z')",
        )
        .run();
      db.sqlite
        .prepare(
          "INSERT INTO worker_messages (id, dispatch_id, `from`, body, state, created_at) VALUES ('msg_test','dp_test','owner','hello','queued','2026-01-01T00:00:00Z')",
        )
        .run();
      db.sqlite.prepare("DELETE FROM projects WHERE key = 'RCP'").run();
      for (const table of [
        'worker_machines',
        'worker_settings',
        'dispatches',
        'worker_sessions',
        'worker_messages',
      ])
        expect(db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.sqlite.close();
    }
  } finally {
    tmp.cleanup();
  }
});
