// DKT-757: the runner checks idle machines, says why one doesn't work, and reports free memory.
// Fakes only: no SSH machine, no box and no cloud account. The real SSH check is proven in
// workers-ssh.integration.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { createMachineReport } from '../lib/workers/machines.mjs';

const MINUTE = 60_000;
const settle = () => new Promise((done) => setImmediate(() => setImmediate(done)));
const codex = {
  name: 'codex',
  command: 'npx',
  args: ['-y', '@agentclientprotocol/codex-acp@2.12.0'],
};
const claude = {
  name: 'claude',
  command: 'npx',
  args: ['-y', '@agentclientprotocol/claude-agent-acp@1.0.0'],
};
const local = { id: 'wm_local', kind: 'local', project_key: null, config: {}, agents: [] };
const home = {
  id: 'wm_home',
  kind: 'ssh',
  project_key: null,
  config: { target: 'homebox', work_dir: '/srv/workers' },
  agents: ['codex'],
};
const box = {
  id: 'wm_box',
  kind: 'box',
  project_key: null,
  config: {
    provider: 'fakecloud',
    create: ['fakecloud', 'create', '{name}'],
    reach: ['fakecloud', 'reach', '{name}'],
    list: ['fakecloud', 'list'],
    delete: ['fakecloud', 'delete', '{name}'],
  },
  agents: ['codex'],
};

/** A runner with fake Docket, SSH and box commands; heartbeats are run by the test. */
async function runner(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docket-757-'));
  const clock = { at: Date.parse('2026-12-16T09:00:00Z'), now: () => clock.at };
  const docket = {
    machines: options.machines ?? [local, home, box],
    routeMissing: options.routeMissing ?? false,
    heartbeats: [],
    reads: 0,
  };
  const ssh = {
    checks: [],
    reads: [],
    check:
      options.check ??
      (async () => ({
        node: 'v22.12.0',
        git: 'git version 2.47',
        free_memory_mb: 6144,
        agents: { codex: 'ready' },
      })),
    readMemory: options.readMemory ?? (async () => ({ free_memory_mb: 5120 })),
  };
  const boxCalls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const reply = (status, body) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (path === '/agent/workers/machines') {
      docket.reads++;
      if (docket.routeMissing) return reply(404, { error: { code: 'not_found' } });
      assert.equal(init.method, 'GET');
      return reply(200, { machines: docket.machines });
    }
    if (path === '/agent/workers/heartbeat') {
      const body = JSON.parse(init.body);
      docket.heartbeats.push(body);
      return reply(200, {
        accepted: true,
        machines: body.machines.map(({ id }) => ({ id, accepted: true })),
        workers: [],
        instructions: [],
      });
    }
    return reply(404, { error: { code: 'not_found' } });
  };
  const loop = createDispatchLoop({
    home: root,
    runnerId: 'runner-757',
    baseUrl: 'http://127.0.0.1:7420',
    hostCapability: 'host_test_capability',
    fetchImpl,
    clock,
    mcp: { close: async () => {} },
    agents: options.agents ?? [codex, claude],
    machines: {
      local: {},
      ssh: {
        async check(input) {
          ssh.checks.push(input);
          return ssh.check(input);
        },
        async readMemory(input) {
          ssh.reads.push(input);
          return ssh.readMemory(input);
        },
      },
      box: {},
    },
    boxCommands: (config) =>
      Object.fromEntries(
        ['create', 'reach', 'setup', 'list', 'stop', 'delete'].map((kind) => [
          kind,
          async (name) => {
            boxCalls.push({ kind, name, provider: config.provider });
            return kind === 'list'
              ? (options.list ?? { result: 'done', names: [] })
              : { result: 'refused', why: 'not_allowed_in_this_test' };
          },
        ]),
      ),
    freemem: () => 8 * 1024 * 1024 * 1024,
    log: () => {},
  });
  t.after(async () => {
    await loop.close();
    await rm(root, { recursive: true, force: true });
  });
  /** One heartbeat, then whatever checks it started, then the next heartbeat's machine report. */
  const beat = async () => {
    await loop.heartbeat();
    await loop.waitForMachineChecks?.();
    await settle();
    return docket.heartbeats.at(-1)?.machines ?? [];
  };
  const pass = (ms) => {
    clock.at += ms;
  };
  return { loop, docket, ssh, boxCalls, beat, pass, clock };
}

const reportOf = (machines, id) => machines.find((machine) => machine.id === id);

test('a newly added SSH machine and box provider are checked without any worker, and Settings hears Working', async (t) => {
  const x = await runner(t);
  await x.beat(); // the runner's start: it reads the machines and checks them
  const machines = await x.beat();
  assert.equal(x.ssh.checks.length, 1);
  assert.equal(x.ssh.checks[0].machine.id, 'wm_home');
  assert.deepEqual(
    x.ssh.checks[0].agents.map((agent) => agent.name),
    ['codex'],
    "the role agent's ACP command, as this runner has it",
  );
  assert.deepEqual(reportOf(machines, 'wm_home'), {
    id: 'wm_home',
    state: 'ready',
    facts: { free_memory_mb: 6144 },
  });
  assert.deepEqual(reportOf(machines, 'wm_box'), { id: 'wm_box', state: 'ready', facts: {} });
  // This PC is reported at the first heartbeat, before any check has answered.
  const pc = reportOf(x.docket.heartbeats[0].machines, 'wm_local');
  assert.equal(pc.state, 'ready');
  assert.equal(pc.facts.free_memory_mb, 8192, 'This PC from the OS');
});

test('a box provider check runs only its list command and never makes, deletes or touches a box', async (t) => {
  const x = await runner(t);
  await x.beat();
  await x.beat();
  x.pass(60 * MINUTE);
  await x.beat();
  assert.deepEqual(x.boxCalls, [{ kind: 'list', name: undefined, provider: 'fakecloud' }]);
});

test('a box provider whose list fails is Not working with its reason, in the machine report', async (t) => {
  const x = await runner(t, { list: { result: 'unclear', why: 'not_a_list' } });
  await x.beat();
  const report = reportOf(await x.beat(), 'wm_box');
  assert.equal(report.state, 'unavailable');
  assert.match(report.reason, /fakecloud's list command/);
  assert.match(report.reason, /didn't print a list of boxes/);
  assert.deepEqual(report.facts, {}, 'a box provider reports no memory');
});

test('an unavailable SSH machine comes with its reason', async (t) => {
  const cases = [
    [
      Object.assign(new Error('SSH machine command failed'), { code: 'ssh_unavailable' }),
      "Can't reach homebox over SSH.",
    ],
    [
      Object.assign(new Error('SSH machine command failed'), { code: 'remote_command_failed' }),
      "Node or Git doesn't run on homebox.",
    ],
  ];
  for (const [error, reason] of cases) {
    const x = await runner(t, {
      check: async () => {
        throw error;
      },
    });
    await x.beat();
    const report = reportOf(await x.beat(), 'wm_home');
    assert.equal(report.state, 'unavailable');
    assert.equal(report.reason, reason);
    assert.deepEqual(report.facts, {}, 'a machine that answered nothing has unknown memory');
  }
  const failing = await runner(t, {
    check: async () => ({
      node: 'v22.12.0',
      git: 'git version 2.47',
      free_memory_mb: 2048,
      agents: { codex: 'unavailable' },
      reasons: { codex: 'npx: command not found' },
    }),
  });
  await failing.beat();
  const report = reportOf(await failing.beat(), 'wm_home');
  assert.equal(report.state, 'unavailable');
  assert.equal(report.reason, "codex didn't start on homebox: npx: command not found");
  assert.deepEqual(report.facts, { free_memory_mb: 2048 });
});

test("an agent this runner doesn't have fails the check with its reason, without starting anything", async (t) => {
  const x = await runner(t, {
    machines: [local, { ...home, agents: ['gemini'] }],
  });
  await x.beat();
  const report = reportOf(await x.beat(), 'wm_home');
  assert.equal(report.state, 'unavailable');
  assert.equal(report.reason, "Agent gemini isn't set up in this runner.");
  assert.deepEqual(x.ssh.checks[0]?.agents ?? [], []);
});

test('one agent command is checked once per machine, whatever names point at it', async (t) => {
  const x = await runner(t, {
    agents: [codex, { ...codex, name: 'codex-again' }],
    machines: [local, { ...home, agents: ['codex', 'codex-again'] }],
  });
  await x.beat();
  await x.beat();
  assert.equal(x.ssh.checks.length, 1);
  assert.equal(x.ssh.checks[0].agents.length, 1);
});

test('the check key: config or an agent command re-checks once; heartbeats never do', async (t) => {
  const x = await runner(t);
  await x.beat();
  for (let i = 0; i < 5; i++) {
    x.pass(MINUTE);
    await x.beat();
  }
  assert.equal(x.ssh.checks.length, 1, 'reports and their version bumps never re-check');
  x.docket.machines = [local, { ...home, config: { ...home.config, work_dir: '/srv/other' } }, box];
  await x.beat();
  await x.beat();
  assert.equal(x.ssh.checks.length, 2, 'a changed machine is checked once');
  x.docket.machines = [
    local,
    { ...home, config: { ...home.config, work_dir: '/srv/other' }, agents: ['claude'] },
    box,
  ];
  await x.beat();
  await x.beat();
  assert.equal(x.ssh.checks.length, 3, 'a changed agent command is checked once');
  assert.deepEqual(
    x.ssh.checks[2].agents.map((agent) => agent.args.at(-1)),
    ['@agentclientprotocol/claude-agent-acp@1.0.0'],
  );
  assert.equal(x.boxCalls.length, 1, 'the box provider did not change');
});

test('a failed check is not repeated until its machine changes', async (t) => {
  const x = await runner(t, {
    check: async () => {
      throw Object.assign(new Error('SSH machine command failed'), { code: 'ssh_unavailable' });
    },
  });
  await x.beat();
  for (let i = 0; i < 4; i++) {
    x.pass(5 * MINUTE);
    await x.beat();
  }
  assert.equal(x.ssh.checks.length, 1);
  assert.equal(x.ssh.reads.length, 0, 'a machine that is Not working gets no memory read');
});

test('an idle SSH machine re-reads only its free memory every 5 minutes', async (t) => {
  const x = await runner(t);
  await x.beat();
  await x.beat();
  x.pass(4 * MINUTE);
  await x.beat();
  assert.equal(x.ssh.reads.length, 0);
  x.pass(MINUTE);
  await x.beat();
  const machines = await x.beat();
  assert.equal(x.ssh.reads.length, 1);
  assert.equal(x.ssh.checks.length, 1, 'no agent was started again');
  assert.deepEqual(reportOf(machines, 'wm_home'), {
    id: 'wm_home',
    state: 'ready',
    facts: { free_memory_mb: 5120 },
  });
});

test('a failed or timed-out memory read makes memory unknown, never the last low value', async (t) => {
  for (const readMemory of [
    async () => {
      throw Object.assign(new Error('SSH machine command failed'), { code: 'ssh_unavailable' });
    },
    // Never answers until the runner stops it at the read's time limit.
    ({ signal }) =>
      new Promise((_, fail) => signal.addEventListener('abort', () => fail(new Error('stopped')))),
  ]) {
    const x = await runner(t, {
      check: async () => ({
        node: 'v22.12.0',
        git: 'git version 2.47',
        free_memory_mb: 512,
        agents: { codex: 'ready' },
      }),
      readMemory,
    });
    await x.beat();
    assert.equal(reportOf(await x.beat(), 'wm_home').facts.free_memory_mb, 512);
    x.pass(5 * MINUTE);
    await x.beat();
    x.pass(MINUTE); // past the read's limit
    const report = reportOf(await x.beat(), 'wm_home');
    assert.equal(report.state, 'ready', 'a failed memory read changes no state');
    assert.deepEqual(report.facts, {}, 'unknown, so a memory rule never holds it');
  }
});

test('idle machines are reported when their result changes, else every 5 minutes', async (t) => {
  const x = await runner(t, { machines: [local, box] });
  await x.beat();
  await x.beat();
  const count = () =>
    x.docket.heartbeats.filter((body) => reportOf(body.machines, 'wm_box')).length;
  assert.equal(count(), 1);
  x.pass(MINUTE);
  await x.beat();
  assert.equal(count(), 1, 'no event a minute for an unchanged idle machine');
  x.pass(4 * MINUTE);
  await x.beat();
  assert.equal(count(), 2);
});

test("an older Docket without the machine list gets today's heartbeat: no checks, no reason", async (t) => {
  const x = await runner(t, { routeMissing: true });
  await x.beat();
  const machines = await x.beat();
  assert.deepEqual(machines, []);
  assert.equal(x.ssh.checks.length, 0);
  assert.equal(x.boxCalls.length, 0);
  assert.ok(x.docket.reads >= 1, 'it keeps asking, so it starts once Docket is updated');
  x.docket.routeMissing = false;
  await x.beat();
  await x.beat();
  assert.equal(x.ssh.checks.length, 1);
});

test("a machine with a worker is left to its worker's report and its memory isn't read", async () => {
  const clock = { at: 0, now: () => clock.at };
  const reads = [];
  const report = createMachineReport({
    request: async () => ({ machines: [local, home] }),
    ssh: {
      check: async () => ({
        node: 'v22',
        git: 'git',
        free_memory_mb: 900,
        agents: { codex: 'ready' },
      }),
      readMemory: async (input) => (reads.push(input), { free_memory_mb: 800 }),
    },
    agents: new Map([['codex', codex]]),
    freemem: () => 4 * 1024 * 1024 * 1024,
    clock,
  });
  await report.refresh();
  await report.idle();
  const busy = new Set(['wm_home']);
  clock.at += 30 * MINUTE;
  assert.deepEqual(
    report.reports(busy).map((one) => one.id),
    ['wm_local'],
  );
  assert.equal(reads.length, 0);
  // Idle again: its memory from before the worker is unknown until it is read again, at once.
  const idle = report.reports(new Set());
  assert.deepEqual(reportOf(idle, 'wm_home').facts, {});
  await settle();
  assert.equal(reads.length, 1);
  clock.at += 1000;
  assert.deepEqual(reportOf(report.reports(new Set()), 'wm_home').facts, { free_memory_mb: 800 });
  report.close();
});
