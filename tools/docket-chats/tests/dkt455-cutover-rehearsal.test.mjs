import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));
const Database = require('better-sqlite3');
const exec = promisify(execFile);
const script = resolve('tools/dkt455-cutover-rehearsal.mjs');

test('a seeded database copy switches both ways without changing run, claim, brief or event counts', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'dkt455-seeded-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'copy.sqlite');
  const db = new Database(file);
  db.exec(`CREATE TABLE worker_settings (project_key TEXT PRIMARY KEY, started_by TEXT NOT NULL);
    CREATE TABLE items (id TEXT PRIMARY KEY, project_key TEXT);
    CREATE TABLE runs (id TEXT PRIMARY KEY, item_id TEXT, is_lead INTEGER, state TEXT);
    CREATE TABLE documents (id TEXT PRIMARY KEY, project_key TEXT, kind TEXT);
    CREATE TABLE document_versions (id TEXT PRIMARY KEY, document_id TEXT);
    CREATE TABLE events (id INTEGER PRIMARY KEY, project_key TEXT);
    INSERT INTO worker_settings VALUES ('RCP','orca');
    INSERT INTO items VALUES ('RCP-1','RCP');
    INSERT INTO runs VALUES ('run_open','RCP-1',1,'open');
    INSERT INTO documents VALUES ('doc_brief','RCP','brief');
    INSERT INTO document_versions VALUES ('v1','doc_brief');
    INSERT INTO events VALUES (1,'RCP');`);
  db.close();
  const { stdout } = await exec(process.execPath, [script, file, 'RCP']);
  const result = JSON.parse(stdout);
  assert.deepEqual(result.before, result.after);
  assert.deepEqual(result.before, { runs: 1, claims: 1, briefs: 1, events: 1 });
  assert.equal(result.switched_to, 'docket');
  assert.equal(result.switched_back, 'orca');
  const check = new Database(file, { readonly: true });
  assert.equal(
    check.prepare("SELECT started_by FROM worker_settings WHERE project_key='RCP'").get()
      .started_by,
    'orca',
  );
  check.close();
});
