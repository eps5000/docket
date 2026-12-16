/**
 * DKT-793: box rows that another Docket instance made, or that were named before instances, and
 * that aren't reported deleted, are named in Workers (`other_boxes` and the page's words), so a
 * production restored without its instance-id doesn't let its own boxes bill unseen. They hold no
 * slot, cost or cap here, have no "This box is gone", and stay as the backup brought them. Rows are
 * written as a restore leaves them. Fake provider only, made-up instances and credentials.
 */
import { API_ROUTES, boxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boxProviders } from '../../src/domain/provider-health.js';
import { cloudMoney } from '../../src/domain/worker-cost.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ORIGIN, type TestServer } from '../integration/harness.js';

const CAPABILITY = 'host_test_capability_1234567890123456';
const MINUTE = 60_000;
/** The other Docket's instance, as its box names carry it. */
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

/** A worker's dispatch on the box machine with its box open, as a backup restores it. */
function boxRow(
  k: number,
  whose: Whose,
  state: 'ended' | 'lost' | 'parked' | 'working',
  { project = 'RCP', deleted = false }: { project?: string; deleted?: boolean } = {},
) {
  const item = `${project}-${k}`;
  const id = `dp_${k}`;
  insertItem(s.runtime.db, { id: item, title: `Ticket ${k}`, status: 'progress' });
  const started = ago(120);
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,parked_at,created_at,updated_at)
       VALUES (?,?,'codex',?,1,?,?,'report',?,?,?,?)`,
    )
    .run(
      `run_${k}`,
      item,
      `w-${k}`,
      state === 'parked' ? 'parked' : 'open',
      started,
      JSON.stringify({ branch: `eps5000/w-${k}` }),
      state === 'parked' ? ago(60) : null,
      started,
      started,
    );
  const ended = state === 'ended' || state === 'lost';
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,run_id,
         created_at,updated_at,ended_at,box_name,box_state,box_observed_at,lease_until,runner_id)
       VALUES (?,?,?,'implementer','wm_box','codex',?,'Ready','docket',?,?,?,?,?,?,?,?,'prod-runner')`,
    )
    .run(
      id,
      project,
      item,
      state,
      `run_${k}`,
      started,
      ended ? ago(90) : started,
      ended ? ago(90) : null,
      nameFor(id, whose),
      deleted ? 'deleted' : 'created',
      started,
      ended ? null : new Date(s.clock.now().getTime() + 10 * MINUTE).toISOString(),
    );
  sql()
    .prepare(
      `INSERT INTO worker_boxes (id,dispatch_id,generation,provider,machine_id,hourly_price_usd,reserved_at,started_at,ended_at,created_at,updated_at)
       VALUES (?,?,1,'fake','wm_box',0.25,?,?,?,?,?)`,
    )
    .run(`wb_${k}`, id, started, started, deleted ? ago(30) : null, started, started);
  return id;
}

/** Everything stored about the box rows, to show that reading changes none of it. */
const stored = () => ({
  dispatches: sql().prepare('SELECT * FROM dispatches ORDER BY id').all(),
  boxes: sql().prepare('SELECT * FROM worker_boxes ORDER BY id').all(),
  runs: sql().prepare('SELECT * FROM runs ORDER BY id').all(),
});

/** One named box, as `GET /api/workers` sends it. */
type Other = {
  dispatch_id: string;
  item_id: string;
  title: string;
  project: string;
  state: 'ended' | 'lost' | 'parked';
  since: string;
  box_name: string;
  instance: string | null;
  provider: string | null;
  provider_name: string | null;
  hourly_price_usd: number | null;
};
type Words = {
  otherBoxLine(box: Other): { ticket: string; box: string; why: string; cost: string };
  otherBoxesSummary(boxes: Other[]): { count: string; cost: string; cant: string };
  OTHER_BOXES_EXPLAIN: string;
};
const words = async () =>
  (await import(
    new URL('../../../web/src/routes/agents/leftBoxes.ts', import.meta.url).href
  )) as Words;

async function workers(project: string | null = 'RCP') {
  const response = await s.request(`/api/workers${project ? `?project=${project}` : ''}`);
  expect(response.status, await response.clone().text()).toBe(200);
  return API_ROUTES['workers.list'].response.schema.parse(await response.json()) as {
    other_boxes?: Other[];
    left_boxes?: { dispatch_id: string }[];
    week_cost_usd: number;
    machines: { id: string; used_slots?: number; left_slots?: number }[];
  };
}
const named = async (project: string | null = 'RCP') =>
  ((await workers(project)).other_boxes ?? []).map((box) => box.dispatch_id);

async function csrf() {
  const page = await s.request('/api/needs-you', { headers: { origin: ORIGIN } });
  const cookie = page.headers.get('set-cookie') ?? '';
  return { origin: ORIGIN, cookie, 'x-docket-csrf': /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '' };
}
async function gone(id: string) {
  const response = await s.request(`/api/dispatches/${id}/box-gone`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await csrf()) },
    body: JSON.stringify({ idempotency_key: `owner-${++n}` }),
  });
  return { status: response.status, body: JSON.stringify(await response.json()) };
}
async function claim(k: number) {
  insertItem(s.runtime.db, { id: `RCP-${k}`, title: `Ticket ${k}`, status: 'ready' });
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
       VALUES (?,'RCP',?,'implementer','wm_box','codex','queued','Ready','docket',?)`,
    )
    .run(`dp_${k}`, `RCP-${k}`, now());
  const response = await s.request(`/agent/dispatches/dp_${k}/claim`, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': CAPABILITY,
      'x-docket-runner-boxes': 'yes',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ idempotency_key: `h-${++n}`, runner_id: 'runner' }),
  });
  return { status: response.status, body: await response.text() };
}

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '4', DOCKET_HOST_RECEIPT_KEY: CAPABILITY } });
  s.clock.current = new Date('2026-12-16T10:00:00.000Z');
  insertProject(s.runtime.db, 'RCP');
  insertProject(s.runtime.db, 'OTH');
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

describe('DKT-793 Workers names the boxes of another Docket', () => {
  it('names each ended, lost or parked box of another instance, or from before instances, with box, provider, ticket and price', async () => {
    const ended = boxRow(2, 'theirs', 'ended');
    const lost = boxRow(3, 'theirs', 'lost');
    const parked = boxRow(4, 'theirs', 'parked');
    const older = boxRow(5, 'older', 'ended');
    const { other_boxes } = await workers();
    const base = {
      project: 'RCP',
      provider: 'fake',
      provider_name: 'Boxes',
      hourly_price_usd: 0.25,
    };
    expect(other_boxes).toEqual(
      [
        {
          ...base,
          dispatch_id: ended,
          item_id: 'RCP-2',
          title: 'Ticket 2',
          state: 'ended',
          since: ago(90),
          box_name: boxName(ended, OTHER),
          instance: OTHER,
        },
        {
          ...base,
          dispatch_id: lost,
          item_id: 'RCP-3',
          title: 'Ticket 3',
          state: 'lost',
          since: ago(90),
          box_name: boxName(lost, OTHER),
          instance: OTHER,
        },
        {
          ...base,
          dispatch_id: parked,
          item_id: 'RCP-4',
          title: 'Ticket 4',
          state: 'parked',
          since: ago(60),
          box_name: boxName(parked, OTHER),
          instance: OTHER,
        },
        {
          ...base,
          dispatch_id: older,
          item_id: 'RCP-5',
          title: 'Ticket 5',
          state: 'ended',
          since: ago(90),
          box_name: 'docket-dp--5',
          instance: null,
        },
      ].sort(
        (a, b) => a.since.localeCompare(b.since) || a.dispatch_id.localeCompare(b.dispatch_id),
      ),
    );
    // Oldest first, as the left-behind line: the ended and lost ones 90 minutes ago, then the park.
    expect(other_boxes?.map((box) => box.item_id)).toEqual(['RCP-2', 'RCP-3', 'RCP-5', 'RCP-4']);
  });

  it("doesn't name a deleted box, a worker still on its box, or this instance's own box", async () => {
    boxRow(2, 'theirs', 'ended', { deleted: true });
    boxRow(3, 'theirs', 'working');
    const mine = boxRow(4, 'ours', 'ended');
    const answer = await workers();
    expect([answer.other_boxes ?? [], (answer.left_boxes ?? []).map((b) => b.dispatch_id)]).toEqual(
      [[], [mine]],
    );
  });

  it('follows the project filter', async () => {
    const here = boxRow(2, 'theirs', 'ended');
    const there = boxRow(3, 'theirs', 'ended', { project: 'OTH' });
    expect([await named('RCP'), await named('OTH'), await named(null)]).toEqual([
      [here],
      [there],
      [here, there],
    ]);
  });

  it('says in words what each box is, that this Docket cannot check or delete them, and what to do', async () => {
    boxRow(2, 'theirs', 'ended');
    boxRow(3, 'theirs', 'lost');
    boxRow(4, 'theirs', 'parked');
    boxRow(5, 'older', 'ended');
    const { otherBoxLine, otherBoxesSummary, OTHER_BOXES_EXPLAIN } = await words();
    const boxes = (await workers()).other_boxes ?? [];
    const lines = boxes.map((box) => {
      const line = otherBoxLine(box);
      return { ...line, why: line.why.replace(/[A-Z][a-z]{2} \d{1,2} \d\d:\d\d/g, '{time}') };
    });
    const cost = 'It may still cost money: $0.25 an hour.';
    expect(lines).toEqual([
      {
        ticket: 'RCP-2',
        box: `box ${boxName('dp_2', OTHER)} at Boxes`,
        why: 'Its worker ended at {time} and left it behind.',
        cost,
      },
      {
        ticket: 'RCP-3',
        box: `box ${boxName('dp_3', OTHER)} at Boxes`,
        why: 'Its worker was lost at {time} and left it behind.',
        cost,
      },
      {
        ticket: 'RCP-5',
        box: 'box docket-dp--5 at Boxes',
        why: "Its worker ended at {time} and left it behind. It was named before Docket instances, so no Docket's runner deletes it: delete it at Boxes.",
        cost,
      },
      {
        ticket: 'RCP-4',
        box: `box ${boxName('dp_4', OTHER)} at Boxes`,
        why: 'Its worker parked at {time}; it may still be in use by the other Docket.',
        cost,
      },
    ]);
    expect(otherBoxesSummary(boxes)).toEqual({
      count: 'Cloud boxes of another Docket: 4.',
      cost: 'They may still cost money, $1.00 an hour.',
      cant: "This Docket can't check or delete them.",
    });
    expect(OTHER_BOXES_EXPLAIN).toContain('this Docket never checks, deletes or counts them');
    expect(OTHER_BOXES_EXPLAIN).toContain(
      "On docket-dev after a restage, they are production's boxes: production looks after them, and there is nothing to do here.",
    );
    expect(OTHER_BOXES_EXPLAIN).toContain(
      'copy secrets/instance-id from the old volume or its backup into this one',
    );
    expect(OTHER_BOXES_EXPLAIN).toContain(
      'If that copy is gone, check each box at its provider and delete it there.',
    );
    // Never "This box is gone", and never an instance id rebuilt from the box names.
    expect(
      [...lines.map((line) => Object.values(line).join(' ')), OTHER_BOXES_EXPLAIN].join(' '),
    ).not.toMatch(/This box is gone|letters after|from (the|their) (box )?names?/);
  });
});

describe('DKT-793 the named boxes hold nothing and stay untouched', () => {
  it('hold no slot, cost or cap, refuse This box is gone, and every row stays as it was', async () => {
    const rows = [
      boxRow(2, 'theirs', 'ended'),
      boxRow(3, 'theirs', 'lost'),
      boxRow(4, 'theirs', 'parked'),
      boxRow(5, 'older', 'ended'),
    ];
    const before = stored();
    const answer = await workers();
    expect((answer.other_boxes ?? []).length).toBe(4);
    const machine = answer.machines.find((m) => m.id === 'wm_box')!;
    expect([machine.used_slots, machine.left_slots, answer.week_cost_usd]).toEqual([0, 0, 0]);
    expect(boxProviders(s.runtime.db, now()).get('wm_box')!.used).toBe(0);
    expect(
      cloudMoney(s.runtime.db, now()).providers.find((p) => p.provider === 'fake')!.spent,
    ).toBe(0);
    expect(answer.left_boxes ?? []).toEqual([]);
    for (const id of rows.slice(0, 2)) {
      const refused = await gone(id);
      expect([refused.status, refused.body]).toEqual([
        409,
        expect.stringContaining('another Docket'),
      ]);
    }
    expect(stored()).toEqual(before);
    // The one slot is free for this instance's own start.
    const claimed = await claim(9);
    expect(claimed.status, claimed.body).toBe(200);
    expect((await named()).length).toBe(4);
  });
});
