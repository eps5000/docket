import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

/** The migrations before DKT-527's box finding (0085). */
function before(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'before-dkt527');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  // Only the migrations before it: drizzle skips one older than the last applied (DKT-608's 0088).
  const at = journal.entries.findIndex(({ tag }) => tag.endsWith('_dkt527_box_finding'));
  journal.entries = journal.entries.slice(0, at);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

describe('DKT-527 box finding migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('adds the finding to every dispatch and keeps every row and index as it was', () => {
    tmp = tempDir('docket-dkt527-migrate-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: before(tmp.dir) });
      const sql = db.sqlite;
      insertProject(db, 'RCP');
      const at = '2026-12-15T10:00:00.000Z';
      sql
        .prepare(
          "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state) VALUES ('wm_box','Box','box','{}',1,0,'ready')",
        )
        .run();
      // A dispatch in every state, with and without a box.
      const states = ['queued', 'starting', 'working', 'parked', 'ending', 'ended', 'lost'];
      states.forEach((state, n) => {
        insertItem(db, { id: `RCP-${n + 1}`, status: 'ready' });
        sql
          .prepare(
            `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,box_name,box_state,agent,state,reason,requested_by,created_at,ended_at,updated_at)
             VALUES (?,'RCP',?,'implementer','wm_box',?,?,'codex',?,'Ready','docket',?,?,?)`,
          )
          .run(
            `dp_${state}`,
            `RCP-${n + 1}`,
            n % 2 ? `docket-dp--${state}` : null,
            n % 2 ? 'created' : null,
            state,
            at,
            ['ended', 'lost'].includes(state) ? at : null,
            at,
          );
      });
      const rows = () => sql.prepare('SELECT * FROM dispatches ORDER BY id').all();
      const indexes = () =>
        sql
          .prepare(
            "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='dispatches' ORDER BY name",
          )
          .all();
      const was = rows() as Record<string, unknown>[];
      const indexed = indexes();
      expect(indexed.length).toBeGreaterThan(2);

      migrateDb(db);
      expect(rows()).toEqual(
        was.map((row) => ({ ...row, box_finding: null, box_finding_at: null })),
      );
      expect(indexes()).toEqual(indexed);
      expect(sql.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      sql
        .prepare(
          "UPDATE dispatches SET box_finding='work_not_on_origin', box_finding_at=? WHERE id='dp_lost'",
        )
        .run(at);
      expect(sql.prepare("SELECT box_finding FROM dispatches WHERE id='dp_lost'").get()).toEqual({
        box_finding: 'work_not_on_origin',
      });
    } finally {
      db.sqlite.close();
    }
  });
});
