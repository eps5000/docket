import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { createMachines } from '../lib/workers/machines.mjs';
import * as workerMachines from '../lib/workers/machines.mjs';
import { startAgent } from '../lib/acp-client.mjs';
import { validateConfig } from '../lib/config.mjs';

const fakeAgent = resolve('tools/docket-chats/tests/fake-agent.mjs');
const token = 'a'.repeat(64);
const exec = promisify(execFile);

async function waitFor(predicate, label) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function harness(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docket-workers-'));
  const events = join(root, 'events.jsonl');
  const turnGate = join(root, 'turn-gate');
  const calls = [];
  const messages = [];
  const mcpCalls = [];
  const bridgeCalls = [];
  const logs = [];
  const machineCalls = [];
  let runState = 'open';
  let resumeHeartbeatState = 'live';
  let pending = 0;
  let instructions = [];
  let now = 0;
  let leaseExpired = false;
  let failSession = false;
  let failNextSession = false;
  let failPrepare = false;
  let failTeardown = false;
  let failEnd = Boolean(options.pendingEndReplay);
  const goneIds = new Set();
  let loseClaimResponse = false;
  let failParkReport = false;
  let rejectNextParkReport = null;
  let loseNextParkReportResponse = false;
  let loseNextWorkingReportResponse = false;
  let failNextRunRead = false;
  const acceptedParkKeys = new Set();
  let parkReportGate = null;
  let failBrief = false;
  let failNextMessageRead = false;
  let failNextMessageAck = false;
  const messageReadGates = [];
  const snapshotMessageReadGates = [];
  let snapshotMessageReadStarted = 0;
  let messageAckGate = null;
  let loseNextBeatResponse = false;
  let lostBeat = null;
  let heartbeatResponseGate = null;
  let failNextHeartbeatStatus = null;
  const rejectedHeartbeatKeys = new Map();
  let requeueLostClaim = false;
  let claimResponseGates = [];
  let waitGate = null;
  let endGate = null;
  const allAgents = [];
  let lastAgent;
  let updateFn;
  let unblockStart;
  let wakeGate;
  let teardownGate;
  const startGate = options.pauseStart
    ? new Promise((resolve) => {
        unblockStart = resolve;
      })
    : null;
  let releaseStage;
  let stageReached = null;
  const stageGate = options.pauseStage
    ? new Promise((resolve) => {
        releaseStage = resolve;
      })
    : null;
  let prepares = 0;
  const pauseStage = async (stage) => {
    if (options.pauseStage !== stage) return;
    // DKT-687: a wake's step, not the first start's.
    if (options.pauseWake && prepares < 2) return;
    stageReached = stage;
    await stageGate;
  };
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
  const dispatches = [
    dispatch,
    ...(options.twoWorkers ? [{ ...dispatch, id: 'dp_other', item_id: 'DKT-2' }] : []),
  ];
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, url, body, headers: init.headers });
    assert.equal(init.headers['x-docket-host-capability'], 'private-host-capability');
    const reply = (value) => new Response(JSON.stringify(value), { status: 200 });
    if (path === '/agent/dispatches/wait') {
      if (waitGate) {
        const gate = waitGate;
        waitGate = null;
        await gate;
      }
      if (pending >= dispatches.length) return reply({ dispatch: null });
      return reply({ dispatch: dispatches[pending++] });
    }
    if (path.endsWith('/claim')) {
      if (goneIds.has(path.split('/')[3])) return new Response('{}', { status: 409 });
      if (loseClaimResponse) {
        loseClaimResponse = false;
        if (requeueLostClaim) pending = 0;
        throw new Error('claim response lost');
      }
      if (path.split('/')[3] === 'dp_test' && claimResponseGates.length)
        await claimResponseGates.shift();
      const claimed =
        dispatches.find((candidate) => candidate.id === path.split('/')[3]) || dispatch;
      return reply({
        dispatch: claimed,
        lease_token: token,
        machine: { id: 'wm_local', kind: options.machineKind || 'local', config: {} },
        workspace: {
          ...(options.remoteSignIn && { remote_sign_in: options.remoteSignIn }),
          repository: root,
          base_ref: 'origin/main',
          branch_hint: 'eps5000/dkt-1-build-the-thing',
          branch_rule: 'eps5000/<ticket>-<slug>',
        },
      });
    }
    if (path.endsWith('/brief')) {
      await pauseStage('brief');
      if (failBrief) {
        failBrief = false;
        return new Response('{}', { status: 503 });
      }
      assert.equal(init.headers['x-docket-dispatch-lease'], token);
      return reply({ brief: 'Docket composed brief with private instructions' });
    }
    if (path === '/agent/dispatches/dp_test/messages') {
      if (new URL(url).searchParams.has('ack')) {
        if (messageAckGate) {
          const gate = messageAckGate;
          messageAckGate = null;
          await gate;
        }
        if (failNextMessageAck) {
          failNextMessageAck = false;
          return new Response('{}', { status: 503 });
        }
        const ids = new URL(url).searchParams.get('ack').split(',');
        for (const message of messages) if (ids.includes(message.id)) message.state = 'delivered';
      } else if (failNextMessageRead) {
        failNextMessageRead = false;
        return new Response('{}', { status: 503 });
      } else if (snapshotMessageReadGates.length) {
        const snapshot = messages.filter((message) => message.state === 'queued');
        snapshotMessageReadStarted += 1;
        await snapshotMessageReadGates.shift()();
        return reply({ messages: snapshot });
      } else if (messageReadGates.length) {
        await messageReadGates.shift();
      }
      return reply({ messages: messages.filter((message) => message.state === 'queued') });
    }
    if (path === '/agent/workers/heartbeat') {
      if (body.workers.length) assert.equal(body.workers[0].lease_token, token);
      if (failNextHeartbeatStatus) {
        rejectedHeartbeatKeys.set(body.idempotency_key, failNextHeartbeatStatus);
        failNextHeartbeatStatus = null;
      }
      if (rejectedHeartbeatKeys.has(body.idempotency_key))
        return new Response('{}', { status: rejectedHeartbeatKeys.get(body.idempotency_key) });
      leaseExpired = false;
      if (lostBeat) {
        if (body.idempotency_key !== lostBeat.key || JSON.stringify(body) !== lostBeat.body)
          return reply({ accepted: true, workers: [], instructions: [] });
        const answer = lostBeat.answer;
        lostBeat = null;
        if (heartbeatResponseGate) {
          const gate = heartbeatResponseGate;
          heartbeatResponseGate = null;
          await gate;
        }
        return reply(answer);
      }
      const answer = {
        accepted: true,
        workers: body.workers.map((worker) => ({
          dispatch_id: worker.dispatch_id,
          accepted: true,
        })),
        instructions: instructions.splice(0),
      };
      if (loseNextBeatResponse) {
        loseNextBeatResponse = false;
        lostBeat = { key: body.idempotency_key, body: JSON.stringify(body), answer };
        throw new Error('heartbeat response lost');
      }
      return reply(answer);
    }
    if (path.endsWith('/session')) {
      await pauseStage('session');
      if (failSession) return new Response('{}', { status: 409 });
      if (failNextSession) {
        failNextSession = false;
        return new Response('{}', { status: 503 });
      }
      return reply({ session: { id: 'ws_test' } });
    }
    if (path.endsWith('/state') || path.endsWith('/end')) {
      if (path.endsWith('/state') && body.state === 'working') await pauseStage('working_state');
      if (path.endsWith('/state') && body.state === 'parked' && parkReportGate) {
        const gate = parkReportGate;
        parkReportGate = null;
        await gate;
      }
      if (path.endsWith('/end') && endGate) {
        const gate = endGate;
        endGate = null;
        await gate;
      }
      if (goneIds.has(path.split('/')[3])) return new Response('{}', { status: 409 });
      if (path.endsWith('/state') && body.state === 'parked' && failParkReport) {
        failParkReport = false;
        return new Response('{}', { status: 503 });
      }
      if (path.endsWith('/state') && body.state === 'parked' && rejectNextParkReport) {
        const status = rejectNextParkReport;
        rejectNextParkReport = null;
        return new Response('{}', { status });
      }
      if (path.endsWith('/state') && body.state === 'parked') {
        acceptedParkKeys.add(body.idempotency_key);
        if (loseNextParkReportResponse) {
          loseNextParkReportResponse = false;
          throw new Error('parked report response lost');
        }
      }
      if (path.endsWith('/state') && body.state === 'working' && loseNextWorkingReportResponse) {
        loseNextWorkingReportResponse = false;
        throw new Error('working report response lost');
      }
      if (path.endsWith('/end') && failEnd) return new Response('{}', { status: 503 });
      if (leaseExpired) return new Response('{}', { status: 409 });
      return reply({
        dispatch: { ...dispatch, state: path.endsWith('/end') ? 'ended' : body.state },
      });
    }
    if (path.endsWith('/output')) return reply({ acknowledged_sequence: body.sequence });
    throw new Error(`Unknown fake route ${path}`);
  };
  const mcp = {
    async call(name, args) {
      mcpCalls.push({ name, args });
      if (name === 'whoami') return { structuredContent: { session_id: 'mcp-coordinator' } };
      if (name === 'claim_lead') return { structuredContent: { run_id: 'run_test' } };
      if (name === 'get_item') {
        if (failNextRunRead) {
          failNextRunRead = false;
          throw new Error('run read failed');
        }
        return {
          structuredContent: { item: { runs: [{ run_id: 'run_test', run_state: runState }] } },
        };
      }
      if (name === 'heartbeat') return { structuredContent: { run_state: 'live' } };
      throw new Error(`Unknown fake MCP call ${name}`);
    },
    async close() {},
  };
  const adapter = {
    async openBridge(args) {
      machineCalls.push({ method: 'openBridge', args });
      await pauseStage('bridge_open');
      return config.bridge.open(args);
    },
    async prepare(args) {
      machineCalls.push({ method: 'prepare', args });
      prepares += 1;
      await pauseStage('prepare');
      if (failPrepare) throw new Error('prepare failed');
      return root;
    },
    async start({ agentConfig, cwd, onUpdate, permissionPolicy, ...rest }) {
      machineCalls.push({ method: 'start', args: rest });
      await pauseStage('agent');
      if (startGate) await startGate;
      if (wakeGate) await wakeGate;
      updateFn = onUpdate;
      lastAgent = await startAgent(agentConfig, cwd, onUpdate, permissionPolicy);
      allAgents.push(lastAgent);
      return lastAgent;
    },
    async teardown({ agent, ...rest }) {
      machineCalls.push({ method: 'teardown', args: rest, hadAgent: Boolean(agent) });
      if (teardownGate) await teardownGate;
      await agent?.close();
      if (failTeardown) throw new Error('teardown failed');
    },
  };
  const config = {
    baseUrl: 'http://127.0.0.1:7420',
    hostCapability: 'private-host-capability',
    agents: [
      {
        name: 'fake',
        command: process.execPath,
        args: [fakeAgent],
        env: {
          FAKE_AGENT_EVENTS: events,
          ...(options.turnGate ? { FAKE_ACP_GATE: turnGate } : {}),
        },
      },
    ],
    repository: root,
    workersFolder: root,
    home: root,
    bridgePath: 'fake-bridge',
    fetchImpl,
    mcp,
    machines: { local: adapter, ssh: adapter },
    bridge: {
      async open() {
        return {
          mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
          sessionId: 'mcp-worker',
          async ready() {
            await pauseStage('bridge_ready');
            return 'mcp-worker';
          },
          async call(name, args) {
            bridgeCalls.push({ name, args });
            if (name === 'claim_lead') {
              await pauseStage('claim_lead');
              return { run_id: 'run_test' };
            }
            if (name === 'heartbeat') {
              await pauseStage('resume');
              return { run_state: resumeHeartbeatState };
            }
            if (name === 'release_lead') return { released: true };
            throw new Error(`Unknown bridge call ${name}`);
          },
          async heartbeat(runId) {
            return this.call('heartbeat', { run_id: runId });
          },
          async close() {},
        };
      },
    },
    clock: { now: () => now },
    log: (line) => logs.push(line),
    ...(options.credentials && { credentials: options.credentials }),
  };
  if (options.pendingEndReplay) {
    await mkdir(join(root, 'workers'));
    await writeFile(
      join(root, 'workers', 'state.json'),
      JSON.stringify({
        version: 1,
        runner_id: 'runner-test',
        claims: [
          {
            id: 'dp_pending',
            dispatch: { ...dispatch, id: 'dp_pending' },
            lease: token,
            status: 'ending',
            pendingEnd: {
              idempotency_key: 'pending-end',
              outcome: 'ended',
              reason: 'Run finished',
              observed_at: new Date(0).toISOString(),
            },
          },
        ],
      }),
    );
  }
  if (options.replayClaiming) {
    await mkdir(join(root, 'workers'));
    await writeFile(
      join(root, 'workers', 'state.json'),
      JSON.stringify({
        version: 1,
        runner_id: 'runner-test',
        claims: [
          {
            id: 'dp_test',
            dispatch,
            lease: token,
            status: 'claiming',
            ...(options.replayStopped ? { stopRequested: true, stopReason: STOPPED } : {}),
          },
        ],
      }),
    );
  }
  const observeStarts = (value) => {
    if (options.backgroundStarts || !value.waitForStarts) return value;
    const heartbeat = value.heartbeat;
    const replay = value.replay;
    value.heartbeat = async () => {
      const result = await heartbeat();
      await value.waitForStarts();
      return result;
    };
    value.replay = async () => {
      const result = await replay();
      await value.waitForStarts();
      return result;
    };
    return value;
  };
  let loop = observeStarts(createDispatchLoop(config));
  t.after(async () => {
    await loop.close();
    await Promise.all(allAgents.map((agent) => agent.close().catch(() => {})));
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    events,
    turnGate,
    messages,
    calls,
    mcpCalls,
    bridgeCalls,
    logs,
    machineCalls,
    bridge: config.bridge,
    config,
    get loop() {
      return loop;
    },
    async restart() {
      await loop.close();
      loop = observeStarts(createDispatchLoop(config));
      await loop.replay();
      return loop;
    },
    dispatch,
    expireLease: () => {
      leaseExpired = true;
    },
    failSession: () => {
      failSession = true;
    },
    failNextSession: () => {
      failNextSession = true;
    },
    failPrepare: () => {
      failPrepare = true;
    },
    failTeardown: () => {
      failTeardown = true;
    },
    failEnd: (value) => {
      failEnd = value;
    },
    gone: (id = 'dp_test') => {
      goneIds.add(id);
    },
    loseClaimResponse: () => {
      loseClaimResponse = true;
    },
    loseAndRequeueClaim: () => {
      loseClaimResponse = true;
      requeueLostClaim = true;
    },
    pauseClaimResponses(count) {
      const releases = [];
      claimResponseGates = Array.from(
        { length: count },
        () => new Promise((resolve) => releases.push(resolve)),
      );
      return releases;
    },
    pauseNextWait() {
      let release;
      waitGate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    pauseNextEnd() {
      let release;
      endGate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    failParkReport: () => {
      failParkReport = true;
    },
    rejectNextParkReport: (status) => {
      rejectNextParkReport = status;
    },
    loseNextParkReportResponse: () => {
      loseNextParkReportResponse = true;
    },
    loseNextWorkingReportResponse: () => {
      loseNextWorkingReportResponse = true;
    },
    failNextRunRead: () => {
      failNextRunRead = true;
    },
    acceptedParkCount: () => acceptedParkKeys.size,
    pauseNextParkReport() {
      let release;
      parkReportGate = new Promise((resolve) => (release = resolve));
      return () => release();
    },
    failBrief: () => {
      failBrief = true;
    },
    failNextMessageRead: () => {
      failNextMessageRead = true;
    },
    failNextMessageAck: () => {
      failNextMessageAck = true;
    },
    pauseNextMessageRead() {
      let release;
      messageReadGates.push(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      return release;
    },
    pauseNextMessageReadAfterSnapshot() {
      let release;
      snapshotMessageReadGates.push(() => new Promise((resolve) => (release = resolve)));
      return () => release?.();
    },
    snapshotMessageReadStarted: () => snapshotMessageReadStarted,
    pauseNextMessageAck() {
      let release;
      messageAckGate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    loseNextBeatResponse: () => {
      loseNextBeatResponse = true;
    },
    pauseNextHeartbeatResponse() {
      let release;
      heartbeatResponseGate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    failNextHeartbeatStatus: (status) => {
      failNextHeartbeatStatus = status;
    },
    queueMessage: (id, body, from = 'owner') => messages.push({ id, body, from, state: 'queued' }),
    emitOutput: (text) => updateFn?.('fake-session', { text }),
    lastAgent: () => lastAgent,
    unblockStart: () => unblockStart?.(),
    stageReached: () => stageReached,
    unblockStage: () => releaseStage?.(),
    pauseNextStart() {
      wakeGate = new Promise((resolve) => {
        this.unblockNextStart = () => {
          wakeGate = null;
          resolve();
        };
      });
    },
    pauseNextTeardown() {
      teardownGate = new Promise((resolve) => {
        this.unblockNextTeardown = () => {
          teardownGate = null;
          resolve();
        };
      });
    },
    setRunState: (value) => {
      runState = value;
    },
    setResumeHeartbeatState: (value) => {
      resumeHeartbeatState = value;
    },
    wake: (id = 'dp_test') => {
      instructions.push({ action: 'wake', dispatch_id: id, run_id: 'run_test' });
    },
    stop: (id = 'dp_test') => {
      instructions.push({ action: 'stop', dispatch_id: id, reason: 'Stopped by the owner' });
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
  assert.deepEqual(
    h.machineCalls.slice(0, 3).map((entry) => entry.method),
    ['prepare', 'openBridge', 'start'],
  );
  const claim = h.bridgeCalls.find((entry) => entry.name === 'claim_lead');
  assert.equal(claim.args.brief, 'Docket composed brief with private instructions');
  assert.deepEqual(claim.args.orchestrator, {
    name: 'docket',
    dispatch_id: 'dp_test',
    session_id: 'mcp-worker',
  });
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.match(
    JSON.stringify(events.find((entry) => entry.event === 'prompt').prompt),
    /Docket composed brief/,
  );
  assert.ok(h.calls.some((entry) => entry.path.endsWith('/session')));
});

test('machine adapter bridge supplies the worker session and claim', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  assert.ok(h.machineCalls.some((call) => call.method === 'openBridge'));
  assert.ok(h.bridgeCalls.some((call) => call.name === 'claim_lead'));
  assert.ok(h.machineCalls.some((call) => call.method === 'teardown'));
});

test('SSH worker keeps the docket bridge name when its remote agent lacks the override', async (t) => {
  const h = await harness(t, { machineKind: 'ssh' });
  h.config.agents[0].bridge_server_name = 'docket_chats_bridge';
  await h.loop.dispatchOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const session = events.find((event) => event.event === 'new');
  assert.equal(session.mcpServers[0].name, 'docket');
});

test('local adapter exposes the bridge contract with a late session ID', async () => {
  let ready = false;
  const machine = createMachines({
    bridge: {
      async open() {
        return {
          mcpServer: { name: 'docket', command: 'fake', args: [], env: [] },
          get sessionId() {
            assert.equal(ready, true);
            return 'late-local';
          },
          async ready() {
            ready = true;
          },
          async call() {
            return { ok: true };
          },
          async close() {},
          extra: true,
        };
      },
    },
  }).local;
  const bridge = await machine.openBridge({ dispatch: { item_id: 'DKT-1', project_key: 'DKT' } });
  assert.deepEqual(
    Object.keys(bridge).sort(),
    ['mcpServer', 'sessionId', 'ready', 'call', 'close'].sort(),
  );
  await bridge.ready();
  assert.equal(bridge.sessionId, 'late-local');
  assert.deepEqual(await bridge.call('heartbeat', { run_id: 'run_test' }), { ok: true });
  await bridge.close();
});

test('adapter bridge contract waits for late session ID and uses only its public members', async (t) => {
  const h = await harness(t);
  let ready = false;
  let closed = false;
  h.bridge.open = async () => ({
    mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
    get sessionId() {
      assert.equal(ready, true);
      return 'late-session';
    },
    async ready() {
      ready = true;
    },
    async call(name, args) {
      h.bridgeCalls.push({ name, args });
      if (name === 'claim_lead') return { run_id: 'run_test' };
      if (name === 'heartbeat') return { run_state: 'live' };
      throw new Error(`unexpected bridge call ${name}`);
    },
    async close() {
      closed = true;
    },
  });
  await h.loop.dispatchOnce();
  assert.equal(
    h.bridgeCalls.find((call) => call.name === 'claim_lead').args.orchestrator.session_id,
    'late-session',
  );
  h.setRunState('parked');
  await h.loop.heartbeat();
  assert.equal(closed, true);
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
  assert.ok(h.machineCalls.some((entry) => entry.method === 'teardown'));
});

test('park closes the agent without ending its dispatch', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  assert.ok(h.machineCalls.some((entry) => entry.method === 'teardown'));
  assert.equal(h.calls.filter((entry) => entry.path.endsWith('/end')).length, 0);
});

test('wake resumes the parked run with one new session and no second claim', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'claim_lead').length, 1);
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const prompts = events.filter((event) => event.event === 'prompt');
  assert.match(
    JSON.stringify(prompts.at(-1).prompt),
    /Continue run run_test; heartbeat first; read get_context/,
  );
});

test('queued message turn never holds the shared heartbeat or its lease', async (t) => {
  const h = await harness(t, { turnGate: true });
  await writeFile(h.turnGate, 'go');
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  await rm(h.turnGate);
  h.queueMessage('msg_next', 'Next worker instruction');
  const beat = h.loop.heartbeat();
  try {
    assert.equal(
      await Promise.race([
        beat.then(() => 'heartbeat returned'),
        new Promise((done) => setTimeout(() => done('heartbeat blocked'), 500)),
      ]),
      'heartbeat returned',
    );
    await new Promise((done) => setTimeout(done, 100));
    await h.loop.heartbeat();
    await new Promise((done) => setTimeout(done, 100));
    // The agent has the message, but its turn isn't over, so Docket doesn't count it yet.
    assert.equal(h.calls.filter((call) => call.url.includes('?ack=')).length, 0);
    assert.equal(h.messages[0].state, 'queued');
  } finally {
    await writeFile(h.turnGate, 'go');
    await beat;
  }
  await h.loop.waitForTurns();
  assert.equal(h.messages[0].state, 'delivered');
});

test('failed acknowledgment retries without prompting a queued message twice', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  h.queueMessage('msg_once', 'Do this once');
  h.failNextMessageAck();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.messages[0].state, 'queued');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Do this once')).length,
    1,
  );
  assert.equal(h.messages[0].state, 'delivered');
});

test('a read begun before acknowledgment settles cannot prompt the stale message again', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.queueMessage('msg_race', 'Only one raced prompt');
  const releaseAck = h.pauseNextMessageAck();
  await h.loop.heartbeat();
  await waitFor(
    () => h.calls.some((call) => new URL(call.url).searchParams.has('ack')),
    'message acknowledgment',
  );
  h.setRunState('parked');
  await h.loop.heartbeat();
  const releaseRead = h.pauseNextMessageReadAfterSnapshot();
  h.wake();
  const waking = h.loop.heartbeat();
  await waitFor(() => h.snapshotMessageReadStarted() === 1, 'overlapping message read');
  releaseAck();
  await waitFor(() => h.messages[0].state === 'delivered', 'acknowledgment');
  releaseRead();
  await waking;
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Only one raced prompt'))
      .length,
    1,
  );
});

test('acknowledged-message filter expires entries after the read window', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.queueMessage('msg_old_ack', 'Old acknowledged message');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.advance(61_000);
  h.queueMessage('msg_new_ack', 'New acknowledged message');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.messages[0].state = 'queued';
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Old acknowledged message'),
    ).length,
    2,
  );
});

test('a parked worker replays its local message receipt without a duplicate prompt', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  h.queueMessage('msg_park_receipt', 'Prompted before parking');
  h.failNextMessageAck();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  await h.restart();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Prompted before parking'),
    ).length,
    1,
  );
  assert.equal(h.messages[0].state, 'delivered');
});

for (const restarted of [false, true])
  test(`a failed acknowledgment is sent again while the worker stays parked, runner restarted: ${restarted}`, async (t) => {
    const h = await harness(t);
    await h.loop.dispatchOnce();
    await h.loop.waitForTurns();
    h.queueMessage('msg_parked', 'Answered before the park');
    h.failNextMessageAck();
    await h.loop.heartbeat();
    await h.loop.waitForTurns();
    h.setRunState('parked');
    const release = h.pauseNextMessageAck();
    if (restarted) await h.restart();
    const acks = () => h.calls.filter((call) => call.url.includes('msg_parked')).length;
    const before = acks();
    // Docket doesn't answer yet. No heartbeat waits for that, and none sends it a second time.
    for (let i = 0; i < 3; i++) await h.loop.heartbeat();
    assert.equal(acks(), before + 1);
    assert.equal(h.messages[0].state, 'queued');
    release();
    await waitFor(() => h.messages[0].state === 'delivered', 'the acknowledgment');
    await h.loop.heartbeat();
    assert.equal(acks(), before + 1);
    assert.equal(h.lastAgent().alive(), false);
    h.setRunState('open');
    h.wake();
    await h.loop.heartbeat();
    await h.loop.waitForTurns();
    assert.equal((await readFile(h.events, 'utf8')).split('Answered before the park').length, 2);
  });

test('a parked worker acknowledges at most 50 messages in one call', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  for (let i = 0; i < 51; i++) h.queueMessage(`msg_${i}`, `Message ${i}`);
  h.setRunState('open');
  h.wake();
  h.failNextMessageAck();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  const before = h.calls.length;
  for (let i = 0; i < 3; i++) {
    await h.loop.heartbeat();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const acks = h.calls.slice(before).filter((call) => call.url.includes('?ack='));
  assert.deepEqual(
    acks.map((call) => new URL(call.url).searchParams.get('ack').split(',').length),
    [50, 1],
  );
  assert.ok(h.messages.every((message) => message.state === 'delivered'));
});

test('a failed queued-message read cannot stop a parked worker wake', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Continue run')).length,
    1,
  );
});

test('a failed message read keeps the wake pending when the worker parks again', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_retry', 'Message that must survive a failed read');
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(saved.claims[0].messageReadPending, true);
  h.setRunState('open');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Message that must survive'),
    ).length,
    1,
  );
  assert.equal(h.messages[0].state, 'delivered');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const after = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    after.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Message that must survive'),
    ).length,
    1,
  );
});

test('a successful later message read clears the wake before another park', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_once', 'Deliver the wake message once');
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('open');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.messages[0].state, 'delivered');
  h.setRunState('parked');
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Deliver the wake message once'),
    ).length,
    1,
  );
});

test('a paused message read preserves both messages when the run parks during the read', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_first', 'First saved wake message');
  h.queueMessage('msg_second', 'Second saved wake message');
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('open');
  const releaseRead = h.pauseNextMessageRead();
  await h.loop.heartbeat();
  await waitFor(
    () =>
      h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/messages' && !call.body)
        .length >= 2,
    'second message read',
  );
  h.setRunState('parked');
  await h.loop.heartbeat();
  releaseRead();
  await h.loop.waitForTurns();
  await h.restart();
  h.setRunState('open');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  for (const body of ['First saved wake message', 'Second saved wake message'])
    assert.equal(
      prompts.filter((event) => JSON.stringify(event.prompt || []).includes(body)).length,
      1,
    );
  assert.deepEqual(
    h.messages.map((message) => message.state),
    ['delivered', 'delivered'],
  );
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 3);
});

test('a park between two queued messages preserves the second without repeating the first', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_first', 'First split wake message');
  h.queueMessage('msg_second', 'Second split wake message');
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('open');
  const releaseAck = h.pauseNextMessageAck();
  await h.loop.heartbeat();
  await waitFor(
    () => h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/messages').length >= 3,
    'first message acknowledgment',
  );
  h.setRunState('parked');
  await h.loop.heartbeat();
  releaseAck();
  await h.loop.waitForTurns();
  h.setRunState('open');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  for (const body of ['First split wake message', 'Second split wake message'])
    assert.equal(
      prompts.filter((event) => JSON.stringify(event.prompt || []).includes(body)).length,
      1,
    );
  assert.deepEqual(
    h.messages.map((message) => message.state),
    ['delivered', 'delivered'],
  );
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 3);
});

test('an old delivery read cannot prompt a replacement agent', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.queueMessage('msg_switch', 'Only the replacement resume may include this');
  const releaseOldRead = h.pauseNextMessageRead();
  await h.loop.heartbeat();
  await waitFor(
    () => h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/messages').length >= 1,
    'old agent message read',
  );
  h.setRunState('parked');
  await h.loop.heartbeat();
  const releaseNewRead = h.pauseNextMessageRead();
  h.wake();
  h.setRunState('open');
  const waking = h.loop.heartbeat();
  await waitFor(
    () => h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/messages').length >= 2,
    'replacement agent message read',
  );
  releaseOldRead();
  await new Promise((resolve) => setTimeout(resolve, 30));
  releaseNewRead();
  await waking;
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  const messagePrompts = prompts.filter((event) =>
    JSON.stringify(event.prompt || []).includes('Only the replacement resume may include this'),
  );
  assert.equal(messagePrompts.length, 1);
  assert.match(JSON.stringify(messagePrompts[0].prompt), /Continue run/);
  assert.equal(h.messages[0].state, 'delivered');
});

test('a retained wake waits through a paused run before reading messages', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_paused', 'Read after the pause lifts');
  h.setResumeHeartbeatState('parked');
  h.wake();
  await h.loop.heartbeat();
  assert.equal(
    h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/messages').length,
    0,
  );
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(saved.claims[0].wakePending, true);
  h.advance(30_000);
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
  h.setResumeHeartbeatState('live');
  h.setRunState('open');
  h.advance(30_000);
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Read after the pause lifts'),
    ).length,
    1,
  );
  assert.equal(h.messages[0].state, 'delivered');
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 3);
});

test('a pending read does not wake for a docket-authored message', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.queueMessage('msg_docket', 'Docket system note', 'docket');
  h.setRunState('parked');
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('a pending read may retry a producer message when no hold is known', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.queueMessage('msg_producer', 'Producer request', 'producer');
  h.setRunState('parked');
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 3);
});

test('a failed read on a resume-only wake does not restart a parked worker again', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('an owner stop cancels a pending message-read retry', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_stopped', 'Do not restart after stop');
  h.failNextMessageRead();
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  h.stop();
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

const STOPPED = 'Stopped by the owner';
const parkedReports = (h, id = 'dp_test') =>
  h.calls.filter(
    (call) =>
      call.path === `/agent/dispatches/${id}/state` &&
      call.body?.state === 'parked' &&
      call.body.reason === STOPPED,
  );
const ends = (h, id = 'dp_test') =>
  h.calls.filter((call) => call.path === `/agent/dispatches/${id}/end`);
/** DKT-687: nothing of the worker runs any more: no agent, and every bridge closed with it. */
function nothingRuns(h) {
  assert.equal(
    h.machineCalls.some((call) => call.method === 'start' && !h.lastAgent()),
    false,
  );
  assert.equal(Boolean(h.lastAgent()?.alive()), false);
  const started = h.machineCalls.filter((call) => call.method === 'openBridge').length;
  const torn = h.machineCalls.filter((call) => call.method === 'teardown').length;
  assert.ok(torn >= (started ? 1 : 0), 'every opened bridge is torn down');
}

const START_STAGES = ['prepare', 'brief', 'bridge_open', 'agent', 'bridge_ready'];
const CLAIMED_STAGES = ['claim_lead', 'session', 'working_state'];
for (const stage of [...START_STAGES, ...CLAIMED_STAGES]) {
  test(`an owner stop during initial ${stage} leaves nothing running and keeps a claimed run parked`, async (t) => {
    const h = await harness(t, { pauseStage: stage });
    const starting = h.loop.dispatchOnce();
    await waitFor(() => h.stageReached() === stage, stage);
    h.stop();
    await h.loop.heartbeat();
    // Saved at once: a runner restart before the next step check still cancels the start.
    const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
    assert.deepEqual([saved.claims[0].stopRequested, saved.claims[0].stopReason], [true, STOPPED]);
    h.unblockStage();
    await starting;
    await h.loop.waitForStarts();
    nothingRuns(h);
    assert.equal(h.bridgeCalls.filter((call) => call.name === 'release_lead').length, 0);
    if (CLAIMED_STAGES.includes(stage)) {
      assert.equal(ends(h).length, 0);
      assert.equal(parkedReports(h).length, 1);
    } else {
      assert.deepEqual(
        ends(h).map((call) => [call.body.outcome, call.body.reason]),
        [['interrupted', STOPPED]],
      );
    }
    // Nothing starts it again: not the next heartbeat, nor a later one.
    await h.loop.heartbeat();
    h.advance(60 * 60_000);
    await h.loop.heartbeat();
    assert.equal(h.machineCalls.filter((call) => call.method === 'prepare').length, 1);
  });
}

for (const [requested_by, stage, parks] of [
  ['producer', 'session', false],
  ['producer', 'working_state', true],
  ['docket', 'working_state', true],
])
  test(`an owner stop of a worker of ${requested_by} at ${stage} ${parks ? 'parks its run' : 'ends it interrupted'}`, async (t) => {
    const h = await harness(t, { pauseStage: stage });
    Object.assign(h.dispatch, {
      requested_by,
      run_id: requested_by === 'docket' ? null : 'run_test',
    });
    const open = h.bridge.open;
    h.bridge.open = async () => {
      const bridge = await open();
      const call = bridge.call.bind(bridge);
      bridge.call = (name, args) =>
        name === 'create_run_credential' ? Promise.resolve({ digest: 'd' }) : call(name, args);
      return bridge;
    };
    const starting = h.loop.dispatchOnce();
    await waitFor(() => h.stageReached() === stage, stage);
    h.stop();
    await h.loop.heartbeat();
    h.unblockStage();
    await starting;
    nothingRuns(h);
    // Docket starts a requested worker again after a failure, never after its owner's stop.
    assert.deepEqual(
      ends(h).map((call) => call.body.outcome),
      parks ? [] : ['interrupted'],
    );
    assert.equal(parkedReports(h).length, parks ? 1 : 0);
  });

const WAKE_STAGES = [
  'prepare',
  'brief',
  'bridge_open',
  'agent',
  'bridge_ready',
  'resume',
  'session',
  'working_state',
];
for (const stage of WAKE_STAGES)
  test(`an owner stop during a wake's ${stage} leaves nothing running and the run parked`, async (t) => {
    const h = await harness(t, { pauseStage: stage, pauseWake: true, backgroundStarts: true });
    await h.loop.dispatchOnce();
    await h.loop.waitForTurns();
    h.setRunState('parked');
    await h.loop.heartbeat();
    h.wake();
    await h.loop.heartbeat();
    await waitFor(() => h.stageReached() === stage, stage);
    h.stop();
    await h.loop.heartbeat();
    h.unblockStage();
    await h.loop.waitForStarts();
    nothingRuns(h);
    assert.equal(ends(h).length, 0);
    assert.equal(h.bridgeCalls.filter((call) => call.name === 'release_lead').length, 0);
    assert.equal(parkedReports(h).length, 1);
    // A stopped wake isn't tried again.
    h.advance(60 * 60_000);
    await h.loop.heartbeat();
    await h.loop.waitForStarts();
    assert.equal(h.machineCalls.filter((call) => call.method === 'prepare').length, 2);
  });

test("a stop runs in the background: another worker's heartbeat does not wait for its teardown", async (t) => {
  const h = await harness(t, { twoWorkers: true, backgroundStarts: true });
  await h.loop.dispatchOnce();
  await h.loop.dispatchOnce();
  h.pauseNextTeardown();
  h.stop('dp_test');
  try {
    const beat = h.loop.heartbeat();
    assert.equal(
      await Promise.race([
        beat.then(() => 'done'),
        new Promise((done) => setTimeout(() => done('held'), 200)),
      ]),
      'done',
      'the stop held the heartbeat',
    );
    const beats = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').length;
    // Docket says it again while the process lives; one stop is under way.
    h.stop('dp_test');
    await h.loop.heartbeat();
    assert.ok(h.calls.filter((call) => call.path === '/agent/workers/heartbeat').length > beats);
  } finally {
    // A failed check must not leave the teardown paused: the harness waits for it.
    h.unblockNextTeardown();
  }
  await waitFor(() => parkedReports(h).length === 1, 'the stopped worker reported parked');
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(parkedReports(h).length, 1);
  assert.equal(ends(h).length, 0);
});

test('a message that wakes a worker during its stop starts it only after the stop is reported', async (t) => {
  const h = await harness(t, { backgroundStarts: true });
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  const release = h.pauseNextParkReport();
  h.stop();
  await h.loop.heartbeat();
  h.wake();
  try {
    await h.loop.heartbeat();
    await h.loop.heartbeat();
    assert.equal(h.machineCalls.filter((call) => call.method === 'prepare').length, 1);
  } finally {
    release();
  }
  await waitFor(
    () => h.machineCalls.filter((call) => call.method === 'prepare').length === 2,
    'the wake after the stop',
  );
  await h.loop.waitForStarts();
  const states = h.calls.filter((call) => call.path.endsWith('/state')).map((c) => c.body.state);
  assert.equal(states.at(-1), 'working');
});

test('a stop saved before a runner restart cancels the replayed start', async (t) => {
  const h = await harness(t, { replayClaiming: true, replayStopped: true });
  await h.loop.replay();
  await h.loop.waitForStarts();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 0);
  assert.deepEqual(
    ends(h).map((call) => [call.body.outcome, call.body.reason]),
    [['interrupted', STOPPED]],
  );
});

test('a lost heartbeat response replays its wake instruction on the same request key', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.wake();
  h.loseNextBeatResponse();
  await assert.rejects(h.loop.heartbeat(), /response lost/);
  await h.restart();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Continue run')).length,
    1,
  );
});

test('a wake received while closing is durable and restarts once', async (t) => {
  const h = await harness(t, { backgroundStarts: true });
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.wake();
  h.loseNextBeatResponse();
  await assert.rejects(h.loop.heartbeat(), /response lost/);
  const release = h.pauseNextHeartbeatResponse();
  const beats = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').length;
  const pending = h.loop.heartbeat();
  try {
    await waitFor(
      () => h.calls.filter((call) => call.path === '/agent/workers/heartbeat').length > beats,
      'wake heartbeat answer',
    );
    const closing = h.loop.close();
    release();
    await Promise.all([pending, closing]);
  } finally {
    release();
  }
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(saved.claims[0].wakePending, true);
  await h.restart();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Continue run')).length,
    1,
  );
});

test('a wake response is kept when replay has not recovered the saved dispatch yet', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.wake();
  h.loseNextBeatResponse();
  await assert.rejects(h.loop.heartbeat(), /response lost/);
  h.loseClaimResponse();
  await h.restart();
  h.loseClaimResponse();
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Continue run')).length,
    1,
  );
});

test('an in-flight replay preserves a wake saved while its claim was pending', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.wake();
  h.loseNextBeatResponse();
  await assert.rejects(h.loop.heartbeat(), /response lost/);
  h.loseClaimResponse();
  await h.restart();
  h.loseClaimResponse();
  const releaseResponse = h.pauseNextHeartbeatResponse();
  const waking = h.loop.heartbeat();
  await waitFor(
    () => h.calls.filter((call) => call.path === '/agent/workers/heartbeat').length >= 3,
    'heartbeat replay',
  );
  const [releaseClaim] = h.pauseClaimResponses(1);
  const replaying = h.loop.replay();
  await waitFor(
    () => h.calls.filter((call) => call.path.endsWith('/claim')).length >= 4,
    'claim replay',
  );
  releaseResponse();
  await waking;
  let saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(saved.claims[0].wakePending, true);
  releaseClaim();
  await replaying;
  saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(saved.claims[0].wakePending, true);
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) => JSON.stringify(event.prompt || []).includes('Continue run')).length,
    1,
  );
});

for (const status of [401, 403, 404, 409])
  test(`a lost wake response survives a ${status} heartbeat refusal`, async (t) => {
    const h = await harness(t);
    await h.loop.dispatchOnce();
    await h.loop.waitForTurns();
    h.setRunState('parked');
    await h.loop.heartbeat();
    h.wake();
    h.loseNextBeatResponse();
    await assert.rejects(h.loop.heartbeat(), /response lost/);
    const lost = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').at(-1).body;
    h.failNextHeartbeatStatus(status);
    await assert.rejects(h.loop.heartbeat(), new RegExp(String(status)));
    const refused = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').at(-1).body;
    assert.equal(refused.idempotency_key, lost.idempotency_key);
    const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
    assert.equal(saved.pending_heartbeat.idempotency_key, lost.idempotency_key);
    await assert.rejects(h.loop.heartbeat(), new RegExp(String(status)));
    const retry = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').at(-1).body;
    assert.equal(retry.idempotency_key, lost.idempotency_key);
  });

for (const status of [400, 413])
  test(`a ${status} heartbeat rejection does not poison future lease renewals`, async (t) => {
    const h = await harness(t);
    assert.equal(await h.loop.dispatchOnce(), true);
    await h.loop.waitForTurns();
    h.setRunState('parked');
    await h.loop.heartbeat();
    h.failNextHeartbeatStatus(status);
    await assert.rejects(h.loop.heartbeat(), new RegExp(String(status)));
    const rejected = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').at(-1).body;
    await h.restart();
    await h.loop.heartbeat();
    const retried = h.calls.filter((call) => call.path === '/agent/workers/heartbeat').at(-1).body;
    assert.notEqual(retried.idempotency_key, rejected.idempotency_key);
  });

test('a dead agent leaves a new queued message unprompted and unacknowledged', async (t) => {
  const h = await harness(t);
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  await h.lastAgent().close();
  h.queueMessage('msg_dead', 'Do not acknowledge this');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.messages[0].state, 'queued');
  const custody = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(custody.claims[0].messageReceipts.includes('msg_dead'), false);
});

test('parking during a resumed message prompt still acknowledges that prompt', async (t) => {
  const h = await harness(t, { turnGate: true });
  await writeFile(h.turnGate, 'go');
  assert.equal(await h.loop.dispatchOnce(), true);
  await h.loop.waitForTurns();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.queueMessage('msg_interrupt', 'Message before second park');
  await rm(h.turnGate);
  h.wake();
  await h.loop.heartbeat();
  let seen = false;
  for (let i = 0; i < 50; i++) {
    seen = (await readFile(h.events, 'utf8')).includes('Message before second park');
    if (seen) break;
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.equal(seen, true);
  h.setRunState('parked');
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.messages[0].state, 'delivered');
});

test('runner restart replays its ID and claim, then wakes a parked dispatch', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  const originalClaim = h.calls.find((call) => call.path.endsWith('/claim')).body;
  await h.restart();
  h.wake();
  await h.loop.heartbeat();
  const claims = h.calls.filter((call) => call.path.endsWith('/claim')).map((call) => call.body);
  assert.deepEqual(claims.at(-1), originalClaim);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'claim_lead').length, 1);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('failed end survives runner restart and is retried before its claim is forgotten', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('finished');
  h.failEnd(true);
  await h.loop.heartbeat();
  assert.equal(h.loop.activeCount(), 1);
  h.failEnd(false);
  await h.restart();
  assert.equal(h.loop.activeCount(), 0);
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 2);
});

test('runner restart ends a formerly running session without a second agent', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.restart();
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 1);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 1);
  assert.equal(h.loop.activeCount(), 0);
});

test('replay forgets a dispatch Docket already ended and continues heartbeats', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.gone();
  await h.restart();
  await h.loop.heartbeat();
  assert.equal(h.loop.activeCount(), 0);
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.deepEqual(saved.claims, []);
});

test('a stale replay entry does not block another parked worker', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  const file = join(h.root, 'workers', 'state.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  saved.claims.push({
    ...saved.claims[0],
    id: 'dp_stale',
    dispatch: { ...saved.claims[0].dispatch, id: 'dp_stale' },
  });
  await writeFile(file, JSON.stringify(saved));
  h.gone('dp_stale');
  await h.restart();
  assert.equal(h.loop.activeCount(), 1);
  h.wake();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('replay reads Docket run state before ending a session that parked while runner was away', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.restart();
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 0);
  h.wake();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('failed parked report is still persisted for runner restart and wake', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  h.failParkReport();
  await h.loop.heartbeat();
  await h.restart();
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 0);
  h.wake();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('failed parked report replays its exact body and key after restart before a message wake', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  h.failParkReport();
  await h.loop.heartbeat();
  const failed = h.calls.find(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  );
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.deepEqual(saved.claims[0].pendingParkReport, failed.body);
  await h.restart();
  h.queueMessage('msg_after_park', 'Wake after parked report');
  await h.loop.heartbeat();
  const reports = h.calls.filter(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  );
  assert.deepEqual(reports[1].body, failed.body);
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
  const prompts = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(
    prompts.filter((event) =>
      JSON.stringify(event.prompt || []).includes('Wake after parked report'),
    ).length,
    1,
  );
});

test('restart observes an unreported parked run and reports it before a message wake', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.restart();
  await h.loop.heartbeat();
  assert.equal(h.acceptedParkCount(), 1);
  h.queueMessage('msg_restart_park', 'Wake after restart park');
  h.wake();
  await h.loop.heartbeat();
  await h.loop.waitForTurns();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('second park after wake uses a new parked-report key', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.setRunState('open');
  h.wake();
  await h.loop.heartbeat();
  h.setRunState('parked');
  await h.loop.heartbeat();
  assert.equal(h.acceptedParkCount(), 2);
});

test('lost first park response cannot suppress the next park after working', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  h.loseNextParkReportResponse();
  await h.loop.heartbeat();
  assert.equal(h.acceptedParkCount(), 1);
  h.setRunState('open');
  h.failNextRunRead();
  h.wake();
  await h.loop.heartbeat();
  h.setRunState('parked');
  await h.loop.heartbeat();
  assert.equal(h.acceptedParkCount(), 2);
});

test('wake failure after working reports parked immediately while the run is open', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.setRunState('open');
  h.loseNextWorkingReportResponse();
  h.wake();
  await h.loop.heartbeat();
  assert.equal(h.acceptedParkCount(), 2);
  const reports = h.calls.filter(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  );
  assert.equal(
    reports.at(-1).body.reason,
    'Docket could not record the worker start. Retry when Docket is available.',
  );
});

test('seeded randomized park, restart and wake sequences report each park once', async (t) => {
  for (let seed = 1; seed <= 12; seed++) {
    await t.test(`sequence ${seed}`, async (sequence) => {
      let bits = seed;
      const choose = (choices) => {
        bits = (Math.imul(bits, 1_664_525) + 1_013_904_223) >>> 0;
        return (bits >>> 16) % choices;
      };
      const h = await harness(sequence);
      await h.loop.dispatchOnce();
      h.setRunState('parked');
      const firstPark = choose(3);
      if (firstPark === 0) await h.restart();
      else if (firstPark === 1) h.failParkReport();
      else h.loseNextParkReportResponse();
      await h.loop.heartbeat();
      await h.loop.heartbeat();
      assert.equal(h.acceptedParkCount(), 1);
      h.setRunState('open');
      h.wake();
      await h.loop.heartbeat();
      await h.loop.waitForTurns();
      h.setRunState('parked');
      if (choose(2) === 0) h.failParkReport();
      await h.loop.heartbeat();
      if (choose(4) === 0) await h.restart();
      await h.loop.heartbeat();
      assert.equal(h.acceptedParkCount(), 2);
    });
  }
});

test('parked report intent is durable before the request and clears after acceptance', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  const release = h.pauseNextParkReport();
  const beat = h.loop.heartbeat();
  await waitFor(
    () => h.calls.some((call) => call.path.endsWith('/state') && call.body?.state === 'parked'),
    'parked report request',
  );
  const requestBody = h.calls.find(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  ).body;
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.deepEqual(saved.claims[0].pendingParkReport, requestBody);
  release();
  await beat;
  const accepted = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(accepted.claims[0].pendingParkReport, null);
});

test('failed parked report retries on the next heartbeat with the same key', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  h.failParkReport();
  await h.loop.heartbeat();
  const first = h.calls.find(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  ).body;
  await h.loop.heartbeat();
  const reports = h.calls.filter(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  );
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1].body, first);
  await h.loop.heartbeat();
  assert.equal(
    h.calls.filter((call) => call.path.endsWith('/state') && call.body?.state === 'parked').length,
    2,
  );
});

for (const status of [400, 413]) {
  test(`a final ${status} parked-report refusal is not retried after restart`, async (t) => {
    const h = await harness(t);
    await h.loop.dispatchOnce();
    h.setRunState('parked');
    h.rejectNextParkReport(status);
    await h.loop.heartbeat();
    await h.restart();
    await h.loop.heartbeat();
    const reports = h.calls.filter(
      (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
    );
    assert.equal(reports.length, 1);
  });
}

for (const restarted of [false, true])
  test(`a second park is reported after a final refusal of the first, runner restarted: ${restarted}`, async (t) => {
    const h = await harness(t);
    await h.loop.dispatchOnce();
    h.setRunState('parked');
    h.rejectNextParkReport(400);
    await h.loop.heartbeat();
    assert.equal(h.acceptedParkCount(), 0);
    h.setRunState('open');
    h.wake();
    await h.loop.heartbeat();
    h.setRunState('parked');
    if (restarted) await h.restart();
    await h.loop.heartbeat();
    assert.equal(h.acceptedParkCount(), 1);
  });

test('wake retries do not send another accepted parked report', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.setResumeHeartbeatState('parked');
  h.wake();
  await h.loop.heartbeat();
  h.advance(61_000);
  await h.loop.heartbeat();
  assert.equal(
    h.calls.filter((call) => call.path.endsWith('/state') && call.body?.state === 'parked').length,
    1,
  );
});

test('owner stop replays a failed parked report with its first key', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.failParkReport();
  h.stop();
  // DKT-687: the stop runs beside the heartbeat, so its failed report doesn't fail the heartbeat.
  await h.loop.heartbeat();
  await waitFor(() => parkedReports(h).length === 1, 'the failed parked report');
  await new Promise((done) => setImmediate(done));
  const first = h.calls.find(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  ).body;
  h.setRunState('parked');
  await h.loop.heartbeat();
  const reports = h.calls.filter(
    (call) => call.path.endsWith('/state') && call.body?.state === 'parked',
  );
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1].body, first);
});

for (const resumedState of ['open', 'finished']) {
  test(`a late parked-report replay cannot mark a ${resumedState} run parked`, async (t) => {
    const h = await harness(t);
    await h.loop.dispatchOnce();
    h.setRunState('parked');
    h.failParkReport();
    await h.loop.heartbeat();
    const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
    assert.equal(saved.claims[0].pendingParkReport?.state, 'parked');
    h.setRunState(resumedState);
    await h.loop.heartbeat();
    assert.equal(
      h.calls.filter((call) => call.path.endsWith('/state') && call.body?.state === 'parked')
        .length,
      1,
    );
  });
}

test('a transient wake failure leaves the parked dispatch and run for retry', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failBrief();
  h.wake();
  await h.loop.heartbeat();
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 0);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'release_lead').length, 0);
  h.wake();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('a failed session report after wake retries locally without another instruction', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextSession();
  h.wake();
  h.setRunState('open');
  await h.loop.heartbeat();
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 0);
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 3);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'claim_lead').length, 1);
});

test('pending wake retry survives a runner restart', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextSession();
  h.wake();
  h.setRunState('open');
  await h.loop.heartbeat();
  await h.restart();
  await h.loop.heartbeat();
  assert.equal(h.calls.filter((call) => call.path.endsWith('/end')).length, 0);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 3);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'claim_lead').length, 1);
});

test('the first wake saves retry intent before bridge rebind', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.pauseNextStart();
  h.wake();
  const waking = h.loop.heartbeat();
  await waitFor(
    () => h.machineCalls.filter((call) => call.method === 'start').length >= 2,
    'wake start',
  );
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  h.unblockNextStart();
  await waking;
  assert.equal(saved.claims[0].wakePending, true);
  const finished = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(finished.claims[0].wakePending, false);
});

test('a stop instruction cancels a pending local wake retry', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.failNextSession();
  h.wake();
  h.setRunState('open');
  await h.loop.heartbeat();
  h.stop();
  await h.loop.heartbeat();
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('a stop Docket repeats for a parked worker ends its wake retries and is reported once, also after a restart', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  // A wake whose resume finds the run parked: the stop came first.
  h.setResumeHeartbeatState('parked');
  h.wake();
  await h.loop.heartbeat();
  const starts = () => h.machineCalls.filter((call) => call.method === 'start').length;
  const stopReports = () =>
    h.calls.filter(
      (call) =>
        call.path.endsWith('/state') &&
        call.body?.state === 'parked' &&
        call.body?.reason === 'Stopped by the owner',
    ).length;
  assert.equal(starts(), 2);
  // Docket says stop at every heartbeat while the dispatch is open, its process gone or not.
  for (let beat = 0; beat < 6; beat++) {
    if (beat === 3) await h.restart();
    h.stop();
    h.advance(16 * 60_000);
    await h.loop.heartbeat();
  }
  assert.equal(starts(), 2);
  assert.equal(stopReports(), 1);
  // Docket's next wake lifts the stop; a later stop is heard and reported again.
  h.setResumeHeartbeatState('open');
  h.wake();
  await h.loop.heartbeat();
  assert.equal(starts(), 3);
  h.stop();
  await h.loop.heartbeat();
  await waitFor(() => stopReports() === 2, 'second stop reported');
});

test('claim intent survives a lost response and replays with the original key', async (t) => {
  const h = await harness(t);
  h.loseClaimResponse();
  await assert.rejects(h.loop.dispatchOnce(), /claim response lost/);
  await h.restart();
  assert.equal(h.loop.activeCount(), 1);
  const claims = h.calls.filter((call) => call.path.endsWith('/claim')).map((call) => call.body);
  assert.deepEqual(claims[1], claims[0]);
});

test('lost host claim response retries in-process with its original key', async (t) => {
  const h = await harness(t);
  h.loseAndRequeueClaim();
  await assert.rejects(h.loop.dispatchOnce(), /claim response lost/);
  assert.equal(await h.loop.dispatchOnce(), false);
  await h.loop.waitForStarts();
  assert.equal(h.loop.activeCount(), 1);
  const claims = h.calls.filter((call) => call.path.endsWith('/claim')).map((call) => call.body);
  assert.deepEqual(claims[1], claims[0]);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 1);
});

test('a failed claim during replay remains retryable after replay completes', async (t) => {
  const h = await harness(t, { pendingEndReplay: true });
  const releaseWait = h.pauseNextWait();
  h.loseAndRequeueClaim();
  const first = h.loop.dispatchOnce();
  await waitFor(
    () => h.calls.some((call) => call.path === '/agent/dispatches/wait'),
    'dispatch wait',
  );
  h.failEnd(false);
  const releaseEnd = h.pauseNextEnd();
  const beat = h.loop.heartbeat();
  await waitFor(
    () => h.calls.filter((call) => call.path === '/agent/dispatches/dp_pending/end').length >= 2,
    'pending end',
  );
  releaseWait();
  await assert.rejects(first, /claim response lost/);
  releaseEnd();
  await beat;
  await h.loop.dispatchOnce();
  await h.loop.waitForStarts();
  assert.equal(h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/claim').length, 2);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 1);
});

test('overlapping heartbeat does not replay an in-flight host claim into two agents', async (t) => {
  const h = await harness(t, { pendingEndReplay: true });
  const release = h.pauseClaimResponses(2);
  const first = h.loop.dispatchOnce();
  await waitFor(
    () => h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/claim').length >= 1,
    'dispatch claim',
  );
  const beat = h.loop.heartbeat();
  let beatDone = false;
  void beat.finally(() => {
    beatDone = true;
  });
  for (
    let i = 0;
    i < 400 &&
    !beatDone &&
    h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/claim').length < 2;
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 5));
  release[0]();
  await first;
  if (h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/claim').length > 1)
    release[1]();
  await beat;
  assert.equal(h.calls.filter((call) => call.path === '/agent/dispatches/dp_test/claim').length, 1);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 1);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'claim_lead').length, 1);
});

test('replay ends a run finished while away with its observed outcome', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('finished');
  await h.restart();
  const ended = h.calls.find((call) => call.path.endsWith('/end'));
  assert.equal(ended.body.outcome, 'ended');
  assert.equal(ended.body.reason, 'Run finished');
});

test('invalid custody disables only workers while chat polling continues', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-invalid-custody-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'workers'));
  await writeFile(join(root, 'workers', 'state.json'), '');
  const hostKey = join(root, 'host.key');
  const bridgePath = join(root, 'bridge.cjs');
  const configPath = join(root, 'config.json');
  await writeFile(hostKey, 'fake-host-key');
  await writeFile(bridgePath, 'module.exports = () => ({ close: async () => {} });\n');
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
  const seen = [];
  let observed;
  const chatPolled = new Promise((resolve) => {
    observed = resolve;
  });
  const server = createServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/agent/chats/turns/wait') observed();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ turn: null, dispatch: null }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const child = spawn(
    process.execPath,
    [resolve('tools/docket-chats/docket-chats.mjs'), configPath],
    {
      env: {
        ...process.env,
        DOCKET_CHATS_URL: `http://127.0.0.1:${server.address().port}`,
        DOCKET_SYNC_HOST_KEY_FILE: hostKey,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr.on('data', (bytes) => {
    stderr += bytes.toString();
  });
  try {
    await Promise.race([
      chatPolled,
      new Promise((_, reject) => setTimeout(() => reject(new Error('chat did not poll')), 5000)),
    ]);
    assert.match(stderr, /custody_state_invalid; workers disabled/);
    assert.equal(seen.includes('/agent/dispatches/wait'), false);
    assert.equal(await readFile(join(root, 'workers', 'state.json'), 'utf8'), '');
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
});

test('overlapping heartbeats and a wake during closing start one agent', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  h.pauseNextTeardown();
  const closing = h.loop.heartbeat();
  await waitFor(() => h.machineCalls.some((call) => call.method === 'teardown'), 'worker teardown');
  h.wake();
  const first = h.loop.heartbeat();
  h.unblockNextTeardown();
  await Promise.all([closing, first]);
  await Promise.all([h.loop.heartbeat(), h.loop.heartbeat()]);
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 2);
});

test('runner log has no prompt, message text or capability', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.heartbeat();
  assert.doesNotMatch(h.logs.join('\n'), /private instructions|private-host-capability|Hello/);
});

test('the worker bridge owns the lead and renews its run lease while alive', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.advance(30_000);
  await h.loop.heartbeat();
  assert.equal(h.mcpCalls.filter((call) => call.name === 'claim_lead').length, 0);
  assert.ok(
    h.bridgeCalls.some((call) => call.name === 'heartbeat' && call.args.run_id === 'run_test'),
  );
});

test('an expired dispatch lease is renewed before ending a finished run', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('finished');
  h.expireLease();
  await h.loop.heartbeat();
  const paths = h.calls.map((call) => call.path);
  assert.ok(
    paths.lastIndexOf('/agent/workers/heartbeat') <
      paths.lastIndexOf('/agent/dispatches/dp_test/end'),
  );
});

test('a failed start releases the claimed lead and ends the dispatch', async (t) => {
  const h = await harness(t);
  h.failSession();
  await assert.rejects(h.loop.dispatchOnce());
  assert.ok(h.bridgeCalls.some((call) => call.name === 'release_lead'));
  assert.ok(h.calls.some((call) => call.path.endsWith('/end')));
  assert.ok(h.machineCalls.some((call) => call.method === 'teardown'));
});

test('a slow first clone stays alive in host heartbeats while start is pending', async (t) => {
  const h = await harness(t, { pauseStage: 'prepare' });
  const starting = h.loop.dispatchOnce();
  await waitFor(() => h.stageReached() === 'prepare', 'prepare');
  h.advance(121_000);
  await h.loop.heartbeat();
  const beat = h.calls.find((call) => call.path === '/agent/workers/heartbeat');
  assert.equal(beat.body.workers[0].process_state, 'alive');
  h.unblockStage();
  await starting;
});

test('a bridge that never opens ends with its plain Docket reason', async (t) => {
  const h = await harness(t);
  const open = h.bridge.open;
  h.bridge.open = async (...args) => ({
    ...(await open(...args)),
    ready: async () => {
      throw new Error('bridge timed out');
    },
  });
  await assert.rejects(h.loop.dispatchOnce(), /bridge timed out/);
  const ended = h.calls.find((call) => call.path.endsWith('/end'));
  assert.match(ended.body.reason, /Docket connection did not start/);
});

test('a bridge open failure ends with the Docket connection reason', async (t) => {
  const h = await harness(t);
  h.bridge.open = async () => {
    throw new Error('SSH tunnel unavailable');
  };
  await assert.rejects(h.loop.dispatchOnce(), /SSH tunnel unavailable/);
  const ended = h.calls.find((call) => call.path.endsWith('/end'));
  assert.match(ended.body.reason, /Docket connection did not start/);
});

test('a hanging wake does not hold another worker heartbeat or stop and is started once', async (t) => {
  const h = await harness(t, { twoWorkers: true, backgroundStarts: true });
  await h.loop.dispatchOnce();
  await h.loop.dispatchOnce();
  h.stop('dp_test');
  await h.loop.heartbeat();
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const prepare = h.config.machines.local.prepare;
  let wakeAttempts = 0;
  h.config.machines.local.prepare = async (args) => {
    if (args.dispatch.id === 'dp_test') {
      wakeAttempts += 1;
      await gate;
    }
    return prepare(args);
  };
  h.wake('dp_test');
  const first = h.loop.heartbeat();
  try {
    await waitFor(() => wakeAttempts === 1, 'hanging wake prepare');
    const result = await Promise.race([
      first.then(() => 'done'),
      new Promise((done) => setTimeout(() => done('held'), 100)),
    ]);
    assert.equal(result, 'done', 'wake Git held the shared heartbeat');
    h.wake('dp_test');
    h.stop('dp_other');
    await h.loop.heartbeat();
    assert.equal(wakeAttempts, 1);
    assert.ok(
      h.machineCalls.some(
        (call) => call.method === 'teardown' && call.args.dispatch.id === 'dp_other',
      ),
    );
    h.stop('dp_test');
    await h.loop.heartbeat();
  } finally {
    release();
    await first.catch(() => {});
  }
  // DKT-687: the stopped wake keeps its run parked; it doesn't end the worker.
  await waitFor(() => parkedReports(h).length > 0, 'stopped wake parked');
  assert.equal(ends(h).length, 0);
  assert.equal(
    h.machineCalls.filter((call) => call.method === 'start' && call.args.dispatch.id === 'dp_test')
      .length,
    1,
  );
  // Both stopped workers stay with their runs parked, for a message to wake.
  assert.equal(h.loop.activeCount(), 2);
});

test('a replayed start does not hold the shared heartbeat', async (t) => {
  const h = await harness(t, {
    replayClaiming: true,
    pauseStage: 'prepare',
    backgroundStarts: true,
  });
  const replay = h.loop.replay();
  await waitFor(() => h.stageReached() === 'prepare', 'replayed prepare');
  const beat = h.loop.heartbeat();
  try {
    assert.equal(
      await Promise.race([
        beat.then(() => 'done'),
        new Promise((done) => setTimeout(() => done('held'), 100)),
      ]),
      'done',
    );
    assert.ok(h.calls.some((call) => call.path === '/agent/workers/heartbeat'));
  } finally {
    h.unblockStage();
    await Promise.allSettled([replay, beat]);
  }
});

test('closing during a pending wake starts no replacement agent or bridge', async (t) => {
  const h = await harness(t, { backgroundStarts: true });
  await h.loop.dispatchOnce();
  h.stop();
  await h.loop.heartbeat();
  let release;
  const gate = new Promise((done) => {
    release = done;
  });
  const prepare = h.config.machines.local.prepare;
  let entered = false;
  h.config.machines.local.prepare = async (args) => {
    entered = true;
    await gate;
    return prepare(args);
  };
  h.wake();
  await h.loop.heartbeat();
  await waitFor(() => entered, 'pending wake');
  const closing = h.loop.close();
  release();
  await closing;
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 1);
  assert.equal(h.machineCalls.filter((call) => call.method === 'openBridge').length, 1);
  assert.equal(h.lastAgent().alive(), false);
  assert.equal(h.bridgeCalls.filter((call) => call.name === 'claim_lead').length, 1);
});

test('a successful wake clears a prior failed wake report', async (t) => {
  const h = await harness(t, { backgroundStarts: true });
  await h.loop.dispatchOnce();
  h.stop();
  await h.loop.heartbeat();
  const prepare = h.config.machines.local.prepare;
  let fail = true;
  h.config.machines.local.prepare = async (args) => {
    if (fail) {
      fail = false;
      throw Object.assign(new Error('offline'), { startReason: 'SSH machine offline' });
    }
    return prepare(args);
  };
  h.failParkReport();
  h.wake();
  await h.loop.heartbeat();
  await waitFor(() => h.logs.includes('worker wake failed'), 'failed wake');
  const workingBefore = h.calls.filter(
    (call) => call.path.endsWith('/state') && call.body.state === 'working',
  ).length;
  h.failParkReport();
  h.wake();
  await h.loop.heartbeat();
  await waitFor(
    () =>
      h.calls.filter((call) => call.path.endsWith('/state') && call.body.state === 'working')
        .length > workingBefore,
    'successful wake',
  );
  const parks = h.calls.filter(
    (call) => call.path.endsWith('/state') && call.body.state === 'parked',
  ).length;
  await h.loop.heartbeat();
  assert.equal(
    h.calls.filter((call) => call.path.endsWith('/state') && call.body.state === 'parked').length,
    parks,
  );
});

test('a close during claim_lead leaves the claimed run ID on disk', async (t) => {
  const h = await harness(t, { pauseStage: 'claim_lead' });
  const starting = h.loop.dispatchOnce().catch(() => {});
  await waitFor(() => h.stageReached() === 'claim_lead', 'claim_lead');
  const closing = h.loop.close();
  h.unblockStage();
  await Promise.all([starting, closing]);
  const saved = JSON.parse(await readFile(join(h.root, 'workers', 'state.json'), 'utf8'));
  assert.equal(saved.claims[0].runId, 'run_test');
});

for (const [what, refuse] of [
  ['parked', (h) => h.failParkReport()],
  ['wake-failure', (h) => h.rejectNextParkReport(400)],
]) {
  test(`a ${what} report is not retried while the worker is starting`, async (t) => {
    const h = await harness(t, { backgroundStarts: true });
    await h.loop.dispatchOnce();
    h.setRunState('parked');
    if (what === 'parked') refuse(h);
    await h.loop.heartbeat();
    const prepare = h.config.machines.local.prepare;
    if (what === 'wake-failure') {
      h.config.machines.local.prepare = () => Promise.reject(new Error('offline'));
      refuse(h);
      h.wake();
      await h.loop.heartbeat();
      await waitFor(() => h.logs.includes('worker wake failed'), 'failed wake');
    }
    let release;
    const gate = new Promise((done) => (release = done));
    let preparing = false;
    h.config.machines.local.prepare = async (args) => {
      preparing = true;
      await gate;
      return prepare(args);
    };
    refuse(h);
    h.wake();
    await h.loop.heartbeat();
    await waitFor(() => preparing, 'second start');
    const reports = () =>
      h.calls.filter((call) => call.path.endsWith('/state') && call.body.state === 'parked').length;
    const before = reports();
    assert.ok(before > 1, 'no report was left to retry');
    await h.loop.heartbeat();
    assert.equal(reports(), before);
    release();
    await h.loop.waitForStarts();
  });
}

test('a worker start failure reason fits the server limit', async (t) => {
  const h = await harness(t);
  h.config.machines.local.prepare = async () => {
    throw Object.assign(new Error('long'), { startReason: 'x'.repeat(1000) });
  };
  await assert.rejects(h.loop.dispatchOnce());
  const ended = h.calls.find((call) => call.path.endsWith('/end'));
  assert.ok(ended.body.reason.length <= 300);
});

/** DKT-451: made-up credentials; the copy is a fake that counts its calls. */
const TOKEN = `github_pat_${'Made0Up'.repeat(8)}`;
const SIGNED = 'made-up-refresh-token-of-this-pc-0001';
function fakeCredentials() {
  const known = [];
  const learn = (value) => known.includes(value) || known.push(value);
  const credentials = {
    signIns: 0,
    savedProjectsNow: () => ['DKT'],
    token: async () => (learn(TOKEN), TOKEN),
    signIn: async () => (
      credentials.signIns++,
      learn(SIGNED),
      { variable: 'CODEX_HOME', dir: 'codex', files: {} }
    ),
    known: () => [...known],
    mask: (text) => known.reduce((all, one) => all.split(one).join('[masked secret]'), text),
  };
  return credentials;
}

test('DKT-451: an SSH launch in machine mode gets the token and no sign-in', async (t) => {
  const credentials = fakeCredentials();
  const h = await harness(t, { machineKind: 'ssh', credentials });
  const handed = [];
  h.config.machines.ssh.handOver = async (args) => handed.push(args);
  await h.loop.dispatchOnce();
  assert.equal(credentials.signIns, 0);
  assert.deepEqual(
    handed.map(({ signIn, token }) => [signIn, token]),
    [[null, TOKEN]],
  );
});

test("DKT-451: the agent's output reaches Docket without a copied sign-in or the token", async (t) => {
  const h = await harness(t, {
    machineKind: 'ssh',
    remoteSignIn: { fake: 'copy_from_this_pc' },
    credentials: fakeCredentials(),
  });
  h.config.machines.ssh.handOver = async () => {};
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.emitOutput(`it printed ${SIGNED} and ${TOKEN}`);
  h.advance(30_000);
  await h.loop.heartbeat();
  const beat = h.calls.findLast((call) => call.path === '/agent/workers/heartbeat');
  assert.match(
    beat.body.workers[0].last_output,
    /it printed \[masked secret\] and \[masked secret\]$/,
  );
});

test('DKT-451: an SSH launch gets its sign-in and token first, and a reason never shows either', async (t) => {
  const credentials = fakeCredentials();
  const h = await harness(t, {
    machineKind: 'ssh',
    remoteSignIn: { fake: 'copy_from_this_pc' },
    credentials,
  });
  h.config.machines.ssh.handOver = async (args) => {
    h.machineCalls.push({ method: 'handOver', args });
    const reason = `The machine refused ${SIGNED} and ${TOKEN}`;
    throw Object.assign(new Error(reason), { startReason: reason });
  };
  await assert.rejects(h.loop.dispatchOnce());
  const call = (method) => h.machineCalls.find((one) => one.method === method);
  assert.equal(call('prepare').args.token, TOKEN);
  const handOver = call('handOver');
  assert.equal(handOver.args.token, TOKEN);
  assert.equal(handOver.args.signIn.variable, 'CODEX_HOME');
  assert.equal(h.machineCalls.filter((call) => call.method === 'start').length, 0);
  const ended = h.calls.find((call) => call.path.endsWith('/end'));
  assert.equal(ended.body.reason, 'The machine refused [masked secret] and [masked secret]');
});

test('a start failure during replay stores its plain reason', async (t) => {
  const h = await harness(t, { replayClaiming: true });
  h.config.machines.local.prepare = async () => {
    const reason = 'DKT has no repository set. Set its GitHub repository in Settings.';
    throw Object.assign(new Error(reason), { startReason: reason });
  };
  await h.loop.replay();
  const ended = h.calls.find((call) => call.path.endsWith('/end'));
  assert.equal(
    ended.body.reason,
    'DKT has no repository set. Set its GitHub repository in Settings.',
  );
});

test('worker reports stay bounded and run inspection reads only runs', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  await h.loop.waitForTurns();
  h.emitOutput('private-output'.repeat(5000));
  await h.loop.heartbeat();
  const read = h.mcpCalls.find((call) => call.name === 'get_item');
  assert.deepEqual(read.args.fields, ['runs']);
  const beat = h.calls.find((call) => call.path === '/agent/workers/heartbeat');
  assert.ok(Buffer.byteLength(JSON.stringify(beat.body)) < 32 * 1024);
});

test('machine adapters receive placement, dispatch and teardown reason', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  assert.equal(h.machineCalls[0].args.machine.id, 'wm_local');
  assert.equal(h.machineCalls[1].args.dispatch.id, 'dp_test');
  h.setRunState('parked');
  await h.loop.heartbeat();
  const teardown = h.machineCalls.find((call) => call.method === 'teardown');
  assert.equal(teardown.args.reason, 'parked');
  assert.equal(teardown.args.dispatch.id, 'dp_test');
});

test('a verifier uses its role label when claiming', async (t) => {
  const h = await harness(t);
  h.dispatch.role = 'verifier';
  await h.loop.dispatchOnce();
  assert.equal(
    h.bridgeCalls.find((call) => call.name === 'claim_lead').args.agent_label,
    'dkt-1-verifier',
  );
});

test('worker execute permission allows no locations in its cwd but refuses paths outside', async (t) => {
  const h = await harness(t);
  assert.equal(
    workerMachines.workerPermission({ toolCall: { kind: 'execute' } }, h.root, h.root),
    true,
  );
  assert.equal(
    workerMachines.workerPermission(
      { toolCall: { kind: 'execute', locations: null } },
      h.root,
      h.root,
    ),
    true,
  );
  assert.equal(
    workerMachines.workerPermission(
      { toolCall: { kind: 'execute', rawInput: { cwd: join(tmpdir(), 'outside') } } },
      h.root,
      h.root,
    ),
    false,
  );
  assert.equal(
    workerMachines.workerPermission(
      {
        toolCall: {
          kind: 'execute',
          rawInput: { cwd: join(tmpdir(), 'outside') },
          locations: [{ path: h.root }],
        },
      },
      h.root,
      h.root,
    ),
    false,
  );
  assert.equal(
    workerMachines.workerPermission(
      { toolCall: { kind: 'execute', locations: [] } },
      h.root,
      h.root,
    ),
    true,
  );
  assert.equal(
    workerMachines.workerPermission(
      { toolCall: { kind: 'execute', locations: [{ path: join(tmpdir(), 'outside') }] } },
      h.root,
      h.root,
    ),
    false,
  );
});

test('ending after park calls adapter teardown again for parked machine resources', async (t) => {
  const h = await harness(t);
  await h.loop.dispatchOnce();
  h.setRunState('parked');
  await h.loop.heartbeat();
  h.setRunState('finished');
  await h.loop.heartbeat();
  assert.equal(h.machineCalls.filter((call) => call.method === 'teardown').length, 2);
});

test('closing during a worker start waits for and tears down that agent', async (t) => {
  const h = await harness(t, { pauseStart: true });
  const starting = h.loop.dispatchOnce();
  await waitFor(() => h.machineCalls.some((call) => call.method === 'start'), 'worker start');
  const closing = h.loop.close();
  h.unblockStart();
  await Promise.allSettled([starting, closing]);
  assert.equal(
    h.machineCalls.filter((call) => call.method === 'teardown' && call.hadAgent).length,
    1,
  );
  assert.equal(h.lastAgent()?.alive(), false);
});

test('adapter cleanup still runs after prepare fails and dispatch still ends after teardown fails', async (t) => {
  const h = await harness(t);
  h.failPrepare();
  h.failTeardown();
  await assert.rejects(h.loop.dispatchOnce());
  assert.ok(h.machineCalls.some((call) => call.method === 'teardown'));
  assert.ok(h.calls.some((call) => call.path.endsWith('/end')));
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
    workspace: { repository: origin, base_ref: 'origin/main', branch_hint: '<owner>/dkt-1-build' },
  };
  const cwd = await machine.prepare(args);
  assert.equal(await readFile(join(cwd, 'marker.txt'), 'utf8'), 'latest');
  assert.equal(
    (await exec('git', ['branch', '--show-current'], { cwd })).stdout.trim(),
    'eps5000/dkt-1-build',
  );
  await writeFile(join(repository, 'marker.txt'), 'newest');
  await exec('git', ['commit', '-am', 'newest'], { cwd: repository });
  await exec('git', ['push'], { cwd: repository });
  await exec('git', ['switch', '--detach'], { cwd });
  assert.equal(await machine.prepare(args), cwd);
  assert.equal(await readFile(join(cwd, 'marker.txt'), 'utf8'), 'newest');
  assert.equal(
    (await exec('git', ['branch', '--show-current'], { cwd })).stdout.trim(),
    'eps5000/dkt-1-build',
  );
});

test('local adapter refuses to reuse a worker folder for a different repository', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-repo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const repository = join(root, 'repo');
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', repository]);
  await exec('git', ['-C', repository, 'config', 'user.email', 'test@example.invalid']);
  await exec('git', ['-C', repository, 'config', 'user.name', 'Test']);
  await exec('git', ['-C', repository, 'remote', 'add', 'origin', origin]);
  await writeFile(join(repository, 'marker.txt'), 'first');
  await exec('git', ['-C', repository, 'add', '.']);
  await exec('git', ['-C', repository, 'commit', '-m', 'first']);
  await exec('git', ['-C', repository, 'push', '-u', 'origin', 'main']);
  const machine = createMachines({
    repository,
    workersFolder: join(root, 'workers'),
    workerBranchOwner: 'eps5000',
  }).local;
  const args = {
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: {
      repository: origin,
      base_ref: 'origin/main',
      branch_hint: 'eps5000/dkt-1',
    },
  };
  await machine.prepare(args);
  await assert.rejects(
    machine.prepare({
      ...args,
      workspace: { ...args.workspace, repository: join(root, 'other.git') },
    }),
    /repository/i,
  );
});

/**
 * The installed runner, started as the owner starts it, against a fake Docket. `instance` is what
 * the machines answer names (DKT-750); an older Docket names none.
 */
async function startInstalled(t, { instance } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-entry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seen = new Set();
  /** What each worker wait said about boxes, in order. */
  const said = [];
  let both;
  const observed = new Promise((resolve) => {
    both = resolve;
  });
  const server = createServer((req, res) => {
    seen.add(req.url);
    if (req.url === '/agent/dispatches/wait') said.push(req.headers['x-docket-runner-boxes']);
    if (seen.has('/agent/chats/turns/wait') && said.length === 3) both();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        req.url === '/agent/chats/turns/wait'
          ? { turn: null }
          : req.url === '/agent/dispatches/wait'
            ? { dispatch: null }
            : req.url === '/agent/boxes/machines'
              ? { ...(instance ? { instance } : {}), machines: [] }
              : { ok: true },
      ),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const bridgePath = join(root, 'bridge.cjs');
  const hostKey = join(root, 'host.key');
  await writeFile(hostKey, 'fake-host-key-for-local-runner-test');
  await writeFile(bridgePath, 'module.exports = () => ({ close: async () => {} });\n');
  const old = { id: 'dp_old', dispatch: { id: 'dp_old', item_id: 'DKT-1' }, status: 'claiming' };
  await mkdir(join(root, 'workers'));
  await writeFile(
    join(root, 'workers', 'state.json'),
    JSON.stringify({ version: 1, runner_id: 'runner', claims: [old], pending_heartbeat: null }),
  );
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
      boxes: false, // DKT-701: no setting switches cloud boxes, either way.
      bridgePath,
      home: root,
    }),
  );
  const child = spawn(
    process.execPath,
    [resolve('tools/docket-chats/docket-chats.mjs'), configPath],
    {
      env: {
        ...process.env,
        DOCKET_CHATS_URL: `http://127.0.0.1:${server.address().port}`,
        DOCKET_SYNC_HOST_KEY_FILE: hostKey,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  let stderr = '';
  child.stderr.on('data', (bytes) => (stderr += bytes));
  t.after(async () => {
    child.kill('SIGTERM');
    if (child.exitCode === null) await once(child, 'exit');
  });
  await Promise.race([
    observed,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Both runner loops did not start')), 8000),
    ),
  ]);
  return { seen, said, stderr: () => stderr };
}

test('docket-chats starts worker polling beside chat polling when worker mode is configured', async (t) => {
  const { seen, said, stderr } = await startInstalled(t, { instance: 'k3q7m2xa' });
  assert.ok(seen.has('/agent/chats/turns/wait'));
  assert.ok(seen.has('/agent/dispatches/wait'));
  assert.match(stderr(), /worker replay pending/, "the worker loop's log reaches the runner's");
  // DKT-701: the installed runner runs cloud boxes, and says so once it has Docket's instance.
  assert.equal(said.at(-1), 'yes');
});

test('the installed runner never says it runs boxes to a Docket that names no instance (DKT-701)', async (t) => {
  const { said, stderr } = await startInstalled(t);
  // Its other work goes on: it asks for workers all along, without saying it runs boxes.
  assert.deepEqual([...new Set(said)], [undefined]);
  assert.match(stderr(), /Cloud boxes wait: this Docket doesn't name its instance; update Docket/);
});

test('DKT-791: a claim Docket refuses ends the worker with the refusal, not "could not start"', async (t) => {
  const h = await harness(t);
  const open = h.bridge.open;
  const message =
    'RCP-2 cannot start while its workflow phase is inbox. Owner: RCP-2 is held at ready by the owner. Use Clear pin on RCP-2 to release the hold.';
  h.bridge.open = async (args) => {
    const bridge = await open(args);
    const call = bridge.call;
    bridge.call = async (name, body) => {
      if (name !== 'claim_lead') return call(name, body);
      // As bridge.mjs throws a refused tool call: its words travel with it.
      throw Object.assign(new Error('Docket claim_lead refused'), {
        refusal: { code: 'epic_not_ready', message },
      });
    };
    return bridge;
  };
  await assert.rejects(h.loop.dispatchOnce());
  assert.deepEqual(
    ends(h).map((call) => [call.body.outcome, call.body.reason]),
    [['failed', `Docket refused the claim: ${message}`]],
  );
});

test('DKT-765 only a heartbeat carries provider metadata', async (t) => {
  const h = await harness(t);
  const header = 'x-docket-runner-provider-keys';
  const status = { daytona: { saved_at: '2026-12-30T00:00:00.000Z' } };
  const { createCredentials } = await import('../lib/workers/credentials.mjs');
  h.config.credentials = {
    ...createCredentials({ home: h.root }),
    providerKeyStatusNow: () => status,
  };
  await h.restart();
  await h.loop.heartbeat();
  const beat = h.calls.findLast((c) => c.path === '/agent/workers/heartbeat');
  assert.equal(beat.headers[header], Buffer.from(JSON.stringify(status)).toString('base64url'));
  assert.ok(h.calls.every((c) => c.path === beat.path || !(header in c.headers)));
});
