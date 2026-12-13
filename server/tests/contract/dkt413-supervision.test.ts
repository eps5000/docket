import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolError } from '@docket/shared';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const token = 'a'.repeat(64);
const tokenHash = createHash('sha256').update(token).digest('hex');
const branch = 'eps5000/rcp-2-supervision';
let server: TestServer;

const sql = () => server.runtime.db.sqlite;
const now = () => server.clock.now().toISOString();
const pass = () => runDispatcherPass(server.runtime.write, server.runtime.config);
const row = (id = 'dp_first') =>
  sql().prepare('SELECT * FROM dispatches WHERE id = ?').get(id) as Record<string, unknown>;
const run = () =>
  sql().prepare("SELECT * FROM runs WHERE id = 'run_worker'").get() as Record<string, unknown>;
const events = (type: string) =>
  sql().prepare('SELECT * FROM events WHERE type = ? ORDER BY seq').all(type) as {
    summary: string;
    data: string | null;
  }[];

function worker(
  id = 'dp_first',
  options: { process?: string | null; state?: string; runState?: string; restarts?: number } = {},
) {
  const observed = now();
  sql()
    .prepare(
      `INSERT INTO dispatches
       (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,
        runner_id,lease_token_hash,lease_until,process_state,turn_state,state_observed_at,
        last_output_at,last_write_at,restarts,created_at,updated_at)
       VALUES (?,'RCP','RCP-2','implementer','run_worker','wm_local','codex',?,'Ready','docket',
        'runner',?,?,?,'running',?,?,?, ?,?,?)`,
    )
    .run(
      id,
      options.state ?? 'working',
      tokenHash,
      new Date(Date.parse(observed) + 600_000).toISOString(),
      options.process ?? null,
      observed,
      observed,
      observed,
      options.restarts ?? 0,
      observed,
      observed,
    );
  if (options.runState)
    sql().prepare('UPDATE runs SET state = ? WHERE id = ?').run(options.runState, 'run_worker');
}

function heartbeat(
  process_state: 'alive' | 'exited' | 'unreachable',
  turn_state: 'running' | 'idle' | 'parked',
) {
  return server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.heartbeat', args: { process_state, turn_state } },
    (w) =>
      dispatchesService.heartbeat(w, {
        runner_id: 'runner',
        machines: [],
        workers: [{ dispatch_id: 'dp_first', lease_token: token, process_state, turn_state }],
      }),
  ).result;
}

beforeEach(() => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
  sql().prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'").run();
  insertItem(server.runtime.db, { id: 'RCP-2', status: 'progress' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  sql()
    .prepare(
      "UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{\"implementer\":\"codex\"}' WHERE project_key = 'RCP'",
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,state,sort) VALUES ('wm_local','This PC','local','ready',0)",
    )
    .run();
  sql()
    .prepare(
      `INSERT INTO runs
       (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,
        workspace,created_at,updated_at)
       VALUES ('run_worker','RCP-2','codex','worker',1,'open',?,'report',?,?,?,?)`,
    )
    .run(
      now(),
      new Date(Date.parse(now()) + 3_600_000).toISOString(),
      JSON.stringify({
        path: 'C:/work/rcp-2',
        branch,
        base_ref: 'origin/main',
        head_sha: 'a'.repeat(40),
        pushed_sha: 'a'.repeat(40),
        dirty: false,
        updated_at: now(),
      }),
      now(),
      now(),
    );
});
afterEach(async () => server.cleanup());

describe('DKT-413 worker supervision', () => {
  it.each(['exited', 'unreachable'] as const)(
    'releases a lead with %s evidence after two minutes and queues a same-branch takeover',
    (process) => {
      worker('dp_first');
      heartbeat(process, 'running');
      server.clock.advance(119_000);
      pass();
      expect(run().state).toBe('open');
      server.clock.advance(2_000);
      pass();
      expect(run().state).toBe('interrupted');
      expect(run().end_reason).toBe('released');
      expect(sql().prepare("SELECT status FROM items WHERE id = 'RCP-2'").get()).toEqual({
        status: 'ready',
      });
      expect(row().state).toBe('lost');
      expect(events('claim.released').at(-1)?.summary).toContain(process);
      const next = sql()
        .prepare("SELECT * FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'")
        .get() as Record<string, unknown>;
      expect(next.restarts).toBe(1);
      expect(next.reason).toContain(branch);
      expect(next.brief_document_version_id).toMatch(/^dv_/);
      pass();
      expect(
        sql().prepare("SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2'").get(),
      ).toEqual({ n: 2 });
    },
  );

  it('keeps a live worker, a parked live worker, and unverified silence under their lead', () => {
    worker('dp_first');
    server.clock.advance(121_000);
    pass();
    expect(run().state).toBe('open');
    heartbeat('alive', 'running');
    server.clock.advance(121_000);
    pass();
    expect(run().state).toBe('open');
    sql().prepare("UPDATE dispatches SET state = 'parked' WHERE id = 'dp_first'").run();
    sql().prepare("UPDATE runs SET state = 'parked' WHERE id = 'run_worker'").run();
    heartbeat('alive', 'parked');
    server.clock.advance(121_000);
    pass();
    expect(run().state).toBe('parked');
    expect(row().state).toBe('parked');
    expect(events('claim.released')).toHaveLength(0);
  });

  it('stops after two takeovers and records a producer problem', () => {
    worker('dp_first', { process: 'exited', restarts: 2 });
    server.clock.advance(121_000);
    pass();
    expect(row().state).toBe('lost');
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2'").get(),
    ).toEqual({ n: 1 });
    expect(events('worker.updated').some((event) => event.summary.includes('producer'))).toBe(true);
  });

  it('flags 30 minutes without output or Docket write once and gives one idle-turn prompt', () => {
    worker('dp_first', { process: 'alive' });
    heartbeat('alive', 'idle');
    const prompts = () =>
      sql()
        .prepare(
          "SELECT body FROM worker_messages WHERE dispatch_id = 'dp_first' AND `from` = 'docket'",
        )
        .all() as { body: string }[];
    expect(prompts()).toHaveLength(1);
    heartbeat('alive', 'idle');
    expect(prompts()).toHaveLength(1);
    server.clock.advance(30 * 60_000);
    pass();
    expect(row().state).toBe('stalled');
    expect(
      events('worker.updated').filter((event) => event.summary.includes('stalled')),
    ).toHaveLength(1);
    pass();
    expect(
      events('worker.updated').filter((event) => event.summary.includes('stalled')),
    ).toHaveLength(1);
  });

  it('rolls back only the worker whose heartbeat fails after its row update', () => {
    worker('dp_first');
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-2'").run();
    insertItem(server.runtime.db, { id: 'RCP-3', status: 'progress' });
    sql()
      .prepare(
        `INSERT INTO dispatches
         (id,project_key,item_id,role,runner_id,lease_token_hash,lease_until,state,reason,requested_by,created_at)
         VALUES ('dp_second','RCP','RCP-3','implementer','runner',?,?,'working','Ready','docket',?)`,
      )
      .run(tokenHash, new Date(Date.parse(now()) + 600_000).toISOString(), now());
    const before = row('dp_second');
    const result = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.atomic-heartbeat', args: {} },
      (w) => {
        const emit = w.event.bind(w);
        w.event = (event) => {
          if (event.type === 'worker.updated' && event.item_id === 'RCP-3')
            throw new ToolError('conflict', 'Injected event failure');
          return emit(event);
        };
        return dispatchesService.heartbeat(w, {
          runner_id: 'runner',
          machines: [],
          workers: [
            {
              dispatch_id: 'dp_first',
              lease_token: token,
              process_state: 'alive',
              turn_state: 'running',
            },
            {
              dispatch_id: 'dp_second',
              lease_token: token,
              process_state: 'alive',
              turn_state: 'running',
            },
          ],
        });
      },
    ).result;
    expect(result.workers).toMatchObject([
      { accepted: true },
      { accepted: false, code: 'conflict' },
    ]);
    expect(row('dp_second')).toMatchObject({
      version: before.version,
      process_state: before.process_state,
    });
    expect(row().process_state).toBe('alive');
  });
});
