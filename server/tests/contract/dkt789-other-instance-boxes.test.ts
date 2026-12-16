/**
 * DKT-789: box rows that another Docket instance made (production's, restored into docket-dev by a
 * restage) hold no box slot, cost, left-behind line or Problem on this instance, and stay as the
 * backup brought them. Rows are written as a restore leaves them. Fake provider only, made-up
 * credentials.
 */
import { boxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dispatchState, planDispatch, readWorkers } from '../../src/domain/dispatcher.js';
import { boxProviders } from '../../src/domain/provider-health.js';
import { cloudMoney, workerCosts } from '../../src/domain/worker-cost.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const CAPABILITY = 'host_test_capability_1234567890123456';
const MINUTE = 60_000;
/** Production's instance, as its box names carry it. */
const OTHER = 'zzzzzzzz';
let s: TestServer;
let n = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const ago = (minutes: number) => new Date(s.clock.now().getTime() - minutes * MINUTE).toISOString();
const ours = () => s.runtime.secrets.instanceId();

type Whose = 'theirs' | 'ours' | 'older';
const nameFor = (id: string, whose: Whose) =>
  whose === 'older' ? `docket-dp--${id.slice(3)}` : boxName(id, whose === 'ours' ? ours() : OTHER);

/**
 * A worker's dispatch on the box machine with its box still open, as a backup restores it: the
 * dispatch with its box name, the run, and its open `worker_boxes` row started `hours` ago.
 */
function boxRow(
  k: number,
  whose: Whose,
  state: 'ended' | 'lost' | 'parked' | 'working' | 'starting',
  { hours = 2, startOpen = false }: { hours?: number; startOpen?: boolean } = {},
) {
  const item = `RCP-${k}`;
  const id = `dp_${k}`;
  insertItem(s.runtime.db, { id: item, title: `Ticket ${k}`, status: 'progress' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(item);
  const started = ago(hours * 60);
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,parked_at,created_at,updated_at)
       VALUES (?,?,'codex',?,1,?,?,'report',?,?,?,?)`,
    )
    .run(
      `run_${k}`,
      item,
      `rcp-${k}`,
      state === 'parked' ? 'parked' : 'open',
      started,
      JSON.stringify({ branch: `eps5000/rcp-${k}-work` }),
      state === 'parked' ? ago(60) : null,
      started,
      started,
    );
  const ended = state === 'ended' || state === 'lost';
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,run_id,
         created_at,updated_at,ended_at,box_name,box_state,box_observed_at,start_open,lease_until,runner_id)
       VALUES (?,'RCP',?,'implementer','wm_box','codex',?,'Ready','docket',?,?,?,?,?,'created',?,?,?,'prod-runner')`,
    )
    .run(
      id,
      item,
      state,
      `run_${k}`,
      started,
      ended ? ago(90) : started,
      ended ? ago(90) : null,
      nameFor(id, whose),
      started,
      startOpen ? 1 : 0,
      ended ? null : new Date(s.clock.now().getTime() + 10 * MINUTE).toISOString(),
    );
  sql()
    .prepare(
      `INSERT INTO worker_boxes (id,dispatch_id,generation,provider,machine_id,hourly_price_usd,reserved_at,started_at,created_at,updated_at)
       VALUES (?,?,1,'fake','wm_box',0.25,?,?,?,?)`,
    )
    .run(`wb_${k}`, id, started, started, started, started);
  return id;
}

/** Everything stored about a box row, to show that reading and planning change none of it. */
const stored = (id: string) => ({
  dispatch: sql().prepare('SELECT * FROM dispatches WHERE id = ?').get(id),
  boxes: sql().prepare('SELECT * FROM worker_boxes WHERE dispatch_id = ?').all(id),
  run: sql()
    .prepare('SELECT * FROM runs WHERE id = (SELECT run_id FROM dispatches WHERE id = ?)')
    .get(id),
});

async function host(path: string, body: object, lease?: string) {
  const response = await s.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': CAPABILITY,
      'x-docket-runner-boxes': 'yes',
      'content-type': 'application/json',
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
    },
    body: JSON.stringify({ idempotency_key: `h-${++n}`, ...body }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
/** A Ready ticket's queued dispatch on the box machine, as the planner makes it. */
function queued(k: number) {
  insertItem(s.runtime.db, { id: `RCP-${k}`, title: `Ticket ${k}`, status: 'ready' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(`RCP-${k}`);
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
       VALUES (?,'RCP',?,'implementer','wm_box','codex','queued','Ready','docket',?)`,
    )
    .run(`dp_${k}`, `RCP-${k}`, now());
  return `dp_${k}`;
}
const claim = (id: string) => host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' });

const workers = () => readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP');
const strip = () => {
  const machine = workers().machines.find((m) => m.id === 'wm_box')!;
  return { used: machine.used_slots, left: machine.left_slots };
};
const plannerUsed = () => boxProviders(s.runtime.db, now()).get('wm_box')!.used;
const spent = () =>
  cloudMoney(s.runtime.db, now()).providers.find((p) => p.provider === 'fake')!.spent;
async function leftLinesRoute() {
  const response = await s.request('/api/workers?project=RCP');
  expect(response.status).toBe(200);
  const body = (await response.json()) as { left_boxes?: { dispatch_id: string }[] };
  return (body.left_boxes ?? []).map((box) => box.dispatch_id);
}
async function boxProblems() {
  const body = (await (await s.request('/api/needs-you?scope=RCP')).json()) as Record<
    string,
    { id: string }[] | undefined
  >;
  return ['problems', 'agent_problems', 'handled_by_others']
    .flatMap((key) => body[key] ?? [])
    .map((p) => p.id)
    .filter((id) => id.startsWith('dispatch_resources:box:'));
}

beforeEach(async () => {
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '4', DOCKET_HOST_RECEIPT_KEY: CAPABILITY } });
  s.clock.current = new Date('2026-12-16T10:00:00.000Z');
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', title: 'Weekly planner', status: 'ready' });
  sql().prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'").run();
  // The epic's producer is live, so Docket's own starts may be claimed.
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    )
    .run(now(), now(), now());
  sql()
    .prepare(
      `UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{"implementer":"codex"}' WHERE project_key = 'RCP'`,
    )
    .run();
  // One box slot, $0.25 an hour, a $20 week.
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Boxes','box',?,1,0,0.25,20)",
    )
    .run(
      JSON.stringify({ provider: 'fake', create: ['f'], reach: ['f'], list: ['f'], delete: ['f'] }),
    );
  sql().prepare(`INSERT INTO settings VALUES ('worker_runner_boxes', '{"on":true}', '', '')`).run();
});
afterEach(async () => s.cleanup());

describe('DKT-789 another instance box rows hold no slot', () => {
  it("another instance's left box holds no slot, and this instance's start is claimed", async () => {
    const theirs = boxRow(2, 'theirs', 'ended');
    const before = stored(theirs);
    // On main its slot is held, so this start is refused as at the provider's slot cap.
    const claimed = await claim(queued(3));
    expect([claimed.status, JSON.stringify(claimed.body)]).toEqual([200, expect.any(String)]);
    // Now this instance's own box holds the one slot, and theirs adds nothing.
    expect([plannerUsed(), strip()]).toEqual([1, { used: 1, left: 0 }]);
    expect(stored(theirs)).toEqual(before);
  });

  it("this instance's own left box still holds its slot and refuses the next start", async () => {
    boxRow(2, 'ours', 'ended');
    expect([plannerUsed(), strip()]).toEqual([1, { used: 1, left: 1 }]);
    const refused = await claim(queued(3));
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      409,
      expect.stringContaining('Box provider is at its slot cap'),
    ]);
  });

  it('holds no slot in any state: lost, parked, in flight, or named before instances', () => {
    boxRow(2, 'theirs', 'lost');
    boxRow(3, 'theirs', 'parked');
    boxRow(4, 'theirs', 'working');
    boxRow(5, 'older', 'ended');
    boxRow(6, 'older', 'working');
    expect([plannerUsed(), strip()]).toEqual([0, { used: 0, left: 0 }]);
  });

  it("the planner places a Ready ticket on the box machine that another instance's worker is on", () => {
    boxRow(2, 'theirs', 'working');
    insertItem(s.runtime.db, { id: 'RCP-3', title: 'Ticket 3', status: 'ready' });
    sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-3'").run();
    const plan = planDispatch(dispatchState(s.runtime.db, s.runtime.config, now()));
    expect([
      plan.starts.find((start) => start.item_id === 'RCP-3')?.machine_id,
      plan.waits.find((wait) => wait.item_id === 'RCP-3')?.reason,
    ]).toEqual(['wm_box', undefined]);
  });

  it('a parked kept box of this instance counts as left, of another instance not', () => {
    boxRow(2, 'ours', 'parked');
    boxRow(3, 'theirs', 'parked');
    expect([plannerUsed(), strip()]).toEqual([1, { used: 1, left: 1 }]);
  });
});

describe('DKT-789 another instance box rows cost nothing here', () => {
  it("another instance's open box adds nothing to the week, and doesn't refuse a start by the cap", async () => {
    // 100 hours open at $0.25: $25, over the $20 cap if it counted.
    const theirs = boxRow(2, 'theirs', 'lost', { hours: 100 });
    expect(spent()).toBe(0);
    const cost = workerCosts(s.runtime.db, now()).get(theirs);
    expect([cost?.box_hours ?? null, cost?.box_cost_usd ?? null]).toEqual([null, null]);
    expect(workers().week_cost_usd).toBe(0);
    const claimed = await claim(queued(3));
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
  });

  it("another instance's deleted box cost never shows as agent cost", () => {
    // Production's runner reported both boxes deleted after 2 hours at $0.25: its boxGone added
    // $0.50 to each dispatch's cost_usd, and no session told Docket any agent cost.
    const deleted = (id: string) => {
      sql()
        .prepare(
          "UPDATE dispatches SET box_state = 'deleted', box_hours = 2, cost_usd = 0.5 WHERE id = ?",
        )
        .run(id);
      sql()
        .prepare('UPDATE worker_boxes SET ended_at = ?, hours = 2 WHERE dispatch_id = ?')
        .run(ago(30), id);
    };
    const theirs = boxRow(2, 'theirs', 'ended');
    const mine = boxRow(3, 'ours', 'ended');
    deleted(theirs);
    deleted(mine);
    const costs = workerCosts(s.runtime.db, now());
    const shown = (id: string) => {
      const cost = costs.get(id)!;
      return [cost.box_cost_usd, cost.agent_cost_usd, cost.cost_usd, cost.week_cost_usd];
    };
    expect(shown(theirs)).toEqual([null, null, null, 0]);
    expect(shown(mine)).toEqual([0.5, null, 0.5, 0.5]);
  });

  it("this instance's own open box still counts in the week and refuses a start over the cap", async () => {
    const mine = boxRow(2, 'ours', 'working', { hours: 100 });
    sql().prepare('UPDATE worker_machines SET slots = 4').run();
    expect(spent()).toBeCloseTo(25, 6);
    expect(workerCosts(s.runtime.db, now()).get(mine)?.box_cost_usd).toBeCloseTo(25, 6);
    expect(workers().week_cost_usd).toBeCloseTo(25, 6);
    const refused = await claim(queued(3));
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      409,
      expect.stringContaining('Weekly cloud cap reached'),
    ]);
  });
});

describe('DKT-789 no line, Problem or trial for another instance', () => {
  it("shows no left-behind line and no Problem for another instance's box, and changes none of its rows", async () => {
    const rows = [
      boxRow(2, 'theirs', 'ended'),
      boxRow(3, 'theirs', 'lost'),
      boxRow(4, 'older', 'ended'),
    ];
    const before = rows.map(stored);
    expect(await leftLinesRoute()).toEqual([]);
    expect(await boxProblems()).toEqual([]);
    expect(rows.map(stored)).toEqual(before);
  });

  it("still shows this instance's own box with its line and Problem", async () => {
    const mine = boxRow(2, 'ours', 'ended');
    expect(await leftLinesRoute()).toEqual([mine]);
    expect(await boxProblems()).toEqual([`dispatch_resources:box:${mine}`]);
  });

  it("another instance's open start is not this provider's trial", () => {
    sql()
      .prepare(
        "INSERT INTO worker_provider_health (provider,failures,message,last_failure_at) VALUES ('fake',3,'Create failed',?)",
      )
      .run(ago(20));
    sql().prepare('UPDATE worker_machines SET slots = 4').run();
    // Its box was reserved after the last failure and its lease still runs: on production, the trial.
    boxRow(2, 'theirs', 'starting', { hours: 0.1, startOpen: true });
    expect(boxProviders(s.runtime.db, now()).get('wm_box')).toMatchObject({
      state: 'not_working',
      trial: true,
    });
    boxRow(3, 'ours', 'starting', { hours: 0.1, startOpen: true });
    expect(boxProviders(s.runtime.db, now()).get('wm_box')).toMatchObject({
      state: 'not_working',
      trial: false,
    });
  });
});
