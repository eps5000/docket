import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { READINESS_PLANNING_CHANGE_SQL, SHAPE_CHANGE_SQL } from '../../src/domain/readiness.js';
import { readinessPlanningFallbackSql } from '../../src/domain/epic-planning.js';

const migration = (name: string) =>
  fileURLToPath(new URL(`../../src/db/migrations/${name}.sql`, import.meta.url));
const apply = (db: Database.Database, name: string) => {
  for (const statement of readFileSync(migration(name), 'utf8').split('--> statement-breakpoint')) {
    if (statement.trim()) db.exec(statement);
  }
};

describe('DKT-626 question event migration', () => {
  it('preserves old markers and keeps every later cursor monotone and aligned with the queries', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE items (id text PRIMARY KEY, type text, status text, epic_id text, created_at text);
        CREATE TABLE events (seq integer PRIMARY KEY, at text, item_id text, type text, data text);
        CREATE TABLE questions (id text PRIMARY KEY, item_id text, form text);
        CREATE TABLE links (id text PRIMARY KEY, type text);
        INSERT INTO items VALUES ('EP-OLD', 'Epic', 'progress', NULL, '2026-01-01T00:00:00Z');
        INSERT INTO items VALUES ('EP-NEW', 'Epic', 'planning', NULL, '2026-01-01T00:00:00Z');
        INSERT INTO questions VALUES ('Q-OLD', 'EP-OLD', '{}');
        INSERT INTO events VALUES (1, '2026-01-02T00:00:00Z', 'EP-OLD', 'document.added', '{"kind":"planning"}');
        INSERT INTO events VALUES (2, '2026-01-03T00:00:00Z', 'EP-OLD', 'question.asked', '{"question_id":"Q-OLD"}');
      `);
      apply(db, '0046_workflow_golive');
      apply(db, '0063_dkt388_ready_documents');
      const cursors = (id: string) =>
        db
          .prepare(
            'SELECT last_planning_change_seq AS planning, last_shape_change_seq AS shape FROM workflow_event_summary WHERE item_id = ?',
          )
          .get(id) as { planning: number; shape: number } | undefined;
      const before = cursors('EP-OLD');
      expect(before).toEqual({ planning: 2, shape: 2 });
      apply(db, '0078_dkt626_question_events');
      expect(cursors('EP-OLD')).toEqual(before);
      db.prepare('UPDATE questions SET form = ? WHERE id = ?').run(
        '{"ready_with_gaps":{}}',
        'Q-OLD',
      );
      expect(cursors('EP-OLD')).toEqual(before);

      let seq = 3;
      const event = (type: string, data: object, item = 'EP-NEW') => {
        db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?)').run(
          seq++,
          '2026-01-04T00:00:00Z',
          item,
          type,
          JSON.stringify(data),
        );
      };
      const current = () => cursors('EP-NEW') ?? { planning: 0, shape: 0 };
      const queryCursors = () => ({
        planning: (
          db
            .prepare(
              `SELECT coalesce(max(e.seq), 0) AS seq FROM events e WHERE e.item_id = ? AND ${READINESS_PLANNING_CHANGE_SQL}`,
            )
            .get('EP-NEW') as { seq: number }
        ).seq,
        shape: (db.prepare(SHAPE_CHANGE_SQL).get('EP-NEW') as { seq: number | null }).seq ?? 0,
      });
      const aligned = () => expect(current()).toEqual(queryCursors());
      const fallbackCursor = () =>
        (
          db
            .prepare(
              `SELECT coalesce(max(e.seq), 0) AS seq FROM events e
               WHERE e.item_id = ? AND e.type IN ('document.added', 'question.asked', 'question.answered', 'question.withdrawn')
                 AND e.seq > ? AND ${readinessPlanningFallbackSql()}`,
            )
            .get('EP-NEW', 0) as { seq: number }
        ).seq;

      db.prepare('INSERT INTO questions VALUES (?, ?, ?)').run('Q-PLAIN', 'EP-NEW', '{}');
      event('question.asked', { question_id: 'Q-PLAIN' });
      event('question.answered', { question_id: 'Q-PLAIN' });
      event('question.withdrawn', { question_id: 'Q-PLAIN' });
      aligned();
      expect(current()).toEqual({ planning: 0, shape: 0 });
      expect(fallbackCursor()).toBe(0);

      db.prepare('INSERT INTO questions VALUES (?, ?, ?)').run(
        'Q-OUTCOMES',
        'EP-NEW',
        '{"form":{"kind":"confirm_outcomes"}}',
      );
      event('question.asked', { question_id: 'Q-OUTCOMES' });
      aligned();
      event('question.answered', { question_id: 'Q-OUTCOMES' });
      aligned();
      expect(fallbackCursor()).toBeLessThan(current().planning);
      db.prepare('INSERT INTO questions VALUES (?, ?, ?)').run(
        'Q-APPROVAL',
        'EP-NEW',
        '{"form":{"kind":"approve_planning_set"}}',
      );
      event('question.asked', { question_id: 'Q-APPROVAL' });
      event('question.answered', { question_id: 'Q-APPROVAL' });
      aligned();
      expect(fallbackCursor()).toBeLessThan(current().planning);
      event('question.withdrawn', { question_id: 'Q-APPROVAL' });
      aligned();
      expect(fallbackCursor()).toBe(current().planning);
      const afterApproval = current();

      db.prepare('UPDATE questions SET form = ? WHERE id = ?').run('{}', 'Q-APPROVAL');
      expect(current()).toEqual(afterApproval);
      db.prepare('INSERT INTO questions VALUES (?, ?, ?)').run(
        'Q-GAPS',
        'EP-NEW',
        '{"ready_with_gaps":{}}',
      );
      event('question.asked', { question_id: 'Q-GAPS' });
      expect(current()).toEqual(afterApproval);
      event('question.withdrawn', { question_id: 'Q-GAPS' });
      aligned();
      event('document.added', { kind: 'planning' });
      aligned();
      expect(fallbackCursor()).toBe(current().planning);
      for (const type of [
        'shared.declared',
        'checks.updated',
        'check.updated',
        'human_review.declared',
        'human_review.updated',
        'human_review.removed',
      ]) {
        event(type, {});
        aligned();
      }
      for (const field of [
        'title',
        'description_md',
        'outcome_md',
        'acceptance',
        'type',
        'epic_id',
        'known_gaps',
        'effort',
        'rollout',
      ]) {
        event('item.updated', { changed: { [field]: { old: 'A', new: 'B' } } });
        aligned();
      }
      event('link.added', { type: 'blocks' });
      aligned();
      event('link.removed', { type: 'blocks' });
      aligned();
      db.prepare("INSERT INTO links VALUES ('L-BLOCK', 'blocks')").run();
      event('link.updated', { link_id: 'L-BLOCK' });
      aligned();
      event('item.split', { moved: ['EP-NEW'] });
      aligned();
      const unchanged = current();
      event('document.added', { kind: 'planning', readiness_shape_change: 0 });
      aligned();
      event('document.added', { kind: 'claim' });
      aligned();
      event('link.added', { type: 'relates' });
      aligned();
      event('item.split', { moved: [] });
      aligned();
      expect(current()).toEqual(unchanged);
    } finally {
      db.close();
    }
  });
});
