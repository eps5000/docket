/** DKT-452: what GET /api/workers adds for the Workers section, and what it must survive. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { API_COMPATIBILITY_HISTORY, API_ROUTES } from '@docket/shared';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

let s: TestServer;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();

function run(id: string, item: string, fields: Record<string, unknown> = {}) {
  const row = {
    id,
    item_id: item,
    client: 'codex',
    label: id,
    is_lead: 1,
    state: 'open',
    last_signal_at: now(),
    last_signal_kind: 'report',
    created_at: now(),
    updated_at: now(),
    ...fields,
  };
  const keys = Object.keys(row);
  sql()
    .prepare(`INSERT INTO runs (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...Object.values(row));
}
function dispatch(id: string, item: string, fields: Record<string, unknown> = {}) {
  const row = {
    id,
    project_key: 'RCP',
    item_id: item,
    role: 'implementer',
    machine_id: 'wm_pc',
    agent: 'codex',
    state: 'working',
    reason: 'Agent started',
    requested_by: 'docket',
    created_at: now(),
    ...fields,
  };
  const keys = Object.keys(row);
  sql()
    .prepare(`INSERT INTO dispatches (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...Object.values(row));
}
function ticket(id: string, title: string, status = 'progress', epic: string | null = 'RCP-1') {
  insertItem(s.runtime.db, { id, title, status });
  sql().prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(epic, id);
}
function message(id: string, dispatchId: string, from: string, state: string, at = now()) {
  sql()
    .prepare(
      "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES (?,?,?,'Hi',?,?)",
    )
    .run(id, dispatchId, from, state, at);
}
async function workers() {
  const response = await s.request('/api/workers?project=RCP');
  expect(response.status, await response.clone().text()).toBe(200);
  const schema = API_ROUTES['workers.list'].response.schema;
  return schema.parse(await response.json());
}
const rowOf = (body: Awaited<ReturnType<typeof workers>>, dispatchId: string) =>
  body.groups.flatMap((g) => g.rows).find((r) => r.dispatch_id === dispatchId)!;

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '4' } });
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', title: 'Weekly planner', status: 'progress' });
  sql().prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,slots,sort,state) VALUES ('wm_pc','This PC','local',4,0,'ready')",
    )
    .run();
});
afterEach(async () => s.cleanup());

it('DKT-452 returns titles, the producer chat and machine, and the last message of each worker', async () => {
  ticket('RCP-2', 'Print a shopping list');
  ticket('RCP-3', 'Scale a recipe');
  ticket('RCP-4', 'Share a menu', 'ready');
  ticket('RCP-5', 'Fix a typo', 'progress', null);
  run('run_epic', 'RCP-1', { client: 'docket-chats', session_id: 'mcp_chat' });
  sql()
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,session_agent,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','claude','idle',?,?)",
    )
    .run(now(), now());
  sql()
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) VALUES ('ct_1','ch_e_RCP-1','[]','claude','done','mcp_chat')",
    )
    .run();
  for (const n of [2, 3, 5]) {
    run(`run_${n}`, `RCP-${n}`);
    dispatch(`dp_${n}`, `RCP-${n}`, { run_id: `run_${n}` });
  }
  message('msg_1', 'dp_2', 'owner', 'delivered', '2026-11-14T11:00:00.000Z');
  message('msg_2', 'dp_2', 'producer', 'queued', '2026-11-14T11:05:00.000Z');

  const body = await workers();
  const epic = body.groups.find((g) => g.epic_id === 'RCP-1')!;
  expect(epic.rows[0]).toMatchObject({
    role: 'producer',
    title: 'Weekly planner',
    machine_id: 'wm_pc',
    agent: 'claude',
    state: 'idle',
    chat_id: 'ch_e_RCP-1',
  });
  expect(rowOf(body, 'dp_2')).toMatchObject({
    title: 'Print a shopping list',
    workspace_unreadable: false,
    last_message: {
      from: 'producer',
      state: 'queued',
      created_at: '2026-11-14T11:05:00.000Z',
    },
  });
  expect(rowOf(body, 'dp_3').last_message).toBeNull();
  expect(body.groups.at(-1)).toMatchObject({ epic_id: null, title: 'No epic' });
  expect(body.groups.at(-1)!.rows).toMatchObject([{ item_id: 'RCP-5', title: 'Fix a typo' }]);
  expect(body.waiting).toMatchObject([{ item_id: 'RCP-4', title: 'Share a menu' }]);
});

it('DKT-452 names no machine or chat for a producer that Docket does not run', async () => {
  run('run_epic', 'RCP-1', { client: 'orca' });
  expect((await workers()).groups[0]!.rows[0]).toMatchObject({
    machine_id: null,
    agent: 'orca',
    state: 'working',
    chat_id: null,
  });
});

it('DKT-452 fields are optional, with a compatibility entry', async () => {
  ticket('RCP-2', 'Print a shopping list');
  dispatch('dp_2', 'RCP-2');
  const body = structuredClone(await workers());
  for (const row of body.groups.flatMap((g) => g.rows)) {
    delete row.title;
    delete row.chat_id;
    delete row.last_message;
    delete row.end_outcome;
    delete row.workspace_unreadable;
  }
  for (const row of body.waiting) delete row.title;
  for (const machine of body.machines) delete machine.cap_wait;
  expect(API_ROUTES['workers.list'].response.schema.safeParse(body).success).toBe(true);
  expect(
    API_COMPATIBILITY_HISTORY.some(
      (entry) =>
        entry.compatible_reason?.startsWith('DKT-452 ') &&
        entry.sources?.includes('api/workers.ts'),
    ),
  ).toBe(true);
});

it.each([
  ['text that is not JSON', '{"path":'],
  ['an empty text', ''],
  ['a list', '[]'],
  ['a bare word', '"C:/work"'],
  ['a path that is not text', '{"path":5}'],
])('DKT-452 survives a saved workspace that is %s', async (_name, workspace) => {
  ticket('RCP-2', 'Damaged');
  ticket('RCP-3', 'Healthy');
  run('run_2', 'RCP-2', { workspace });
  run('run_3', 'RCP-3', { workspace: '{"path":"C:/work/rcp-3","branch":"rcp-3"}' });
  dispatch('dp_2', 'RCP-2', { run_id: 'run_2' });
  dispatch('dp_3', 'RCP-3', { run_id: 'run_3' });
  const body = await workers();
  expect(rowOf(body, 'dp_2')).toMatchObject({ state: 'working', workspace_unreadable: true });
  expect(rowOf(body, 'dp_3')).toMatchObject({ state: 'working', workspace_unreadable: false });
});

it('DKT-452 keeps a run without a saved path readable', async () => {
  ticket('RCP-2', 'No path yet');
  run('run_2', 'RCP-2', { workspace: '{"branch":"rcp-2"}' });
  dispatch('dp_2', 'RCP-2', { run_id: 'run_2' });
  expect(rowOf(await workers(), 'dp_2').workspace_unreadable).toBe(false);
});

it('DKT-452 says what a parked worker waits for and frees its slot once its process is gone', async () => {
  ticket('RCP-2', 'Parked');
  ticket('RCP-3', 'Working');
  run('run_2', 'RCP-2', {
    state: 'parked',
    parked_reason: 'Waiting for RCP-3 to merge',
    waiting_on: '{"items":["RCP-3"]}',
  });
  run('run_3', 'RCP-3');
  dispatch('dp_2', 'RCP-2', { run_id: 'run_2', state: 'parked', reason: 'Run parked' });
  dispatch('dp_3', 'RCP-3', { run_id: 'run_3' });
  const body = await workers();
  expect(rowOf(body, 'dp_2').reason).toBe('Waiting for RCP-3 to merge');
  expect(body.machines[0]).toMatchObject({ id: 'wm_pc', used_slots: 1 });
});

it('DKT-452 says how a worker ended, and sends only the end of a long output', async () => {
  ticket('RCP-2', 'Failed');
  dispatch('dp_2', 'RCP-2', {
    state: 'ended',
    end_outcome: 'failed',
    end_reason: 'Run interrupted',
    ended_at: now(),
    last_output: `${'x'.repeat(30_000)}\nLast line`,
  });
  const row = rowOf(await workers(), 'dp_2');
  expect(row).toMatchObject({ end_outcome: 'failed', reason: 'Run interrupted' });
  expect(row.last_output).toHaveLength(200);
  expect(row.last_output).toMatch(/\nLast line$/);
});

it('DKT-452 counts a parked worker whose box is kept, and says when the weekly cap stops new boxes', async () => {
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Boxes','box',?,2,1,'ready',2,3)",
    )
    .run('{"provider":"fake","create":["f"],"reach":["f"],"list":["f"],"delete":["f"]}');
  ticket('RCP-2', 'Kept box');
  dispatch('dp_2', 'RCP-2', {
    machine_id: 'wm_box',
    state: 'parked',
    box_name: 'docket-a',
    box_state: 'created',
  });
  const box = async () => (await workers()).machines.find((m) => m.id === 'wm_box');
  expect(await box()).toMatchObject({ used_slots: 1, cap_wait: null });
  sql()
    .prepare(
      "INSERT INTO worker_boxes (id,dispatch_id,generation,provider,machine_id,hourly_price_usd,reserved_at,started_at,created_at,updated_at) VALUES ('wb_1','dp_2',1,'fake','wm_box',2,?,?,?,?)",
    )
    .run(now(), now(), now(), now());
  expect((await box())?.cap_wait).toBe('Weekly cloud cap reached ($3.00)');
  sql().prepare("UPDATE dispatches SET box_state='deleted'").run();
  expect((await box())?.used_slots).toBe(0);
});

it('DKT-452 reads no event history', async () => {
  ticket('RCP-2', 'Print a shopping list');
  ticket('RCP-3', 'Scale a recipe', 'ready');
  run('run_2', 'RCP-2');
  dispatch('dp_2', 'RCP-2', { run_id: 'run_2' });
  dispatch('dp_old', 'RCP-3', { state: 'lost', ended_at: now() });
  const prepare = vi.spyOn(sql(), 'prepare');
  await workers();
  const queries = [...new Set(prepare.mock.calls.map(([query]) => query))];
  prepare.mockRestore();
  const reads = queries.filter((query) => /^\s*(?:SELECT|WITH)\b/i.test(query));
  expect(reads.length).toBeGreaterThan(5);
  for (const query of reads) {
    const steps = sql()
      .prepare(`EXPLAIN QUERY PLAN ${query}`)
      .all(...Array<null>(query.split('?').length - 1).fill(null)) as { detail: string }[];
    expect(
      steps.filter((step) =>
        /^SCAN (?:e|ev|events|receipt|worker_messages|m2)\b/.test(step.detail),
      ),
      query,
    ).toEqual([]);
  }
});

it('DKT-452 runs as many queries for 40 tickets as for 2, and sends two workers a ticket', async () => {
  const statement = Object.getPrototypeOf(sql().prepare('SELECT 1')) as Record<
    'all' | 'get',
    () => unknown
  >;
  const read = async () => {
    const spies = [vi.spyOn(statement, 'all'), vi.spyOn(statement, 'get')];
    const body = await workers();
    const queries = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    for (const spy of spies) spy.mockRestore();
    return { queries, rows: body.groups.flatMap((g) => g.rows).filter((r) => r.dispatch_id) };
  };
  const add = (n: number) => {
    const epic = `RCP-${n + 500}`;
    insertItem(s.runtime.db, { id: epic, title: epic, status: 'progress' });
    sql().prepare("UPDATE items SET type='Epic' WHERE id=?").run(epic);
    ticket(`RCP-${n}`, 'Work', n % 2 ? 'ready' : 'progress', epic);
    run(`run_${n}`, `RCP-${n}`);
    for (let k = 1; k <= 5; k++)
      dispatch(`dp_${n}_${k}`, `RCP-${n}`, {
        run_id: `run_${n}`,
        created_at: new Date(s.clock.now().getTime() - (6 - k) * 60_000).toISOString(),
        ...(k < 5 ? { state: 'ended', ended_at: now() } : {}),
      });
    message(`msg_${n}`, `dp_${n}_5`, 'owner', 'queued');
  };
  for (const n of [10, 11]) add(n);
  const few = await read();
  expect(few.rows.map((r) => r.dispatch_id).sort()).toEqual([
    'dp_10_4',
    'dp_10_5',
    'dp_11_4',
    'dp_11_5',
  ]);
  expect(few.queries).toBeGreaterThan(5);
  for (let n = 12; n < 50; n++) add(n);
  const many = await read();
  expect(many.rows).toHaveLength(80);
  expect(many.queries).toBe(few.queries);
});
