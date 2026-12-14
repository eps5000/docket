import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, migrationStatus, openDb } from '../../src/db/client.js';
import {
  expectedMigrationCount,
  createTestDb,
  insertItem,
  insertProject,
  tempDir,
  type TestDb,
} from '../helpers.js';

let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  insertProject(t.db, 'RCP');
});
afterEach(() => t.cleanup());

const pragma = (name: string) => t.db.sqlite.pragma(name, { simple: true });
const run = (sql: string, ...params: unknown[]) => t.db.sqlite.prepare(sql).run(...params);
const ts = '2026-11-14T00:00:00.000Z';

describe('database client', () => {
  it('keeps migration SQL in LF, so its hash matches on every checkout', () => {
    // Drizzle identifies applied migrations by a hash of the file's bytes; a CRLF checkout
    // would look like new migrations. .gitattributes forces LF; this catches a missing rule.
    const dir = migrationsFolder();
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), f).not.toContain('\r');
  });

  it('opens in WAL mode with foreign keys and a 5 s busy timeout', () => {
    expect(pragma('journal_mode')).toBe('wal');
    expect(pragma('foreign_keys')).toBe(1);
    expect(pragma('busy_timeout')).toBe(5000);
  });

  it('applies every migration, and migrating again is a no-op', () => {
    expect(expectedMigrationCount()).toBe(79); // DKT-637 recorded check assertion time
    expect(migrationStatus(t.db)).toEqual({
      current: true,
      applied: expectedMigrationCount(),
      expected: expectedMigrationCount(),
    });
    migrateDb(t.db);
    expect(migrationStatus(t.db).applied).toBe(expectedMigrationCount());
  });

  it('marks an existing DKT API compatibility ledger append-only on upgrade', () => {
    const tmp = tempDir('docket-append-only-upgrade-');
    try {
      const source = migrationsFolder();
      const prior = join(tmp.dir, 'prior');
      mkdirSync(join(prior, 'meta'), { recursive: true });
      const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
        entries: { tag: string }[];
      };
      journal.entries.pop(); // DKT-637 check assertion time
      journal.entries.pop(); // DKT-450 worker boxes
      journal.entries.pop(); // DKT-582 producer event lookup
      journal.entries.pop(); // DKT-542 reply agent
      journal.entries.pop(); // DKT-463 append-only parts
      for (const { tag } of journal.entries)
        copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
      writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        insertProject(db, 'DKT');
        db.sqlite
          .prepare(
            "INSERT INTO shared_parts (id, project_key, key, kind, paths, created_by, created_at, updated_at) VALUES ('spt_dkt398', 'DKT', 'model:Dkt398ApiCompat', 'model', '[]', 'owner', ?, ?)",
          )
          .run(ts, ts);
        migrateDb(db);
        expect(
          db.sqlite.prepare("SELECT append_only FROM shared_parts WHERE id = 'spt_dkt398'").get(),
        ).toEqual({ append_only: 1 });
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
  });

  it('marks historical agent replies read during a populated chat cursor upgrade', () => {
    const tmp = tempDir('docket-chat-cursor-upgrade-');
    try {
      const source = migrationsFolder();
      const prior = join(tmp.dir, 'prior');
      mkdirSync(join(prior, 'meta'), { recursive: true });
      const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
        entries: { tag: string }[];
      };
      journal.entries.pop(); // DKT-637 check assertion time
      journal.entries.pop(); // DKT-450 worker boxes
      journal.entries.pop(); // DKT-582 producer event lookup
      journal.entries.pop(); // DKT-542 reply agent
      journal.entries.pop(); // DKT-463 append-only parts
      journal.entries.pop(); // DKT-432 chat settings
      journal.entries.pop(); // DKT-442 nullable local slots
      journal.entries.pop(); // DKT-443 claim fields
      journal.entries.pop(); // DKT-434 read cursor
      for (const { tag } of journal.entries)
        copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
      writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        insertProject(db, 'RCP');
        db.sqlite
          .prepare(
            "INSERT INTO chats (id, project_key, scope, role, created_at, updated_at) VALUES ('ch_a_RCP', 'RCP', 'advisor', 'advisor', ?, ?)",
          )
          .run(ts, ts);
        const insert = db.sqlite.prepare(
          "INSERT INTO chat_messages (id, chat_id, author, kind, body, created_at) VALUES (?, 'ch_a_RCP', ?, 'text', 'text', ?)",
        );
        insert.run('cm_old', 'agent', '2026-12-01T10:00:00Z');
        insert.run('cm_latest', 'agent', '2026-12-01T10:01:00Z');
        insert.run('cm_owner', 'owner', '2026-12-01T10:02:00Z');
        migrateDb(db);
        expect(
          db.sqlite.prepare("SELECT last_read_message_id FROM chats WHERE id = 'ch_a_RCP'").get(),
        ).toEqual({ last_read_message_id: 'cm_latest' });
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
  });

  it('upgrades a populated 0068 database to versioned chat wakes', () => {
    insertItem(t.db, { id: 'RCP-1', status: 'progress' });
    run("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'");
    run(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
      ts,
      ts,
    );
    run(
      "INSERT INTO dispatches (id,project_key,item_id,role,state,reason,requested_by,created_at) VALUES ('dp_test','RCP','RCP-1','implementer','queued','Ready','docket',?)",
      ts,
    );
    run(
      "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_test','This PC','local',2,0)",
    );
    run("UPDATE dispatches SET machine_id = 'wm_test' WHERE id = 'dp_test'");
    run('DROP TABLE chat_wakes');
    run('DROP TABLE worker_boxes');
    run('ALTER TABLE agent_checks DROP COLUMN pass_evidence_at');
    run('ALTER TABLE chats DROP COLUMN last_read_message_id');
    for (const column of [
      'runner_id',
      'claim_request_hash',
      'lease_token_hash',
      'lease_until',
      'output_sequence',
      'output_hash',
      'process_state',
      'turn_state',
      'state_observed_at',
      'box_state',
      'box_observed_at',
      'end_outcome',
    ])
      run(`ALTER TABLE dispatches DROP COLUMN ${column}`);
    run('ALTER TABLE worker_sessions DROP COLUMN mcp_session_id');
    run('ALTER TABLE chat_settings DROP COLUMN custom_agents_json');
    run('ALTER TABLE chat_settings DROP COLUMN on_usage_limit');
    run('ALTER TABLE chat_turns DROP COLUMN agent_session_id');
    run('ALTER TABLE chat_turns DROP COLUMN reply_agent');
    run('ALTER TABLE shared_parts DROP COLUMN append_only');
    run('DROP INDEX events_producer_last_seen');
    expect(
      run(
        'DELETE FROM __drizzle_migrations WHERE created_at IN (SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 10)',
      ).changes,
    ).toBe(10);
    expect(migrationStatus(t.db).applied).toBe(expectedMigrationCount() - 10);
    migrateDb(t.db);
    expect(migrationStatus(t.db).applied).toBe(expectedMigrationCount());
    expect(
      run(
        "INSERT INTO chat_wakes (id,chat_id,event_cursor,reason,event_type,at) VALUES ('cw_test','ch_e_RCP-1',1,'wake','run.ended',?)",
        ts,
      ).changes,
    ).toBe(1);
    expect(
      t.db.sqlite.prepare("SELECT version,source_key FROM chat_wakes WHERE id='cw_test'").get(),
    ).toEqual({ version: 1, source_key: null });
    expect(t.db.sqlite.prepare("SELECT id FROM chats WHERE id='ch_e_RCP-1'").get()).toEqual({
      id: 'ch_e_RCP-1',
    });
    expect(
      t.db.sqlite
        .prepare(
          "SELECT runner_id,output_sequence,end_outcome,machine_id FROM dispatches WHERE id='dp_test'",
        )
        .get(),
    ).toEqual({ runner_id: null, output_sequence: 0, end_outcome: null, machine_id: 'wm_test' });
  });

  it('creates every BUILD_SPEC §4 table', () => {
    const tables = (
      t.db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    for (const name of [
      'projects',
      'items',
      'acceptance_criteria',
      'labels',
      'item_labels',
      'links',
      'plan_versions',
      'work_steps',
      'subagent_logs',
      'agent_checks',
      'hr_items',
      'packets',
      'packet_items',
      'packet_attachments',
      'review_decisions',
      'runs',
      'run_resources',
      'questions',
      'owner_notes',
      'commits',
      // Decision 37 (B42): acknowledgements and proposed resolutions.
      'problem_acks',
      'resolutions',
      'agent_files',
      'agent_file_versions',
      'project_workflows',
      'installs',
      'agent_file_proposals',
      'instruction_reports',
      'drift',
      'onboarding_sessions',
      'artifacts',
      'documents',
      'document_versions',
      'events',
      'chat_wakes',
      'idempotency',
      'decision_records',
      'owner_sessions',
      'settings',
      'search_fts',
    ]) {
      expect(tables, name).toContain(name);
    }
  });
});

describe('limits and enums are enforced by the schema', () => {
  it.each([
    ['a title over 200 characters', `UPDATE items SET title = '${'x'.repeat(201)}'`],
    ['an empty title', "UPDATE items SET title = ''"],
    [
      'a description over 20,000 characters',
      `UPDATE items SET description_md = '${'x'.repeat(20_001)}'`,
    ],
    ['priority 4', 'UPDATE items SET priority = 4'],
    ['negative effort', 'UPDATE items SET effort = -1'],
    ['an unknown status', "UPDATE items SET status = 'blocked'"],
    ['an unknown type', "UPDATE items SET type = 'Spike'"],
  ])('rejects %s', (_name, sql) => {
    insertItem(t.db, { id: 'RCP-1' });
    expect(() => run(sql)).toThrow(/CHECK constraint failed/);
  });

  it.each(['R', 'RECIPE', 'rcp', 'RC1'])('rejects project key %s', (key) => {
    expect(() =>
      run(
        "INSERT INTO projects (id, key, name, short_name, color, created_at, updated_at) VALUES (?, ?, 'x', 'x', '#000', ?, ?)",
        `prj_${key}`,
        key,
        ts,
        ts,
      ),
    ).toThrow(/CHECK constraint failed/);
  });

  it.each(['UI', 'ui refresh', 'x'.repeat(41)])('rejects label name %j', (name) => {
    expect(() =>
      run(
        "INSERT INTO labels (id, project_key, name, created_at, updated_at) VALUES ('lbl_1', 'RCP', ?, ?, ?)",
        name,
        ts,
        ts,
      ),
    ).toThrow(/CHECK constraint failed/);
  });

  it('rejects step text over 500 characters and decision titles over 120', () => {
    insertItem(t.db, { id: 'RCP-1' });
    expect(() =>
      run(
        "INSERT INTO hr_items (id, item_id, position, text, added_by, created_at, updated_at) VALUES ('hr_1', 'RCP-1', 0, ?, 'owner', ?, ?)",
        'x'.repeat(501),
        ts,
        ts,
      ),
    ).toThrow(/CHECK constraint failed/);
    expect(() =>
      run(
        "INSERT INTO decision_records (id, project_key, scope_kind, title, decision_md, authority, author, created_at, updated_at) VALUES ('dec_x', 'RCP', 'project', ?, 'd', 'owner', 'owner', ?, ?)",
        'x'.repeat(121),
        ts,
        ts,
      ),
    ).toThrow(/CHECK constraint failed/);
  });

  it('allows one active lead run per item', () => {
    insertItem(t.db, { id: 'RCP-1' });
    const lead = (id: string, state: string) =>
      run(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES (?, 'RCP-1', 'claude', 1, ?, ?, 'session', ?, ?)",
        id,
        state,
        ts,
        ts,
        ts,
      );
    lead('run_1', 'finished');
    lead('run_2', 'open');
    expect(() => lead('run_3', 'open')).toThrow(/UNIQUE constraint failed/);
  });

  it.each(['open', 'needs_input', 'parked'])(
    'counts a %s lead run as holding the claim (a parked run keeps it, BUILD_SPEC §5.16)',
    (state) => {
      insertItem(t.db, { id: 'RCP-1' });
      const lead = (id: string, s: string) =>
        run(
          "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES (?, 'RCP-1', 'claude', 1, ?, ?, 'session', ?, ?)",
          id,
          s,
          ts,
          ts,
          ts,
        );
      lead('run_1', state);
      expect(() => lead('run_2', 'open')).toThrow(/UNIQUE constraint failed/);
      expect(() => lead('run_3', 'parked')).toThrow(/UNIQUE constraint failed/);
    },
  );

  it('enforces the recovery enums and limits (end_reason, resource kind and label, external ≤ 2 KB, brief kind)', () => {
    insertItem(t.db, { id: 'RCP-1' });
    const runRow = (id: string, extra: string, value: unknown) =>
      run(
        `INSERT INTO runs (id, item_id, client, state, last_signal_at, last_signal_kind, created_at, updated_at, ${extra}) VALUES (?, 'RCP-1', 'claude', 'finished', ?, 'session', ?, ?, ?)`,
        id,
        ts,
        ts,
        ts,
        value,
      );
    runRow('run_ok', 'end_reason', 'service_restart');
    expect(() => runRow('run_bad', 'end_reason', 'crashed')).toThrow(/CHECK constraint failed/);
    runRow('run_ext', 'external', JSON.stringify({ orca: { a: 'x'.repeat(2_000) } }));
    expect(() =>
      runRow('run_big', 'external', JSON.stringify({ orca: { a: 'x'.repeat(2_048) } })),
    ).toThrow(/CHECK constraint failed/);
    const resource = (id: string, kind: string, label: string) =>
      run(
        "INSERT INTO run_resources (id, run_id, kind, label, locator, started_at, created_at, updated_at) VALUES (?, 'run_ok', ?, ?, '{\"port\":5173}', ?, ?, ?)",
        id,
        kind,
        label,
        ts,
        ts,
        ts,
      );
    resource('rsc_1', 'dev_server', 'dev server :5173');
    expect(() => resource('rsc_2', 'daemon', 'x')).toThrow(/CHECK constraint failed/);
    expect(() => resource('rsc_3', 'port', 'x'.repeat(121))).toThrow(/CHECK constraint failed/);
    run(
      "INSERT INTO documents (id, project_key, item_id, name, kind, created_at, updated_at) VALUES ('doc_b', 'RCP', 'RCP-1', 'brief-run_ok.md', 'brief', ?, ?)",
      ts,
      ts,
    );
  });
});

describe('search_fts stays in sync', () => {
  const search = (q: string) =>
    (
      t.db.sqlite
        .prepare('SELECT id FROM search_fts WHERE search_fts MATCH ? ORDER BY id')
        .all(q) as { id: string }[]
    ).map((r) => r.id);

  it('follows item inserts, edits, labels and deletes', () => {
    insertItem(t.db, { id: 'RCP-1', title: 'Aisle grouping' });
    expect(search('aisle')).toEqual(['RCP-1']);
    run("UPDATE items SET title = 'Unit merging', jira_key = 'RECIPE-42' WHERE id = 'RCP-1'");
    expect(search('aisle')).toEqual([]);
    expect(search('merging')).toEqual(['RCP-1']);
    expect(search('"RECIPE-42"')).toEqual(['RCP-1']);
    run(
      "INSERT INTO labels (id, project_key, name, created_at, updated_at) VALUES ('lbl_m', 'RCP', 'mobile', ?, ?)",
      ts,
      ts,
    );
    run(
      "INSERT INTO item_labels (id, item_id, label_id, created_at, updated_at) VALUES ('il_1', 'RCP-1', 'lbl_m', ?, ?)",
      ts,
      ts,
    );
    expect(search('labels:mobile')).toEqual(['RCP-1']);
    run("UPDATE labels SET name = 'handheld' WHERE id = 'lbl_m'");
    expect(search('labels:mobile')).toEqual([]);
    expect(search('labels:handheld')).toEqual(['RCP-1']);
    run("DELETE FROM item_labels WHERE id = 'il_1'");
    expect(search('labels:handheld')).toEqual([]);
    run("DELETE FROM items WHERE id = 'RCP-1'");
    expect(search('merging')).toEqual([]);
  });
});
