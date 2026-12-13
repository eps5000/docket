import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { createMachines } from '../lib/workers/machines.mjs';
import { startAgent } from '../lib/acp-client.mjs';
import { validateConfig } from '../lib/config.mjs';

const fakeAgent = resolve('tools/docket-chats/tests/fake-agent.mjs');
const token = 'a'.repeat(64);
const exec = promisify(execFile);

async function harness(t) {
  const root = await mkdtemp(join(tmpdir(), 'docket-workers-'));
  const events = join(root, 'events.jsonl');
  const calls = [];
  const mcpCalls = [];
  const logs = [];
  const machineCalls = [];
  let runState = 'open';
  let pending = true;
  let instructions = [];
  let now = 0;
  const dispatch = {
    id: 'dp_test',
    item_id: 'DKT-1',
    project_key: 'DKT',
    role: 'implementer',
    agent: 'fake',
    model: null,
    machine_id: 'wm_local',
    run_id: null,
  };
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, body, headers: init.headers });
    assert.equal(init.headers['x-docket-host-capability'], 'private-host-capability');
    const reply = (value) => new Response(JSON.stringify(value), { status: 200 });
    if (path === '/agent/dispatches/wait') {
      if (!pending) return reply({ dispatch: null });
      pending = false;
      return reply({ dispatch });
    }
    if (path.endsWith('/claim'))
      return reply({
        dispatch,
        lease_token: token,
        machine: { id: 'wm_local', kind: 'local', config: {} },
        workspace: {
          repository: root,
          base_ref: 'origin/main',
          branch_hint: 'eps5000/dkt-1-build-the-thing',
          branch_rule: 'eps5000/<ticket>-<slug>',
        },
      });
    if (path.endsWith('/brief')) {
      assert.equal(init.headers['x-docket-dispatch-lease'], token);
      return reply({ brief: 'Docket composed brief with private instructions' });
    }
    if (path === '/agent/workers/heartbeat') {
      if (body.workers.length) assert.equal(body.workers[0].lease_token, token);
      return reply({
        accepted: true,
        workers: [{ dispatch_id: 'dp_test', accepted: true }],
        instructions: instructions.splice(0),
      });
    }
    if (path.endsWith('/session')) return reply({ session: { id: 'ws_test' } });
    if (path.endsWith('/state')) return reply({ dispatch: { ...dispatch, state: body.state } });
    if (path.endsWith('/end')) return reply({ dispatch: { ...dispatch, state: 'ended' } });
    if (path.endsWith('/output')) return reply({ acknowledged_sequence: body.sequence });
    throw new Error(`Unknown fake route ${path}`);
  };
  const mcp = {
    async call(name, args) {
      mcpCalls.push({ name, args });
      if (name === 'whoami') return { structuredContent: { session_id: 'mcp-coordinator' } };
      if (name === 'claim_lead') return { structuredContent: { run_id: 'run_test' } };
      if (name === 'get_item')
        return {
          structuredContent: { item: { runs: [{ run_id: 'run_test', run_state: runState }] } },
        };
      if (name === 'heartbeat') return { structuredContent: { run_state: 'live' } };
      throw new Error(`Unknown fake MCP call ${name}`);
    },
    async close() {},
  };
  const adapter = {
    async prepare() {
      machineCalls.push('prepare');
      return root;
    },
    async start({ agentConfig, cwd, onUpdate, permissionPolicy }) {
      machineCalls.push('start');
      return startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
    },
    async teardown({ agent }) {
      machineCalls.push('teardown');
      await agent?.close();
    },
  };
  const loop = createDispatchLoop({
    baseUrl: 'http://127.0.0.1:7420',
    hostCapability: 'private-host-capability',
    runnerId: 'runner-test',
    agents: [
      {
        name: 'fake',
        command: process.execPath,
        args: [fakeAgent],
        env: { FAKE_AGENT_EVENTS: events },
      },
    ],
    repository: root,
    workersFolder: root,
    home: root,
    bridgePath: 'fake-bridge',
    fetchImpl,
    mcp,
    machines: { local: adapter },
    bridge: {
      async open() {
        return {
          mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
          sessionId: 'mcp-worker',
          async ready() {
            return 'mcp-worker';
          },
          async close() {},
        };
      },
    },
    clock: { now: () => now },
    log: (line) => logs.push(line),
  });
  t.after(async () => {
    await loop.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    events,
    calls,
    mcpCalls,
    logs,
    machineCalls,
    loop,
    setRunState: (value) => {
      runState = value;
    },
    wake: () => {
      instructions.push({ action: 'wake', dispatch_id: 'dp_test', run_id: 'run_test' });
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

test('claim prepares local workspace, starts fake ACP agent, claims with composed brief and prompts it first', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  assert.deepEqual(h.machineCalls.slice(0, 2), ['prepare', 'start']);
  const claim = h.mcpCalls.find((entry) => entry.name === 'claim_lead');
  assert.equal(claim.args.brief, 'Docket composed brief with private instructions');
  assert.deepEqual(claim.args.orchestrator, {
    name: 'docket',
    dispatch_id: 'dp_test',
    session_id: 'mcp-coordinator',
  });
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.match(
    JSON.stringify(events.find((entry) => entry.event === 'prompt').prompt),
    /Docket composed brief/,
  );
  assert.ok(h.calls.some((entry) => entry.path.endsWith('/session')));
});

test('30-second heartbeat reports life and last output; ended run closes agent and ends dispatch', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.advance(30_000);
  await h.loop.heartbeat();
  const beat = h.calls.find((entry) => entry.path === '/agent/workers/heartbeat');
  assert.equal(beat.body.workers[0].process_state, 'alive');
  assert.ok(beat.body.workers[0].last_output.includes('Hello'));
  h.setRunState('ended');
  h.advance(30_000);
  await h.loop.heartbeat();
  assert.ok(h.calls.some((entry) => entry.path.endsWith('/end')));
  assert.ok(h.machineCalls.includes('teardown'));
});

test('park closes process but keeps claim; wake starts same run and sends resume instruction', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  h.advance(30_000);
  await h.loop.heartbeat();
  assert.ok(h.machineCalls.includes('teardown'));
  assert.equal(h.calls.filter((entry) => entry.path.endsWith('/end')).length, 0);
  h.wake();
  h.advance(30_000);
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((entry) => entry.event === 'prompt');
  assert.equal(prompts.length, 2);
  assert.match(JSON.stringify(prompts[1].prompt), /heartbeat first.*get_context/i);
  assert.equal(h.mcpCalls.filter((entry) => entry.name === 'claim_lead').length, 1);
});

test('runner log has no prompt, message text or capability', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.heartbeat();
  assert.doesNotMatch(h.logs.join('\n'), /private instructions|private-host-capability|Hello/);
});

test('worker config enables a separate workers folder', () => {
  const config = validateConfig({
    agents: [],
    repository: '.',
    chatsFolder: '.',
    workersFolder: './workers',
    workerBranchOwner: 'eps5000',
    bridgePath: '.',
    home: '.',
    workerMode: true,
  });
  assert.equal(config.workerMode, true);
  assert.equal(config.workersFolder, './workers');
  assert.throws(
    () =>
      validateConfig({
        agents: [],
        repository: '.',
        chatsFolder: '.',
        bridgePath: '.',
        home: '.',
        workerMode: true,
      }),
    /workersFolder/,
  );
});

test('local adapter prepares a branch from fetched latest main and preserves it on resume', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-git-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const repository = join(root, 'repo');
  const workersFolder = join(root, 'workers');
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', repository]);
  await exec('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repository });
  await exec('git', ['config', 'user.name', 'Test'], { cwd: repository });
  await exec('git', ['remote', 'add', 'origin', origin], { cwd: repository });
  await writeFile(join(repository, 'marker.txt'), 'first');
  await exec('git', ['add', '.'], { cwd: repository });
  await exec('git', ['commit', '-m', 'first'], { cwd: repository });
  await exec('git', ['push', '-u', 'origin', 'main'], { cwd: repository });
  await writeFile(join(repository, 'marker.txt'), 'latest');
  await exec('git', ['commit', '-am', 'latest'], { cwd: repository });
  await exec('git', ['push'], { cwd: repository });
  const machine = createMachines({ repository, workersFolder, workerBranchOwner: 'eps5000' }).local;
  const args = {
    dispatch: { item_id: 'DKT-1' },
    workspace: { branch_hint: '<owner>/dkt-1-build' },
  };
  const cwd = await machine.prepare(args);
  assert.equal(await readFile(join(cwd, 'marker.txt'), 'utf8'), 'latest');
  assert.equal(
    (await exec('git', ['branch', '--show-current'], { cwd })).stdout.trim(),
    'eps5000/dkt-1-build',
  );
  assert.equal(await machine.prepare(args), cwd);
});

test('docket-chats starts worker polling beside chat polling when worker mode is configured', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seen = new Set();
  let both;
  const observed = new Promise((resolve) => {
    both = resolve;
  });
  const server = createServer((req, res) => {
    seen.add(req.url);
    if (seen.has('/agent/chats/turns/wait') && seen.has('/agent/dispatches/wait')) both();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        req.url === '/agent/chats/turns/wait'
          ? { turn: null }
          : req.url === '/agent/dispatches/wait'
            ? { dispatch: null }
            : { ok: true },
      ),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const bridgePath = join(root, 'bridge.cjs');
  await writeFile(bridgePath, 'module.exports = () => ({ close: async () => {} });\n');
  const configPath = join(root, 'config.json');
  await writeFile(
    configPath,
    JSON.stringify({
      agents: [],
      repository: root,
      chatsFolder: join(root, 'chats'),
      workersFolder: join(root, 'workers'),
      workerBranchOwner: 'eps5000',
      workerMode: true,
      bridgePath,
      home: root,
    }),
  );
  const child = spawn(
    process.execPath,
    [resolve('tools/docket-chats/docket-chats.mjs'), configPath],
    {
      env: { ...process.env, DOCKET_CHATS_URL: `http://127.0.0.1:${server.address().port}` },
      stdio: 'ignore',
    },
  );
  try {
    await Promise.race([
      observed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Both runner loops did not start')), 5000),
      ),
    ]);
    assert.ok(seen.has('/agent/chats/turns/wait'));
    assert.ok(seen.has('/agent/dispatches/wait'));
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
});
