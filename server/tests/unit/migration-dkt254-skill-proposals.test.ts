import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrateDb, openDb } from '../../src/db/client.js';
import { insertProject, tempDir } from '../helpers.js';
import { migrateBefore, migrateThrough } from '../migration-baseline.js';

it('migrates an existing pending proposal and permits an explicit withdrawal', () => {
  const tmp = tempDir('dkt254-migration-');
  const db = openDb(join(tmp.dir, 'docket.db'));
  try {
    db.sqlite.pragma('foreign_keys = OFF');
    migrateBefore(db, tmp.dir, '0061_dkt254_skill_proposals');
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

    migrateThrough(db, tmp.dir, '0061_dkt254_skill_proposals');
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
