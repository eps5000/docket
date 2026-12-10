import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertProject, tempDir } from '../helpers.js';

it('migrates an existing pending proposal and permits an explicit withdrawal', () => {
  const tmp = tempDir('dkt254-migration-');
  const db = openDb(join(tmp.dir, 'docket.db'));
  try {
    const source = migrationsFolder();
    const old = join(tmp.dir, 'old-migrations');
    mkdirSync(join(old, 'meta'), { recursive: true });
    const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
      entries: { tag: string; idx: number }[];
    };
    // Everything before 0061, so later migrations (DKT-365's 0062) run after it.
    journal.entries = journal.entries.filter((e) => e.idx < 61);
    for (const entry of journal.entries) {
      copyFileSync(join(source, `${entry.tag}.sql`), join(old, `${entry.tag}.sql`));
    }
    writeFileSync(join(old, 'meta', '_journal.json'), JSON.stringify(journal));
    db.sqlite.pragma('foreign_keys = OFF');
    migrate(drizzle(db.sqlite), { migrationsFolder: old });
    db.sqlite.pragma('foreign_keys = ON');
    insertProject(db, 'RCP');
    const now = '2026-12-09T00:00:00.000Z';
    db.sqlite
      .prepare(
        `INSERT INTO agent_file_proposals
        (id, project_key, file_key, content, reason, proposed_by, state, created_at, updated_at)
        VALUES (?, 'RCP', 'skill:docket-worker', '# Worker', 'Earlier proposal', 'claude', 'pending', ?, ?)`,
      )
      .run('afp_old', now, now);

    migrateDb(db);
    const row = db.sqlite
      .prepare(
        'SELECT state, reason, project_override, proposed_session_id FROM agent_file_proposals WHERE id = ?',
      )
      .get('afp_old');
    expect(row).toEqual({
      state: 'pending',
      reason: 'Earlier proposal',
      project_override: null,
      proposed_session_id: null,
    });
    db.sqlite
      .prepare(
        `UPDATE agent_file_proposals SET state = 'withdrawn', decided_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(now, now, 'afp_old');
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.sqlite.close();
    tmp.cleanup();
  }
});
