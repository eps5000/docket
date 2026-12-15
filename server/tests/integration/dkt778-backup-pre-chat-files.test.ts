import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, expect, it } from 'vitest';
import { migrationsFolder, openDb } from '../../src/db/client.js';
import { dataChecksums, runBackup } from '../../src/jobs/backup.js';
import { readTarGz } from '../../src/jobs/tar.js';
import { tempDir, type TempDir } from '../helpers.js';
import { createTestServer, type TestServer } from './harness.js';

let tmp: TempDir | undefined;
let server: TestServer | undefined;
const clock = () => new Date('2026-12-15T22:00:00.000Z');
afterEach(async () => {
  await server?.cleanup();
  server = undefined;
  tmp?.cleanup();
  tmp = undefined;
});

function setup() {
  tmp = tempDir('docket-dkt778-');
  server = createTestServer({ dataDir: join(tmp.dir, 'data') });
  return { tmp, server };
}

function databaseAt0087() {
  const { tmp } = setup();
  const source = migrationsFolder();
  const prior = join(tmp.dir, 'through-0087');
  mkdirSync(join(prior, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx <= 87);
  expect(journal.entries.at(-1)?.tag).toBe('0087_dkt527_box_finding');
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
  writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
  const db = openDb(join(tmp.dir, 'pre-0088.db'));
  migrate(drizzle(db.sqlite), { migrationsFolder: prior });
  expect(
    db.sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_attachments'")
      .get(),
  ).toBeUndefined();
  return db;
}

it('computes data checksums at migration 0087 before chat attachments exist', () => {
  const db = databaseAt0087();
  try {
    expect(dataChecksums(db.sqlite, () => null).documents.count).toBe(0);
  } finally {
    db.sqlite.close();
  }
});

it('writes and verifies a backup at migration 0087 before chat attachments exist', async () => {
  const db = databaseAt0087();
  try {
    const result = await runBackup({
      config: server!.runtime.config,
      sqlite: db.sqlite,
      clock,
      log: () => {},
      stageOnly: true,
      stageDir: join(tmp!.dir, 'stage'),
    });
    expect(result.archive_path).toMatch(/\.tar\.gz$/);
  } finally {
    db.sqlite.close();
  }
});

it('backs up and verifies chat files after migration 0088', async () => {
  const { tmp, server } = setup();
  const path = 'chat/TST/ca_test.txt';
  const bytes = Buffer.from('chat file in archive');
  const full = join(server.runtime.config.paths.docs, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  server.runtime.db.sqlite
    .prepare(
      `INSERT INTO chat_attachments
       (id,chat_id,message_id,recipient_agent,name,mime,kind,size,sha256,path,created_at)
       VALUES (?,?,NULL,NULL,?,?,?,?,?,?,?)`,
    )
    .run(
      'ca_test',
      'ch_a_TST',
      'notes.txt',
      'text/plain',
      'text',
      bytes.length,
      hash,
      path,
      clock().toISOString(),
    );
  expect(
    dataChecksums(server.runtime.db.sqlite, (file) => (file === path ? hash : null)).documents
      .count,
  ).toBe(1);
  const result = await runBackup({
    config: server.runtime.config,
    sqlite: server.runtime.db.sqlite,
    clock,
    log: () => {},
    stageOnly: true,
    stageDir: join(tmp.dir, 'stage'),
  });
  let archived: Buffer | null = null;
  await readTarGz(result.archive_path, (entry) => {
    if (entry.name !== `docs/${path}`) return null;
    const chunks: Buffer[] = [];
    return {
      write: (chunk) => void chunks.push(chunk),
      end: () => {
        archived = Buffer.concat(chunks);
      },
    };
  });
  expect(archived).toEqual(bytes);
});
