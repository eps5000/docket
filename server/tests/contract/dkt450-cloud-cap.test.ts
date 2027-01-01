import { boxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';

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
function box(id: string, cap: number | null = 1, price: number | null = 0.25, provider = 'fake') {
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
      fields.box_state ? boxName(id, s.runtime.secrets.instanceId()) : null,
      fields.box_state ?? null,
      fields.box_observed_at ?? null,
      fields.box_hours ?? null,
      fields.cost_usd ?? null,
    );
  if (fields.box_state) {
    const config = sql()
      .prepare('SELECT kind,config_json,hourly_price_usd AS price FROM worker_machines WHERE id=?')
      .get(machine) as { kind: string; config_json: string; price: number | null };
    if (config.kind === 'box') {
      const provider = (JSON.parse(config.config_json) as { provider: string }).provider;
      const reserved = fields.created_at ?? now();
      const insert = sql().prepare(
        `INSERT INTO worker_boxes
         (id,dispatch_id,generation,provider,machine_id,hourly_price_usd,reserved_at,started_at,ended_at,hours,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      if (fields.box_state === 'created' && fields.box_hours) {
        insert.run(
          `wb_${id}_1`,
          id,
          1,
          provider,
          machine,
          config.price,
          reserved,
          reserved,
          reserved,
          fields.box_hours,
          now(),
          now(),
        );
      }
      const generation = fields.box_state === 'created' && fields.box_hours ? 2 : 1;
      insert.run(
        `wb_${id}_${generation}`,
        id,
        generation,
        provider,
        machine,
        config.price,
        reserved,
        fields.box_state === 'reserved' ? null : (fields.box_observed_at ?? reserved),
        fields.box_state === 'deleted' ? (fields.box_observed_at ?? now()) : null,
        fields.box_state === 'deleted' ? (fields.box_hours ?? 0) : null,
        now(),
        now(),
      );
    }
  }
}
async function post(path: string, body: Record<string, unknown>, lease?: string) {
  const response = await s.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': capability,
      'x-docket-runner-boxes': 'yes',
      'content-type': 'application/json',
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
    },
    body: JSON.stringify({ idempotency_key: `cap-${++requestNo}`, ...body }),
  });
  return {
    status: response.status,
    body: (await response.json()) as {
      lease_token?: string;
      error?: { message: string };
    },
  };
}

beforeEach(async () => {
  s = createTestServer({
    env: { DOCKET_HOST_RECEIPT_KEY: capability, DOCKET_RUN_ADMISSION: '10' },
  });
  s.clock.current = new Date('2026-12-13T11:00:00.000Z');
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'ready' });
  sql().prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    )
    .run(now(), now(), now());
  sql()
    .prepare(
      "UPDATE worker_settings SET started_by='docket', role_agents_json='{" +
        '"implementer":"codex"' +
        "}' WHERE project_key='RCP'",
    )
    .run();
  await post('/agent/workers/heartbeat', { runner_id: 'runner', machines: [], workers: [] });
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
    expect(attempts.find((a) => a.status === 409)?.body.error?.message).toBe(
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
      headers: { 'x-docket-host-capability': capability, 'x-docket-runner-boxes': 'yes' },
    });
    expect(await next.json()).toMatchObject({ dispatch: { id: 'dp_local' } });
    const workers = (await s.request('/api/workers').then((r) => r.json())) as {
      waiting: { item_id: string; reason: string }[];
    };
    expect(workers.waiting).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-3',
        reason: 'Weekly cloud cap reached ($1.00)',
      }),
    );
    expect((await post('/agent/dispatches/dp_wait/claim', { runner_id: 'runner' })).status).toBe(
      409,
    );
    s.clock.current = new Date('2026-12-13T23:59:59.000Z');
    expect((await post('/agent/dispatches/dp_wait/claim', { runner_id: 'runner' })).status).toBe(
      409,
    );
    s.clock.current = new Date('2026-12-14T00:00:00.000Z');
    expect((await post('/agent/dispatches/dp_wait/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
    ticket('RCP-5');
    dispatch('dp_raise', 'RCP-5', 'wm_box');
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=0.25 WHERE id='wm_box'").run();
    expect((await post('/agent/dispatches/dp_raise/claim', { runner_id: 'runner' })).status).toBe(
      409,
    );
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=2 WHERE id='wm_box'").run();
    expect((await post('/agent/dispatches/dp_raise/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
  });

  it('queues a waiting cloud ticket by itself on the next pass after the week turns or cap rises', () => {
    box('wm_box');
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state) VALUES ('wm_local','This PC','local','{}',10,0,'not_working')",
      )
      .run();
    ticket('RCP-2');
    ticket('RCP-3');
    dispatch('dp_spent', 'RCP-2', 'wm_box', 'ended', {
      box_state: 'deleted',
      box_hours: 4,
      cost_usd: 1,
    });
    sql().prepare("UPDATE items SET status='done' WHERE id='RCP-2'").run();
    expect(pass().waits).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-3', reason: 'Weekly cloud cap reached ($1.00)' }),
    );
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE item_id='RCP-3'").get(),
    ).toEqual({ n: 0 });
    s.clock.current = new Date('2026-12-14T00:00:00.000Z');
    expect(pass().starts).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-3', machine_id: 'wm_box' }),
    );
    ticket('RCP-4');
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=0.25 WHERE id='wm_box'").run();
    expect(pass().waits).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-4', reason: 'Weekly cloud cap reached ($0.25)' }),
    );
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=2 WHERE id='wm_box'").run();
    expect(pass().starts).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-4', machine_id: 'wm_box' }),
    );
  });

  it('keeps a cap-blocked queued box in its declared file and worker slot', () => {
    box('wm_box');
    sql().prepare("UPDATE worker_settings SET total_workers=1 WHERE project_key='RCP'").run();
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state) VALUES ('wm_local','This PC','local','{}',1,0,'ready')",
      )
      .run();
    ticket('RCP-2');
    ticket('RCP-3');
    ticket('RCP-4');
    dispatch('dp_spent', 'RCP-2', 'wm_box', 'ended', {
      box_state: 'deleted',
      box_hours: 4,
      cost_usd: 1,
    });
    sql().prepare("UPDATE items SET status='done' WHERE id='RCP-2'").run();
    dispatch('dp_blocked', 'RCP-3', 'wm_box');
    sql()
      .prepare(
        "INSERT INTO item_shared_changes (id,item_id,part_key,change,declared_by,declared_at,created_at,updated_at) VALUES (?,?,'file:shared','change','test',?,?,?)",
      )
      .run('isc_3', 'RCP-3', now(), now(), now());
    sql()
      .prepare(
        "INSERT INTO item_shared_changes (id,item_id,part_key,change,declared_by,declared_at,created_at,updated_at) VALUES (?,?,'file:shared','change','test',?,?,?)",
      )
      .run('isc_4', 'RCP-4', now(), now(), now());
    const result = pass();
    expect(result.starts).not.toContainEqual(expect.objectContaining({ item_id: 'RCP-4' }));
    expect(result.waits).toContainEqual(expect.objectContaining({ item_id: 'RCP-4' }));
  });

  it('checks a parked deleted-box wake in its transaction while SSH starts pass freely', async () => {
    box('wm_box', 1.5);
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort) VALUES ('wm_ssh','SSH','ssh','{}',10,1)",
      )
      .run();
    ticket('RCP-2');
    ticket('RCP-3');
    ticket('RCP-4');
    dispatch('dp_spent', 'RCP-2', 'wm_box', 'ended', {
      box_state: 'deleted',
      box_hours: 3,
      cost_usd: 0.75,
    });
    dispatch('dp_wake', 'RCP-3', 'wm_box');
    const claim = await post('/agent/dispatches/dp_wake/claim', { runner_id: 'runner' });
    expect(claim.status).toBe(200);
    const lease = claim.body.lease_token as string;
    expect((await post('/agent/dispatches/dp_wake/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_wake',
          lease_token: lease,
          box_name: boxName('dp_wake', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'deleted',
          box_hours: 0.25,
        })
      ).status,
    ).toBe(200);
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=1 WHERE id='wm_box'").run();
    expect(
      (await post('/agent/dispatches/dp_wake/state', { state: 'starting' }, lease)).status,
    ).toBe(409);
    dispatch('dp_ssh', 'RCP-4', 'wm_ssh');
    expect((await post('/agent/dispatches/dp_ssh/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=1.40625 WHERE id='wm_box'").run();
    expect(
      (await post('/agent/dispatches/dp_wake/state', { state: 'starting' }, lease)).status,
    ).toBe(200);
  });

  it('serializes two deleted-box wakes against the last cap slot', async () => {
    box('wm_box', 2);
    ticket('RCP-2');
    ticket('RCP-3');
    dispatch('dp_a', 'RCP-2', 'wm_box');
    dispatch('dp_b', 'RCP-3', 'wm_box');
    const a = await post('/agent/dispatches/dp_a/claim', { runner_id: 'runner-a' });
    const b = await post('/agent/dispatches/dp_b/claim', { runner_id: 'runner-b' });
    const aLease = a.body.lease_token as string;
    const bLease = b.body.lease_token as string;
    for (const [id, lease] of [
      ['dp_a', aLease],
      ['dp_b', bLease],
    ] as const) {
      expect((await post(`/agent/dispatches/${id}/state`, { state: 'parked' }, lease)).status).toBe(
        200,
      );
      expect(
        (
          await post('/agent/boxes/events', {
            dispatch_id: id,
            lease_token: lease,
            box_name: boxName(id, s.runtime.secrets.instanceId()),
            provider: 'fake',
            event: 'deleted',
            box_hours: 0,
          })
        ).status,
      ).toBe(200);
    }
    sql().prepare("UPDATE worker_machines SET weekly_cap_usd=0.25 WHERE id='wm_box'").run();
    const wakes = await Promise.all([
      post('/agent/dispatches/dp_a/state', { state: 'starting' }, aLease),
      post('/agent/dispatches/dp_b/state', { state: 'starting' }, bLease),
    ]);
    expect(wakes.map((wake) => wake.status).sort()).toEqual([200, 409]);
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE state='starting'").get(),
    ).toEqual({ n: 1 });
  });

  it('shares the lowest provider cap across machines and projects', async () => {
    box('wm_box', 1);
    box('wm_other', 0.75);
    insertProject(s.runtime.db, 'DKT');
    insertItem(s.runtime.db, { id: 'DKT-1', status: 'ready' });
    ticket('RCP-2');
    dispatch('dp_prior', 'DKT-1', 'wm_other', 'ended', {
      box_state: 'deleted',
      box_hours: 3,
      cost_usd: 0.75,
    });
    dispatch('dp_next', 'RCP-2', 'wm_box');
    const denied = await post('/agent/dispatches/dp_next/claim', { runner_id: 'runner' });
    expect(denied.status).toBe(409);
    expect(denied.body.error?.message).toBe('Weekly cloud cap reached ($0.75)');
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
        box_name: boxName('dp_cost', s.runtime.secrets.instanceId()),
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
          {
            outcome: 'ended',
            reason: 'Done',
            cost_usd: 3,
            usage: { input_tokens: 10, output_tokens: 5, cost_usd: 3 },
          },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      sql().prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id='dp_cost'").get(),
    ).toMatchObject({ box_hours: 2, cost_usd: 3.5 });
    expect(
      (
        (await s.request('/api/workers').then((r) => r.json())) as {
          groups: { rows: { dispatch_id: string | null; agent_tokens: number | null }[] }[];
        }
      ).groups
        .flatMap((g) => g.rows)
        .find((r) => r.dispatch_id === 'dp_cost')?.agent_tokens,
    ).toBe(15);

    ticket('RCP-3');
    dispatch('dp_late', 'RCP-3', 'wm_box');
    const late = await post('/agent/dispatches/dp_late/claim', { runner_id: 'runner' });
    const lateLease = late.body.lease_token as string;
    expect(
      (
        await post(
          '/agent/dispatches/dp_late/end',
          { outcome: 'ended', reason: 'Done', cost_usd: 1 },
          lateLease,
        )
      ).status,
    ).toBe(200);
    const deletion = () =>
      post('/agent/boxes/events', {
        dispatch_id: 'dp_late',
        lease_token: lateLease,
        box_name: boxName('dp_late', s.runtime.secrets.instanceId()),
        provider: 'fake',
        event: 'deleted',
        box_hours: 1,
      });
    expect((await deletion()).status).toBe(200);
    expect((await deletion()).status).toBe(200);
    expect(
      sql().prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id='dp_late'").get(),
    ).toMatchObject({ box_hours: 1, cost_usd: 1.25 });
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
    sql()
      .prepare(
        `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
      VALUES ('turn-1','RCP','RCP-2','ticket','codex','session-1',?,'/fake','gpt-6.2-sol',100,0,0,0,20,?)`,
      )
      .run(now(), now());
    const response = await s.request('/api/workers');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      groups: {
        epic_id: string | null;
        week_cost_usd: number;
        rows: { dispatch_id: string | null }[];
      }[];
      weekly_provider_costs: { provider: string; cost_usd: number }[];
    };
    expect(
      body.groups.find((g) => g.epic_id === 'RCP-1')?.rows.find((r) => r.dispatch_id === 'dp_cost'),
    ).toMatchObject({
      box_hours: 2,
      box_cost_usd: 0.5,
      agent_tokens: 120,
      agent_cost_usd: 50,
      cost_usd: 50.5,
    });
    expect(body.groups.find((g) => g.epic_id === 'RCP-1')?.week_cost_usd).toBe(50.75);
    expect(body.weekly_provider_costs).toContainEqual(
      expect.objectContaining({ provider: 'fake', cost_usd: 0.75 }),
    );
    expect((await post('/agent/dispatches/dp_next/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
  });

  it('keeps a box and its ended worker visible after a week boundary until deletion', async () => {
    s.clock.current = new Date('2026-12-14T11:00:00.000Z');
    box('wm_box', 10);
    ticket('RCP-2');
    dispatch('dp_kept', 'RCP-2', 'wm_box', 'ended', {
      created_at: '2026-12-13T08:00:00.000Z',
      box_state: 'created',
      box_observed_at: '2026-12-13T08:00:00.000Z',
    });
    sql()
      .prepare("UPDATE dispatches SET ended_at='2026-12-13T10:00:00.000Z' WHERE id='dp_kept'")
      .run();
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      groups: { epic_id: string | null; week_cost_usd: number; rows: { dispatch_id: string }[] }[];
      weekly_provider_costs: { cost_usd: number }[];
    };
    const group = body.groups.find((g) => g.epic_id === 'RCP-1');
    expect(group?.rows).toContainEqual(expect.objectContaining({ dispatch_id: 'dp_kept' }));
    expect(group?.week_cost_usd).toBeGreaterThan(0);
    expect(body.weekly_provider_costs[0]?.cost_usd).toBeGreaterThan(0);
  });

  it('leaves denied queued boxes out of worker and epic estimates', async () => {
    box('wm_box', 0.25);
    for (const n of [2, 3, 4]) {
      ticket(`RCP-${n}`);
      dispatch(`dp_${n}`, `RCP-${n}`, 'wm_box');
    }
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      week_cost_usd: number;
      groups: { rows: { dispatch_id: string; box_cost_usd: number | null }[] }[];
      weekly_provider_costs: { cost_usd: number }[];
    };
    expect(body.weekly_provider_costs[0]?.cost_usd).toBe(0.25);
    expect(body.week_cost_usd).toBe(0.25);
    const rows = body.groups.flatMap((g) => g.rows);
    expect(rows.find((r) => r.dispatch_id === 'dp_2')?.box_cost_usd).toBe(0.25);
    expect(rows.find((r) => r.dispatch_id === 'dp_3')?.box_cost_usd).toBeNull();
    expect(rows.find((r) => r.dispatch_id === 'dp_4')?.box_cost_usd).toBeNull();
  });

  it('does not bring a deleted box from last week back into the cap after a wake', async () => {
    s.clock.current = new Date('2026-12-13T23:59:59.000Z');
    box('wm_box', 2);
    ticket('RCP-2');
    ticket('RCP-3');
    dispatch('dp_old', 'RCP-2', 'wm_box');
    const first = await post('/agent/dispatches/dp_old/claim', { runner_id: 'runner' });
    const lease = first.body.lease_token as string;
    expect((await post('/agent/dispatches/dp_old/state', { state: 'parked' }, lease)).status).toBe(
      200,
    );
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_old',
          lease_token: lease,
          box_name: boxName('dp_old', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'deleted',
          box_hours: 4,
        })
      ).status,
    ).toBe(200);
    s.clock.current = new Date('2026-12-14T00:00:00.000Z');
    expect(
      (await post('/agent/dispatches/dp_old/state', { state: 'starting' }, lease)).status,
    ).toBe(200);
    dispatch('dp_new', 'RCP-3', 'wm_box');
    expect((await post('/agent/dispatches/dp_new/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      weekly_provider_costs: { cost_usd: number }[];
    };
    expect(body.weekly_provider_costs[0]?.cost_usd).toBe(2);
  });

  it('keeps an ended worker and its cost in its Done epic group', async () => {
    box('wm_box');
    ticket('RCP-2');
    dispatch('dp_done', 'RCP-2', 'wm_box', 'ended', {
      box_state: 'deleted',
      box_observed_at: now(),
      box_hours: 4,
      cost_usd: 1,
    });
    sql().prepare("UPDATE items SET status='done' WHERE id='RCP-1'").run();
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      groups: { epic_id: string | null; week_cost_usd: number; rows: { dispatch_id: string }[] }[];
    };
    const group = body.groups.find((g) => g.epic_id === 'RCP-1');
    expect(group?.rows).toContainEqual(expect.objectContaining({ dispatch_id: 'dp_done' }));
    expect(group?.week_cost_usd).toBe(1);
  });

  it('puts an open worker of a Done epic and its cost together in No epic', async () => {
    box('wm_box');
    ticket('RCP-2');
    dispatch('dp_open', 'RCP-2', 'wm_box', 'working', {
      box_state: 'created',
      box_observed_at: now(),
    });
    sql().prepare("UPDATE items SET status='done' WHERE id='RCP-1'").run();
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      groups: { title: string; week_cost_usd: number; rows: { dispatch_id: string }[] }[];
    };
    const group = body.groups.find((g) => g.title === 'No epic');
    expect(group?.rows).toContainEqual(expect.objectContaining({ dispatch_id: 'dp_open' }));
    expect(group?.week_cost_usd).toBe(0.25);
  });

  it('matches collector turns to known sessions before considering time and excludes an outside run', async () => {
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_local','This PC','local',10,0)",
      )
      .run();
    ticket('RCP-2');
    dispatch('dp_a', 'RCP-2', 'wm_local', 'ended', { created_at: '2026-12-13T10:00:00.000Z' });
    sql()
      .prepare("UPDATE dispatches SET ended_at='2026-12-13T10:50:00.000Z' WHERE id='dp_a'")
      .run();
    dispatch('dp_b', 'RCP-2', 'wm_local', 'working', { created_at: '2026-12-13T10:30:00.000Z' });
    sql()
      .prepare(
        "INSERT INTO worker_sessions (id,dispatch_id,agent,acp_session_id,started_at,ended_at,usage_json,created_at,updated_at) VALUES ('ws_a','dp_a','codex','session-a','2026-12-13T10:00:00.000Z','2026-12-13T10:50:00.000Z','{\"total_tokens\":10,\"cost_usd\":5}',?,?)",
      )
      .run(now(), now());
    sql()
      .prepare(
        "INSERT INTO worker_sessions (id,dispatch_id,agent,acp_session_id,started_at,created_at,updated_at) VALUES ('ws_b','dp_b','codex','session-b','2026-12-13T10:30:00.000Z',?,?)",
      )
      .run(now(), now());
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,state,session_id,workspace,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_worker','RCP-2','codex','finished','mcp-worker','{\"path\":\"/worker\"}',?,'session',?,?)",
      )
      .run(now(), now(), now());
    sql().prepare("UPDATE dispatches SET run_id='run_worker' WHERE id='dp_b'").run();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,state,session_id,workspace,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_review','RCP-2','codex','finished','mcp-review','{\"path\":\"/review\"}',?,'session',?,?)",
      )
      .run(now(), now(), now());
    const turn = sql().prepare(
      `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
       VALUES (?,'RCP','RCP-2','ticket','codex',?,?,?,'gpt-6.2-sol',?,0,0,0,0,?)`,
    );
    turn.run('turn-b', 'session-b', '2026-12-13T10:40:00.000Z', '/worker', 100, now());
    turn.run(
      'turn-fallback',
      'transcript-worker',
      '2026-12-13T10:41:00.000Z',
      '/worker',
      20,
      now(),
    );
    turn.run(
      'turn-review',
      'transcript-review',
      '2026-12-13T10:45:00.000Z',
      '/review',
      9000,
      now(),
    );
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      groups: {
        rows: { dispatch_id: string; agent_tokens: number | null; agent_cost_usd: number | null }[];
      }[];
    };
    const rows = body.groups.flatMap((g) => g.rows);
    expect(rows.find((r) => r.dispatch_id === 'dp_a')).toMatchObject({
      agent_tokens: 10,
      agent_cost_usd: 5,
    });
    expect(rows.find((r) => r.dispatch_id === 'dp_b')?.agent_tokens).toBe(120);
  });

  it('replaces rather than adds agent cost on a second end during run grace', async () => {
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_local','This PC','local',10,0)",
      )
      .run();
    ticket('RCP-2');
    dispatch('dp_end', 'RCP-2', 'wm_local');
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_end','RCP-2','codex','open',?,'session',?,?)",
      )
      .run(now(), now(), now());
    sql().prepare("UPDATE dispatches SET run_id='run_end' WHERE id='dp_end'").run();
    const claim = await post('/agent/dispatches/dp_end/claim', { runner_id: 'runner' });
    const lease = claim.body.lease_token as string;
    const end = () =>
      post(
        '/agent/dispatches/dp_end/end',
        { outcome: 'ended', reason: 'Done', cost_usd: 3 },
        lease,
      );
    expect((await end()).status).toBe(200);
    expect((await end()).status).toBe(200);
    expect(sql().prepare("SELECT cost_usd FROM dispatches WHERE id='dp_end'").get()).toEqual({
      cost_usd: 3,
    });
  });

  it('stops elapsed time at ended_at for a completed worker', async () => {
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_local','This PC','local',10,0)",
      )
      .run();
    ticket('RCP-2');
    dispatch('dp_elapsed', 'RCP-2', 'wm_local', 'ended', {
      created_at: '2026-12-13T10:00:00.000Z',
    });
    sql()
      .prepare("UPDATE dispatches SET ended_at='2026-12-13T10:30:00.000Z' WHERE id='dp_elapsed'")
      .run();
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      groups: { rows: { dispatch_id: string; elapsed_ms: number }[] }[];
    };
    expect(
      body.groups.flatMap((g) => g.rows).find((r) => r.dispatch_id === 'dp_elapsed')?.elapsed_ms,
    ).toBe(1_800_000);
  });

  it('allows a provider without a cap and names a missing price under a cap', async () => {
    box('wm_unlimited', null);
    box('wm_unpriced', 1, null, 'unpriced');
    ticket('RCP-2');
    ticket('RCP-3');
    dispatch('dp_unlimited', 'RCP-2', 'wm_unlimited');
    dispatch('dp_unpriced', 'RCP-3', 'wm_unpriced');
    expect(
      (await post('/agent/dispatches/dp_unlimited/claim', { runner_id: 'runner' })).status,
    ).toBe(200);
    const refused = await post('/agent/dispatches/dp_unpriced/claim', { runner_id: 'runner' });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.message).toBe('Set an hourly price for Unpriced');
  });

  it('counts no current hours for a box deleted at Monday midnight', async () => {
    box('wm_box');
    ticket('RCP-2');
    dispatch('dp_week', 'RCP-2', 'wm_box');
    const claim = await post('/agent/dispatches/dp_week/claim', { runner_id: 'runner' });
    const lease = claim.body.lease_token as string;
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_week',
          lease_token: lease,
          box_name: boxName('dp_week', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'created',
        })
      ).status,
    ).toBe(200);
    s.clock.current = new Date('2026-12-14T00:00:00.000Z');
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_week',
          lease_token: lease,
          box_name: boxName('dp_week', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'deleted',
          box_hours: 0.1,
        })
      ).status,
    ).toBe(200);
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      weekly_provider_costs: { cost_usd: number }[];
    };
    expect(body.weekly_provider_costs[0]?.cost_usd).toBe(0);
  });

  it('uses the older box for expected hours without rebilling its deleted generation', async () => {
    s.clock.current = new Date('2026-12-21T11:00:00.000Z');
    box('wm_box');
    ticket('RCP-2');
    dispatch('dp_requeue', 'RCP-2', 'wm_box', 'queued', {
      created_at: '2026-12-13T11:00:00.000Z',
      box_state: 'deleted',
      box_observed_at: '2026-12-13T12:00:00.000Z',
      box_hours: 4,
      cost_usd: 1,
    });
    expect((await post('/agent/dispatches/dp_requeue/claim', { runner_id: 'runner' })).status).toBe(
      200,
    );
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      weekly_provider_costs: { cost_usd: number }[];
    };
    expect(body.weekly_provider_costs[0]?.cost_usd).toBe(1);
  });

  it('admits only one of two new box starts in one dispatcher pass', () => {
    box('wm_box', 0.25);
    pass(); // Register This PC before changing its state.
    sql().prepare("UPDATE worker_machines SET state='not_working' WHERE kind='local'").run();
    ticket('RCP-2');
    ticket('RCP-3');
    const result = pass();
    expect(result.starts).toHaveLength(1);
    expect(result.waits).toContainEqual(
      expect.objectContaining({ reason: 'Weekly cloud cap reached ($0.25)' }),
    );
    expect(
      sql().prepare("SELECT count(*) AS n FROM dispatches WHERE state='queued'").get(),
    ).toEqual({ n: 1 });
  });

  it('keeps local and SSH workers that end this week in the week and their Done epic', async () => {
    s.clock.current = new Date('2026-12-14T11:00:00.000Z');
    for (const [kind, id, cost] of [
      ['local', 'wm_local', 5],
      ['ssh', 'wm_ssh', 7],
    ] as const) {
      sql()
        .prepare('INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES (?,?,?,?,0)')
        .run(id, id, kind, 10);
      const item = kind === 'local' ? 'RCP-2' : 'RCP-3';
      ticket(item);
      dispatch(`dp_${kind}`, item, id, 'ended', {
        created_at: '2026-12-13T10:00:00.000Z',
        cost_usd: cost,
      });
      sql()
        .prepare('UPDATE dispatches SET ended_at=? WHERE id=?')
        .run('2026-12-14T10:00:00.000Z', `dp_${kind}`);
    }
    sql().prepare("UPDATE items SET status='done' WHERE id='RCP-1'").run();
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      week_cost_usd: number;
      groups: { epic_id: string | null; week_cost_usd: number; rows: { dispatch_id: string }[] }[];
    };
    const group = body.groups.find((g) => g.epic_id === 'RCP-1');
    expect(group?.rows.map((r) => r.dispatch_id)).toEqual(
      expect.arrayContaining(['dp_local', 'dp_ssh']),
    );
    expect(group?.week_cost_usd).toBe(12);
    expect(body.week_cost_usd).toBe(12);
  });

  it('keeps the reserved price and counts reserved time before creation', async () => {
    s.clock.current = new Date('2026-12-13T10:00:00.000Z');
    box('wm_box', 10);
    ticket('RCP-2');
    dispatch('dp_price', 'RCP-2', 'wm_box');
    const claim = await post('/agent/dispatches/dp_price/claim', { runner_id: 'runner' });
    const lease = claim.body.lease_token as string;
    sql().prepare("UPDATE worker_machines SET hourly_price_usd=1 WHERE id='wm_box'").run();
    s.clock.current = new Date('2026-12-13T12:00:00.000Z');
    const before = (await s.request('/api/workers').then((r) => r.json())) as {
      weekly_provider_costs: { cost_usd: number }[];
    };
    expect(before.weekly_provider_costs[0]?.cost_usd).toBe(0.5);
    sql()
      .prepare("UPDATE dispatches SET lease_until='2026-12-13T13:00:00.000Z' WHERE id='dp_price'")
      .run();
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_price',
          lease_token: lease,
          box_name: boxName('dp_price', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'created',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_price',
          lease_token: lease,
          box_name: boxName('dp_price', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'deleted',
          box_hours: 2,
        })
      ).status,
    ).toBe(200);
    expect(
      sql().prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id='dp_price'").get(),
    ).toMatchObject({ box_hours: 2, cost_usd: 0.5 });
    const after = (await s.request('/api/workers').then((r) => r.json())) as {
      weekly_provider_costs: { cost_usd: number }[];
    };
    expect(after.weekly_provider_costs[0]?.cost_usd).toBe(0.5);
  });

  it('recovers a missing box row from its dispatch before creation and deletion', async () => {
    box('wm_box', 10);
    ticket('RCP-2');
    dispatch('dp_repair', 'RCP-2', 'wm_box');
    const claim = await post('/agent/dispatches/dp_repair/claim', { runner_id: 'runner' });
    const lease = claim.body.lease_token as string;
    sql().prepare("DELETE FROM worker_boxes WHERE dispatch_id='dp_repair'").run();
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_repair',
          lease_token: lease,
          box_name: boxName('dp_repair', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'created',
        })
      ).status,
    ).toBe(200);
    sql().prepare("DELETE FROM worker_boxes WHERE dispatch_id='dp_repair'").run();
    expect(
      (
        await post('/agent/boxes/events', {
          dispatch_id: 'dp_repair',
          lease_token: lease,
          box_name: boxName('dp_repair', s.runtime.secrets.instanceId()),
          provider: 'fake',
          event: 'deleted',
          box_hours: 2,
        })
      ).status,
    ).toBe(200);
    expect(
      sql().prepare("SELECT box_hours,cost_usd FROM dispatches WHERE id='dp_repair'").get(),
    ).toMatchObject({ box_hours: 2, cost_usd: 0.5 });
    expect(
      sql().prepare("SELECT hours,ended_at FROM worker_boxes WHERE dispatch_id='dp_repair'").get(),
    ).toMatchObject({ hours: 2, ended_at: now() });
  });

  it('counts reported agent cost in its ending week and collector cost only in turn weeks', async () => {
    s.clock.current = new Date('2026-12-14T11:00:00.000Z');
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_local','This PC','local',10,0)",
      )
      .run();
    ticket('RCP-2');
    dispatch('dp_usage', 'RCP-2', 'wm_local', 'ended', { created_at: '2026-12-13T09:00:00.000Z' });
    sql()
      .prepare("UPDATE dispatches SET ended_at='2026-12-14T10:00:00.000Z' WHERE id='dp_usage'")
      .run();
    const session = sql().prepare(
      `INSERT INTO worker_sessions (id,dispatch_id,agent,model,acp_session_id,started_at,ended_at,usage_json,created_at,updated_at)
       VALUES (?,'dp_usage','codex','gpt-6.2-sol',?,?,?,?,?,?)`,
    );
    session.run(
      'ws_report',
      'reported',
      '2026-12-13T10:00:00.000Z',
      '2026-12-14T09:00:00.000Z',
      '{"cost_usd":5}',
      now(),
      now(),
    );
    session.run(
      'ws_prior',
      'prior-report',
      '2026-12-13T10:00:00.000Z',
      '2026-12-13T12:00:00.000Z',
      '{"cost_usd":7}',
      now(),
      now(),
    );
    session.run(
      'ws_collector',
      'collected',
      '2026-12-13T10:00:00.000Z',
      '2026-12-14T09:00:00.000Z',
      null,
      now(),
      now(),
    );
    const turn = sql().prepare(
      `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
       VALUES (?,'RCP','RCP-2','ticket','codex','collected',?,'/worker','gpt-6.2-sol',1000000,0,0,0,0,?)`,
    );
    turn.run('old_turn', '2026-12-13T11:00:00.000Z', now());
    turn.run('new_turn', '2026-12-14T08:00:00.000Z', now());
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      week_cost_usd: number;
      groups: { rows: { dispatch_id: string; agent_cost_usd: number }[] }[];
    };
    const row = body.groups.flatMap((g) => g.rows).find((r) => r.dispatch_id === 'dp_usage');
    expect(row?.agent_cost_usd).toBe(16);
    expect(body.week_cost_usd).toBe(7);
  });

  it('uses one reported total when an ACP session is bound twice', async () => {
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_local','This PC','local',10,0)",
      )
      .run();
    ticket('RCP-2');
    dispatch('dp_bound', 'RCP-2', 'wm_local', 'working', {
      created_at: '2026-12-13T10:00:00.000Z',
    });
    const session = sql().prepare(
      `INSERT INTO worker_sessions (id,dispatch_id,agent,model,acp_session_id,mcp_session_id,started_at,usage_json,created_at,updated_at)
       VALUES (?,'dp_bound','codex','gpt-6.2-sol','same-acp',?,?,?,?,?)`,
    );
    session.run('ws_first', 'mcp-1', '2026-12-13T10:00:00.000Z', null, now(), now());
    session.run(
      'ws_second',
      'mcp-2',
      '2026-12-13T10:30:00.000Z',
      '{"total_tokens":100,"cost_usd":5}',
      now(),
      now(),
    );
    sql()
      .prepare(
        `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
       VALUES ('bound_turn','RCP','RCP-2','ticket','codex','same-acp',?,'/worker','gpt-6.2-sol',1000000,0,0,0,0,?)`,
      )
      .run(now(), now());
    const body = (await s.request('/api/workers').then((r) => r.json())) as {
      groups: { rows: { dispatch_id: string; agent_tokens: number; agent_cost_usd: number }[] }[];
    };
    expect(
      body.groups.flatMap((g) => g.rows).find((r) => r.dispatch_id === 'dp_bound'),
    ).toMatchObject({ agent_tokens: 100, agent_cost_usd: 5 });
  });

  it('does not make the Done-epic query scan dispatches for every Done epic', async () => {
    ticket('RCP-2');
    const prepare = vi.spyOn(sql(), 'prepare');
    try {
      expect((await s.request('/api/workers')).status).toBe(200);
      const epicQuery = prepare.mock.calls
        .map(([query]) => query)
        .findLast(
          (query) =>
            typeof query === 'string' &&
            query.includes('FROM items i LEFT JOIN worker_epic_holds') &&
            query.includes('AND i.archived_at IS NULL'),
        ) as string;
      expect(epicQuery).toBeTruthy();
      const binds = Array.from(
        { length: (epicQuery.match(/\?/g) ?? []).length },
        () => '2026-12-07T00:00:00.000Z',
      );
      const plan = sql()
        .prepare(`EXPLAIN QUERY PLAN ${epicQuery}`)
        .all(...binds) as { detail: string }[];
      expect(plan.map((row) => row.detail).join(' ')).not.toMatch(/CORRELATED.*SUBQUERY/i);
    } finally {
      prepare.mockRestore();
    }
  });
});
