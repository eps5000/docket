import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertProject, tempDir } from '../helpers.js';

it('DKT-426 upgrades populated chat rows with lease, settings and runner records intact', () => {
  const tmp = tempDir('docket-turn-migration-');
  try {
    const source = migrationsFolder();
    const prior = join(tmp.dir, 'prior');
    mkdirSync(join(prior, 'meta'), { recursive: true });
    const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter(({ idx }) => idx < 66);
    for (const { tag } of journal.entries)
      copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
    writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: prior });
      insertProject(db, 'RCP');
      const now = '2026-11-14T00:00:00.000Z';
      db.sqlite
        .prepare(
          "INSERT INTO chats (id,project_key,scope,role,status,totals_json,version,created_at,updated_at) VALUES ('ch_a_RCP','RCP','advisor','advisor','queued','{}',1,?,?)",
        )
        .run(now, now);
      db.sqlite
        .prepare(
          "INSERT INTO chat_turns (id,chat_id,trigger_json,state,version) VALUES ('ct_old','ch_a_RCP','[]','queued',1)",
        )
        .run();
      db.sqlite
        .prepare(
          "INSERT INTO chat_messages (id,chat_id,author,turn_id,kind,body,created_at) VALUES ('cm_old','ch_a_RCP','owner','ct_old','text','original',?)",
        )
        .run(now);
      migrateDb(db);
      expect(db.sqlite.prepare("SELECT body FROM chat_messages WHERE id = 'cm_old'").get()).toEqual(
        { body: 'original' },
      );
      expect(
        db.sqlite
          .prepare(
            "SELECT state, output_sequence, retry_count, retry_of, lease_token_hash FROM chat_turns WHERE id = 'ct_old'",
          )
          .get(),
      ).toEqual({
        state: 'queued',
        output_sequence: 0,
        retry_count: 0,
        retry_of: null,
        lease_token_hash: null,
      });
      expect(db.sqlite.prepare('SELECT count(*) AS n FROM chat_settings').get()).toEqual({ n: 0 });
      expect(db.sqlite.prepare('SELECT count(*) AS n FROM chat_runners').get()).toEqual({ n: 0 });
      expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.sqlite.close();
    }
  } finally {
    tmp.cleanup();
  }
});
