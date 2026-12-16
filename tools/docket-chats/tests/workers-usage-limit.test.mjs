/**
 * DKT-447: a worker whose agent hits its usage limit goes on with the next agent of the role's
 * order on the same run, or parks until the earliest reset. Two fake ACP agents, no real one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { endUsage } from '../lib/workers/box-loop.mjs';
import { startAgent } from '../lib/acp-client.mjs';

const fakeAgent = resolve('tools/docket-chats/tests/fake-agent.mjs');
const fixture = (name) => resolve(`tools/docket-chats/tests/fixtures/limits/${name}.json`);
const CLAUDE_RESET = '2030-01-01T01:00:00.000Z';
const CODEX_RESET = '2030-01-01T02:00:00.000Z';
const token = 'c'.repeat(64);
const BRIEF = 'Docket composed brief for DKT-1';

async function waitFor(predicate, label) {
  const deadline = Date.now() + 8000;
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/**
 * One fake Docket and two fake agents. `claude` is the role's agent and limited (claude.json);
 * `codex` is the fallback: `codexMode` 'turn-usage' reports tokens and cost, 'limit' is limited too.
 */
async function world(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docket-dkt447-'));
  const events = join(root, 'events.jsonl');
  const calls = [];
  const bridgeCalls = [];
  const messages = [];
  let instructions = [];
  let runState = 'open';
  let otherRunState = 'open';
  let offered = 0;
  let limitFailures = options.limitFailures ?? 0;
  const state = { now: Date.parse('2029-12-31T23:00:00.000Z') };
  const dispatch = {
    id: 'dp_limit',
    item_id: 'DKT-1',
    project_key: 'DKT',
    role: 'implementer',
    agent: 'claude',
    model: null,
    machine_id: 'wm_local',
    run_id: null,
  };
  // A second worker of the same runner, offered after the first (options.second).
  const other = { ...dispatch, id: 'dp_other', item_id: 'DKT-2' };
  const offers = options.second ? [dispatch, other] : [dispatch];
  const settings = {
    fallback: options.fallback ?? ['codex'],
    on_usage_limit: options.onUsageLimit ?? 'next',
  };
  const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, url, body });
    if (path === '/agent/dispatches/wait') {
      if (offered >= offers.length) return reply({ dispatch: null });
      return reply({ dispatch: offers[offered++], machine: { id: 'wm_local', kind: 'local' } });
    }
    if (path.endsWith('/claim'))
      return reply({
        dispatch: path.includes('dp_other') ? other : dispatch,
        lease_token: token,
        machine: { id: 'wm_local', kind: 'local', config: {} },
        workspace: { repository: root, base_ref: 'origin/main', branch_hint: 'w/dkt-1-limit' },
      });
    if (path.endsWith('/brief')) return reply({ brief: BRIEF });
    if (path === '/agent/chats/projects/DKT/settings') {
      if (options.settingsFail) return reply({}, 503);
      return reply({ settings });
    }
    if (path.endsWith('/limit')) {
      if (options.olderDocket) return reply({ error: { code: 'not_found' } }, 404);
      if (limitFailures-- > 0) return reply({ error: { code: 'unavailable' } }, 503);
      return reply({ fact: { agent: body.agent, reset_at: body.reset_at }, replaced: false });
    }
    if (path.endsWith('/messages')) {
      const ack = new URL(url).searchParams.get('ack');
      if (ack)
        for (const message of messages)
          if (ack.split(',').includes(message.id)) message.state = 'delivered';
      return reply({ messages: messages.filter((message) => message.state === 'queued') });
    }
    if (path === '/agent/workers/heartbeat')
      return reply({
        accepted: true,
        workers: body.workers.map((worker) => ({
          dispatch_id: worker.dispatch_id,
          accepted: true,
        })),
        instructions: instructions.splice(0),
      });
    if (path.endsWith('/session')) return reply({ session: { id: 'ws_test' } });
    if (path.endsWith('/state')) return reply({ dispatch: { ...dispatch, state: body.state } });
    if (path.endsWith('/end')) return reply({ dispatch: { ...dispatch, state: 'ended' } });
    throw new Error(`Unknown fake route ${path}`);
  };
  const mcp = {
    async call(name, args) {
      if (name === 'get_item' && args.id === 'DKT-2')
        return {
          structuredContent: {
            item: { runs: [{ run_id: 'run_other', run_state: otherRunState }] },
          },
        };
      if (name === 'get_item')
        return {
          structuredContent: { item: { runs: [{ run_id: 'run_test', run_state: runState }] } },
        };
      throw new Error(`Unknown fake MCP call ${name}`);
    },
    async close() {},
  };
  const adapter = {
    async prepare() {
      return root;
    },
    async openBridge({ dispatch: opened }) {
      const own = opened.id === 'dp_other';
      return {
        mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
        sessionId: `mcp-${bridgeCalls.length}`,
        async ready() {},
        async call(name, args) {
          bridgeCalls.push({ name, args });
          if (name === 'claim_lead') return { run_id: own ? 'run_other' : 'run_test' };
          if (name === 'heartbeat') return { run_state: 'live' };
          if (name === 'park_run') {
            await options.parkGate;
            if (own) otherRunState = 'parked';
            else runState = 'parked';
            return { run_state: 'parked', resume_ready: false };
          }
          if (name === 'release_lead') return { released: true };
          throw new Error(`Unknown bridge call ${name}`);
        },
        async close() {},
      };
    },
    async start({ agentConfig, cwd, onUpdate, permissionPolicy }) {
      return startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
    },
    async teardown({ agent }) {
      await agent?.close();
    },
  };
  const agentEnv = (name, env) => ({ FAKE_AGENT_EVENTS: events, FAKE_AGENT_NAME: name, ...env });
  const loop = createDispatchLoop({
    baseUrl: 'http://127.0.0.1:7420',
    hostCapability: 'made-up-capability',
    agents: [
      {
        name: 'claude',
        command: process.execPath,
        args: [fakeAgent],
        env: agentEnv('claude', {
          FAKE_ACP_MODE: 'limit',
          FAKE_ACP_LIMIT_FIXTURE: fixture(options.claudeFixture ?? 'claude'),
          FAKE_ACP_LIMIT_ONCE_FILE: join(root, 'claude-limited-once'),
          ...(options.claudeLimitFrom && { FAKE_ACP_LIMIT_FROM: String(options.claudeLimitFrom) }),
        }),
      },
      {
        name: 'codex',
        command: process.execPath,
        args: [fakeAgent],
        env: agentEnv('codex', {
          FAKE_ACP_MODE: options.codexMode ?? 'turn-usage',
          FAKE_ACP_LIMIT_FIXTURE: fixture('codex'),
        }),
      },
      { name: 'gemini', command: process.execPath, args: [fakeAgent], env: agentEnv('gemini', {}) },
    ],
    home: root,
    bridgePath: 'fake-bridge',
    fetchImpl,
    mcp,
    machines: { local: adapter },
    clock: { now: () => state.now },
    log: (line) => process.env.DKT447_LOG && console.error('LOG', line),
  });
  t.after(async () => {
    await loop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const agentEvents = async () =>
    (await readFile(events, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const prompts = async (agent) =>
    (await agentEvents())
      .filter((event) => event.event === 'prompt' && event.agent === agent)
      .map((event) => event.prompt.map((part) => part.text).join(''));
  const posted = (suffix) => calls.filter((call) => call.path.endsWith(suffix));
  return {
    loop,
    state,
    calls,
    bridgeCalls,
    messages,
    prompts,
    posted,
    setRun: (value) => (runState = value),
    setOtherRun: (value) => (otherRunState = value),
    instruct: (value) => instructions.push(value),
  };
}

const claims = (w) => w.bridgeCalls.filter((call) => call.name === 'claim_lead');
const sessions = (w) => w.posted('/session').map((call) => call.body);

test('a usage limit on the first agent goes on with the next agent on the same run, with no second claim', async (t) => {
  const w = await world(t);
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  assert.equal(claims(w).length, 1, 'one claim only');
  assert.deepEqual(
    sessions(w).map((s) => [s.agent, s.run_id]),
    [
      ['claude', 'run_test'],
      ['codex', 'run_test'],
    ],
  );
  const [prompt] = await w.prompts('codex');
  assert.match(prompt, /^Continue run run_test/);
  assert.ok(prompt.includes(BRIEF), 'the next agent gets the brief');
  assert.deepEqual(
    w.posted('/limit').map((call) => [call.body.agent, call.body.reset_at]),
    [['claude', CLAUDE_RESET]],
  );
  assert.ok(!w.bridgeCalls.some((call) => call.name === 'park_run'), 'a switch parks nothing');
});

test("the project's on_usage_limit wait parks the run until the reset instead of switching", async (t) => {
  const w = await world(t, { onUsageLimit: 'wait' });
  await w.loop.dispatchOnce();
  await waitFor(() => w.bridgeCalls.some((call) => call.name === 'park_run'), 'the park');
  const park = w.bridgeCalls.find((call) => call.name === 'park_run');
  assert.equal(park.args.run_id, 'run_test');
  assert.deepEqual(park.args.waiting_on, { until: CLAUDE_RESET });
  assert.match(park.args.reason, /until 01:00 UTC/);
  await waitFor(
    () => w.posted('/state').some((call) => call.body.state === 'parked'),
    'the parked report',
  );
  assert.equal((await w.prompts('codex')).length, 0, 'no fallback agent starts');
  assert.deepEqual(
    sessions(w).map((s) => s.agent),
    ['claude'],
  );
});

test('an unreadable settings read waits for the reset rather than guess an order', async (t) => {
  const w = await world(t, { settingsFail: true });
  await w.loop.dispatchOnce();
  await waitFor(() => w.bridgeCalls.some((call) => call.name === 'park_run'), 'the park');
  assert.equal((await w.prompts('codex')).length, 0);
});

test('with every agent limited the run parks until the earliest reset and wakes after it on that agent', async (t) => {
  const w = await world(t, { codexMode: 'limit' });
  await w.loop.dispatchOnce();
  await waitFor(() => w.bridgeCalls.some((call) => call.name === 'park_run'), 'the park');
  const park = w.bridgeCalls.find((call) => call.name === 'park_run');
  // Codex was limited until 02:00, Claude until 01:00: the earliest is Claude's.
  assert.deepEqual(park.args.waiting_on, { until: CLAUDE_RESET });
  assert.match(park.args.reason, /^Usage limit: no working agent until 01:00 UTC/);
  await waitFor(
    () => w.posted('/state').some((call) => call.body.state === 'parked'),
    'the parked report',
  );
  await w.loop.waitForStarts(); // The agent is gone.
  // Docket's wait check raises resume_ready after the reset; its heartbeat brings the wake.
  w.state.now = Date.parse(CLAUDE_RESET) + 1000;
  w.setRun('open');
  w.instruct({ action: 'wake', dispatch_id: 'dp_limit', reason: 'Run resume_ready' });
  await w.loop.heartbeat();
  await waitFor(async () => (await w.prompts('claude')).length === 2, 'the woken agent prompt');
  assert.equal(claims(w).length, 1, 'still one claim');
  assert.deepEqual(
    sessions(w).map((s) => [s.agent, s.run_id]),
    [
      ['claude', 'run_test'],
      ['codex', 'run_test'],
      ['claude', 'run_test'],
    ],
  );
  assert.match((await w.prompts('claude'))[1], /^Continue run run_test/);
  assert.deepEqual(
    w.posted('/limit').map((call) => [call.body.agent, call.body.reset_at]),
    [
      ['claude', CLAUDE_RESET],
      ['codex', CODEX_RESET],
    ],
  );
});

test('an agent outside the role order is never used, even when it is configured and free', async (t) => {
  // gemini is configured on this runner but not in the project's order.
  const w = await world(t, { fallback: [] });
  await w.loop.dispatchOnce();
  await waitFor(() => w.bridgeCalls.some((call) => call.name === 'park_run'), 'the park');
  assert.equal((await w.prompts('gemini')).length, 0);
  assert.equal((await w.prompts('codex')).length, 0);
});

test('against an older Docket that has no limit route the worker still switches', async (t) => {
  const w = await world(t, { olderDocket: true });
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  assert.equal(w.posted('/limit').length, 1, 'tried once, then dropped');
  await w.loop.heartbeat();
  assert.equal(w.posted('/limit').length, 1, 'a 404 is not retried');
});

test('a failure that is not a usage limit switches nothing', async (t) => {
  const w = await world(t, { claudeFixture: 'unknown' });
  await w.loop.dispatchOnce();
  await w.loop.waitForTurns();
  assert.equal(w.posted('/limit').length, 0);
  assert.equal((await w.prompts('codex')).length, 0);
  assert.ok(!w.bridgeCalls.some((call) => call.name === 'park_run'));
});

test('a message turn cut by the limit gives its message to the next agent', async (t) => {
  const w = await world(t, { claudeLimitFrom: 2 });
  await w.loop.dispatchOnce();
  await w.loop.waitForTurns();
  w.messages.push({ id: 'wm_1', from: 'owner', body: 'Also fix the label', state: 'queued' });
  await w.loop.heartbeat();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  assert.ok((await w.prompts('claude'))[1].includes('Also fix the label'));
  assert.ok((await w.prompts('codex'))[0].includes('Also fix the label'));
  await w.loop.waitForTurns();
  assert.equal(w.messages[0].state, 'delivered');
});

test('the end report carries the tokens and cost its agents reported', async (t) => {
  const w = await world(t);
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  await w.loop.waitForTurns();
  w.setRun('finished');
  await w.loop.heartbeat();
  const [end] = w.posted('/end');
  assert.equal(end.body.outcome, 'ended');
  // fake-agent's turn-usage: 7 input and 3 output tokens, and a usage_update of $0.02.
  assert.deepEqual(end.body.usage, { input_tokens: 7, output_tokens: 3, cost_usd: 0.02 });
});

test('an end report says so when the agents reported no tokens or cost', async (t) => {
  const w = await world(t, { codexMode: 'no-usage' });
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  await w.loop.waitForTurns();
  w.setRun('finished');
  await w.loop.heartbeat();
  const [end] = w.posted('/end');
  assert.ok(Object.hasOwn(end.body, 'usage'), 'usage is sent');
  assert.equal(end.body.usage, null);
});

test('a limit report Docket could not take is sent again with the same key', async (t) => {
  const w = await world(t, { limitFailures: 1 });
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  assert.equal(w.posted('/limit').length, 1);
  await w.loop.heartbeat();
  await waitFor(() => w.posted('/limit').length === 2, 'the report sent again');
  const [first, again] = w.posted('/limit').map((call) => call.body);
  assert.deepEqual(again, first, 'the same key and body');
  await w.loop.heartbeat();
  assert.equal(w.posted('/limit').length, 2, 'once taken, it is not sent again');
});

test('the order skips an agent this runner has not configured', async (t) => {
  const w = await world(t, { fallback: ['ghost', 'codex'] });
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the fallback agent prompt');
  assert.deepEqual(
    sessions(w).map((s) => s.agent),
    ['claude', 'codex'],
  );
});

test('a wake before the reset starts no limited agent; it waits for the reset', async (t) => {
  const w = await world(t, { codexMode: 'limit' });
  await w.loop.dispatchOnce();
  await waitFor(
    () => w.posted('/state').some((call) => call.body.state === 'parked'),
    'the parked report',
  );
  await w.loop.waitForStarts();
  // A message wakes the run at 00:00; Claude is limited until 01:00 (it would be free now).
  w.instruct({ action: 'wake', dispatch_id: 'dp_limit', reason: 'Message' });
  await w.loop.heartbeat();
  await w.loop.waitForStarts();
  await w.loop.heartbeat();
  await w.loop.waitForStarts();
  assert.equal((await w.prompts('claude')).length, 1, 'no start before the reset');
  assert.equal(sessions(w).length, 2);
  w.state.now = Date.parse(CLAUDE_RESET) + 1000;
  await w.loop.heartbeat();
  await waitFor(async () => (await w.prompts('claude')).length === 2, 'the start after the reset');
  assert.equal(claims(w).length, 1, 'still one claim');
});

test('a wake that comes while the limit parks the worker is kept, and wakes it after the park', async (t) => {
  let release;
  const parkGate = new Promise((done) => (release = done));
  const w = await world(t, { codexMode: 'limit', parkGate });
  await w.loop.dispatchOnce();
  await waitFor(() => w.bridgeCalls.some((call) => call.name === 'park_run'), 'the park call');
  // Docket's resume_ready, sent once, arrives while park_run is still under way.
  w.state.now = Date.parse(CLAUDE_RESET) + 1000;
  w.instruct({ action: 'wake', dispatch_id: 'dp_limit', reason: 'Run resume_ready' });
  await w.loop.heartbeat();
  release();
  await waitFor(
    () => w.posted('/state').some((call) => call.body.state === 'parked'),
    'the parked report',
  );
  await w.loop.waitForStarts();
  await w.loop.heartbeat(); // No instruction this time: the kept wake starts the agent.
  await waitFor(async () => (await w.prompts('claude')).length === 2, 'the woken agent prompt');
  assert.equal(claims(w).length, 1, 'still one claim');
});

test("a box worker's end usage is taken once, so a repeated end report is the same", () => {
  const box = {};
  assert.deepEqual(
    endUsage(box, () => ({ cost_usd: 0.02 })),
    { cost_usd: 0.02 },
  );
  assert.deepEqual(
    endUsage(box, () => ({ cost_usd: 0.05 })),
    { cost_usd: 0.02 },
  );
  const none = {};
  assert.equal(
    endUsage(none, () => null),
    null,
  );
  assert.equal(
    endUsage(none, () => ({ input_tokens: 1 })),
    null,
  );
});

/** The second worker starts on Claude (its limit was used up by the first), then its run parks. */
async function parkTheOther(w) {
  await w.loop.dispatchOnce();
  await waitFor(
    async () =>
      (await w.prompts('claude')).some((p) => p.includes(BRIEF) && sessionOf(w, 'dp_other')),
    'the second worker prompt',
  );
  await w.loop.waitForStarts();
  w.setOtherRun('parked'); // Parked for another reason, such as waiting on a review.
  await w.loop.heartbeat();
  await waitFor(() => stateOf(w, 'dp_other').includes('parked'), 'the second worker parked');
  w.setOtherRun('open');
  w.instruct({ action: 'wake', dispatch_id: 'dp_other', reason: 'Message' });
  await w.loop.heartbeat();
}
const sessionOf = (w, id) =>
  w
    .posted('/session')
    .filter((call) => call.path.includes(id))
    .map((call) => call.body.agent);
const stateOf = (w, id) =>
  w
    .posted('/state')
    .filter((call) => call.path.includes(id))
    .map((call) => call.body.state);

test('a parked worker woken after another worker found its agent limited goes on with a free agent', async (t) => {
  const w = await world(t, { second: true });
  await w.loop.dispatchOnce();
  await waitFor(async () => (await w.prompts('codex')).length === 1, 'the first worker switched');
  await parkTheOther(w);
  await waitFor(
    async () => (await w.prompts('codex')).some((p) => p.startsWith('Continue run run_other')),
    'the second worker on the free agent',
  );
  assert.deepEqual(sessionOf(w, 'dp_other'), ['claude', 'codex']);
});

test('a parked worker woken while every agent is limited waits for the earliest reset and says why', async (t) => {
  const w = await world(t, { second: true, codexMode: 'limit' });
  await w.loop.dispatchOnce();
  await waitFor(() => stateOf(w, 'dp_limit').includes('parked'), 'the first worker parked');
  await w.loop.waitForStarts();
  await parkTheOther(w);
  await w.loop.waitForStarts();
  const reasons = w
    .posted('/state')
    .filter((call) => call.path.includes('dp_other') && call.body.state === 'parked')
    .map((call) => call.body.reason);
  assert.equal(reasons.at(-1), 'Usage limit: no working agent until 01:00 UTC');
  assert.deepEqual(sessionOf(w, 'dp_other'), ['claude'], 'nothing started before the reset');
  w.state.now = Date.parse(CLAUDE_RESET) + 1000;
  await w.loop.heartbeat();
  await waitFor(
    async () => (await w.prompts('claude')).some((p) => p.startsWith('Continue run run_other')),
    'the second worker after the reset',
  );
  assert.deepEqual(sessionOf(w, 'dp_other'), ['claude', 'claude']);
});
