/**
 * DKT-711: when Docket stops starting a Ready ticket by itself, somebody hears of it, also
 * without a producer. The tickets are made stuck through the runner's and the agents' own
 * services and the dispatcher's pass; the answer is read from GET /api/needs-you.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import {
  OWNER_ACTOR,
  SYSTEM_ACTOR,
  type Actor,
  type WriteContext,
} from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { beat, bind, claim, h, open, runRow } from '../contract/requested-worker.js';
import { createTestServer, ownerReady, type TestServer } from './harness.js';

const KEY = 'host_test_capability_1234567890123456';
const BRANCH = 'eps5000/rcp-2-stuck';
const MINUTE = 60_000;
let s: TestServer;
let n = 0;

const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const as = <T>(actor: Actor, fn: (w: WriteContext) => T): T =>
  s.runtime.write.run({ actor, operation: `test.${++n}`, args: {} }, fn).result;
const system = <T>(fn: (w: WriteContext) => T): T => as(SYSTEM_ACTOR, fn);
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const worker = (label = 'rcp-2-implementer'): Actor => ({
  kind: 'agent',
  client: 'codex',
  label,
  session_id: `session-${label}`,
});

type Setup = 'a producer' | 'a coordinator' | 'no producer' | 'no epic';
/** The producer, or else the project's coordinator, has a Problem first (checkInRoute). */
const agentFirst = (setup: Setup) => setup === 'a producer' || setup === 'a coordinator';

function project(setup: Setup) {
  insertProject(s.runtime.db, 'RCP');
  sql()
    .prepare(
      `UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{"implementer":"codex"}' WHERE project_key = 'RCP'`,
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,state,slots,sort) VALUES ('wm_local','This PC','local','ready',2,0)",
    )
    .run();
  insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready', title: 'Print a shopping list' });
  // Shaped as a Ready ticket is, so the owner can move it back to Ready.
  as(OWNER_ACTOR, (w) => {
    s.runtime.services.items.update(w, {
      id: 'RCP-2',
      outcome_md: 'The list prints.',
      acceptance: ['One line per item'],
    } as never);
    s.runtime.services.sharedChanges.declare(w, { id: 'RCP-2', none: true } as never);
  });
  if (setup === 'a coordinator')
    sql()
      .prepare(`UPDATE projects SET coordinators = '["rcp-coordinator"]' WHERE key = 'RCP'`)
      .run();
  if (setup === 'no epic') return;
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress', title: 'Shopping' });
  sql().prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'").run();
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  // A ticket of an epic starts only while the epic has a lead; a labelled lead is its producer.
  const label = setup === 'a producer' ? 'rcp-producer' : null;
  if (label) sql().prepare("UPDATE items SET producer = ? WHERE id = 'RCP-1'").run(label);
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_producer','RCP-1','codex',?,1,'open',?,'report',?,?)`,
    )
    .run(label, now(), now(), now());
}

/** The epic's lead writes to Docket: a labelled one is a present producer (DKT-136). */
const producerWrites = () =>
  sql().prepare("UPDATE runs SET last_signal_at = ? WHERE id = 'run_producer'").run(now());

/** The dispatcher queues RCP-2 and the runner claims that worker. */
function start(): { id: string; token: string } {
  pass();
  const queued = sql()
    .prepare(
      "SELECT id FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued' ORDER BY rowid DESC LIMIT 1",
    )
    .get() as { id: string } | undefined;
  expect(queued, 'the dispatcher queued a worker for RCP-2').toBeDefined();
  const claimed = system((w) =>
    dispatchesService.claim(
      w,
      queued!.id,
      'runner',
      `claim-${queued!.id}`,
      KEY,
      s.runtime.secrets.instanceId(),
    ),
  ) as { lease_token: string };
  return { id: queued!.id, token: claimed.lease_token };
}

/** Its agent can't even start. */
function failedStart() {
  const { id, token } = start();
  system((w) =>
    dispatchesService.end(w, id, token, {
      outcome: 'failed',
      reason: 'agent command was not found',
      observed_at: now(),
    }),
  );
}

/** Its agent claims the ticket, then its process goes and nothing is heard for 2 minutes. */
function lostWorker(branch: string | null) {
  const { id, token } = start();
  const label = `rcp-2-implementer-${id.slice(-4).toLowerCase()}`;
  const { run_id } = as(worker(label), (w) =>
    s.runtime.services.runs.claim(w, {
      id: 'RCP-2',
      agent_label: label,
      ...(branch
        ? { workspace: { path: `C:/work/${label}`, branch, base_ref: 'origin/main' } }
        : {}),
    } as never),
  ) as { run_id: string };
  system((w) =>
    dispatchesService.session(w, id, token, {
      agent: 'codex',
      acp_session_id: `acp-${id}`,
      run_id,
    }),
  );
  system((w) => dispatchesService.state(w, id, token, 'working', 'Agent started'));
  s.clock.advance(1_000);
  system((w) =>
    dispatchesService.heartbeat(w, {
      runner_id: 'runner',
      machines: [],
      workers: [
        { dispatch_id: id, lease_token: token, process_state: 'exited', turn_state: 'idle' },
      ],
    }),
  );
  s.clock.advance(2 * MINUTE + 1_000);
}

const REASONS = {
  'three failed starts': {
    words: 'Three starts failed',
    make: () => {
      failedStart();
      failedStart();
      failedStart();
    },
  },
  'two restarts': {
    words: 'Restarted twice',
    make: () => {
      lostWorker(BRANCH);
      lostWorker(BRANCH);
      lostWorker(BRANCH);
    },
  },
  'an unverified branch': {
    words: 'The lost worker left no known branch',
    make: () => lostWorker(null),
  },
} as const;
type Reason = keyof typeof REASONS;

type ProblemRow = {
  id: string;
  kind: string;
  item_id: string | null;
  run_id?: string | null;
  reason: string;
  reached_you: string | null;
  explanation?: { what: string };
};
async function problems() {
  const body = (await (await s.request('/api/needs-you?scope=RCP')).json()) as {
    problems: ProblemRow[];
    agent_problems?: ProblemRow[];
  };
  const about = (rows: ProblemRow[] = []) => rows.filter((p) => p.item_id === 'RCP-2');
  return { owner: about(body.problems), agents: about(body.agent_problems) };
}

/** What wakes the epic's hosted producer chat (DKT-307): the derived Problems. */
const wakes = () =>
  s.runtime.services.views
    .producerProblems({ db: s.runtime.db, actor: SYSTEM_ACTOR, now: now() } as never, 'RCP', [
      'RCP-1',
    ])
    .problems.map((p) => p.id);
/** The planner's last run.wait_flagged on RCP-2 woke the hosted producer chat. */
function flagWoke() {
  sql()
    .prepare(
      "INSERT OR IGNORE INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(now(), now());
  sql()
    .prepare(
      "INSERT INTO chat_wakes (id,chat_id,event_cursor,reason,event_type,at) SELECT 'cw_flag','ch_e_RCP-1',max(seq),'Flag','run.wait_flagged',? FROM events WHERE item_id = 'RCP-2' AND type = 'run.wait_flagged'",
    )
    .run(now());
}

/** What the planner says now: the line in Agents > Workers > Waiting to start. */
const waiting = () =>
  readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP').waiting.filter(
    (w) => w.item_id === 'RCP-2',
  );

const ACTS = {
  claims: () =>
    as(worker('rcp-2-person'), (w) =>
      s.runtime.services.runs.claim(w, { id: 'RCP-2', agent_label: 'rcp-2-person' } as never),
    ),
  'takes it over': () =>
    as(worker('rcp-2-takeover'), (w) =>
      s.runtime.services.runs.claim(w, {
        id: 'RCP-2',
        agent_label: 'rcp-2-takeover',
        workspace: { path: 'C:/work/rcp-2-takeover', branch: BRANCH, base_ref: 'origin/main' },
      } as never),
    ),
  'moves it to Planning and back to Ready': () => {
    as(OWNER_ACTOR, (w) =>
      s.runtime.services.items.setStatus(w, { id: 'RCP-2', status: 'planning' } as never),
    );
    ownerReady(s.runtime, 'RCP-2');
  },
} as const;

const CASES: [Setup, Reason, keyof typeof ACTS][] = [
  ['a producer', 'three failed starts', 'claims'],
  ['a producer', 'two restarts', 'takes it over'],
  ['a producer', 'an unverified branch', 'moves it to Planning and back to Ready'],
  ['no producer', 'three failed starts', 'takes it over'],
  ['no producer', 'two restarts', 'moves it to Planning and back to Ready'],
  ['no producer', 'an unverified branch', 'claims'],
  ['no epic', 'three failed starts', 'moves it to Planning and back to Ready'],
  ['no epic', 'two restarts', 'claims'],
  ['no epic', 'an unverified branch', 'takes it over'],
  ['a coordinator', 'three failed starts', 'claims'],
];

/** The runtime's own timers, the dispatcher's among them (DKT-725): only the test's passes run. */
const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const;
function testServer() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: [...TIMERS] });
    s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  });
  afterEach(async () => {
    // The runtime's timers, the dispatcher's 60-second pass among them, are held, never fired.
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await s.cleanup();
    vi.useRealTimers();
  });
}

describe('DKT-711 a Ready ticket that Docket won’t start any more', () => {
  testServer();
  it.each(CASES)(
    'with %s, after %s, is one Problem that follows the time limits and clears when somebody %s',
    async (setup, reason, act) => {
      project(setup);
      REASONS[reason].make();
      // Until the planner's pass flags it, nobody knows whether that flag wakes the producer.
      if (setup === 'a producer') expect(wakes()).not.toContain('start_stopped:RCP-2');
      pass();
      // The planner's own state: Docket won't start it again.
      expect(waiting().map((w) => w.reason)).toEqual([
        `${REASONS[reason].words}: Docket won't start it again until somebody claims it, or moves it to Planning and back to Ready`,
      ]);
      expect(sql().prepare("SELECT status FROM items WHERE id = 'RCP-2'").get()).toEqual({
        status: 'ready',
      });

      producerWrites();
      let found = await problems();
      expect([...found.owner, ...found.agents].map((p) => p.kind)).toEqual(['start_stopped']);
      if (setup === 'a coordinator')
        expect(found.agents[0]!.reason).toContain('next: rcp-coordinator');
      if (reason === 'three failed starts')
        expect([...found.owner, ...found.agents][0]!.explanation!.what).toContain(
          'The last one said: agent command was not found.',
        );
      if (setup === 'a producer') {
        // A flag that woke nobody (no hosted chat, or a paused project) leaves it to the Problem.
        expect(wakes()).toContain('start_stopped:RCP-2');
        flagWoke();
        expect(wakes()).not.toContain('start_stopped:RCP-2');
      }
      if (agentFirst(setup)) {
        // The producer or coordinator has it first, for the normal time: not yet the owner's.
        expect(found.agents).toHaveLength(1);
        s.clock.advance(29 * MINUTE);
        producerWrites();
        expect((await problems()).agents).toHaveLength(1);
        s.clock.advance(2 * MINUTE);
        producerWrites();
        found = await problems();
      }
      // Nobody else is on it, or the producer let the time pass: the owner's Needs you.
      expect(found.agents).toEqual([]);
      expect(found.owner).toHaveLength(1);
      expect(found.owner[0]!.reached_you).toBeTruthy();

      // It stays while nothing changes.
      s.clock.advance(24 * 60 * MINUTE);
      pass();
      producerWrites();
      found = await problems();
      expect([...found.owner, ...found.agents].map((p) => p.kind)).toEqual(['start_stopped']);

      ACTS[act]();
      pass();
      found = await problems();
      expect([...found.owner, ...found.agents].filter((p) => p.kind === 'start_stopped')).toEqual(
        [],
      );
    },
  );
});

const MACHINES = {
  'This PC': { kind: 'local', config: {}, path: 'C:/work/rcp-2' },
  'an SSH machine': { kind: 'ssh', config: { target: 'me@home' }, path: '/home/me/work/rcp-2' },
  'a box': {
    kind: 'box',
    config: {
      provider: 'fake',
      create: ['fake'],
      reach: ['fake'],
      list: ['fake'],
      delete: ['fake'],
    },
    path: '/workspaces/rcp-2',
  },
} as const;

describe('DKT-711 unsaved work of an ended or lost worker', () => {
  testServer();
  it.each(
    (Object.keys(MACHINES) as (keyof typeof MACHINES)[]).flatMap((machine) =>
      (['ended', 'lost'] as const).map((how) => [machine, how] as const),
    ),
  )(
    'on %s, a worker that %s with unpushed commits and changed files is still a Problem after the week ends',
    async (machine, how) => {
      project('no epic');
      const m = MACHINES[machine];
      sql().prepare("DELETE FROM worker_machines WHERE id = 'wm_local'").run();
      sql()
        .prepare(
          "INSERT INTO worker_machines (id,name,kind,config_json,state,slots,sort) VALUES ('wm_here',?,?,?,'ready',2,0)",
        )
        .run(machine, m.kind, JSON.stringify(m.config));
      sql()
        .prepare(
          "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_here','RCP','RCP-2','implementer','wm_here','codex','queued','Ready','docket',?)",
        )
        .run(now());
      const { lease_token: token } = system((w) =>
        dispatchesService.claim(
          w,
          'dp_here',
          'runner',
          'claim-here',
          KEY,
          s.runtime.secrets.instanceId(),
          {
            bindsRuns: true,
            runsBoxes: true,
          },
        ),
      ) as { lease_token: string };
      const agent = worker();
      const { run_id } = as(agent, (w) =>
        s.runtime.services.runs.claim(w, {
          id: 'RCP-2',
          agent_label: 'rcp-2-implementer',
          workspace: { path: m.path, branch: BRANCH, base_ref: 'origin/main' },
        } as never),
      ) as { run_id: string };
      system((w) =>
        dispatchesService.session(w, 'dp_here', token, {
          agent: 'codex',
          acp_session_id: 'acp',
          run_id,
        }),
      );
      as({ ...agent, run_id }, (w) =>
        s.runtime.services.evidence.reportCommit(w, {
          id: 'RCP-2',
          sha: 'a'.repeat(40),
          pushed: false,
        } as never),
      );
      s.runtime.services.runs.heartbeat(
        { db: s.runtime.db, actor: { ...agent, run_id }, now: now() } as never,
        { run_id, workspace: { dirty: true } } as never,
      );
      if (how === 'ended') {
        as({ ...agent, run_id }, (w) =>
          s.runtime.services.runs.finish(w, {
            run_id,
            result: 'failed',
            summary: 'Gave up',
          } as never),
        );
        system((w) =>
          dispatchesService.end(w, 'dp_here', token, {
            outcome: 'failed',
            reason: 'Run failed',
            observed_at: now(),
          }),
        );
      } else {
        s.clock.advance(1_000);
        system((w) =>
          dispatchesService.heartbeat(w, {
            runner_id: 'runner',
            machines: [],
            workers: [
              {
                dispatch_id: 'dp_here',
                lease_token: token,
                process_state: 'exited',
                turn_state: 'idle',
              },
            ],
          }),
        );
        s.clock.advance(2 * MINUTE + 1_000);
      }
      pass();
      // The week ends (Monday 00:00 UTC), and with it this week's history on Agents > Workers.
      s.clock.advance(Date.parse('2026-11-16T01:00:00.000Z') - s.clock.now().getTime());
      pass();
      const found = await problems();
      expect([...found.owner, ...found.agents].map((p) => p.id)).toContain(
        `unpushed_work:${run_id}`,
      );
      s.clock.advance(7 * 24 * 60 * MINUTE);
      const later = await problems();
      expect([...later.owner, ...later.agents].map((p) => p.id)).toContain(
        `unpushed_work:${run_id}`,
      );
    },
  );
});

const LOST_CASES: [Setup, 'progress' | 'review', 'claims' | 'moves it to Ready'][] = [
  ['a producer', 'review', 'claims'],
  ['no producer', 'progress', 'moves it to Ready'],
  ['no epic', 'review', 'moves it to Ready'],
  ['no epic', 'progress', 'claims'],
  ['a coordinator', 'progress', 'claims'],
];

describe('DKT-711 a lost worker on a ticket that isn’t Ready', () => {
  testServer();
  it.each(LOST_CASES)(
    'with %s, on a ticket in %s, is a failed run at once, also after the week ends, until somebody %s',
    async (setup, status, act) => {
      project(setup);
      lostWorker(BRANCH);
      const { id, run_id } = sql()
        .prepare("SELECT id, run_id FROM dispatches WHERE item_id = 'RCP-2' AND run_id IS NOT NULL")
        .get() as { id: string; run_id: string };
      // In Review the loss keeps the ticket where it is; In progress stands for a status the
      // workflow keeps (an open PR), after the loss moved it to Ready.
      if (status === 'review')
        sql().prepare("UPDATE items SET status = 'review' WHERE id = 'RCP-2'").run();
      pass();
      if (status === 'progress')
        sql().prepare("UPDATE items SET status = 'progress' WHERE id = 'RCP-2'").run();
      pass();
      expect(sql().prepare('SELECT state FROM dispatches WHERE run_id = ?').get(run_id)).toEqual({
        state: 'lost',
      });

      producerWrites();
      let found = await problems();
      expect([...found.owner, ...found.agents].map((p) => p.id)).toEqual([`failed_run:lost:${id}`]);
      expect([...found.owner, ...found.agents][0]!.run_id).toBe(run_id);
      if (setup === 'a coordinator')
        expect(found.agents[0]!.reason).toContain('next: rcp-coordinator');
      if (setup === 'a producer') {
        // Only a flag that woke the producer's chat keeps the Problem from waking it again.
        expect(wakes()).toContain(`failed_run:lost:${id}`);
        flagWoke();
        expect(wakes()).not.toContain(`failed_run:lost:${id}`);
      }
      if (agentFirst(setup)) {
        expect(found.agents).toHaveLength(1);
        s.clock.advance(31 * MINUTE);
        producerWrites();
        found = await problems();
      }
      expect(found.owner).toHaveLength(1);
      expect(found.owner[0]!.reached_you).toBeTruthy();

      // The week ends, and with it the worker's row on Agents > Workers: the Problem stays.
      s.clock.advance(Date.parse('2026-11-16T01:00:00.000Z') - s.clock.now().getTime());
      pass();
      producerWrites();
      found = await problems();
      expect([...found.owner, ...found.agents].map((p) => p.id)).toContain(`failed_run:lost:${id}`);
      // Days later it is still that failed run, not also an idle ticket.
      s.clock.advance(4 * 24 * 60 * MINUTE);
      producerWrites();
      found = await problems();
      expect([...found.owner, ...found.agents].map((p) => p.id)).toEqual([`failed_run:lost:${id}`]);

      if (act === 'claims') ACTS.claims();
      else sql().prepare("UPDATE items SET status = 'ready' WHERE id = 'RCP-2'").run();
      pass();
      found = await problems();
      expect([...found.owner, ...found.agents].filter((p) => p.kind === 'failed_run')).toEqual([]);
    },
  );
});

/** DKT-686's requested worker: the runner says its agent is gone, and Docket waits its minutes. */
const requestedPass = () => runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
/**
 * DKT-725: DKT-686's harness runs on real timers, so the dispatcher's own pass may fire
 * between any two steps. Each case runs as it is, and with a pass after every step.
 */
let fires = false;
const step = () => {
  if (fires) requestedPass();
};
async function loseRequested(id: string, lease: string) {
  h!.server.clock.advance(1_000);
  expect((await beat(id, lease, 'exited')).body.workers[0].accepted).toBe(true);
  step();
  h!.server.clock.advance(3 * MINUTE);
  requestedPass();
  step();
}
async function requestedProblems() {
  const body = (await (await h!.server.request('/api/needs-you?scope=RCP')).json()) as {
    problems: ProblemRow[];
    agent_problems?: ProblemRow[];
  };
  return [...body.problems, ...(body.agent_problems ?? [])].filter(
    (p) => p.kind === 'requested_worker_lost',
  );
}

describe.each([
  ['as it is', false],
  ['with the dispatcher’s timer firing after every step', true],
])('DKT-711 a requested worker lost for good, %s', (_how, timer) => {
  beforeEach(() => {
    fires = timer;
  });
  it.each([
    ['canceled', "UPDATE items SET status='canceled' WHERE id='RCP-2'"],
    ['Done', "UPDATE items SET status='done' WHERE id='RCP-2'"],
    ['archived', "UPDATE items SET archived_at='2026-11-20T00:00:00.000Z' WHERE id='RCP-2'"],
  ])(
    'whose producer’s run is gone is a Problem, also after a week, until the ticket is %s',
    async (_how, close) => {
      const { sql, parent, run, id, lease } = await open(true);
      step();
      // DKT-686: an older Docket ended the producer without its worker, so nothing asks again.
      sql.prepare("UPDATE runs SET state='finished',end_reason='finished' WHERE id=?").run(parent);
      step();
      await loseRequested(id, lease);
      expect(sql.prepare('SELECT state FROM dispatches WHERE id=?').pluck().get(id)).toBe('lost');
      const found = await requestedProblems();
      expect(found.map((p) => [p.id, p.item_id])).toEqual([
        [`requested_worker_lost:${run}`, 'RCP-2'],
      ]);
      // Its producer wrote to Docket minutes ago: it has it first, then it reaches the owner.
      expect(found[0]!.reached_you).toBeNull();
      h!.server.clock.advance(31 * MINUTE);
      step();
      expect((await requestedProblems())[0]!.reached_you).toBeTruthy();
      h!.server.clock.advance(7 * 24 * 60 * MINUTE);
      step();
      expect(await requestedProblems()).toHaveLength(1);
      sql.prepare(close).run();
      step();
      expect(await requestedProblems()).toEqual([]);
    },
  );

  it('whose producer is gone goes to the coordinator first, then to the owner', async () => {
    const { sql, parent, run, id, lease } = await open(true);
    step();
    sql.prepare("UPDATE runs SET state='finished',label=NULL WHERE id=?").run(parent);
    sql.prepare("UPDATE items SET producer=NULL WHERE id='RCP-1'").run();
    sql.prepare(`UPDATE projects SET coordinators='["rcp-coordinator"]' WHERE key='RCP'`).run();
    await loseRequested(id, lease);
    const found = await requestedProblems();
    expect(found.map((p) => [p.id, p.reached_you])).toEqual([
      [`requested_worker_lost:${run}`, null],
    ]);
    expect(found[0]!.reason).toContain('next: rcp-coordinator');
    h!.server.clock.advance(31 * MINUTE);
    step();
    expect((await requestedProblems())[0]!.reached_you).toBeTruthy();
  });

  it.each([
    ['in a paused project tells nobody, so it is a Problem, also after the pause', true],
    ['whose end woke its producer’s chat is no Problem', false],
  ])('after its two restarts, %s', async (_name, paused) => {
    const world = await open(true);
    const { sql, parent } = world;
    let { run, id, lease } = world;
    // The producer's chat runs in Docket, so a run's end wakes it unless the project is paused.
    const at = h!.server.clock.now().toISOString();
    sql
      .prepare(
        "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
      )
      .run(at, at);
    sql
      .prepare(
        "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) SELECT 'ct','ch_e_RCP-1','[]','codex','done',session_id FROM runs WHERE id=?",
      )
      .run(parent);
    step();
    for (const restarts of [1, 2]) {
      await loseRequested(id, lease);
      const next = sql
        .prepare('SELECT id,run_id FROM dispatches WHERE restarts=?')
        .get(restarts) as { id: string; run_id: string };
      ({ id, run_id: run } = next);
      lease = await claim(id);
      step();
      await bind(id, run, lease);
      step();
    }
    const pause = (status: string) =>
      sql
        .prepare(
          "INSERT OR REPLACE INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_RCP','RCP','project','Pause','Wait','owner','owner',?,1,?,?)",
        )
        .run(status, at, at);
    if (paused) pause('active');
    step();
    await loseRequested(id, lease);
    expect(runRow(sql, run).state).toBe('interrupted');
    expect(sql.prepare('SELECT count(*) FROM chat_wakes').pluck().get()).toBe(paused ? 0 : 1);
    const want = paused ? [`requested_worker_lost:${run}`] : [];
    expect((await requestedProblems()).map((p) => p.id)).toEqual(want);
    if (!paused) return;
    pause('superseded');
    step();
    h!.server.clock.advance(60 * MINUTE);
    requestedPass();
    expect((await requestedProblems()).map((p) => p.id)).toEqual(want);
  });
});
