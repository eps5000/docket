/**
 * DKT-60 slice 1 contract (DKT-63): migration 0037's columns and table
 * (BUILD_SPEC §4, §5.48), and the server's Workflow switches resolver
 * (FR-101, FR-102), which reads only the project's saved notes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationsFolder } from '../../src/db/client.js';
import { resolveSwitches } from '../../src/domain/workflow-switches.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { createTestDb, insertItem, insertProject, type TestDb } from '../helpers.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

const ts = '2026-11-14T00:00:00.000Z';

describe('migration 0037 (DKT-60 slice 1)', () => {
  let t: TestDb;
  beforeEach(() => {
    t = createTestDb();
    insertProject(t.db, 'RCP');
    insertItem(t.db, { id: 'RCP-1' });
    insertItem(t.db, { id: 'RCP-2' });
  });
  afterEach(() => t.cleanup());
  const run = (sql: string, ...params: unknown[]) => t.db.sqlite.prepare(sql).run(...params);
  const columns = (table: string) =>
    (t.db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
      (c) => c.name,
    );
  const hr = (id: string, item: string, kind: string | null) =>
    run(
      `INSERT INTO hr_items (id, item_id, position, text, state, added_by, kind, version, created_at, updated_at)
       VALUES (?, ?, 1, 'Accept or defer this release for real users', 'declared', 'owner', ?, 1, ?, ?)`,
      id,
      item,
      kind,
      ts,
      ts,
    );

  it('adds only columns and one table: items and hr_items are altered, not rebuilt', () => {
    const sql = readFileSync(join(migrationsFolder(), '0037_dkt60_slice1.sql'), 'utf8');
    expect(sql).not.toMatch(/DROP TABLE|__new_/);
    expect(columns('items')).toEqual(
      expect.arrayContaining(['ready_acceptance', 'producer', 'producer_at', 'producer_session']),
    );
    expect(columns('hr_items')).toContain('kind');
    expect(columns('packets')).toContain('built_from_documents');
    expect(columns('review_moves')).toEqual([
      'id',
      'item_id',
      'hr_item_id',
      'step_text',
      'check_text',
      'reason',
      'state',
      'requested_by',
      'decided_at',
      'check_id',
      'version',
      'created_at',
      'updated_at',
    ]);
    // The search triggers survive (the items table was not dropped).
    const triggers = t.db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'items'")
      .all() as { name: string }[];
    expect(triggers.map((r) => r.name)).toEqual(
      expect.arrayContaining(['search_fts_items_insert', 'items_status_ends_producer_hold']),
    );
  });

  it('hr_items.kind is null or release_accept, one accept item per Release', () => {
    hr('hr_1', 'RCP-1', 'release_accept');
    hr('hr_2', 'RCP-1', null);
    hr('hr_3', 'RCP-2', 'release_accept');
    expect(() => hr('hr_4', 'RCP-1', 'release_accept')).toThrow(/UNIQUE constraint failed/);
    expect(() => hr('hr_5', 'RCP-2', 'other')).toThrow(/CHECK constraint failed/);
  });

  it('items.producer is null or 1-40 characters', () => {
    run("UPDATE items SET producer = 'rcp-1-producer', producer_at = ? WHERE id = 'RCP-1'", ts);
    expect(() => run("UPDATE items SET producer = '' WHERE id = 'RCP-1'")).toThrow(
      /CHECK constraint failed/,
    );
    expect(() => run(`UPDATE items SET producer = '${'p'.repeat(41)}' WHERE id = 'RCP-1'`)).toThrow(
      /CHECK constraint failed/,
    );
    run('UPDATE items SET ready_acceptance = json(\'{"lines":["a"],"by":"owner","at":"x"}\')');
  });

  it('review_moves: one pending move per review item, a known state, texts within limits', () => {
    hr('hr_1', 'RCP-1', null);
    const move = (id: string, state = 'pending', check = 'An e2e passes') =>
      run(
        `INSERT INTO review_moves (id, item_id, hr_item_id, step_text, check_text, reason, state, requested_by, version, created_at, updated_at)
         VALUES (?, 'RCP-1', 'hr_1', 'Try it on a phone', ?, 'An agent can run it', ?, 'codex', 1, ?, ?)`,
        id,
        check,
        state,
        ts,
        ts,
      );
    move('rvm_1');
    expect(() => move('rvm_2')).toThrow(/UNIQUE constraint failed/);
    move('rvm_3', 'kept');
    expect(() => move('rvm_4', 'maybe')).toThrow(/CHECK constraint failed/);
    expect(() => move('rvm_5', 'kept', 'x'.repeat(501))).toThrow(/CHECK constraint failed/);
    // Removing the review item keeps the move's record.
    run("DELETE FROM hr_items WHERE id = 'hr_1'");
    expect(
      t.db.sqlite.prepare("SELECT hr_item_id FROM review_moves WHERE id = 'rvm_1'").get(),
    ).toEqual({ hr_item_id: null });
  });
});

describe('resolveSwitches (server resolver)', () => {
  let d: Domain;
  beforeEach(() => {
    d = startDomain({ seed: false });
    addProject(d, 'RCP');
  });
  afterEach(() => d.cleanup());

  const save = (content_md: string, expected_version: number) =>
    d.write(OWNER_ACTOR, (w, s) =>
      s.agentFiles.putWorkflow(w, { key: 'RCP', content_md, expected_version }),
    );

  it('no notes: owner-only defaults, the cap from config, rules: none', () => {
    const r = resolveSwitches(d.server.runtime.db, 'RCP', { epicRunCap: 5 });
    expect(r).toMatchObject({
      project: 'RCP',
      notes: 'none',
      notes_version: null,
      rules: 'none · owner-only defaults apply',
      ready_authority: { value: 'owner', source: 'no_notes' },
      solo_mode: { value: 'off', source: 'no_notes' },
      epic_run_cap: { value: 5, source: 'no_notes' },
    });
  });

  it('reads the saved block, and notes emptied again count as none', () => {
    save('# Notes\n\n## Switches\n- Ready authority: planners\n- Solo mode: on\n', 0);
    const r = resolveSwitches(d.server.runtime.db, 'RCP');
    expect(r.notes_version).toBe(1);
    expect(r.ready_authority.value).toBe('planners');
    expect(r.rules).toBe(
      'Workflow notes v1 · Ready by planners · solo on · epic run cap 4 (default) · production updates agents (default)',
    );
    save('   \n', 1);
    expect(resolveSwitches(d.server.runtime.db, 'RCP').notes).toBe('none');
  });

  it('an unreadable value takes the strict default and names the line', () => {
    save('## Switches\n- Ready authority: everyone\n', 0);
    const r = resolveSwitches(d.server.runtime.db, 'RCP');
    expect(r.ready_authority).toMatchObject({ value: 'owner', source: 'unreadable' });
    expect(r.unreadable).toEqual([
      { key: 'ready_authority', line_no: 2, line: '- Ready authority: everyone' },
    ]);
  });

  it("an agent's proposal changes nothing until the owner approves it", () => {
    save('## Switches\n- Ready authority: owner\n', 0);
    const current = d.sql
      .prepare("SELECT id FROM project_workflows WHERE project_key = 'RCP'")
      .get() as { id: string };
    d.write(d.agent('codex', { label: 'planner' }), (w, s) =>
      s.agentProposals.propose(w, {
        project: 'RCP',
        file: 'workflow',
        content: '## Switches\n- Ready authority: producer\n- Solo mode: on\n',
        reason: 'Let the producer ready work.',
        based_on_version_id: current.id,
      }),
    );
    const r = resolveSwitches(d.server.runtime.db, 'RCP');
    expect(r.ready_authority).toMatchObject({ value: 'owner', source: 'notes' });
    expect(r.solo_mode).toMatchObject({ value: 'off', source: 'default' });
  });
});
