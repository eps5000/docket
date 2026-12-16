import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolError } from '@docket/shared';
import { readContext } from '../../src/domain/contracts.js';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { SYSTEM_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ORIGIN, type TestServer } from '../integration/harness.js';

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
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)`,
    )
    .run(now(), now(), now());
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

const system = <T>(fn: (w: WriteContext) => T) =>
  server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.runner', args: {} }, fn).result;
const reportEnd = (reason: string, outcome = 'failed') =>
  system((w) => dispatchesService.end(w, 'dp_first', token, { outcome, reason }));
/** DKT-730: the takeover that follows a runner's end goes on with the same branch. */
function expectTakeover() {
  const next = sql()
    .prepare("SELECT restarts,reason FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'")
    .get() as { restarts: number; reason: string };
  expect(next.restarts).toBe(1);
  expect(next.reason).toContain(branch);
  expect(row().lead_released_at).toBe(now());
}
function onSsh() {
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,state,sort) VALUES ('wm_ssh','Home server','ssh','ready',1)",
    )
    .run();
  sql().prepare("UPDATE dispatches SET machine_id = 'wm_ssh' WHERE id = 'dp_first'").run();
}

function hostedProducer() {
  sql()
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(now(), now());
  sql().prepare("UPDATE runs SET session_id = 'mcp_producer' WHERE id = 'run_epic'").run();
  sql()
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_producer','ch_e_RCP-1','[]','codex','done','mcp_producer')",
    )
    .run();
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
      new Date(Date.parse(now()) - 1_000).toISOString(),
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
  it('keeps a live box start past two minutes but ends one still unreachable after forty minutes', () => {
    worker('dp_first', { state: 'starting' });
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,state,sort) VALUES ('wm_box','Box','box','ready',1)",
      )
      .run();
    sql().prepare("UPDATE dispatches SET machine_id = 'wm_box' WHERE id = 'dp_first'").run();
    sql().prepare("UPDATE dispatches SET run_id = NULL WHERE id = 'dp_first'").run();
    heartbeat('unreachable', 'parked');
    server.clock.advance(121_000);
    pass();
    expect(row().state).toBe('starting');
    server.clock.advance(40 * 60_000);
    pass();
    expect(row().state).toBe('lost');
  });
  it('review 12: a local start that is unreachable is lost after two minutes', () => {
    worker('dp_first', { state: 'starting' });
    sql().prepare("UPDATE dispatches SET run_id = NULL WHERE id = 'dp_first'").run();
    heartbeat('unreachable', 'parked');
    server.clock.advance(121_000);
    pass();
    expect(row().state).toBe('lost');
  });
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
      expect(
        readWorkers(server.runtime.db, server.runtime.config, now(), 'RCP').machines.find(
          (machine) => machine.id === 'wm_local',
        )?.used_slots,
      ).toBe(1); // The queued takeover occupies the slot; the lost worker does not.
      const brief = sql()
        .prepare('SELECT path FROM document_versions WHERE id = ?')
        .get(next.brief_document_version_id) as { path: string };
      expect(readFileSync(join(server.runtime.config.paths.docs, brief.path), 'utf8')).toContain(
        `Check out the existing branch ${branch}`,
      );
      const claim = server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.takeover-claim', args: {} },
        (w) =>
          dispatchesService.claim(
            w,
            next.id as string,
            'runner',
            'takeover',
            'host-secret',
            'aaaaaaaa',
          ),
      ).result;
      expect(claim.workspace.branch_hint).toBe(branch);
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

  it('a live report cancels a dead observation before grace expires', () => {
    worker('dp_first', { process: 'alive' });
    heartbeat('exited', 'running');
    server.clock.advance(60_000);
    heartbeat('alive', 'running');
    server.clock.advance(121_000);
    pass();
    expect(row().state).toBe('working');
    expect(run().state).toBe('open');
    expect(events('claim.released')).toHaveLength(0);
  });

  it('a later run signal keeps a dead observation from releasing the lead', () => {
    worker('dp_first', { process: 'alive' });
    heartbeat('exited', 'running');
    server.clock.advance(60_000);
    sql().prepare("UPDATE runs SET last_signal_at = ? WHERE id = 'run_worker'").run(now());
    server.clock.advance(61_000);
    pass();
    expect(row().state).toBe('working');
    expect(run().state).toBe('open');
    expect(events('claim.released')).toHaveLength(0);
  });

  it('a new dead report after a run signal starts a fresh loss grace', () => {
    worker('dp_first', { process: 'alive' });
    heartbeat('exited', 'running');
    server.clock.advance(60_000);
    sql().prepare("UPDATE runs SET last_signal_at = ? WHERE id = 'run_worker'").run(now());
    server.clock.advance(10_000);
    heartbeat('exited', 'running');
    server.clock.advance(61_000);
    pass();
    expect(run().state).toBe('open');
    server.clock.advance(60_000);
    pass();
    expect(run().state).toBe('interrupted');
    expect(row().state).toBe('lost');
  });

  it('stops after two takeovers, wakes the producer once and shows the wait reason', async () => {
    worker('dp_first', { process: 'exited', restarts: 2 });
    hostedProducer();
    server.clock.advance(121_000);
    const result = pass();
    expect(row().state).toBe('lost');
    expect(result.waits).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: 'Restarted twice; waits for its producer',
      }),
    );
    const response = await server.request('/api/workers?project=RCP');
    const view = (await response.json()) as { waiting: { item_id: string; reason: string }[] };
    expect(view.waiting).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason:
          "Restarted twice: Docket won't start it again until somebody claims it, or moves it to Planning and back to Ready",
      }),
    );
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2'").get(),
    ).toEqual({ n: 1 });
    expect(events('run.wait_flagged').some((event) => event.summary.includes('producer'))).toBe(
      true,
    );
    expect(
      sql().prepare("SELECT reason FROM chat_wakes WHERE chat_id = 'ch_e_RCP-1'").all(),
    ).toEqual([
      {
        reason:
          'Restarted twice; waits for its producer. Fix the cause, then claim the ticket, or move it to Planning and back to Ready.',
      },
    ]);
    pass();
    expect(events('run.wait_flagged')).toHaveLength(1);
  });

  it('allows the second takeover and no third', () => {
    worker('dp_first', { process: 'exited', restarts: 1 });
    server.clock.advance(121_000);
    pass();
    const queued = sql()
      .prepare(
        "SELECT restarts,reason FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'",
      )
      .get();
    expect(queued).toMatchObject({ restarts: 2, reason: expect.stringContaining(branch) });
  });

  it('keeps an old loss behind a pre-claim ended dispatch', () => {
    worker('dp_first', { process: 'exited' });
    server.clock.advance(121_000);
    pass();
    const takeover = sql()
      .prepare("SELECT id FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'")
      .get() as { id: string };
    sql().prepare("UPDATE dispatches SET state = 'ended' WHERE id = ?").run(takeover.id);
    pass();
    const latest = sql()
      .prepare(
        "SELECT restarts,brief_document_version_id FROM dispatches WHERE item_id = 'RCP-2' ORDER BY rowid DESC LIMIT 1",
      )
      .get();
    expect(latest).toEqual({ restarts: 1, brief_document_version_id: expect.any(String) });
  });

  it.each([
    { state: 'finished', lead: 1 },
    { state: 'interrupted', lead: 1 },
    { state: 'open', lead: 0 },
  ])('settles a dead dispatch whose run is $state and lead=$lead', ({ state, lead }) => {
    worker('dp_first', { process: 'exited' });
    sql()
      .prepare("UPDATE runs SET state = ?, is_lead = ? WHERE id = 'run_worker'")
      .run(state, lead);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-2'").run();
    server.clock.advance(121_000);
    pass();
    expect(row().state).toBe('ended');
    expect(events('claim.released')).toHaveLength(0);
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('waits for the producer when a lost run has a branch but no saved path', () => {
    sql()
      .prepare("UPDATE runs SET workspace = ? WHERE id = 'run_worker'")
      .run(JSON.stringify({ branch }));
    worker('dp_first', { process: 'exited' });
    server.clock.advance(121_000);
    const result = pass();
    expect(result.waits).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: expect.stringContaining('verified workspace'),
      }),
    );
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE state = 'queued'").get(),
    ).toEqual({ n: 0 });
  });

  it('wakes the producer when a lost run has no verified branch', () => {
    sql()
      .prepare("UPDATE runs SET workspace = ? WHERE id = 'run_worker'")
      .run(JSON.stringify({ path: 'C:/work/rcp-2' }));
    worker('dp_first', { process: 'exited' });
    hostedProducer();
    server.clock.advance(121_000);
    pass();
    expect(events('run.wait_flagged')).toHaveLength(1);
    expect(
      sql().prepare("SELECT count(*) AS n FROM chat_wakes WHERE chat_id = 'ch_e_RCP-1'").get(),
    ).toEqual({ n: 1 });
    expect(row().state).toBe('lost');
  });

  it('keeps a failed end report in grace, then releases the still-open lead', () => {
    worker('dp_first', { process: 'alive' });
    const result = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.failed-end', args: {} },
      (w) =>
        dispatchesService.end(w, 'dp_first', token, {
          outcome: 'failed',
          reason: 'Agent process exited unexpectedly',
        }),
    ).result;
    expect(result.dispatch.state).toBe('ending');
    server.clock.advance(119_000);
    pass();
    expect(run().state).toBe('open');
    server.clock.advance(2_000);
    pass();
    expect(run().state).toBe('interrupted');
    // DKT-730: the runner's end is kept, and the takeover still goes on with its branch.
    expect(row()).toMatchObject({
      state: 'ended',
      end_outcome: 'failed',
      end_reason: 'Agent process exited unexpectedly',
    });
    pass();
    expectTakeover();
  });

  it('an alive idle heartbeat cannot revive or prompt a dispatch being ended', () => {
    worker('dp_first', { process: 'alive' });
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.failed-end', args: {} }, (w) =>
      dispatchesService.end(w, 'dp_first', token, { outcome: 'failed', reason: 'Exited' }),
    );
    heartbeat('alive', 'idle');
    expect(row().state).toBe('ending');
    expect(
      sql()
        .prepare("SELECT count(*) AS n FROM worker_messages WHERE dispatch_id = 'dp_first'")
        .get(),
    ).toEqual({ n: 0 });
  });

  it('a late alive heartbeat cannot erase a terminal end report or hold its lead', () => {
    worker('dp_first', { process: 'alive' });
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.terminal-end', args: {} },
      (w) => dispatchesService.end(w, 'dp_first', token, { outcome: 'failed', reason: 'Exited' }),
    );
    const endedObservation = row().state_observed_at;
    server.clock.advance(30_000);
    heartbeat('alive', 'idle');
    expect(row().state).toBe('ending');
    expect(row().process_state).toBe('exited');
    expect(row().state_observed_at).toBe(endedObservation);
    server.clock.advance(91_000);
    pass();
    expect(run().state).toBe('interrupted');
    expect(row()).toMatchObject({ state: 'ended', end_reason: 'Exited' });
  });

  it.each([0, 30_000])(
    'a post-end run signal %i ms later gets a finite grace without another dead report',
    (delay) => {
      worker('dp_first', { process: 'alive' });
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.terminal-end', args: {} },
        (w) => dispatchesService.end(w, 'dp_first', token, { outcome: 'failed', reason: 'Exited' }),
      );
      server.clock.advance(delay);
      server.runtime.services.runs.recordSignal(
        readContext(server.runtime.db, SYSTEM_ACTOR, now()),
        {
          run_id: 'run_worker',
          kind: 'session',
          session_id: null,
        },
      );
      server.clock.advance(121_000);
      pass();
      expect(run().state).toBe('interrupted');
      expect(row()).toMatchObject({ state: 'ended', end_reason: 'Exited' });
    },
  );

  it('times lost grace from receipt, not a backdated state observation', () => {
    worker('dp_first', { process: 'alive' });
    heartbeat('exited', 'running');
    server.clock.advance(30_000);
    const old = new Date(Date.parse(now()) - 10 * 60_000).toISOString();
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.backdated-state', args: {} },
      (w) => dispatchesService.state(w, 'dp_first', token, 'waiting', 'Reported waiting', old),
    );
    pass();
    expect(run().state).toBe('open');
    server.clock.advance(121_000);
    pass();
    expect(run().state).toBe('interrupted');
  });

  describe.each(['This PC', 'SSH'])('DKT-730: a worker its runner ends on %s', (where) => {
    const ending = () => {
      worker('dp_first', { process: 'alive' });
      if (where === 'SSH') onSsh();
      system((w) => dispatchesService.state(w, 'dp_first', token, 'ending', 'Agent ended'));
      heartbeat('exited', 'idle');
    };
    it('waits for its runner past two minutes, and keeps the end it reports', () => {
      ending();
      server.clock.advance(3 * 60_000);
      pass();
      expect(row().state).toBe('ending');
      expect(run().state).toBe('open');
      reportEnd('Agent ended');
      server.clock.advance(121_000);
      pass();
      expect(row()).toMatchObject({
        state: 'ended',
        end_outcome: 'failed',
        end_reason: 'Agent ended',
      });
      expect(events('claim.released')).toHaveLength(1);
      pass();
      expectTakeover();
    });
    it('is lost when its end never comes within forty minutes', () => {
      ending();
      server.clock.advance(39 * 60_000);
      pass();
      expect(row().state).toBe('ending');
      server.clock.advance(2 * 60_000);
      pass();
      expect(row().state).toBe('lost');
    });
  });

  it('DKT-730: an end that the worker parked meanwhile releases nothing: the run stays parked', () => {
    worker('dp_first', { process: 'alive' });
    reportEnd('Agent ended');
    sql().prepare("UPDATE runs SET state = 'parked' WHERE id = 'run_worker'").run();
    server.clock.advance(121_000);
    pass();
    expect(row()).toMatchObject({ state: 'ended', end_reason: 'Agent ended' });
    expect(run().state).toBe('parked');
    expect(events('claim.released')).toHaveLength(0);
  });

  /** The owner's Stop, as the Workers section sends it (DKT-687). */
  async function ownerStop() {
    const page = await server.request('/api/needs-you', { headers: { origin: ORIGIN } });
    const cookie = page.headers.get('set-cookie') ?? '';
    const stopped = await server.request('/api/dispatches/dp_first/stop', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        cookie,
        'x-docket-csrf': /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '',
      },
      body: JSON.stringify({ idempotency_key: 'owner-stop' }),
    });
    expect(stopped.status).toBe(200);
  }

  it("DKT-730: the owner's stop comes first: the run stays parked with its claim", async () => {
    worker('dp_first', { process: 'alive' });
    await ownerStop();
    heartbeat('exited', 'idle');
    server.clock.advance(3 * 60_000);
    pass();
    expect(run().state).toBe('parked');
    expect(row().state).not.toBe('lost');
    reportEnd('Agent ended');
    server.clock.advance(3 * 60_000);
    pass();
    expect(row()).toMatchObject({ state: 'ended', end_outcome: 'interrupted' });
    expect(run().state).toBe('parked');
    expect(events('claim.released')).toHaveLength(0);
  });

  it('DKT-730: a stopped start that its runner is ending ends "Stopped by the owner" within the old grace', async () => {
    worker('dp_first', { process: 'alive', state: 'starting' });
    sql().prepare("UPDATE dispatches SET run_id = NULL WHERE id = 'dp_first'").run();
    await ownerStop();
    system((w) => dispatchesService.state(w, 'dp_first', token, 'ending', 'Stopped by the owner'));
    heartbeat('exited', 'idle');
    server.clock.advance(121_000);
    pass();
    expect(row()).toMatchObject({ state: 'ended', end_reason: 'Stopped by the owner' });
  });

  it('DKT-730: a runner end at the restart limit waits for the producer, never a fresh start', () => {
    worker('dp_first', { process: 'alive', restarts: 2 });
    hostedProducer();
    reportEnd('Agent ended');
    server.clock.advance(121_000);
    const result = pass();
    pass();
    expect(row()).toMatchObject({ state: 'ended', end_reason: 'Agent ended' });
    expect(result.waits).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: 'Restarted twice; waits for its producer',
      }),
    );
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE state = 'queued'").get(),
    ).toEqual({ n: 0 });
  });

  it('DKT-730: a run that finishes during the grace is no takeover, whatever its reasons say', () => {
    worker('dp_first', { process: 'alive' });
    const said = 'Ended by its runner; its claim was released for a takeover';
    system((w) => dispatchesService.state(w, 'dp_first', token, 'ending', said));
    reportEnd(said);
    sql().prepare("UPDATE runs SET state = 'finished' WHERE id = 'run_worker'").run();
    server.clock.advance(121_000);
    pass();
    pass();
    expect(row()).toMatchObject({ state: 'ended', end_reason: said, lead_released_at: null });
    expect(events('claim.released')).toHaveLength(0);
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE state = 'queued'").get(),
    ).toEqual({ n: 0 });
  });

  it('keeps an intentionally parked claim when its process closes', () => {
    worker('dp_first', { process: 'exited', state: 'parked', runState: 'parked' });
    server.clock.advance(121_000);
    pass();
    expect(run().state).toBe('parked');
    expect(row().state).toBe('parked');
    expect(events('claim.released')).toHaveLength(0);
  });

  it('does not flag a worker stalled after a fresh Docket run signal', () => {
    worker('dp_first', { process: 'alive' });
    server.clock.advance(29 * 60_000);
    sql().prepare("UPDATE runs SET last_signal_at = ? WHERE id = 'run_worker'").run(now());
    server.clock.advance(2 * 60_000);
    pass();
    expect(row().state).toBe('working');
  });

  it('does not count a session ping as a Docket write', () => {
    worker('dp_first', { process: 'alive' });
    server.clock.advance(29 * 60_000);
    sql()
      .prepare(
        "UPDATE runs SET last_signal_at = ?, last_signal_kind = 'session' WHERE id = 'run_worker'",
      )
      .run(now());
    server.clock.advance(2 * 60_000);
    pass();
    expect(row().state).toBe('stalled');
  });

  it('repeated live heartbeats do not hide 30 minutes without output or Docket activity', () => {
    worker('dp_first', { process: 'alive' });
    server.clock.advance(29 * 60_000);
    heartbeat('alive', 'running');
    server.clock.advance(2 * 60_000);
    pass();
    expect(row().state).toBe('stalled');
  });

  it('retains the last agent report when a later session ping replaces the run signal', () => {
    worker('dp_first', { process: 'alive' });
    server.clock.advance(29 * 60_000);
    server.runtime.services.runs.recordSignal(
      readContext(
        server.runtime.db,
        { kind: 'agent', client: 'codex', label: 'worker', run_id: 'run_worker' },
        now(),
      ),
      { run_id: 'run_worker', kind: 'report', session_id: null },
    );
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.older-host-write', args: {} },
      (w) =>
        dispatchesService.heartbeat(w, {
          runner_id: 'runner',
          machines: [],
          workers: [
            {
              dispatch_id: 'dp_first',
              lease_token: token,
              process_state: 'alive',
              turn_state: 'running',
              last_write_at: new Date(Date.parse(now()) - 60_000).toISOString(),
            },
          ],
        }),
    );
    server.clock.advance(60_000);
    server.runtime.services.runs.recordSignal(readContext(server.runtime.db, SYSTEM_ACTOR, now()), {
      run_id: 'run_worker',
      kind: 'session',
      session_id: null,
    });
    server.clock.advance(60_000);
    pass();
    expect(row().last_write_at).toBe(new Date(Date.parse(now()) - 120_000).toISOString());
    expect(row().state).toBe('working');
  });

  it('starts the silence clock when a queued worker starts its session', () => {
    worker('dp_first', { process: 'alive' });
    const old = new Date(Date.parse(now()) - 31 * 60_000).toISOString();
    sql()
      .prepare(
        "UPDATE dispatches SET created_at = ?, last_output_at = NULL, last_write_at = NULL WHERE id = 'dp_first'",
      )
      .run(old);
    sql().prepare("UPDATE runs SET last_signal_at = ? WHERE id = 'run_worker'").run(old);
    sql()
      .prepare(
        "INSERT INTO worker_sessions (id,dispatch_id,agent,started_at) VALUES ('ws_worker','dp_first','codex',?)",
      )
      .run(now());
    pass();
    expect(row().state).toBe('working');
  });

  it.each(['parked', 'waiting'] as const)(
    'restarts the working silence clock after %s resumes',
    (pausedState) => {
      worker('dp_first', { process: 'alive' });
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.pause-worker', args: {} },
        (w) => dispatchesService.state(w, 'dp_first', token, pausedState),
      );
      if (pausedState === 'parked')
        sql().prepare("UPDATE runs SET state = 'parked' WHERE id = 'run_worker'").run();
      server.clock.advance(31 * 60_000);
      heartbeat('alive', pausedState === 'parked' ? 'parked' : 'running');
      if (pausedState === 'parked')
        sql().prepare("UPDATE runs SET state = 'open' WHERE id = 'run_worker'").run();
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.resume-worker', args: {} },
        (w) => dispatchesService.state(w, 'dp_first', token, 'working'),
      );
      pass();
      expect(row().state).toBe('working');
      expect(
        events('worker.updated').filter((event) => event.summary.includes('stalled')),
      ).toHaveLength(0);
      server.clock.advance(30 * 60_000);
      pass();
      expect(row().state).toBe('stalled');
    },
  );

  it('does not flag an exited process as merely stalled while lost grace is open', () => {
    worker('dp_first', { process: 'alive' });
    server.clock.advance(30 * 60_000);
    heartbeat('exited', 'running');
    pass();
    expect(row().state).toBe('working');
    expect(run().state).toBe('open');
  });

  it('flags 30 minutes without output or Docket write once and gives one idle-turn prompt', () => {
    worker('dp_first', { process: 'alive' });
    hostedProducer();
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
      sql().prepare("SELECT reason FROM chat_wakes WHERE chat_id = 'ch_e_RCP-1'").all(),
    ).toEqual([{ reason: 'worker_stalled' }]);
    expect(
      events('worker.updated').filter((event) => event.summary.includes('stalled')),
    ).toHaveLength(1);
    pass();
    expect(
      events('worker.updated').filter((event) => event.summary.includes('stalled')),
    ).toHaveLength(1);
  });

  it('keeps the second unfinished-turn stall and wakes once until a new turn', () => {
    worker('dp_first', { process: 'alive' });
    hostedProducer();
    heartbeat('alive', 'idle');
    heartbeat('alive', 'running');
    heartbeat('alive', 'idle');
    expect(row().state).toBe('stalled');
    pass();
    expect(row().state).toBe('stalled');
    expect(
      sql().prepare("SELECT count(*) AS n FROM chat_wakes WHERE chat_id = 'ch_e_RCP-1'").get(),
    ).toEqual({ n: 1 });
    pass();
    expect(
      events('worker.updated').filter((event) => event.summary.includes('stalled')),
    ).toHaveLength(1);
    heartbeat('alive', 'running');
    expect(row().state).toBe('working');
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
