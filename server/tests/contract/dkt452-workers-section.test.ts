/** DKT-452: what GET /api/workers adds for the Workers section, and what it must survive. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { API_COMPATIBILITY_HISTORY, API_ROUTES } from '@docket/shared';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const CAPABILITY = 'test_host_capability_1234567890123456';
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
  s = createTestServer({
    env: { DOCKET_RUN_ADMISSION: '4', DOCKET_HOST_RECEIPT_KEY: CAPABILITY },
  });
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
    delete row.owner_message;
    delete row.producer_told;
    delete row.wake_failed;
    delete row.ended_at;
    delete row.quote;
  }
  for (const row of body.waiting) delete row.title;
  for (const machine of body.machines) delete machine.cap_wait;
  delete body.docket_projects;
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
  ['healthy but has no path yet', '{"branch":"rcp-2"}', false],
])('DKT-452 survives a saved workspace that is %s', async (_name, workspace, unreadable = true) => {
  ticket('RCP-2', 'Damaged');
  ticket('RCP-3', 'Healthy');
  run('run_2', 'RCP-2', { workspace });
  run('run_3', 'RCP-3', { workspace: '{"path":"C:/work/rcp-3","branch":"rcp-3"}' });
  dispatch('dp_2', 'RCP-2', { run_id: 'run_2' });
  dispatch('dp_3', 'RCP-3', { run_id: 'run_3' });
  const body = await workers();
  expect(rowOf(body, 'dp_2')).toMatchObject({ state: 'working', workspace_unreadable: unreadable });
  expect(rowOf(body, 'dp_3')).toMatchObject({ state: 'working', workspace_unreadable: false });
});

it('DKT-452 counts no slot for a parked worker, whose process is gone', async () => {
  for (const n of [2, 3]) ticket(`RCP-${n}`, 'Work');
  dispatch('dp_2', 'RCP-2', { state: 'parked' });
  dispatch('dp_3', 'RCP-3');
  expect((await workers()).machines[0]).toMatchObject({ id: 'wm_pc', used_slots: 1 });
});

it('DKT-452 says how a worker ended, and sends only the end of a long output', async () => {
  ticket('RCP-2', 'Failed');
  dispatch('dp_2', 'RCP-2', {
    state: 'ended',
    end_outcome: 'failed',
    end_reason: 'Run failed',
    ended_at: now(),
    last_output: `${'x'.repeat(30_000)}\nLast line`,
  });
  const row = rowOf(await workers(), 'dp_2');
  expect(row).toMatchObject({ end_outcome: 'failed', reason: 'Run failed' });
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

/**
 * The state tables of docs/decisions/DKT-452.md, run from the database to the words: each case
 * makes its state, GET /api/workers answers, and the page's own model words the answer.
 */
type Words = {
  viewOf(data: object): {
    groups: { group: { epic_id: string | null }; rows: { item_id: string }[] }[];
    waiting: { item_id: string }[];
  };
  groupSummary(view: object): string;
  stateOf(row: object, now: number, runnerOff: boolean): { text: string };
  signOf(row: object, now: number): string[];
  notesOf(row: object): { quote: string | null; detail: string | null };
  waitText(wait: object, runnerOff: boolean): string;
  machineOf(machine: object, data: object, now: number): { facts: string };
  say(raw: string): { text: string | null; detail: string | null };
};
const at = (file: string) => new URL(`../../../${file}`, import.meta.url);
const words = async () => {
  const load = (file: string) => import(at(`web/src/routes/agents/${file}.ts`).href);
  return { ...(await load('workersModel')), ...(await load('workerReasons')) } as Words;
};
const [states, later] = readFileSync(at('docs/decisions/DKT-452.md'), 'utf8').split(
  '**What time changes.**',
) as [string, string];
/** What a later read says instead, by case. */
const CHANGES = new Map(
  [...later.matchAll(/^\| ([a-z][a-z, -]+) \| (in 10 minutes|on Monday) \| (.+?) \|$/gm)].flatMap(
    ([, ids, when, then]) =>
      ids!.split(', ').map((id) => [id, { from: when === 'on Monday' ? 2 : 0, then }] as const),
  ),
);
const tables = states
  .split(/\r?\n/)
  .filter((line) => /^\| [a-z][a-z-]* +\|/.test(line))
  .map((line) => line.split('|').map((cell) => cell.trim()))
  .map(([, id, , first, second, elsewhere]) => ({
    id: id!,
    first: first!,
    second: second!,
    elsewhere: elsewhere!,
  }));

const before = (minutes: number) =>
  new Date(s.clock.now().getTime() - minutes * 60_000).toISOString();
const gone = (minutes: number, silent = 2, how = 'exited') => ({
  state: 'lost',
  end_reason: `${how} reported at ${before(minutes + silent)}; grace after latest evidence ${before(minutes + silent)}`,
  ended_at: before(minutes),
});
const status = (id: string, value: string) =>
  sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(value, id);
const held = (table: string) =>
  table === 'epic'
    ? sql().prepare("INSERT INTO worker_epic_holds (item_id,held) VALUES ('RCP-1',1)").run()
    : sql().prepare("UPDATE worker_settings SET held=1 WHERE project_key='RCP'").run();
function box(fields: Record<string, unknown> = {}) {
  const row = { slots: 2, hourly_price_usd: 0.25, weekly_cap_usd: 20, ...fields };
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,sort,state,slots,hourly_price_usd,weekly_cap_usd) VALUES ('wm_box','Boxes','box',?,1,'ready',?,?,?)",
    )
    .run(
      '{"provider":"fake","create":["f"],"reach":["f"],"list":["f"],"delete":["f"]}',
      row.slots,
      row.hourly_price_usd,
      row.weekly_cap_usd,
    );
  return { machine_id: 'wm_box' };
}
const health = (failures: number, text: string) =>
  sql()
    .prepare(
      "INSERT INTO worker_provider_health (provider,failures,message,last_failure_at) VALUES ('fake',?,?,?)",
    )
    .run(failures, text, now());
function event(type: string, data: object, when = now(), item = 'RCP-2') {
  return Number(
    sql()
      .prepare(
        "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?,'system','RCP',?,?,'x',?,'mut_x')",
      )
      .run(when, item, type, JSON.stringify(data)).lastInsertRowid,
  );
}
function wake(seq: number, type: string, when = now()) {
  sql()
    .prepare(
      "INSERT INTO chat_wakes (id,chat_id,event_cursor,reason,event_type,at) VALUES (?,'ch_e_RCP-1',?,?,?,?)",
    )
    .run(`cw_${seq}`, seq, type === 'worker.updated' ? 'worker_stalled' : 'x', type, when);
}
/** The ticket's worker, with a run that wrote to Docket a minute ago. */
function worker(fields: Record<string, unknown> = {}, lead: Record<string, unknown> = {}) {
  run('run_2', 'RCP-2', lead);
  dispatch('dp_2', 'RCP-2', {
    run_id: 'run_2',
    created_at: before(42),
    last_write_at: before(1),
    ...fields,
  });
}
const ended = (end_outcome: string, end_reason: string, lead: Record<string, unknown>) =>
  worker({ state: 'ended', end_outcome, end_reason }, lead);
const PARKED = () => ({
  state: 'parked',
  parked_reason: 'Waiting for RCP-3 to merge',
  parked_at: before(5),
});
const parked = (fields: Record<string, unknown> = {}, lead: Record<string, unknown> = {}) =>
  worker({ state: 'parked', reason: 'Run parked', ...fields }, { ...PARKED(), ...lead });
const over = () => event('run.resume_ready', { run_id: 'run_2', dispatch_id: 'dp_2' });
const earlier = (fields: Record<string, unknown> = {}) =>
  dispatch('dp_1', 'RCP-2', { created_at: before(60), run_id: null, ...gone(10), ...fields });
const fresh = (fields: Record<string, unknown> = {}) =>
  dispatch('dp_2', 'RCP-2', { state: 'starting', created_at: before(1), ...fields });
const silent = () => ({
  state: 'stalled',
  reason: 'No output or Docket write for 30 minutes',
  last_write_at: before(34),
});
/** The newest stall, and whether it woke the producer. An earlier one always did. */
function stall(told: boolean, item = 'RCP-2') {
  const data = { dispatch: { id: 'dp_2', state: 'stalled' }, wake_reason: 'worker_stalled' };
  wake(event('worker.updated', data, before(90), item), 'worker.updated', before(90));
  const newest = event('worker.updated', data, before(4), item);
  if (told) wake(newest, 'worker.updated', before(4));
}
/** Docket won't start the ticket again by itself: the flag says so, and may wake the producer. */
function flagged(told: boolean, kind: string, dispatchId = 'dp_1') {
  const seq = event('run.wait_flagged', { kind, dispatch_id: dispatchId });
  if (told) wake(seq, 'run.wait_flagged');
}
const KNOWN = '{"path":"/w/rcp-2","branch":"rcp-2"}';
function lostRun(fields: Record<string, unknown>, workspace: string | null) {
  status('RCP-2', 'ready');
  run('run_1', 'RCP-2', { state: 'interrupted', end_reason: 'released', workspace });
  earlier({ run_id: 'run_1', ...fields });
}
/** A start reason that the page knows, and one that it doesn't: the last line of an agent's stderr. */
const COMMAND = 'Agent command was not found';
const STDERR = 'model_not_found for run_01KB at 2026-11-14T11:59:00Z';
const exhausted = (told: boolean) => {
  lostRun({ restarts: 2 }, KNOWN);
  flagged(told, 'worker_restart_exhausted');
};
const branchless = (told: boolean) => {
  lostRun({}, '{"base_ref":"origin/main"}');
  flagged(told, 'worker_branch_unverified');
};
const notSignedIn = {
  state: 'ended',
  end_outcome: 'failed',
  end_reason: COMMAND,
  reason: COMMAND,
};
const threeFailed = (told: boolean) => {
  status('RCP-2', 'ready');
  for (const n of [4, 3, 2])
    dispatch(`dp_f${n}`, 'RCP-2', { created_at: before(n), ...notSignedIn });
  flagged(told, 'worker_start_exhausted', 'dp_f2');
};
const pause = () =>
  sql()
    .prepare(
      "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,pauses_project,created_at,updated_at) VALUES ('dec_1','RCP','project','Pause','Pause','owner','owner',1,?,?)",
    )
    .run(now(), now());
const runnerOff = () => void sql().prepare('DELETE FROM chat_runners').run();
/** A worker that the producer asked for. Its run is there from the start, its session may not be. */
function asked(
  fields: Record<string, unknown> = {},
  { opened = true, item = 'RCP-2', lead = {} as Record<string, unknown> } = {},
) {
  run('run_2', item, { is_lead: 0, parent_run_id: 'run_epic', ...lead });
  dispatch('dp_2', item, {
    role: 'reviewer',
    requested_by: 'producer',
    run_id: 'run_2',
    created_at: before(42),
    ...(opened ? { last_write_at: before(1) } : {}),
    ...fields,
  });
  if (opened)
    sql()
      .prepare(
        "INSERT INTO worker_sessions (id,dispatch_id,agent,acp_session_id,started_at) VALUES ('ws_2','dp_2','codex','acp_2',?)",
      )
      .run(before(41));
}
const notOpened = { opened: false };
const onEpic = { item: 'RCP-1' };
const askedQueued = (fields: Record<string, unknown> | void) =>
  asked({ state: 'queued', reason: 'Requested by the producer', ...fields }, notOpened);
/** Its child run ended with the loss; that event may wake the producer. */
function childEnded(told: boolean, item = 'RCP-2') {
  const data = { run_id: 'run_2', end_reason: 'released', evidence: 'gone' };
  const seq = event('run.ended', data, now(), item);
  if (told) wake(seq, 'run.ended');
}
const goneAfter = (why: string) => {
  const loss = gone(10);
  return { ...loss, end_reason: `${why}; ${loss.end_reason}` };
};
const closed = { state: 'interrupted', end_reason: 'released' };
const why = { state: 'failed', error: 'The tests need a database' };
/** Its agent reported a failure, and its process went within the grace. */
const failedThenGone = (how = '') => ({
  ...(how ? goneAfter(how) : gone(10)),
  state: 'ended',
  end_outcome: 'failed',
});
const refusedBox = { box_failures: 1, reason: COMMAND };
const full = () => {
  ticket('RCP-9', 'Other', 'progress', null);
  dispatch('dp_9', 'RCP-9', { ...box({ slots: 1 }), box_name: 'docket-9', box_state: 'created' });
  return { machine_id: 'wm_box' };
};

/** What makes a queued start wait; the same for a first start and for a restart. */
const QUEUED: Record<string, () => Record<string, unknown> | void> = {
  orca: () =>
    void sql()
      .prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key='RCP'")
      .run(),
  'not-ready': () => void status('RCP-2', 'planning'),
  'project-paused': () => void pause(),
  'project-hold': () => void held('project'),
  'epic-hold': () => void held('epic'),
  cap: () => box({ hourly_price_usd: 2, weekly_cap_usd: 1 }),
  resting: () => (health(1, STDERR), box()),
  broken: () => (health(3, 'Agent could not start'), box()),
  full,
  'runner-off': runnerOff,
  next: () => {},
  refused: () => refusedBox,
  'refused-full': () => ({ ...full(), ...refusedBox }),
  'refused-off': () => (runnerOff(), refusedBox),
  'refused-resting': () => (health(1, STDERR), { ...box(), ...refusedBox, reason: STDERR }),
};
const STATES: Record<string, () => unknown> = {
  starting: () => fresh(),
  'starting-off': () => (runnerOff(), fresh()),
  restarting: () => (earlier(), fresh({ restarts: 1 })),
  retrying: () => {
    earlier(notSignedIn);
    fresh({ restarts: 1 });
  },
  waking: () => worker({ state: 'starting' }),
  'waking-again': () => (earlier(), worker({ state: 'starting', restarts: 1 })),
  'waking-off': () => (runnerOff(), worker({ state: 'starting' })),
  working: () => (held('epic'), worker()),
  'working-new': () => worker({ last_write_at: null }),
  waiting: () => worker({ state: 'waiting', reason: STDERR }),
  parked: () => parked(),
  'parked-silent': () => parked({}, { parked_reason: null }),
  'parked-stopped': () => parked({ reason: 'Stopped by owner' }),
  'parked-ready': () => (parked(), over()),
  'parked-off': () => (parked(), over(), runnerOff()),
  'parked-project-hold': () => (parked(), over(), held('project')),
  'parked-epic-hold': () => (parked(), over(), held('epic')),
  'parked-paused': () => (parked(), over(), pause()),
  'wake-failed': () => (parked({ reason: COMMAND }), over()),
  'wake-failed-off': () => (parked({ reason: STDERR }), over(), runnerOff()),
  'wake-retry': () => (parked({ reason: 'Wake retry pending' }), over()),
  'wake-retry-paused': () => (parked({ reason: 'Wake retry pending' }), pause()),
  'wake-retry-off': () => (parked({ reason: 'Wake retry pending' }), over(), runnerOff()),
  'stalled-told': () => (worker(silent()), stall(true)),
  'stalled-untold': () => (worker(silent()), stall(false)),
  'stalled-new': () => (worker({ ...silent(), last_write_at: null }), stall(false)),
  'stalled-turn': () => {
    worker({
      state: 'stalled',
      reason: 'Turn ended again without finish or park',
      turn_state: 'idle',
      last_write_at: before(4),
    });
    stall(true);
  },
  ending: () => worker({ state: 'ending' }),
  finished: () => ended('ended', 'Run finished', { state: 'finished' }),
  failed: () => ended('failed', 'Run failed', why),
  'failed-silent': () => ended('failed', 'Run failed', { state: 'failed' }),
  'failed-gone': () => worker(failedThenGone(), why),
  'failed-gone-silent': () => worker(failedThenGone(), { state: 'failed' }),
  interrupted: () =>
    ended('failed', 'Run interrupted', { state: 'interrupted', end_reason: 'owner_released' }),
  'interrupted-released': () => ended('failed', 'Run interrupted', closed),
  withdrawn: () =>
    fresh({
      state: 'ended',
      end_outcome: 'ended',
      reason: 'Ticket no longer Ready to start',
      end_reason: 'Ticket no longer Ready to start',
    }),
  'start-failed': () => fresh(notSignedIn),
  'start-refused': () => {
    status('RCP-2', 'ready');
    health(1, STDERR);
    sql().prepare("UPDATE worker_machines SET state = 'not_working'").run();
    sql().prepare(`UPDATE worker_settings SET role_agents_json = '{"implementer":"codex"}'`).run();
    const failed = { state: 'ended', end_outcome: 'failed', end_reason: STDERR };
    fresh({ ...box(), ...refusedBox, ...failed });
  },
  'retry-queued': () => {
    status('RCP-2', 'ready');
    earlier({ ...notSignedIn, end_reason: STDERR });
    fresh({ state: 'queued', restarts: 1, ...refusedBox, reason: STDERR });
  },
  'start-failed-told': () => threeFailed(true),
  'start-failed-untold': () => threeFailed(false),
  'ended-unsaid': () => worker({ ...gone(10), state: 'ended' }, { state: 'finished' }),
  lost: () => worker(gone(10), closed),
  'lost-old': () =>
    worker({ ...gone(3 * 1440, 2, 'unreachable'), created_at: before(4400) }, closed),
  'lost-box': () => fresh({ ...box(), ...gone(10, 40), created_at: before(60) }),
  'lost-told': () => exhausted(true),
  'lost-untold': () => exhausted(false),
  'lost-branch-told': () => branchless(true),
  'lost-branch-untold': () => branchless(false),
  'lost-started': () => (earlier(), flagged(false, 'worker_lost_not_ready')),
};
const ASKED: Record<string, () => unknown> = {
  'asked-queued': () => askedQueued(),
  'asked-full': () => askedQueued(full()),
  'asked-off': () => (runnerOff(), askedQueued()),
  'asked-held': () => (held('epic'), askedQueued()),
  'asked-project-hold': () => (held('project'), askedQueued()),
  'asked-paused': () => (pause(), askedQueued()),
  'asked-cap': () => askedQueued(box({ hourly_price_usd: 2, weekly_cap_usd: 1 })),
  'asked-refused': () => askedQueued(refusedBox),
  'asked-waiting': () => asked({ state: 'waiting', reason: STDERR }),
  'asked-ending': () => asked({ state: 'ending' }),
  'asked-wake-failed': () => asked({ state: 'parked', reason: STDERR }, { lead: PARKED() }),
  'asked-starting': () => asked({ state: 'starting' }, notOpened),
  'asked-waking': () => asked({ state: 'starting' }),
  'asked-working': () => asked(),
  'asked-parked': () => asked({ state: 'parked', reason: 'Run parked' }, { lead: PARKED() }),
  'asked-ready': () => {
    asked({ state: 'parked', reason: 'Run parked' }, { lead: PARKED() });
    over();
    runnerOff();
  },
  'asked-stalled-told': () => (asked(silent()), stall(true)),
  'asked-stalled-untold': () => (asked(silent()), stall(false)),
  'asked-epic-stalled': () => (asked(silent(), onEpic), stall(true, 'RCP-1')),
  'asked-lost-early': () => (asked(gone(10), notOpened), childEnded(true)),
  'asked-lost-told': () => (asked(goneAfter('released')), childEnded(true)),
  'asked-lost-untold': () => (asked(goneAfter('Runner restarted')), childEnded(false)),
  'asked-epic-lost': () => (asked(gone(10), onEpic), childEnded(true, 'RCP-1')),
  'asked-failed': () => (
    asked({ ...notSignedIn, end_reason: STDERR }, notOpened),
    childEnded(true)
  ),
  'asked-gone': () => asked(failedThenGone('Run failed'), { lead: why }),
  'asked-gone-silent': () => asked(failedThenGone('Run failed'), { lead: { state: 'failed' } }),
  'asked-withdrawn': () =>
    asked({ state: 'ended', end_reason: 'released', reason: 'Run ended: released' }, notOpened),
  'asked-closed': () =>
    asked({ state: 'ended', end_reason: 'finished', reason: 'Run ended: finished' }, notOpened),
  'asked-canceled': () =>
    asked({ state: 'ended', end_reason: 'canceled', reason: 'Run ended: canceled' }, notOpened),
  'asked-finished': () =>
    asked({ state: 'ended', end_outcome: 'ended', end_reason: 'Run finished' }),
};
const MESSAGES: Record<string, () => void> = {
  'owner-queued': () => message('msg_1', 'dp_2', 'owner', 'queued'),
  'owner-delivered': () => message('msg_1', 'dp_2', 'owner', 'delivered'),
  'owner-then-docket': () => {
    message('msg_1', 'dp_2', 'owner', 'queued', before(3));
    message('msg_2', 'dp_2', 'docket', 'queued', before(2));
  },
  'owner-then-delivered': () => {
    message('msg_1', 'dp_2', 'owner', 'queued', before(3));
    message('msg_2', 'dp_2', 'docket', 'delivered', before(2));
  },
  'earlier-worker': () => (earlier(), message('msg_1', 'dp_1', 'owner', 'queued', before(12))),
  'earlier-then-new': () => {
    earlier();
    message('msg_1', 'dp_1', 'owner', 'queued', before(12));
    message('msg_2', 'dp_2', 'owner', 'delivered', before(2));
  },
  producer: () => message('msg_1', 'dp_2', 'producer', 'queued'),
  'too-late': () => {
    sql().prepare("UPDATE dispatches SET state='ended', end_outcome='ended' WHERE id='dp_2'").run();
    message('msg_1', 'dp_2', 'owner', 'queued');
  },
};
/** Every place where the ticket shows up: its row, its epic's line and Waiting to start. */
async function says(id = 'RCP-2') {
  const page = await words();
  const body = await workers();
  const clock = s.clock.now().getTime();
  const off = body.runner.state === 'off';
  const view = page.viewOf(body);
  const group = view.groups.find((g) => g.group.epic_id === 'RCP-1')!;
  const row = group.rows.find((r) => r.item_id === id);
  const wait = view.waiting.find((w) => w.item_id === id);
  const plain = (text: string) => text.replace(/[A-Z][a-z]{2} \d{1,2} \d\d:\d\d/g, '{time}');
  const place = {
    state: row
      ? [page.stateOf(row, clock, off).text, page.notesOf(row).quote].filter(Boolean).join(' / ')
      : '—',
    signs: row ? page.signOf(row, clock).map(plain) : ['—'],
    summary: page.groupSummary(group),
    wait: wait && page.waitText(wait, off),
  };
  // One ticket says one thing about who acts.
  const all = [place.state, ...place.signs, place.summary, place.wait].join(' | ');
  expect(
    /needs you/.test(all) && /Its producer was told|waits for its producer/.test(all),
    all,
  ).toBe(false);
  // Docket's own words are never a raw text, and what they leave out is behind Details.
  expect(all.replace(/“[^”]*”/g, '')).not.toMatch(DIRTY);
  if (row) expect(!!page.notesOf(row).detail, all).toBe(/Details/.test(place.state + place.signs));
  return place;
}
/** What no sentence of Docket has: an ISO time, an ID or other word with an underscore, evidence. */
const DIRTY = /\d{4}-\d\d-\d\dT|\w_\w|reported at|\bgrace\b|\bevidence\b/i;
/** Reads the ticket again in 10 minutes, a day later and after Monday 00:00 UTC. */
async function laterReads(id: string, item: string) {
  const steady = ({ signs, ...place }: Awaited<ReturnType<typeof says>>) =>
    JSON.stringify([place, signs])
      .replace(/\((just now|[^()]* ago)\)/g, '(… ago)')
      .replace(/silent \d[^"]*/, 'silent …');
  const first = steady(await says(item));
  const monday = Date.parse('2026-11-16T00:00:01Z');
  for (const [step, wait] of [10 * 60_000, 86_400_000, null].entries()) {
    s.clock.advance(wait ?? monday - s.clock.now().getTime());
    sql().prepare('UPDATE chat_runners SET last_seen_at = ?').run(now());
    const place = await says(item);
    const change = CHANGES.get(id);
    if (!change || step < change.from) expect(steady(place), `step ${step}`).toBe(first);
    else
      expect([place.state, place.wait].filter((text) => text && text !== '—').join(' / ')).toBe(
        change.then === 'gone' ? '' : change.then,
      );
  }
}
/** The runner reports twice more through its route: still running, then with an ended turn. */
async function reports() {
  const token = 'a'.repeat(64);
  sql()
    .prepare(
      "UPDATE dispatches SET runner_id='runner', lease_token_hash=?, lease_until=? WHERE state NOT IN ('queued','ended','lost')",
    )
    .run(createHash('sha256').update(token).digest('hex'), before(-10));
  const open = sql()
    .prepare("SELECT id, turn_state FROM dispatches WHERE state NOT IN ('queued','ended','lost')")
    .all() as { id: string; turn_state: string | null }[];
  for (const ended of [false, true]) {
    s.clock.advance(20_000);
    const response = await s.request('/agent/workers/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-docket-host-capability': CAPABILITY },
      body: JSON.stringify({
        idempotency_key: `report-${ended}`,
        runner_id: 'runner',
        machines: [],
        workers: open.map(({ id, turn_state }) => ({
          dispatch_id: id,
          lease_token: token,
          process_state: 'alive',
          turn_state: ended ? 'idle' : (turn_state ?? 'running'),
          // The write that its last turn made; a silent worker has none.
          ...(turn_state === 'idle' ? { last_write_at: now() } : {}),
        })),
      }),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(text.match(/"accepted":true/g)).toHaveLength(open.length + 1);
  }
}
/** What later reports may not change: all but a new last sign, and Docket's prompt to go on. */
const lasting = ({ signs, ...rest }: Awaited<ReturnType<typeof says>>) => ({
  ...rest,
  signs: signs.slice(/ago|just now/.test(signs[0]!) ? 1 : 0).filter((l) => !/^Docket’s/.test(l)),
});

it('DKT-452 makes every case of the state tables', () => {
  expect(tables.map((row) => row.id).sort()).toEqual(
    [QUEUED, STATES, ASKED, MESSAGES].flatMap((cases) => Object.keys(cases)).sort(),
  );
});
it.each(tables)('DKT-452 table: $id', async ({ id, first, second, elsewhere }) => {
  ticket('RCP-2', 'Print a shopping list', id in QUEUED ? 'ready' : 'progress');
  sql().prepare("INSERT INTO chat_runners VALUES ('r','1','[]',?,?,?)").run(now(), now(), now());
  sql()
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(now(), now());
  run('run_epic', 'RCP-1', { client: 'docket-chats' });
  if (id in QUEUED) {
    const held = id === 'epic-hold' ? ' · new starts held' : '';
    fresh({ state: 'queued', reason: 'Ready, free slot', ...QUEUED[id]!() });
    const none = { state: '—', signs: ['—'], summary: `No workers now${held}` };
    expect(await says()).toEqual({ ...none, wait: first });
    sql().prepare("UPDATE dispatches SET restarts = 1 WHERE id = 'dp_2'").run();
    earlier();
    expect(await says()).toEqual({
      state: second,
      signs: ['Its process exited at {time}, then no sign of life for 2 min'],
      summary: `1 worker: 1 waiting to start${held}`,
      wait: undefined,
    });
    await laterReads(id, 'RCP-2');
  } else if (id in MESSAGES) {
    worker();
    MESSAGES[id]!();
    expect((await says()).signs.slice(1).join(' / ')).toBe(first);
    await laterReads(id, 'RCP-2');
  } else {
    (STATES[id] ?? ASKED[id])!();
    const item = id.startsWith('asked-epic') ? 'RCP-1' : 'RCP-2';
    const place = await says(item);
    const { state, signs, summary, wait } = place;
    expect([state, signs.join(' / '), [summary, wait].filter(Boolean).join(' / ')]).toEqual([
      first,
      second,
      elsewhere,
    ]);
    await reports();
    expect(lasting(await says(item))).toEqual(lasting(place));
    await laterReads(id, item);
  }
});

/** Every text in a file, or in one function of it, that could become a reason, with its blanks filled. */
function texts(file: string, blank: string, within?: string): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node, on: boolean) => {
    const here = on || (ts.isFunctionDeclaration(node) && node.name?.text === within);
    if (here && ts.isStringLiteralLike(node)) out.push(node.text);
    if (here && ts.isTemplateExpression(node))
      out.push(node.head.text + node.templateSpans.map((s) => blank + s.literal.text).join(''));
    ts.forEachChild(node, (child) => visit(child, here));
  };
  const code = readFileSync(at(file), 'utf8');
  visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true), !within);
  return out.filter((text) => /\S \S/.test(text) && text.length < 400 && !/[\n\0]/.test(text));
}
const RUNNER = (readdirSync(at('tools/docket-chats/lib'), { recursive: true }) as string[])
  .filter((file) => /\.[mc]js$/.test(file))
  .map((file) => `tools/docket-chats/lib/${file.replaceAll('\\', '/')}`);
const SERVER = ['dispatcher', 'dispatches', 'worker-supervision', 'run-children'].map(
  (file) => `server/src/domain/${file}.ts`,
);

it('DKT-452 shows no text of the runner or the supervisor raw, in any place', async () => {
  const page = await words();
  const time = now();
  const gone = `exited reported at ${time}; grace after latest evidence ${time}`;
  const base = {
    item_id: 'RCP-2',
    role: 'implementer',
    dispatch_id: 'd',
    run_id: 'r',
    restarts: 0,
  };
  const row = {
    ...base,
    last_output_at: null,
    last_write_at: null,
    ended_at: time,
    agent: 'codex',
  };
  const raws = [...SERVER, ...RUNNER].flatMap((file) =>
    [time, 'dp_01KB'].flatMap((blank) => texts(file, blank)),
  );
  expect(raws.length).toBeGreaterThan(500);
  for (const raw of raws.flatMap((text) => [text, `${text}; ${gone}`])) {
    const told = { reason: raw, failure: raw };
    const rows = [
      { ...row, ...told, state: 'ended', end_outcome: 'failed' },
      { ...row, ...told, state: 'ended', end_outcome: 'failed', run_id: null },
      { ...row, ...told, state: 'parked', wake_failed: true },
      { ...row, ...told, state: 'waiting' },
      { ...row, ...told, state: 'lost' },
    ];
    const again = {
      ...row,
      reason: `Queued; last start failed: ${raw}`,
      failure: raw,
      run_id: null,
    };
    const wait = { reason: `Fake is not working: ${raw}`, failure: raw };
    const machine = {
      id: 'm',
      kind: 'box',
      config: {},
      facts: {},
      hourly_price_usd: null,
      weekly_cap_usd: null,
      health: { message: raw },
    };
    const shown = [...rows, { ...again, state: 'queued', restarts: 1, before: rows[0] }].flatMap(
      (r) => [page.stateOf(r, 0, false).text, ...page.signOf(r, 0)],
    );
    shown.push(page.waitText(wait, false));
    const data = { runner: { state: 'working' }, weekly_provider_costs: [] };
    shown.push(page.machineOf(machine, data, 0).facts);
    expect(shown.join(' | '), raw).not.toMatch(DIRTY);
  }
  for (const reason of texts(SERVER[0]!, 'This PC', 'planDispatch'))
    expect(page.waitText({ reason }, false)).not.toMatch(DIRTY);
  // What tells the owner how to repair it is shown, not put away.
  const advice = RUNNER.filter((file) =>
    /(workers.(machines|ssh|dispatch-loop)|worktree)\.mjs$/.test(file),
  )
    .flatMap((file) => texts(file, 'RCP'))
    .filter((text) =>
      /[.,] (Set|Check|Fix|Push|Restore|Resolve|Retry|Update|Reinstall|then) /.test(text),
    );
  expect(advice.length).toBeGreaterThan(20);
  expect(advice.filter((text) => page.say(text).detail)).toEqual([]);
});

it('DKT-452 names the projects that Docket starts workers for, and when a limit ends', async () => {
  insertProject(s.runtime.db, 'DOC');
  run('run_epic', 'RCP-1');
  ticket('RCP-2', 'Print a shopping list', 'ready');
  const all = async () =>
    (await (await s.request('/api/workers')).json()) as Record<string, unknown>;
  expect((await all()).docket_projects).toEqual(['RCP']);
  sql().prepare("UPDATE worker_settings SET started_by='orca'").run();
  expect((await all()).docket_projects).toEqual([]);
  sql().prepare("UPDATE worker_settings SET started_by='docket'").run();
  const reset = before(-30);
  sql()
    .prepare(
      "INSERT INTO capacity_facts (id,kind,key,value_json,reset_at,observed_at) VALUES ('cf_1','github','core','{\"remaining\":10}',?,?)",
    )
    .run(reset, now());
  expect((await workers()).waiting[0]).toMatchObject({ item_id: 'RCP-2', until: reset });
});
