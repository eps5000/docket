/** DKT-530: provider health, next-machine placement, fair waits and $0 refusals through the host API. */
import { boxName as instanceBoxName } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lostDispatches,
  NON_READY_LOSS_WAKE_SQL,
  planDispatch,
  runDispatcherPass,
  type DispatchState,
} from '../../src/domain/dispatcher.js';
import { BOX_PROVIDERS_SQL, OPEN_TRIAL_SQL } from '../../src/domain/provider-health.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { createRuntime } from '../../src/runtime.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
const MINUTE = 60_000;
type Health = { state: string; message: string | null; until: string | null };
type Workers = {
  machines: {
    id: string;
    state: string;
    used_slots?: number;
    version: number;
    health?: Health | null;
  }[];
  waiting: { item_id: string; reason: string }[];
  weekly_provider_costs: { provider: string; cost_usd: number }[];
};
let s: TestServer;
let requestNo = 0;
/** DKT-563: whether the runner says that it runs boxes. */
let runsBoxes: boolean;
let lastFailure = 0;
let leases: Map<string, { id: string; lease: string; provider?: string }>;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const id = (ticket: string | number) => `RCP-${ticket}`;
const boxName = (dispatch: string) => instanceBoxName(dispatch, s.runtime.secrets.instanceId());

function boxConfig(provider = 'fake') {
  return { provider, create: ['x'], reach: ['x'], list: ['x'], delete: ['x'] };
}
function machine(
  name: string,
  kind: 'local' | 'ssh' | 'box',
  sort: number,
  { provider = 'fake', slots = 10, cap = 100 } = {},
) {
  const config =
    kind === 'box'
      ? boxConfig(provider)
      : kind === 'ssh'
        ? { target: name, work_dir: '/work' }
        : {};
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd) VALUES (?,?,?,?,?,?,'ready',?,?)",
    )
    .run(
      `wm_${name}`,
      name,
      kind,
      JSON.stringify(config),
      slots,
      sort,
      kind === 'box' ? 0.25 : null,
      kind === 'box' ? cap : null,
    );
}
/** Without a local machine of its own, a pass would add This PC and start the work there. */
function noLocal() {
  machine('local', 'local', 99);
  sql().prepare("UPDATE worker_machines SET state='not_working' WHERE id='wm_local'").run();
}
function ticket(n: number) {
  insertItem(s.runtime.db, { id: id(n), status: 'ready' });
  sql().prepare("UPDATE items SET epic_id='RCP-1' WHERE id=?").run(id(n));
}
const status = (n: number, value: string) =>
  sql().prepare('UPDATE items SET status=? WHERE id=?').run(value, id(n));
function queue(...numbers: number[]) {
  for (const n of numbers) {
    ticket(n);
    pass();
    s.clock.advance(1_000);
  }
}
const runnerHeaders = () => ({
  'x-docket-host-capability': capability,
  ...(runsBoxes ? { 'x-docket-runner-boxes': 'yes' } : {}),
});
async function send(path: string, body: Record<string, unknown>, lease?: string) {
  const response = await s.request(path, {
    method: 'POST',
    headers: {
      ...runnerHeaders(),
      'content-type': 'application/json',
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
    },
    body: JSON.stringify({ idempotency_key: `health-${++requestNo}`, ...body }),
  });
  return { status: response.status, reply: (await response.json()) as Record<string, unknown> };
}
async function post(path: string, body: Record<string, unknown>, lease?: string) {
  const { status, reply } = await send(path, body, lease);
  expect(status, `${path} ${JSON.stringify(reply)}`).toBe(200);
  return reply;
}
/** A heartbeat without workers, from a runner that does or doesn't run boxes. */
async function beat(boxes: boolean) {
  runsBoxes = boxes;
  await post('/agent/workers/heartbeat', { runner_id: 'runner', machines: [], workers: [] });
}
async function offer() {
  const response = await s.request('/agent/dispatches/wait', {
    headers: runnerHeaders(),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    dispatch: { id: string; item_id: string; machine_id: string } | null;
    machine?: { id: string; kind: string; provider: string | null } | null;
  };
}
const next = async () => (await offer()).dispatch;
const workers = async () => (await (await s.request('/api/workers')).json()) as Workers;
const shownMachine = async (name = 'box') =>
  (await workers()).machines.find((m) => m.id === `wm_${name}`);
const health = async (name = 'box') => (await shownMachine(name))?.health;
const waiting = async (n: number) =>
  (await workers()).waiting.find((row) => row.item_id === id(n))?.reason;
const newest = (n: number) =>
  sql()
    .prepare(
      'SELECT id,state,machine_id,reason FROM dispatches WHERE item_id=? ORDER BY rowid DESC LIMIT 1',
    )
    .get(id(n)) as { id: string; state: string; machine_id: string; reason: string };

/** What a runner reports, in its real order: the box is deleted before its dispatch ends. */
const runner = {
  async claim(n: string) {
    const dispatch = newest(Number(n));
    const claim = (await post(`/agent/dispatches/${dispatch.id}/claim`, {
      runner_id: 'runner',
    })) as { lease_token: string; machine: { config: { provider?: string } } };
    leases.set(n, {
      id: dispatch.id,
      lease: claim.lease_token,
      provider: claim.machine.config.provider,
    });
  },
  async box(n: string, event: string, box_hours?: number) {
    const held = leases.get(n)!;
    if (!held.provider) return;
    await post('/agent/boxes/events', {
      dispatch_id: held.id,
      lease_token: held.lease,
      box_name: boxName(held.id),
      provider: held.provider,
      event,
      ...(box_hours === undefined ? {} : { box_hours }),
    });
  },
  async state(n: string, state: string) {
    const held = leases.get(n)!;
    await post(`/agent/dispatches/${held.id}/state`, { state }, held.lease);
  },
  async end(n: string, outcome: string, reason = `${outcome} on ${n}`) {
    const held = leases.get(n)!;
    await post(`/agent/dispatches/${held.id}/end`, { outcome, reason }, held.lease);
    if (outcome === 'failed') lastFailure = s.clock.now().getTime();
  },
  async refuse(n: string) {
    const held = leases.get(n)!;
    await runner.box(n, 'deleted', 0);
    await post(
      `/agent/dispatches/${held.id}/requeue`,
      { reason: `No capacity for ${n}` },
      held.lease,
    );
    lastFailure = s.clock.now().getTime();
  },
  async box_gone(n: string) {
    await runner.box(n, 'deleted', 0);
  },
  async create_fail(n: string) {
    await runner.box(n, 'deleted', 0);
    await runner.end(n, 'failed', `Create failed on ${n}`);
  },
  async setup_fail(n: string) {
    await runner.box(n, 'created');
    await runner.box(n, 'reachable');
    await runner.box(n, 'deleted', 0.1);
    await runner.end(n, 'failed', `Setup failed on ${n}`);
  },
  async work(n: string) {
    await runner.box(n, 'created');
    await runner.state(n, 'working');
  },
  /** A parked worker whose deleted box is made again, but whose credentials can't be restored. */
  async restore_fail(n: string) {
    await runner.state(n, 'parked');
    await runner.box(n, 'deleted', 0.1);
    await runner.state(n, 'starting');
    await runner.box(n, 'created');
    await runner.box(n, 'deleted', 0.1);
    await runner.end(n, 'failed', `Restore failed on ${n}`);
  },
  /** With a ticket, the heartbeat also renews the lease of its worker. */
  async heartbeat(n: string) {
    const held = leases.get(n);
    await post('/agent/workers/heartbeat', {
      runner_id: 'runner',
      machines: [{ id: 'wm_box', state: 'ready', facts: { load: 0.1 } }],
      workers: held
        ? [
            {
              dispatch_id: held.id,
              lease_token: held.lease,
              process_state: 'alive',
              turn_state: 'running',
            },
          ]
        : [],
    });
  },
  async edit(_?: string, config: object = boxConfig()) {
    const response = await s.request('/api/worker-machines/wm_box', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'box',
        kind: 'box',
        config,
        slots: 10,
        sort: 0,
        hourly_price_usd: 0.25,
        weekly_cap_usd: 100,
        expected_version: (await shownMachine())!.version,
        idempotency_key: `edit-${++requestNo}`,
      }),
    });
    expect(response.status).toBe(200);
  },
};

/**
 * `verb:ticket[:value]`, then the dispatcher runs. `after:minutes` since the last failure only
 * moves the clock: a runner asks every second, so its wait comes before the next timed pass.
 */
async function step(...specs: string[]) {
  for (const spec of specs) {
    const [verb, a = '', b = ''] = spec.split(':');
    if (verb === 'after') {
      s.clock.current = new Date(lastFailure + Number(a) * MINUTE);
      continue;
    }
    if (verb !== 'pass') {
      await (runner[verb as keyof typeof runner] as (n: string, value: string) => Promise<void>)(
        a,
        b || (undefined as unknown as string),
      );
      s.clock.advance(1_000);
    }
    pass();
  }
}

/** A refused dispatch stays queued; a failed one's ticket is queued again by the next pass. */
const queuedAgain = (how: string) => (how === 'refuse' ? [] : ['pass']);

beforeEach(async () => {
  s = createTestServer({
    env: {
      DOCKET_HOST_RECEIPT_KEY: capability,
      DOCKET_RUN_ADMISSION: '20',
      DOCKET_EPIC_RUN_CAP: '20',
    },
  });
  // A Monday, so a long sequence stays inside one budget week.
  s.clock.current = new Date('2026-12-14T01:00:00.000Z');
  leases = new Map();
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress' });
  sql().prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    )
    .run(now(), now(), now());
  sql()
    .prepare(
      "UPDATE worker_settings SET started_by='docket', total_workers=20, role_agents_json=? WHERE project_key='RCP'",
    )
    .run(JSON.stringify({ implementer: 'codex' }));
  await beat(true);
});
afterEach(async () => s.cleanup());

const stopped = ['claim:2', 'claim:3', 'claim:4', 'create_fail:2', 'refuse:3', 'setup_fail:4'];
const setup4 = 'not_working: Setup failed on 4';
/**
 * Tickets 2 to 7 wait in that order for one box machine. `shows` is the provider's
 * health and message; `next` is the ticket a runner gets. Every row also runs with a
 * second machine of the same provider, where only the second try changes machines.
 */
const sequences: { name: string; steps: string[]; shows: string; next: number | null }[] = [
  { name: 'nothing happened', steps: [], shows: 'working', next: 2 },
  {
    name: 'one failed create pauses the provider',
    steps: ['claim:2', 'create_fail:2'],
    shows: 'paused: Create failed on 2',
    next: null,
  },
  {
    name: 'just before ten minutes after a refusal',
    steps: ['claim:2', 'refuse:2', 'after:9.99'],
    shows: 'paused: No capacity for 2',
    next: null,
  },
  {
    name: 'ten minutes after a refusal, the refused one keeps its place',
    steps: ['claim:2', 'refuse:2', 'after:10'],
    shows: 'working',
    next: 2,
  },
  {
    name: 'ten minutes after a failed start, the new try queues behind the others',
    steps: ['claim:2', 'setup_fail:2', 'after:10'],
    shows: 'working',
    next: 3,
  },
  {
    name: 'another worker working does not end the pause after a refusal',
    steps: ['claim:2', 'claim:3', 'refuse:2', 'work:3'],
    shows: 'paused: No capacity for 2',
    next: null,
  },
  {
    name: 'two failures, a success and a failure are one in a row',
    steps: [
      ...['claim:2', 'claim:3', 'claim:4', 'claim:5'],
      ...['create_fail:2', 'refuse:3', 'work:4', 'setup_fail:5', 'after:10'],
    ],
    shows: 'working',
    next: 3,
  },
  {
    name: 'a failed create, a refusal and a failed setup in a row stop it',
    steps: stopped,
    shows: setup4,
    next: null,
  },
  {
    name: 'a runner heartbeat does not clear it',
    steps: [...stopped, 'heartbeat'],
    shows: setup4,
    next: null,
  },
  {
    name: 'it outlasts the ten-minute pause',
    steps: [...stopped, 'after:10', 'heartbeat', 'after:14.99'],
    shows: setup4,
    next: null,
  },
  {
    name: 'after fifteen minutes the oldest waiting dispatch is the trial',
    steps: [...stopped, 'after:15'],
    shows: setup4,
    next: 3,
  },
  {
    name: 'nobody else starts while the trial runs',
    steps: [...stopped, 'after:15', 'claim:3'],
    shows: setup4,
    next: null,
  },
  {
    name: 'a trial whose box is already deleted blocks the others until it ends',
    steps: [...stopped, 'after:15', 'claim:3', 'box_gone:3'],
    shows: setup4,
    next: null,
  },
  ...['ending', 'waiting', 'stalled'].map((state) => ({
    name: `a trial that is ${state} before it worked still blocks the others`,
    steps: [...stopped, 'after:15', 'claim:3', `state:3:${state}`],
    shows: setup4,
    next: null,
  })),
  {
    name: 'a trial that ended after ending lets the next one try',
    steps: [...stopped, 'after:15', 'claim:3', 'state:3:ending', 'end:3:interrupted'],
    shows: setup4,
    next: 5,
  },
  {
    name: 'a silent trial blocks the others until its lease ends',
    steps: [...stopped, 'after:15', 'claim:3', 'after:24.99'],
    shows: setup4,
    next: null,
  },
  {
    name: 'a trial whose runner never comes back lets the next one try',
    steps: [...stopped, 'after:15', 'claim:3', 'after:25'],
    shows: setup4,
    next: 5,
  },
  {
    name: 'a trial whose runner still reports blocks the others',
    steps: [...stopped, 'after:15', 'claim:3', 'after:24', 'heartbeat:3', 'after:33'],
    shows: setup4,
    next: null,
  },
  {
    name: 'a failed trial restarts the fifteen minutes',
    steps: [...stopped, 'after:15', 'claim:3', 'refuse:3', 'after:14.99'],
    shows: 'not_working: No capacity for 3',
    next: null,
  },
  {
    name: 'the next trial comes fifteen minutes after the failed one',
    steps: [...stopped, 'after:15', 'claim:3', 'refuse:3', 'after:15'],
    shows: 'not_working: No capacity for 3',
    next: 3,
  },
  {
    name: 'a trial that worked clears it',
    steps: [...stopped, 'after:15', 'claim:3', 'work:3'],
    shows: 'working',
    next: 5,
  },
  {
    name: 'an interrupted trial lets the next one try',
    steps: [...stopped, 'after:15', 'claim:3', 'end:3:interrupted'],
    shows: setup4,
    next: 5,
  },
  {
    name: 'a trial that parked before it worked lets the next one try',
    steps: [...stopped, 'after:15', 'claim:3', 'state:3:parked'],
    shows: setup4,
    next: 5,
  },
  {
    name: 'an owner edit clears it at once',
    steps: [...stopped, 'edit'],
    shows: 'working',
    next: 3,
  },
  {
    name: 'an owner edit resets the count',
    steps: ['claim:2', 'claim:3', 'claim:4', 'refuse:2', 'refuse:3', 'edit', 'refuse:4'],
    shows: 'paused: No capacity for 4',
    next: null,
  },
  {
    name: 'an earlier start that works clears it, but the ten-minute pause stays',
    steps: ['claim:5', ...stopped, 'work:5'],
    shows: 'paused: Setup failed on 4',
    next: null,
  },
  {
    name: 'an earlier start that fails later restarts the fifteen minutes',
    steps: ['claim:5', ...stopped, 'after:8', 'setup_fail:5', 'after:14.99'],
    shows: 'not_working: Setup failed on 5',
    next: null,
  },
  {
    name: 'an earlier start still open does not keep the trial back',
    steps: ['claim:5', ...stopped, 'after:15'],
    shows: setup4,
    next: 3,
  },
  {
    name: 'a failed credential restore counts',
    steps: [
      ...['claim:2', 'claim:3', 'claim:4', 'work:4'],
      ...['refuse:2', 'refuse:3', 'restore_fail:4'],
    ],
    shows: 'not_working: Restore failed on 4',
    next: null,
  },
  {
    name: 'a failure after the worker worked does not count',
    steps: [
      ...['claim:2', 'claim:3', 'claim:4', 'claim:5', 'work:5'],
      ...['refuse:2', 'refuse:3', 'end:5:failed'],
    ],
    shows: 'paused: No capacity for 3',
    next: null,
  },
  {
    name: 'a worker taking its next turn does not reset the count',
    steps: [
      ...['claim:5', 'work:5', 'state:5:waiting', 'claim:2', 'claim:3', 'claim:4'],
      ...['refuse:2', 'refuse:3', 'state:5:working', 'refuse:4'],
    ],
    shows: 'not_working: No capacity for 4',
    next: null,
  },
  {
    name: 'an ended or interrupted start neither counts nor resets',
    steps: [
      ...['claim:2', 'claim:3', 'claim:4', 'claim:5', 'claim:6'],
      ...['refuse:2', 'refuse:3', 'end:4:interrupted', 'end:5:ended', 'refuse:6'],
    ],
    shows: 'not_working: No capacity for 6',
    next: null,
  },
];

describe('DKT-530 provider health', () => {
  it.each(
    sequences.flatMap((row) => [
      { ...row, twin: false },
      { ...row, name: `${row.name} (two machines)`, twin: true },
    ]),
  )('$name', async ({ steps, shows, next: who, twin }) => {
    noLocal();
    machine('box', 'box', 0);
    if (twin) machine('twin', 'box', 1);
    queue(2, 3, 4, 5, 6, 7);
    await step(...steps);
    const shown = await shownMachine();
    const { state, message } = shown!.health!;
    expect(message === null ? state : `${state}: ${message}`).toBe(shows);
    // The runner's own observation stays its own fact.
    expect(shown?.state).toBe('ready');
    for (const when of ['before a pass', 'after a pass', 'on the next poll']) {
      if (when === 'after a pass') pass();
      const given = await next();
      expect(given?.item_id ?? null, when).toBe(who === null ? null : id(who));
      if (!given) continue;
      const { failures } = sql()
        .prepare('SELECT box_failures AS failures FROM dispatches WHERE id=?')
        .get(given.id) as { failures: number };
      expect(given.machine_id, when).toBe(twin && failures === 1 ? 'wm_twin' : 'wm_box');
    }
    const restarted = createRuntime({
      dataDir: s.dataDir,
      clock: s.clock.now,
      env: { DOCKET_DRIFT_CHECK_INTERVAL: 'off' },
      log: () => {},
    });
    try {
      const view = restarted.services.workerMachines.workers({
        db: restarted.db,
        actor: OWNER_ACTOR,
        now: now(),
      }) as Workers;
      expect(view.machines.find((m) => m.id === 'wm_box')?.health).toEqual(shown?.health);
    } finally {
      await restarted.close();
    }
  });

  it('queues no ticket on a provider that is not working, then exactly one as the trial', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2, 3, 4);
    await step(...stopped);
    for (const n of [2, 3, 4]) status(n, 'done');
    ticket(5);
    s.clock.advance(1_000);
    ticket(6);
    pass();
    expect(newest(5)).toBeUndefined();
    expect(await waiting(5)).toBe('Fake is not working: Setup failed on 4');
    await step('after:15', 'pass');
    expect((await next())?.item_id).toBe('RCP-5');
    expect(newest(6)).toBeUndefined();
    expect(await waiting(6)).toBe('Fake is not working: Setup failed on 4');
    await step('claim:5');
    expect(newest(6)).toBeUndefined();
    await step('work:5');
    expect((await next())?.item_id).toBe('RCP-6');
  });

  it('a held dispatch does not keep the trial from another ticket', async () => {
    noLocal();
    machine('box', 'box', 0);
    insertItem(s.runtime.db, { id: 'RCP-20', status: 'progress' });
    sql().prepare("UPDATE items SET type='Epic' WHERE id='RCP-20'").run();
    queue(2, 3, 4, 5);
    await step(...stopped);
    for (const n of [2, 3, 4]) status(n, 'done');
    sql().prepare("UPDATE items SET epic_id='RCP-20' WHERE id='RCP-5'").run();
    sql()
      .prepare(
        "INSERT INTO worker_epic_holds (item_id,held,created_at,updated_at) VALUES ('RCP-20',1,?,?)",
      )
      .run(now(), now());
    ticket(6);
    await step('after:15', 'pass');
    expect((await next())?.item_id).toBe('RCP-6');
  });

  it('a dispatch of a paused project does not keep the trial from another project', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2, 3, 4, 5);
    await step(...stopped);
    for (const n of [2, 3, 4]) status(n, 'done');
    insertProject(s.runtime.db, 'ABC');
    insertItem(s.runtime.db, { id: 'ABC-1', project: 'ABC', status: 'ready' });
    sql()
      .prepare(
        `UPDATE worker_settings SET started_by='docket',role_agents_json='{"implementer":"codex"}'`,
      )
      .run();
    sql()
      .prepare(
        "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_pause','RCP','project','Pause','Wait','owner','owner','active',1,?,?)",
      )
      .run(now(), now());
    await step('after:15', 'pass');
    expect((await next())?.item_id).toBe('ABC-1');
  });

  it('counts failures per provider across its machines', async () => {
    noLocal();
    machine('box', 'box', 0, { slots: 4 });
    machine('twin', 'box', 1, { slots: 4 });
    machine('other', 'box', 2, { provider: 'other' });
    queue(2, 3, 4);
    sql().prepare("UPDATE dispatches SET machine_id='wm_twin' WHERE item_id='RCP-3'").run();
    await step('claim:2', 'claim:3', 'claim:4', 'setup_fail:2', 'setup_fail:3', 'setup_fail:4');
    expect((await health('twin'))?.state).toBe('not_working');
    expect((await health('box'))?.state).toBe('not_working');
    expect((await health('other'))?.state).toBe('working');
    expect(await health('local')).toBeUndefined();
  });
});

describe('DKT-530 fair waits', () => {
  it('passes over a dispatch waiting for a full provider and keeps the order of the rest', async () => {
    noLocal();
    machine('box', 'box', 0, { slots: 2 });
    machine('ssh', 'ssh', 1, { slots: 2 });
    queue(2, 3, 4, 5);
    // Tickets 2 and 3 wait for the box when it loses a slot; 4 and 5 fill the SSH machine.
    sql().prepare("UPDATE worker_machines SET slots=1 WHERE id='wm_box'").run();
    await step('claim:2');
    for (let poll = 0; poll < 3; poll++) expect((await next())?.item_id).toBe('RCP-4');
    expect(await waiting(3)).toBe('Waiting for a free slot');
    await step('claim:4');
    expect((await next())?.item_id).toBe('RCP-5');
    await step('work:2', 'box_gone:2', 'end:2:ended');
    expect((await next())?.item_id).toBe('RCP-3');
  });

  it('a refusal while Docket counts a free slot passes the turn to the next dispatch', async () => {
    noLocal();
    machine('box', 'box', 0, { slots: 2 });
    machine('ssh', 'ssh', 1, { slots: 1 });
    queue(2, 3, 4);
    expect([2, 3, 4].map((n) => newest(n).machine_id)).toEqual(['wm_box', 'wm_box', 'wm_ssh']);
    await step('claim:2', 'refuse:2');
    for (let poll = 0; poll < 3; poll++) expect((await next())?.item_id).toBe('RCP-4');
    expect(await waiting(2)).toBe('Waits for Fake: No capacity for 2');
    expect(await waiting(3)).toBe('Waits for Fake: No capacity for 2');
  });
});

describe('DKT-530 next free machine', () => {
  it.each(['refuse', 'create_fail', 'setup_fail'])(
    '%s is placed once more on the next free machine with its plain reason',
    async (how) => {
      noLocal();
      machine('box', 'box', 0);
      machine('other', 'box', 1, { provider: 'other' });
      queue(2);
      const reason = how === 'refuse' ? /^No capacity for 2$/ : /^(Create|Setup) failed on 2$/;
      await step('claim:2', `${how}:2`);
      expect(newest(2)).toMatchObject({ state: 'queued', machine_id: 'wm_other' });
      expect((await next())?.machine_id).toBe('wm_other');
      expect(newest(2).reason).toMatch(reason);
      // The second machine fails too: back to the queue, then the normal machine order.
      await step('claim:2', `${how}:2`);
      expect(await next()).toBeNull();
      expect(newest(2).reason).toMatch(reason);
      await step('after:10', 'pass');
      expect((await next())?.machine_id).toBe('wm_box');
    },
  );

  it.each(['refuse', 'setup_fail'])(
    '%s waits for the same machine after the pause when no other can take it',
    async (how) => {
      noLocal();
      machine('box', 'box', 0);
      machine('full', 'box', 1, { provider: 'other', slots: 1 });
      queue(2);
      ticket(9);
      status(9, 'done');
      // A kept box whose dispatch ended still fills the other provider.
      sql()
        .prepare(
          "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at,box_name,box_state) VALUES ('dp_kept','RCP','RCP-9','verifier','wm_full','codex','ended','Kept','docket',?,?,'setup')",
        )
        .run(now(), boxName('dp_kept'));
      await step('claim:2', `${how}:2`);
      expect(await next()).toBeNull();
      expect(await waiting(2)).toBe(
        `Waits for Fake: ${how === 'refuse' ? 'No capacity for 2' : 'Setup failed on 2'}`,
      );
      await step('after:10', ...queuedAgain(how));
      expect(await next()).toMatchObject({ item_id: 'RCP-2', machine_id: 'wm_box' });
    },
  );

  it.each(['refuse', 'setup_fail'])(
    'after %s the second try skips the failed machine, not its recovered provider',
    async (how) => {
      noLocal();
      machine('box', 'box', 0);
      machine('twin', 'box', 1);
      queue(2);
      await step('claim:2', `${how}:2`);
      expect(await next()).toBeNull();
      await step('after:10', ...queuedAgain(how));
      expect((await next())?.machine_id).toBe('wm_twin');
      // The third try is back in the normal order, whoever looks first.
      await step('claim:2', `${how}:2`, 'after:10', ...queuedAgain(how));
      expect((await next())?.machine_id).toBe('wm_box');
    },
  );

  it('two refused providers leave nobody behind: every ticket starts after the pauses', async () => {
    noLocal();
    machine('box', 'box', 0, { slots: 2 });
    machine('other', 'box', 1, { provider: 'other', slots: 1 });
    queue(2, 3, 4);
    expect([2, 3, 4].map((n) => newest(n).machine_id)).toEqual(['wm_box', 'wm_box', 'wm_other']);
    await step('claim:2', 'claim:3', 'claim:4', 'refuse:4', 'refuse:2', 'refuse:3', 'after:10');
    for (const n of [2, 3, 4]) {
      expect((await next())?.item_id).toBe(id(n));
      await step(`claim:${n}`, `work:${n}`);
    }
  });

  it.each([
    { name: 'was paused', refusals: ['refuse:3', 'refuse:2', 'refuse:4', 'refuse:5'], looks: [] },
    {
      name: 'took the ticket',
      refusals: ['refuse:2', 'refuse:3', 'refuse:4', 'refuse:5'],
      looks: ['pass'],
    },
  ])(
    'goes back to the failed machine after its pause when the other provider $name and then stops working',
    async ({ refusals, looks }) => {
      noLocal();
      machine('box', 'box', 0);
      machine('other', 'box', 1, { provider: 'other' });
      queue(2, 3, 4, 5);
      sql().prepare("UPDATE dispatches SET machine_id='wm_other' WHERE item_id<>'RCP-2'").run();
      for (const n of ['3', '4', '5']) await runner.claim(n);
      await step('claim:2', ...refusals, 'after:10', ...looks);
      expect((await health('other'))?.state).toBe('not_working');
      expect(await next()).toMatchObject({ item_id: 'RCP-2', machine_id: 'wm_box' });
    },
  );

  it('moves during the pause fill only the free slots of a sister machine', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2, 3, 4);
    await step('claim:2', 'claim:3', 'claim:4');
    machine('twin', 'box', 1, { slots: 1 });
    await step('refuse:2', 'refuse:3', 'refuse:4', 'pass');
    expect([2, 3, 4].map((n) => newest(n).machine_id)).toEqual(['wm_twin', 'wm_box', 'wm_box']);
    await step('after:15');
    for (const n of [2, 3, 4]) {
      expect((await next())?.item_id).toBe(id(n));
      await step(`claim:${n}`, `work:${n}`, `box_gone:${n}`);
      status(n, 'done');
      await step(`end:${n}:ended`);
    }
  });

  it.each([1, 2, 9, 15, 99, 103, 112, 115, 136, 151, 227, 253, 255, 353, 357, 392])(
    'random sequence %i: no queued ticket waits beside a free slot, and moves come to rest',
    async (seed) => {
      let random = seed * 7_919;
      const pick = (n: number) => (random = (random * 48_271) % 2_147_483_647) % n;
      noLocal();
      const cap = [100, 1.3, 0.8][pick(3)];
      machine('box', 'box', pick(3), { slots: 2, cap });
      if (pick(2)) machine('twin', 'box', pick(3), { slots: 3, cap });
      machine('other', 'box', pick(3), { provider: 'other', slots: 1 + pick(2) });
      if (pick(3) === 0) machine('ssh', 'ssh', 3, { slots: 1 });
      queue(...[2, 3, 4, 5, 6].slice(pick(3)));
      const held = new Map<string, boolean>();
      /** Machines with a slot and an hour for one more dispatch, without counting `self`. */
      const room = async (self: string) => {
        const { machines } = await workers();
        const rows = sql()
          .prepare(
            `SELECT m.id,m.slots,m.weekly_cap_usd AS cap,coalesce(json_extract(m.config_json,'$.provider'),m.id) AS provider,
               (SELECT count(*) FROM dispatches d WHERE d.machine_id=m.id AND d.id<>@self AND d.state NOT IN ('ended','lost')) AS taken,
               0.25*((SELECT count(*) FROM dispatches d WHERE d.machine_id=m.id AND d.id<>@self AND d.state='queued')
                 + (SELECT coalesce(sum(CASE WHEN b.ended_at IS NULL
                     THEN max(1,24*(julianday(@now)-julianday(coalesce(b.started_at,b.reserved_at))))
                     ELSE (b.hours>0)*max(1,b.hours) END),0) FROM worker_boxes b WHERE b.machine_id=m.id)) AS spent
             FROM worker_machines m WHERE m.state='ready'`,
          )
          .all({ self, now: now() }) as {
          id: string;
          slots: number;
          cap: number | null;
          provider: string;
          taken: number;
          spent: number;
        }[];
        return rows
          .filter((m) => {
            const shared = rows.filter((other) => other.provider === m.provider);
            const sum = (key: 'taken' | 'spent') => shared.reduce((n, other) => n + other[key], 0);
            return (
              (machines.find((row) => row.id === m.id)?.health?.state ?? 'working') === 'working' &&
              m.taken < m.slots &&
              sum('taken') < Math.min(...shared.map((other) => other.slots)) &&
              (m.cap === null || sum('spent') + 0.25 <= m.cap)
            );
          })
          .map((m) => m.id);
      };
      for (let turn = 0; turn < 40; turn++) {
        const n = [...held.keys()][pick(Math.max(1, held.size))];
        const offered = await next();
        if (offered && pick(8)) {
          const ticketNo = offered.item_id.slice(4);
          await runner.claim(ticketNo);
          held.set(ticketNo, false);
        } else if (n && pick(3)) {
          const starts = !held.get(n);
          if (starts && pick(5) < 2) {
            await runner.work(n);
            held.set(n, true);
          } else {
            if (starts) await (pick(4) ? runner.refuse(n) : runner.setup_fail(n));
            else {
              await runner.box(n, 'deleted', 0.1);
              await runner.end(n, 'ended');
            }
            held.delete(n);
          }
        } else {
          s.clock.advance((1 + pick(9)) * MINUTE);
          for (const worker of held.keys()) await runner.heartbeat(worker);
        }
        s.clock.advance(1_000);
        pass();
        const waits = sql()
          .prepare("SELECT id,machine_id FROM dispatches WHERE state='queued'")
          .all() as { id: string; machine_id: string }[];
        for (const row of waits) {
          // Offered already, perhaps as the trial of a provider that isn't working.
          if ((await next())?.id === row.id) continue;
          const free = await room(row.id);
          if (free.length) expect(free, `turn ${turn}, ${row.id}`).toContain(row.machine_id);
        }
        // Nothing checks an SSH machine's slots at claim, so a pass may never give one away twice.
        expect(
          sql()
            .prepare(
              "SELECT 1 FROM dispatches WHERE machine_id='wm_ssh' AND state NOT IN ('ended','lost')",
            )
            .all().length,
          `turn ${turn}`,
        ).toBeLessThanOrEqual(1);
        expect(pass().moves, `turn ${turn}`).toEqual([]);
      }
    },
  );

  it('an older ticket never takes the slot of a younger one that has no other place', async () => {
    noLocal();
    machine('box', 'box', 0, { slots: 2 });
    machine('ssh', 'ssh', 1, { slots: 1 });
    queue(2, 3);
    await step('claim:2', 'claim:3', 'refuse:3', 'refuse:2', 'pass');
    expect([2, 3].map((n) => newest(n).machine_id)).toEqual(['wm_box', 'wm_ssh']);
  });

  it('a ticket held by the weekly cap is placed on the facts of now', async () => {
    noLocal();
    machine('box', 'box', 0, { cap: 0.8 });
    queue(2, 3, 4);
    await step('claim:2', 'claim:3', 'claim:4', 'work:2', 'refuse:3', 'refuse:4');
    // Ticket 2 runs past its second hour, so only one more hour is left.
    s.clock.advance(125 * MINUTE);
    await step('heartbeat:2');
    expect(await waiting(4)).toBe('Weekly cloud cap reached ($0.80)');
    machine('other', 'box', 1, { provider: 'other', slots: 1 });
    ticket(5);
    pass();
    // 3 moves, 4 takes the hour it gave back, and nothing is left for 5.
    expect([3, 4].map((n) => newest(n).machine_id)).toEqual(['wm_other', 'wm_box']);
    expect(newest(5)).toBeUndefined();
    await step('claim:3', 'claim:4', 'work:3', 'box_gone:3');
    status(3, 'done');
    await step('end:3:ended', 'pass');
    expect(await next()).toMatchObject({ item_id: 'RCP-5', machine_id: 'wm_other' });
  });

  it.each([
    { name: 'a refused ticket', steps: ['claim:2', 'refuse:2'] },
    { name: 'a ticket that was never refused', steps: [] },
  ])('$name leaves a machine that a waking worker filled', async ({ steps }) => {
    noLocal();
    machine('box', 'box', 0, { slots: 1 });
    machine('other', 'box', 1, { provider: 'other', slots: 1 });
    queue(3, 4);
    await step('claim:3', 'claim:4', 'work:4', 'state:4:parked', 'box_gone:4');
    if (steps.length) await step('box_gone:3', 'end:3:interrupted');
    status(3, 'done');
    queue(2);
    await step(...steps);
    expect(newest(2).machine_id).toBe('wm_other');
    await step('state:4:starting');
    if (steps.length) await step('after:10', 'pass');
    else await step('box_gone:3', 'end:3:interrupted', 'pass');
    expect(await next()).toMatchObject({ item_id: 'RCP-2', machine_id: 'wm_box' });
  });

  it.each([
    { what: 'trial', refused: [2, 3, 4], cap: 100, after: 15, twin: true },
    { what: 'trial', refused: [2, 3, 4], cap: 100, after: 15, twin: false },
    { what: 'last hour under the cap', refused: [2], cap: 0.25, after: 10, twin: true },
    { what: 'last hour under the cap', refused: [2], cap: 0.25, after: 10, twin: false },
  ])(
    'a second try keeps its own $what (another machine of the provider: $twin)',
    async ({ refused, cap, after, twin }) => {
      noLocal();
      machine('box', 'box', 0, { cap });
      if (twin) machine('twin', 'box', 1, { cap });
      queue(...refused);
      await step(...refused.map((n) => `claim:${n}`), ...refused.map((n) => `refuse:${n}`));
      ticket(9);
      await step(`after:${after}`);
      expect(await next()).toMatchObject({
        item_id: 'RCP-2',
        machine_id: twin ? 'wm_twin' : 'wm_box',
      });
      // Nothing else may take what the second try holds.
      pass();
      expect(newest(9)).toBeUndefined();
    },
  );

  it.each([
    { name: 'fails there too', steps: ['setup_fail:2'] },
    { name: 'works there and fails later', steps: ['work:2', 'end:2:failed'] },
  ])('after a second try on SSH $name, the normal machine order applies', async ({ steps }) => {
    noLocal();
    machine('box', 'box', 0);
    machine('ssh', 'ssh', 1);
    queue(2);
    await step('claim:2', 'refuse:2');
    expect((await next())?.machine_id).toBe('wm_ssh');
    s.clock.advance(11 * MINUTE);
    await step('claim:2', ...steps);
    expect((await next())?.machine_id).toBe('wm_box');
    // Only the box's refusal is the provider's failure.
    expect((await health())?.state).toBe('working');
    expect(sql().prepare('SELECT failures FROM worker_provider_health').get()).toEqual({
      failures: 1,
    });
  });

  it('a waiting dispatch keeps its worker slot, not its machine slot', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2);
    expect((await shownMachine())?.used_slots).toBe(1);
    await step('claim:2', 'refuse:2');
    expect((await shownMachine())?.used_slots).toBe(0);
    sql().prepare("UPDATE worker_settings SET total_workers=1 WHERE project_key='RCP'").run();
    ticket(3);
    pass();
    expect(newest(3)).toBeUndefined();
    expect(await waiting(3)).toBe('Waiting for a free slot');
  });

  it.each(['local', 'ssh', 'box'] as const)(
    'three failed starts of one ticket on %s wait for its producer',
    async (kind) => {
      if (kind !== 'local') noLocal();
      machine(kind, kind, 0);
      queue(2);
      for (let attempt = 1; attempt <= 3; attempt++) {
        expect((await next())?.item_id, `try ${attempt}`).toBe('RCP-2');
        await step('claim:2', 'setup_fail:2', 'after:16', 'pass');
      }
      expect(await next()).toBeNull();
      expect(await waiting(2)).toMatch(/^Three starts failed: Docket won't start it again/);
      expect(
        sql().prepare("SELECT count(*) AS n FROM dispatches WHERE item_id='RCP-2'").get(),
      ).toEqual({ n: 3 });
    },
  );

  it('a requeue is not one of the three failed tries', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2);
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect((await next())?.item_id, `try ${attempt}`).toBe('RCP-2');
      await step('claim:2', 'refuse:2', 'after:16');
    }
    expect((await next())?.item_id).toBe('RCP-2');
  });
});

/** Queued dispatches on full or stopped machines; every project has its own spare machine. */
function plan(
  machines: [id: string, project: string | null, slots: number, state?: string][],
  queued: [item: string, machine: string, capWait?: boolean][],
  cloud?: DispatchState['cloud'],
) {
  const key = (item: string) => item.split('-')[0]!;
  return planDispatch({
    now: now(),
    host_limit: 9,
    epic_limit: 9,
    projects: queued.map(([item]) => ({
      key: key(item),
      started_by: 'docket',
      total_workers: null,
      held: false,
      paused: false,
      role_agents: {},
      memory_threshold_mb: null,
    })),
    epics: [],
    tickets: [],
    facts: [],
    cloud,
    machines: machines.map(([id, project, slots, state = 'ready'], sort) => ({
      ...{ id, name: id, project, kind: 'box', sort, slots, state, free_memory_mb: null },
    })),
    active: queued.map(([item_id, machine_id, cap_wait]) => ({
      ...{ item_id, dispatch_id: item_id, project: key(item_id), epic: null, parts: [] },
      ...{ role: 'implementer', state: 'queued', machine_id, cap_wait },
    })),
  }).moves.map((move) => [move.item_id, move.machine_id]);
}
it('DKT-530 a plan repeats until nothing moves', () => {
  // A can only follow B, which comes later and leaves for its own project's machine.
  const machines = [
    ['own', 'B', 1],
    ['shared', null, 1],
    ['last', null, 1],
  ] as Parameters<typeof plan>[0];
  expect(
    plan(machines, [
      ['A-1', 'last'],
      ['B-1', 'shared'],
    ]),
  ).toEqual([
    ['A-1', 'shared'],
    ['B-1', 'own'],
  ]);
});
it('DKT-530 a queued ticket without an hour under the cap takes none from another', () => {
  // One provider, two prices: $0.25 of $0.50 is spent, and A waits for an hour of $0.50.
  const prices = { dear: 0.5, cheap: 0.25 };
  const cloud: DispatchState['cloud'] = {
    providers: [{ provider: 'fake', cap: 0.5, spent: 0.25, machine_id: 'dear' }],
    machines: Object.entries(prices).map(([id, price]) => ({ id, provider: 'fake', price })),
    queued: ['A-1', 'B-1'],
    denied: ['A-1'],
    missingPrice: [],
  };
  const machines = [
    ['dear', 'A', 1],
    ['cheap', 'B', 1],
    ['gone', 'B', 1, 'not_working'],
  ] as Parameters<typeof plan>[0];
  expect(
    plan(
      machines,
      [
        ['A-1', 'dear', true],
        ['B-1', 'gone'],
      ],
      cloud,
    ),
  ).toEqual([['B-1', 'cheap']]);
});

it('DKT-530 reads provider health through indexes, never through events', () => {
  for (const [query, params] of [
    [BOX_PROVIDERS_SQL, []],
    [OPEN_TRIAL_SQL, [now(), now(), 'fake']],
    [NON_READY_LOSS_WAKE_SQL, []],
  ] as const) {
    const plan = (
      sql()
        .prepare(`EXPLAIN QUERY PLAN ${query}`)
        .all(...params) as { detail: string }[]
    ).map((row) => row.detail);
    expect(plan.filter((row) => /\bSCAN (?:d|e|b|own|other|r)\b/.test(row))).toEqual([]);
  }
});

it('DKT-530 reads past dispatches once, not once for every past run', () => {
  const prepare = vi.spyOn(sql(), 'prepare');
  lostDispatches(s.runtime.db);
  const query = prepare.mock.calls[0]![0];
  prepare.mockRestore();
  const rows = sql().prepare(`EXPLAIN QUERY PLAN ${query}`).all() as {
    id: number;
    parent: number;
    detail: string;
  }[];
  const repeated = (row: (typeof rows)[number]): boolean => {
    const parent = rows.find((r) => r.id === row.parent);
    // SQLite reads an uncorrelated list once, wherever it is used.
    if (parent?.detail.startsWith('LIST SUBQUERY')) return false;
    return !!parent && (/^CORRELATED/.test(parent.detail) || repeated(parent));
  };
  expect(rows.filter((row) => /^SCAN/.test(row.detail) && repeated(row))).toEqual([]);
});

describe('DKT-530 refusals cost nothing', () => {
  it('eighty refused tries leave the week at $0, with at least ten minutes between them', async () => {
    noLocal();
    machine('box', 'box', 0, { cap: 0.25 });
    queue(2);
    for (let attempt = 1; attempt <= 80; attempt++) {
      expect((await next())?.item_id, `try ${attempt}`).toBe('RCP-2');
      await step('claim:2', 'refuse:2', 'after:9.99');
      expect(await next(), `pause ${attempt}`).toBeNull();
      await step('after:15');
    }
    const spent = async () => (await workers()).weekly_provider_costs[0]?.cost_usd;
    // The queued dispatch reserves its hour; the eighty closed boxes add nothing.
    expect(await spent()).toBe(0.25);
    status(2, 'planning');
    pass();
    expect(await spent()).toBe(0);
    expect(
      sql().prepare('SELECT count(*) AS n, sum(hours) AS hours FROM worker_boxes').get(),
    ).toEqual({ n: 80, hours: 0 });
  }, 60_000);
});

describe('DKT-530 lost worker message', () => {
  const lostBranch = 'eps5000/rcp-2-lost';
  function run(name: string, state: string, dispatchId?: string) {
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,orchestrator,created_at,updated_at) VALUES (?,'RCP-2','codex','worker',1,?,?,'report',?,?,?,?)",
      )
      .run(
        name,
        state,
        now(),
        JSON.stringify({
          path: 'C:/work/rcp-2',
          branch: name === 'run_lost' ? lostBranch : 'eps5000/rcp-2-other',
        }),
        dispatchId ? JSON.stringify({ name: 'docket', dispatch_id: dispatchId }) : null,
        now(),
        now(),
      );
    s.clock.advance(1_000);
  }
  function dispatch(
    name: string,
    state: string,
    fields: { run?: string; outcome?: string; reason?: string } = {},
  ) {
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,restarts,end_outcome,created_at,ended_at) VALUES (?,'RCP','RCP-2','implementer',?,'wm_local','codex',?,?,'docket',0,?,?,?)",
      )
      .run(
        name,
        fields.run ?? null,
        state,
        fields.reason ?? name,
        fields.outcome ?? null,
        now(),
        now(),
      );
    s.clock.advance(1_000);
  }
  const boundLoss = () => {
    run('run_lost', 'interrupted');
    dispatch('dp_lost', 'lost', { run: 'run_lost' });
  };
  const unboundLoss = (state = 'open') => {
    dispatch('dp_lost', 'lost');
    run('run_lost', state, 'dp_lost');
  };
  const staleTakeover = () =>
    dispatch('dp_stale', 'ended', {
      outcome: 'ended',
      reason: 'Ticket no longer Ready to start',
    });
  const failedTakeover = () => dispatch('dp_failed', 'ended', { outcome: 'failed' });

  it.each<{ name: string; seed: (() => void)[]; flagged: boolean }>([
    { name: 'a claimed but unbound worker was lost', seed: [unboundLoss], flagged: true },
    { name: 'its takeover ended as stale', seed: [boundLoss, staleTakeover], flagged: true },
    { name: 'its takeover failed to start', seed: [boundLoss, failedTakeover], flagged: true },
    {
      name: 'an unbound loss, then a failed and a stale takeover',
      seed: [unboundLoss, failedTakeover, staleTakeover],
      flagged: true,
    },
    {
      name: 'its takeover claimed the ticket but failed before it was bound',
      seed: [boundLoss, failedTakeover, () => run('run_take', 'interrupted', 'dp_failed')],
      flagged: true,
    },
    {
      name: 'its failed takeover still holds the claim',
      seed: [boundLoss, failedTakeover, () => run('run_take', 'open', 'dp_failed')],
      flagged: false,
    },
    {
      name: 'its takeover works',
      seed: [boundLoss, () => dispatch('dp_take', 'working')],
      flagged: false,
    },
    {
      name: 'its takeover finished',
      seed: [
        boundLoss,
        () => run('run_take', 'finished'),
        () => dispatch('dp_take', 'ended', { run: 'run_take', outcome: 'ended' }),
      ],
      flagged: false,
    },
    {
      name: 'an older lead is open, after a stale takeover',
      seed: [() => run('run_manual', 'open'), boundLoss, staleTakeover],
      flagged: false,
    },
    {
      name: 'an older lead is open beside an unbound loss',
      seed: [() => run('run_manual', 'open'), () => unboundLoss('interrupted')],
      flagged: false,
    },
    {
      name: 'a newer lead ended after a failed takeover',
      seed: [boundLoss, failedTakeover, () => run('run_manual', 'finished')],
      flagged: false,
    },
    {
      name: 'a newer lead ended after an unbound loss',
      seed: [() => unboundLoss('interrupted'), () => run('run_manual', 'finished')],
      flagged: false,
    },
  ])('$name: one message $flagged', ({ seed, flagged }) => {
    machine('local', 'local', 0);
    ticket(2);
    status(2, 'review');
    for (const add of seed) add();
    pass();
    pass();
    const flags = sql()
      .prepare("SELECT summary FROM events WHERE item_id='RCP-2' AND type='run.wait_flagged'")
      .all() as { summary: string }[];
    expect(flags.map((flag) => flag.summary.split('. ')[0])).toEqual(
      flagged ? [`Worker lost on RCP-2; branch ${lostBranch}`] : [],
    );
  });
});

const OFF = 'Cloud boxes are not switched on yet';
describe('DKT-563 only a runner that runs boxes gets one', () => {
  const claim = (dispatch: string, body: object = {}) =>
    send(`/agent/dispatches/${dispatch}/claim`, {
      runner_id: 'runner',
      idempotency_key: `claim-${dispatch}`,
      ...body,
    });

  it('places nothing on a box and says why, until a heartbeat says that the runner runs them', async () => {
    noLocal();
    machine('box', 'box', 0);
    ticket(2);
    await beat(false);
    pass();
    expect([newest(2), await waiting(2)]).toEqual([undefined, OFF]);
    await beat(true);
    pass();
    expect(newest(2).machine_id).toBe('wm_box');
  });

  it('a box that is off is passed over, and a full machine stays the reason beside it', async () => {
    noLocal();
    machine('box', 'box', 0);
    machine('ssh', 'ssh', 1, { slots: 1 });
    await beat(false);
    queue(2, 3);
    expect([newest(2).machine_id, newest(3)]).toEqual(['wm_ssh', undefined]);
    expect(await waiting(3)).toBe('Waiting for a free slot');
  });

  it('a dispatch already queued on a box is neither offered nor claimed, and holds nobody up', async () => {
    noLocal();
    machine('box', 'box', 0, { slots: 1 });
    queue(2);
    machine('ssh', 'ssh', 1, { slots: 1 });
    queue(3);
    const [box, ssh] = [newest(2), newest(3)];
    expect([box.machine_id, ssh.machine_id]).toEqual(['wm_box', 'wm_ssh']);
    await beat(false);
    expect((await next())?.item_id).toBe('RCP-3');
    const refused = await claim(box.id);
    expect([refused.status, JSON.stringify(refused.reply)]).toEqual([
      409,
      expect.stringContaining(OFF),
    ]);
    expect((await claim(ssh.id)).status).toBe(200);
    pass();
    // DKT-700: SSH is only full, so that is the reason (G39), not boxes that are off.
    expect([newest(2).state, await waiting(2), await health()]).toEqual([
      'queued',
      'Waiting for a free slot',
      expect.objectContaining({ state: 'working' }),
    ]);

    // A claim that is already held is still answered, so that its box can be ended.
    await beat(true);
    const held = await claim(box.id);
    expect(held.status).toBe(200);
    await beat(false);
    expect((await claim(box.id)).reply.lease_token).toBe(held.reply.lease_token);
  });

  it('a held project stays the reason of a queued box dispatch while boxes are off', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2);
    await beat(false);
    sql().prepare("UPDATE worker_settings SET held=1 WHERE project_key='RCP'").run();
    expect(await waiting(2)).toBe('Project held');
  });

  it('a dispatch on a box that is off moves to another machine once one is free', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2);
    machine('ssh', 'ssh', 1);
    await beat(false);
    pass();
    expect(newest(2).machine_id).toBe('wm_ssh');
  });

  it('names the machine of an offer, and refuses a claim for another one', async () => {
    noLocal();
    expect((await offer()).machine).toBeNull();
    machine('box', 'box', 0, { slots: 1 });
    queue(2);
    machine('ssh', 'ssh', 1);
    queue(3);
    expect((await offer()).machine).toEqual({ id: 'wm_box', kind: 'box', provider: 'fake' });
    const { id: dispatch } = newest(2);
    expect((await claim(dispatch, { machine_id: 'wm_ssh' })).status).toBe(409);
    expect(newest(2).state).toBe('queued');
    expect(sql().prepare('SELECT count(*) AS n FROM worker_boxes').get()).toEqual({ n: 0 });
    expect((await claim(dispatch, { machine_id: 'wm_box' })).status).toBe(200);
    expect((await offer()).machine).toEqual({ id: 'wm_ssh', kind: 'ssh', provider: null });
    // An older runner names no machine.
    expect((await claim(newest(3).id)).status).toBe(200);
  });

  it('keeps the settings that a box worker needs', async () => {
    machine('box', 'box', 0);
    const stop = { stop: ['x', 'stop', '{name}'], stop_keeps_files: true };
    const config = { ...boxConfig(), ...stop, target: '{name}', work_dir: '/work' };
    await runner.edit('', config);
    const saved = sql().prepare("SELECT config_json FROM worker_machines WHERE id='wm_box'");
    expect(JSON.parse(saved.pluck().get() as string)).toEqual(config);
  });

  const endForTicket = async (n: string) => {
    const held = leases.get(n)!;
    await runner.box(n, 'deleted', 0);
    const body = { outcome: 'failed', reason: 'RCP has no repository set.', counts_for: 'ticket' };
    await post(`/agent/dispatches/${held.id}/end`, body, held.lease);
  };
  const record = () => sql().prepare('SELECT * FROM worker_provider_health').all();

  it('a failure that is the fault of the ticket counts for its three tries, not for the provider', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2);
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect((await next())?.item_id, `try ${attempt}`).toBe('RCP-2');
      await runner.claim('2');
      await endForTicket('2');
      pass();
    }
    expect([await next(), await waiting(2)]).toEqual([
      null,
      expect.stringMatching(/^Three starts failed: Docket won't start it again/),
    ]);
    expect(record()).toEqual([]);
  });

  it('a trial that such a failure ends says nothing about the provider: the next one may try', async () => {
    noLocal();
    machine('box', 'box', 0);
    queue(2, 3, 4);
    await step('claim:2', 'claim:3', 'claim:4', 'create_fail:2', 'create_fail:3', 'create_fail:4');
    await step('after:15', 'pass');
    const before = record();
    const trial = (await next())!.item_id.slice(4);
    await step(`claim:${trial}`);
    expect(await next()).toBeNull();
    await endForTicket(trial);
    pass();
    expect(record()).toEqual(before);
    expect(await next()).not.toBeNull();
  });
});

describe('DKT-700 the host API for box workers', () => {
  const skipping = async (value?: string) => {
    const response = await s.request('/agent/dispatches/wait', {
      headers: {
        ...runnerHeaders(),
        ...(value === undefined ? {} : { 'x-docket-runner-skip': value }),
      },
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { dispatch: { item_id: string } | null }).dispatch?.item_id;
  };

  it('passes over the queued dispatches that a runner names, and ignores anything else in that header', async () => {
    noLocal();
    machine('box', 'box', 0);
    await beat(true);
    queue(2, 3);
    const first = newest(2).id;
    expect(await skipping()).toBe('RCP-2');
    expect(await skipping(first)).toBe('RCP-3');
    expect(await skipping(`dp_unknown, ${first}`)).toBe('RCP-3');
    // Never a 400: a value that is not a dispatch ID is left out, and so is the 21st ID.
    expect(await skipping('not an id,;DROP')).toBe('RCP-2');
    const many = [...Array.from({ length: 20 }, (_, i) => `dp_other${i}`), first].join(',');
    expect(await skipping(many)).toBe('RCP-2');
  });

  it('tells a box worker that its project is paused, and only then', async () => {
    noLocal();
    machine('box', 'box', 0);
    await beat(true);
    queue(2);
    await runner.claim('2');
    await runner.work('2');
    const { id: dispatch_id, lease } = leases.get('2')!;
    const answer = async () =>
      (
        (await post('/agent/workers/heartbeat', {
          runner_id: 'runner',
          machines: [],
          workers: [
            { dispatch_id, lease_token: lease, process_state: 'alive', turn_state: 'idle' },
          ],
        })) as { workers: Record<string, unknown>[] }
      ).workers[0];
    expect(await answer()).not.toHaveProperty('paused');
    s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'projects.pause', args: {} }, (w) =>
      s.runtime.services.projects.pause(w, { key: 'RCP', reason: 'Not now' }),
    );
    expect(await answer()).toMatchObject({ accepted: true, paused: true });
  });

  it("masks a secret in a worker's reason that comes with a change of its state", async () => {
    noLocal();
    machine('box', 'box', 0);
    await beat(true);
    queue(2);
    await runner.claim('2');
    const { id: dispatch, lease } = leases.get('2')!;
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
    await post(
      `/agent/dispatches/${dispatch}/state`,
      { state: 'parked', reason: `Use ${secret}` },
      lease,
    );
    expect(newest(2).reason).not.toContain(secret);
  });
});
