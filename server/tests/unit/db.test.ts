import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrateDb, migrationsFolder, migrationStatus, openDb } from '../../src/db/client.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain } from '../us1-helpers.js';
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

describe('DKT-586 notice storage', () => {
  const quarter = '2026-12-13T20:00:00.000Z';
  const code = createHash('sha256').update('random-session-id-for-test').digest('hex');

  it('stores outside usage under a one-way session code and quarter hour, with no name-bearing columns', () => {
    const columns = (
      t.db.sqlite.prepare('PRAGMA table_info(usage_outside)').all() as { name: string }[]
    ).map(({ name }) => name);
    expect(columns).toContain('session_code');
    expect(columns).toContain('quarter_start');
    expect(columns).not.toEqual(
      expect.arrayContaining(['session_id', 'workspace', 'folder', 'file', 'path']),
    );

    const insert = t.db.sqlite.prepare(
      'INSERT INTO usage_outside (id, session_code, quarter_start, provider, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insert.run('outside-1', code, quarter, 'codex', ts, ts);
    expect(() => insert.run('outside-2', code, quarter, 'codex', ts, ts)).toThrow(
      /UNIQUE constraint failed/,
    );
    expect(() => insert.run('outside-3', 'raw-session-name', quarter, 'codex', ts, ts)).toThrow(
      /CHECK constraint failed/,
    );
  });

  it('deletes only the project-linked slot, notice and session rows', async () => {
    const domain = startDomain({ seed: false });
    try {
      addProject(domain, 'OV');
      addProject(domain, 'OW');
      const sql = domain.sql;
      for (const project of ['OV', 'OW']) {
        sql
          .prepare(
            'INSERT INTO usage_slots (id, project_key, session_id, quarter_start, provider, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(`slot-${project}`, project, `session-${project}`, quarter, 'codex', ts, ts);
        sql
          .prepare(
            'INSERT INTO notices (id, project_key, check_name, kind, subject, started_at, last_seen_at, ended_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            `notice-${project}`,
            project,
            'usage',
            'expected',
            'busy',
            ts,
            ts,
            project === 'OV' ? ts : null,
            ts,
            ts,
          );
        sql
          .prepare(
            'INSERT INTO notice_sessions (id, notice_id, project_key, session_code, asked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(`check-${project}`, `notice-${project}`, project, code, ts, ts, ts);
      }
      sql
        .prepare(
          'INSERT INTO notices (id, check_name, kind, subject, started_at, last_seen_at, ended_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('notice-cross', 'limits', 'expected', 'busy', ts, ts, ts, ts, ts);
      for (const project of ['OV', 'OW']) {
        sql
          .prepare(
            'INSERT INTO notice_sessions (id, notice_id, project_key, session_code, asked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            `check-cross-${project}`,
            'notice-cross',
            project,
            createHash('sha256').update(`cross-${project}`).digest('hex'),
            ts,
            ts,
            ts,
          );
      }
      sql
        .prepare(
          'INSERT INTO usage_outside (id, session_code, quarter_start, provider, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run('unplaced', code, quarter, 'codex', ts, ts);

      domain.write(OWNER_ACTOR, (w, services) =>
        services.projects.delete(w, { key: 'OV', confirm_key: 'OV' }),
      );
      expect(sql.prepare('SELECT id FROM usage_slots ORDER BY id').all()).toEqual([
        { id: 'slot-OW' },
      ]);
      expect(sql.prepare('SELECT id FROM notices ORDER BY id').all()).toEqual([
        { id: 'notice-OW' },
        { id: 'notice-cross' },
      ]);
      expect(sql.prepare('SELECT id FROM notice_sessions ORDER BY id').all()).toEqual([
        { id: 'check-OW' },
        { id: 'check-cross-OW' },
      ]);
      expect(sql.prepare('SELECT id FROM usage_outside').all()).toEqual([{ id: 'unplaced' }]);
      expect(sql.pragma('foreign_key_check')).toEqual([]);
    } finally {
      await domain.cleanup();
    }
  });

  it('upgrades a production-sized copy in under five seconds without changing old rows', () => {
    const temp = tempDir('docket-notices-upgrade-');
    try {
      const prior = priorMigrations(temp.dir, '0096_dkt805_legacy_packet_addendum', true);
      const db = openDb(join(temp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        db.sqlite
          .prepare(
            "INSERT INTO projects (id, key, name, short_name, color, created_at, updated_at) VALUES ('prj_1', 'OV', 'Old', 'Old', '#000', ?, ?)",
          )
          .run(ts, ts);
        const insert = db.sqlite.prepare(
          "INSERT INTO usage_turns (key, project_key, link, client, session_id, at, workspace, received_at) VALUES (?, 'OV', 'ticket', 'codex', 'random-test-session', ?, 'c:/made-up/work', ?)",
        );
        db.sqlite.transaction(() => {
          for (let i = 0; i < 238_000; i++) insert.run(`turn-${i}`, ts, ts);
        })();
        const oldTables = (
          db.sqlite
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY name",
            )
            .all() as { name: string }[]
        ).map(({ name }) => name);
        const digest = () => {
          const hash = createHash('sha256');
          for (const table of oldTables) {
            hash.update(table);
            for (const row of db.sqlite.prepare(`SELECT * FROM "${table}"`).iterate())
              hash.update(JSON.stringify(row));
          }
          return hash.digest('hex');
        };
        const before = digest();
        const started = performance.now();
        migrateDb(db);
        const elapsed = performance.now() - started;
        expect(elapsed).toBeLessThan(5_000);
        expect(digest()).toBe(before);
        const added = db.sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('usage_slots', 'usage_outside', 'usage_limit_readings', 'notices', 'notice_sessions') ORDER BY name",
          )
          .all() as { name: string }[];
        expect(added.map(({ name }) => name)).toEqual([
          'notice_sessions',
          'notices',
          'usage_limit_readings',
          'usage_outside',
          'usage_slots',
        ]);
        expect(migrationStatus(db).current).toBe(true);
      } finally {
        db.sqlite.close();
      }
    } finally {
      temp.cleanup();
    }
  }, 120_000);
});

/** Keep historical upgrade fixtures pinned to the migration they precede. */
function priorMigrations(target: string, boundary: string, includeBoundary = false): string {
  const source = migrationsFolder();
  const prior = join(target, 'prior');
  mkdirSync(join(prior, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  const boundaryIndex = journal.entries.findIndex(({ tag }) => tag === boundary);
  expect(boundaryIndex, `missing migration ${boundary}`).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, boundaryIndex + (includeBoundary ? 1 : 0));
  for (const { tag } of journal.entries)
    copyFileSync(join(source, `${tag}.sql`), join(prior, `${tag}.sql`));
  writeFileSync(join(prior, 'meta', '_journal.json'), JSON.stringify(journal));
  return prior;
}

type JournalEntry = { idx: number; when: number; tag: string };

function journalEntries(): JournalEntry[] {
  return (
    JSON.parse(readFileSync(join(migrationsFolder(), 'meta', '_journal.json'), 'utf8')) as {
      entries: JournalEntry[];
    }
  ).entries;
}

function journalErrors(entries: JournalEntry[], sqlFiles: string[]): string[] {
  const errors: string[] = [];
  const tags = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (entry.idx !== index) errors.push(`index ${index}: idx ${entry.idx}`);
    if (!entry.tag.startsWith(`${String(index).padStart(4, '0')}_`))
      errors.push(`index ${index}: tag ${entry.tag}`);
    if (index > 0 && entry.when <= entries[index - 1]!.when)
      errors.push(`index ${index}: when ${entry.when} does not rise`);
    if (tags.has(entry.tag)) errors.push(`duplicate tag ${entry.tag}`);
    tags.add(entry.tag);
  }
  const listed = new Set(entries.map(({ tag }) => `${tag}.sql`));
  for (const file of sqlFiles) if (!listed.has(file)) errors.push(`unlisted SQL file ${file}`);
  for (const file of listed) if (!sqlFiles.includes(file)) errors.push(`missing SQL file ${file}`);
  return errors;
}

describe('migration order and renumbering', () => {
  it('keeps the journal gapless, strictly ordered, and matched to SQL files', () => {
    const entries = journalEntries();
    const files = readdirSync(migrationsFolder()).filter((name) => name.endsWith('.sql'));
    expect(
      journalErrors(entries, files),
      'Migration journal invalid; run node tools/docket-migrations/renumber.mjs',
    ).toEqual([]);
    expect(
      journalErrors([{ ...entries[0]!, when: entries[1]!.when }, entries[1]!], files),
    ).toContain(`index 1: when ${entries[1]!.when} does not rise`);
    expect(journalErrors([{ ...entries[0]!, idx: 1 }], files)).toContain('index 0: idx 1');
    expect(journalErrors([{ ...entries[0]!, tag: '0001_wrong' }], files)).toContain(
      'index 0: tag 0001_wrong',
    );
    expect(journalErrors(entries, files.slice(1))).toContain(`missing SQL file ${files[0]}`);
  });

  it('applies every later migration when upgrading from each of the last three', () => {
    const entries = journalEntries();
    expect(entries.length).toBeGreaterThan(3);
    for (const boundaryIndex of [
      entries.length - 4,
      entries.length - 3,
      entries.length - 2,
      entries.length - 1,
    ]) {
      const tmp = tempDir('docket-last-three-migrations-');
      try {
        const prior = priorMigrations(tmp.dir, entries[boundaryIndex]!.tag, true);
        const db = openDb(join(tmp.dir, 'docket.db'));
        try {
          migrate(drizzle(db.sqlite), { migrationsFolder: prior });
          expect(migrationStatus(db).applied).toBe(boundaryIndex + 1);
          migrateDb(db);
          expect(migrationStatus(db)).toEqual({
            current: true,
            applied: entries.length,
            expected: entries.length,
          });
          const applied = db.sqlite
            .prepare('SELECT created_at FROM __drizzle_migrations ORDER BY created_at, id')
            .all() as { created_at: number }[];
          expect(applied.map(({ created_at }) => created_at)).toEqual(
            entries.map(({ when }) => when),
          );
        } finally {
          db.sqlite.close();
        }
      } finally {
        tmp.cleanup();
      }
    }
  });

  it('renumbers branch migrations after main takes their numbers and updates references', () => {
    const tmp = tempDir('docket-renumber-');
    const remote = tempDir('docket-renumber-remote-');
    const migrations = join(tmp.dir, 'server', 'src', 'db', 'migrations');
    const journal = join(migrations, 'meta', '_journal.json');
    const script = fileURLToPath(
      new URL('../../../tools/docket-migrations/renumber.mjs', import.meta.url),
    );
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: tmp.dir, encoding: 'utf8', stdio: 'pipe' }).trim();
    const putJournal = (tags: string[]) => {
      mkdirSync(join(migrations, 'meta'), { recursive: true });
      writeFileSync(
        journal,
        JSON.stringify(
          {
            version: '7',
            dialect: 'sqlite',
            entries: tags.map((tag, idx) => ({
              idx,
              version: '6',
              when: 1000 + idx,
              tag,
              breakpoints: true,
            })),
          },
          null,
          2,
        ) + '\n',
      );
      for (const tag of tags)
        if (!existsSync(join(migrations, `${tag}.sql`)))
          writeFileSync(join(migrations, `${tag}.sql`), `-- ${tag}\n`);
    };
    try {
      git('init', '-b', 'main');
      git('config', 'user.name', 'Docket test');
      git('config', 'user.email', '6395599+eps5000@users.noreply.github.com');
      putJournal(['0000_base', '0001_base']);
      git('add', '.');
      git('commit', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      git('switch', '-c', 'feature');
      putJournal(['0000_base', '0001_base', '0002_branch_first', '0003_branch_second']);
      mkdirSync(join(tmp.dir, 'server', 'tests'), { recursive: true });
      writeFileSync(
        join(tmp.dir, 'server', 'tests', 'migration-reference.ts'),
        "const first = '0002_branch_first.sql'; const second = '0003_branch_second';\n",
      );
      git('add', '.');
      git('commit', '-m', 'feature migrations');
      git('switch', 'main');
      putJournal(['0000_base', '0001_base', '0002_main_first', '0003_main_second']);
      git('add', '.');
      git('commit', '-m', 'main migrations');
      execFileSync('git', ['init', '--bare', remote.dir], { stdio: 'pipe' });
      git('remote', 'add', 'origin', remote.dir);
      git('push', 'origin', 'main');
      git('update-ref', 'refs/remotes/origin/main', base);
      git('switch', 'feature');

      execFileSync(process.execPath, [script], { cwd: tmp.dir, encoding: 'utf8', stdio: 'pipe' });
      const entries = (JSON.parse(readFileSync(journal, 'utf8')) as { entries: JournalEntry[] })
        .entries;
      const tags = entries.map(({ tag }) => tag);
      expect(tags).toEqual([
        '0000_base',
        '0001_base',
        '0002_main_first',
        '0003_main_second',
        '0004_branch_first',
        '0005_branch_second',
      ]);
      expect(
        readdirSync(migrations)
          .filter((name) => name.endsWith('.sql'))
          .sort(),
      ).toEqual(tags.map((tag) => `${tag}.sql`).sort());
      expect(entries.map(({ when }) => when)).toEqual([1000, 1001, 1002, 1003, 1004, 1005]);
      expect(readFileSync(join(migrations, '0004_branch_first.sql'), 'utf8')).toContain(
        '-- 0004_branch_first',
      );
      const reference = readFileSync(
        join(tmp.dir, 'server', 'tests', 'migration-reference.ts'),
        'utf8',
      );
      expect(reference).toContain('0004_branch_first.sql');
      expect(reference).toContain('0005_branch_second');
      expect(reference).not.toContain('0002_branch_first');
      expect(reference).not.toContain('0003_branch_second');
      const firstRun = readFileSync(journal, 'utf8');
      execFileSync(process.execPath, [script], { cwd: tmp.dir, encoding: 'utf8', stdio: 'pipe' });
      expect(readFileSync(journal, 'utf8')).toBe(firstRun);
      expect(git('status', '--porcelain')).toBe('');
      expect(git('merge', 'main')).toContain('Already up to date');
      expect(readFileSync(journal, 'utf8')).toBe(firstRun);
    } finally {
      tmp.cleanup();
      remote.cleanup();
    }
  });

  for (const alreadyOpen of [false, true]) {
    it(`finishes migration work while an unrelated conflict is ${alreadyOpen ? 'already open' : 'new'}`, () => {
      const tmp = tempDir('docket-renumber-conflict-');
      const remote = tempDir('docket-renumber-remote-');
      const migrations = join(tmp.dir, 'server', 'src', 'db', 'migrations');
      const journal = join(migrations, 'meta', '_journal.json');
      const conflict = join(tmp.dir, 'shared', 'src', 'mcp-copy.ts');
      const reference = join(tmp.dir, 'server', 'tests', 'migration-reference.ts');
      const script = fileURLToPath(
        new URL('../../../tools/docket-migrations/renumber.mjs', import.meta.url),
      );
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: tmp.dir, encoding: 'utf8', stdio: 'pipe' }).trim();
      const putJournal = (tags: string[]) => {
        mkdirSync(join(migrations, 'meta'), { recursive: true });
        writeFileSync(
          journal,
          JSON.stringify(
            {
              version: '7',
              dialect: 'sqlite',
              entries: tags.map((tag, idx) => ({
                idx,
                version: '6',
                when: 1000 + idx,
                tag,
                breakpoints: true,
              })),
            },
            null,
            2,
          ) + '\n',
        );
        for (const tag of tags)
          if (!existsSync(join(migrations, `${tag}.sql`)))
            writeFileSync(join(migrations, `${tag}.sql`), `-- ${tag}\n`);
      };
      try {
        git('init', '-b', 'main');
        git('config', 'user.name', 'Docket test');
        git('config', 'user.email', '6395599+eps5000@users.noreply.github.com');
        putJournal(['0000_base', '0001_base']);
        mkdirSync(join(tmp.dir, 'shared', 'src'), { recursive: true });
        writeFileSync(conflict, "export const copy = 'base';\n");
        git('add', '.');
        git('commit', '-m', 'base');
        const base = git('rev-parse', 'HEAD');
        git('switch', '-c', 'feature');
        putJournal(['0000_base', '0001_base', '0002_branch_first']);
        mkdirSync(join(tmp.dir, 'server', 'tests'), { recursive: true });
        writeFileSync(reference, "export const migration = '0002_branch_first.sql';\n");
        writeFileSync(conflict, "export const copy = 'feature 0002_branch_first';\n");
        git('add', '.');
        git('commit', '-m', 'feature migration and copy');
        const featureHead = git('rev-parse', 'HEAD');
        git('switch', 'main');
        putJournal(['0000_base', '0001_base', '0002_main_first']);
        writeFileSync(conflict, "export const copy = 'main';\n");
        git('add', '.');
        git('commit', '-m', 'main migration and copy');
        execFileSync('git', ['init', '--bare', remote.dir], { stdio: 'pipe' });
        git('remote', 'add', 'origin', remote.dir);
        git('push', 'origin', 'main');
        git('update-ref', 'refs/remotes/origin/main', base);
        git('switch', 'feature');
        if (alreadyOpen) {
          git('fetch', 'origin', 'main');
          const merge = spawnSync('git', ['merge', '--no-commit', '--no-ff', 'origin/main'], {
            cwd: tmp.dir,
            encoding: 'utf8',
          });
          expect(merge.status).toBe(1);
          expect(readFileSync(journal, 'utf8')).toContain('<<<<<<<');
        }

        const result = spawnSync(process.execPath, [script], {
          cwd: tmp.dir,
          encoding: 'utf8',
        });
        expect(result.status).toBe(3);
        expect(result.stdout).toContain('Migration renumbering is done');
        expect(result.stdout).toContain('shared/src/mcp-copy.ts');
        expect(result.stdout).toContain('git commit');
        const entries = (JSON.parse(readFileSync(journal, 'utf8')) as { entries: JournalEntry[] })
          .entries;
        expect(entries.map(({ tag }) => tag)).toEqual([
          '0000_base',
          '0001_base',
          '0002_main_first',
          '0003_branch_first',
        ]);
        expect(entries.map(({ when }) => when)).toEqual([1000, 1001, 1002, 1003]);
        expect(
          readdirSync(migrations)
            .filter((name) => name.endsWith('.sql'))
            .sort(),
        ).toEqual(entries.map(({ tag }) => `${tag}.sql`).sort());
        expect(readFileSync(reference, 'utf8')).toContain('0003_branch_first.sql');
        expect(readFileSync(conflict, 'utf8')).toContain('0003_branch_first');
        expect(git('diff', '--name-only', '--diff-filter=U')).toBe('shared/src/mcp-copy.ts');
        expect(git('diff', '--cached', '--name-only')).toContain(
          'server/tests/migration-reference.ts',
        );
        expect(git('rev-parse', 'HEAD')).toBe(featureHead);
        const firstRun = readFileSync(journal, 'utf8');
        writeFileSync(conflict, "export const copy = 'resolved';\n");
        git('add', '--', 'shared/src/mcp-copy.ts');
        git('commit', '--no-edit');
        const second = spawnSync(process.execPath, [script], {
          cwd: tmp.dir,
          encoding: 'utf8',
        });
        expect(second.status).toBe(0);
        expect(readFileSync(journal, 'utf8')).toBe(firstRun);
        expect(git('status', '--porcelain')).toBe('');
      } finally {
        tmp.cleanup();
        remote.cleanup();
      }
    });
  }
});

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
    expect(expectedMigrationCount()).toBe(
      readdirSync(migrationsFolder()).filter((name) => name.endsWith('.sql')).length,
    );
    expect(migrationStatus(t.db)).toEqual({
      current: true,
      applied: expectedMigrationCount(),
      expected: expectedMigrationCount(),
    });
    migrateDb(t.db);
    expect(migrationStatus(t.db).applied).toBe(expectedMigrationCount());
  });

  for (const boundary of [
    '0077_dkt450_worker_boxes',
    '0078_dkt626_question_events',
    '0079_dkt306_questions',
  ]) {
    it(`applies the DKT-637 pass-time migration after ${boundary}`, () => {
      const tmp = tempDir('docket-dkt637-migration-order-');
      try {
        const prior = priorMigrations(tmp.dir, boundary, true);
        const db = openDb(join(tmp.dir, 'docket.db'));
        try {
          migrate(drizzle(db.sqlite), { migrationsFolder: prior });
          const columns = () => db.sqlite.pragma('table_info(agent_checks)') as { name: string }[];
          const hasPassTime = () => columns().some(({ name }) => name === 'pass_evidence_at');
          const hasQuestionTrigger = () =>
            !!db.sqlite
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='workflow_planning_summary'",
              )
              .get();
          expect(hasPassTime()).toBe(false);
          expect(migrationStatus(db).applied).toBe(Number(boundary.slice(0, 4)) + 1);
          migrateDb(db);
          expect(migrationStatus(db).applied).toBe(expectedMigrationCount());
          expect(hasPassTime()).toBe(true);
          expect(hasQuestionTrigger()).toBe(true);
          migrateDb(db);
          expect(migrationStatus(db).applied).toBe(expectedMigrationCount());
        } finally {
          db.sqlite.close();
        }
      } finally {
        tmp.cleanup();
      }
    });
  }

  for (const boundary of ['0080_dkt637_check_pass_time', '0081_dkt530_provider_health']) {
    it(`adds DKT-549 move records after ${boundary} without inventing a home`, () => {
      const tmp = tempDir('docket-dkt549-migration-order-');
      try {
        const prior = priorMigrations(tmp.dir, boundary, true);
        const db = openDb(join(tmp.dir, 'docket.db'));
        try {
          migrate(drizzle(db.sqlite), { migrationsFolder: prior });
          insertProject(db, 'RCP');
          insertItem(db, { id: 'RCP-549', status: 'review' });
          db.sqlite
            .prepare(
              `INSERT INTO hr_items
            (id,item_id,position,text,state,added_by,created_at,updated_at)
            VALUES ('hr_old','RCP-549',0,'Device check','deferred','owner',?,?)`,
            )
            .run(ts, ts);
          migrateDb(db);
          expect(migrationStatus(db).applied).toBe(expectedMigrationCount());
          expect(
            db.sqlite.prepare("SELECT move_proposal FROM hr_items WHERE id='hr_old'").get(),
          ).toEqual({ move_proposal: null });
          expect(
            db.sqlite.prepare('SELECT count(*) AS n FROM review_item_transfers').get(),
          ).toEqual({ n: 0 });
          migrateDb(db);
          expect(migrationStatus(db).applied).toBe(expectedMigrationCount());
        } finally {
          db.sqlite.close();
        }
      } finally {
        tmp.cleanup();
      }
    });
  }

  it('leaves a review item stored before 0083 unmarked after upgrade', () => {
    const tmp = tempDir('docket-dkt549-must-pass-upgrade-');
    try {
      const prior = priorMigrations(tmp.dir, '0083_dkt549_must_pass');
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        insertProject(db, 'RCP');
        insertItem(db, { id: 'RCP-549', status: 'review' });
        db.sqlite
          .prepare(
            `INSERT INTO hr_items
            (id,item_id,position,text,state,added_by,created_at,updated_at)
            VALUES ('hr_before_0083','RCP-549',0,'Old owner check','declared','owner',?,?)`,
          )
          .run(ts, ts);
        migrateDb(db);
        expect(
          db.sqlite
            .prepare(
              "SELECT must_pass_before_release, must_pass_reason FROM hr_items WHERE id='hr_before_0083'",
            )
            .get(),
        ).toEqual({ must_pass_before_release: 0, must_pass_reason: null });
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
  });

  it('marks an existing DKT API compatibility ledger append-only on upgrade', () => {
    const tmp = tempDir('docket-append-only-upgrade-');
    try {
      const prior = priorMigrations(tmp.dir, '0074_dkt463_append_only_parts');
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
      const prior = priorMigrations(tmp.dir, '0070_dkt434_chat_read_cursor');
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

  it('DKT-769 preserves existing worker prices without inventing sandbox settings', () => {
    const tmp = tempDir('docket-sandbox-upgrade-');
    try {
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), {
          migrationsFolder: priorMigrations(tmp.dir, '0099_dkt769_box_settings'),
        });
        insertProject(db, 'RCP');
        insertItem(db, { id: 'RCP-1', status: 'progress' });
        db.sqlite
          .exec(`INSERT INTO worker_machines(id,name,kind,slots,sort,hourly_price_usd) VALUES('wm_test','Box','box',2,0,1);
 INSERT INTO dispatches(id,project_key,item_id,role,state,reason,requested_by,created_at) VALUES('dp_test','RCP','RCP-1','implementer','queued','Ready','docket','${ts}');
 INSERT INTO worker_boxes(id,dispatch_id,generation,provider,machine_id,hourly_price_usd,reserved_at,created_at,updated_at) VALUES('wb_test','dp_test',1,'custom','wm_test',0.25,'${ts}','${ts}','${ts}')`);
        migrateDb(db);
        expect(
          db.sqlite
            .prepare('SELECT hourly_price_usd,resolved_settings_json FROM worker_boxes')
            .get(),
        ).toEqual({ hourly_price_usd: 0.25, resolved_settings_json: null });
        expect(db.sqlite.prepare('SELECT * FROM box_project_settings').all()).toEqual([]);
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
  });
  it('upgrades a populated 0068 database to versioned chat wakes', () => {
    const tmp = tempDir('docket-chat-wake-upgrade-');
    try {
      const prior = priorMigrations(tmp.dir, '0068_dkt441_worker_store', true);
      const db = openDb(join(tmp.dir, 'docket.db'));
      try {
        migrate(drizzle(db.sqlite), { migrationsFolder: prior });
        insertProject(db, 'RCP');
        insertItem(db, { id: 'RCP-1', status: 'progress' });
        const runPrior = (sql: string, ...params: unknown[]) =>
          db.sqlite.prepare(sql).run(...params);
        runPrior("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'");
        runPrior(
          "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
          ts,
          ts,
        );
        runPrior(
          "INSERT INTO dispatches (id,project_key,item_id,role,state,reason,requested_by,created_at) VALUES ('dp_test','RCP','RCP-1','implementer','queued','Ready','docket',?)",
          ts,
        );
        runPrior(
          "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_test','This PC','local',2,0)",
        );
        runPrior("UPDATE dispatches SET machine_id = 'wm_test' WHERE id = 'dp_test'");
        expect(migrationStatus(db).applied).toBe(69);
        migrateDb(db);
        expect(migrationStatus(db).applied).toBe(expectedMigrationCount());
        expect(
          runPrior(
            "INSERT INTO chat_wakes (id,chat_id,event_cursor,reason,event_type,at) VALUES ('cw_test','ch_e_RCP-1',1,'wake','run.ended',?)",
            ts,
          ).changes,
        ).toBe(1);
        expect(
          db.sqlite.prepare("SELECT version,source_key FROM chat_wakes WHERE id='cw_test'").get(),
        ).toEqual({ version: 1, source_key: null });
        expect(db.sqlite.prepare("SELECT id FROM chats WHERE id='ch_e_RCP-1'").get()).toEqual({
          id: 'ch_e_RCP-1',
        });
        expect(
          db.sqlite
            .prepare(
              "SELECT runner_id,output_sequence,end_outcome,machine_id FROM dispatches WHERE id='dp_test'",
            )
            .get(),
        ).toEqual({
          runner_id: null,
          output_sequence: 0,
          end_outcome: null,
          machine_id: 'wm_test',
        });
      } finally {
        db.sqlite.close();
      }
    } finally {
      tmp.cleanup();
    }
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
