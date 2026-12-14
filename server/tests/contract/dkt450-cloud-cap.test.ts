import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';

const capability = 'host_test_capability_1234567890123456';
let s: TestServer;
let requestNo = 0;
const now = () => s.clock.now().toISOString();
const sql = () => s.runtime.db.sqlite;
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const boxConfig = JSON.stringify({
  provider: 'fake',
  create: ['fake'],
  reach: ['fake'],
  list: ['fake'],
  delete: ['fake'],
});

function ticket(id: string, project = 'RCP') {
  insertItem(s.runtime.db, { id, status: 'ready' });
  sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(`${project}-1`, id);
}
function box(id: string, cap = 1, price = 0.25, provider = 'fake') {
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd,weekly_cap_usd) VALUES (?,?,'box',?,10,0,?,?)",
    )
    .run(id, id, JSON.stringify({ ...JSON.parse(boxConfig), provider }), price, cap);
}
function dispatch(
  id: string,
  item: string,
  machine: string,
  state = 'queued',
  fields: {
    box_state?: string;
    box_hours?: number;
    cost_usd?: number;
    box_observed_at?: string;
    created_at?: string;
  } = {},
) {
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at,box_name,box_state,box_observed_at,box_hours,cost_usd)
    VALUES (?,?,?,?,?,'codex',?,'Ready','docket',?,?,?,?,?,?)`,
    )
    .run(
      id,
      item.split('-')[0],
      item,
      'implementer',
      machine,
      state,
      fields.created_at ?? now(),
      fields.box_state ? `docket-${id.replaceAll('_', '--')}` : null,
      fields.box_state ?? null,
      fields.box_observed_at ?? null,
      fields.box_hours ?? null,
      fields.cost_usd ?? null,
    );
}
async function post(path: string, body: Record<string, unknown>, lease?: string) {
  const response = await s.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': capability,
      'content-type': 'application/json',
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
    },
    body: JSON.stringify({ idempotency_key: `cap-${++requestNo}`, ...body }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

beforeEach(() => {
  s = createTestServer({
    env: { DOCKET_HOST_RECEIPT_KEY: capability, DOCKET_RUN_ADMISSION: '10' },
  });
  s.clock.current = new Date('2026-12-13T11:00:00.000Z');
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'ready' });
  sql().prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql()
    .prepare(
      "UPDATE worker_settings SET started_by='docket', role_agents_json='{" +
        '"implementer":"codex"' +
        "}' WHERE project_key='RCP'",
    )
    .run();
});
afterEach(async () => s.cleanup());

describe('DKT-450 weekly cloud money cap', () => {
  it('serializes two claims, counts a running box and keeps the refused dispatch queued', async () => {
    box('wm_box');
    ticket('RCP-2');
    ticket('RCP-3');
    ticket('RCP-4');
    dispatch('dp_running', 'RCP-2', 'wm_box', 'working', {
      box_state: 'created',
      box_observed_at: '2026-12-13T08:00:00.000Z',
    });
    dispatch('dp_a', 'RCP-3', 'wm_box');
    dispatch('dp_b', 'RCP-4', 'wm_box');
    const attempts = await Promise.all([
      post('/agent/dispatches/dp_a/claim', { runner_id: 'runner-a' }),
      post('/agent/dispatches/dp_b/claim', { runner_id: 'runner-b' }),
    ]);
    expect(attempts.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(attempts.find((a) => a.status === 409)?.body.error.message).toBe(
      'Weekly cloud cap reached ($1.00)',
    );
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM dispatches WHERE state='queued' AND id IN ('dp_a','dp_b')",
        )
        .get(),
    ).toEqual({ n: 1 });
    expect(sql().prepare("SELECT state FROM dispatches WHERE id='dp_running'").get()).toEqual({
      state: 'working',
    });
  });

  it('skips an over-cap queue entry and admits it after the UTC week turns or the owner raises the cap', async () => {
    box('wm_box');
    ticket('RCP-2');
    ticket('RCP-3');
    ticket('RCP-4');
    dispatch('dp_spent', 'RCP-2', 'wm_box', 'ended', {
      box_state: 'deleted',
      box_hours: 4,
      cost_usd: 1,
    });
    dispatch('dp_wait', 'RCP-3', 'wm_box');
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort) VALUES ('wm_local','This PC','local','{}',10,1)",
      )
      .run();
    dispatch('dp_local', 'RCP-4', 'wm_local');
    const next = await s.request('/agent/dispatches/wait', {
      headers: { 'x-docket-host-capability': capability },
    });
    expect(await next.json()).toMatchObject({ dispatch: { id: 'dp_local' } });
    expect((await post('/agent/dispatches/dp_wait/claim', { runner_id: 'runner' })).status).toBe(
      409,
    );
    s.clock.current = new Date('2026-12-14T00:00:00.000Z');
    expect((await post('/agent/dispatches/dp_wait/claim', { runner_id: 'runner' })).status).toBe(
      409,
    );
    s.clock.current = new Date('2026-12-15T00:00:00.000Z');
    expect((await post('/agent/dispatches/dp_wait/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
    ticket('RCP-5');
    dispatch('dp_raise', 'RCP-5', 'wm_box');
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=0.25 WHERE id='wm_box'").run();
    expect((await post('/agent/dispatches/dp_raise/claim', { runner_id: 'runner' })).status).toBe(
      409,
    );
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=1 WHERE id='wm_box'").run();
    expect((await post('/agent/dispatches/dp_raise/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
  });

  it('counts box hours on deleted reports before and after end, once per report', async () => {
    box('wm_box', 10);
    ticket('RCP-2');
    dispatch('dp_cost', 'RCP-2', 'wm_box');
    const claim = await post('/agent/dispatches/dp_cost/claim', { runner_id: 'runner' });
    const lease = claim.body.lease_token as string;
    const deleted = () =>
      post('/agent/boxes/events', {
        dispatch_id: 'dp_cost',
        lease_token: lease,
        box_name: 'docket-dp--cost',
        provider: 'fake',
        event: 'deleted',
        box_hours: 2,
      });
    expect((await deleted()).status).toBe(200);
    expect((await deleted()).status).toBe(200);
    expect(
      (
        await post(
          '/agent/dispatches/dp_cost/end',
          { outcome: 'ended', reason: 'Done', cost_usd: 3 },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      sql().prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id='dp_cost'").get(),
    ).toMatchObject({ box_hours: 2, cost_usd: 3.5 });
  });

  it('shows worker, epic and provider cost while agent spend never changes the box cap', async () => {
    box('wm_box');
    ticket('RCP-2');
    ticket('RCP-3');
    dispatch('dp_cost', 'RCP-2', 'wm_box', 'working', {
      box_state: 'created',
      box_observed_at: '2026-12-13T10:00:00.000Z',
      box_hours: 1,
      cost_usd: 50.25,
    });
    dispatch('dp_next', 'RCP-3', 'wm_box');
    sql()
      .prepare(
        "INSERT INTO worker_sessions (id,dispatch_id,agent,model,acp_session_id,started_at,usage_json,created_at,updated_at) VALUES ('ws_cost','dp_cost','codex','gpt-6.2-sol','session-1',?,'{" +
          '"input_tokens":100,"output_tokens":20,"cost_usd":50' +
          "}',?,?)",
      )
      .run(now(), now(), now());
    const response = await s.request('/api/workers');
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(
      body.groups
        .find((g: any) => g.epic_id === 'RCP-1')
        .rows.find((r: any) => r.dispatch_id === 'dp_cost'),
    ).toMatchObject({
      box_hours: 2,
      box_cost_usd: 0.5,
      agent_tokens: 120,
      agent_cost_usd: 50,
      cost_usd: 50.5,
    });
    expect(body.groups.find((g: any) => g.epic_id === 'RCP-1').week_cost_usd).toBe(50.5);
    expect(body.weekly_provider_costs).toContainEqual(
      expect.objectContaining({ provider: 'fake', cost_usd: 0.5 }),
    );
    expect((await post('/agent/dispatches/dp_next/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
  });
});
