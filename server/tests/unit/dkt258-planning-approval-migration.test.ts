import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

const migration = fileURLToPath(
  new URL('../../src/db/migrations/0047_planning_approvals.sql', import.meta.url),
);

describe('DKT-258 planning approval cutover migration', () => {
  it('marks only epics already in Planning or later and cascades the legacy cohort', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys = ON');
      db.exec(`
        CREATE TABLE items (id text PRIMARY KEY, type text, status text);
        CREATE TABLE events (seq integer PRIMARY KEY);
        CREATE TABLE questions (id text PRIMARY KEY);
        CREATE TABLE decision_records (id text PRIMARY KEY);
        CREATE TABLE workflow_meta (key text PRIMARY KEY, value text NOT NULL);
        INSERT INTO items VALUES ('EP-OLD-PLAN', 'Epic', 'planning');
        INSERT INTO items VALUES ('EP-OLD-BUILD', 'Epic', 'progress');
        INSERT INTO items VALUES ('EP-OLD-INBOX', 'Epic', 'inbox');
        INSERT INTO items VALUES ('TK-OLD', 'Implementation', 'progress');
        INSERT INTO events VALUES (17);
      `);
      for (const statement of readFileSync(migration, 'utf8').split('--> statement-breakpoint'))
        if (statement.trim()) db.exec(statement);
      expect(
        db
          .prepare("SELECT value FROM workflow_meta WHERE key = 'planning_approval_cutover_seq'")
          .get(),
      ).toEqual({ value: '17' });
      expect(
        db.prepare('SELECT epic_id FROM planning_approval_legacy_epics ORDER BY epic_id').all(),
      ).toEqual([{ epic_id: 'EP-OLD-BUILD' }, { epic_id: 'EP-OLD-PLAN' }]);
      db.prepare("INSERT INTO items VALUES ('EP-NEW', 'Epic', 'planning')").run();
      db.prepare("UPDATE items SET status = 'planning' WHERE id = 'EP-OLD-INBOX'").run();
      expect(
        db
          .prepare("SELECT 1 FROM planning_approval_legacy_epics WHERE epic_id = 'EP-OLD-INBOX'")
          .get(),
      ).toBeUndefined();
      expect(
        db.prepare("SELECT 1 FROM planning_approval_legacy_epics WHERE epic_id = 'EP-NEW'").get(),
      ).toBeUndefined();
      expect(db.prepare('SELECT count(*) AS n FROM planning_approval_legacy_epics').get()).toEqual({
        n: 2,
      });
      db.prepare("DELETE FROM items WHERE id = 'EP-OLD-PLAN'").run();
      expect(db.prepare('SELECT epic_id FROM planning_approval_legacy_epics').all()).toEqual([
        { epic_id: 'EP-OLD-BUILD' },
      ]);
    } finally {
      db.close();
    }
  });
});
