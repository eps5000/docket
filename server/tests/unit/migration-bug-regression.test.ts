import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrateDb, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { migrateBefore, migrateThrough } from '../migration-baseline.js';

describe('0059_bug_regression_gate', () => {
  it('gates existing Inbox and Planning Bugs but grandfathers a Bug past Ready', () => {
    const tmp = tempDir('docket-bug-gate-migration-');
    try {
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrateBefore(db, tmp.dir, '0059_bug_regression_gate');
        insertProject(db, 'RCP');
        for (const [id, status] of [
          ['RCP-1', 'inbox'],
          ['RCP-2', 'planning'],
          ['RCP-3', 'progress'],
        ] as const) {
          insertItem(db, { id, status });
          db.sqlite.prepare("UPDATE items SET type = 'Bug' WHERE id = ?").run(id);
        }
        migrateThrough(db, tmp.dir, '0059_bug_regression_gate');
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
