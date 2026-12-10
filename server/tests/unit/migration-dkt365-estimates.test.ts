import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

function beforeEstimates(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'before-estimates');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string; idx: number }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 61);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

describe('DKT-365 estimate migration (0062)', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('gates pre-Ready Implementation and Bug tickets and exempts the rest', () => {
    tmp = tempDir('docket-estimates-migration-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: beforeEstimates(tmp.dir) });
      insertProject(db, 'DKT');
      const rows: [string, string, string][] = [
        ['DKT-1', 'Implementation', 'inbox'],
        ['DKT-2', 'Implementation', 'planning'],
        ['DKT-3', 'Bug', 'planning'],
        ['DKT-4', 'Implementation', 'ready'],
        ['DKT-5', 'Bug', 'progress'],
        ['DKT-6', 'Design', 'planning'],
        ['DKT-7', 'Implementation', 'done'],
      ];
      for (const [id, type, status] of rows) {
        insertItem(db, { id, status });
        db.sqlite.prepare('UPDATE items SET type = ? WHERE id = ?').run(type, id);
      }
      db.sqlite
        .prepare(
          `INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at)
           VALUES ('o/r#1', 'o/r', 1, 'PR', 'b', 'merged', 'passed', 't', 't', 't', 't')`,
        )
        .run();
      migrateDb(db);
      const gates = db.sqlite
        .prepare('SELECT id, estimate_gate, estimate, estimate_baseline FROM items ORDER BY id')
        .all();
      expect(gates).toEqual([
        { id: 'DKT-1', estimate_gate: 1, estimate: null, estimate_baseline: null },
        { id: 'DKT-2', estimate_gate: 1, estimate: null, estimate_baseline: null },
        { id: 'DKT-3', estimate_gate: 1, estimate: null, estimate_baseline: null },
        { id: 'DKT-4', estimate_gate: 0, estimate: null, estimate_baseline: null },
        { id: 'DKT-5', estimate_gate: 0, estimate: null, estimate_baseline: null },
        { id: 'DKT-6', estimate_gate: 0, estimate: null, estimate_baseline: null },
        { id: 'DKT-7', estimate_gate: 0, estimate: null, estimate_baseline: null },
      ]);
      expect(db.sqlite.prepare('SELECT additions, deletions FROM github_prs').get()).toEqual({
        additions: null,
        deletions: null,
      });
      db.sqlite
        .prepare(
          `INSERT INTO github_pr_queue_events (id, pr_id, kind, at, source, created_at, updated_at)
           VALUES ('q1', 'o/r#1', 'entered', 't', 'mergify_label', 't', 't')`,
        )
        .run();
      expect(() =>
        db.sqlite
          .prepare(
            `INSERT INTO github_pr_queue_events (id, pr_id, kind, at, source, created_at, updated_at)
             VALUES ('q2', 'o/r#1', 'paused', 't', 'mergify_label', 't', 't')`,
          )
          .run(),
      ).toThrow(/CHECK/);
      db.sqlite.prepare("DELETE FROM github_prs WHERE id = 'o/r#1'").run();
      expect(db.sqlite.prepare('SELECT count(*) AS n FROM github_pr_queue_events').get()).toEqual({
        n: 0,
      });
      expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.sqlite.close();
    }
  });
});
