import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrateDb, openDb } from '../../src/db/client.js';
import { insertProject, tempDir } from '../helpers.js';
import { migrateBefore, migrateThrough } from '../migration-baseline.js';

it('DKT-426 upgrades populated chat rows with lease, settings and runner records intact', () => {
  const tmp = tempDir('docket-turn-migration-');
  try {
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrateBefore(db, tmp.dir, '0066_dkt426_turn_queue');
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
      migrateThrough(db, tmp.dir, '0066_dkt426_turn_queue');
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
