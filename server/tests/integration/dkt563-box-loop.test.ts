/**
 * DKT-563: one worker on a cloud box, from its offer to the deleted box, and what can go wrong on
 * the way (the table in docs/decisions/DKT-563.md). Docket, the runner loop, the saved record, its
 * decisions and the provider commands are the real ones; the provider keeps its boxes as files, and
 * the SSH machine and its agent are stand-ins. The G numbers are those of runner-guarantees.md.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { expectOk, startHarness } from '../contract/harness.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

// Nothing listens here: every request goes into the test's own app.
const URL_BASE = 'http://127.0.0.1:9';
const CAPABILITY = 'test_host_capability_1234567890123456';
const MIN = 60_000;
const tools = (path: string) => pathToFileURL(resolve('..', 'tools/docket-chats', path)).href;
// DKT-725: each virtual minute is real work (a heartbeat over HTTP, Docket's pass), and some
// tests drive 85 of them; under full-suite load they outgrow vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });

type Client = {
  call(
    name: string,
    args: object,
  ): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>;
  close(): Promise<void>;
};
type Loop = {
  dispatchOnce(): Promise<boolean>;
  heartbeat(): Promise<void>;
  /** Until no box has a call under way or an event that waits. */
  waitForBoxes?(): Promise<void>;
  close(): Promise<void>;
};
type Args = {
  signal?: AbortSignal;
  launchId?: string;
  generation?: number;
  machine: { config: { target?: string } };
  onLink?(event: { launch_id: string; state: string }): void;
  onUpdate?(session: string, update: { text: string }): void;
};
type Sent = { name: string; id: string; body: Record<string, unknown>; headers: Headers };
/**
 * What happens to a request: its answer is lost, it never arrives, it has no answer until it is
 * stopped, a status, or something first, which can also give the status.
 */
type Fault =
  'lost' | 'unsent' | 'hang' | number | ((body: object) => void | number | Promise<void>);
type Store = Record<'start' | 'begin' | 'close', (x?: unknown) => Promise<unknown>>;
type Saved = { claims: { id: string; lease?: string }[] };
type Beat = { dispatch_id: string; process_state: string };

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});
const json = <T>(file: string) => JSON.parse(readFileSync(file, 'utf8')) as T;
const unreachable = () => Object.assign(new Error('no answer'), { code: 'ssh_unavailable' });
const refusedByGit = (reason: string) =>
  Object.assign(new Error(reason), { startReason: reason, refusedByGit: true });

async function world(
  options: {
    repository?: null;
    config?: object;
    pc?: boolean;
    /** Another runner holds the folder with the records. */
    locked?: boolean;
    loop?: { boxTimes?: object; boxes?: undefined; agents?: object[] };
  } = {},
) {
  const h = await startHarness({
    seed: false,
    log: () => {},
    // DKT-725: every pass is the test's own, so none falls between two of its minutes by chance.
    dispatcher: false,
    env: {
      DOCKET_ALLOWED_HOSTS: '127.0.0.1:7420,127.0.0.1:9',
      DOCKET_HOST_RECEIPT_KEY: CAPABILITY,
      DOCKET_ENGINE_WRITES: 'build',
    },
  });
  const { server } = h;
  const db = server.runtime.db;
  const run = (sql: string, ...args: unknown[]) => db.sqlite.prepare(sql).run(...args);
  const get = (sql: string, ...args: unknown[]) =>
    db.sqlite.prepare(sql).get(...args) as Record<string, unknown> | undefined;
  const inApp = async (url: unknown, init?: RequestInit) => {
    if (!String(url).startsWith(URL_BASE)) throw new Error('The test left its own server');
    const response = await server.app.request(String(url), init);
    // Without a socket, an aborted stream has to be closed by hand.
    init?.signal?.addEventListener('abort', () => void response.body?.cancel().catch(() => {}));
    return response;
  };
  vi.stubGlobal('fetch', inApp);

  const tmp = tempDir('dkt563-loop-');
  const cloud = join(tmp.dir, 'cloud');
  mkdirSync(join(cloud, 'boxes'), { recursive: true });
  const fake = [process.execPath, resolve('..', 'tools/docket-chats/tests/fake-cloud.mjs'), cloud];
  const commands: Record<string, string[]> = { list: [...fake, 'list'] };
  for (const kind of ['create', 'reach', 'setup', 'stop', 'delete'])
    commands[kind] = [...fake, kind, '{name}'];
  const place = { target: '{name}', work_dir: '/work', stop_keeps_files: true };
  const config = JSON.stringify({
    provider: 'namespace',
    ...commands,
    ...place,
    ...options.config,
  });
  insertProject(db, 'RCP');
  if (options.repository !== null)
    run(
      "INSERT INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES ('RCP','eps5000/recipes','warn','','')",
    );
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  run("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'");
  run(
    "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    ...Array<string>(3).fill(server.clock.now().toISOString()),
  );
  insertItem(db, { id: 'RCP-2', status: 'ready' });
  run("UPDATE items SET epic_id='RCP-1', priority=1 WHERE id='RCP-2'");
  run(
    `UPDATE worker_settings SET started_by='docket', role_agents_json='{"implementer":"fake","verifier":"fake"}'`,
  );
  const machine = (id: string, kind: string, sort: number, state = 'ready') =>
    run(
      'INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd) VALUES (?,?,?,?,1,?,?,0.25,100)',
      `wm_${id}`,
      `Machine ${id}`,
      kind,
      kind === 'box' ? config : '{}',
      sort,
      state,
    );
  machine('box', 'box', 0);
  // Docket adds This PC by itself when there is none.
  machine('pc', 'local', 9, options.pc ? 'ready' : 'not_working');

  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const createClient = createRequire(import.meta.url)(script) as (options: object) => Client;
  const store = join(tmp.dir, 'private');

  const sent: Sent[] = [];
  /** Changes an answer of Docket, by the name of its request. */
  const edit: Record<string, (answer: object) => object> = {};
  const faults: { name: string; fault: Fault; times: number }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    const [, , , id = '', last = ''] = pathname.split('/');
    const name = pathname.endsWith('/boxes/events')
      ? `box:${String(body.event)}`
      : last === 'state'
        ? `state:${String(body.state)}`
        : last
          ? last + (search.startsWith('?ack') ? ':ack' : '')
          : id;
    const about = String(body.dispatch_id ?? id);
    sent.push({ name, id: about, body, headers: new Headers(init.headers) });
    const hit = faults.find((one) => one.name === name && one.times > 0);
    if (hit) hit.times--;
    if (hit?.fault === 'unsent') throw new TypeError('not sent');
    if (hit?.fault === 'hang')
      await new Promise((_, stop) => init.signal!.addEventListener('abort', stop));
    const status = typeof hit?.fault === 'function' ? await hit.fault(body) : hit?.fault;
    if (typeof status === 'number') return new Response('{}', { status });
    const response = await inApp(url, init);
    if (hit?.fault === 'lost') throw new TypeError('The answer was lost');
    if (!edit[name] || !response.ok) return response;
    return Response.json(edit[name]((await response.json()) as object));
  };

  const steps: { step: string; args: Args }[] = [];
  /** What a step does instead of working: an error, an answer, a function, or 'hang' until stopped. */
  const plan: Record<string, unknown> = {};
  const prompts: string[] = [];
  const toolCalls: string[] = [];
  const agents: ReturnType<typeof makeAgent>[] = [];
  let worker: Client | undefined;
  function makeAgent(args: Args) {
    let alive = true;
    let endTurn = () => {};
    const agent = {
      alive: () => alive,
      args,
      idle: () => endTurn(),
      newSession: () => Promise.resolve({ sessionId: `acp_${agents.length}` }),
      prompt(input: { prompt: { text: string }[] }) {
        prompts.push(input.prompt[0]!.text);
        return new Promise<void>((done) => (endTurn = done));
      },
      close() {
        alive = false;
        endTurn();
        return Promise.resolve();
      },
    };
    return agent;
  }
  const onMachine = (kind: 'pc' | 'box') => {
    const step = async (name: string, args: Args, normal: () => unknown) => {
      steps.push({ step: kind === 'pc' ? `pc:${name}` : name, args });
      if (kind === 'pc') return normal();
      const list = plan[name];
      const next: unknown = Array.isArray(list) ? list.shift() : list;
      if (next === 'hang')
        return new Promise((_, stop) => {
          args.signal?.addEventListener('abort', () => stop(new Error('stopped')));
        });
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return (next as () => unknown)();
      return next ?? normal();
    };
    let current: ReturnType<typeof makeAgent> | undefined;
    return {
      check: (args: Args) => step('check', args, () => ({ node: 'v22.12.0', git: 'git 2' })),
      prepare: (args: Args) => step('prepare', args, () => `/work/${kind}`),
      markBox: (args: Args) => step('markBox', args, () => ({ result: 'done' })),
      openBridge: (args: Args) =>
        step('openBridge', args, () => {
          const client = createClient({ url: URL_BASE, clientName: 'docket-worker', store });
          let sessionId: string | undefined;
          let stream: Response['body'] | undefined;
          if (kind === 'box') worker = client;
          const openStream = async () => {
            sessionId = (await client.call('whoami', {})).structuredContent!.session_id as string;
            const headers = { accept: 'text/event-stream', 'mcp-session-id': sessionId };
            stream = (await inApp(`${URL_BASE}/mcp`, { headers })).body;
          };
          return {
            mcpServer: { name: 'docket', command: 'none', args: [], env: [] },
            get sessionId() {
              return sessionId;
            },
            ready: openStream,
            async call(name: string, input: object) {
              // The real bridge is a child of the agent and dies with it.
              if (!current?.alive()) throw new Error('Worker bridge call unavailable');
              if (kind === 'box') toolCalls.push(name);
              // A claim names this live session; any other call may have to open its stream anew.
              const claims = name === 'claim_lead';
              if (!claims) await stream?.cancel();
              const result = await client.call(name, input);
              if (!claims) await openStream();
              if (result.isError) throw new Error(`Docket ${name} refused`);
              return result.structuredContent;
            },
            async close() {
              await stream?.cancel();
              await client.close();
            },
          };
        }),
      start: (args: Args) =>
        step('start', args, () => {
          current = makeAgent(args);
          if (kind === 'box') agents.push(current);
          return current;
        }),
      finish: (args: Args) =>
        step('finish', args, async () => {
          await current?.close();
          return { result: 'done', launch_id: args.launchId, stopped: true, clean: true };
        }),
      savedRun() {
        const run_id = get("SELECT id FROM runs WHERE item_id='RCP-2'")?.id;
        return Promise.resolve(run_id ? { run_id, url: URL_BASE, store } : null);
      },
      async teardown({ agent }: { agent?: { close(): Promise<void> } }) {
        await agent?.close();
      },
    };
  };

  const { createDispatchLoop } = (await import(tools('lib/workers/dispatch-loop.mjs'))) as {
    createDispatchLoop(options: object): Loop;
  };
  const { openBoxStore, boxRecordPath } = (await import(tools('lib/workers/box-record.mjs'))) as {
    openBoxStore(dir: string, options: object): Promise<Store>;
    boxRecordPath(dir: string, id: string): string;
  };
  const logs: string[] = [];
  const machines = { local: onMachine('pc'), box: onMachine('box') };
  const start = () =>
    createDispatchLoop({
      baseUrl: URL_BASE,
      hostCapability: CAPABILITY,
      home: tmp.dir,
      agents: [{ name: 'fake', command: 'none' }],
      bridgePath: script,
      workerBranchOwner: 'eps5000',
      machines,
      fetchImpl,
      clock: { now: () => server.clock.now().getTime() },
      log: (line: string) => logs.push(line),
      boxes: true,
      ...options.loop,
      boxTimes: { pause: 20, ...options.loop?.boxTimes },
    });
  const folder = join(tmp.dir, 'workers', 'boxes');
  const openStore = () => openBoxStore(folder, { send: () => {} });
  const other = options.locked && (await openStore());
  let loop = start();
  const docketPass = () => runDispatcherPass(server.runtime.write, server.runtime.config);
  const settle = async () => {
    await loop.waitForBoxes?.();
  };
  await settle();
  // The first heartbeat tells Docket what this runner can do; then it places the ticket.
  await loop.heartbeat();
  const placed = docketPass();
  expect(placed.waits).toEqual([]);
  const dispatch = get("SELECT id FROM dispatches WHERE item_id='RCP-2'")!.id as string;
  cleanup = async () => {
    writeFileSync(join(cloud, 'go'), '');
    await loop.close();
    if (other) await other.close();
    await worker?.close().catch(() => {});
    await h.close();
    tmp.cleanup();
  };

  const w = {
    ...{ h, db, server, run, get, machine, sent, edit, steps, plan, prompts, toolCalls, agents },
    logs,
    dispatch,
    box: `docket-${dispatch.replace(/_/g, '--').replace(/[A-Z]/g, (one) => `-${one.toLowerCase()}`)}`,
    recordFile: boxRecordPath(folder, dispatch),
    settle,
    /** Docket goes on offering work; otherwise a test sees its first dispatch only. */
    placing: false,
    heartbeat: () => loop.heartbeat(),
    fault(name: string, fault: Fault, times = 1) {
      faults.push({ name, fault, times });
    },
    healed: () => faults.splice(0),
    names: (id = dispatch) => sent.filter((one) => one.id === id).map((one) => one.name),
    of: (name: string) => sent.filter((one) => one.name === name && one.id === dispatch),
    did: () => steps.map((one) => one.step).filter((one) => !one.startsWith('pc:')),
    /** The commands that the provider got, in order. */
    cloud: () => {
      try {
        return readFileSync(join(cloud, 'calls'), 'utf8').trim().split('\n');
      } catch {
        return [];
      }
    },
    count: (kind: string) => w.cloud().filter((one) => one.split(' ')[0] === kind).length,
    boxes: () => readdirSync(join(cloud, 'boxes')),
    setCloud: (value: object) => writeFileSync(join(cloud, 'plan.json'), JSON.stringify(value)),
    go: () => writeFileSync(join(cloud, 'go'), ''),
    addBox: () => writeFileSync(join(cloud, 'boxes', w.box), ''),
    removeBox: () => rmSync(join(cloud, 'boxes', w.box)),
    record: () => json<{ record: Record<string, unknown> }>(w.recordFile).record,
    saved: () => json<Saved>(w.stateFile).claims.filter((one) => one.id === dispatch),
    row: (id = dispatch) =>
      get(
        'SELECT state,reason,end_outcome AS outcome,end_reason,run_id,box_state,box_hours,process_state,last_output FROM dispatches WHERE id=?',
        id,
      )!,
    failures: () => get('SELECT failures FROM worker_provider_health')?.failures ?? 0,
    runState: () =>
      get('SELECT r.state FROM dispatches d JOIN runs r ON r.id=d.run_id WHERE d.id=?', dispatch)
        ?.state,
    beatOf: () =>
      (sent.filter((one) => one.name === 'heartbeat').at(-1)!.body.workers as Beat[]).find(
        (one) => one.dispatch_id === dispatch,
      ),
    link: (state: string, launch?: string) => {
      const { args } = agents.at(-1)!;
      args.onLink!({ launch_id: launch ?? args.launchId!, state });
    },
    /** One turn of the runner. A step that hangs is not waited for. */
    async beat(wait = true) {
      await loop.heartbeat().catch(() => {});
      if (w.placing || !w.names().includes('claim')) {
        docketPass();
        await loop.dispatchOnce().catch(() => {});
      }
      if (wait) await settle();
    },
    async pass(minutes: number) {
      for (let i = 0; i < minutes; i++) {
        server.clock.advance(MIN);
        await w.beat();
      }
    },
    async finishRun() {
      const run_id = w.row().run_id;
      const done = await worker!.call('finish_run', { run_id, result: 'finished', summary: 'Ok' });
      expect(done.isError, JSON.stringify(done)).toBeFalsy();
      agents.at(-1)!.idle();
    },
    cancel: () =>
      server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'items.setStatus', args: { id: 'RCP-2' } },
        (write) =>
          server.runtime.services.items.setStatus(write, {
            id: 'RCP-2',
            status: 'canceled',
            reason: 'Not now',
          }),
      ),
    openStore,
    async restart(between: () => void | Promise<void> = () => {}) {
      await loop.close();
      await between();
      loop = start();
    },
    stateFile: join(tmp.dir, 'workers', 'state.json'),
    /** Docket itself sends no stop for a box yet (DKT-700). */
    ownerStops() {
      const instructions = [{ action: 'stop', dispatch_id: dispatch }];
      edit.heartbeat = (answer) => ({ ...answer, instructions });
    },
    message: (body: string) =>
      run(
        "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_one',?,'producer',?,'queued',?)",
        dispatch,
        body,
        server.clock.now().toISOString(),
      ),
  };
  return w;
}
type World = Awaited<ReturnType<typeof world>>;
/** A world after its first turn: unless something is in the way, the worker is at work. */
async function begun(options?: Parameters<typeof world>[0]) {
  const w = await world(options);
  await w.beat();
  return w;
}
const notNow = () => {
  throw new Error('not now');
};
const until = (check: () => boolean) =>
  vi.waitFor(() => expect(check()).toBe(true), { timeout: 8_000 });
/** The box is gone, Docket knows it, and nothing of it is left to do. */
function expectClosed(w: World) {
  expect(w.boxes()).toEqual([]);
  expect(w.record().closed).toBe(true);
  expect(w.saved()).toEqual([]);
}

describe('a worker on a cloud box', () => {
  it('gets a box, works on it, and the box is deleted when its run is finished', async () => {
    const w = await world();
    w.plan.check = [unreachable(), unreachable()];
    await w.beat();
    const name = w.box;
    expect(w.cloud()).toEqual([
      'list',
      `create ${name}`,
      `reach ${name}`,
      `reach ${name}`,
      `reach ${name}`,
      `setup ${name}`,
    ]);
    expect(w.did()).toEqual([
      ...['check', 'check', 'check', 'check'],
      ...['prepare', 'markBox', 'openBridge', 'start'],
    ]);
    expect(w.steps.every((one) => one.args.machine.config.target === name)).toBe(true);
    const launch = w.agents[0]!.args.launchId;
    expect(w.steps.find((one) => one.step === 'openBridge')!.args.launchId).toBe(launch);
    expect(w.steps.find((one) => one.step === 'markBox')!.args.generation).toBe(1);
    expect(w.row()).toMatchObject({ state: 'working', box_state: 'created' });
    expect(w.prompts).toHaveLength(1);

    await w.finishRun();
    await w.pass(8);
    expect(w.did().filter((one) => ['finish', 'start'].includes(one))).toEqual(['start', 'finish']);
    expect(w.steps.at(-1)!.args).toMatchObject({ launchId: launch, generation: 1 });
    expect(w.row()).toMatchObject({ state: 'ended', outcome: 'ended', box_state: 'deleted' });
    expect(w.row().box_hours).toBeGreaterThan(0);
    expect(w.row().box_hours).toBeLessThan(0.2);
    // G27: one "created". G13: "working" after the launch. The box goes after the end.
    expect(w.names().filter((one) => /^(box|state|end|requeue)/.test(one))).toEqual([
      'box:created',
      'state:working',
      'end',
      'box:deleted',
    ]);
    expectClosed(w);
  });

  it('ends before a box is made when the project has no repository, and never blames the provider', async () => {
    const w = await world({ repository: null });
    w.placing = true;
    await w.pass(8);
    const end_reason = 'RCP has no repository set. Set its GitHub repository in Settings.';
    expect(w.row()).toMatchObject({ outcome: 'failed', end_reason, box_hours: 0 });
    expect(w.cloud()).toEqual([]);
    expect(w.of('end')[0]!.body.counts_for).toBe('ticket');
    expect(w.failures()).toBe(0);
    // It counts for the ticket: after three tries nothing starts again.
    expect(w.get('SELECT count(*) AS n FROM dispatches')!.n).toBe(3);
  });

  it.each([
    ['no work folder', { work_dir: undefined }, /Machine box.*work_dir/],
    ['no SSH target', { target: undefined }, /Machine box.*target/],
    ['a broken command', { create: ['bash', '-c', '{name}'] }, /Machine box/],
  ])('ends before a box is made when its machine has %s', async (_, config, reason) => {
    const w = await begun({ config });
    expect(w.row()).toMatchObject({ outcome: 'failed', box_hours: 0 });
    expect(w.row().end_reason).toMatch(reason);
    expect(w.cloud()).toEqual([]);
    expect(w.failures()).toBe(1);
  });

  it('makes no box for a requested worker, and its producer hears it once', async () => {
    const w = await world();
    w.placing = true;
    w.run("UPDATE dispatches SET state='ended' WHERE id=?", w.dispatch);
    w.run("UPDATE items SET status='planning' WHERE id='RCP-2'");
    w.run("DELETE FROM runs WHERE id='run_epic'");
    const ask = async (tool: string, args: object) =>
      expectOk(await w.h.call(tool, { id: 'RCP-1', ...args })).structured.run_id;
    const parent_run_id = await ask('claim_lead', { agent_label: 'producer' });
    const child = await ask('start_run', { parent_run_id, dispatch: 'verifier' });
    await w.pass(3);
    const id = w.get('SELECT id FROM dispatches WHERE run_id=?', child)!.id as string;
    const end_reason = "Requested workers can't use cloud boxes yet";
    expect(w.row(id)).toMatchObject({ outcome: 'interrupted', end_reason });
    const told = "SELECT count(*) AS n FROM events WHERE type='run.ended' AND instr(data,?)";
    expect(w.get(told, child)!.n).toBe(1);
    expect([w.cloud(), w.failures()]).toEqual([[], 0]);
  });
});

const CAPACITY =
  'rpc error: code = ResourceExhausted desc = failed to create devbox: per-user devbox limit reached (3). Remove unused devboxes or ask your Namespace administrator to increase the limit, then retry (rid=abc1)\n';
const taken = (name: string) =>
  `rpc error: code = AlreadyExists desc = failed to create devbox: devbox name "${name}" already exists (rid=abc1)\n`;

describe('a box that is not created', () => {
  it('goes back to the queue without capacity, and the runner asks again only when Docket offers it (G14)', async () => {
    const w = await world();
    w.placing = true;
    w.setCloud({ create: { made: false, exit: 1, err: CAPACITY } });
    await w.pass(9);
    expect(w.row()).toMatchObject({ state: 'queued', reason: 'No box capacity', box_hours: 0 });
    expect([w.of('claim').length, w.count('create')]).toEqual([1, 1]);
    w.setCloud({});
    await w.pass(12);
    const [first, second] = w.of('claim').map((one) => one.body.idempotency_key);
    expect(second).not.toBe(first);
    expect(w.count('create')).toBe(2);
    expect(w.row().state).toBe('working');
  });

  it('knows the names it has given up: a box that turns up before the next try is deleted', async () => {
    const w = await world();
    w.placing = true;
    w.setCloud({ create: { made: false, exit: 1, err: 'connection lost' } });
    for (let i = 0; i < 60 && !w.of('requeue').length; i++) await w.pass(1);
    w.setCloud({});
    w.addBox();
    await w.pass(25);
    expect(w.of('claim')).toHaveLength(2);
    expect([w.count('create'), w.boxes()]).toEqual([2, [w.box]]);
    expect(w.row().state).toBe('working');
  });

  it('ends when the provider refuses it', async () => {
    const w = await world();
    w.setCloud({ create: { made: false, exit: 1, err: taken(w.box) } });
    await w.pass(8);
    expect(w.row()).toMatchObject({ outcome: 'failed', end_reason: 'Box create refused' });
    expect([w.row().box_hours, w.failures(), w.count('create')]).toEqual([0, 1, 1]);
  });

  it('goes back to the queue after an unclear create, and a box that turns up late is deleted', async () => {
    const w = await world();
    w.setCloud({ create: { made: false, exit: 1, err: 'connection lost' } });
    await w.pass(10);
    expect(w.row().state).toBe('starting');
    w.addBox();
    await w.pass(20);
    expect(w.boxes()).toEqual([]);
    expect(w.names()).not.toContain('requeue');
    await w.pass(40);
    expect(w.of('requeue')[0]!.body.reason).toBe('Box create unclear');
    expect(w.names().filter((one) => one === 'box:created')).toEqual([]);
  });
});

describe('a box that is not prepared', () => {
  it('may get its Node from its own setup command', async () => {
    const w = await world();
    w.plan.check = [new Error('no node')];
    await w.beat();
    expect([w.count('setup'), w.row().state]).toEqual([1, 'working']);
  });

  const git = 'SSH worker could not get eps5000/recipes. Check Git access on that machine.';
  it.each<[string, Record<string, unknown>, object, RegExp, number]>([
    ['it never answers', { check: unreachable() }, {}, /^Box prepare failed$/, 1],
    ['it has no Node or Git', { check: new Error('no node') }, {}, /Node.*Git/, 1],
    ['its setup command fails', {}, { setup: { exit: 1 } }, /^The setup command of the cloud/, 1],
    ['Git refuses the repository', { prepare: refusedByGit(git) }, {}, /could not get eps5000/, 0],
    ['the connection breaks', { prepare: new Error('lost') }, {}, /^Box prepare failed$/, 1],
    ['it is another box', { markBox: { result: 'refused' } }, {}, /^Box prepare failed$/, 1],
  ])('is deleted when %s', async (what, plan, cloud, reason, failures) => {
    const short = what === 'it never answers' && { prepare: 1_000 };
    const w = await world({ loop: { boxTimes: { ...short } } });
    Object.assign(w.plan, plan);
    w.setCloud(cloud);
    await w.beat();
    await w.pass(8);
    expect(w.row()).toMatchObject({ outcome: 'failed', box_state: 'deleted' });
    expect(w.row().end_reason).toMatch(reason);
    expect(w.of('end')[0]!.body.counts_for).toBe(failures ? undefined : 'ticket');
    expect([w.failures(), w.count('create'), w.agents.length]).toEqual([failures, 1, 0]);
    expect(w.count('setup')).toBeLessThanOrEqual(1);
    expectClosed(w);
  });
});

const NO_START = /^Worker could not start$/;
const NO_DOCKET = /Docket connection did not start/;
it.each<[string, (w: World) => void, RegExp, string?]>([
  ['its agent is unknown', () => {}, NO_START],
  ['its bridge does not open', (w) => (w.plan.openBridge = new Error('closed')), NO_DOCKET],
  ['its agent does not start', (w) => (w.plan.start = new Error('x')), NO_START],
  ['it does not answer', (w) => (w.plan.start = 'hang'), NO_START],
  ['its session is refused', (w) => w.fault('session', 500, 9), /not record/, 'interrupted'],
])('finishes a launch and never repeats it when %s', async (what, arrange, reason, run) => {
  const unknown = what === 'its agent is unknown' && { agents: [] };
  const w = await world({ loop: { boxTimes: { launch: 1500 }, ...unknown } });
  arrange(w);
  await w.beat();
  await w.pass(8);
  expect(w.row()).toMatchObject({ outcome: 'failed', box_state: 'deleted' });
  expect(w.row().end_reason).toMatch(reason);
  expect(w.did().filter((one) => one === 'openBridge').length).toBeLessThanOrEqual(1);
  expect(w.did().filter((one) => one === 'finish')).toHaveLength(1);
  // A run that was never bound is released; nobody will work it.
  expect(w.get("SELECT id FROM runs WHERE item_id='RCP-2' AND state='open'")).toBeUndefined();
  if (run) expect(w.get("SELECT state FROM runs WHERE item_id='RCP-2'")!.state).toBe(run);
  expectClosed(w);
});

it.each<[string, object, number]>([
  ['finish finds work', { result: 'done', stopped: true, clean: false }, 1],
  ['finish gets no proof', { result: 'unclear', stopped: false, clean: false }, 3],
  ['another box answers', { result: 'refused', stopped: false, clean: false }, 3],
])('keeps a box until somebody removes it when %s', async (_, answer, tries) => {
  const w = await begun();
  w.plan.finish = () => ({ ...answer, launch_id: w.agents[0]!.args.launchId });
  await w.finishRun();
  // Docket's own pass runs every minute too, as its timer does in use (DKT-725).
  for (let i = 0; i < 12; i++) {
    await w.pass(1);
    runDispatcherPass(w.server.runtime.write, w.server.runtime.config);
  }
  expect(w.did().filter((one) => one === 'finish')).toHaveLength(tries);
  expect([w.boxes(), w.count('delete'), w.count('stop')]).toEqual([[w.box], 0, 1]);
  const told = w.sent.filter((one) => String(one.body.reason).startsWith('Box kept'));
  expect(told).toHaveLength(1);
  expect(w.row()).toMatchObject({ outcome: 'ended', box_state: 'created' });
  expect(w.record().closed).toBe(false);
  w.removeBox();
  await w.pass(22);
  expect(w.row().box_state).toBe('deleted');
  expectClosed(w);
});

/** Brings the worker to a step that stays under way. */
async function hold(w: World, step: string) {
  const inCloud = ['create', 'reach', 'setup'].includes(step);
  if (['working', 'finish'].includes(step)) await w.beat();
  if (step === 'working') return;
  if (inCloud) w.setCloud({ [step]: { wait: true } });
  else w.plan[step] = ['hang'];
  if (step === 'finish') await w.finishRun();
  await w.beat(false);
  await until(() => (inCloud ? w.count(step) === 1 : w.did().includes(step)));
}

it.each(['create', 'reach', 'setup', 'prepare', 'markBox', 'start', 'working'])(
  'a ticket canceled during %s is interrupted, its box deleted (G31)',
  async (step) => {
    const w = await world();
    await hold(w, step);
    w.cancel();
    if (step === 'working') expect(w.runState()).toBe('interrupted');
    w.server.clock.advance(1000);
    await w.heartbeat();
    if (step === 'create') {
      // A create that is cut off would cost 30 minutes of looking for its box.
      await new Promise((done) => setTimeout(done, 300));
      expect(w.boxes()).toEqual([w.box]);
      expect(w.record()).toMatchObject({ want: 'end', by: 'ticket', create: 'sent' });
      w.go();
    }
    const asked = Date.now();
    await w.settle();
    expect(Date.now() - asked).toBeLessThan(5_000);
    await w.pass(8);
    // Docket has ended the run as well: the ticket's reason comes first.
    expect(w.row()).toMatchObject({ outcome: 'interrupted', end_reason: 'Ticket canceled' });
    expect([w.failures(), w.count('create')]).toEqual([0, 1]);
    expectClosed(w);
  },
);

it.each(['prepare', 'start', 'working'])(
  'a worker stopped by its owner during %s is interrupted, its box deleted (G31)',
  async (step) => {
    const w = await world();
    await hold(w, step);
    w.ownerStops();
    await w.pass(8);
    expect(w.row()).toMatchObject({ outcome: 'interrupted', end_reason: 'Stopped by the owner' });
    expect([w.failures(), w.count('create')]).toEqual([0, 1]);
    expectClosed(w);
  },
);

describe('the reason of an end', () => {
  const CANCELED: Record<string, (w: World) => Promise<void>> = {
    'its launch fails': (w) => {
      w.plan.start = () => {
        w.cancel();
        throw new Error('x');
      };
      return w.beat();
    },
    'its link is lost': (w) =>
      w
        .beat()
        .then(() => void w.cancel())
        .then(() => w.link('link_lost')),
    'its agent ends': (w) =>
      w
        .beat()
        .then(() => void w.cancel())
        .then(() => w.link('ended')),
    'its box is refused': (w) => {
      w.setCloud({ create: { made: false, exit: 1, err: taken(w.box) } });
      return w.beat().then(() => void w.cancel());
    },
  };
  it.each(Object.keys(CANCELED))(
    'is the canceled ticket, also when no heartbeat has seen that and %s (G31)',
    async (how) => {
      const w = await world();
      await CANCELED[how]!(w);
      await w.settle();
      const read = vi.spyOn(w.server.runtime.services.items, 'get');
      for (let i = 0; i < 8; i++) {
        // The heartbeat's own look at the ticket fails.
        read.mockImplementationOnce(notNow);
        await w.pass(1);
      }
      read.mockRestore();
      expect(w.row()).toMatchObject({ outcome: 'interrupted', end_reason: 'Ticket canceled' });
      expect(w.failures()).toBe(0);
    },
  );

  it('waits for the proof that all work is safe: an owner stop does not cut that short', async () => {
    const w = await world();
    await hold(w, 'finish');
    w.ownerStops();
    await w.heartbeat();
    await new Promise((done) => setTimeout(done, 200));
    expect(w.record().by).toBe('owner');
    expect(w.steps.at(-1)!.args.signal!.aborted).toBe(false);
  });
});

describe('a runner that stops and starts again (G1)', () => {
  it.each<[string, object]>([
    ['create', { state: 'queued', reason: 'Runner restarted' }],
    ['reach', { outcome: 'failed', end_reason: 'Runner restarted' }],
    ['prepare', { outcome: 'failed', end_reason: 'Runner restarted' }],
    ['start', { outcome: 'failed', end_reason: 'Runner restarted' }],
    ['working', { outcome: 'failed', end_reason: 'Runner restarted' }],
    ['finish', { outcome: 'ended', end_reason: 'The run ended in Docket' }],
  ])('during %s asks with a heartbeat first, ends and repeats nothing', async (step, expected) => {
    const w = await world();
    await hold(w, step);
    const answered = w.record();
    const before = w.sent.length;
    w.fault('heartbeat', 'unsent');
    await w.restart();
    // The closing runner passed no answer on: the step is still the saved one.
    if (step !== 'working') expect(w.record().step).toEqual(answered.step);
    w.go();
    // Until its own heartbeat has an answer, nothing else is said about this box.
    await w.settle();
    await w.beat();
    const heard = w.sent
      .slice(before)
      .filter((one) => JSON.stringify([one.id, one.body]).includes(w.dispatch))
      .map((one) => [one.name, one.body.machines]);
    expect(heard).toEqual([['heartbeat', []]]);
    await w.pass(step === 'create' ? 40 : 9);
    expect(w.row()).toMatchObject(expected);
    const launched = ['working', 'finish'].includes(step) ? 1 : 0;
    expect([w.count('create'), w.agents.length]).toEqual([1, launched]);
    expectClosed(w);
  });

  it('between its two files sends no claim for the record, and the dispatch is offered again', async () => {
    const w = await world();
    await w.restart(async () => {
      const store = await w.openStore();
      await store.start(w.server.clock.now().getTime());
      const record = { dispatchId: w.dispatch, claimAttempt: 1, boxName: w.box };
      await store.begin({ ...record, provider: 'namespace' });
      await store.close();
    });
    await w.settle();
    expect([w.of('claim'), w.record().closed]).toEqual([[], true]);
    w.placing = true;
    await w.pass(1);
    expect(w.row().state).toBe('working');
  });

  it('names a box whose record is gone in its log', async () => {
    const w = await begun();
    await w.restart(() => rmSync(w.recordFile));
    await w.settle();
    expect(w.logs.join('\n')).toMatch(new RegExp(`${w.box}.*record`));
  });

  it.each(['a claim', 'a look at the ticket'])('closes while %s has no answer', async (what) => {
    const w = await world();
    const asked = fetch;
    let hangs = false;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (!String(init.body).includes('get_item')) return asked(url, init);
      hangs = true;
      return new Promise(() => {});
    });
    if (what === 'a claim') w.fault('claim', 'hang');
    const beat = w.beat(false);
    if (what !== 'a claim') await beat.then(w.settle).then(w.heartbeat);
    await until(() => (what === 'a claim' ? w.names().includes('claim') : hangs));
    const started = Date.now();
    await w.restart();
    expect(Date.now() - started).toBeLessThan(3_000);
    await beat;
  });

  it('replays a claim without an answer, and ends it', async () => {
    const w = await world();
    w.fault('claim', 'lost', 99);
    await w.beat();
    await w.restart();
    w.healed();
    await w.pass(2);
    const claims = w.of('claim').map((one) => JSON.stringify(one.body));
    expect(claims.length).toBeGreaterThan(1);
    expect(new Set(claims).size).toBe(1);
    expect(w.row()).toMatchObject({ outcome: 'failed', end_reason: 'Runner restarted' });
    expect(w.cloud()).toEqual([]);
  });
});

describe('what Docket hears', () => {
  it('gets every report again with the same key and body until it has answered (G7)', async () => {
    const w = await world();
    w.fault('claim', 'lost');
    w.fault('end', 'unsent', 2);
    w.fault('box:deleted', 'lost', 2);
    w.fault('box:created', 'unsent');
    await w.pass(2);
    await w.finishRun();
    await w.pass(12);
    for (const [name, times] of [
      ['claim', 2],
      ['end', 3],
      ['box:deleted', 3],
    ] as const) {
      const bodies = w.of(name).map((one) => JSON.stringify(one.body));
      expect([name, bodies.length, new Set(bodies).size]).toEqual([name, times, 1]);
    }
    expect(w.of('box:created')).toHaveLength(1); // G27: best effort
    expect(w.row()).toMatchObject({ outcome: 'ended', box_state: 'deleted' });
    expectClosed(w);
  });

  it('gets "working" again with the next heartbeat (G13)', async () => {
    const w = await world();
    w.fault('state:working', 'unsent', 2);
    await w.beat();
    expect(w.row().state).toBe('starting');
    await w.pass(2);
    const bodies = w.of('state:working').map((one) => JSON.stringify(one.body));
    expect([bodies.length, new Set(bodies).size]).toEqual([3, 1]);
    expect(w.row().state).toBe('working');
  });

  it('never gets a late "working" after the end', async () => {
    const w = await world();
    w.fault('state:working', 503, 99);
    w.fault('end', 'unsent', 2);
    await w.beat();
    await w.finishRun();
    await w.pass(8);
    expect(w.names().lastIndexOf('state:working')).toBeLessThan(w.names().indexOf('end'));
    expect(w.row().outcome).toBe('ended');
  });

  it('never hears the lease token in a reason, and the log and the record never hold it (G5, G32)', async () => {
    const w = await world();
    let lease = '';
    w.plan.prepare = () => {
      lease = w.saved()[0]!.lease!;
      w.setCloud({ delete: { exit: 1, err: `${'no '.repeat(90)}${lease}` } });
      throw refusedByGit(`Git said no to ${lease}`);
    };
    await w.beat();
    await w.pass(3);
    expect(lease).toMatch(/^[a-f0-9]{64}$/);
    expect(w.record().reason).toMatch(/^Git said no to /);
    expect(w.logs.join('\n')).toMatch(/Box delete unclear/);
    // The log cuts a long answer off, and half a token is too much as well.
    const half = lease.slice(0, 20);
    expect(w.logs.join('\n') + readFileSync(w.recordFile, 'utf8')).not.toContain(half);
    for (const one of w.sent) expect(String(one.body.reason)).not.toContain(half);
  });

  it('is believed only when it says that the run is over (G9)', async () => {
    const w = await begun();
    const read = w.server.runtime.services.items;
    const refuse = vi.spyOn(read, 'get').mockImplementation(notNow);
    await w.pass(2);
    expect(w.did()).not.toContain('finish');
    refuse.mockRestore();
    w.run("UPDATE runs SET state='failed' WHERE id=?", w.row().run_id);
    await w.pass(8);
    expect(w.row()).toMatchObject({ outcome: 'failed', end_reason: 'The run ended in Docket' });
  });

  it('is not asked twice whether a run has finished (G9)', async () => {
    const w = await begun();
    const read = vi.spyOn(w.server.runtime.services.items, 'get');
    w.plan.finish = () => {
      read.mockImplementation(notNow);
      const { launchId: launch_id } = w.agents[0]!.args;
      return { result: 'done', launch_id, stopped: true, clean: true };
    };
    await w.finishRun();
    await w.pass(1);
    read.mockRestore();
    expect(w.row().outcome).toBe('ended');
  });

  it.each(['prepare', 'working'])(
    'has taken the worker away during %s: the runner cleans up and ends nothing',
    async (step) => {
      const w = await world();
      await hold(w, step);
      w.run("UPDATE dispatches SET state='lost' WHERE id=?", w.dispatch);
      await w.pass(8);
      const reports = w.names().filter((one) => /^(end|requeue|box:deleted)$/.test(one));
      expect(reports).toEqual(['box:deleted']);
      expect(w.did().includes('finish')).toBe(step === 'working');
      expectClosed(w);
    },
  );

  it('refuses an old heartbeat: the next claim of the same dispatch goes on', async () => {
    const w = await world();
    w.placing = true;
    w.setCloud({ create: { made: false, exit: 1, err: CAPACITY } });
    await w.pass(1);
    w.fault('heartbeat', 'unsent', 99);
    await w.pass(7);
    expect(w.row().state).toBe('queued');
    w.setCloud({});
    for (let i = 0; i < 20 && w.of('claim').length < 2; i++) await w.pass(1);
    expect(w.of('claim')).toHaveLength(2);
    w.healed();
    await w.pass(1);
    expect(w.record().custody).toBe('held');
    expect(w.row().state).toBe('working');
  });
});

describe('the offer', () => {
  it('names its machine, and a claim for another one is refused before anything is made (G38)', async () => {
    const w = await world();
    w.placing = true;
    w.machine('box2', 'box', 1);
    w.fault('claim', () => {
      w.run("UPDATE dispatches SET machine_id='wm_box2' WHERE id=?", w.dispatch);
    });
    await w.beat();
    expect(w.of('claim')[0]!.body.machine_id).toBe('wm_box');
    expect([w.cloud(), w.saved(), w.record().closed]).toEqual([[], [], true]);
    await w.pass(1);
    const [first, second] = w.of('claim').map((one) => one.body);
    expect(second!.machine_id).toBe(w.get('SELECT machine_id FROM dispatches')!.machine_id);
    expect(second!.idempotency_key).not.toBe(first!.idempotency_key);
    expect(w.row().state).toBe('working');
  });

  it('of an older Docket names no machine: its box is not run as another machine', async () => {
    const w = await world();
    w.edit.wait = (answer) => ({ ...answer, machine: undefined });
    await w.beat();
    expect([w.steps, w.cloud(), w.row().outcome]).toEqual([[], [], 'failed']);
  });

  it('of an older Docket after a rollback: a parked worker on This PC is still replayed', async () => {
    const w = await begun({ pc: true, loop: { boxes: undefined } });
    await w.pass(1);
    w.run("UPDATE runs SET state='parked' WHERE id=?", w.row().run_id);
    await w.pass(1);
    w.fault('claim', (body) => ('machine_id' in body ? 400 : undefined), 99);
    await w.restart();
    await w.pass(1);
    expect(w.beatOf()).toMatchObject({ dispatch_id: w.dispatch });
  });

  it.each([
    ['are switched off', { loop: { boxes: undefined } }],
    ['are in use by another runner', { locked: true }],
  ])('is never one of a box while boxes %s, and This PC works as before', async (_, options) => {
    const w = await begun({ pc: true, ...options });
    await w.pass(2);
    const asked = w.sent.filter((one) => ['wait', 'heartbeat', 'claim'].includes(one.name));
    expect(asked.map((one) => one.headers.get('x-docket-runner-boxes'))).toEqual(
      asked.map(() => null),
    );
    expect([w.cloud(), w.did()]).toEqual([[], []]);
    expect(w.of('claim')[0]!.body.machine_id).toBe('wm_pc');
    expect(w.row().state).toBe('working');
  });
});

describe('the worker at work (G43)', () => {
  it('gets its brief before any message', async () => {
    const w = await world();
    let go = () => {};
    w.fault('state:working', () => new Promise<void>((done) => (go = done)));
    w.message('Rebase first');
    await w.beat(false);
    await until(() => w.names().includes('state:working'));
    await w.heartbeat();
    await new Promise((done) => setTimeout(done, 200));
    go();
    await w.settle();
    expect(w.prompts[0]).not.toBe('Rebase first');
  });

  it('has its run renewed, its output shown and every message delivered once', async () => {
    const w = await begun();
    w.fault('messages:ack', 'lost');
    w.agents[0]!.args.onUpdate!('acp_1', { text: 'tests are green' });
    w.message('Rebase first');
    w.agents[0]!.idle();
    await w.pass(1);
    await until(() => w.prompts.includes('Rebase first'));
    w.agents[0]!.idle();
    await w.pass(2);
    expect(w.row().last_output).toBe('tests are green');
    expect(w.toolCalls.filter((one) => one === 'heartbeat').length).toBeGreaterThanOrEqual(2);
    expect(w.prompts.filter((one) => one === 'Rebase first')).toHaveLength(1);
    expect(w.get("SELECT state FROM worker_messages WHERE id='msg_one'")!.state).toBe('delivered');
    // Docket's own prompt after a turn that ended without finish or park.
    expect(w.prompts.filter((one) => one.startsWith('Your turn ended.'))).toHaveLength(1);
  });

  it('is judged by the events of its own launch only', async () => {
    const w = await begun();
    w.link('ended', 'an-older-launch');
    w.link('heard');
    await w.pass(1);
    expect(w.row().state).toBe('working');
    expect(w.did()).not.toContain('finish');
    w.server.clock.advance(10_000);
    w.link('heard');
    await w.heartbeat();
    await w.settle();
    expect(w.record().lastContact).toBe(w.server.clock.now().getTime());
    w.link('link_lost');
    w.link('ended');
    await w.settle();
    await w.pass(8);
    const end_reason = 'The connection to the cloud box was lost';
    expect(w.row()).toMatchObject({ outcome: 'failed', end_reason });
  });

  it('is judged by an event that came before the answer to its launch, after that answer', async () => {
    const w = await world();
    w.fault('session', () => w.link('link_lost'));
    await w.beat();
    // The launch had its answer first, so its run is known and its box is finished.
    expect(w.record().runBound).toBe(true);
    await w.pass(8);
    expect(w.row().end_reason).toBe('The connection to the cloud box was lost');
    expect(w.agents).toHaveLength(1);
  });

  it.each([
    ['its agent ends by itself', 'ended', /^Agent ended$/],
    ['it parks', 'park', /^Parked workers on cloud boxes come later$/],
  ])('ends when %s', async (_, how, reason) => {
    const w = await begun();
    if (how === 'ended') w.link('ended');
    else w.run("UPDATE runs SET state='parked' WHERE id=?", w.row().run_id);
    await w.pass(8);
    expect(w.row()).toMatchObject({ outcome: 'failed', box_state: 'deleted' });
    expect(w.row().end_reason).toMatch(reason);
    expect(w.agents).toHaveLength(1);
    if (how === 'park') expect(w.runState()).not.toBe('parked');
  });

  it('counts as alive for three minutes after its last contact, then as exited', async () => {
    const w = await begun();
    w.plan.finish = { result: 'unclear', stopped: false, clean: false };
    w.link('heard');
    await w.settle();
    w.link('link_lost');
    await w.settle();
    w.server.clock.advance(3 * MIN - 1000);
    await w.heartbeat();
    expect(w.beatOf()!.process_state).toBe('alive');
    await w.settle();
    w.server.clock.advance(1000);
    await w.heartbeat();
    expect(w.beatOf()?.process_state ?? 'exited').toBe('exited');
  });
});

describe('a box never holds anybody else', () => {
  it.each(['create', 'prepare', 'start', 'finish'])(
    'a worker on This PC starts and has its heartbeat while %s hangs (G1)',
    async (step) => {
      const w = await world({ pc: true });
      w.placing = true;
      await hold(w, step);
      insertItem(w.db, { id: 'RCP-3', status: 'ready' });
      const started = Date.now();
      for (let i = 0; i < 3; i++) {
        w.server.clock.advance(30_000);
        await w.beat(false);
      }
      expect(Date.now() - started).toBeLessThan(4_000);
      const pc = w.get("SELECT id,state,process_state FROM dispatches WHERE item_id='RCP-3'")!;
      expect(pc).toMatchObject({ state: 'working', process_state: 'alive' });
      expect(w.beatOf()!.process_state).toBe('alive');
      expect(w.row().state).not.toBe('ended');
    },
  );

  it('an unusable record of the offered dispatch leaves it waiting, and the next ticket starts', async () => {
    const w = await world({ pc: true });
    w.placing = true;
    mkdirSync(join(w.recordFile, '..'), { recursive: true });
    writeFileSync(w.recordFile, '{');
    await w.restart();
    await w.settle();
    insertItem(w.db, { id: 'RCP-3', status: 'ready' });
    await w.pass(2);
    expect(w.row().state).toBe('queued');
    expect(w.of('claim')).toEqual([]);
    expect(w.get("SELECT state FROM dispatches WHERE item_id='RCP-3'")!.state).toBe('working');
  });

  it('an event that cannot be saved stops the calls of its box and nothing else', async () => {
    const w = await world({ pc: true });
    w.placing = true;
    await w.beat();
    const aside = `${w.recordFile}.aside`;
    renameSync(w.recordFile, aside);
    mkdirSync(w.recordFile);
    writeFileSync(join(w.recordFile, 'in-the-way'), '');
    await w.finishRun();
    insertItem(w.db, { id: 'RCP-3', status: 'ready' });
    await w.pass(8);
    const calls = w.cloud().length;
    await w.pass(12);
    expect(w.cloud()).toHaveLength(calls);
    expect(w.did()).not.toContain('finish');
    expect(w.names()).not.toContain('end');
    expect(w.boxes()).toEqual([w.box]);
    expect(w.logs.join('\n').match(new RegExp(`${w.box}: .*left alone`, 'g'))).toHaveLength(1);
    // Docket still sees the worker, so it starts no second one beside it.
    expect(w.beatOf()!.process_state).toBe('alive');
    expect(w.get("SELECT state FROM dispatches WHERE item_id='RCP-3'")!.state).toBe('working');

    w.placing = false;
    rmSync(w.recordFile, { recursive: true });
    renameSync(aside, w.recordFile);
    await w.restart();
    await w.pass(10);
    expect(w.row()).toMatchObject({ outcome: 'ended', box_state: 'deleted' });
    expectClosed(w);
  });
});
