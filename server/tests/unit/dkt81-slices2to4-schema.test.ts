/**
 * DKT-60 slices 2-4 contract, data half (DKT-81): migration 0038's columns and
 * tables (BUILD_SPEC §4), the `project_workflows.default_version` backfill
 * (FR-205), and the `agent_files` rebuild that widens its key check for the
 * four template keys (FR-201).
 *
 * The rebuild and the backfill are proved on a database created by 0000-0037
 * with rows in place: every agent file keeps its ID and versions, and only a
 * notes version whose title line is "Workflow (Docket default X)" gets X.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  migrateDb,
  migrationsFolder,
  migrationStatus,
  openDb,
  type Db,
} from '../../src/db/client.js';
import {
  DECISION_PROVENANCES,
  LESSON_CAUSE_STEPS,
  MIDFLIGHT_REASONS,
  TEMPLATE_KEYS,
} from '../../src/db/schema.js';
import {
  expectedMigrationCount,
  createTestDb,
  insertItem,
  insertProject,
  tempDir,
  type TempDir,
  type TestDb,
} from '../helpers.js';

const ts = '2026-11-29T00:00:00.000Z';
const SHA = 'a'.repeat(64);
const SQL_FILE = '0038_dkt60_slices2to4.sql';

const run = (db: Db, sql: string, ...params: unknown[]) => db.sqlite.prepare(sql).run(...params);
const all = (db: Db, sql: string) => db.sqlite.prepare(sql).all();
const columns = (db: Db, table: string) =>
  (all(db, `PRAGMA table_info(${table})`) as { name: string }[]).map((c) => c.name);

/** A migrations folder holding every migration before 0038 (main after DKT-63). */
function before0038(dir: string): string {
  const src = migrationsFolder();
  const out = join(dir, 'migrations-0037');
  mkdirSync(join(out, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(src, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((e) => e.idx < 38);
  for (const e of journal.entries)
    copyFileSync(join(src, `${e.tag}.sql`), join(out, `${e.tag}.sql`));
  writeFileSync(join(out, 'meta', '_journal.json'), JSON.stringify(journal));
  return out;
}

function notes(db: Db, id: string, project: string, no: number, content: string) {
  run(
    db,
    `INSERT INTO project_workflows (id, project_key, version_no, content_md, author, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'owner', ?, ?)`,
    id,
    project,
    no,
    content,
    ts,
    ts,
  );
}

function agentFile(db: Db, id: string, key: string, layer: string, project: string | null) {
  run(
    db,
    `INSERT INTO agent_files (id, key, layer, project_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    key,
    layer,
    project,
    ts,
    ts,
  );
  run(
    db,
    `INSERT INTO agent_file_versions (id, file_id, version_no, content, sha256, author, created_at, updated_at)
     VALUES (?, ?, 1, 'text', ?, 'system', ?, ?)`,
    `${id}_v1`,
    id,
    SHA,
    ts,
    ts,
  );
  run(db, 'UPDATE agent_files SET current_version_id = ? WHERE id = ?', `${id}_v1`, id);
}

describe('migration 0038 on a database from 0037 (DKT-60 slices 2-4)', () => {
  let tmp: TempDir;
  let db: Db;
  let agentFilesBefore: unknown[];
  let counts: Record<string, number>;
  const TABLES = ['projects', 'items', 'project_workflows', 'agent_files', 'decision_records'];
  const countAll = () =>
    Object.fromEntries(
      TABLES.map((t) => [
        t,
        (db.sqlite.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n,
      ]),
    );

  beforeEach(() => {
    tmp = tempDir('docket-0038-');
    db = openDb(join(tmp.dir, 'docket.db'));
    migrate(drizzle(db.sqlite), { migrationsFolder: before0038(tmp.dir) });
    expect(migrationStatus(db)).toMatchObject({ current: false, applied: 38 });
    for (const key of ['DKT', 'GF', 'RCP', 'EMP', 'TRL']) insertProject(db, key);
    insertItem(db, { id: 'DKT-1', project: 'DKT' });
    // DKT: version 1 empty, version 2 on the default (as DKT-71 writes it).
    notes(db, 'wf_d1', 'DKT', 1, '');
    notes(db, 'wf_d2', 'DKT', 2, '# Workflow (Docket default 1.0)\n\nThese are DKT rules.\n');
    // GF: its own notes, which mention the default only below the title line.
    notes(db, 'wf_g1', 'GF', 1, '# Gameflow workflow\n\nBased on Workflow (Docket default 1.0).\n');
    // RCP: a later default, with blank lines, spaces and CRLF around the title.
    notes(db, 'wf_r1', 'RCP', 1, '\n\n  ## Workflow (Docket default 1.1-rc.2)  \r\nRules.\n');
    // EMP: a title that names no version; TRL: more text after the title.
    notes(db, 'wf_e1', 'EMP', 1, '## Workflow (Docket default )\n');
    notes(db, 'wf_t1', 'TRL', 1, '# Workflow (Docket default 1.0) for Trail\n');
    agentFile(db, 'af_1', 'agents_block', 'bundled', null);
    agentFile(db, 'af_2', 'skill:docket-worker', 'service', null);
    agentFile(db, 'af_3', 'guide:onboarding', 'project', 'GF');
    run(
      db,
      `INSERT INTO decision_records (id, project_key, scope_kind, title, decision_md, authority, author, created_at, updated_at)
       VALUES ('dec_1', 'DKT', 'project', 'A rule', 'Do it.', 'owner', 'owner', ?, ?)`,
      ts,
      ts,
    );
    agentFilesBefore = all(db, 'SELECT * FROM agent_files ORDER BY id');
    counts = countAll();
    migrateDb(db);
  });
  afterEach(() => {
    db.sqlite.close();
    tmp.cleanup();
  });

  it('applies, keeps every row, and leaves foreign keys on and the checks clean', () => {
    expect(migrationStatus(db)).toEqual({
      current: true,
      applied: expectedMigrationCount(),
      expected: expectedMigrationCount(),
    });
    expect(countAll()).toEqual(counts);
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(db.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it('backfills default_version only from a "Workflow (Docket default X)" title line', () => {
    expect(all(db, 'SELECT id, default_version FROM project_workflows ORDER BY id')).toEqual([
      { id: 'wf_d1', default_version: null },
      { id: 'wf_d2', default_version: 'Docket default 1.0' },
      { id: 'wf_e1', default_version: null },
      { id: 'wf_g1', default_version: null },
      { id: 'wf_r1', default_version: 'Docket default 1.1-rc.2' },
      { id: 'wf_t1', default_version: null },
    ]);
  });

  it('rebuilds agent_files with every row unchanged and its versions attached', () => {
    expect(all(db, 'SELECT * FROM agent_files ORDER BY id')).toEqual(agentFilesBefore);
    expect(
      all(
        db,
        'SELECT f.id FROM agent_files f JOIN agent_file_versions v ON v.id = f.current_version_id ORDER BY f.id',
      ),
    ).toEqual([{ id: 'af_1' }, { id: 'af_2' }, { id: 'af_3' }]);
  });

  it('alters items, projects, project_workflows and decision_records in place', () => {
    const sql = readFileSync(join(migrationsFolder(), SQL_FILE), 'utf8');
    expect(sql.match(/DROP TABLE `(\w+)`/g)).toEqual(['DROP TABLE `agent_files`']);
    expect(columns(db, 'projects')).toEqual(
      expect.arrayContaining(['workflow_mode', 'kit_approved_at', 'constitution_path']),
    );
    expect(columns(db, 'items')).toEqual(
      expect.arrayContaining(['midflight_reason', 'midflight_note']),
    );
    expect(columns(db, 'decision_records')).toEqual(
      expect.arrayContaining(['provenance', 'relayed_from']),
    );
    const triggers = all(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'items'",
    ) as { name: string }[];
    expect(triggers.map((r) => r.name)).toEqual(
      expect.arrayContaining(['search_fts_items_insert', 'items_status_ends_producer_hold']),
    );
    // Existing rows read as before: no kit, no reason, no provenance.
    expect(
      all(
        db,
        "SELECT workflow_mode, kit_approved_at, constitution_path FROM projects WHERE key = 'DKT'",
      ),
    ).toEqual([{ workflow_mode: null, kit_approved_at: null, constitution_path: null }]);
    expect(all(db, 'SELECT provenance, relayed_from FROM decision_records')).toEqual([
      { provenance: null, relayed_from: null },
    ]);
  });
});

describe('migration 0038 constraints (DKT-60 slices 2-4)', () => {
  let t: TestDb;
  beforeEach(() => {
    t = createTestDb();
    insertProject(t.db, 'RCP');
    insertItem(t.db, { id: 'RCP-1' });
    insertItem(t.db, { id: 'RCP-2' });
  });
  afterEach(() => t.cleanup());
  const exec = (sql: string, ...params: unknown[]) => run(t.db, sql, ...params);

  it('agent_files allows the four template keys and still refuses other keys', () => {
    expect(TEMPLATE_KEYS).toEqual([
      'template:workflow',
      'template:constitution',
      'template:agents-paragraph',
      'template:reconciliation',
    ]);
    const file = (id: string, key: string) =>
      exec(
        `INSERT INTO agent_files (id, key, layer, created_at, updated_at) VALUES (?, ?, 'bundled', ?, ?)`,
        id,
        key,
        ts,
        ts,
      );
    TEMPLATE_KEYS.forEach((key, i) => file(`af_t${i}`, key));
    expect(() => file('af_x', 'template:other')).toThrow(/CHECK constraint failed/);
    expect(() => file('af_y', 'guide:other')).toThrow(/CHECK constraint failed/);
    // Templates are never proposed: agent_file_proposals keeps its narrower check.
    expect(() =>
      exec(
        `INSERT INTO agent_file_proposals (id, project_key, file_key, content, reason, proposed_by, state, created_at, updated_at)
         VALUES ('afp_1', 'RCP', 'template:workflow', 'x', 'y', 'codex', 'pending', ?, ?)`,
        ts,
        ts,
      ),
    ).toThrow(/constraint failed/);
  });

  it('projects: a known workflow mode and a constitution path within limits', () => {
    exec(
      "UPDATE projects SET workflow_mode = 'existing', kit_approved_at = ?, constitution_path = '.specify/memory/constitution.md'",
      ts,
    );
    expect(() => exec("UPDATE projects SET workflow_mode = 'hybrid'")).toThrow(/CHECK/);
    expect(() => exec("UPDATE projects SET constitution_path = ''")).toThrow(/CHECK/);
    expect(() => exec(`UPDATE projects SET constitution_path = '${'p'.repeat(1001)}'`)).toThrow(
      /CHECK/,
    );
  });

  it('project_workflows.default_version is null or a "Docket default X" label', () => {
    const v = (no: number, dv: string | null) =>
      exec(
        `INSERT INTO project_workflows (id, project_key, version_no, content_md, author, default_version, created_at, updated_at)
         VALUES (?, 'RCP', ?, 'x', 'owner', ?, ?, ?)`,
        `wf_${no}`,
        no,
        dv,
        ts,
        ts,
      );
    v(1, 'Docket default 1.0');
    v(2, null);
    expect(() => v(3, '1.0')).toThrow(/CHECK/);
    expect(() => v(4, 'Docket default ')).toThrow(/CHECK/);
    expect(() => v(5, `Docket default 1${'0'.repeat(20)}`)).toThrow(/CHECK/);
  });

  it('items: a mid-flight reason comes with its note, from the fixed list', () => {
    expect(MIDFLIGHT_REASONS).toEqual([
      'known_gap',
      'new_scope',
      'external',
      'planning_miss',
      'defect',
    ]);
    exec(
      "UPDATE items SET midflight_reason = 'planning_miss', midflight_note = 'The plan missed the seam.' WHERE id = 'RCP-1'",
    );
    expect(() =>
      exec(
        "UPDATE items SET midflight_reason = 'defect', midflight_note = NULL WHERE id = 'RCP-2'",
      ),
    ).toThrow(/CHECK/);
    expect(() => exec("UPDATE items SET midflight_note = 'orphan' WHERE id = 'RCP-2'")).toThrow(
      /CHECK/,
    );
    expect(() =>
      exec("UPDATE items SET midflight_reason = 'whim', midflight_note = 'x' WHERE id = 'RCP-2'"),
    ).toThrow(/CHECK/);
    expect(() =>
      exec(
        `UPDATE items SET midflight_reason = 'external', midflight_note = '${'n'.repeat(501)}' WHERE id = 'RCP-2'`,
      ),
    ).toThrow(/CHECK/);
  });

  it('readiness_results: pass or gaps, labelled, one row per ticket, gone with the ticket', () => {
    const result = (id: string, item: string, r: string, label = 'dkt-3-verifier') =>
      exec(
        `INSERT INTO readiness_results (id, item_id, result, label, client, item_version, note_item_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'claude-code', 3, 'RCP-1', ?, ?)`,
        id,
        item,
        r,
        label,
        ts,
        ts,
      );
    result('rdy_1', 'RCP-1', 'pass');
    result('rdy_2', 'RCP-2', 'gaps');
    expect(() => result('rdy_3', 'RCP-2', 'maybe')).toThrow(/CHECK/);
    expect(() => result('rdy_4', 'RCP-2', 'pass', '')).toThrow(/CHECK/);
    exec("DELETE FROM items WHERE id = 'RCP-2'");
    expect(all(t.db, 'SELECT id FROM readiness_results')).toEqual([{ id: 'rdy_1' }]);
  });

  it('epic postmortems keep at most 5 lessons, from fixed lists, and a project lesson names its proposal', () => {
    expect(LESSON_CAUSE_STEPS).toHaveLength(10);
    exec(
      `INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at)
       VALUES ('RCP-1', 'RCP', '{"counts":{}}', '{}', '[]', 'agent:rcp-producer', ?, ?)`,
      ts,
      ts,
    );
    const lesson = (pos: number, route = 'note', proposal: string | null = null, cause = 'plan') =>
      exec(
        `INSERT INTO epic_lessons (id, epic_id, project_key, position, text, cause_step, tags, evidence, route, proposal_id, created_at, updated_at)
         VALUES (?, 'RCP-1', 'RCP', ?, 'The plan missed the shared seam (RCP-2).', ?, '["seams"]', '["RCP-2"]', ?, ?, ?, ?)`,
        `lsn_${pos}_${route}`,
        pos,
        cause,
        route,
        proposal,
        ts,
        ts,
      );
    for (let p = 1; p <= 4; p++) lesson(p);
    lesson(5, 'project', 'afp_1');
    expect(() => lesson(6)).toThrow(/CHECK/);
    expect(() => lesson(1, 'project', 'afp_2')).toThrow(/UNIQUE/);
    expect(() => lesson(5, 'project', null)).toThrow(/CHECK/);
    expect(() => lesson(5, 'note', 'afp_3')).toThrow(/CHECK/);
    expect(() => lesson(5, 'shout', null)).toThrow(/CHECK/);
    expect(() => lesson(5, 'note', null, 'vibes')).toThrow(/CHECK/);
    // Deleting the epic removes its postmortem and lessons.
    exec("DELETE FROM items WHERE id = 'RCP-1'");
    expect(all(t.db, 'SELECT count(*) AS n FROM epic_lessons')).toEqual([{ n: 0 }]);
    expect(all(t.db, 'SELECT count(*) AS n FROM epic_postmortems')).toEqual([{ n: 0 }]);
  });

  it('decision_records: relayed needs relayed_from (at most 200), and only relayed has it', () => {
    expect(DECISION_PROVENANCES).toEqual(['agent', 'relayed']);
    const record = (id: string, provenance: string | null, from: string | null) =>
      exec(
        `INSERT INTO decision_records (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, provenance, relayed_from, created_at, updated_at)
         VALUES (?, 'RCP', 'epic', 'RCP-1', 'Keep the accept item', 'Keep it.', 'agent', 'codex', ?, ?, ?, ?)`,
        id,
        provenance,
        from,
        ts,
        ts,
      );
    record('dec_1', 'relayed', 'owner in chat to the coordinator, 2026-11-27');
    record('dec_2', 'agent', null);
    record('dec_3', null, null);
    expect(() => record('dec_4', 'relayed', null)).toThrow(/CHECK/);
    expect(() => record('dec_5', 'agent', 'someone')).toThrow(/CHECK/);
    expect(() => record('dec_6', null, 'someone')).toThrow(/CHECK/);
    expect(() => record('dec_7', 'relayed', 'x'.repeat(201))).toThrow(/CHECK/);
    expect(() => record('dec_8', 'hearsay', null)).toThrow(/CHECK/);
  });
});
