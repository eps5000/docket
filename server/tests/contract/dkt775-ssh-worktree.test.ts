/**
 * DKT-775: an SSH machine's remote worktree in the resource register. The runner reports it
 * prepared under the dispatch's lease, asks whether it is registered before removing it, and
 * reports it kept or removed once the dispatch ended. Made-up credentials only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupTargets,
  registerCleanupTargets,
  remainingTicketResources,
} from '../../src/domain/resource-cleanup.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
const KEY = 'rwt_dp_ssh_ssh';
const FOLDER = '/srv/docket/dp_ssh';
let server: TestServer;
let sequence = 0;
const sql = () => server.runtime.db.sqlite;
const now = () => server.clock.now().toISOString();
const later = (minutes: number) => {
  server.clock.current = new Date(server.clock.now().getTime() + minutes * 60_000);
};

beforeEach(() => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
  server.clock.current = new Date('2026-12-16T11:00:00.000Z');
  insertProject(server.runtime.db, 'RCP');
  sql().prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'").run();
  insertItem(server.runtime.db, { id: 'RCP-1', title: 'Meal list', status: 'ready' });
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort) VALUES ('wm_ssh','Home server','ssh',?,2,0)",
    )
    .run(JSON.stringify({ target: 'homebox', work_dir: '/srv/docket' }));
  sql()
    .prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_ssh','RCP','RCP-1','implementer','wm_ssh','codex','queued','Ready','docket',?)",
    )
    .run(now());
});
afterEach(async () => server.cleanup());

async function post(path: string, body: Record<string, unknown>, lease?: string) {
  const response = await server.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': capability,
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ idempotency_key: `rwt-${++sequence}`, ...body }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
async function claim(runner = 'runner') {
  const response = await post('/agent/dispatches/dp_ssh/claim', { runner_id: runner });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.lease_token as string;
}
const report = (event: string, fields: Record<string, unknown> = {}) =>
  post('/agent/worktrees/events', { dispatch_id: 'dp_ssh', runner_id: 'runner', event, ...fields });
const prepared = (lease: string, fields: Record<string, unknown> = {}) =>
  report('prepared', { lease_token: lease, ...fields });
const lookup = (ids = ['dp_ssh'], runner = 'runner') =>
  post('/agent/worktrees/lookup', { runner_id: runner, dispatch_ids: ids });
const rows = () =>
  sql()
    .prepare(
      "SELECT request_key,kind,state,custody,item_id,run_id,host_id,lease_holder,hold_reason,released_at FROM resource_register WHERE dispatch_id='dp_ssh'",
    )
    .all() as Record<string, string | null>[];
const changes = () =>
  sql()
    .prepare("SELECT count(*) FROM events WHERE type = 'resource.register_changed'")
    .pluck()
    .get() as number;
function run(id: string) {
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,workspace,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
       VALUES (?,'RCP-1','codex','implementer',1,'open',?,?,'session','2099-01-01T00:00:00.000Z',?,?)`,
    )
    .run(id, JSON.stringify({ branch: 'eps5000/rcp-1-ssh' }), now(), now(), now());
}
/** Its worker ended, as the runner's /end records it. */
function end(state: 'ended' | 'lost' = 'ended') {
  sql()
    .prepare("UPDATE dispatches SET state=?, end_outcome='ended', ended_at=? WHERE id='dp_ssh'")
    .run(state, now());
}
async function needsYou() {
  return (await (await server.request('/api/needs-you?scope=RCP')).json()) as {
    problems?: { id: string; reason: string; explanation?: { what: string; fix: string } }[];
    agent_problems?: { id: string; reason: string; explanation?: { what: string; fix: string } }[];
    handled_by_others?: { id: string; resolver: string }[];
  };
}
async function problems() {
  const body = await needsYou();
  return [...(body.problems ?? []), ...(body.agent_problems ?? [])].filter((p) =>
    p.id.startsWith('dispatch_resources:worktree:'),
  );
}
/** A worker on the SSH machine with its run, its worktree reported prepared. */
async function preparedWorker() {
  const lease = await claim();
  run('run_ssh');
  sql().prepare("UPDATE dispatches SET run_id='run_ssh' WHERE id='dp_ssh'").run();
  expect((await prepared(lease)).status).toBe(200);
  return lease;
}

describe('DKT-775 SSH remote worktrees in the resource register', () => {
  it('returns an SSH dispatch to the queue only before its worktree is registered', async () => {
    const requeue = (lease: string) =>
      post('/agent/dispatches/dp_ssh/requeue', { reason: 'No room' }, lease);
    expect((await requeue(await claim())).status).toBe(200);
    const lease = await claim();
    expect((await prepared(lease)).status).toBe(200);
    const refused = await requeue(lease);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(sql().prepare("SELECT state FROM dispatches WHERE id='dp_ssh'").pluck().get()).toBe(
      'starting',
    );
    expect(rows()).toHaveLength(1);
  });
  it('registers one row at "prepared" under the lease, over repeats and a second claim, and binds the run at the session', async () => {
    const lease = await claim();
    expect((await prepared('f'.repeat(64))).status).toBe(403);
    expect(rows()).toEqual([]);
    const first = await prepared(lease);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ dispatch_id: 'dp_ssh', registered: true, state: 'active' });
    expect((await prepared(lease)).status).toBe(200);
    const row = {
      request_key: KEY,
      kind: 'remote_worktree',
      state: 'active',
      custody: 'exact',
      item_id: 'RCP-1',
      run_id: null,
      host_id: 'wm_ssh',
      lease_holder: 'dp_ssh',
      hold_reason: null,
      released_at: null,
    };
    expect(rows()).toEqual([row]);
    // Given back before its run, then claimed by another runner on the same machine.
    sql()
      .prepare(
        "UPDATE dispatches SET state='queued', runner_id=NULL, claim_request_hash=NULL, lease_token_hash=NULL, lease_until=NULL WHERE id='dp_ssh'",
      )
      .run();
    const again = await claim('runner-2');
    expect(
      (
        await post('/agent/worktrees/events', {
          dispatch_id: 'dp_ssh',
          runner_id: 'runner-2',
          event: 'prepared',
          lease_token: again,
        })
      ).status,
    ).toBe(200);
    expect(rows()).toEqual([row]);
    run('run_ssh');
    const session = await post(
      '/agent/dispatches/dp_ssh/session',
      { agent: 'codex', acp_session_id: 'acp-1', run_id: 'run_ssh' },
      again,
    );
    expect(session.status, JSON.stringify(session.body)).toBe(200);
    expect(rows()).toEqual([{ ...row, run_id: 'run_ssh' }]);
  });

  it('takes "prepared" only for an SSH machine, and answers the lookup only for the runner that ran it', async () => {
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort) VALUES ('wm_pc','This PC','local','{}',2,1)",
      )
      .run();
    sql().prepare("UPDATE dispatches SET machine_id='wm_pc' WHERE id='dp_ssh'").run();
    const lease = await claim();
    expect((await prepared(lease)).status).toBe(409);
    expect(rows()).toEqual([]);
    sql().prepare("UPDATE dispatches SET machine_id='wm_ssh' WHERE id='dp_ssh'").run();
    expect((await prepared(lease)).status).toBe(200);
    const before = await lookup(['dp_ssh', 'dp_nobody']);
    expect(before.status).toBe(200);
    expect(before.body.worktrees).toEqual([
      { dispatch_id: 'dp_ssh', registered: true, ended: false },
      { dispatch_id: 'dp_nobody', registered: false, ended: false },
    ]);
    end();
    expect((await lookup()).body.worktrees).toEqual([
      { dispatch_id: 'dp_ssh', registered: true, ended: true },
    ]);
    // Another runner never removes it.
    expect((await lookup(['dp_ssh'], 'runner-2')).body.worktrees).toEqual([
      { dispatch_id: 'dp_ssh', registered: true, ended: false },
    ]);
    expect(
      (await post('/agent/worktrees/lookup', { runner_id: 'runner', dispatch_ids: [] })).status,
    ).toBe(400);
  });

  it('keeps the row of a parked or owner-stopped worker: "kept" and "removed" wait for the end', async () => {
    const lease = await preparedWorker();
    expect((await post('/agent/dispatches/dp_ssh/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    for (const event of ['kept', 'removed'])
      expect((await report(event, event === 'kept' ? { reason: 'uncommitted' } : {})).status).toBe(
        409,
      );
    later(120);
    expect(rows()).toMatchObject([{ state: 'active', hold_reason: null }]);
    expect(await problems()).toEqual([]);
  });

  it('holds a kept worktree with its reason and raises one Problem at once, naming ticket, machine, folder, branch and why, routed to the producer', async () => {
    await preparedWorker();
    end();
    expect(
      (
        await post('/agent/worktrees/events', {
          dispatch_id: 'dp_ssh',
          runner_id: 'runner-2',
          event: 'kept',
          reason: 'uncommitted',
        })
      ).status,
    ).toBe(403);
    expect((await report('kept', { reason: 'anything' })).status).toBe(400);
    const events = changes();
    const kept = await report('kept', { reason: 'uncommitted' });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body).toMatchObject({ registered: true, state: 'active' });
    expect(rows()).toMatchObject([
      { state: 'active', hold_reason: 'uncommitted', released_at: null },
    ]);
    expect(changes()).toBe(events + 1);
    expect((await report('kept', { reason: 'uncommitted' })).status).toBe(200);
    expect(changes()).toBe(events + 1);
    const found = await problems();
    expect(found.map((p) => p.id)).toEqual(['dispatch_resources:worktree:dp_ssh']);
    expect(found[0]!.reason).toContain(`RCP-1's SSH worktree ${FOLDER} on Home server`);
    const what = found[0]!.explanation!.what;
    for (const words of [
      'RCP-1',
      'Home server',
      FOLDER,
      'branch eps5000/rcp-1-ssh',
      'uncommitted changes',
    ])
      expect(what).toContain(words);
    expect(found[0]!.explanation!.fix).toContain('by hand');
    const view = await needsYou();
    expect(
      view.handled_by_others?.find(
        (one) => one.id === 'problem:dispatch_resources:worktree:dp_ssh',
      ),
    ).toMatchObject({ resolver: 'producer' });
    // Another reason replaces the first.
    expect((await report('kept', { reason: 'not_on_origin' })).status).toBe(200);
    expect(rows()).toMatchObject([{ hold_reason: 'not_on_origin' }]);
    expect((await problems())[0]!.explanation!.what).toContain('not on origin');
    // Unreadable can be a work folder that isn't there (a disk not mounted).
    expect((await report('kept', { reason: 'unreadable' })).status).toBe(200);
    expect((await problems())[0]!.explanation!.fix).toContain(
      "If the folder isn't there, create /srv/docket.",
    );
  });

  it('raises the Problem an hour after the end when the runner never reported, and "removed" releases the row and clears it', async () => {
    await preparedWorker();
    end('lost');
    later(59);
    expect(await problems()).toEqual([]);
    later(2);
    const found = await problems();
    expect(found).toHaveLength(1);
    expect(found[0]!.explanation!.what).toContain('never reported');
    expect(found[0]!.explanation!.what).toContain(FOLDER);
    const events = changes();
    const removed = await report('removed');
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body).toMatchObject({ registered: true, state: 'released' });
    expect(rows()).toMatchObject([{ state: 'released', hold_reason: null, released_at: now() }]);
    expect(changes()).toBe(events + 1);
    expect(await problems()).toEqual([]);
    // A repeat changes nothing, and the lookup no longer says registered.
    expect((await report('removed')).body).toMatchObject({ registered: true, state: 'released' });
    expect(changes()).toBe(events + 1);
    expect((await lookup()).body.worktrees).toEqual([
      { dispatch_id: 'dp_ssh', registered: false, ended: true },
    ]);
  });

  it('answers a dispatch without a row without changing anything', async () => {
    await claim();
    end();
    const answer = await report('removed');
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ registered: false, state: null });
    expect(rows()).toEqual([]);
  });

  it('changes nothing in the host cleanup or the Release gate of the run it is bound to', async () => {
    await preparedWorker();
    insertItem(server.runtime.db, { id: 'RCP-9', status: 'progress' });
    sql().prepare("UPDATE items SET type='Epic' WHERE id='RCP-9'").run();
    sql().prepare("UPDATE items SET status='done', epic_id='RCP-9' WHERE id='RCP-1'").run();
    sql().prepare("UPDATE runs SET state='finished' WHERE id='run_ssh'").run();
    end();
    expect((await report('kept', { reason: 'stash' })).status).toBe(200);
    const { db, config } = server.runtime;
    const read = () => ({
      targets: cleanupTargets(db, config),
      registered: registerCleanupTargets(db),
      remaining: remainingTicketResources(db, config, 'RCP-9'),
    });
    const withRows = read();
    sql().prepare("DELETE FROM resource_register WHERE dispatch_id='dp_ssh'").run();
    expect(withRows).toEqual(read());
  });
});
