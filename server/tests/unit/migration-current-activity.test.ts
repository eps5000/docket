import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

/** A database upgraded from the exact migration immediately before this slice. */
function beforeActivity(dir: string): string {
  const src = migrationsFolder();
  const out = join(dir, 'before-activity');
  mkdirSync(join(out, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(src, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.tag !== '0040_run_activity_assertion');
  for (const entry of journal.entries)
    copyFileSync(join(src, `${entry.tag}.sql`), join(out, `${entry.tag}.sql`));
  writeFileSync(join(out, 'meta', '_journal.json'), JSON.stringify(journal));
  return out;
}

describe('run activity assertion migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('upgrades a populated run without changing its signal, lease or status', () => {
    tmp = tempDir('docket-activity-migration-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeActivity(tmp.dir) });
      insertProject(db);
      insertItem(db, { id: 'RCP-1', status: 'progress' });
      const at = '2026-11-30T22:00:00.000Z';
      const lease = '2026-11-30T23:00:00.000Z';
      db.sqlite
        .prepare(
          `INSERT INTO runs (id, item_id, client, label, is_lead, state,
            last_signal_at, last_signal_kind, lease_expires_at, version, created_at, updated_at)
           VALUES ('run_1', 'RCP-1', 'codex', 'worker', 1, 'open', ?, 'session', ?, 1, ?, ?)`,
        )
        .run(at, lease, at, at);

      migrateDb(db);
      expect(
        db.sqlite
          .prepare(
            'SELECT state, last_signal_at, last_signal_kind, lease_expires_at, activity_assertion FROM runs WHERE id = ?',
          )
          .get('run_1'),
      ).toEqual({
        state: 'open',
        last_signal_at: at,
        last_signal_kind: 'session',
        lease_expires_at: lease,
        activity_assertion: null,
      });
      expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.sqlite.close();
    }
  });
});
