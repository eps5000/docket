/** DKT-805: upgrade a disposable copy with an existing typed failed-check proposal. */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

let temp: TempDir | undefined;
afterEach(() => temp?.cleanup());

it('preserves typed proposals, their packet and FAIL evidence while admitting separate owner addenda', async () => {
  temp = tempDir('docket-dkt805-migrate-');
  const source = migrationsFolder();
  const prior = join(temp.dir, 'prior-migrations');
  mkdirSync(join(prior, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  const own = journal.entries.findIndex(({ tag }) =>
    tag.endsWith('_dkt805_legacy_packet_addendum'),
  );
  expect(own).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, own);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
  writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));

  const original = openDb(join(temp.dir, 'original.db'));
  const copyPath = join(temp.dir, 'upgrade-copy.db');
  try {
    migrate(drizzle(original.sqlite), { migrationsFolder: prior });
    insertProject(original);
    insertItem(original, { id: 'RCP-1' });
    const db = original.sqlite;
    db.prepare(
      `INSERT INTO agent_checks
      (id, item_id, position, text, state, evidence, added_by, version, created_at, updated_at)
      VALUES ('chk_one', 'RCP-1', 0, 'Measured latency', 'fail', '0.79 s', 'agent', 3, '2026-12-01', '2026-12-01')`,
    ).run();
    db.prepare(
      `INSERT INTO packets
      (id, item_id, round, content_hash, created_by, state, version, created_at, updated_at)
      VALUES ('pkt_one', 'RCP-1', 4, 'original-hash', 'agent', 'decided', 1, '2026-12-01', '2026-12-01')`,
    ).run();
    db.prepare(
      `INSERT INTO agent_checks
      (id, item_id, position, text, state, evidence, added_by, version, created_at, updated_at)
      VALUES ('chk_legacy', 'RCP-1', 1, 'Measured first words', 'fail', '26.9 s', 'agent', 2, '2026-12-01', '2026-12-01')`,
    ).run();
    db.prepare(
      `INSERT INTO packets
      (id, item_id, round, content_hash, created_by, state, version, created_at, updated_at)
      VALUES ('pkt_legacy', 'RCP-1', 3, 'legacy-hash', 'agent', 'decided', 1, '2026-12-01', '2026-12-01')`,
    ).run();
    db.prepare(
      `INSERT INTO packet_check_waivers
      (id, packet_id, check_id, packet_content_hash, proposal_hash, check_text, check_version,
       fail_evidence, gap_index, gap_text, source, created_at, updated_at)
      VALUES ('pcw_one', 'pkt_one', 'chk_one', 'original-hash', 'digest', 'Measured latency', 3,
       '0.79 s', 0, 'Measured latency gap', 'submitted', '2026-12-01', '2026-12-01')`,
    ).run();
    const before = {
      packet: db.prepare("SELECT * FROM packets WHERE id = 'pkt_one'").get(),
      check: db.prepare("SELECT * FROM agent_checks WHERE id = 'chk_one'").get(),
      proposal: db.prepare("SELECT * FROM packet_check_waivers WHERE id = 'pcw_one'").get(),
    };
    await db.backup(copyPath);
    const copy = openDb(copyPath);
    try {
      migrateDb(copy);
      const upgraded = copy.sqlite;
      expect(upgraded.prepare("SELECT * FROM packets WHERE id = 'pkt_one'").get()).toEqual(
        before.packet,
      );
      expect(upgraded.prepare("SELECT * FROM agent_checks WHERE id = 'chk_one'").get()).toEqual(
        before.check,
      );
      expect(
        upgraded.prepare("SELECT * FROM packet_check_waivers WHERE id = 'pcw_one'").get(),
      ).toEqual(before.proposal);
      upgraded
        .prepare(
          `INSERT INTO packet_check_waivers
        (id, packet_id, check_id, packet_content_hash, proposal_hash, check_text, check_version,
         fail_evidence, gap_index, gap_text, source, created_at, updated_at)
        VALUES ('pcw_addendum', 'pkt_legacy', 'chk_legacy', 'legacy-hash', 'legacy-digest', 'Measured first words', 2,
         '26.9 s', 0, 'Measured first words gap', 'owner_addendum', '2026-12-02', '2026-12-02')`,
        )
        .run();
    } finally {
      copy.sqlite.close();
    }
    expect(db.prepare("SELECT * FROM packet_check_waivers WHERE id = 'pcw_one'").get()).toEqual(
      before.proposal,
    );
  } finally {
    original.sqlite.close();
  }
});
