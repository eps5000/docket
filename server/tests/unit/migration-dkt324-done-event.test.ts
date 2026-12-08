import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

it('backfills only current Done items with a latest Done event, preserving existing closure data', () => {
  const tmp = tempDir('dkt324-migrate-');
  const db = openDb(join(tmp.dir, 'docket.db'));
  try {
    const folder = join(tmp.dir, 'before-dkt324');
    mkdirSync(join(folder, 'meta'), { recursive: true });
    const source = migrationsFolder();
    const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    // A pre-DKT-324 database cannot include this migration or any later one.
    journal.entries = journal.entries.filter((entry) => entry.idx < 57);
    for (const entry of journal.entries)
      copyFileSync(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
    migrate(drizzle(db.sqlite), { migrationsFolder: folder });

    insertProject(db);
    for (const id of ['RCP-1', 'RCP-2', 'RCP-3', 'RCP-4']) insertItem(db, { id, status: 'done' });
    insertItem(db, { id: 'RCP-5', status: 'progress' });
    const first = '2026-12-08T07:56:00.000Z';
    const latest = '2026-12-08T15:57:00.000Z';
    const addDone = db.sqlite.prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
       VALUES (?, ?, 'RCP', ?, 'item.status_changed', 'Done', ?, ?)`,
    );
    addDone.run(first, 'agent', 'RCP-1', '{"status":{"old":"progress","new":"done"}}', 'm1');
    addDone.run(latest, 'agent', 'RCP-1', '{"status":{"old":"progress","new":"done"}}', 'm2');
    addDone.run(first, 'owner', 'RCP-2', '{"status":{"old":"progress","new":"done"}}', 'm3');
    addDone.run(first, 'agent', 'RCP-5', '{"status":{"old":"progress","new":"done"}}', 'm4');
    db.sqlite
      .prepare("UPDATE items SET closed_at = ?, closed_by = 'owner' WHERE id = 'RCP-3'")
      .run(first);

    migrateDb(db);
    const rows = () =>
      db.sqlite.prepare('SELECT id, status, closed_at, closed_by FROM items ORDER BY id').all() as {
        id: string;
        status: string;
        closed_at: string | null;
        closed_by: string | null;
      }[];
    const expected = [
      { id: 'RCP-1', status: 'done', closed_at: latest, closed_by: 'agent' },
      { id: 'RCP-2', status: 'done', closed_at: first, closed_by: 'owner' },
      { id: 'RCP-3', status: 'done', closed_at: first, closed_by: 'owner' },
      { id: 'RCP-4', status: 'done', closed_at: null, closed_by: null },
      { id: 'RCP-5', status: 'progress', closed_at: null, closed_by: null },
    ];
    expect(rows()).toEqual(expected);
    const beforeAgain = db.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number };
    db.sqlite.exec(readFileSync(join(source, '0057_dkt324_done_event_time.sql'), 'utf8'));
    const afterAgain = db.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number };
    expect(afterAgain.n).toBe(beforeAgain.n);
    expect(rows()).toEqual(expected);
  } finally {
    db.sqlite.close();
    tmp.cleanup();
  }
});
