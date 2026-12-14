import { afterEach, describe, expect, it, vi } from 'vitest';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { workflowProblems } from '../../src/domain/problems.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { callTool } from '../../src/mcp/register.js';
import { TOOL_HANDLERS } from '../../src/mcp/tools/index.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';

let server: TestServer;
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.cleanup();
});

function setup() {
  server = createTestServer();
  const db = server.runtime.db.sqlite;
  for (const project of ['AAA', 'BBB']) insertProject(server.runtime.db, project);
  insertItem(server.runtime.db, { id: 'AAA-1', project: 'AAA', status: 'progress' });
  insertItem(server.runtime.db, { id: 'BBB-1', project: 'BBB', status: 'progress' });
  db.prepare("UPDATE items SET type = 'Bug', regression_gate = 1 WHERE id = 'AAA-1'").run();
  const at = server.clock.now().toISOString();
  const expired = new Date(server.clock.now().getTime() - 1_000).toISOString();
  const addRun = db.prepare(
    `INSERT INTO runs
      (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
     VALUES (?,?,'codex','worker',1,'open',?,'session',?,?,?)`,
  );
  addRun.run('run_bad', 'AAA-1', at, expired, at, at);
  addRun.run('run_good', 'BBB-1', at, expired, at, at);
  return db;
}

describe('DKT-545 expiry isolation', () => {
  it('releases a claimed Bug with no regression line and a claim in another project', () => {
    const db = setup();
    const pass = sweepOnce(server.runtime);
    expect(pass.interrupted).toEqual(['run_bad', 'run_good']);
    expect(db.prepare("SELECT state FROM runs WHERE id = 'run_bad'").get()).toMatchObject({
      state: 'interrupted',
    });
    expect(db.prepare("SELECT state FROM runs WHERE id = 'run_good'").get()).toMatchObject({
      state: 'interrupted',
    });
    expect(db.prepare("SELECT status FROM items WHERE id = 'AAA-1'").get()).toMatchObject({
      status: 'ready',
    });
    expect(db.prepare("SELECT status FROM items WHERE id = 'BBB-1'").get()).toMatchObject({
      status: 'ready',
    });
  });

  it('rolls back only the failed item and shows one coordinator Problem after a second failure', () => {
    const db = setup();
    const runs = server.runtime.services.runs;
    const original = runs.expireLeases.bind(runs);
    const fail = vi.spyOn(runs, 'expireLeases').mockImplementation((w, id) => {
      const result = original(w, id);
      if (id === 'run_bad') throw new Error('controlled failure');
      return result;
    });
    expect(sweepOnce(server.runtime).interrupted).toEqual(['run_good']);
    expect(db.prepare("SELECT state FROM runs WHERE id = 'run_bad'").get()).toMatchObject({
      state: 'open',
    });
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type = 'claim.released' AND item_id = 'AAA-1'",
        )
        .get(),
    ).toMatchObject({ n: 0 });
    expect(
      workflowProblems(server.runtime.db, () => true).filter((p) => p.kind === 'cleanup_failed'),
    ).toEqual([]);
    sweepOnce(server.runtime);
    const problems = workflowProblems(server.runtime.db, () => true).filter(
      (p) => p.kind === 'cleanup_failed',
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ item_id: 'AAA-1', reached_you: null });
    expect(problems[0]!.explanation?.what).toContain('AAA-1');
    expect(problems[0]!.explanation?.fix).toContain('correct its cause');
    const view = server.runtime.services.views.needsYou(
      { db: server.runtime.db, actor: SYSTEM_ACTOR, now: server.clock.now().toISOString() },
      { scope: 'AAA' },
    );
    expect(view.agent_problems?.some((p) => p.kind === 'cleanup_failed')).toBe(true);
    expect(view.problems.some((p) => p.kind === 'cleanup_failed')).toBe(false);
    fail.mockRestore();
    expect(sweepOnce(server.runtime).interrupted).toContain('run_bad');
    expect(
      workflowProblems(server.runtime.db, () => true).filter((p) => p.kind === 'cleanup_failed'),
    ).toEqual([]);
  });

  it('returns an expired producer hold on a Bug without a regression line', () => {
    const db = setup();
    db.prepare(
      "UPDATE runs SET state = 'interrupted', lease_expires_at = NULL, producer = 'lead', producer_hold_until = ? WHERE id = 'run_bad'",
    ).run(new Date(server.clock.now().getTime() - 1_000).toISOString());
    expect(sweepOnce(server.runtime).returned).toContain('AAA-1');
    expect(db.prepare("SELECT status FROM items WHERE id = 'AAA-1'").get()).toMatchObject({
      status: 'ready',
    });
    expect(
      db.prepare("SELECT producer_hold_until FROM runs WHERE id = 'run_bad'").get(),
    ).toMatchObject({
      producer_hold_until: null,
    });
  });

  it('returns the repeated Problem through get_context in plain words', async () => {
    setup();
    const runs = server.runtime.services.runs;
    const original = runs.expireLeases.bind(runs);
    vi.spyOn(runs, 'expireLeases').mockImplementation((w, id) => {
      if (id === 'run_bad') throw new Error('controlled failure');
      return original(w, id);
    });
    sweepOnce(server.runtime);
    sweepOnce(server.runtime);
    const at = server.clock.now().toISOString();
    const response = await callTool(
      {
        runtime: server.runtime,
        session: () => ({
          session_id: 'mcp-dkt545',
          client: 'codex',
          client_name: null,
          client_version: null,
          result_mode: 'structured',
          started_at: at,
          last_seen_at: at,
        }),
        handlers: TOOL_HANDLERS,
      },
      'get_context',
      { id: 'AAA-1' },
    );
    expect(response.isError).toBeFalsy();
    expect(response.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('cleanup'),
    });
    expect(response.structuredContent).toMatchObject({
      context: { problems: [expect.objectContaining({ kind: 'cleanup_failed' })] },
    });
  });
});
