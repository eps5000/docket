/** DKT-452: what GET /api/workers adds for the Workers section, and what it must survive. */
import { readFileSync } from 'node:fs';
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
    delete row.owner_message;
    delete row.producer_told;
    delete row.wake_failed;
    delete row.ended_at;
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

/**
 * The state tables of docs/decisions/DKT-452.md, run from the database to the words: each case
 * makes its state, GET /api/workers answers, and the page's own model words the answer.
 */
type Words = {
  viewOf(data: object): { groups: { group: object; rows: { item_id: string }[] }[] };
  stateOf(row: object, now: number, runnerOff: boolean): { text: string };
  signOf(row: object, now: number): string[];
  waitText(wait: object, runnerOff: boolean): string;
};
const at = (file: string) => new URL(`../../../${file}`, import.meta.url);
const tables = readFileSync(at('docs/decisions/DKT-452.md'), 'utf8')
  .split(/\r?\n/)
  .filter((line) => /^\| [a-z][a-z-]* +\|/.test(line))
  .map((line) => line.split('|').map((cell) => cell.trim()))
  .map(([, id, , first, second]) => ({ id: id!, first: first!, second: second! }));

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
function event(type: string, data: object, when = now()) {
  return Number(
    sql()
      .prepare(
        "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?,'system','RCP','RCP-2',?,'x',?,'mut_x')",
      )
      .run(when, type, JSON.stringify(data)).lastInsertRowid,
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
const parked = (fields: Record<string, unknown> = {}, lead: Record<string, unknown> = {}) =>
  worker(
    { state: 'parked', reason: 'Run parked', ...fields },
    {
      state: 'parked',
      parked_reason: 'Waiting for RCP-3 to merge',
      parked_at: before(5),
      ...lead,
    },
  );
const over = () => event('run.resume_ready', { run_id: 'run_2', dispatch_id: 'dp_2' });
const earlier = (fields: Record<string, unknown> = {}) =>
  dispatch('dp_1', 'RCP-2', { created_at: before(60), run_id: null, ...gone(10), ...fields });
const fresh = (fields: Record<string, unknown> = {}) =>
  dispatch('dp_2', 'RCP-2', { state: 'starting', created_at: before(1), ...fields });
const silent = { state: 'stalled', reason: 'No output or Docket write for 30 minutes' };
const exhausted = () => {
  earlier({ restarts: 2 });
  return event('run.wait_flagged', { kind: 'worker_restart_exhausted', dispatch_id: 'dp_1' });
};

/** What makes a queued start wait; the same for a first start and for a restart. */
const QUEUED: Record<string, () => Record<string, unknown> | void> = {
  orca: () =>
    void sql()
      .prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key='RCP'")
      .run(),
  'not-ready': () => void status('RCP-2', 'planning'),
  'project-hold': () => void held('project'),
  'epic-hold': () => void held('epic'),
  cap: () => box({ hourly_price_usd: 2, weekly_cap_usd: 1 }),
  refused: () => ({ ...box(), box_failures: 1, reason: 'No capacity' }),
  resting: () => (health(1, 'Quota refused'), box()),
  broken: () => (health(3, 'Sign-in expired'), box()),
  full: () => {
    ticket('RCP-9', 'Other');
    dispatch('dp_9', 'RCP-9', { ...box({ slots: 1 }), box_name: 'docket-9', box_state: 'created' });
    return { machine_id: 'wm_box' };
  },
  'runner-off': () => void sql().prepare('DELETE FROM chat_runners').run(),
  next: () => {},
};
const STATES: Record<string, () => unknown> = {
  starting: () => fresh(),
  restarting: () => (earlier(), fresh({ restarts: 1 })),
  retrying: () => {
    earlier({ state: 'ended', end_outcome: 'failed', end_reason: 'Codex is not signed in' });
    fresh({ restarts: 1 });
  },
  waking: () => worker({ state: 'starting' }),
  working: () => (held('project'), worker()),
  waiting: () => worker({ state: 'waiting', reason: 'Waiting for its producer' }),
  parked: () => parked(),
  'parked-silent': () => parked({}, { parked_reason: null }),
  'parked-ready': () => (parked(), over()),
  'parked-project-hold': () => (parked(), over(), held('project')),
  'parked-epic-hold': () => (parked(), over(), held('epic')),
  'parked-paused': () => {
    parked();
    over();
    sql()
      .prepare(
        "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,pauses_project,created_at,updated_at) VALUES ('dec_1','RCP','project','Pause','Pause','owner','owner',1,?,?)",
      )
      .run(now(), now());
  },
  'wake-failed': () => (parked({ reason: 'Codex is not signed in' }), over()),
  'wake-retry': () => (parked({ reason: 'Wake retry pending' }), over()),
  'stalled-told': () => {
    worker({ ...silent, last_write_at: before(34) });
    wake(
      event('worker.updated', { dispatch: { id: 'dp_2' } }, before(4)),
      'worker.updated',
      before(4),
    );
  },
  'stalled-untold': () => {
    // Its producer was told of an earlier stall, not of this one.
    worker({ ...silent, last_write_at: before(34) });
    wake(
      event('worker.updated', { dispatch: { id: 'dp_2' } }, before(90)),
      'worker.updated',
      before(90),
    );
  },
  'stalled-turn': () =>
    worker({ state: 'stalled', reason: 'Turn ended again without finish or park' }),
  ending: () => worker({ state: 'ending' }),
  finished: () => worker({ state: 'ended', end_outcome: 'ended', end_reason: 'Run finished' }),
  failed: () => worker({ state: 'ended', end_outcome: 'failed', end_reason: 'Run interrupted' }),
  withdrawn: () =>
    fresh({
      state: 'ended',
      end_outcome: 'ended',
      reason: 'Ticket no longer Ready to start',
      end_reason: 'Ticket no longer Ready to start',
    }),
  'start-failed': () =>
    fresh({ state: 'ended', end_outcome: 'failed', end_reason: 'Codex is not signed in' }),
  'ended-unsaid': () => worker({ ...gone(10), state: 'ended' }),
  lost: () => worker(gone(10)),
  'lost-old': () => worker({ ...gone(3 * 1440, 2, 'unreachable'), created_at: before(4400) }),
  'lost-box': () => fresh({ ...box(), ...gone(10, 40), created_at: before(60) }),
  'lost-told': () => wake(exhausted(), 'run.wait_flagged'),
  'lost-untold': () => exhausted(),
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
/** The ticket's State, its Last sign of life, and its line in Waiting to start. */
async function says(id = 'RCP-2') {
  const path = at('web/src/routes/agents/workersModel.ts').href;
  const words = (await import(path)) as Words;
  const body = await workers();
  const clock = s.clock.now().getTime();
  const off = body.runner.state === 'off';
  const group = words.viewOf(body).groups.find((g) => g.rows.some((row) => row.item_id === id));
  const row = group?.rows.find((r) => r.item_id === id);
  const wait = body.waiting.find((w) => w.item_id === id);
  const plain = (text: string) => text.replace(/[A-Z][a-z]{2} \d{1,2} \d\d:\d\d/g, '{time}');
  return {
    state: row && words.stateOf(row, clock, off).text,
    signs: row && words.signOf(row, clock).map(plain),
    wait: wait && words.waitText(wait, off),
  };
}

it('DKT-452 makes every case of the state tables', () => {
  expect(tables.map((row) => row.id).sort()).toEqual(
    [QUEUED, STATES, MESSAGES].flatMap((cases) => Object.keys(cases)).sort(),
  );
});
it.each(tables)('DKT-452 table: $id', async ({ id, first, second }) => {
  ticket('RCP-2', 'Print a shopping list', id in QUEUED ? 'ready' : 'progress');
  sql().prepare("INSERT INTO chat_runners VALUES ('r','1','[]',?,?,?)").run(now(), now(), now());
  sql()
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(now(), now());
  if (id in QUEUED) {
    run('run_epic', 'RCP-1', { client: 'docket-chats' });
    const fields = { state: 'queued', reason: 'Ready, free slot', ...QUEUED[id]!() };
    fresh(fields);
    expect(await says()).toEqual({ wait: first });
    sql().prepare("UPDATE dispatches SET restarts = 1 WHERE id = 'dp_2'").run();
    earlier();
    expect((await says()).state).toBe(second);
  } else if (id in STATES) {
    STATES[id]!();
    const { state, signs } = await says();
    expect([state, signs!.join(' / ')]).toEqual([first, second]);
  } else {
    worker();
    MESSAGES[id]!();
    expect((await says()).signs!.slice(1).join(' / ')).toBe(first);
  }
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
