/**
 * DKT-753: the resource_register rebuild keeps every row of every kind, the requests that point at
 * them and every index, and adds the kinds box and remote_worktree, which alone may lack a run.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, openDb, type Db } from '../../src/db/client.js';
import { insertItem, insertProject, tempDir, type TempDir } from '../helpers.js';

const KINDS = [
  'worktree',
  'worker',
  'process',
  'port',
  'container',
  'temp_dir',
  'dev_server',
  'session',
  'other',
];
const STATES = ['pending', 'active', 'unknown', 'failed', 'released'];
const CUSTODY = ['exact', 'declared', 'held'];
const at = '2026-12-15T10:00:00.000Z';

/** Every migration before DKT-753's. */
function before(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'before-dkt753');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  // Only those before it: a later one applied first would make the migrator skip this one.
  const own = journal.entries.findIndex(({ tag }) => tag.endsWith('_dkt753_register_kinds'));
  journal.entries = journal.entries.slice(0, own);
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(target, `${tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify(journal));
  return target;
}

function insertRow(db: Db, row: Record<string, unknown>) {
  const names = Object.keys(row);
  db.sqlite
    .prepare(
      `INSERT INTO resource_register (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`,
    )
    .run(...Object.values(row));
}

/** A row of each kind, in turn through every state and custody, every optional column filled. */
function seed(db: Db) {
  insertProject(db, 'RCP');
  insertItem(db, { id: 'RCP-1', status: 'done' });
  insertItem(db, { id: 'RCP-2', status: 'progress' });
  const run = db.sqlite.prepare(
    `INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
     VALUES (?,?,'codex',1,?,?,'session',?,?,?)`,
  );
  run.run('run_a', 'RCP-1', 'finished', at, at, at, at);
  run.run('run_b', 'RCP-2', 'open', at, at, at, at);
  KINDS.forEach((kind, n) => {
    const odd = n % 2 === 1;
    insertRow(db, {
      id: `rrg_${kind}`,
      request_key: `request_${kind}`,
      request_hash: `hash_${n}`,
      kind,
      state: STATES[n % STATES.length],
      custody: CUSTODY[n % CUSTODY.length],
      item_id: odd ? 'RCP-2' : 'RCP-1',
      run_id: odd ? 'run_b' : 'run_a',
      pending_transfer_key: n === 2 ? 'transfer_pending_1' : null,
      dispatch_id: odd ? `dp_${n}` : null,
      host_id: 'local',
      identity_key: odd ? `identity_${n}` : null,
      identity: odd ? JSON.stringify({ kind, host: 'local', n }) : null,
      receipt_boundary: n % 3 ? 'after_start' : 'before_use',
      lease_holder: odd ? 'run_b' : 'run_a',
      lease_expires_at: at,
      observed_at: odd ? at : null,
      observation_source: odd ? 'host' : null,
      measure_bytes: odd ? 1000 * n : null,
      measure_at: odd ? at : null,
      hold_reason: n === 4 ? 'Held for triage' : null,
      released_at: STATES[n % STATES.length] === 'released' ? at : null,
      version: n + 1,
      created_at: at,
      updated_at: at,
    });
  });
  db.sqlite
    .prepare(
      `INSERT INTO resource_transfer_requests (id,resource_id,request_key,request_hash,from_run_id,target_run_id,lease_seconds,state,created_at,updated_at)
       VALUES ('rrq_1','rrg_process','transfer_pending_1','h','run_a','run_b',600,'pending',?,?)`,
    )
    .run(at, at);
  db.sqlite
    .prepare(
      `INSERT INTO resource_renewal_requests (id,resource_id,request_key,request_hash,lease_expires_at,created_at,updated_at)
       VALUES ('rrn_1','rrg_worker','renew_1','h',?,?,?)`,
    )
    .run(at, at, at);
}

const rows = (db: Db, table: string) =>
  db.sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
const schemaOf = (db: Db, type: string, table: string) =>
  db.sqlite
    .prepare('SELECT name, sql FROM sqlite_master WHERE type = ? AND tbl_name = ? ORDER BY name')
    .all(type, table) as { name: string; sql: string | null }[];
const indexColumns = (db: Db) =>
  (
    db.sqlite.prepare('PRAGMA index_list(resource_register)').all() as {
      name: string;
      unique: number;
    }[]
  )
    .map((index) => ({
      name: index.name,
      unique: index.unique,
      columns: (
        db.sqlite.prepare(`PRAGMA index_info(${index.name})`).all() as { name: string }[]
      ).map((c) => c.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
const CHILDREN = ['resource_transfer_requests', 'resource_renewal_requests'];
/** The register's own definition: its columns, foreign keys and table SQL past the table's name. */
const definition = (db: Db) => ({
  columns: db.sqlite.prepare('PRAGMA table_info(resource_register)').all(),
  keys: db.sqlite.prepare('PRAGMA foreign_key_list(resource_register)').all(),
  sql: (schemaOf(db, 'table', 'resource_register')[0]?.sql ?? '').replace(/^[^(]*\(/, '('),
});
/** The only changes 0089 may make to that definition. */
function expectedAfter(was: ReturnType<typeof definition>) {
  const kinds = "'session', 'other'))";
  return {
    columns: (was.columns as { name: string; notnull: number }[]).map((column) =>
      column.name === 'run_id' ? { ...column, notnull: 0 } : column,
    ),
    keys: was.keys,
    sql: was.sql
      .replace('`run_id` text NOT NULL,', '`run_id` text,')
      .replace(
        kinds,
        `'session', 'other', 'box', 'remote_worktree')),\n\tCONSTRAINT "resource_register_run_kind" CHECK(run_id IS NOT NULL OR kind IN ('box', 'remote_worktree'))`,
      ),
  };
}

describe('DKT-753 resource register migration', () => {
  let tmp: TempDir | undefined;
  afterEach(() => tmp?.cleanup());

  it('keeps every row of every kind, the requests on them and every index, and adds the box kinds', () => {
    tmp = tempDir('docket-dkt753-migrate-');
    const db = openDb(join(tmp.dir, 'docket.db'));
    try {
      migrate(drizzle(db.sqlite), { migrationsFolder: before(tmp.dir) });
      seed(db);
      const was = {
        register: rows(db, 'resource_register'),
        definition: definition(db),
        children: CHILDREN.map((table) => rows(db, table)),
        indexes: schemaOf(db, 'index', 'resource_register'),
        columns: indexColumns(db),
        childSchema: CHILDREN.map((table) => [
          schemaOf(db, 'table', table),
          schemaOf(db, 'index', table),
        ]),
      };
      expect(was.register).toHaveLength(KINDS.length);
      expect(was.columns.map((index) => index.name)).toEqual([
        'resource_register_identity',
        'resource_register_item',
        'resource_register_request',
        'resource_register_run',
        // The primary key's own index.
        'sqlite_autoindex_resource_register_1',
      ]);

      migrateDb(db);

      expect(rows(db, 'resource_register')).toEqual(was.register);
      // Review 1 B1: every column, foreign key and check stays, but for the run and the kinds.
      expect(was.definition.sql).toContain('ON DELETE restrict');
      expect(was.definition.sql).toContain('"resource_register_state"');
      expect(definition(db)).toEqual(expectedAfter(was.definition));
      expect(CHILDREN.map((table) => rows(db, table))).toEqual(was.children);
      expect(
        CHILDREN.map((table) => [schemaOf(db, 'table', table), schemaOf(db, 'index', table)]),
      ).toEqual(was.childSchema);
      // Every index as it was, by name, columns and SQL, plus one on dispatch_id.
      const dispatchIndex = {
        name: 'resource_register_dispatch',
        unique: 0,
        columns: ['dispatch_id'],
      };
      expect(indexColumns(db)).toEqual(
        [...was.columns, dispatchIndex].sort((a, b) => a.name.localeCompare(b.name)),
      );
      expect(
        schemaOf(db, 'index', 'resource_register').filter(
          (index) => index.name !== 'resource_register_dispatch',
        ),
      ).toEqual(was.indexes);
      expect(db.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      // A transfer still cascades with its resource, so the foreign key still points at the table.
      db.sqlite.pragma('foreign_keys = ON');
      db.sqlite.prepare("DELETE FROM resource_register WHERE id = 'rrg_process'").run();
      expect(rows(db, 'resource_transfer_requests')).toEqual([]);

      const fresh = (kind: string, run: string | null) =>
        insertRow(db, {
          id: `rrg_new_${kind}`,
          request_key: `request_new_${kind}`,
          request_hash: '',
          kind,
          state: 'active',
          custody: 'exact',
          item_id: 'RCP-2',
          run_id: run,
          dispatch_id: 'dp_box',
          host_id: 'fake',
          receipt_boundary: 'after_start',
          lease_holder: 'dp_box',
          lease_expires_at: at,
          created_at: at,
          updated_at: at,
        });
      // Only a box or a remote worktree may wait for its run.
      fresh('box', null);
      fresh('remote_worktree', null);
      expect(() => fresh('worktree', null)).toThrow(/constraint/i);
      expect(() => fresh('vm', 'run_b')).toThrow(/constraint/i);
      fresh('worktree', 'run_b');
    } finally {
      db.sqlite.close();
    }
  });
});
