import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createBridge } from '../bridge.mjs';
import { hostCapabilityPath } from '../docket.mjs';
import { createMachines, workerPermission } from './machines.mjs';

const terminal = new Set(['finished', 'failed', 'interrupted', 'ended']);
const require = createRequire(import.meta.url);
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
  const starts = new Set();
  let beating = null;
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
  async function teardown(entry, reason) {
    if (!entry.adapter) return;
    if (entry.tearingDown) return entry.tearingDown;
    const agent = entry.agent;
    const bridge = entry.bridge;
    entry.agent = null;
    entry.bridge = null;
    entry.turnRunning = false;
    entry.tearingDown = entry.adapter.teardown({
      agent,
      bridge,
      reason,
      machine: entry.machine,
      dispatch: entry.dispatch,
      workspace: entry.workspace,
      cwd: entry.cwd,
    });
    try {
      await entry.tearingDown;
    } finally {
      entry.tearingDown = null;
    }
  }
  async function end(entry, outcome, reason) {
    try {
      if (outcome === 'failed' && entry.runId && entry.bridge) {
        try {
          await entry.bridge.call('release_lead', {
            id: entry.dispatch.item_id,
            run_id: entry.runId,
            reason,
          });
        } catch {
          log('worker release failed');
        }
      }
      try {
        await reportState(entry, 'ending', reason);
      } finally {
        try {
          await teardown(entry, outcome);
        } finally {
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
        }
      }
    } finally {
      active.delete(entry.id);
      log('worker ended');
    }
  }
  function observe(entry, session, update) {
    if (session !== entry.acpSessionId) return;
    if (update.text) {
      entry.lastOutput = (entry.lastOutput + update.text).slice(-8 * 1024);
      entry.lastOutputAt = new Date(clock.now()).toISOString();
    }
  }
  async function launch(entry) {
    const agentConfig = agents.get(entry.dispatch.agent);
    if (!agentConfig) throw new Error('Selected worker agent is not configured');
    entry.adapter = machines[entry.machine.kind];
    if (!entry.adapter) throw new Error('Selected worker machine is unavailable');
    const cwd = await entry.adapter.prepare({
      dispatch: entry.dispatch,
      workspace: entry.workspace,
      machine: entry.machine,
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
      machine: entry.machine,
      dispatch: entry.dispatch,
      workspace: entry.workspace,
      onUpdate: (id, update) => observe(entry, id, update),
      permissionPolicy: (params, rootPath) => workerPermission(params, rootPath, cwd),
    });
    entry.agent = agent;
    if (closed) {
      await teardown(entry, 'closing');
      return;
    }
    const created = await agent.newSession({ cwd, mcpServers: [bridge.mcpServer] });
    entry.acpSessionId = created.sessionId;
    await bridge.ready?.();
    if (!entry.runId) {
      const claim = await bridge.call('claim_lead', {
        id: entry.dispatch.item_id,
        agent_label: `${entry.dispatch.item_id.toLowerCase()}-${entry.dispatch.role}`,
        branch: entry.branch,
        workspace: { path: cwd, branch: entry.branch, base_ref: entry.workspace.base_ref },
        orchestrator: { name: 'docket', dispatch_id: entry.id, session_id: bridge.sessionId },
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
    await reportState(entry, 'working', 'Agent started');
    const prompt = brief;
    entry.turnRunning = true;
    entry.prompt = agent
      .prompt({ sessionId: entry.acpSessionId, prompt: [{ type: 'text', text: prompt }] })
      .catch(() => {
        log('worker turn failed');
      })
      .finally(() => {
        entry.turnRunning = false;
      });
    log('worker started');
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
      starting: true,
      turnRunning: false,
      lastOutput: '',
      lastOutputAt: null,
    };
    active.set(entry.id, entry);
    const starting = launch(entry);
    starts.add(starting);
    try {
      await starting;
    } catch (error) {
      try {
        await end(entry, 'failed', 'Worker could not start');
      } catch {
        log('worker end failed');
      }
      throw error;
    } finally {
      entry.starting = false;
      starts.delete(starting);
    }
    return true;
  }
  async function runState(entry) {
    const item = await callMcp('get_item', { id: entry.dispatch.item_id, fields: ['runs'] });
    const run = item?.item?.runs?.find((value) => (value.run_id || value.id) === entry.runId);
    return run?.run_state || run?.state || null;
  }
  async function heartbeatInner() {
    if (closed) return;
    const workers = [...active.values()].map((entry) => ({
      dispatch_id: entry.id,
      lease_token: entry.lease,
      process_state: entry.agent?.alive() ? 'alive' : entry.starting ? 'unreachable' : 'exited',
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
    const batches = workers.length
      ? Array.from({ length: Math.ceil(workers.length / 4) }, (_, i) =>
          workers.slice(i * 4, i * 4 + 4),
        )
      : [[]];
    for (const batch of batches) {
      const report = await request('/agent/workers/heartbeat', {
        idempotency_key: key(),
        runner_id: runnerId,
        machines: [...machinesSeen.values()],
        workers: batch,
      });
      for (const instruction of report.instructions || []) {
        const entry = active.get(instruction.dispatch_id);
        if (instruction.action === 'stop' && entry?.agent) {
          try {
            await reportState(entry, 'parked', 'Stopped by owner');
          } finally {
            await teardown(entry, 'stopped');
          }
        }
      }
    }
    for (const entry of [...active.values()]) {
      if (!entry.runId || entry.starting) continue;
      try {
        const state = await runState(entry);
        if (terminal.has(state))
          await end(entry, state === 'finished' ? 'ended' : 'failed', `Run ${state}`);
        else if (state === 'parked' && entry.agent) {
          try {
            await reportState(entry, 'parked', 'Run parked');
          } finally {
            await teardown(entry, 'parked');
          }
          log('worker parked');
        } else if (entry.agent) await entry.bridge.call('heartbeat', { run_id: entry.runId });
      } catch {
        log('worker observation failed');
      }
    }
  }
  function heartbeat() {
    if (beating) return beating;
    beating = heartbeatInner().finally(() => {
      beating = null;
    });
    return beating;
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
      await Promise.allSettled([...starts]);
      if (beating) await beating.catch(() => {});
      for (const entry of active.values()) await teardown(entry, 'closing');
      await mcp.close?.();
    },
  };
}
