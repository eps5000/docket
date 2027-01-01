import { API_ROUTES, boxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import {
  cloudMoney,
  cloudCapReason,
  workerCosts,
  reserveBox,
  boxCreated,
  boxDeleted,
} from '../../src/domain/worker-cost.js';
let s: TestServer;
const capability = 'host_test_capability_1234567890123456';
const sql = () => s.runtime.db.sqlite;
beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
});
afterEach(() => s.cleanup());

describe('DKT-741 provider budget', () => {
  const at = (hours: number) =>
    new Date(Date.parse('2026-12-07T00:00Z') + hours * 3600000).toISOString();
  const workers = async () => {
    const res = await s.request('/api/workers');
    expect(res.status).toBe(200);
    return (await res.json()) as { insights: unknown[]; left_boxes: unknown[] };
  };
  beforeEach(() => {
    s.clock.current = new Date(at(2));
    insertProject(s.runtime.db, 'RCP');
    insertItem(s.runtime.db, { id: 'RCP-13', status: 'ready' });
    sql()
      .prepare(
        `INSERT INTO worker_machines(id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Boxes','box',?,2,1,'ready',1,100)`,
      )
      .run('{"provider":"fake","create":["f"],"reach":["f"],"list":["f"],"delete":["f"]}');
    sql()
      .prepare(
        `INSERT INTO dispatches(id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_budget','RCP','RCP-13','implementer','wm_box','codex','working','Ready','docket',?)`,
      )
      .run(at(-2000));
  });

  function box(start: number, hours?: number, price = 1, provider = 'fake') {
    const db = s.runtime.db;
    reserveBox(db, at(start), 'dp_budget', 'wm_box', provider, price);
    boxCreated(db, 'dp_budget', at(start));
    if (hours !== undefined) boxDeleted(db, 'dp_budget', at(start + hours), hours);
  }
  function cap(limit: number) {
    sql().prepare('UPDATE worker_machines SET weekly_cap_usd=?').run(limit);
    return cloudCapReason(s.runtime.db, at(2), 'wm_box');
  }
  function queue(project: string, id: string, item: string) {
    if (project !== 'RCP') insertProject(s.runtime.db, project);
    insertItem(s.runtime.db, { id: item, status: 'ready' });
    sql()
      .prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key=?")
      .run(project);
    sql()
      .prepare(
        `INSERT INTO dispatches(id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
    VALUES (?,?,?,'implementer','wm_box','codex','queued','Ready','docket',?)`,
      )
      .run(id, project, item, at(1));
  }
  it('reserves two queued starts without reporting activity for an empty week', async () => {
    box(-336, 1);
    box(-168, 1);
    queue('RCP', 'dp_a', 'RCP-14');
    queue('RCP', 'dp_b', 'RCP-15');
    expect(cap(2)).toContain('cap reached');
    const money = cloudMoney(s.runtime.db, at(2));
    expect(money.providers[0]?.spent).toBe(2);
    expect(money.denied).toEqual([]);
    expect((await workers()).insights).toEqual([]);
  });
  it('compares only observed hours with the same provider history', async () => {
    box(-336, 4, 0.25);
    box(-168, 4, 0.25);
    box(-160, 1, 9, 'another');
    box(-330, 1, 9, 'another');
    box(1);
    expect((await workers()).insights).toEqual([]);
    s.clock.current = new Date(at(3));
    expect((await workers()).insights).toEqual([
      {
        kind: 'unusual_week',
        provider: 'fake',
        this_week: 200,
        usual_week: 100,
        ratio: 2,
        boxes_this_week: 1,
        usual_boxes: 1,
      },
    ]);
  });
  it('splits open and closed rows at Monday without stopping the running worker', async () => {
    box(-4, 5);
    box(-3);
    expect(cloudMoney(s.runtime.db, at(2)).providers[0]?.spent).toBe(3);
    expect(workerCosts(s.runtime.db, at(2)).get('dp_budget')).toMatchObject({
      week_cost_usd: 3,
      box_hours: 10,
    });
    expect(cap(2)).toContain('cap reached');
    expect((await workers()).insights).toContainEqual({
      kind: 'over_budget',
      provider: 'fake',
      amount: 100,
      workers: ['dp_budget'],
    });
    expect(sql().prepare("SELECT state FROM dispatches WHERE id='dp_budget'").get()).toEqual({
      state: 'working',
    });
  });
  it('reserves one hour without history and averages the middle two of the newest twenty positive closes', () => {
    expect(cap(1)).toBeNull();
    expect(cap(0.99)).toBeTruthy();
    box(-150, 0.25);
    expect(cap(0.99)).toBeTruthy();
    box(-140, 10);
    for (let i = 0; i < 20; i++) box(-110 + 5 * i, i < 10 ? 2 : 4);
    box(-8, 0);
    box(-7, 5, 1, 'another');
    expect(cap(3)).toBeNull();
    expect(cap(2.99)).toBeTruthy();
  });
  it.each([
    [1, 1, 2, false],
    [2, 2, 3, false],
    [2, 0.5, 1, false],
    [2, 1, 2, true],
    [8, 1, 2, true],
  ])('uses %i active weeks at $%f against $%f', async (n, usual, current, fires) => {
    if (n === 8) box(-1800, 1, 50);
    for (let i = 1; i <= Number(n); i++)
      box(-168 * i + 5, 1, n === 8 ? (i <= 4 ? 0.5 : 1.5) : Number(usual));
    box(0, 2, Number(current) / 2);
    expect((await workers()).insights).toEqual(
      fires
        ? [
            {
              kind: 'unusual_week',
              provider: 'fake',
              this_week: 200,
              usual_week: 100,
              ratio: 2,
              boxes_this_week: 1,
              usual_boxes: 1,
            },
          ]
        : [],
    );
    expect(cap(100)).toBeNull();
  });

  it('uses the project rate for a queued Daytona generation and a new-box wake', async () => {
    const size = { vcpu: 1, ram_gib: 1, disk_gib: 1 };
    const account = {
      rates: {
        vcpu_hour: 0.25,
        ram_gib_hour: 0.25,
        disk_gib_hour: 1,
        free_disk_gib: 1,
        as_of: '2026-12-01',
        set_by_owner: true,
      },
      provider_lifecycle: { auto_stop_min: 5, auto_archive_min: 10 },
      account_limits: { ...size, vcpu: 4 },
      time_limits: { create_min: 1, setup_min: 1, snapshot_min: 1 },
    };
    sql()
      .prepare(
        "UPDATE worker_machines SET config_json=?,hourly_price_usd=5,weekly_cap_usd=1 WHERE id='wm_box'",
      )
      .run(
        JSON.stringify({
          provider: 'daytona',
          create: ['a'],
          list: ['a'],
          reach: ['a'],
          delete: ['a'],
          box_settings: account,
        }),
      );
    sql()
      .prepare("INSERT INTO box_project_settings VALUES ('p','wm_box','RCP',?,1)")
      .run(JSON.stringify({ size, setup: 'true', auto_delete_min: 60 }));
    box(-10, 2, 4, 'daytona');
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    for (const state of ['parked', 'queued']) {
      sql().prepare("UPDATE dispatches SET state=? WHERE id='dp_budget'").run(state);
      expect(cloudCapReason(s.runtime.db, at(2), 'wm_box', 'dp_budget')).toBeNull();
    }
    expect(cloudMoney(s.runtime.db, at(2)).providers[0]?.spent).toBe(1);
    expect(workerCosts(s.runtime.db, at(2)).get('dp_budget')?.week_cost_usd).toBe(1);
    queue('ALT', 'dp_alt', 'ALT-1');
    sql()
      .prepare("INSERT INTO box_project_settings VALUES ('other','wm_box','ALT',?,1)")
      .run(JSON.stringify({ size: { ...size, vcpu: 3 }, setup: 'true', auto_delete_min: 60 }));
    expect(cap(3)).toContain('cap reached');
    const both = cloudMoney(s.runtime.db, at(2));
    expect(both.denied).toEqual([]);
    expect(await workers()).toMatchObject({
      machines: expect.arrayContaining([
        expect.objectContaining({
          id: 'wm_box',
          cap_wait:
            'Weekly cloud cap reached (USD 3.00) for Daytona. Starts again on Monday, or when you raise the budget.',
          project_prices_usd: { RCP: 0.5, ALT: 1 },
        }),
      ]),
    });
    expect(both.providers[0]?.spent).toBe(3);
    expect(workerCosts(s.runtime.db, at(2)).get('dp_alt')?.week_cost_usd).toBe(2);
    // With USD 1 left, two expected hours fit RCP but not ALT.
    cap(4);
    expect(await workers()).toMatchObject({
      machines: expect.arrayContaining([
        expect.objectContaining({ id: 'wm_box', cap_wait: null, budget_wait_projects: ['ALT'] }),
      ]),
    });
  });
  it.each([
    ['hidden tighter cap', 'RCP', 0.01, ['ALT']],
    ['affordable alternative', null, 0.04, []],
    ['both blocked', null, 0.06, ['ALT']],
    ['exact fit', null, 0.05, []],
  ] as const)('reports the provider budget with %s', async (_, binding, rate, blocked) => {
    insertProject(s.runtime.db, 'ALT');
    sql()
      .prepare(`INSERT INTO settings VALUES ('worker_runner_boxes', '{"on":true}', '', '')`)
      .run();
    const config = (hourlyRate: number) =>
      JSON.stringify({
        provider: 'daytona',
        create: ['a'],
        list: ['a'],
        reach: ['a'],
        delete: ['a'],
        box_settings: {
          account_limits: { vcpu: 4, ram_gib: 4, disk_gib: 4 },
          provider_lifecycle: { auto_stop_min: 5, auto_archive_min: 10 },
          time_limits: { create_min: 1, setup_min: 1, snapshot_min: 1 },
          rates: {
            vcpu_hour: hourlyRate - 0.005,
            ram_gib_hour: 0.005,
            disk_gib_hour: 1,
            free_disk_gib: 1,
            as_of: '2026-12-01',
            set_by_owner: true,
          },
        },
      });
    sql()
      .prepare("UPDATE worker_machines SET config_json=?,weekly_cap_usd=30 WHERE id='wm_box'")
      .run(config(0.08));
    sql()
      .prepare(
        "INSERT INTO worker_machines(id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd,project_key) VALUES ('wm_other','Other','box',?,2,2,'ready',1,20,?)",
      )
      .run(config(rate), binding);
    for (const [id, key] of [
      ['wm_box', 'ALT'],
      ['wm_box', 'RCP'],
      ['wm_other', binding ?? 'ALT'],
    ]) {
      sql()
        .prepare('INSERT INTO box_project_settings VALUES (?,?,?,?,1)')
        .run(
          id + '_' + key,
          id,
          key,
          JSON.stringify({
            size: { vcpu: 1, ram_gib: 1, disk_gib: 1 },
            setup: 'true',
            auto_delete_min: 60,
          }),
        );
    }
    box(0, 2, 9.95, 'daytona');
    const res = await s.request('/api/workers?project=ALT');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      weekly_provider_costs: [{ cost_usd: 19.9 }],
      machines: expect.arrayContaining([
        expect.objectContaining({
          id: 'wm_box',
          weekly_cap_usd: 30,
          budget_wait_projects: ['ALT'],
        }),
      ]),
    });
    if (binding) expect(body).toMatchObject({ machines: [{ id: 'wm_box' }] });
    expect(body).toMatchObject({
      provider_budgets: [
        { provider: 'daytona', weekly_cap_usd: 20, budget_wait_projects: blocked },
      ],
    });
  });
  it('accepts a Workers response from before provider budgets', async () => {
    const legacy = { ...(await workers()) } as Record<string, unknown>;
    delete legacy.provider_budgets;
    expect(API_ROUTES['workers.list'].response.schema.parse(legacy)).not.toHaveProperty(
      'provider_budgets',
    );
  });
  it('preserves the snapshot marker and long Dockerfile path in the Workers response', async () => {
    const progress = 'Building Daytona snapshot from ' + 'a'.repeat(175) + '/Dockerfile';
    sql()
      .prepare(
        "UPDATE worker_machines SET config_json=json_set(config_json,'$.provider','daytona')",
      )
      .run();
    sql()
      .prepare(
        "UPDATE dispatches SET state='starting',last_output=?,created_at=? WHERE id='dp_budget'",
      )
      .run(progress, at(1));
    expect(await workers()).toMatchObject({
      groups: expect.arrayContaining([
        expect.objectContaining({
          rows: expect.arrayContaining([expect.objectContaining({ last_output: progress })]),
        }),
      ]),
    });
  });
  it('keeps only the latest stray count outside the cap', async () => {
    for (const count of [3, 0]) {
      const res = await s.request('/agent/boxes/strays', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-docket-host-capability': capability,
        },
        body: JSON.stringify({ machine_id: 'wm_box', provider: 'fake', count }),
      });
      expect(res.status).toBe(200);
      expect((await workers()).insights).toEqual(
        count
          ? [{ kind: 'strays', machine_id: 'wm_box', provider: 'fake', count, hourly_cost_usd: 3 }]
          : [],
      );
      expect(cap(1)).toBeNull();
    }
  });
  it.each([60, 'never'])(
    'uses the kept generation auto-delete setting %s',
    async (auto_delete_min) => {
      box(0);
      sql()
        .prepare(
          "UPDATE dispatches SET state='ended',ended_at=?,box_name=?,box_state='created' WHERE id='dp_budget'",
        )
        .run(at(1), boxName('dp_budget', s.runtime.secrets.instanceId()));
      sql()
        .prepare("UPDATE worker_boxes SET resolved_settings_json=? WHERE dispatch_id='dp_budget'")
        .run(JSON.stringify({ auto_delete_min }));
      expect((await workers()).left_boxes).toContainEqual(
        expect.objectContaining({
          dispatch_id: 'dp_budget',
          provider_delete_at: auto_delete_min === 'never' ? null : at(2),
        }),
      );
    },
  );
});
