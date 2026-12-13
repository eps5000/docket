import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createBridge } from '../bridge.mjs';
import { hostCapabilityPath } from '../docket.mjs';
import { allowsPermission } from '../permissions.mjs';
import { createMachines } from './machines.mjs';

const require = createRequire(import.meta.url);
const terminal = new Set(['finished', 'failed', 'interrupted', 'ended']);
const safeId = /^dp_[A-Za-z0-9_]+$/;
const clockDefault = { now: () => Date.now() };

/** Execute Docket-issued dispatches. Placement is entirely behind the machine adapter. */
export function createDispatchLoop(options) {
  const root = (options.baseUrl || 'http://127.0.0.1:7420').replace(/\/+$/, '');
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(root))
    throw new Error('Worker mode requires a loopback Docket URL');
  const runnerId = options.runnerId || randomUUID();
  const clock = options.clock || clockDefault;
  const fetchImpl = options.fetchImpl || fetch;
  const machines = options.machines || createMachines(options);
  const bridgeFactory = options.bridge || createBridge(options);
  const mcp =
    options.mcp || require(resolve(options.bridgePath))({ url: root, clientName: 'docket-runner' });
  const agents = new Map(options.agents.map((agent) => [agent.name, agent]));
  const active = new Map();
  const log = options.log || (() => {});
  let coordinatorSession = null;
  let coordinatorStream = null;
  let closed = false;

  async function capability() {
    const key =
      options.hostCapability ||
      (await readFile(options.capabilityFile || hostCapabilityPath(), 'utf8')).trim();
    if (!key) throw new Error('Worker host capability is unavailable');
    return key;
  }
  async function request(path, body, lease) {
    const response = await fetchImpl(root + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: {
        accept: 'application/json',
        'x-docket-host-capability': await capability(),
        ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const failure = new Error(`Worker host request refused (${response.status})`);
      failure.code =
        response.status === 409
          ? 'conflict'
          : response.status === 403
            ? 'forbidden'
            : 'unavailable';
      throw failure;
    }
    return response.json();
  }
  const path = (id, operation) => `/agent/dispatches/${encodeURIComponent(id)}/${operation}`;
  const key = () => randomUUID();
  async function reportState(entry, state, reason) {
    return request(
      path(entry.id, 'state'),
      {
        idempotency_key: key(),
        state,
        reason,
        observed_at: new Date(clock.now()).toISOString(),
      },
      entry.lease,
    );
  }
  async function callMcp(name, args) {
    const result = await mcp.call(name, args);
    if (result.isError || result.structuredContent?.code) {
      const failure = new Error(`Docket ${name} refused`);
      failure.code = result.structuredContent?.code || 'rejected';
      throw failure;
    }
    return result.structuredContent;
  }
  async function sessionId() {
    if (!coordinatorSession) {
      coordinatorSession = (await callMcp('whoami', {}))?.session_id;
      if (!coordinatorSession) throw new Error('Docket runner MCP session unavailable');
      if (!options.mcp) {
        const controller = new AbortController();
        const response = await fetchImpl(root + '/mcp', {
          method: 'GET',
          headers: {
            accept: 'text/event-stream',
            'mcp-session-id': coordinatorSession,
            ...(process.env.DOCKET_TOKEN
              ? { authorization: `Bearer ${process.env.DOCKET_TOKEN}` }
              : {}),
          },
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          controller.abort();
          coordinatorSession = null;
          throw new Error('Docket runner MCP stream unavailable');
        }
        coordinatorStream = controller;
      }
    }
    return coordinatorSession;
  }
  async function teardown(entry) {
    if (!entry.agent && !entry.bridge) return;
    const agent = entry.agent;
    const bridge = entry.bridge;
    entry.agent = null;
    entry.bridge = null;
    entry.turnRunning = false;
    await entry.adapter.teardown({ agent, bridge });
  }
  async function end(entry, outcome, reason) {
    await reportState(entry, 'ending', reason);
    await teardown(entry);
    await request(
      path(entry.id, 'end'),
      {
        idempotency_key: key(),
        outcome,
        reason,
        observed_at: new Date(clock.now()).toISOString(),
      },
      entry.lease,
    );
    active.delete(entry.id);
    log('worker ended');
  }
  function observe(entry, session, update) {
    if (session !== entry.acpSessionId) return;
    if (update.text) {
      entry.lastOutput = (entry.lastOutput + update.text).slice(-32 * 1024);
      entry.lastOutputAt = new Date(clock.now()).toISOString();
    }
  }
  async function launch(entry, resume = false) {
    const agentConfig = agents.get(entry.dispatch.agent);
    if (!agentConfig) throw new Error('Selected worker agent is not configured');
    entry.adapter = machines[entry.machine.kind];
    if (!entry.adapter) throw new Error('Selected worker machine is unavailable');
    const cwd = await entry.adapter.prepare({
      dispatch: entry.dispatch,
      workspace: entry.workspace,
    });
    entry.cwd = cwd;
    entry.branch = entry.workspace.branch_hint?.replace('<owner>', options.workerBranchOwner || '');
    if (!entry.branch) throw new Error('Worker branch is unavailable');
    const briefPath =
      path(entry.id, 'brief') +
      `?workspace_path=${encodeURIComponent(cwd)}&branch=${encodeURIComponent(entry.branch)}`;
    const brief = (await request(briefPath, undefined, entry.lease)).brief;
    if (typeof brief !== 'string' || !brief) throw new Error('Docket worker brief is unavailable');
    entry.brief = brief;
    const bridge = await bridgeFactory.open({
      scope: 'worker',
      item_id: entry.dispatch.item_id,
      project_key: entry.dispatch.project_key,
    });
    entry.bridge = bridge;
    const agent = await entry.adapter.start({
      agentConfig,
      cwd,
      onUpdate: (id, update) => observe(entry, id, update),
      permissionPolicy: (params, rootPath) => allowsPermission('full', params, rootPath),
    });
    entry.agent = agent;
    const created = await agent.newSession({ cwd, mcpServers: [bridge.mcpServer] });
    entry.acpSessionId = created.sessionId;
    await bridge.ready?.();
    if (resume) {
      await callMcp('heartbeat', { run_id: entry.runId });
    } else if (!entry.runId) {
      const claim = await callMcp('claim_lead', {
        id: entry.dispatch.item_id,
        agent_label: `${entry.dispatch.item_id.toLowerCase()}-implementer`,
        branch: entry.branch,
        workspace: { path: cwd, branch: entry.branch, base_ref: entry.workspace.base_ref },
        orchestrator: { name: 'docket', dispatch_id: entry.id, session_id: await sessionId() },
        brief,
      });
      entry.runId = claim?.run_id;
      if (!entry.runId) throw new Error('Docket worker claim did not return a run');
    }
    await request(
      path(entry.id, 'session'),
      {
        idempotency_key: key(),
        agent: entry.dispatch.agent,
        model: entry.dispatch.model ?? null,
        acp_session_id: entry.acpSessionId,
        mcp_session_id: bridge.sessionId ?? null,
        run_id: entry.runId,
      },
      entry.lease,
    );
    await reportState(entry, 'working', resume ? 'Run resumed' : 'Agent started');
    const prompt = resume
      ? `Continue run ${entry.runId}; heartbeat first; read get_context on ${entry.dispatch.item_id}.\n\n${brief}`
      : brief;
    entry.turnRunning = true;
    entry.prompt = agent
      .prompt({ sessionId: entry.acpSessionId, prompt: [{ type: 'text', text: prompt }] })
      .catch(() => {
        log('worker turn failed');
      })
      .finally(() => {
        entry.turnRunning = false;
      });
    log(resume ? 'worker resumed' : 'worker started');
  }
  async function dispatchOnce() {
    if (closed) return false;
    const available = await request('/agent/dispatches/wait');
    const dispatch = available.dispatch;
    if (!dispatch || active.has(dispatch.id)) return false;
    if (!safeId.test(dispatch.id)) throw new Error('Docket returned an invalid dispatch ID');
    const claim = await request(path(dispatch.id, 'claim'), {
      runner_id: runnerId,
      idempotency_key: `${runnerId}:${dispatch.id}`,
    });
    if (!claim.lease_token || !claim.machine || !claim.workspace)
      throw new Error('Docket dispatch claim is incomplete');
    const entry = {
      id: dispatch.id,
      dispatch: claim.dispatch || dispatch,
      lease: claim.lease_token,
      machine: claim.machine,
      workspace: claim.workspace,
      runId: claim.dispatch?.run_id || dispatch.run_id || null,
      agent: null,
      bridge: null,
      adapter: null,
      acpSessionId: null,
      turnRunning: false,
      lastOutput: '',
      lastOutputAt: null,
    };
    active.set(entry.id, entry);
    try {
      await launch(entry);
    } catch (error) {
      await teardown(entry);
      await end(entry, 'failed', 'Worker could not start');
      throw error;
    }
    return true;
  }
  async function runState(entry) {
    const item = await callMcp('get_item', { id: entry.dispatch.item_id, view: 'full' });
    const run = item?.item?.runs?.find((value) => (value.run_id || value.id) === entry.runId);
    return run?.run_state || run?.state || null;
  }
  async function heartbeat() {
    if (closed) return;
    for (const entry of [...active.values()]) {
      const state = await runState(entry);
      if (terminal.has(state)) {
        await end(entry, state === 'finished' ? 'ended' : 'failed', `Run ${state}`);
      } else if (state === 'parked' && entry.agent) {
        await reportState(entry, 'parked', 'Run parked');
        await teardown(entry);
        log('worker parked');
      }
    }
    const workers = [...active.values()].map((entry) => ({
      dispatch_id: entry.id,
      lease_token: entry.lease,
      process_state: entry.agent?.alive() ? 'alive' : 'exited',
      turn_state: entry.agent ? (entry.turnRunning ? 'running' : 'idle') : 'parked',
      ...(entry.lastOutput
        ? { last_output: entry.lastOutput, last_output_at: entry.lastOutputAt }
        : {}),
    }));
    const machinesSeen = new Map(
      [...active.values()].map((entry) => [
        entry.machine.id,
        {
          id: entry.machine.id,
          state: 'ready',
          facts: { version: 'DKT-444' },
        },
      ]),
    );
    const report = await request('/agent/workers/heartbeat', {
      idempotency_key: key(),
      runner_id: runnerId,
      machines: [...machinesSeen.values()],
      workers,
    });
    for (const instruction of report.instructions || []) {
      const entry = active.get(instruction.dispatch_id);
      if (!entry) continue;
      if (instruction.action === 'wake' && !entry.agent && entry.runId === instruction.run_id) {
        await launch(entry, true);
      } else if (instruction.action === 'stop' && entry.agent) {
        await reportState(entry, 'parked', 'Stopped by owner');
        await teardown(entry);
      }
    }
  }
  return {
    dispatchOnce,
    heartbeat,
    activeCount: () => active.size,
    async waitForTurns() {
      await Promise.all([...active.values()].map((entry) => entry.prompt).filter(Boolean));
    },
    async close() {
      closed = true;
      for (const entry of active.values()) await teardown(entry);
      coordinatorStream?.abort();
      await mcp.close?.();
    },
  };
}
