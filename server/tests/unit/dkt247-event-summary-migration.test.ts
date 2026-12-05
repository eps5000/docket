import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

const migration = fileURLToPath(
  new URL('../../src/db/migrations/0046_workflow_golive.sql', import.meta.url),
);

describe('DKT-257 event summary migration', () => {
  it('backfills historic cursors and refreshes a question that becomes Ready-with-gaps', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE items (id text PRIMARY KEY, type text, status text, epic_id text, created_at text);
        CREATE TABLE events (seq integer PRIMARY KEY, at text, item_id text, type text, data text);
        CREATE TABLE questions (id text PRIMARY KEY, item_id text, form text);
        CREATE TABLE links (id text PRIMARY KEY, type text);
        INSERT INTO items VALUES ('EP-1', 'Epic', 'progress', NULL, '2026-01-01T00:00:00Z');
        INSERT INTO items VALUES ('EP-2', 'Epic', 'planning', NULL, '2026-01-01T00:00:00Z');
        INSERT INTO items VALUES ('TK-1', 'Implementation', 'progress', 'EP-1', '2026-01-01T00:00:00Z');
        INSERT INTO questions VALUES ('Q-1', 'EP-1', '{"ready_with_gaps":{}}');
        INSERT INTO events VALUES (1, '2026-01-02T00:00:00Z', 'EP-1', 'item.status_changed', '{"status":{"new":"progress"}}');
        INSERT INTO events VALUES (2, '2026-01-03T00:00:00Z', 'EP-1', 'document.added', '{"kind":"planning"}');
        INSERT INTO events VALUES (3, '2026-01-04T00:00:00Z', 'EP-1', 'question.asked', '{"question_id":"Q-1"}');
        INSERT INTO events VALUES (4, '2026-01-04T00:00:00Z', 'TK-1', 'item.created', NULL);
        INSERT INTO events VALUES (5, '2026-01-05T00:00:00Z', 'TK-1', 'item.updated', '{"changed":{"epic_id":{"new":"EP-1"}}}');
        INSERT INTO events VALUES (6, '2026-01-03T00:00:00Z', 'TK-1', 'item.status_changed', '{"status":{"new":"progress"}}');
      `);
      for (const statement of readFileSync(migration, 'utf8').split('--> statement-breakpoint')) {
        if (statement.trim()) db.exec(statement);
      }
      expect(db.prepare("SELECT value FROM workflow_meta WHERE key = 'golive_seq'").get()).toEqual({
        value: '6',
      });
      expect(db.prepare('SELECT epic_id FROM workflow_grandfathered').all()).toEqual([
        { epic_id: 'EP-1' },
      ]);
      expect(
        db
          .prepare(
            'SELECT first_progress_at, last_planning_change_seq, last_shape_change_seq FROM workflow_event_summary WHERE item_id = ?',
          )
          .get('EP-1'),
      ).toEqual({
        first_progress_at: '2026-01-02T00:00:00Z',
        last_planning_change_seq: 2,
        last_shape_change_seq: 2,
      });
      expect(
        db
          .prepare(
            'SELECT first_progress_at, last_join_at, last_join_epic_id FROM workflow_event_summary WHERE item_id = ?',
          )
          .get('TK-1'),
      ).toEqual({
        first_progress_at: '2026-01-03T00:00:00Z',
        last_join_at: '2026-01-05T00:00:00Z',
        last_join_epic_id: 'EP-1',
      });
      db.prepare("INSERT INTO questions VALUES ('Q-2', 'EP-1', '{}')").run();
      db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?)').run(
        7,
        '2026-01-06T00:00:00Z',
        'EP-1',
        'question.asked',
        JSON.stringify({ question_id: 'Q-2' }),
      );
      expect(
        db
          .prepare('SELECT last_planning_change_seq FROM workflow_event_summary WHERE item_id = ?')
          .get('EP-1'),
      ).toEqual({ last_planning_change_seq: 7 });
      db.prepare('UPDATE questions SET form = ? WHERE id = ?').run('{"ready_with_gaps":{}}', 'Q-2');
      expect(
        db
          .prepare(
            'SELECT last_planning_change_seq, last_shape_change_seq FROM workflow_event_summary WHERE item_id = ?',
          )
          .get('EP-1'),
      ).toEqual({ last_planning_change_seq: 2, last_shape_change_seq: 2 });
    } finally {
      db.close();
    }
  });
});
