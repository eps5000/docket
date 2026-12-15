import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
