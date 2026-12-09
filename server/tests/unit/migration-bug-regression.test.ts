import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

describe('0059_bug_regression_gate', () => {
  it('gates existing Inbox and Planning Bugs but grandfathers a Bug past Ready', () => {
    const tmp = tempDir('docket-bug-gate-migration-');
    try {
      const src = migrationsFolder();
      const prior = join(tmp.dir, 'before-0059');
      mkdirSync(join(prior, 'meta'), { recursive: true });
      const journal = JSON.parse(readFileSync(join(src, 'meta', '_journal.json'), 'utf8')) as {
        entries: { idx: number; tag: string }[];
      };
      journal.entries = journal.entries.filter((entry) => entry.idx < 59);
      for (const entry of journal.entries)
        copyFileSync(join(src, `${entry.tag}.sql`), join(prior, `${entry.tag}.sql`));
      writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));

      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        insertProject(db, 'RCP');
        for (const [id, status] of [
          ['RCP-1', 'inbox'],
          ['RCP-2', 'planning'],
          ['RCP-3', 'progress'],
        ] as const) {
          insertItem(db, { id, status });
          db.sqlite.prepare("UPDATE items SET type = 'Bug' WHERE id = ?").run(id);
        }
        migrateDb(db);
        const rows = db.sqlite
          .prepare('SELECT id, regression_gate FROM items ORDER BY id')
          .all() as { id: string; regression_gate: number }[];
        expect(rows).toEqual([
          { id: 'RCP-1', regression_gate: 1 },
          { id: 'RCP-2', regression_gate: 1 },
          { id: 'RCP-3', regression_gate: 0 },
        ]);
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
  });
});
