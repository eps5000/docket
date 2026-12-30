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
import { boxName } from '@docket/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { workerLossSql } from '../../src/domain/dispatches.js';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { expectOk, startHarness } from '../contract/harness.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

// Nothing listens here: every request goes into the test's own app.
const URL_BASE = 'http://127.0.0.1:9';
const CAPABILITY = 'test_host_capability_1234567890123456';
const MIN = 60_000;
/** Docket's pass after every minute too, as in use, for cases that meet its supervision (DKT-725). */
const LIVE = { docket: true };
const tools = (path: string) => pathToFileURL(resolve('..', 'tools/docket-chats', path)).href;
// DKT-725: each virtual minute is real work (a heartbeat over HTTP, Docket's pass), and some
// tests drive 85 of them; under full-suite load they outgrow vitest's 5 s default.
vi.setConfig({ testTimeout: 30_000 });

type Client = {
  call(
    name: string,
    args: object,
  ): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>;
  createRunCredential(runId: string, args: object): Promise<{ digest: string }>;
  close(): Promise<void>;
};
type Loop = {
  dispatchOnce(): Promise<boolean>;
  heartbeat(): Promise<void>;
  /** Until no box has a call under way or an event that waits. */
  waitForBoxes?(): Promise<void>;
  /** DKT-700 (G42): what the sweep and the push turn may read. */
  boxRecords?(): { dispatchId: string; record: Record<string, unknown>; earlier: object[] }[];
  close(): Promise<void>;
};
type Args = {
  signal?: AbortSignal;
  launchId?: string;
  generation?: number;
  /** DKT-527: the work check's token, the dispatch it reads, and whether it wipes after. */
  token?: string | null;
  dispatch?: { id: string; project_key?: string };
  wipe?: boolean;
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
    sandbox?: object;
    pc?: boolean;
    /** Another runner holds the folder with the records. */
    locked?: boolean;
    loop?: {
      boxTimes?: object;
      boxes?: undefined;
      agents?: object[];
      boxHooks?: object;
      sweep?: boolean;
      credentials?: object;
    };
    /** DKT-527: a second box machine at another provider, with its own boxes. */
    older?: boolean;
    /** Docket's answers changed from the start, by the name of their request. */
    edit?: Record<string, (answer: object, body: Record<string, unknown>) => object>;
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
  if (options.sandbox)
    run(
      "INSERT INTO box_project_settings(id,machine_id,project_key,settings_json,version) VALUES ('wm_box_RCP','wm_box','RCP',?,1)",
      JSON.stringify(options.sandbox),
    );
  // DKT-527: the provider that a dispatch may have tried first, with a cloud of its own.
  const olderCloud = join(tmp.dir, 'older');
  if (options.older) {
    mkdirSync(join(olderCloud, 'boxes'), { recursive: true });
    const theirs = [process.execPath, fake[1]!, olderCloud];
    const older: Record<string, unknown> = { provider: 'older', list: [...theirs, 'list'] };
    for (const kind of ['create', 'reach', 'setup', 'stop', 'delete'])
      older[kind] = [...theirs, kind, '{name}'];
    run(
      "INSERT INTO worker_machines (id,name,kind,config_json,slots,sort,state,hourly_price_usd,weekly_cap_usd) VALUES ('wm_older','Older','box',?,1,1,'ready',0.25,100)",
      JSON.stringify({ ...older, ...place }),
    );
    // It comes first, so that a dispatch tries it before the other.
    run("UPDATE worker_machines SET sort=2 WHERE id='wm_box'");
  }
  // Docket adds This PC by itself when there is none.
  machine('pc', 'local', 9, options.pc ? 'ready' : 'not_working');

  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const createClient = createRequire(import.meta.url)(script) as (options: object) => Client;
  const store = join(tmp.dir, 'private');

  const sent: Sent[] = [];
  /** Changes an answer of Docket, by the name of its request. */
  const edit: Record<string, (answer: object, body: Record<string, unknown>) => object> = {
    ...options.edit,
  };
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
    return Response.json(edit[name]((await response.json()) as object, body));
  };

  const steps: { step: string; args: Args }[] = [];
  let twice = 0;
  /** How many provider commands had been sent when each finish was proven. */
  const finishedAt: number[] = [];
  const readCalls = () => {
    try {
      return readFileSync(join(cloud, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  /** What a step does instead of working: an error, an answer, a function, or 'hang' until stopped. */
  const plan: Record<string, unknown> = {};
  const prompts: string[] = [];
  const toolCalls: string[] = [];
  const cancels: string[] = [];
  const agents: ReturnType<typeof makeAgent>[] = [];
  let worker: Client | undefined;
  function makeAgent(args: Args) {
    let alive = true;
    let endTurn = () => {};
    const agent = {
      alive: () => alive,
      args,
      idle: () => endTurn(),
      /** ACP session/cancel: the turn ends at once. */
      cancel() {
        cancels.push(prompts.at(-1) ?? '');
        endTurn();
        return Promise.resolve();
      },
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
      if (typeof next === 'function') return (await (next as () => unknown)()) ?? normal();
      return next ?? normal();
    };
    let current: ReturnType<typeof makeAgent> | undefined;
    return {
      check: (args: Args) => step('check', args, () => ({ node: 'v22.12.0', git: 'git 2' })),
      /** DKT-527: the read-only work check; it stops nothing and removes nothing. */
      checkWork: (args: Args) => step('checkWork', args, () => ({ clean: true })),
      prepare: (args: Args) => step('prepare', args, () => `/work/${kind}`),
      markBox: (args: Args) => step('markBox', args, () => ({ result: 'done' })),
      // DKT-451: what this PC hands the machine for one launch.
      handOver: (args: Args) => step('handOver', args, () => undefined),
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
              // As mcp-stdio.cjs: the bridge answers this one itself (DKT-531).
              if (name === 'create_run_credential')
                return client.createRunCredential((input as { run_id: string }).run_id, input);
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
          // DKT-700: never two agents on one box. One that still runs there is counted.
          if (kind === 'box' && agents.some((one) => one.alive())) twice++;
          current = makeAgent(args);
          if (kind === 'box') agents.push(current);
          return current;
        }),
      finish: (args: Args) =>
        step('finish', args, async () => {
          // The box stops every agent of the dispatch, also one of an adapter from before a restart.
          for (const one of kind === 'box' ? agents : [current]) await one?.close();
          finishedAt.push(readCalls().length);
          return { result: 'done', launch_id: args.launchId, stopped: true, clean: true };
        }),
      savedRun() {
        if (kind === 'box') steps.push({ step: 'savedRun', args: {} as Args });
        // null: finish brought no credential back.
        if (plan.savedRun === null) return Promise.resolve(null);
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
  // Each start of the runner builds its adapters anew, as a real restart does.
  const start = () =>
    createDispatchLoop({
      baseUrl: URL_BASE,
      hostCapability: CAPABILITY,
      home: tmp.dir,
      agents: [{ name: 'fake', command: 'none' }],
      bridgePath: script,
      workerBranchOwner: 'eps5000',
      machines: { local: onMachine('pc'), box: onMachine('box') },
      fetchImpl,
      clock: { now: () => server.clock.now().getTime() },
      log: (line: string) => logs.push(line),
      boxes: true,
      // DKT-527: the sweep lists every provider; the tests of the sweep switch it on.
      sweep: false,
      // DKT-757: an idle check lists the provider too; these tests count every provider call.
      machineChecks: false,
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
    cancels,
    addOlderBox: () => writeFileSync(join(olderCloud, 'boxes', w.box), ''),
    olderBoxes: () => readdirSync(join(olderCloud, 'boxes')),
    setOlder: (value: object) =>
      writeFileSync(join(olderCloud, 'plan.json'), JSON.stringify(value)),
    olderCalls: () => {
      try {
        return readFileSync(join(olderCloud, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
      } catch {
        return [];
      }
    },
    /** A box that turns up with a Docket name. */
    addNamed: (name: string) => writeFileSync(join(cloud, 'boxes', name), ''),
    logs,
    dispatch,
    box: boxName(dispatch, server.runtime.secrets.instanceId()),
    /** DKT-750: a name of this Docket's instance. */
    named: (id: string) => boxName(id, server.runtime.secrets.instanceId()),
    recordFile: boxRecordPath(folder, dispatch),
    recordOf: (id: string) => boxRecordPath(folder, id),
    settle,
    /** Docket goes on offering work; otherwise a test sees its first dispatch only. */
    placing: false,
    heartbeat: () => loop.heartbeat(),
    boxRecords: () => loop.boxRecords?.() ?? [],
    fault(name: string, fault: Fault, times = 1) {
      faults.push({ name, fault, times });
    },
    healed: () => faults.splice(0),
    names: (id = dispatch) => sent.filter((one) => one.id === id).map((one) => one.name),
    of: (name: string) => sent.filter((one) => one.name === name && one.id === dispatch),
    did: () => steps.map((one) => one.step).filter((one) => !one.startsWith('pc:')),
    /** The commands that the provider got, in order. */
    cloud: readCalls,
    /** Starts of an agent while another one still ran on the box. */
    twice: () => twice,
    finishedAt,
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
    /** With docket, Docket's own pass runs after every minute too, as its timer does in use. */
    async pass(minutes: number, { docket = false } = {}) {
      for (let i = 0; i < minutes; i++) {
        server.clock.advance(MIN);
        await w.beat();
        if (docket) docketPass();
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
    /** Docket sends no stop for a box before DKT-687: the test adds it to one heartbeat's answer. */
    ownerStops(reason = 'Stopped by the owner') {
      const instructions = [{ action: 'stop', dispatch_id: dispatch, reason }];
      edit.heartbeat = (answer) => {
        delete edit.heartbeat;
        return { ...answer, instructions };
      };
    },
    /** The worker parks its own run, until the given minutes have passed. */
    async parkRun(reason = 'Waiting for the review', minutes = 30, id = dispatch, ends = true) {
      const until = new Date(server.clock.now().getTime() + minutes * MIN).toISOString();
      const run_id = w.row(id).run_id;
      const parked = await worker!.call('park_run', { run_id, reason, waiting_on: { until } });
      expect(parked.isError, JSON.stringify(parked)).toBeFalsy();
      if (ends) agents.at(-1)?.idle(); // The agent ends the turn in which it parked.
    },
    pause: (paused = true) =>
      server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'projects.pause', args: { key: 'RCP' } },
        (write) =>
          paused
            ? server.runtime.services.projects.pause(write, { key: 'RCP', reason: 'Not now' })
            : server.runtime.services.projects.resume(write, { key: 'RCP' }),
      ),
    message: (body: string, id = dispatch) =>
      run(
        "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES ('msg_one',?,'producer',?,'queued',?)",
        id,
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
/**
 * DKT-730: the runner's own end is the one kept, and the planner reads it as a loss, so the next
 * start takes over its branch (placed once the box slot is free; dkt413-supervision places one).
 */
function expectOwnEnd(w: World, outcome: string, reason: RegExp) {
  expect(w.row()).toMatchObject({ state: 'ended', outcome });
  expect(w.row().end_reason).toMatch(reason);
  expect(w.get("SELECT count(*) AS n FROM dispatches WHERE state='lost'")!.n).toBe(0);
  const loss = `SELECT ${workerLossSql('d', 'r')} AS loss FROM dispatches d JOIN runs r ON r.id = d.run_id WHERE d.id = ?`;
  expect(w.get(loss, w.dispatch)).toEqual({ loss: 1 });
  expect(w.agents).toHaveLength(1);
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
    // G27: one "created". DKT-527: one "prepared" once it is marked. G13: "working" after the
    // launch. The box goes after the end.
    expect(w.names().filter((one) => /^(box|state|end|requeue)/.test(one))).toEqual([
      'box:created',
      'box:prepared',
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

  it('a worker that a producer requested works on a box at its own commit, and binds its run (G30)', async () => {
    const w = await world();
    w.placing = true;
    const { id, child } = await requested(w);
    await w.pass(3);
    expect(w.row(id)).toMatchObject({ state: 'working', run_id: child });
    const prepared = w.steps.find((one) => one.step === 'prepare')!.args as Args & {
      dispatch: { id: string };
    };
    expect(prepared.dispatch.id).toBe(id);
    // Its run exists already: it is bound to the session, never claimed.
    expect(w.toolCalls).not.toContain('claim_lead');
    expect(w.toolCalls).toContain('create_run_credential');
    expect(w.get('SELECT count(*) AS n FROM worker_sessions WHERE dispatch_id=?', id)!.n).toBe(1);
    expect(w.twice()).toBe(0);
  });

  it('a parked requested worker that ends needs no credential of its run: its end closes the child run (f)', async () => {
    const w = await world();
    w.placing = true;
    const { id, child } = await requested(w);
    await w.pass(3);
    await w.parkRun('Waiting for the review', 30, id);
    await w.pass(8);
    expect(w.row(id).state).toBe('parked');
    // Woken, its new box can't be made: it ends while its run is parked.
    w.message('Look again', id);
    w.setCloud({ create: { made: false, exit: 1, err: 'no\n' } });
    await w.pass(4);
    expect(w.names(id)).toContain('end');
    expect(w.did()).not.toContain('savedRun');
    await w.pass(4);
    expect(w.get('SELECT state FROM runs WHERE id=?', child)!.state).not.toBe('open');
  });

  it('a requested worker whose launch had no answer is not bound before its end: the end closes its run (o)', async () => {
    const w = await world();
    w.placing = true;
    const { id, child } = await requested(w);
    w.fault('session', 'unsent', 3);
    w.plan.savedRun = null;
    await w.pass(20);
    expect(w.names(id)).toContain('end');
    const binds = w.sent.filter(
      (one) =>
        one.id === id && one.name === 'session' && /:bind$/.test(String(one.body.idempotency_key)),
    );
    expect(binds).toEqual([]);
    w.placing = true;
    await w.pass(3);
    expect(['open', 'parked']).not.toContain(
      w.get('SELECT state FROM runs WHERE id=?', child)!.state,
    );
  });

  it('a requested worker whose box was not made goes back to the queue with its own run (G30)', async () => {
    const w = await world();
    w.placing = true;
    w.setCloud({ create: { made: false, exit: 1, err: CAPACITY } });
    const { id, child } = await requested(w);
    await w.pass(9);
    expect(w.row(id)).toMatchObject({ state: 'queued', run_id: child });
    expect(w.get('SELECT state FROM runs WHERE id=?', child)!.state).toBe('open');
  });
});

/** A verifier that the epic's producer asks for, while RCP-2 has no worker. */
async function requested(w: World) {
  w.run("UPDATE dispatches SET state='ended' WHERE id=?", w.dispatch);
  w.run("UPDATE items SET status='planning' WHERE id='RCP-2'");
  w.run("DELETE FROM runs WHERE id='run_epic'");
  const ask = async (tool: string, args: object) =>
    expectOk(await w.h.call(tool, { id: 'RCP-1', ...args })).structured.run_id as string;
  const parent_run_id = await ask('claim_lead', { agent_label: 'producer' });
  const child = await ask('start_run', { parent_run_id, dispatch: 'verifier' });
  const id = w.get('SELECT id FROM dispatches WHERE run_id=?', child)!.id as string;
  return { id, child };
}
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

it.each(['prepare', 'start'])(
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
  // DKT-700: a restart no longer ends the worker. A cut prepare costs its box, a cut create is looked for.
  it.each<[string, object, number, number]>([
    ['create', { state: 'working' }, 2, 1],
    ['reach', { state: 'working' }, 2, 1],
    ['prepare', { state: 'working' }, 2, 1],
    ['start', { state: 'working' }, 1, 1],
    ['working', { state: 'working' }, 1, 2],
    ['finish', { outcome: 'ended', end_reason: 'The run ended in Docket' }, 1, 1],
  ])(
    'during %s asks with a heartbeat first, and goes on',
    async (step, expected, creates, starts) => {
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
      await w.pass(step === 'create' ? 45 : 12, LIVE);
      expect(w.row()).toMatchObject(expected);
      expect([w.count('create'), w.agents.length, w.twice()]).toEqual([creates, starts, 0]);
      if (step === 'finish') expectClosed(w);
    },
  );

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
    await w.pass(1, LIVE);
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

  it('replays a claim without an answer, and goes on', async () => {
    const w = await world();
    w.fault('claim', 'lost', 99);
    await w.beat();
    await w.restart();
    w.healed();
    await w.pass(2, LIVE);
    const claims = w.of('claim').map((one) => JSON.stringify(one.body));
    expect(claims.length).toBeGreaterThan(1);
    expect(new Set(claims).size).toBe(1);
    await w.pass(3, LIVE);
    expect(w.row().state).toBe('working');
    expect(w.count('create')).toBe(1);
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
    // DKT-750: without its Docket's instance, the runner could only make names of no instance.
    [
      'wait for a Docket that names its instance (an older Docket)',
      { edit: { machines: (answer: object) => ({ ...answer, instance: undefined }) } },
    ],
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

  it('asks Docket for its instance again until it has one, and only then runs boxes (DKT-750)', async () => {
    let asked = 0;
    const once = (answer: object) => (++asked <= 2 ? { ...answer, instance: undefined } : answer);
    const w = await world({ pc: true, edit: { machines: once } });
    const said = () =>
      w.sent
        .filter((one) => ['wait', 'heartbeat'].includes(one.name))
        .map((one) => one.headers.get('x-docket-runner-boxes'));
    expect(said()).toEqual(said().map(() => null));
    for (let minute = 0; minute < 3; minute++) await w.pass(1);
    expect(asked).toBe(3);
    expect(said().at(-1)).toBe('yes');
    expect(w.logs.filter((line) => line.includes("doesn't name its instance"))).toHaveLength(1);
  });

  it('with a stale instance makes no box, ends as interrupted, releases the reservation and asks again (DKT-750)', async () => {
    // The runner learned an instance that is no longer this Docket's (its volume changed).
    const w = await world({
      edit: { machines: (answer) => ({ ...answer, instance: 'cccccccc' }) },
    });
    const asked = () => w.sent.filter((one) => one.name === 'machines').length;
    delete w.edit.machines;
    const before = asked();
    await w.beat();
    await w.pass(2);
    expect([w.steps, w.cloud(), w.did()]).toEqual([[], [], []]);
    expect(w.logs.some((line) => line.includes(`Docket names it ${w.box}`))).toBe(true);
    expect(w.of('box:deleted').map((one) => one.body.box_name)).toEqual([w.box]);
    expect(w.row()).toMatchObject({ state: 'ended', outcome: 'interrupted', box_state: 'deleted' });
    const row = w.get('SELECT box_failures FROM dispatches WHERE id=?', w.dispatch)!;
    expect([w.failures(), row.box_failures]).toEqual([0, 0]);
    expect(asked()).toBeGreaterThan(before);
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
    await w.pass(1, LIVE);
    expect(w.row().state).toBe('working');
    expect(w.did()).not.toContain('finish');
    w.server.clock.advance(10_000);
    w.link('heard');
    await w.heartbeat();
    await w.settle();
    expect(w.record().lastContact).toBe(w.server.clock.now().getTime());
    w.link('link_lost');
    // Once its link is lost, nothing of that launch counts any more (G15).
    w.link('ended');
    await w.settle();
    await w.pass(8, LIVE);
    expect(w.row().state).toBe('working');
    expect([w.agents.length, w.count('create'), w.twice()]).toEqual([2, 1, 0]);
  });

  it('is judged by an event that came before the answer to its launch, after that answer', async () => {
    const w = await world();
    w.fault('session', () => w.link('link_lost'));
    await w.beat();
    // The launch had its answer first, so its run is known and its box is finished.
    expect(w.record().runBound).toBe(true);
    await w.pass(8, LIVE);
    expect(w.row().state).toBe('working');
    expect([w.agents.length, w.twice()]).toEqual([2, 0]);
  });

  it('ends when its agent ends by itself', async () => {
    const w = await begun();
    w.link('ended');
    await w.pass(8, LIVE);
    expect(w.row()).toMatchObject({ outcome: 'failed', box_state: 'deleted' });
    expectOwnEnd(w, 'failed', /^Agent ended$/);
  });

  // DKT-730: its runner tries to prove it stopped for minutes; Docket waits for the runner's end.
  it('ends when its agent ends by itself, also when its finish takes minutes', async () => {
    const w = await begun();
    w.plan.finish = [unclear, unclear];
    w.link('ended');
    await w.pass(10, LIVE);
    expectOwnEnd(w, 'failed', /^Agent ended$/);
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

  it('an event that cannot be saved puts its box aside, and the box goes on once it can be saved (G2, G3, G4, G6)', async () => {
    const w = await world({ pc: true });
    w.placing = true;
    await w.beat();
    const aside = `${w.recordFile}.aside`;
    renameSync(w.recordFile, aside);
    mkdirSync(w.recordFile);
    writeFileSync(join(w.recordFile, 'in-the-way'), '');
    await w.finishRun();
    insertItem(w.db, { id: 'RCP-3', status: 'ready' });
    await w.pass(3, LIVE);
    expect(w.did()).not.toContain('finish');
    expect(w.names()).not.toContain('end');
    expect(w.boxes()).toEqual([w.box]);
    // G6: the log names the ticket and the box, once.
    expect(
      w.logs.join('\n').match(new RegExp(`RCP-2.*${w.box}|${w.box}.*RCP-2`, 'g')),
    ).toHaveLength(1);
    // Docket still sees the worker, so it starts no second one beside it.
    expect(w.beatOf()!.process_state).toBe('alive');
    expect(w.get("SELECT state FROM dispatches WHERE item_id='RCP-3'")!.state).toBe('working');

    // G3: tried again without a new start of the runner; G4: the event that was refused comes again.
    w.placing = false;
    rmSync(w.recordFile, { recursive: true });
    renameSync(aside, w.recordFile);
    await w.pass(10, LIVE);
    expect(w.row()).toMatchObject({ outcome: 'ended', box_state: 'deleted' });
    expectClosed(w);
    // On Windows each refused save is tried for two seconds, as with a virus scanner.
  }, 30_000);

  it('a box whose record somebody removed while it was put aside is let go (G32)', async () => {
    const w = await begun();
    // The store puts a record aside that it can't read at its start.
    await w.restart(() => writeFileSync(w.recordFile, '{'));
    await w.settle();
    await w.pass(1);
    rmSync(w.recordFile);
    await w.pass(2);
    expect(w.logs.join('\n')).toMatch(new RegExp(`${w.box}.*removed`));
    expect(w.saved()).toEqual([]);
    // It is not counted as put aside any more: no heartbeat, no calls.
    const calls = w.cloud().length;
    await w.pass(3);
    expect(w.beatOf()).toBeUndefined();
    expect(w.cloud()).toHaveLength(calls);
  });
});

// ---- DKT-700: park, wake, restart and a lost link. The G numbers are those of runner-guarantees.md.

/** finish on a box where the worker left work that isn't on origin. */
const dirty = (w: World) => async () => {
  for (const one of w.agents) await one.close();
  return { result: 'done', launch_id: w.agents.at(-1)!.args.launchId, stopped: true, clean: false };
};
const unclear = { result: 'unclear', stopped: false, clean: false };
const KEPT = /^Box kept: work may not be on origin/;
/** The worker parks itself, and the runner has done what follows. */
async function parked(w: World, minutes = 30) {
  await w.parkRun('Waiting for the review', minutes);
  await w.pass(8);
}
const delivered = (w: World) =>
  w.get("SELECT state FROM worker_messages WHERE id='msg_one'")!.state;

describe('a record swapped for another box', () => {
  it('stays put aside and leaves the other box at work (G34)', async () => {
    const w = await world();
    w.placing = true;
    w.run("UPDATE worker_machines SET slots=2 WHERE id='wm_box'");
    insertItem(w.db, { id: 'RCP-3', status: 'ready' });
    w.run("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-3'");
    await w.pass(3);
    const other = w.get("SELECT id FROM dispatches WHERE item_id='RCP-3'")!.id as string;
    expect([w.row().state, w.row(other).state]).toEqual(['working', 'working']);
    // Somebody puts the other box's record in the place of the first one's.
    const otherBox = w.named(other);
    await w.restart(() => writeFileSync(w.recordFile, readFileSync(w.recordOf(other))));
    await w.settle();
    await w.pass(8);
    const log = w.logs.join('\n');
    expect(log).toMatch(/identity_mismatch/);
    // The log names the file and the first box, never the other box as unusable or put aside.
    expect(log).not.toMatch(new RegExp(`${otherBox}.*(can't be used|put aside)`));
    expect(log).toMatch(new RegExp(`${w.box}.*put aside`));
    // The other box goes on on its own record; the first one makes no call, and nothing is deleted.
    expect(w.row(other).state).toBe('working');
    expect(JSON.parse(readFileSync(w.recordOf(other), 'utf8')).record.dispatchId).toBe(other);
    // (Two boxes in one world: the fake's count of agents side by side means nothing here.)
    expect(w.count('delete')).toBe(0);
  }, 30_000);
});

describe('a worker on a box that parks', () => {
  it('saves its run credential first, and the box goes only once all work is on origin', async () => {
    const w = await begun();
    await parked(w);
    expect(w.runState()).toBe('parked');
    expect(w.row()).toMatchObject({ state: 'parked', box_state: 'deleted' });
    // finish brings the credential back to this PC; the delete comes after it.
    expect(w.cloud().indexOf(`delete ${w.box}`)).toBeGreaterThanOrEqual(w.finishedAt[0]!);
    expect(w.names().filter((one) => /^(end|requeue)$/.test(one))).toEqual([]);
    expect(w.record()).toMatchObject({ want: 'park', closed: false });
  });

  it('keeps its box when the work is not on origin, and the owner reads why', async () => {
    const w = await begun();
    w.plan.finish = dirty(w);
    await parked(w);
    expect([w.boxes(), w.count('delete'), w.count('stop')]).toEqual([[w.box], 0, 1]);
    expect(w.row().state).toBe('parked');
    expect(w.row().reason).toMatch(KEPT);
    expect(w.runState()).toBe('parked');
  });

  it('has a step of its own between the parked run and the park, while its agent runs (G42)', async () => {
    const seen: boolean[] = [];
    const parking = ({ agentRunning }: { agentRunning: boolean }) => void seen.push(agentRunning);
    const w = await begun({ loop: { boxHooks: { parking } } });
    await parked(w);
    expect(seen).toEqual([true]);
    const [one] = w.boxRecords();
    expect(one).toMatchObject({ dispatchId: w.dispatch, record: { want: 'park' }, earlier: [] });
  });
});

describe('a parked worker on a box that is woken', () => {
  it('DKT-769 pins new settings and commands on replacement even when the starting answer is lost', async () => {
    const account = {
      account_limits: { vcpu: 16, ram_gib: 32, disk_gib: 100 },
      region: 'us',
      time_limits: { create_min: 8, setup_min: 15, snapshot_min: 30 },
      provider_lifecycle: { auto_stop_min: 45, auto_archive_min: 1440 },
      rates: {
        vcpu_hour: 0.05,
        ram_gib_hour: 0.02,
        disk_gib_hour: 0.001,
        free_disk_gib: 5,
        as_of: '2026-12-01',
        set_by_owner: true,
      },
    };
    const first = {
      size: { vcpu: 4, ram_gib: 8, disk_gib: 10 },
      setup: 'first',
      auto_delete_min: 60,
    };
    const w = await begun({
      config: { provider: 'daytona', box_settings: account },
      sandbox: first,
    });
    expect(w.row().state).toBe('working');
    await parked(w);
    expect(w.row()).toMatchObject({ state: 'parked', box_state: 'deleted' });
    const next = {
      size: { vcpu: 8, ram_gib: 16, disk_gib: 10 },
      setup: 'replacement',
      auto_delete_min: 120,
    };
    const update = (settings: object) =>
      w.run(
        "UPDATE box_project_settings SET settings_json=?,version=version+1 WHERE machine_id='wm_box'",
        JSON.stringify(settings),
      );
    update(next);
    w.run(
      `UPDATE worker_machines SET config_json=json_set(config_json,'$.box_settings.region','eu','$.box_settings.rates.vcpu_hour',0.1,'$.setup[3]','replacement-setup') WHERE id='wm_box'`,
    );
    w.fault('state:starting', 'lost');
    w.message('Continue');
    await w.pass(1);
    const prices = () =>
      w.db.sqlite
        .prepare(
          'SELECT hourly_price_usd FROM worker_boxes WHERE dispatch_id=? ORDER BY generation',
        )
        .pluck()
        .all(w.dispatch);
    expect(prices()).toEqual([expect.closeTo(0.365), expect.closeTo(1.125)]);
    update(first);
    await w.pass(12);
    expect(w.of('state:starting').length).toBeGreaterThanOrEqual(2);
    expect(w.row().state).toBe('working');
    expect(w.count('create')).toBe(2);
    expect(w.steps.filter((s) => s.step === 'prepare').at(-1)!.args.machine.config).toMatchObject({
      box_settings: {
        ...next,
        region: 'eu',
        create_flags: [
          '--region',
          'eu',
          '--auto-stop',
          '45',
          '--auto-archive',
          '1440',
          '--cpu',
          '8',
          '--memory',
          '16',
          '--disk',
          '10',
          '--auto-delete',
          '120',
        ],
      },
    });
    expect(w.count('replacement-setup')).toBe(1);
    expect(prices()).toEqual([expect.closeTo(0.365), expect.closeTo(1.125)]);
  });

  it('starts on a new box, on the same run, with the messages that woke it first and once (G10, G12, G44)', async () => {
    const w = await begun();
    const run = w.row().run_id;
    await parked(w);
    w.message('Rebase first');
    await w.pass(10);
    expect(w.row()).toMatchObject({ state: 'working', run_id: run });
    expect(w.runState()).toBe('open');
    expect([w.count('create'), w.agents.length, w.twice()]).toEqual([2, 2, 0]);
    expect(w.prompts.at(-1)).toMatch(new RegExp(`^Continue run ${String(run)}`));
    expect(w.prompts.at(-1)).toContain('Rebase first');
    w.agents.at(-1)!.idle();
    await w.pass(1);
    expect(delivered(w)).toBe('delivered');
    await w.restart();
    await w.pass(10);
    expect(w.prompts.filter((one) => one.includes('Rebase first'))).toHaveLength(1);
    expect(w.twice()).toBe(0);
  });

  it('is used up once it started: a woken worker that parks itself again stays parked', async () => {
    const w = await begun();
    await parked(w);
    w.message('Rebase first');
    await w.pass(10);
    expect([w.row().state, w.agents.length]).toEqual(['working', 2]);
    await parked(w);
    await w.pass(10);
    expect(w.row().state).toBe('parked');
    expect([w.count('create'), w.agents.length]).toEqual([2, 2]);
  });

  it('is saved as an event before the heartbeat that brought it counts as answered (G10)', async () => {
    const w = await begun();
    await parked(w);
    w.message('Rebase first');
    await w.heartbeat();
    expect(w.record().want).toBe('run');
  });

  it('comes back with the repeat of a heartbeat whose answer was lost (G8)', async () => {
    const w = await begun();
    await parked(w);
    w.message('Rebase first');
    w.fault('heartbeat', 'lost');
    await w.pass(10);
    expect(w.row().state).toBe('working');
    expect(w.prompts.at(-1)).toContain('Rebase first');
  });

  it('starts again on its kept box, with the work it left there', async () => {
    const w = await begun();
    w.plan.finish = dirty(w);
    await parked(w);
    w.message('Rebase first');
    await w.pass(8);
    expect(w.row().state).toBe('working');
    expect([w.count('create'), w.boxes(), w.agents.length, w.twice()]).toEqual([1, [w.box], 2, 0]);
    // Its finish proved the agent stopped: it starts there without another one, and nothing is deleted.
    expect([w.did().filter((one) => one === 'finish').length, w.count('delete')]).toEqual([1, 0]);
  });

  it('keeps a box that cannot be reached after the fixed tries, ends its dispatch, and leaves the box alone (G29)', async () => {
    const w = await begun();
    w.plan.finish = [dirty(w), unclear, unclear, unclear];
    await parked(w);
    // The woken worker can't reach its kept box, and its finish can't either.
    w.plan.start = [unreachable()];
    w.message('Rebase first');
    await w.pass(12);
    expect(w.row()).toMatchObject({ state: 'ended', outcome: 'failed' });
    expect(w.row().end_reason).toMatch(NO_START);
    expect([w.boxes(), w.agents.length, w.count('delete')]).toEqual([[w.box], 1, 0]);
    expect(['open', 'parked']).not.toContain(w.runState());
    const asked = w.steps.length;
    const reached = w.count('reach');
    await w.pass(30);
    // Only listings: no SSH on a timer, no tries of the loop's own.
    expect([w.steps.length, w.count('reach')]).toEqual([asked, reached]);
  });

  it('does not make a box while its project is paused, and starts once the pause ends', async () => {
    const w = await begun();
    await parked(w);
    w.message('Rebase first');
    // The owner pauses the project right after Docket sent the wake.
    w.edit.heartbeat = (answer) => {
      if (JSON.stringify(answer).includes('"wake"')) {
        delete w.edit.heartbeat;
        w.pause();
      }
      return answer;
    };
    await w.pass(2);
    // The gap of DKT-700: one create, and the launch that finds the run parked, before the next
    // heartbeat says that the project is paused.
    const [creates, agents] = [w.count('create'), w.agents.length];
    expect([creates, agents]).toEqual([2, 2]);
    await w.pass(60);
    await w.restart();
    await w.pass(10);
    expect([w.count('create'), w.agents.length]).toEqual([creates, agents]);
    w.pause(false);
    await w.pass(12);
    expect(w.row().state).toBe('working');
    expect([w.agents.length, w.twice()]).toEqual([agents + 1, 0]);
    expect(w.prompts.filter((one) => one.includes('Rebase first'))).toHaveLength(1);
  });

  it('whose box is still being made when a heartbeat says paused, starts no agent on it', async () => {
    const w = await begun();
    await parked(w);
    w.setCloud({ create: { wait: true } });
    w.message('Rebase first');
    await w.beat(false);
    await until(() => w.count('create') === 2);
    w.pause();
    await w.heartbeat();
    w.go();
    await w.pass(10);
    expect(w.agents).toHaveLength(1);
    expect(w.row().state).toBe('parked');
  });

  it('woken while its run is still parked uses up no launch, keeps the wake over a restart, and starts once it can (G41)', async () => {
    const w = await begun();
    // An older Docket says nothing of a pause, so only the launch learns it.
    w.edit.heartbeat = (answer: { workers?: object[] }) => ({
      ...answer,
      workers: answer.workers?.map(({ paused: _, ...one }: { paused?: boolean }) => one),
    });
    await parked(w);
    w.message('Rebase first');
    w.plan.start = [() => void w.pause()];
    await w.pass(40);
    // G41's pauses (1, 2, 4, 8, then 15 minutes): a handful of tries in 40 minutes, not one a minute.
    expect(w.count('create')).toBeLessThanOrEqual(8);
    expect(w.row().state).toBe('parked');
    expect(w.record().want).toBe('park');
    await w.restart();
    w.pause(false);
    await w.pass(25);
    expect(w.row().state).toBe('working');
    expect(w.twice()).toBe(0);
    expect(w.prompts.filter((one) => one.includes('Rebase first'))).toHaveLength(1);
  });
});

describe('a worker on a box after a runner restart or a lost link', () => {
  it.each(['restart', 'link'])(
    'after a %s goes on on the same box and run, with its unpushed work, once the old agent is proven stopped',
    async (how) => {
      const w = await begun();
      const run = w.row().run_id;
      w.plan.finish = [dirty(w)];
      if (how === 'restart') await w.restart();
      else w.link('link_lost');
      await w.pass(8, LIVE);
      expect(w.row()).toMatchObject({ state: 'working', run_id: run });
      expect(w.runState()).toBe('open');
      expect([w.count('create'), w.count('delete'), w.agents.length, w.twice()]).toEqual([
        1, 0, 2, 0,
      ]);
      expect(w.did().indexOf('finish')).toBeLessThan(w.did().lastIndexOf('start'));
      expect(w.prompts.at(-1)).toMatch(new RegExp(`^Continue run ${String(run)}`));
      // The same folder on the box, also when this runner started anew.
      expect(
        (w.steps.filter((one) => one.step === 'start').at(-1)!.args as { cwd?: string }).cwd,
      ).toBe('/work/box');
      expect(w.names().filter((one) => /^(end|requeue)$/.test(one))).toEqual([]);
    },
  );

  it('starts no second agent and deletes nothing while a silent box is not proven stopped (G28)', async () => {
    const w = await begun();
    w.plan.finish = unclear;
    w.link('link_lost');
    await w.pass(4, LIVE);
    expect([w.agents.length, w.count('delete')]).toEqual([1, 0]);
    await w.pass(10, LIVE);
    expect([w.agents.length, w.count('delete'), w.boxes()]).toEqual([1, 0, [w.box]]);
  });

  const silent = async (live: object) => {
    const w = await begun();
    w.plan.finish = unclear;
    w.link('link_lost');
    await w.pass(14, live);
    expect(w.row().end_reason).toMatch(/Box cannot be safely continued/);
    return w;
  };
  it('ends a silent box that is not proven stopped with its own reason', () => silent({}));
  // DKT-730: the runner's end comes while the run is still open; Docket keeps it, never lost.
  it('ends it with its own reason also with Docket’s pass every minute (DKT-730)', async () =>
    expectOwnEnd(await silent(LIVE), 'failed', /^Box cannot be safely continued$/));

  it('repeats its own first heartbeat with the same key and body, then sends a fresh one (G8)', async () => {
    const w = await begun();
    const from = w.sent.length;
    w.fault('heartbeat', 'lost');
    await w.restart();
    await w.settle();
    await w.pass(2, LIVE);
    const [first, second, third] = w.sent
      .slice(from)
      .filter((one) => one.name === 'heartbeat' && JSON.stringify(one.body).includes(w.dispatch));
    expect(JSON.stringify(second!.body)).toBe(JSON.stringify(first!.body));
    expect(third!.body.idempotency_key).not.toBe(first!.body.idempotency_key);
  });

  it('opens its records again when another process lets them go, and names its boxes meanwhile', async () => {
    const w = await begun();
    let other: Awaited<ReturnType<World['openStore']>> | undefined;
    await w.restart(async () => {
      other = await w.openStore();
    });
    await w.settle();
    expect(w.logs.join('\n')).toMatch(new RegExp(`${w.box}`));
    // Nothing of the box is done while its records are held.
    expect([w.agents.length, w.did().filter((one) => one === 'finish')]).toEqual([1, []]);
    await other!.close();
    await w.pass(8, LIVE);
    expect(w.row().state).toBe('working');
    expect([w.agents.length, w.twice()]).toEqual([2, 0]);
  });
});

describe('the owner and Docket, for a worker on a box', () => {
  it('binds the run of a launch without an answer before the end, so that the end releases it (G12)', async () => {
    const w = await world();
    // The run was claimed, its session never recorded, and no credential came back.
    w.fault('session', 'unsent', 3);
    w.plan.savedRun = null;
    await w.pass(20, LIVE);
    const bind = w.of('session').at(-1)!.body;
    expect(bind.acp_session_id).toBe(w.record().launch);
    expect(w.names().slice(-3)).toEqual(['session', 'end', 'box:deleted']);
    // Docket's supervision releases the bound run once its end's grace is over.
    w.placing = true;
    await w.pass(3, LIVE);
    expect(w.row().outcome).toBe('failed');
    expect(['open', 'parked']).not.toContain(w.runState());
  });

  it('a stop by the owner parks a working worker: nothing is lost and nothing starts again', async () => {
    const w = await begun();
    w.ownerStops();
    await w.pass(8, LIVE);
    expect(w.runState()).toBe('parked');
    expect(w.row()).toMatchObject({ state: 'parked', reason: 'Stopped by the owner' });
    expect(w.row().box_state).toBe('deleted');
    // While its agent runs, the credential is the box's: the run is parked over its bridge.
    expect([w.toolCalls.includes('park_run'), w.did().includes('savedRun')]).toEqual([true, false]);
    await w.pass(5, LIVE);
    expect(w.get('SELECT count(*) AS n FROM dispatches')!.n).toBe(1);
    expect(w.names().filter((one) => /^(end|requeue)$/.test(one))).toEqual([]);
  });

  it('a stop by the owner during a woken start uses up the wake: nothing starts again', async () => {
    const w = await begun();
    await parked(w);
    w.setCloud({ create: { wait: true } });
    w.message('Rebase first');
    await w.beat(false);
    await until(() => w.count('create') === 2);
    w.ownerStops();
    await w.heartbeat();
    w.go();
    await w.pass(12, LIVE);
    expect(w.agents).toHaveLength(1);
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
    expect(w.row().state).toBe('parked');
  });

  it('a stop by the owner of a wake that a pause turned back: the end of the pause starts nothing', async () => {
    const w = await begun();
    await parked(w);
    w.message('Rebase first');
    w.edit.heartbeat = (answer) => {
      if (JSON.stringify(answer).includes('"wake"')) {
        delete w.edit.heartbeat;
        w.pause();
      }
      return answer;
    };
    await w.pass(2);
    expect([w.count('create'), w.agents.length]).toEqual([2, 2]);
    w.ownerStops();
    await w.pass(3, LIVE);
    w.pause(false);
    await w.pass(12, LIVE);
    expect([w.count('create'), w.agents.length]).toEqual([2, 2]);
    expect(w.row().state).toBe('parked');
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
  });

  it('a stop that comes in the answer that ends a pause comes first: no start begins', async () => {
    const w = await begun();
    await parked(w);
    w.message('Rebase first');
    w.edit.heartbeat = (answer) => {
      if (JSON.stringify(answer).includes('"wake"')) {
        delete w.edit.heartbeat;
        w.pause();
      }
      return answer;
    };
    await w.pass(5);
    expect([w.count('create'), w.agents.length]).toEqual([2, 2]);
    const from = w.names().length;
    w.pause(false);
    w.ownerStops();
    await w.pass(12, LIVE);
    // Begun and cut short, it would take a slot: "starting", then "parked" again.
    expect(w.names().slice(from)).not.toContain('state:starting');
    expect([w.count('create'), w.agents.length]).toEqual([2, 2]);
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
  });

  it("a stop that comes with the answer to the box's own heartbeat parks it too", async () => {
    const w = await begun();
    const stop = [{ action: 'stop', dispatch_id: w.dispatch, reason: 'Stopped by the owner' }];
    w.edit.heartbeat = (answer, body) => {
      if (!String(body.idempotency_key).includes(':heartbeat:')) return answer;
      delete w.edit.heartbeat;
      return { ...answer, instructions: stop };
    };
    await w.restart();
    await w.pass(8, LIVE);
    expect(w.edit.heartbeat).toBeUndefined();
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
    expect(w.runState()).toBe('parked');
  });

  it('a stop by the owner of a worker that parked itself meanwhile parks nothing twice (g)', async () => {
    const w = await begun();
    await w.parkRun();
    w.ownerStops();
    await w.pass(8, LIVE);
    expect(w.runState()).toBe('parked');
    expect(w.row().state).toBe('parked');
    expect(w.toolCalls).not.toContain('park_run');
  });

  it('a lease that Docket took away while the box was kept ends nothing, and only "deleted" is said', async () => {
    const w = await begun();
    w.plan.finish = dirty(w);
    await parked(w);
    const before = w.names().length;
    w.run("UPDATE dispatches SET state='lost' WHERE id=?", w.dispatch);
    await w.pass(3, LIVE);
    w.removeBox();
    // A kept box is listed every 10 minutes; two listings prove it gone.
    await w.pass(25, LIVE);
    const later = w.names().slice(before);
    expect(later.filter((one) => /^(end|requeue|box:deleted)$/.test(one))).toEqual(['box:deleted']);
    expect(w.record().closed).toBe(true);
  });

  it('an unusable record of the offered dispatch is passed over: the next box ticket starts', async () => {
    const w = await world();
    w.placing = true;
    w.run("UPDATE worker_machines SET slots=2 WHERE id='wm_box'");
    mkdirSync(join(w.recordFile, '..'), { recursive: true });
    writeFileSync(w.recordFile, '{');
    await w.restart();
    await w.settle();
    insertItem(w.db, { id: 'RCP-3', status: 'ready' });
    w.run("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-3'");
    await w.pass(4, LIVE);
    expect(w.row().state).toBe('queued');
    expect(w.get("SELECT state FROM dispatches WHERE item_id='RCP-3'")!.state).toBe('working');
    const skipped = w.sent.filter((one) => one.name === 'wait').at(-1)!.headers;
    expect(skipped.get('x-docket-runner-skip')).toBe(w.dispatch);
    // Ended elsewhere, it is no longer named after a while: the 20 places go to live dispatches.
    w.run("UPDATE dispatches SET state='ended' WHERE id=?", w.dispatch);
    await w.pass(31, LIVE);
    const later = w.sent.filter((one) => one.name === 'wait').at(-1)!.headers;
    expect(later.get('x-docket-runner-skip')).toBeNull();
  });
});

/** DKT-527: the sweep is on, as it is in use. */
const swept = { loop: { sweep: true } };
const checks = (w: World) => w.did().filter((one) => one === 'checkWork').length;
const heartbeats = (w: World) => w.sent.filter((one) => one.name === 'heartbeat').length;
/** The worker finished, its box is deleted and its record closed: what comes now is the sweep's. */
async function over(w: World) {
  await w.finishRun();
  await w.pass(8);
  expectClosed(w);
}

describe('the sweep (DKT-527)', () => {
  it('deletes a late box of an ended dispatch after one check of its work, and says so once a listing lacks it', async () => {
    const w = await begun(swept);
    await over(w);
    w.addBox();
    await w.pass(10);
    expect(w.boxes()).toEqual([]);
    expect(checks(w)).toBe(1);
    expect(w.of('deleted')).toHaveLength(1);
    expect(w.of('deleted')[0]!.body).toMatchObject({ box_name: w.box, provider: 'namespace' });
    expect(w.of('deleted')[0]!.headers.get('x-docket-dispatch-lease')).toBeNull();
  });

  it('never checks or deletes a late box that Docket has no register entry for (DKT-753), and says so once', async () => {
    const w = await begun(swept);
    await over(w);
    w.run('DELETE FROM resource_register WHERE dispatch_id=?', w.dispatch);
    w.addBox();
    await w.pass(25);
    await w.restart();
    await w.pass(15);
    expect([w.boxes(), checks(w), w.of('deleted'), w.of('findings')]).toEqual([[w.box], 0, [], []]);
    const told = w.logs.filter((one) => one.includes('no register entry'));
    expect(told).toEqual([expect.stringContaining(`Box ${w.box} at namespace`)]);
  });

  it.each([
    ['not on origin', { clean: false, reason: 'not_on_origin' }, 'work_not_on_origin'],
    ["can't be read", new Error('The box gave no readable answer'), 'work_unreadable'],
  ])(
    'keeps a late box whose work is %s, tells once, and opens no SSH to it again',
    async (_, answer, finding) => {
      const w = await begun(swept);
      await over(w);
      w.plan.checkWork = [answer];
      w.addBox();
      await w.pass(40);
      expect(w.boxes()).toEqual([w.box]);
      expect(checks(w)).toBe(1);
      expect(w.count('delete')).toBe(1); // the decision core's, at the end of the run
      expect(w.of('findings').map((one) => one.body.finding)).toEqual([finding]);
      expect(w.get('SELECT box_finding FROM dispatches WHERE id=?', w.dispatch)).toEqual({
        box_finding: finding,
      });
      await w.restart();
      await w.pass(20);
      expect([checks(w), w.of('findings').length, w.boxes()]).toEqual([1, 1, [w.box]]);
    },
  );

  it('after a restart, before any claim, checks and deletes a box of an ended dispatch whose record is gone', async () => {
    const w = await begun(swept);
    await over(w);
    w.addBox();
    const before = w.sent.length;
    await w.restart(() => rmSync(w.recordFile));
    await w.settle();
    const since = w.sent.slice(before).map((one) => one.name);
    expect(since).toEqual(expect.arrayContaining(['machines', 'lookup', 'deleted']));
    expect(since).not.toContain('claim');
    expect([w.boxes(), checks(w)]).toEqual([[], 1]);
  });

  it('shows a box that Docket did not start in its log once, and never touches it nor a box with an open record', async () => {
    const w = await begun(swept);
    const stranger = w.named('dp_stranger1');
    w.addNamed(stranger);
    w.addNamed('somebody-else');
    await w.pass(25);
    await w.restart();
    await w.pass(15);
    expect(w.boxes()).toEqual(expect.arrayContaining([stranger, 'somebody-else', w.box]));
    const told = w.logs.filter((one) => one.includes(stranger));
    expect(told).toEqual([expect.stringContaining('Not started by Docket')]);
    expect(w.cloud().filter((one) => one.includes(stranger) || one.includes('somebody'))).toEqual(
      [],
    );
    expect(checks(w)).toBe(0);
    const asked = w.sent.filter((one) => one.name === 'lookup').flatMap((one) => one.body.names);
    expect(asked).not.toContain('somebody-else');
  });

  it.each([
    ['has not ended', "UPDATE dispatches SET state='queued', ended_at=NULL WHERE id=?"],
    ['another runner claimed', "UPDATE dispatches SET runner_id='rnr_other' WHERE id=?"],
    ['no runner claims now', 'UPDATE dispatches SET runner_id=NULL WHERE id=?'],
  ])('never touches a box of a dispatch that %s, its record gone', async (_, change) => {
    const w = await begun(swept);
    await over(w);
    w.run(change, w.dispatch);
    w.addBox();
    await w.restart(() => rmSync(w.recordFile));
    await w.pass(25);
    expect([w.boxes(), checks(w), w.of('deleted'), w.of('findings')]).toEqual([[w.box], 0, [], []]);
  });

  it('sends "deleted" again after an unclear answer, and forgets the box only once Docket took it', async () => {
    const w = await begun(swept);
    await over(w);
    w.addBox();
    w.fault('deleted', 500);
    await w.pass(10);
    expect([w.boxes(), w.of('deleted').length]).toEqual([[], 1]);
    await w.pass(10);
    expect(w.of('deleted')).toHaveLength(2);
    await w.pass(20);
    expect(w.of('deleted')).toHaveLength(2);
  });

  it('never touches a box whose record is open, also after its dispatch ended', async () => {
    const w = await begun(swept);
    w.plan.finish = dirty(w);
    await w.finishRun();
    await w.pass(40);
    expect(w.row().state).toBe('ended');
    expect([w.boxes(), w.record().closed, checks(w), w.of('deleted')]).toEqual([
      [w.box],
      false,
      0,
      [],
    ]);
  });

  it('deletes without a check a late box from a create given up on, once its dispatch ended', async () => {
    const w = await world(swept);
    w.setCloud({ create: { made: false, exit: 1, err: 'connection lost' } });
    for (let i = 0; i < 80 && !w.of('requeue').length; i++) await w.pass(1);
    w.setCloud({});
    w.cancel();
    await w.pass(2, LIVE); // Docket ends the queued dispatch of a canceled ticket.
    expect(w.row().state).toBe('ended');
    expect(w.record()).toMatchObject({ closed: true, givenUpCreates: [w.box] });
    w.addBox();
    await w.pass(10);
    expect([w.boxes(), checks(w)]).toEqual([[], 0]);
  });

  it('deletes without a check a late box at an earlier provider, while the dispatch works at another and after it ended', async () => {
    const w = await world({ ...swept, older: true });
    w.setOlder({ create: { made: false, exit: 1, err: 'connection lost' } });
    for (let i = 0; i < 80 && !w.of('requeue').length; i++) await w.pass(1);
    w.run("UPDATE worker_machines SET state='not_working' WHERE id='wm_older'");
    w.setOlder({});
    w.placing = true;
    await w.pass(2);
    w.placing = false;
    expect(w.row().state).toBe('working');
    expect(w.boxes()).toEqual([w.box]);
    w.addOlderBox();
    await w.pass(10);
    expect([w.olderBoxes(), w.boxes(), checks(w)]).toEqual([[], [w.box], 0]);
    await over(w);
    w.addOlderBox();
    await w.pass(10);
    expect([w.olderBoxes(), checks(w)]).toEqual([[], 0]);
    expect(w.of('deleted').map((one) => one.body.provider)).toContain('older');
  });

  it('reads a failed or partial listing as unclear: nothing is deleted until a whole one', async () => {
    const w = await begun(swept);
    await over(w);
    w.addBox();
    // Its delete failed once: the box waits for a listing that lacks it.
    w.setCloud({ delete: { exit: 1, err: 'boom' } });
    await w.pass(10);
    expect([w.boxes(), checks(w)]).toEqual([[w.box], 1]);
    const lookups = () => w.sent.filter((one) => one.name === 'lookup').length;
    const asked = lookups();
    w.setCloud({ list: { exit: 1 } });
    await w.pass(20);
    w.setCloud({ list: { err: 'partial result, rate limit' } });
    await w.pass(10);
    expect([w.boxes(), checks(w), lookups() - asked, w.of('deleted')]).toEqual([[w.box], 1, 0, []]);
    w.setCloud({});
    await w.pass(10);
    expect(w.boxes()).toEqual([]);
    expect(w.of('deleted')).toHaveLength(1);
  });

  it('never deletes without a check a box of a create given up on, once another runner claimed the dispatch (review B1)', async () => {
    const w = await world(swept);
    w.setCloud({ create: { made: false, exit: 1, err: 'connection lost' } });
    for (let i = 0; i < 80 && !w.of('requeue').length; i++) await w.pass(1);
    w.setCloud({});
    w.cancel();
    await w.pass(2, LIVE);
    expect(w.record()).toMatchObject({ closed: true, givenUpCreates: [w.box] });
    w.run("UPDATE dispatches SET runner_id='rnr_other' WHERE id=?", w.dispatch);
    w.addBox();
    await w.pass(25);
    expect([w.boxes(), checks(w), w.of('deleted')]).toEqual([[w.box], 0, []]);
  });

  it('never deletes a box at an earlier provider once another runner claimed the dispatch (review B1)', async () => {
    const w = await world({ ...swept, older: true });
    w.setOlder({ create: { made: false, exit: 1, err: 'connection lost' } });
    for (let i = 0; i < 80 && !w.of('requeue').length; i++) await w.pass(1);
    w.run("UPDATE worker_machines SET state='not_working' WHERE id='wm_older'");
    w.setOlder({});
    w.placing = true;
    await w.pass(2);
    w.placing = false;
    await over(w);
    w.run("UPDATE dispatches SET runner_id='rnr_other' WHERE id=?", w.dispatch);
    w.addOlderBox();
    await w.pass(25);
    expect([w.olderBoxes(), checks(w)]).toEqual([[w.box], 0]);
  });

  /** A private repository: its origin can be read with the project's token only. */
  const privateRepo = (w: World) => () => {
    const asked = w.steps.filter((one) => one.step === 'checkWork').at(-1)!.args;
    return asked.token ? { clean: true } : { clean: false, reason: 'origin_unreachable' };
  };

  it("checks a late box's work with the project's token and wipes the box's secrets after (review B2)", async () => {
    const credentials = fakeCredentials();
    const w = await begun({ ...swept, loop: { ...swept.loop, credentials } });
    await over(w);
    w.plan.checkWork = [privateRepo(w)];
    w.addBox();
    await w.pass(10);
    const asked = w.steps.filter((one) => one.step === 'checkWork').map((one) => one.args);
    expect(asked).toEqual([expect.objectContaining({ token: TOKEN, wipe: true })]);
    expect(asked[0]!.dispatch).toMatchObject({ id: w.dispatch, project_key: 'RCP' });
    expect([w.boxes(), w.of('deleted').length]).toEqual([[], 1]);
    expect(credentials.calls).toContain('token RCP');
  });

  it("keeps a late box whose origin can't be read without a token, and says so (review B2)", async () => {
    const credentials = { ...fakeCredentials(), token: () => Promise.resolve(null) };
    const w = await begun({ ...swept, loop: { ...swept.loop, credentials } });
    await over(w);
    w.plan.checkWork = [privateRepo(w)];
    w.addBox();
    await w.pass(10);
    expect(w.boxes()).toEqual([w.box]);
    expect(w.of('findings').map((one) => one.body.finding)).toEqual(['work_unreadable']);
  });

  it('says "deleted" once a box it keeps is gone from a whole listing, without SSH (review B3)', async () => {
    const w = await begun(swept);
    await over(w);
    w.plan.checkWork = [{ clean: false, reason: 'not_on_origin' }];
    w.addBox();
    await w.pass(10);
    expect(w.get('SELECT box_finding FROM dispatches WHERE id=?', w.dispatch)).toEqual({
      box_finding: 'work_not_on_origin',
    });
    w.removeBox(); // The owner deleted it, as the Problem says.
    await w.pass(30);
    expect([checks(w), w.of('deleted').length]).toEqual([1, 1]);
    expect(w.get('SELECT box_finding FROM dispatches WHERE id=?', w.dispatch)).toEqual({
      box_finding: null,
    });
  });

  it('asks Docket about every listed name, 100 at a time (review N1)', async () => {
    const w = await begun(swept);
    const strangers = Array.from({ length: 150 }, (_, i) =>
      w.named(`dp_s${String(i).padStart(3, '0')}`),
    );
    for (const name of strangers) w.addNamed(name);
    await w.pass(10);
    const lookups = w.sent.filter((one) => one.name === 'lookup');
    const asked = new Set(lookups.flatMap((one) => one.body.names as string[]));
    expect(strangers.filter((name) => !asked.has(name))).toEqual([]);
    expect(lookups.every((one) => (one.body.names as string[]).length <= 100)).toBe(true);
  });

  it('forgets what it kept of a name once this runner takes it at that provider again (review N4)', async () => {
    const w = await world(swept);
    const key = `namespace/${w.box}`;
    const kept = () => Object.keys(json<{ sweep?: object }>(w.stateFile).sweep ?? {});
    await w.restart(() => {
      const saved = json<object>(w.stateFile);
      const sweep = { [key]: { provider: 'namespace', name: w.box, earlier: true } };
      writeFileSync(w.stateFile, JSON.stringify({ ...saved, sweep }));
    });
    expect(kept()).toEqual([key]);
    await w.pass(3);
    expect(w.row().state).toBe('working');
    expect(kept()).toEqual([]);
  });

  it('waits for the end before it deletes a box at an earlier provider with no record here (review N6)', async () => {
    const w = await world({ ...swept, older: true });
    w.pause(); // Queued, and nobody claims it: a claim could come at any time.
    const key = `older/${w.box}`;
    await w.restart(() => {
      const saved = json<object>(w.stateFile);
      const sweep = { [key]: { provider: 'older', name: w.box, earlier: true } };
      writeFileSync(w.stateFile, JSON.stringify({ ...saved, sweep }));
    });
    w.addOlderBox();
    await w.pass(25);
    expect(w.row().state).toBe('queued');
    expect([w.olderBoxes(), checks(w)]).toEqual([[w.box], 0]);
    w.cancel();
    await w.pass(2, LIVE);
    expect(w.row().state).toBe('ended');
    await w.pass(10);
    expect([w.olderBoxes(), checks(w)]).toEqual([[], 0]);
  });

  it('runs every 10 minutes', async () => {
    const w = await begun(swept);
    const lists = () => w.sent.filter((one) => one.name === 'machines').length;
    const first = lists();
    await w.pass(30);
    expect(lists() - first).toBe(3);
  });

  it('tries a failed delete again with growing pauses, tells after an hour, and the finding goes once it is gone', async () => {
    const w = await begun(swept);
    await over(w);
    w.addBox();
    w.setCloud({ delete: { exit: 1, err: 'boom' } });
    const deletes = w.count('delete');
    await w.pass(50);
    expect(w.of('findings')).toEqual([]);
    expect(w.count('delete') - deletes).toBe(3);
    await w.pass(20);
    expect(w.of('findings').map((one) => one.body.finding)).toEqual(['delete_failed']);
    expect(w.boxes()).toEqual([w.box]);
    await w.pass(60);
    expect(w.of('findings')).toHaveLength(1);
    w.setCloud({});
    await w.pass(60);
    expect(w.boxes()).toEqual([]);
    expect(w.get('SELECT box_finding FROM dispatches WHERE id=?', w.dispatch)).toEqual({
      box_finding: null,
    });
  });
});

describe('the push turn (DKT-527)', () => {
  const PUSH = /commit and push/i;
  it('gives a parked worker with unpushed work one turn to push it, then checks once more and deletes the box', async () => {
    const w = await begun();
    w.plan.checkWork = [{ clean: false, reason: 'not_on_origin' }];
    await w.parkRun();
    await w.pass(2);
    expect(w.prompts.at(-1)).toMatch(PUSH);
    const beats = heartbeats(w);
    await w.pass(3);
    expect(heartbeats(w) - beats).toBeGreaterThanOrEqual(3);
    expect(w.did()).not.toContain('finish');
    w.agents.at(-1)!.idle();
    await w.pass(8);
    expect(w.row()).toMatchObject({ state: 'parked', box_state: 'deleted' });
    expect(w.did().filter((one) => /^(checkWork|finish)$/.test(one))).toEqual([
      'checkWork',
      'finish',
    ]);
    expect(w.prompts.filter((one) => PUSH.test(one))).toHaveLength(1);
  });

  it("checks the work with the project's token and leaves the running agent its secrets (review B2)", async () => {
    const w = await begun({ loop: { credentials: fakeCredentials() } });
    w.plan.checkWork = [{ clean: true }];
    await w.parkRun();
    await w.pass(2);
    const asked = w.steps.filter((one) => one.step === 'checkWork').map((one) => one.args);
    expect(asked).toEqual([expect.objectContaining({ token: TOKEN })]);
    expect(asked[0]!.wipe).toBeFalsy();
  });

  it('comes after the turn in which the agent parked, not beside it (review N2)', async () => {
    const w = await begun();
    w.plan.checkWork = [{ clean: false, reason: 'uncommitted' }];
    await w.parkRun(undefined, undefined, undefined, false);
    await w.pass(3);
    expect(w.prompts.filter((one) => PUSH.test(one))).toEqual([]);
    w.agents.at(-1)!.idle();
    await w.pass(1);
    expect(w.prompts.filter((one) => PUSH.test(one))).toHaveLength(1);
    expect(w.prompts.at(-1)).toMatch(/keeps the box for the producer/);
  });

  it('lasts at most 10 minutes', async () => {
    const w = await begun();
    w.plan.checkWork = [{ clean: false, reason: 'uncommitted' }];
    await w.parkRun();
    await w.pass(9);
    expect(w.cancels).toEqual([]);
    await w.pass(10);
    expect(w.cancels).toEqual([expect.stringMatching(PUSH)]);
    expect(w.row()).toMatchObject({ state: 'parked', box_state: 'deleted' });
  });

  it('ends at once when the owner stops the worker during it', async () => {
    const w = await begun();
    w.plan.checkWork = [{ clean: false, reason: 'uncommitted' }];
    await w.parkRun();
    await w.pass(2);
    w.ownerStops();
    await w.pass(1);
    expect(w.cancels).toHaveLength(1);
    await w.pass(8);
    expect(w.row()).toMatchObject({ state: 'parked', box_state: 'deleted' });
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
  });

  it('is not given when the owner stops the worker while its work is checked', async () => {
    const w = await begun();
    let answer: (value: object) => void = () => {};
    w.plan.checkWork = [() => new Promise((done) => (answer = done))];
    await w.parkRun();
    await w.pass(2);
    expect(checks(w)).toBe(1);
    w.ownerStops();
    await w.heartbeat();
    // The park is recorded; the answer comes before anything else can end the agent.
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
    answer({ clean: false, reason: 'uncommitted' });
    await w.pass(8);
    expect(w.prompts.filter((one) => PUSH.test(one))).toEqual([]);
    expect(w.record()).toMatchObject({ want: 'park', by: 'owner' });
  });

  it('is not given, and the work not checked, when the agent ended during the parking step', async () => {
    const made: { world?: World } = {};
    const parking = () => made.world!.agents.at(-1)!.close();
    const w = await begun({ loop: { boxHooks: { parking } } });
    made.world = w;
    w.plan.checkWork = [{ clean: false, reason: 'uncommitted' }];
    await w.parkRun();
    await w.pass(8);
    expect([checks(w), w.prompts.filter((one) => PUSH.test(one))]).toEqual([0, []]);
  });

  it('ends at once when the ticket is canceled during it', async () => {
    const w = await begun();
    w.plan.checkWork = [{ clean: false, reason: 'uncommitted' }];
    await w.parkRun();
    await w.pass(2);
    w.cancel();
    await w.pass(1);
    expect(w.cancels).toHaveLength(1);
    await w.pass(8);
    expect(w.row()).toMatchObject({ state: 'ended', outcome: 'interrupted' });
  });

  it.each([
    ['whose work is on origin', (w: World) => w.parkRun()],
    [
      'stopped by the owner',
      async (w: World) => {
        w.ownerStops();
        await w.pass(1);
      },
    ],
    [
      'whose agent already ended',
      async (w: World) => {
        await w.agents.at(-1)!.close();
        await w.parkRun();
      },
    ],
  ])('is not given to a worker %s', async (_, park) => {
    const w = await begun();
    w.plan.checkWork = [{ clean: false, reason: 'uncommitted' }];
    if (_ === 'whose work is on origin') w.plan.checkWork = [{ clean: true }];
    await park(w);
    await w.pass(8);
    expect(w.prompts.filter((one) => PUSH.test(one))).toEqual([]);
    expect(w.row().state).toMatch(/parked|ended/);
  });
});

/** DKT-451: made up, as every sign-in and token in tests. */
const TOKEN = `github_pat_${'Made0Up'.repeat(8)}`;
const SIGNED = 'made-up-refresh-token-of-this-pc-0001';
/** The copy is a fake: it says when it was asked, and gives a made-up sign-in. */
function fakeCredentials(fail?: string) {
  const calls: string[] = [];
  const known: string[] = [];
  return {
    calls,
    savedProjectsNow: () => ['RCP'],
    token(project: string) {
      calls.push(`token ${project}`);
      if (!known.includes(TOKEN)) known.push(TOKEN);
      return Promise.resolve(TOKEN);
    },
    signIn(agent: { name: string }) {
      calls.push(`signIn ${agent.name}`);
      if (fail) return Promise.reject(Object.assign(new Error(fail), { startReason: fail }));
      if (!known.includes(SIGNED)) known.push(SIGNED);
      const auth = Buffer.from(JSON.stringify({ refresh_token: SIGNED })).toString('base64');
      return Promise.resolve({
        variable: 'CODEX_HOME',
        dir: 'codex',
        files: { 'auth.json': auth },
      });
    },
    known: () => [...known],
    mask: (text: string) =>
      known.reduce((all, one) => all.split(one).join('[masked secret]'), text),
  };
}
type HandOver = { signIn?: { files: object } | null; token?: string | null; launchId?: string };
const copyMode = (w: World) =>
  w.run(`UPDATE worker_settings SET remote_sign_in_json='{"fake":"copy_from_this_pc"}'`);

describe('DKT-451 sign-ins and the GitHub token of a worker on a box', () => {
  it('copies the sign-in before each launch in copy mode, also on the same box after a lost link', async () => {
    const credentials = fakeCredentials();
    const w = await world({ loop: { credentials } });
    copyMode(w);
    await w.beat();
    expect(w.row().state).toBe('working');
    expect(credentials.calls.filter((one) => one.startsWith('signIn'))).toEqual(['signIn fake']);
    const order = () =>
      w.did().filter((one) => ['prepare', 'handOver', 'start', 'finish'].includes(one));
    expect(order()).toEqual(['prepare', 'handOver', 'start']);
    const first = w.steps.find((one) => one.step === 'handOver')!.args as HandOver;
    expect(first).toMatchObject({
      token: TOKEN,
      signIn: { files: { 'auth.json': expect.any(String) } },
    });
    expect(first.launchId).toBe(w.agents[0]!.args.launchId);
    // DKT-700 starts again on the same box, without prepare: the sign-in comes again.
    w.plan.finish = [dirty(w)];
    w.link('link_lost');
    await w.pass(8, LIVE);
    expect(w.row().state).toBe('working');
    expect(order()).toEqual(['prepare', 'handOver', 'start', 'finish', 'handOver', 'start']);
    expect(credentials.calls.filter((one) => one.startsWith('signIn'))).toHaveLength(2);
    // The clone and finish's Git get the token as well, from this PC each time.
    for (const name of ['prepare', 'finish'])
      expect(w.steps.find((one) => one.step === name)!.args).toMatchObject({ token: TOKEN });
  });

  it('copies nothing when the machine signs in, and still hands the token', async () => {
    const credentials = fakeCredentials();
    const w = await begun({ loop: { credentials } });
    expect(w.row().state).toBe('working');
    expect(credentials.calls.some((one) => one.startsWith('signIn'))).toBe(false);
    const handed = w.steps
      .filter((one) => one.step === 'handOver')
      .map((one) => one.args as HandOver);
    expect(handed).toEqual([expect.objectContaining({ signIn: null, token: TOKEN })]);
  });

  it('ends with a plain reason when the sign-in cannot be copied, and the box is deleted', async () => {
    const reason = 'fake has no sign-in file on this PC to copy.';
    const w = await world({ loop: { credentials: fakeCredentials(reason) } });
    copyMode(w);
    await w.beat();
    await w.pass(8);
    expect(w.did()).not.toContain('start');
    expect(w.row()).toMatchObject({ state: 'ended', outcome: 'failed', end_reason: reason });
    expect(w.boxes()).toEqual([]);
  });

  it('masks the token and the copied sign-in in its log, its record and its reasons', async () => {
    const w = await world({ loop: { credentials: fakeCredentials() } });
    copyMode(w);
    // Both were read by then: the token for prepare, the sign-in for the launch.
    w.plan.start = () => {
      w.setCloud({ delete: { exit: 1, err: `no ${TOKEN} ${SIGNED}` } });
      const reason = `Agent said ${TOKEN} after ${SIGNED}`;
      throw Object.assign(new Error(reason), { startReason: reason });
    };
    await w.beat();
    await w.pass(3);
    expect(w.record().reason).toMatch(/^Agent said \[masked secret\] after \[masked secret\]/);
    expect(w.logs.join('\n')).toMatch(/Box delete unclear/);
    const everything = w.logs.join('\n') + readFileSync(w.recordFile, 'utf8');
    for (const secret of [TOKEN, SIGNED]) {
      expect(everything).not.toContain(secret);
      for (const one of w.sent) expect(JSON.stringify(one.body)).not.toContain(secret);
    }
  });

  it("masks the copied sign-in and the token in the agent's output before Docket gets it", async () => {
    const w = await world({ loop: { credentials: fakeCredentials() } });
    copyMode(w);
    await w.beat();
    w.agents[0]!.args.onUpdate!('acp_1', { text: `it printed ${SIGNED} and ${TOKEN}` });
    await w.pass(1);
    expect(w.row().last_output).toBe('it printed [masked secret] and [masked secret]');
    for (const one of w.sent) expect(JSON.stringify(one.body)).not.toContain(SIGNED);
  });

  it('tells Docket which projects have a token, by a header on its heartbeat, never the token', async () => {
    const w = await begun({ loop: { credentials: fakeCredentials() } });
    const beats = w.sent.filter((one) => one.name === 'heartbeat');
    expect(beats.length).toBeGreaterThan(0);
    for (const one of beats) {
      expect(one.headers.get('x-docket-runner-github-tokens')).toBe('RCP');
      expect(JSON.stringify(one.body)).not.toContain(TOKEN);
    }
    expect(
      JSON.parse(
        String(w.get("SELECT facts_json FROM worker_machines WHERE id='wm_pc'")!.facts_json),
      ),
    ).toMatchObject({ github_token_projects: ['RCP'] });
  });
});
