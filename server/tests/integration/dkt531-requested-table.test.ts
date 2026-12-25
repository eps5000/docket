/**
 * DKT-531: every requested role, at every step of its life, through everything
 * that can go wrong there. The server, the runner loop and the installed bridge
 * are the real ones; only the machine and the agent process are stand-ins.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { sweepInvestigators } from '../../src/domain/notices/investigate.js';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { restartSweep, sweepOnce, waitCheckOnce } from '../../src/jobs/sweeper.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';

// Nothing listens here: every request goes into the test's own app.
const URL_BASE = 'http://127.0.0.1:9';
const CAPABILITY = 'test_host_capability_1234567890123456';
const HEAD = 'a'.repeat(40);
const ROLES = ['reviewer', 'verifier', 'planner', 'investigator'] as const;

type Client = {
  call(
    name: string,
    args: object,
  ): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }>;
  createRunCredential(runId: string, owner: object): Promise<{ digest: string }>;
  close(): Promise<void>;
};
type Agent = { alive(): boolean; die(): void };
type Loop = {
  dispatchOnce(): Promise<boolean>;
  heartbeat(): Promise<void>;
  waitForStarts(): Promise<unknown>;
};
type Recorded = { name: string; path: string; init: RequestInit; answer: string };

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});

async function world(role: (typeof ROLES)[number], docket = false) {
  const h: ContractHarness = await startHarness({
    seed: false,
    log: () => {},
    env: {
      DOCKET_ALLOWED_HOSTS: '127.0.0.1:7420,127.0.0.1:9',
      DOCKET_HOST_RECEIPT_KEY: CAPABILITY,
      DOCKET_ENGINE_WRITES: 'build',
    },
  });
  const { server } = h;
  const db = server.runtime.db;
  const inApp = async (url: unknown, init?: RequestInit) => {
    if (!String(url).startsWith(URL_BASE)) throw new Error('The test left its own server');
    const response = await server.app.request(String(url), init);
    // Without a socket, an aborted stream has to be closed by hand.
    init?.signal?.addEventListener('abort', () => void response.body?.cancel().catch(() => {}));
    return response;
  };
  vi.stubGlobal('fetch', inApp);
  const tmp = tempDir('dkt531-table-');
  insertProject(db, 'RCP');
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  insertItem(db, { id: 'RCP-2', status: 'ready' });
  db.sqlite.prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  db.sqlite.prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
  db.sqlite
    .prepare(
      `UPDATE worker_settings SET started_by='docket',
       role_agents_json='{"verifier":"fake","reviewer":"fake","planner":"fake","investigator":"fake"}'`,
    )
    .run();
  db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,sort,slots,state) VALUES ('wm_test','This PC','local',0,4,'working')",
    )
    .run();
  const parent = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
    .structured.run_id as string;
  const lead = expectOk(await h.call('claim_lead', { id: 'RCP-2', agent_label: 'builder' }, h.b))
    .structured.run_id as string;
  const at = server.clock.now().toISOString();
  db.sqlite
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(at, at);
  db.sqlite
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) SELECT 'ct_hosted','ch_e_RCP-1','[]','fake','done',session_id FROM runs WHERE id=?",
    )
    .run(parent);
  const request = () =>
    h.call('start_run', {
      id: 'RCP-2',
      parent_run_id: parent,
      dispatch: role,
      ...(role === 'reviewer' ? { head_sha: HEAD } : {}),
    });
  if (docket) {
    insertItem(db, { id: 'RCP-3', status: 'inbox' });
    db.sqlite.exec("UPDATE items SET type='Bug' WHERE id='RCP-3'");
    db.sqlite
      .prepare(
        "INSERT INTO notices(id,check_name,kind,subject,started_at,last_seen_at,reason_code,bug_item_id,created_at,updated_at) VALUES('sample','usage','unexpected','usage',?,?,'not_clear','RCP-3',?,?)",
      )
      .run(at, at, at, at);
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'notice.investigate', args: {} },
      (w) => server.runtime.services.runs.requestInvestigator(w, 'RCP-3'),
    );
  }
  const run = docket
    ? (db.sqlite
        .prepare("SELECT run_id FROM dispatches WHERE item_id='RCP-3'")
        .pluck()
        .get() as string)
    : (expectOk(await request()).structured.run_id as string);
  const dispatch = (
    db.sqlite.prepare('SELECT id FROM dispatches WHERE run_id=?').get(run) as { id: string }
  ).id;
  const leadRow = () =>
    JSON.stringify(db.sqlite.prepare('SELECT * FROM runs WHERE id=?').get(lead));
  const leadBefore = leadRow();

  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const createClient = createRequire(import.meta.url)(script) as (options: object) => Client;
  const { createDispatchLoop } = (await import(
    pathToFileURL(resolve('..', 'tools/docket-chats/lib/workers/dispatch-loop.mjs')).href
  )) as { createDispatchLoop(options: object): Loop };

  const requests: Recorded[] = [];
  const toolCalls: string[] = [];
  const agents: Agent[] = [];
  let worker: Client | undefined;
  let loseNext: string | null = null;
  let hold: { at: string; arrived: () => void; release: Promise<void> } | null = null;
  /** The runner stops at this point until it is released; a crashed runner never is. */
  const stopAt = (at: string) => {
    let arrived!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((done) => (arrived = done));
    hold = { at, arrived, release: new Promise<void>((done) => (release = done)) };
    return { reached, release };
  };
  const reach = async (at: string) => {
    if (hold?.at !== at) return;
    const { arrived, release } = hold;
    hold = null;
    arrived();
    await release;
  };
  const fetchImpl = async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const last = path.split('/').at(-1)!;
    // A state report goes by the state that it reports.
    const name =
      last === 'state' ? (JSON.parse(String(init.body)) as { state: string }).state : last;
    await reach(name);
    const response = await inApp(url, init);
    if (init.method === 'POST' && response.ok)
      requests.push({ name, path, init, answer: await response.clone().text() });
    if (loseNext === name) {
      loseNext = null;
      throw new TypeError('The answer was lost');
    }
    return response;
  };
  const adapter = {
    async prepare() {
      await reach('prepare');
      return tmp.dir;
    },
    async openBridge() {
      const client = createClient({
        url: URL_BASE,
        clientName: 'docket-worker',
        store: join(tmp.dir, 'private'),
      });
      let sessionId: string | undefined;
      let stream: Response['body'] | undefined;
      worker = client;
      const openStream = async () => {
        const who = await client.call('whoami', {});
        sessionId = who.structuredContent!.session_id as string;
        const response = await inApp(`${URL_BASE}/mcp`, {
          headers: { accept: 'text/event-stream', 'mcp-session-id': sessionId },
        });
        expect(response.status).toBe(200);
        stream = response.body;
      };
      return {
        mcpServer: { name: 'docket', command: 'none', args: [], env: [] },
        get sessionId() {
          return sessionId;
        },
        ready: openStream,
        async call(name: string, args: Record<string, unknown>) {
          // The real bridge is a child of the agent and dies with it.
          if (!agents.at(-1)?.alive()) throw new Error('Worker bridge call unavailable');
          toolCalls.push(name);
          if (name === 'create_run_credential')
            return client.createRunCredential(args.run_id as string, args);
          // Like mcp-stdio: a recovery needs the session's one stream for itself.
          await stream?.cancel();
          const result = await client.call(name, args);
          await openStream();
          if (result.isError) throw new Error(`Docket ${name} refused`);
          return result.structuredContent;
        },
        async close() {
          await stream?.cancel();
          await client.close();
        },
      };
    },
    start() {
      let alive = true;
      let finish = () => {};
      const agent = {
        alive: () => alive,
        die() {
          alive = false;
          finish();
        },
        newSession: () => Promise.resolve({ sessionId: `acp_${agents.length}` }),
        prompt: () => new Promise<void>((done) => (finish = done)),
        close() {
          agent.die();
          return Promise.resolve();
        },
      };
      agents.push(agent);
      return Promise.resolve(agent);
    },
    async teardown({ agent }: { agent?: { close(): Promise<void> } }) {
      await agent?.close();
    },
    cleanup: () => Promise.resolve('removed'),
  };
  const start = () =>
    createDispatchLoop({
      baseUrl: URL_BASE,
      hostCapability: CAPABILITY,
      home: tmp.dir,
      agents: [{ name: 'fake', command: 'none' }],
      bridgePath: script,
      machines: { local: adapter },
      fetchImpl,
      clock: { now: () => server.clock.now().getTime() },
    });
  let loop = start();
  cleanup = async () => {
    await worker?.close().catch(() => {});
    await h.close();
    tmp.cleanup();
  };
  return {
    h,
    db,
    server,
    run,
    parent,
    agents,
    stopAt,
    loop: () => loop,
    worker: () => worker!,
    request,
    start: () =>
      loop
        .dispatchOnce()
        .then(() => {})
        .catch(() => {}),
    lose: (name: string) => (loseNext = name),
    lost: () => loseNext === null,
    crash() {
      for (const agent of agents) agent.die();
      hold = null;
      loop = start();
    },
    async repeat(name: string) {
      const sent = () => requests.filter((r) => r.name === name).at(-1);
      await vi.waitFor(() => expect(sent(), `no ${name} request to repeat`).toBeDefined());
      const last = sent();
      const again = await inApp(URL_BASE + last!.path, last!.init);
      expect(again.status).toBe(200);
      expect(await again.text()).toBe(last!.answer);
    },
    /** Everything that follows: runner beats, Docket's own passes, and the two-minute grace. */
    async settle() {
      for (let i = 0; i < 5; i++) {
        await loop.dispatchOnce().catch(() => {});
        await loop.heartbeat().catch(() => {});
        await loop.waitForStarts();
        server.clock.advance(50_000);
        runDispatcherPass(server.runtime.write, server.runtime.config);
      }
    },
    outcome() {
      const one = (sql: string, ...args: string[]) =>
        db.sqlite
          .prepare(sql)
          .pluck()
          .get(...args);
      return {
        dispatch: one('SELECT state FROM dispatches WHERE id=?', dispatch),
        run: one('SELECT state FROM runs WHERE id=?', run),
        ended: one(
          "SELECT count(*) FROM events WHERE type='run.ended' AND json_extract(data,'$.run_id')=?",
          run,
        ),
        told: one("SELECT count(*) FROM chat_wakes WHERE event_type='run.ended'"),
        leadUntouched: leadRow() === leadBefore,
        leadCalls: toolCalls.filter((name) => ['claim_lead', 'release_lead'].includes(name)),
        // DKT-686: the request that followed a loss, with its own worker.
        again: one('SELECT count(*) FROM dispatches WHERE restarts > 0'),
        agentsAlive: agents.filter((agent) => agent.alive()).length,
      };
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;
type Step = keyof typeof STEPS;

async function park(w: World) {
  const until = new Date(w.server.clock.now().getTime() + 10 * 60_000).toISOString();
  const parked = await w.worker().call('park_run', {
    run_id: w.run,
    reason: 'Waits for the fix',
    waiting_on: { until },
  });
  expect(parked.isError).toBeFalsy();
  await w.loop().heartbeat();
}
/** The time that the parked run named passes, and Docket says that it can resume. */
function resumeReady(w: World) {
  w.server.clock.advance(11 * 60_000);
  expect(waitCheckOnce(w.server.runtime).resumable).toEqual(['RCP-2']);
}
async function finish(w: World) {
  const done = await w.worker().call('finish_run', {
    run_id: w.run,
    result: 'finished',
    summary: 'Checked',
  });
  expect(done.isError).toBeFalsy();
}
const go = { release() {} };
async function startTo(w: World, at: string) {
  const { reached, release } = w.stopAt(at);
  void w.start();
  await reached;
  return { release };
}

/** Brings the worker to a step; `release` lets a runner that is held there go on. */
const STEPS = {
  queued: () => Promise.resolve(go),
  claimed: (w: World) => startTo(w, 'prepare'),
  opening: (w: World) => startTo(w, 'session'),
  bound: (w: World) => startTo(w, 'working'),
  working: async (w: World) => {
    await w.start();
    await w.loop().heartbeat();
    return go;
  },
  parked: async (w: World) => {
    await STEPS.working(w);
    await park(w);
    return go;
  },
  waking: async (w: World) => {
    await STEPS.parked(w);
    resumeReady(w);
    const { reached, release } = w.stopAt('prepare');
    await w.loop().heartbeat();
    await reached;
    return { release };
  },
  ending: async (w: World) => {
    await STEPS.working(w);
    await finish(w);
    const { reached, release } = w.stopAt('end');
    void w.loop().heartbeat();
    await reached;
    return { release };
  },
};
/** The call of each step whose answer is repeated or lost. */
const CALL: Record<Step, string> = {
  queued: 'wait',
  claimed: 'claim',
  opening: 'session',
  bound: 'working',
  working: 'heartbeat',
  parked: 'parked',
  waking: 'heartbeat',
  ending: 'end',
};
async function loseAnswer(w: World, step: Step) {
  const starting = ['queued', 'claimed', 'opening', 'bound'].includes(step);
  if (!starting) await STEPS.working(w);
  if (step === 'waking') {
    await park(w);
    resumeReady(w);
  }
  if (step === 'ending') await finish(w);
  w.lose(CALL[step]);
  if (starting) await w.start();
  else if (step === 'parked') await park(w);
  else
    await w
      .loop()
      .heartbeat()
      .catch(() => {});
  expect(w.lost()).toBe(true);
}

const EVENTS = [
  'restart',
  'lost lease',
  'killed',
  'parent ended',
  'repeated',
  'answer lost',
] as const;
const DONE = { dispatch: 'ended', run: 'finished', ended: 1, told: 1, again: 0, agentsAlive: 0 };
/** It never opened a session: over at once. */
const ENDED = { ...DONE, run: 'interrupted' };
/** It had a session: lost after the two-minute grace, and asked for again (DKT-686). */
const LOST = { ...ENDED, dispatch: 'lost', told: 0, again: 1, agentsAlive: 1 };
/** The producer's own run ended, so there is nobody left to wake. */
const ORPHANED = { ...ENDED, told: 0 };
const WORKS = { dispatch: 'working', run: 'open', ended: 0, told: 0, again: 0, agentsAlive: 1 };
const PARKED = { dispatch: 'parked', run: 'parked', ended: 0, told: 0, again: 0, agentsAlive: 0 };
const WAITS = { dispatch: 'queued', run: 'open', ended: 0, told: 0, again: 0, agentsAlive: 0 };
type Expected = typeof DONE | null;

/** One row per step; `null` where that can't happen. The role changes nothing. */
const TABLE: Record<keyof typeof STEPS, Record<(typeof EVENTS)[number], Expected>> = {
  //          restart   lost lease  killed    parent ended   repeated  answer lost
  queued: row(WORKS, /* no lease */ null, /* no agent */ null, ORPHANED, WAITS, WORKS),
  claimed: row(ENDED, WORKS, /* no agent */ null, ORPHANED, WORKS, WORKS),
  opening: row(ENDED, ENDED, LOST, ORPHANED, WORKS, WORKS),
  bound: row(LOST, LOST, LOST, ORPHANED, WORKS, LOST),
  working: row(LOST, WORKS, LOST, ORPHANED, WORKS, WORKS),
  parked: row(PARKED, PARKED, /* already closed */ null, ORPHANED, PARKED, PARKED),
  waking: row(WORKS, WORKS, WORKS, ORPHANED, WORKS, WORKS),
  ending: row(DONE, DONE, DONE, DONE, DONE, DONE),
};
function row(...cells: Expected[]) {
  return Object.fromEntries(EVENTS.map((event, i) => [event, cells[i]!])) as Record<
    (typeof EVENTS)[number],
    Expected
  >;
}
describe.each(ROLES)('a requested %s', (role) => {
  it.each(
    Object.entries(TABLE).flatMap(([step, cells]) =>
      EVENTS.filter((event) => cells[event]).map(
        (event) => [step as Step, event, cells[event]!] as const,
      ),
    ),
  )('%s, then %s', async (step, event, expected) => {
    const w = await world(role);
    if (event === 'answer lost') await loseAnswer(w, step);
    else {
      const at = await STEPS[step](w);
      if (event === 'restart') w.crash();
      if (event === 'lost lease') {
        w.server.clock.advance(11 * 60_000);
        // The next heartbeat renews it, unless the bind itself comes first.
        if (step === 'claimed') await w.loop().heartbeat();
      }
      if (event === 'killed' && step !== 'waking') w.agents.at(-1)!.die();
      if (event === 'killed' && step === 'waking') {
        // The agent of the wake dies before its first prompt.
        const late = w.stopAt('session');
        at.release();
        await late.reached;
        w.agents.at(-1)!.die();
        late.release();
      }
      if (event === 'parent ended')
        expectOk(
          await w.h.call('finish_run', { run_id: w.parent, result: 'finished', summary: 'Over' }),
        );
      if (event !== 'restart') at.release();
      if (event === 'repeated') {
        // A queued one has no call of the runner: its producer asks again.
        if (step === 'queued') expect((await w.request()).isError).toBe(true);
        else await w.repeat(CALL[step]);
        if (step === 'queued') return expect(w.outcome()).toMatchObject(expected);
      }
    }
    await w.settle();
    expect(w.outcome()).toEqual({ ...expected, leadUntouched: true, leadCalls: [] });
  });
});

it('stays open after a Docket restart through a long step, while its runner renews it', async () => {
  const w = await world('verifier');
  await STEPS.working(w);
  restartSweep(w.server.runtime);
  // Twenty minutes in which the agent itself doesn't call Docket; the restart's limit is fifteen.
  for (let i = 0; i < 40; i++) {
    w.server.clock.advance(30_000);
    await w.loop().heartbeat();
    sweepOnce(w.server.runtime);
    runDispatcherPass(w.server.runtime.write, w.server.runtime.config);
  }
  expect(w.outcome()).toMatchObject(WORKS);
  // Without a runner that renews it, the same time ends it.
  restartSweep(w.server.runtime);
  w.server.clock.advance(20 * 60_000);
  sweepOnce(w.server.runtime);
  expect(w.outcome()).toMatchObject({ run: 'interrupted', again: 0 });
});

it('DKT-597 binds the Docket investigator to its precreated run and ends it through runner heartbeat', async () => {
  const w = await world('investigator', true);
  await STEPS.working(w);
  expect(w.outcome()).toMatchObject({
    dispatch: 'working',
    run: 'open',
    leadCalls: [],
    leadUntouched: true,
    agentsAlive: 1,
  });
  const sql = w.db.sqlite;
  expect(
    sql.prepare("SELECT requested_by,run_id FROM dispatches WHERE item_id='RCP-3'").get(),
  ).toEqual({ requested_by: 'docket', run_id: w.run });
  expect(
    sql.prepare('SELECT session_id,resume_token_digest FROM runs WHERE id=?').get(w.run),
  ).toMatchObject({ session_id: expect.any(String), resume_token_digest: expect.any(String) });
  const sweep = () =>
    w.server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'notice.limit', args: {} },
      sweepInvestigators,
    );
  w.server.clock.advance(300000);
  sweep();
  expect(
    sql.prepare("SELECT count(*) FROM worker_messages WHERE [from]='docket'").pluck().get(),
  ).toBe(1);
  w.server.clock.advance(600000);
  sweep();
  await w.loop().heartbeat();
  await vi.waitFor(() =>
    expect(w.outcome()).toMatchObject({
      dispatch: 'ended',
      run: 'interrupted',
      leadCalls: [],
      leadUntouched: true,
      agentsAlive: 0,
      again: 0,
    }),
  );
  expect(
    sql
      .prepare(
        "SELECT end_reason,end_outcome,stopped_by_owner_at FROM dispatches WHERE item_id='RCP-3'",
      )
      .get(),
  ).toEqual({
    end_reason: 'investigator_limit',
    end_outcome: 'interrupted',
    stopped_by_owner_at: null,
  });
});
