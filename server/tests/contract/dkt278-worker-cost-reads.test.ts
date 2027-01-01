import { boxName } from '@docket/shared';
/**
 * DKT-712: GET /api/workers read every usage turn since its oldest worker at
 * each answer. It reads only the turns of the week's workers' tickets now, and
 * every cost and token number stays exactly what DKT-450's sum gave.
 */
import type { Statement } from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import {
  cloudMoney,
  cloudCapReason,
  reserveBox,
  boxCreated,
  boxDeleted,
  workerCosts,
} from '../../src/domain/worker-cost.js';

let s: TestServer;
const now = () => s.clock.now().toISOString();
const sql = () => s.runtime.db.sqlite;
const SOL = 'gpt-6.2-sol'; // $2 per million fresh input, $10 per million output
const DOLLAR_IN = 500_000;

function ticket(id: string) {
  insertItem(s.runtime.db, { id, status: 'ready' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(id);
}
function worker(
  id: string,
  item: string,
  state: string,
  created: string,
  fields: { ended?: string; path?: string; cost?: number } = {},
) {
  if (fields.path)
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,state,workspace,last_signal_at,last_signal_kind,created_at,updated_at) VALUES (?,?,'codex','open',?,?,'session',?,?)",
      )
      .run(`run_${id}`, item, JSON.stringify({ path: fields.path }), created, created, created);
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at,ended_at,run_id,cost_usd)
       VALUES (?,'RCP',?,'implementer','wm_local','codex',?,'Ready','docket',?,?,?,?)`,
    )
    .run(
      id,
      item,
      state,
      created,
      fields.ended ?? null,
      fields.path ? `run_${id}` : null,
      fields.cost ?? null,
    );
}
function session(
  id: string,
  dispatch: string,
  acp: string,
  started: string,
  ended: string | null = null,
  usage: Record<string, number> | null = null,
) {
  sql()
    .prepare(
      `INSERT INTO worker_sessions (id,dispatch_id,agent,acp_session_id,started_at,ended_at,usage_json,created_at,updated_at)
       VALUES (?,?,'codex',?,?,?,?,?,?)`,
    )
    .run(id, dispatch, acp, started, ended, usage && JSON.stringify(usage), started, started);
}
function turn(
  key: string,
  item: string,
  sessionId: string,
  at: string,
  workspace: string,
  tokens: { fresh?: number; output?: number },
  model: string | null = SOL,
) {
  sql()
    .prepare(
      `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
       VALUES (?,'RCP',?,'ticket','codex',?,?,?,?,?,0,0,0,?,?)`,
    )
    .run(key, item, sessionId, at, workspace, model, tokens.fresh ?? 0, tokens.output ?? 0, at);
}

/** Sunday 2026-12-13 11:00Z; the week began Monday 2026-12-07 00:00Z. */
const day = (time: string) => `2026-12-13T${time}:00.000Z`;
const lastWeek = (time: string) => `2026-12-06T${time}:00.000Z`;

/** One worker per case of the equality table. */
function seed() {
  for (const id of ['RCP-2', 'RCP-3', 'RCP-4', 'RCP-5', 'RCP-6', 'RCP-7', 'RCP-8', 'RCP-9'])
    ticket(id);
  for (const id of ['RCP-10', 'RCP-11', 'RCP-12']) ticket(id);

  // Overlapping sessions: one ACP session bound twice, its second binding reports.
  worker('dp_over', 'RCP-2', 'working', day('10:00'), { path: '/over' });
  session('ws_o1', 'dp_over', 'acp-1', day('10:00'), day('10:40'));
  session('ws_o2', 'dp_over', 'acp-1', day('10:20'), null, {
    input_tokens: 1000,
    output_tokens: 10,
    cost_usd: 4,
  });
  session('ws_o3', 'dp_over', 'acp-2', day('10:30'));
  turn('o-1', 'RCP-2', 'acp-1', day('10:05'), '/over', { fresh: DOLLAR_IN });
  turn('o-2', 'RCP-2', 'acp-2', day('10:35'), '/over', { output: 100_000 });
  turn('o-3', 'RCP-2', 'transcript-o', day('10:25'), '/over', { fresh: DOLLAR_IN });
  turn('o-4', 'RCP-2', 'transcript-o', day('10:50'), '/over', { fresh: DOLLAR_IN / 2 });

  // Shared workspace: two workers of one ticket and a worker of another ticket in /shared.
  worker('dp_s1', 'RCP-3', 'ended', day('10:00'), { path: '/shared', ended: day('10:30') });
  session('ws_s1', 'dp_s1', 'acp-s1', day('10:00'), day('10:30'));
  worker('dp_s2', 'RCP-3', 'working', day('10:20'), { path: '/shared' });
  session('ws_s2', 'dp_s2', 'acp-s2', day('10:20'));
  worker('dp_s3', 'RCP-4', 'working', day('10:00'), { path: '/shared' });
  session('ws_s3', 'dp_s3', 'acp-s3', day('10:00'));
  turn('s-1', 'RCP-3', 'transcript-s', day('10:25'), '/shared', { fresh: DOLLAR_IN });
  turn('s-2', 'RCP-4', 'transcript-s', day('10:25'), '/shared', { fresh: DOLLAR_IN / 2 });
  turn('s-3', 'RCP-3', 'acp-s3', day('10:40'), '/shared', { output: 100_000 });
  turn('s-4', 'RCP-9', 'transcript-s', day('10:25'), '/shared', { fresh: DOLLAR_IN });
  turn('s-5', 'RCP-3', 'transcript-s2', day('10:45'), '/shared', { fresh: DOLLAR_IN / 2 });

  // Agents without prices, one with a priced and an unpriced model, and a host-reported cost.
  worker('dp_np', 'RCP-5', 'working', day('10:00'), { path: '/np' });
  session('ws_np', 'dp_np', 'acp-np', day('10:00'));
  turn('np-1', 'RCP-5', 'acp-np', day('10:10'), '/np', { fresh: 300 }, 'house-model');
  turn('np-2', 'RCP-5', 'acp-np', day('10:20'), '/np', { output: 200 }, null);
  worker('dp_mix', 'RCP-6', 'working', day('10:00'), { path: '/mix' });
  session('ws_mix', 'dp_mix', 'acp-mix', day('10:00'));
  turn('mix-1', 'RCP-6', 'acp-mix', day('10:10'), '/mix', { fresh: DOLLAR_IN });
  turn('mix-2', 'RCP-6', 'acp-mix', day('10:20'), '/mix', { output: 700 }, 'house-model');
  worker('dp_host', 'RCP-7', 'ended', day('10:00'), { ended: day('10:30'), cost: 2.5 });

  // The sum keeps time order, then the order turns were added, to the last bit: keys sort
  // against time and the two 10:20 turns, and turns were added out of time order. Summed by
  // key, by insertion or with the 10:20 tie swapped, the cost differs in its last bit.
  worker('dp_order', 'RCP-12', 'working', day('10:00'), { path: '/order' });
  session('ws_order', 'dp_order', 'acp-order', day('10:00'));
  turn('ord-a', 'RCP-12', 'acp-order', day('10:30'), '/order', { fresh: 100_000 });
  turn('ord-c', 'RCP-12', 'acp-order', day('10:20'), '/order', { fresh: 350_000 });
  turn('ord-b', 'RCP-12', 'acp-order', day('10:20'), '/order', { fresh: 150_000 });
  turn('ord-d', 'RCP-12', 'acp-order', day('10:10'), '/order', { fresh: 50_000 });

  // The change of week: a worker still open since last week, and one that finished late.
  worker('dp_w1', 'RCP-8', 'working', lastWeek('22:00'), { path: '/w1' });
  session('ws_w1', 'dp_w1', 'acp-w1', lastWeek('22:00'));
  turn('w-0', 'RCP-8', 'acp-w1', lastWeek('19:00'), '/w1', { fresh: DOLLAR_IN });
  turn('w-1', 'RCP-8', 'acp-w1', lastWeek('23:00'), '/w1', { fresh: DOLLAR_IN });
  turn('w-2', 'RCP-8', 'acp-w1', '2026-12-07T00:00:00.000Z', '/w1', { fresh: DOLLAR_IN / 2 });
  turn('w-3', 'RCP-8', 'acp-w1', '2026-12-07T01:00:00.000Z', '/w1', { output: 100_000 });
  worker('dp_w2', 'RCP-10', 'ended', lastWeek('20:00'), {
    path: '/w2',
    ended: '2026-12-07T02:00:00.000Z',
  });
  session('ws_w2a', 'dp_w2', 'acp-w2a', lastWeek('20:00'), lastWeek('23:00'), {
    total_tokens: 70,
    cost_usd: 3,
  });
  session('ws_w2b', 'dp_w2', 'acp-w2b', '2026-12-07T00:30:00.000Z', '2026-12-07T02:00:00.000Z', {
    total_tokens: 30,
    cost_usd: 2,
  });
  // Ended last week: not this week's worker, so neither it nor its turns are read.
  worker('dp_old', 'RCP-11', 'ended', '2026-12-05T10:00:00.000Z', {
    path: '/old',
    ended: lastWeek('12:00'),
  });
  session('ws_old', 'dp_old', 'acp-old', '2026-12-05T10:00:00.000Z', lastWeek('12:00'), {
    total_tokens: 5,
    cost_usd: 9,
  });
  turn('old-1', 'RCP-11', 'acp-old', lastWeek('11:00'), '/old', { fresh: DOLLAR_IN });
}

/** Agent tokens, agent cost and this week's cost per worker, as DKT-450 computed them. */
const EXPECTED: Record<string, [number | null, number | null, number]> = {
  dp_over: [1010 + 100_000, 4 + 1, 4 + 1],
  dp_s1: [DOLLAR_IN, 1, 1],
  dp_s2: [DOLLAR_IN / 2, 0.5, 0.5],
  dp_s3: [DOLLAR_IN / 2, 0.5, 0.5],
  dp_np: [500, null, 0],
  dp_mix: [DOLLAR_IN + 700, 1, 1],
  dp_host: [null, 2.5, 2.5],
  dp_order: [650_000, 0.1 + 0.7 + 0.3 + 0.2, 0.1 + 0.7 + 0.3 + 0.2],
  dp_w1: [DOLLAR_IN * 1.5 + 100_000, 1 + 0.5 + 1, 0.5 + 1],
  dp_w2: [100, 3 + 2, 2],
};
const WEEK_TOTAL = Object.values(EXPECTED).reduce((sum, [, , week]) => sum + week, 0);

function costsOf(at: string) {
  s.clock.current = new Date(at);
  return Object.fromEntries(
    [...workerCosts(s.runtime.db, now())].map(([id, c]) => [
      id,
      [c.agent_tokens, c.agent_cost_usd, c.week_cost_usd],
    ]),
  );
}

type Workers = { week_cost_usd: number };

/** Counts the rows that queries on usage_turns hand back, and keeps their query plans. */
function watchTurnReads() {
  const db = sql();
  const prepare = db.prepare.bind(db);
  const seen = { rows: 0, plans: [] as string[] };
  const spy = vi.spyOn(db, 'prepare').mockImplementation(((source: string) => {
    const statement = prepare(source) as Statement<unknown[], unknown>;
    if (!/\busage_turns\b/.test(source) || !statement.reader) return statement;
    const explain = (args: unknown[]) =>
      seen.plans.push(
        ...(prepare(`EXPLAIN QUERY PLAN ${source}`).all(...args) as { detail: string }[])
          .map((row) => row.detail)
          .filter((detail) => detail.includes('usage_turns')),
      );
    const all = statement.all.bind(statement);
    const get = statement.get.bind(statement);
    const iterate = statement.iterate.bind(statement);
    Object.assign(statement, {
      all: (...args: unknown[]) => {
        explain(args);
        const rows = all(...args);
        seen.rows += rows.length;
        return rows;
      },
      get: (...args: unknown[]) => {
        explain(args);
        const row = get(...args);
        if (row !== undefined) seen.rows += 1;
        return row;
      },
      iterate: function* (...args: unknown[]) {
        explain(args);
        for (const row of iterate(...args)) {
          seen.rows += 1;
          yield row;
        }
      },
    });
    return statement;
  }) as typeof db.prepare);
  return { seen, stop: () => spy.mockRestore() };
}

beforeEach(() => {
  s = createTestServer();
  s.clock.current = new Date(day('11:00'));
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'ready' });
  sql().prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,slots,sort) VALUES ('wm_local','This PC','local',10,0)",
    )
    .run();
  seed();
});
afterEach(async () => s.cleanup());

describe('DKT-712 worker cost reads', () => {
  it('keeps every cost and token number of the week as DKT-450 summed it', async () => {
    expect(costsOf(day('11:00'))).toEqual(EXPECTED);
    const body = (await s.request('/api/workers').then((r) => r.json())) as Workers;
    expect(body.week_cost_usd).toBeCloseTo(WEEK_TOTAL, 9);
    expect(WEEK_TOTAL).toBeCloseTo(15.3, 9);

    // Next Monday only open workers remain, none of their turns are this week's, and with
    // dp_s1 gone its turn in the shared workspace falls to dp_s2.
    const open = ['dp_mix', 'dp_np', 'dp_order', 'dp_over', 'dp_s3', 'dp_w1'];
    expect(costsOf('2026-12-14T01:00:00.000Z')).toEqual({
      ...Object.fromEntries(open.map((id) => [id, [EXPECTED[id]![0], EXPECTED[id]![1], 0]])),
      dp_s2: [DOLLAR_IN * 1.5, 1.5, 0],
    });
  });

  it('reads only the turns of the week’s workers, however many turns other tickets had', async () => {
    // 150,000 turns of tickets without a worker in the last 20 hours.
    for (let n = 50; n < 60; n++) ticket(`RCP-${n}`);
    sql()
      .prepare(
        `INSERT INTO usage_turns (key,project_key,item_id,link,client,session_id,at,workspace,model,fresh_input,cached_input,cache_write,cache_write_1h,output,received_at)
         WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 149999)
         SELECT 'noise-' || i, 'RCP', 'RCP-' || (50 + i % 10), 'ticket', 'codex', 'noise-' || (i % 500),
           strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-' || (i % 72000) || ' seconds'),
           '/shared', ?, 10, 0, 0, 0, 1, ? FROM n`,
      )
      .run(now(), SOL, now());
    const shown = sql()
      .prepare(
        `SELECT count(*) AS n FROM usage_turns WHERE item_id IN
         (SELECT item_id FROM dispatches WHERE created_at >= '2026-12-07' OR ended_at >= '2026-12-07'
            OR state NOT IN ('ended','lost'))`,
      )
      .get() as { n: number };
    expect(shown.n).toBeLessThan(40);

    const watch = watchTurnReads();
    const response = await s.request('/api/workers');
    watch.stop();
    expect(response.status).toBe(200);
    expect(((await response.json()) as Workers).week_cost_usd).toBeCloseTo(WEEK_TOTAL, 9);
    expect(watch.seen.rows).toBeGreaterThan(0);
    expect(watch.seen.rows).toBeLessThanOrEqual(shown.n);
    // Every read of usage_turns goes through a ticket's turns, never through time or a scan.
    expect(watch.seen.plans.length).toBeGreaterThan(0);
    for (const plan of watch.seen.plans) expect(plan).toMatch(/item_id=\?/);
    expect(costsOf(day('11:00'))).toEqual(EXPECTED);

    if (process.env.DKT712_MEASURE) {
      const times: number[] = [];
      for (let i = 0; i < 9; i++) {
        const started = performance.now();
        expect((await s.request('/api/workers')).status).toBe(200);
        times.push(performance.now() - started);
      }
      times.sort((a, b) => a - b);
      console.info(
        `[DKT-712] GET /api/workers with 150,000 turns: median ${times[4]!.toFixed(0)} ms (${times[0]!.toFixed(0)} to ${times[8]!.toFixed(0)})`,
      );
    }
  }, 120_000);
});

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
    ticket('RCP-13');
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
    for (let i = 1; i <= Number(n); i++) box(-168 * i + 5, 1, Number(usual));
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

  it('uses the project rate for a queued Daytona generation and a new-box wake', () => {
    const size = { vcpu: 1, ram_gib: 1, disk_gib: 1 };
    const account = {
      rates: { vcpu_hour: 0.25, ram_gib_hour: 0.25, disk_gib_hour: 1, free_disk_gib: 1 },
      provider_lifecycle: { auto_stop_min: 5, auto_archive_min: 10 },
      account_limits: size,
    };
    sql()
      .prepare(
        "UPDATE worker_machines SET config_json=?,hourly_price_usd=5,weekly_cap_usd=1 WHERE id='wm_box'",
      )
      .run(JSON.stringify({ provider: 'daytona', box_settings: account }));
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
  });
  it('keeps only the latest stray count outside the cap', async () => {
    s.runtime.config.hostReceiptKey = 'host_test_capability_1234567890123456';
    for (const count of [3, 0]) {
      const res = await s.request('/agent/boxes/strays', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-docket-host-capability': s.runtime.config.hostReceiptKey,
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
