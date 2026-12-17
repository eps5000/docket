/** DKT-776: upgrade a disposable copy containing decisions written before agent_version. */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb } from '../../src/db/client.js';
import { decisionById } from '../../src/domain/decisions.js';
import { insertProject, tempDir, type TempDir } from '../helpers.js';

let temp: TempDir | undefined;
afterEach(() => temp?.cleanup());

it('backfills each existing agent version from its stored version without changing its read', async () => {
  temp = tempDir('docket-dkt776-migrate-');
  const source = migrationsFolder();
  const prior = join(temp.dir, 'prior-migrations');
  mkdirSync(join(prior, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  const own = journal.entries.findIndex(({ tag }) => tag.endsWith('_dkt776_agent_version'));
  expect(own).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, own);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
  writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));

  const original = openDb(join(temp.dir, 'original.db'));
  const copyPath = join(temp.dir, 'upgrade-copy.db');
  try {
    migrate(drizzle(original.sqlite), { migrationsFolder: prior });
    insertProject(original, 'RCP');
    const insert = original.sqlite.prepare(`INSERT INTO decision_records
      (id, project_key, scope_kind, title, decision_md, authority, author, status,
       version, created_at, updated_at) VALUES (?, 'RCP', 'project', ?, ?, 'owner', 'Owner',
       'active', ?, '2026-12-16T00:00:00Z', '2026-12-16T00:00:00Z')`);
    insert.run('dec_prior_1', 'First rule', 'First rule.', 1);
    insert.run('dec_prior_7', 'Older rule', 'Older rule.', 7);
    await original.sqlite.backup(copyPath);
    const copy = openDb(copyPath);
    try {
      migrateDb(copy);
      const rows = copy.sqlite
        .prepare('SELECT id, version, agent_version FROM decision_records ORDER BY id')
        .all() as { id: string; version: number; agent_version: number }[];
      expect(rows).toEqual([
        { id: 'dec_prior_1', version: 1, agent_version: 1 },
        { id: 'dec_prior_7', version: 7, agent_version: 7 },
      ]);
      for (const row of rows) expect(decisionById(copy, row.id, true)?.version).toBe(row.version);
      expect(
        original.sqlite
          .prepare('PRAGMA table_info(decision_records)')
          .all()
          .some((column) => (column as { name: string }).name === 'agent_version'),
      ).toBe(false);
    } finally {
      copy.sqlite.close();
    }
  } finally {
    original.sqlite.close();
  }
});
