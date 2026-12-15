import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupTargets,
  registerCleanupTargets,
  remainingTicketResources,
} from '../../src/domain/resource-cleanup.js';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { OWNER_ACTOR, SYSTEM_ACTOR, type WriteContext } from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
let server: TestServer;
let sequence = 0;

beforeEach(() => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
  server.clock.current = new Date('2026-12-13T11:00:00.000Z');
  insertProject(server.runtime.db, 'RCP');
  server.runtime.db.sqlite
    .prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'")
    .run();
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'ready' });
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Box','box',?,3,0,0.24,20)",
    )
    .run(
      JSON.stringify({
        provider: 'fake',
        create: ['fake'],
        reach: ['fake'],
        list: ['fake'],
        delete: ['fake'],
      }),
    );
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_box','RCP','RCP-1','implementer','wm_box','codex','queued','Ready','docket',?)",
    )
    .run(server.clock.now().toISOString());
});
afterEach(async () => server.cleanup());

async function post(path: string, body: Record<string, unknown>, lease?: string) {
  const response = await server.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': capability,
      'x-docket-runner-boxes': 'yes',
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify({ idempotency_key: `box-${++sequence}`, ...body }),
  });
  const text = await response.text();
  let reply: unknown;
  try {
    reply = JSON.parse(text);
  } catch {
    reply = { text };
  }
  return { status: response.status, body: reply };
}

async function claim() {
  const response = await post('/agent/dispatches/dp_box/claim', { runner_id: 'runner' });
  expect(response.status).toBe(200);
  return (response.body as { lease_token: string }).lease_token;
}

async function reportDeleted(lease: string, id = 'dp_box', hours = 0) {
  return post('/agent/boxes/events', {
    dispatch_id: id,
    lease_token: lease,
    box_name: `docket-${id.replaceAll('_', '--')}`,
    provider: 'fake',
    event: 'deleted',
    box_hours: hours,
  });
}

describe('DKT-449 box host contract', () => {
  it('reserves the named box in the claim transaction and only a deleted report frees it', async () => {
    const lease = await claim();
    const row = () =>
      server.runtime.db.sqlite
        .prepare("SELECT box_name,box_state,box_hours,cost_usd FROM dispatches WHERE id = 'dp_box'")
        .get();
    expect(row()).toMatchObject({ box_name: 'docket-dp--box', box_state: 'reserved' });
    expect((await post('/agent/dispatches/dp_box/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    expect(row()).toMatchObject({ box_state: 'reserved' });
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_box',
          lease_token: lease,
          box_name: 'docket-dp--box',
          provider: 'fake',
          event: 'deleted',
          box_hours: 0.25,
        })
      ).status,
    ).toBe(200);
    expect(row()).toMatchObject({ box_state: 'deleted', box_hours: 0.25, cost_usd: 0.06 });
  });

  it('accepts only the original holder deleted report after lease expiry and dispatch loss', async () => {
    const lease = await claim();
    server.runtime.db.sqlite
      .prepare(
        "UPDATE dispatches SET state = 'lost', lease_until = '2020-01-01T00:00:00Z' WHERE id = 'dp_box'",
      )
      .run();
    const report = (token: string, event: string) =>
      post('/agent/boxes/events', {
        dispatch_id: 'dp_box',
        lease_token: token,
        box_name: 'docket-dp--box',
        provider: 'fake',
        event,
        box_hours: 0.5,
      });
    expect((await report('f'.repeat(64), 'deleted')).status).toBe(403);
    expect((await report(lease, 'created')).status).toBe(403);
    expect((await report(lease, 'deleted')).status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_state,box_hours,cost_usd FROM dispatches WHERE id = 'dp_box'")
        .get(),
    ).toMatchObject({ box_state: 'deleted', box_hours: 0.5, cost_usd: 0.12 });
  });

  it('replays an original-token deleted report after twenty-four hours without billing twice', async () => {
    const lease = await claim();
    expect((await reportDeleted(lease, 'dp_box', 0.25)).status).toBe(200);
    server.runtime.db.sqlite
      .prepare(
        "UPDATE dispatches SET state = 'ended', ended_at = '2020-01-01T00:00:00Z', lease_until = '2020-01-01T00:00:00Z' WHERE id = 'dp_box'",
      )
      .run();
    expect((await reportDeleted(lease, 'dp_box', 0.25)).status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id = 'dp_box'")
        .get(),
    ).toMatchObject({ box_hours: 0.25, cost_usd: 0.06 });
  });

  it('requeues only after deletion and clears box identity while preserving billed hours', async () => {
    const lease = await claim();
    const route = '/agent/dispatches/dp_box/requeue';
    expect((await post(route, { reason: 'Capacity' }, lease)).status).toBe(409);
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_box',
          lease_token: lease,
          box_name: 'docket-dp--box',
          provider: 'fake',
          event: 'deleted',
          box_hours: 0.5,
        })
      ).status,
    ).toBe(200);
    expect((await post(route, { reason: 'Capacity' }, lease)).status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare(
          "SELECT state,box_name,box_state,box_observed_at,box_hours,cost_usd FROM dispatches WHERE id = 'dp_box'",
        )
        .get(),
    ).toMatchObject({
      state: 'queued',
      box_name: null,
      box_state: null,
      box_observed_at: null,
      box_hours: 0.5,
      cost_usd: 0.12,
    });
  });

  it('updates a parked dispatch reason on a repeated state report', async () => {
    const lease = await claim();
    expect(
      (
        await post(
          '/agent/dispatches/dp_box/state',
          { state: 'parked', reason: 'Run parked' },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await post(
          '/agent/dispatches/dp_box/state',
          { state: 'parked', reason: 'Box kept: unpushed work on eps5000/dkt-449' },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite.prepare("SELECT reason FROM dispatches WHERE id = 'dp_box'").get(),
    ).toMatchObject({ reason: 'Box kept: unpushed work on eps5000/dkt-449' });
  });
  it('requeues a starting dispatch with a plain reason and invalidates its old lease', async () => {
    const lease = await claim();
    server.runtime.db.sqlite
      .prepare(
        "UPDATE dispatches SET process_state = 'unreachable', state_observed_at = '2026-12-12T00:00:00Z' WHERE id = 'dp_box'",
      )
      .run();
    const route = '/agent/dispatches/dp_box/requeue';
    expect(
      (await post(route, { reason: 'Box provider is at capacity' }, 'f'.repeat(64))).status,
    ).toBe(403);
    expect((await post(route, { reason: 'Box provider is at capacity' }, lease)).status).toBe(409);
    expect((await reportDeleted(lease)).status).toBe(200);
    expect((await post(route, { reason: 'Box provider is at capacity' }, lease)).status).toBe(200);
    const row = server.runtime.db.sqlite
      .prepare(
        'SELECT state,reason,runner_id,lease_token_hash,process_state,state_observed_at FROM dispatches WHERE id = ?',
      )
      .get('dp_box');
    expect(row).toMatchObject({
      state: 'queued',
      reason: 'Box provider is at capacity',
      runner_id: null,
      lease_token_hash: null,
      process_state: null,
      state_observed_at: null,
    });
    expect((await post('/agent/dispatches/dp_box/state', { state: 'working' }, lease)).status).toBe(
      409,
    );
    expect((await post('/agent/dispatches/dp_box/claim', { runner_id: 'runner-2' })).status).toBe(
      200,
    );
  });

  it('refuses expired and ended requeue attempts', async () => {
    const lease = await claim();
    const route = '/agent/dispatches/dp_box/requeue';
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_box',
          lease_token: lease,
          box_name: 'docket-dp--box',
          provider: 'fake',
          event: 'created',
        })
      ).status,
    ).toBe(200);
    expect((await post(route, { reason: 'Box already exists' }, lease)).status).toBe(409);
    server.runtime.db.sqlite
      .prepare("UPDATE dispatches SET lease_until = '2020-01-01T00:00:00Z' WHERE id = 'dp_box'")
      .run();
    expect((await post(route, { reason: 'Box create timed out' }, lease)).status).not.toBe(200);
    server.runtime.db.sqlite
      .prepare("UPDATE dispatches SET state = 'ended' WHERE id = 'dp_box'")
      .run();
    expect((await post(route, { reason: 'Box create timed out' }, lease)).status).not.toBe(200);
  });

  it('records box hours from creation through confirmed deletion and rejects another box name', async () => {
    const lease = await claim();
    const route = '/agent/boxes/events';
    const event = (name: string, kind: string, observed_at: string, box_hours?: number) =>
      post(route, {
        dispatch_id: 'dp_box',
        lease_token: lease,
        box_name: name,
        provider: 'fake',
        event: kind,
        observed_at,
        ...(box_hours === undefined ? {} : { box_hours }),
      });
    expect((await event('docket-dp--box', 'created', '2026-12-13T10:00:00.000Z')).status).toBe(200);
    expect((await event('other-box', 'deleted', '2026-12-13T10:30:00.000Z')).status).toBe(403);
    expect((await event('docket-dp--box', 'deleted', '2026-12-13T10:30:00.000Z', 0.5)).status).toBe(
      200,
    );
    expect((await post('/agent/dispatches/dp_box/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    expect(
      (await post('/agent/dispatches/dp_box/state', { state: 'starting' }, lease)).status,
    ).toBe(200);
    expect((await event('docket-dp--box', 'created', '2026-12-13T10:40:00.000Z')).status).toBe(200);
    expect(
      (await event('docket-dp--box', 'deleted', '2026-12-13T10:55:00.000Z', 0.25)).status,
    ).toBe(200);
    const row = server.runtime.db.sqlite
      .prepare('SELECT box_hours,cost_usd,box_state FROM dispatches WHERE id = ?')
      .get('dp_box');
    expect(row).toMatchObject({ box_hours: 0.75, cost_usd: 0.18, box_state: 'deleted' });
    expect(
      (await post('/agent/dispatches/dp_box/end', { outcome: 'ended', reason: 'Done' }, lease))
        .status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite.prepare("SELECT cost_usd FROM dispatches WHERE id = 'dp_box'").get(),
    ).toMatchObject({ cost_usd: 0.18 });
  });

  it('returns the configured hard slots and hourly price to the runner', async () => {
    const response = await post('/agent/dispatches/dp_box/claim', { runner_id: 'runner' });
    expect(response.status).toBe(200);
    expect((response.body as { machine: object }).machine).toMatchObject({
      id: 'wm_box',
      slots: 3,
      hourly_price_usd: 0.24,
    });
  });

  it('refuses a second box claim at the hard slot cap and admits it after requeue', async () => {
    server.runtime.db.sqlite
      .prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_box'")
      .run();
    insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_second','RCP','RCP-2','implementer','wm_box','codex','queued','Ready','docket',?)",
      )
      .run(server.clock.now().toISOString());
    const lease = await claim();
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      409,
    );
    expect(
      server.runtime.db.sqlite.prepare("SELECT state FROM dispatches WHERE id = 'dp_second'").get(),
    ).toMatchObject({ state: 'queued' });
    expect((await reportDeleted(lease)).status).toBe(200);
    expect(
      (await post('/agent/dispatches/dp_box/requeue', { reason: 'Capacity' }, lease)).status,
    ).toBe(200);
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      200,
    );
  });

  it('shares a provider slot cap across two box machines', async () => {
    server.runtime.db.sqlite
      .prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_box'")
      .run();
    const config = server.runtime.db.sqlite
      .prepare("SELECT config_json FROM worker_machines WHERE id = 'wm_box'")
      .get() as { config_json: string };
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd) VALUES ('wm_box2','Box 2','box',?,1,1,0.24)",
      )
      .run(config.config_json);
    insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_second','RCP','RCP-2','implementer','wm_box2','codex','queued','Ready','docket',?)",
      )
      .run(server.clock.now().toISOString());

    const first = await claim();
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      409,
    );
    expect(
      server.runtime.db.sqlite.prepare("SELECT state FROM dispatches WHERE id = 'dp_second'").get(),
    ).toMatchObject({ state: 'queued' });
    expect((await reportDeleted(first)).status).toBe(200);
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      200,
    );
  });

  it('reserves a free slot on wake and retains it until a deleted report', async () => {
    server.runtime.db.sqlite
      .prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_box'")
      .run();
    const lease = await claim();
    expect((await reportDeleted(lease)).status).toBe(200);
    server.runtime.db.sqlite
      .prepare("UPDATE dispatches SET state = 'parked' WHERE id = 'dp_box'")
      .run();
    insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_second','RCP','RCP-2','implementer','wm_box','codex','queued','Ready','docket',?)",
      )
      .run(server.clock.now().toISOString());
    const other = (await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' }))
      .body as { lease_token: string };
    expect(
      (await post('/agent/dispatches/dp_box/state', { state: 'starting' }, lease)).status,
    ).toBe(409);
    expect((await reportDeleted(other.lease_token, 'dp_second')).status).toBe(200);
    expect(
      (await post('/agent/dispatches/dp_second/requeue', { reason: 'No box' }, other.lease_token))
        .status,
    ).toBe(200);
    expect(
      (await post('/agent/dispatches/dp_box/state', { state: 'starting' }, lease)).status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_state FROM dispatches WHERE id = 'dp_box'")
        .get(),
    ).toMatchObject({ box_state: 'reserved' });
    expect((await post('/agent/dispatches/dp_box/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_state FROM dispatches WHERE id = 'dp_box'")
        .get(),
    ).toMatchObject({ box_state: 'reserved' });
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      409,
    );
    expect((await reportDeleted(lease)).status).toBe(200);
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      200,
    );
  });

  it('counts retained boxes after their dispatch ended against the provider cap', async () => {
    server.runtime.db.sqlite
      .prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_box'")
      .run();
    server.runtime.db.sqlite
      .prepare(
        "UPDATE dispatches SET state = 'ended', box_name = 'docket-dp--box', box_state = 'setup' WHERE id = 'dp_box'",
      )
      .run();
    insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_second','RCP','RCP-2','implementer','wm_box','codex','queued','Ready','docket',?)",
      )
      .run(server.clock.now().toISOString());
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      409,
    );
  });

  it('review 10: deleted boxes cannot bypass the cap through a direct report or parked-to-working state', async () => {
    server.runtime.db.sqlite
      .prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_box'")
      .run();
    const first = await claim();
    expect((await reportDeleted(first)).status).toBe(200);
    expect((await post('/agent/dispatches/dp_box/state', { state: 'parked' }, first)).status).toBe(
      200,
    );
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd) VALUES ('wm_box2','Box 2','box',?,1,1,0.24)",
      )
      .run(
        JSON.stringify({
          provider: 'fake',
          create: ['fake'],
          reach: ['fake'],
          list: ['fake'],
          delete: ['fake'],
        }),
      );
    insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_second','RCP','RCP-2','implementer','wm_box2','codex','queued','Ready','docket',?)",
      )
      .run(server.clock.now().toISOString());
    expect((await post('/agent/dispatches/dp_second/claim', { runner_id: 'other' })).status).toBe(
      200,
    );
    expect((await post('/agent/dispatches/dp_box/state', { state: 'working' }, first)).status).toBe(
      409,
    );
    for (const event of ['created', 'reachable', 'setup', 'failed']) {
      const response = await post('/agent/boxes/events', {
        dispatch_id: 'dp_box',
        lease_token: first,
        box_name: 'docket-dp--box',
        provider: 'fake',
        event,
      });
      expect(response.status, event).toBe(409);
      server.runtime.db.sqlite
        .prepare("UPDATE dispatches SET box_state = 'deleted' WHERE id = 'dp_box'")
        .run();
    }
  });

  it('review 11: wake clears the old observed time before an absent reserved box is deleted', async () => {
    const lease = await claim();
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_box',
          lease_token: lease,
          box_name: 'docket-dp--box',
          provider: 'fake',
          event: 'created',
          observed_at: '2026-12-13T10:00:00.000Z',
        })
      ).status,
    ).toBe(200);
    expect((await reportDeleted(lease, 'dp_box', 1)).status).toBe(200);
    expect((await post('/agent/dispatches/dp_box/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    expect(
      (await post('/agent/dispatches/dp_box/state', { state: 'starting' }, lease)).status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_observed_at FROM dispatches WHERE id = 'dp_box'")
        .get(),
    ).toMatchObject({ box_observed_at: null });
    server.clock.current = new Date('2026-12-13T18:00:00.000Z');
    server.runtime.db.sqlite
      .prepare("UPDATE dispatches SET lease_until = '2026-12-13T19:00:00.000Z' WHERE id = 'dp_box'")
      .run();
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_box',
          lease_token: lease,
          box_name: 'docket-dp--box',
          provider: 'fake',
          event: 'deleted',
          observed_at: '2026-12-13T18:00:00.000Z',
        })
      ).status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id = 'dp_box'")
        .get(),
    ).toMatchObject({ box_hours: 1, cost_usd: 0.24 });
  });
});

/** DKT-527: the routes of the sweep, and the Problem that Docket raises from its own record. */
describe('DKT-527 the sweep host routes', () => {
  const sql = () => server.runtime.db.sqlite;
  const row = () =>
    sql()
      .prepare(
        "SELECT box_state,box_hours,box_finding,box_finding_at,version FROM dispatches WHERE id = 'dp_box'",
      )
      .get() as Record<string, unknown>;
  const openBoxes = () =>
    sql()
      .prepare("SELECT provider FROM worker_boxes WHERE dispatch_id='dp_box' AND ended_at IS NULL")
      .all();
  const deleted = (body: Record<string, unknown> = {}) =>
    post('/agent/boxes/deleted', {
      dispatch_id: 'dp_box',
      box_name: 'docket-dp--box',
      provider: 'fake',
      ...body,
    });
  /** A worker on a box that was made, whose run worked on a branch; then its dispatch ends. */
  async function created({ ends = 'lost' as string | null } = {}) {
    const lease = await claim();
    const at = server.clock.now().toISOString();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,workspace,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_box','RCP-1','codex','implementer',1,'failed',?,?,'session',?,?)",
      )
      .run(JSON.stringify({ path: '/work/rcp-1', branch: 'eps5000/rcp-1-box' }), at, at, at);
    sql().prepare("UPDATE dispatches SET run_id='run_box' WHERE id='dp_box'").run();
    const made = await post('/agent/boxes/events', {
      dispatch_id: 'dp_box',
      lease_token: lease,
      box_name: 'docket-dp--box',
      provider: 'fake',
      event: 'created',
    });
    expect(made.status).toBe(200);
    if (ends)
      sql().prepare('UPDATE dispatches SET state=?, ended_at=? WHERE id=?').run(ends, at, 'dp_box');
    return lease;
  }
  const boxProblems = async () => {
    const body = (await (await server.request('/api/needs-you?scope=RCP')).json()) as {
      problems?: { id: string; reason: string; explanation?: { what: string } }[];
      agent_problems?: { id: string; reason: string; explanation?: { what: string } }[];
    };
    return [...(body.problems ?? []), ...(body.agent_problems ?? [])].filter((p) =>
      p.id.startsWith('dispatch_resources:box:'),
    );
  };
  const later = (minutes: number) => {
    server.clock.current = new Date(server.clock.now().getTime() + minutes * 60_000);
  };

  it('gives the runner its box machines without a claim', async () => {
    const response = await server.request('/agent/boxes/machines', {
      headers: { 'x-docket-host-capability': capability },
    });
    expect(response.status).toBe(200);
    const { machines } = (await response.json()) as {
      machines: { id: string; provider: string; config: { list: string[] } }[];
    };
    expect(machines).toEqual([
      expect.objectContaining({ id: 'wm_box', provider: 'fake', config: expect.anything() }),
    ]);
    expect(machines[0]!.config.list).toEqual(['fake']);
    expect((await server.request('/agent/boxes/machines')).status).toBe(403);
  });

  it('tells for each listed name whether Docket has its dispatch, whether it ended, and its providers', async () => {
    await created();
    const look = await post('/agent/boxes/lookup', {
      runner_id: 'runner',
      names: ['docket-dp--box', 'docket-dp--nobody', 'docket-dp--box'],
    });
    expect(look.status).toBe(200);
    expect((look.body as { boxes: unknown[] }).boxes).toEqual([
      {
        name: 'docket-dp--box',
        known: true,
        ended: true,
        mine: true,
        claimed_by_other: false,
        providers: ['fake'],
        registered: ['fake'],
        project_key: 'RCP',
      },
      {
        name: 'docket-dp--nobody',
        known: false,
        ended: false,
        mine: false,
        claimed_by_other: false,
        providers: [],
        registered: [],
      },
    ]);
    sql().prepare("UPDATE dispatches SET state='working', ended_at=NULL WHERE id='dp_box'").run();
    const running = await post('/agent/boxes/lookup', {
      runner_id: 'another',
      names: ['docket-dp--box'],
    });
    expect((running.body as { boxes: unknown[] }).boxes).toEqual([
      {
        name: 'docket-dp--box',
        known: true,
        ended: false,
        mine: false,
        claimed_by_other: true,
        providers: ['fake'],
        registered: ['fake'],
        project_key: 'RCP',
      },
    ]);
    expect((await post('/agent/boxes/lookup', { runner_id: 'r', names: ['x'] })).status).toBe(400);
  });

  it('accepts "prepared" once a box is made, and it changes no box state', async () => {
    const lease = await created({ ends: null });
    const prepared = await post('/agent/boxes/events', {
      dispatch_id: 'dp_box',
      lease_token: lease,
      box_name: 'docket-dp--box',
      provider: 'fake',
      event: 'prepared',
    });
    expect(prepared.status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'created' });
  });

  it('takes "deleted" without a lease only for a dispatch that ended or was lost, once', async () => {
    await created({ ends: null });
    expect((await deleted()).status).toBe(409);
    expect(row()).toMatchObject({ box_state: 'created' });
    sql().prepare("UPDATE dispatches SET state='ended' WHERE id='dp_box'").run();
    later(30);
    expect((await deleted({ box_name: 'docket-dp--other' })).status).toBe(403);
    expect(row()).toMatchObject({ box_state: 'created' });
    const done = await deleted();
    expect(done.status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'deleted', box_hours: 0.5 });
    expect(openBoxes()).toEqual([]);
    const before = row().version;
    expect((await deleted()).status).toBe(200);
    expect(row().version).toBe(before);
    const outsider = await server.request('/agent/boxes/deleted', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotency_key: 'k-outsider', dispatch_id: 'dp_box' }),
    });
    expect(outsider.status).toBe(403);
  });

  it('compares "deleted" with the provider saved for the box, and an earlier one leaves the current box open', async () => {
    await created();
    const at = server.clock.now().toISOString();
    // Its first box was at another provider, given up on; the box of now is its second.
    sql().prepare("UPDATE worker_boxes SET generation=2 WHERE dispatch_id='dp_box'").run();
    sql()
      .prepare(
        "INSERT INTO worker_boxes (id,dispatch_id,generation,provider,machine_id,reserved_at,ended_at,hours,created_at,updated_at) VALUES ('wb_old','dp_box',1,'old','wm_box',?,?,0,?,?)",
      )
      .run(at, at, at, at);
    expect((await deleted({ provider: 'old' })).status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'created' });
    expect(openBoxes()).toEqual([{ provider: 'fake' }]);
    // The owner changed the machine's provider meanwhile: the saved one still counts.
    sql()
      .prepare("UPDATE worker_machines SET config_json=? WHERE id='wm_box'")
      .run(JSON.stringify({ provider: 'other', list: ['x'], create: ['x'], delete: ['x'] }));
    expect((await deleted({ provider: 'other' })).status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'created' });
    expect((await deleted()).status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'deleted' });
  });

  it('takes the runner\'s leased "deleted" by the provider saved for the box too', async () => {
    const lease = await created({ ends: null });
    const at = server.clock.now().toISOString();
    sql().prepare("UPDATE worker_boxes SET generation=2 WHERE dispatch_id='dp_box'").run();
    sql()
      .prepare(
        "INSERT INTO worker_boxes (id,dispatch_id,generation,provider,machine_id,reserved_at,ended_at,hours,created_at,updated_at) VALUES ('wb_old','dp_box',1,'old','wm_box',?,?,0,?,?)",
      )
      .run(at, at, at, at);
    const event = (provider: string) =>
      post('/agent/boxes/events', {
        dispatch_id: 'dp_box',
        lease_token: lease,
        box_name: 'docket-dp--box',
        provider,
        event: 'deleted',
      });
    expect((await event('old')).status).toBe(200);
    expect([row().box_state, openBoxes()]).toEqual(['created', [{ provider: 'fake' }]]);
    sql()
      .prepare("UPDATE worker_machines SET config_json=? WHERE id='wm_box'")
      .run(JSON.stringify({ provider: 'other', list: ['x'], create: ['x'], delete: ['x'] }));
    expect((await event('fake')).status).toBe(200);
    expect([row().box_state, openBoxes()]).toEqual(['deleted', []]);
  });

  it('counts a box without any box row once, by its machine, as before DKT-527', async () => {
    await created({ ends: 'ended' });
    sql().prepare("DELETE FROM worker_boxes WHERE dispatch_id='dp_box'").run();
    later(30);
    expect((await deleted()).status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'deleted', box_hours: 0.5 });
    const before = row().version;
    later(30);
    expect((await deleted({ observed_at: server.clock.now().toISOString() })).status).toBe(200);
    expect(row()).toMatchObject({ box_hours: 0.5, version: before });
    // Deleted before the box table: no row at all, and a repeat still changes nothing.
    sql().prepare("DELETE FROM worker_boxes WHERE dispatch_id='dp_box'").run();
    later(30);
    expect((await deleted({ observed_at: server.clock.now().toISOString() })).status).toBe(200);
    expect(row()).toMatchObject({ box_hours: 0.5, version: before });
  });

  it('clears a finding about a box that is still there once it is reported deleted', async () => {
    await created();
    const found = await post('/agent/boxes/findings', {
      dispatch_id: 'dp_box',
      box_name: 'docket-dp--box',
      provider: 'fake',
      finding: 'delete_failed',
    });
    expect(found.status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'created', box_finding: 'delete_failed' });
    expect(await boxProblems()).toHaveLength(1);
    expect((await deleted()).status).toBe(200);
    expect(row()).toMatchObject({ box_state: 'deleted', box_finding: null, box_finding_at: null });
    expect(await boxProblems()).toEqual([]);
  });

  it('raises dispatch_resources once, an hour after the end, naming the branch, until "deleted"', async () => {
    await created();
    later(59);
    expect(await boxProblems()).toEqual([]);
    later(2);
    const found = await boxProblems();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: 'dispatch_resources:box:dp_box' });
    expect(found[0]!.explanation?.what).toContain('eps5000/rcp-1-box');
    // Routed like a failed run: the producer reads it and acts.
    const view = (await (await server.request('/api/needs-you?scope=RCP')).json()) as {
      handled_by_others?: { id: string; resolver: string; next_step: string }[];
    };
    expect(
      view.handled_by_others?.find((one) => one.id === 'problem:dispatch_resources:box:dp_box'),
    ).toMatchObject({ resolver: 'producer', next_step: expect.stringContaining('redispatch') });
    expect((await deleted()).status).toBe(200);
    expect(await boxProblems()).toEqual([]);
  });

  it("names a requested worker's commit, as it has no branch (review N3)", async () => {
    await created();
    const sha = 'a'.repeat(40);
    sql()
      .prepare("UPDATE runs SET workspace=? WHERE id='run_box'")
      .run(JSON.stringify({ base_ref: 'origin/main', head_sha: sha, path: '/work/rcp-1' }));
    sql().prepare("UPDATE dispatches SET requested_by='producer' WHERE id='dp_box'").run();
    later(61);
    const [found] = await boxProblems();
    expect(found!.explanation?.what).toContain(`commit ${sha}`);
  });

  it('raises it at once for a finding of the sweep, also after the box was reported deleted', async () => {
    await created({ ends: null });
    const finding = (name: string) =>
      post('/agent/boxes/findings', {
        dispatch_id: 'dp_box',
        box_name: 'docket-dp--box',
        provider: 'fake',
        finding: name,
      });
    expect((await finding('work_not_on_origin')).status).toBe(409);
    sql()
      .prepare("UPDATE dispatches SET state='ended', ended_at=? WHERE id='dp_box'")
      .run(server.clock.now().toISOString());
    expect((await deleted()).status).toBe(200);
    expect(await boxProblems()).toEqual([]);
    // A late box turned up after its record closed, and its work is not on origin.
    expect((await finding('work_not_on_origin')).status).toBe(200);
    expect(row()).toMatchObject({ box_finding: 'work_not_on_origin' });
    const found = await boxProblems();
    expect(found.map((p) => p.id)).toEqual(['dispatch_resources:box:dp_box']);
    expect(found[0]!.explanation?.what).toContain('eps5000/rcp-1-box');
    expect((await finding('delete_failed')).status).toBe(200);
    expect(await boxProblems()).toHaveLength(1);
    expect((await finding('anything')).status).toBe(400);
    // Once the sweep deleted it and a complete listing lacks it, the finding goes.
    expect((await deleted()).status).toBe(200);
    expect(row()).toMatchObject({ box_finding: null, box_finding_at: null });
    expect(await boxProblems()).toEqual([]);
  });
});

describe('DKT-753 boxes and remote worktrees in the resource register', () => {
  const sql = () => server.runtime.db.sqlite;
  const as = <T>(fn: (w: WriteContext) => T, actor = SYSTEM_ACTOR): T =>
    server.runtime.write.run({ actor, operation: `test.${++sequence}`, args: {} }, fn).result;
  const registered = () =>
    sql()
      .prepare(
        "SELECT request_key,kind,state,custody,item_id,run_id,host_id,lease_holder,released_at FROM resource_register WHERE dispatch_id='dp_box' ORDER BY request_key",
      )
      .all() as Record<string, string | null>[];
  const event = (lease: string, name: string, provider = 'fake') =>
    post('/agent/boxes/events', {
      dispatch_id: 'dp_box',
      lease_token: lease,
      box_name: 'docket-dp--box',
      provider,
      event: name,
    });
  const run = (id: string, state = 'open', dispatch: string | null = null) => {
    const at = server.clock.now().toISOString();
    sql()
      .prepare(
        `INSERT INTO runs (id,item_id,client,label,is_lead,state,orchestrator,workspace,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at)
         VALUES (?,'RCP-1','codex','implementer',1,?,?,?,?,'session',?,?,?)`,
      )
      .run(
        id,
        state,
        dispatch ? JSON.stringify({ name: 'docket', dispatch_id: dispatch }) : null,
        JSON.stringify({ path: '/work/rcp-1', branch: 'eps5000/rcp-1-box' }),
        at,
        '2099-01-01T00:00:00.000Z',
        at,
        at,
      );
  };
  const row = (key: string, fields: Record<string, unknown>) => ({
    request_key: key,
    custody: 'exact',
    item_id: 'RCP-1',
    host_id: 'fake',
    lease_holder: 'dp_box',
    ...fields,
  });

  it('registers the box at "created" and its worktree at "prepared" before the run, binds the run at the session and releases both at "deleted"', async () => {
    const lease = await claim();
    expect((await event(lease, 'created')).status).toBe(200);
    const box = { kind: 'box', state: 'active', run_id: null, released_at: null };
    expect(registered()).toEqual([row('box_dp_box_1', box)]);
    expect((await event(lease, 'prepared')).status).toBe(200);
    expect((await event(lease, 'prepared')).status).toBe(200);
    const tree = { ...box, kind: 'remote_worktree' };
    expect(registered()).toEqual([row('box_dp_box_1', box), row('rwt_dp_box_1', tree)]);
    run('run_box');
    const session = await post(
      '/agent/dispatches/dp_box/session',
      { agent: 'codex', acp_session_id: 'acp-1', run_id: 'run_box' },
      lease,
    );
    expect(session.status).toBe(200);
    expect(registered().map((one) => one.run_id)).toEqual(['run_box', 'run_box']);
    server.clock.current = new Date('2026-12-13T11:30:00.000Z');
    expect((await event(lease, 'deleted')).status).toBe(200);
    const released = {
      state: 'released',
      run_id: 'run_box',
      released_at: '2026-12-13T11:30:00.000Z',
    };
    expect(registered()).toEqual([
      row('box_dp_box_1', { ...box, ...released }),
      row('rwt_dp_box_1', { ...tree, ...released }),
    ]);
  });

  it("binds the run when the owner's stop gives the dispatch its run, before any session", async () => {
    const lease = await claim();
    expect((await event(lease, 'created')).status).toBe(200);
    run('run_claimed', 'open', 'dp_box');
    as((w) => dispatchesService.ownerStop(w, 'dp_box'), OWNER_ACTOR);
    expect(sql().prepare("SELECT run_id FROM dispatches WHERE id='dp_box'").pluck().get()).toBe(
      'run_claimed',
    );
    expect(registered().map((one) => one.run_id)).toEqual(['run_claimed']);
  });

  it('writes a dispatch\'s run on its rows at once when it has one, and the sweep\'s "deleted" releases them at that provider only', async () => {
    const lease = await claim();
    run('run_box');
    sql().prepare("UPDATE dispatches SET run_id='run_box' WHERE id='dp_box'").run();
    expect((await event(lease, 'created')).status).toBe(200);
    expect((await event(lease, 'prepared')).status).toBe(200);
    expect(registered().map((one) => [one.kind, one.run_id])).toEqual([
      ['box', 'run_box'],
      ['remote_worktree', 'run_box'],
    ]);
    // Two earlier providers' boxes were registered too; their "deleted" leaves the current rows.
    const at = server.clock.now().toISOString();
    sql().prepare("UPDATE worker_boxes SET generation=3 WHERE dispatch_id='dp_box'").run();
    sql()
      .prepare(
        "UPDATE resource_register SET request_key=replace(request_key,'_1','_3') WHERE dispatch_id='dp_box'",
      )
      .run();
    ['old', 'older'].forEach((provider, n) => {
      sql()
        .prepare(
          "INSERT INTO worker_boxes (id,dispatch_id,generation,provider,machine_id,reserved_at,ended_at,hours,created_at,updated_at) VALUES (?,'dp_box',?,?,'wm_box',?,?,0,?,?)",
        )
        .run(`wb_${provider}`, n + 1, provider, at, at, at, at);
      sql()
        .prepare(
          `INSERT INTO resource_register (id,request_key,request_hash,kind,state,custody,item_id,run_id,dispatch_id,host_id,receipt_boundary,lease_holder,lease_expires_at,created_at,updated_at)
           VALUES (?,?,'','box','active','exact','RCP-1','run_box','dp_box',?,'after_start','dp_box',?,?,?)`,
        )
        .run(`rrg_${provider}`, `box_dp_box_${n + 1}`, provider, at, at, at);
    });
    const states = () => registered().map((one) => [one.request_key, one.host_id, one.state]);
    // The runner's leased report, then the sweep's, each for its own provider only.
    expect((await event(lease, 'deleted', 'old')).status).toBe(200);
    sql().prepare("UPDATE dispatches SET state='ended', ended_at=? WHERE id='dp_box'").run(at);
    const gone = (provider: string) =>
      post('/agent/boxes/deleted', {
        dispatch_id: 'dp_box',
        box_name: 'docket-dp--box',
        provider,
      });
    expect((await gone('older')).status).toBe(200);
    expect(states()).toEqual([
      ['box_dp_box_1', 'old', 'released'],
      ['box_dp_box_2', 'older', 'released'],
      ['box_dp_box_3', 'fake', 'active'],
      ['rwt_dp_box_3', 'fake', 'active'],
    ]);
    expect((await gone('fake')).status).toBe(200);
    expect(states().map((one) => one[2])).toEqual(['released', 'released', 'released', 'released']);
  });

  it('a requeue to another runner leaves the first box released and registers the next one anew (review 1 N3)', async () => {
    const first = await claim();
    for (const name of ['created', 'prepared', 'deleted'])
      expect((await event(first, name)).status).toBe(200);
    expect(
      (await post('/agent/dispatches/dp_box/requeue', { reason: 'Capacity' }, first)).status,
    ).toBe(200);
    const claimed = await post('/agent/dispatches/dp_box/claim', { runner_id: 'another' });
    expect(claimed.status).toBe(200);
    const second = (claimed.body as { lease_token: string }).lease_token;
    for (const name of ['created', 'prepared'])
      expect((await event(second, name)).status).toBe(200);
    expect(registered().map((one) => [one.request_key, one.state])).toEqual([
      ['box_dp_box_1', 'released'],
      ['box_dp_box_2', 'active'],
      ['rwt_dp_box_1', 'released'],
      ['rwt_dp_box_2', 'active'],
    ]);
    // The old lease reports nothing about the new box.
    expect((await event(first, 'deleted')).status).toBe(403);
    expect(registered().filter((one) => one.state === 'active')).toHaveLength(2);
  });

  it('tells the sweep at which providers a dispatch has a registered box', async () => {
    const lease = await claim();
    const look = async () =>
      (
        (await post('/agent/boxes/lookup', { runner_id: 'runner', names: ['docket-dp--box'] }))
          .body as { boxes: { registered: string[] }[] }
      ).boxes[0]!.registered;
    expect(await look()).toEqual([]);
    expect((await event(lease, 'created')).status).toBe(200);
    expect(await look()).toEqual(['fake']);
    // Released rows still count: Docket made that box.
    expect((await event(lease, 'deleted')).status).toBe(200);
    expect(await look()).toEqual(['fake']);
  });

  it('reads only box kinds behind a box key: another kind with that key is neither registered nor released (review 1 N5)', async () => {
    const lease = await claim();
    run('run_box');
    const at = server.clock.now().toISOString();
    sql()
      .prepare(
        `INSERT INTO resource_register (id,request_key,request_hash,kind,state,custody,item_id,run_id,dispatch_id,host_id,receipt_boundary,lease_holder,lease_expires_at,created_at,updated_at)
         VALUES ('rrg_tree','box_dp_box_1','h','worktree','active','exact','RCP-1','run_box','dp_box','local','before_use','run_box',?,?,?)`,
      )
      .run(at, at, at);
    expect((await event(lease, 'created')).status).toBe(200);
    const look = await post('/agent/boxes/lookup', {
      runner_id: 'runner',
      names: ['docket-dp--box'],
    });
    expect((look.body as { boxes: { registered: string[] }[] }).boxes[0]!.registered).toEqual([]);
    expect((await event(lease, 'deleted')).status).toBe(200);
    expect(registered().map((one) => [one.kind, one.state])).toEqual([['worktree', 'active']]);
  });

  it('changes nothing in the host cleanup or the Release gate of the run it is bound to', async () => {
    const lease = await claim();
    run('run_box');
    sql().prepare("UPDATE dispatches SET run_id='run_box' WHERE id='dp_box'").run();
    expect((await event(lease, 'created')).status).toBe(200);
    expect((await event(lease, 'prepared')).status).toBe(200);
    insertItem(server.runtime.db, { id: 'RCP-9', status: 'progress' });
    sql().prepare("UPDATE items SET type='Epic' WHERE id='RCP-9'").run();
    sql().prepare("UPDATE items SET status='done', epic_id='RCP-9' WHERE id='RCP-1'").run();
    sql().prepare("UPDATE runs SET state='finished' WHERE id='run_box'").run();
    const { db, config } = server.runtime;
    const read = () => ({
      targets: cleanupTargets(db, config),
      registered: registerCleanupTargets(db),
      remaining: remainingTicketResources(db, config, 'RCP-9'),
    });
    const withRows = read();
    sql().prepare("DELETE FROM resource_register WHERE dispatch_id='dp_box'").run();
    expect(withRows).toEqual(read());
    expect(withRows.targets.targets.map((one) => one.run_id)).toEqual(['run_box']);
  });

  it("shows the rows in the register, and only the runner's box reports change them", async () => {
    const lease = await claim();
    expect((await event(lease, 'created')).status).toBe(200);
    const list = (await (await server.request('/api/resource-register?kind=box')).json()) as {
      rows: {
        id: string;
        run_id: string | null;
        lease_recheck_due: boolean;
        next_action: string;
      }[];
    };
    expect(list.rows).toEqual([
      expect.objectContaining({
        run_id: null,
        lease_recheck_due: false,
        next_action: 'await_runner_report',
      }),
    ]);
    const id = list.rows[0]!.id;
    const register = server.runtime.services.resourceRegister;
    const request_key = 'box_dp_box_1';
    for (const change of [
      (w: WriteContext) => register.release(w, id, { request_key }, true),
      (w: WriteContext) => register.outcome(w, id, { request_key, outcome: 'failed' }, true),
      (w: WriteContext) => register.renew(w, id, { request_key, lease_seconds: 600 }, true),
      (w: WriteContext) =>
        register.transfer(w, id, { request_key, target_run_id: 'run_x', lease_seconds: 600 }),
      (w: WriteContext) =>
        register.settle(w, id, {
          request_key,
          observed_at: server.clock.now().toISOString(),
          proof: { result: 'never_created', ledger: 'action_not_started' },
        }),
    ])
      expect(() => as(change, OWNER_ACTOR)).toThrow(/runner's box reports/);
    expect(registered()).toEqual([
      row('box_dp_box_1', { kind: 'box', state: 'active', run_id: null, released_at: null }),
    ]);
  });
});
