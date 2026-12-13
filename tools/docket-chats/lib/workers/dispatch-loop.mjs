import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { hostCapabilityPath } from '../docket.mjs';
import { createMachines, workerPermission } from './machines.mjs';
import { BoxRequeueError } from './boxes.mjs';
import { createWorkerState } from './state.mjs';

const terminal = new Set(['finished', 'failed', 'interrupted', 'ended']);
const require = createRequire(import.meta.url);
const safeId = /^dp_[A-Za-z0-9_]+$/;
const clockDefault = { now: () => Date.now() };

/** Execute Docket-issued dispatches. Placement is entirely behind the machine adapter. */
export function createDispatchLoop(options) {
  const root = (options.baseUrl || 'http://127.0.0.1:7420').replace(/\/+$/, '');
  if (!/^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(root))
    throw new Error('Worker mode requires a loopback Docket URL');
  let state;
  try {
    state = createWorkerState(options.home, options.runnerId);
  } catch {
    // A damaged custody record must never be replaced or crash chat polling.
    return {
      disabledReason: 'custody_state_invalid',
      dispatchOnce: async () => false,
      heartbeat: async () => {},
      replay: async () => {},
      activeCount: () => 0,
      waitForTurns: async () => {},
      close: async () => {},
    };
  }
  const runnerId = state.runnerId;
  const clock = options.clock || clockDefault;
  const fetchImpl = options.fetchImpl || fetch;
  const machines = options.machines || createMachines(options);
  const mcp =
    options.mcp || require(resolve(options.bridgePath))({ url: root, clientName: 'docket-runner' });
  const agents = new Map(options.agents.map((agent) => [agent.name, agent]));
  const active = new Map();
  const log = options.log || (() => {});
  const starts = new Set();
  const claiming = new Set();
  let beating = null;
  let replaying = null;
  let replayed = false;
  let closed = false;

  function persist(entry) {
    state.put({
      id: entry.id,
      dispatch: entry.dispatch,
      lease: entry.lease,
      machine: entry.machine,
      workspace: entry.workspace,
      runId: entry.runId,
      mcpSessionId: entry.mcpSessionId || null,
      status: entry.status,
      messageReceipts: entry.messageReceipts || [],
      wakePending: Boolean(entry.wakePending),
      pendingEnd: entry.pendingEnd || null,
      pendingRequeue: entry.pendingRequeue || null,
      retainedReason: entry.retainedReason || null,
      pendingRetainedReport: Boolean(entry.pendingRetainedReport),
      pendingBoxReport: entry.pendingBoxReport || null,
    });
  }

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
      failure.status = response.status;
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
  async function queuedMessages(entry) {
    const result = await request(path(entry.id, 'messages'), undefined, entry.lease);
    return result.messages || [];
  }
  async function acknowledgeMessages(entry, messages) {
    if (messages.length === 0) return;
    const ids = messages.map((message) => message.id).join(',');
    await request(`${path(entry.id, 'messages')}?ack=${ids}`, undefined, entry.lease);
    const delivered = new Set(messages.map((message) => message.id));
    entry.messageReceipts = (entry.messageReceipts || []).filter((id) => !delivered.has(id));
    persist(entry);
  }
  function markMessagesPrompted(entry, messages) {
    const ids = new Set(entry.messageReceipts || []);
    for (const message of messages) ids.add(message.id);
    entry.messageReceipts = [...ids];
    persist(entry);
  }
  async function deliverQueued(entry) {
    if (
      !entry.agent ||
      !entry.agent.alive() ||
      entry.starting ||
      entry.pendingEnd ||
      entry.delivering
    )
      return;
    entry.delivering = true;
    try {
      for (const message of await queuedMessages(entry)) {
        if (!entry.agent || !entry.agent.alive() || entry.pendingEnd) break;
        if ((entry.messageReceipts || []).includes(message.id)) {
          try {
            await acknowledgeMessages(entry, [message]);
          } catch {
            log('worker message acknowledgment pending');
            break;
          }
          continue;
        }
        markMessagesPrompted(entry, [message]);
        let failed = false;
        entry.turnRunning = true;
        entry.prompt = entry.agent
          .prompt({
            sessionId: entry.acpSessionId,
            prompt: [{ type: 'text', text: message.body }],
          })
          .catch(() => {
            failed = true;
            log('worker message delivery pending');
          })
          .finally(() => {
            entry.turnRunning = false;
          });
        await entry.prompt;
        try {
          await acknowledgeMessages(entry, [message]);
        } catch {
          log('worker message acknowledgment pending');
          break;
        }
        if (failed) break;
      }
    } finally {
      entry.delivering = false;
    }
  }
  function scheduleMessages(entry) {
    if (!entry.agent || entry.starting || entry.pendingEnd || entry.deliveryScheduled) return;
    entry.deliveryScheduled = true;
    const after = entry.turnRunning ? entry.prompt.catch(() => {}) : Promise.resolve();
    entry.deliveryTask = after
      .then(() => deliverQueued(entry))
      .catch(() => log('worker message delivery pending'))
      .finally(() => {
        entry.deliveryScheduled = false;
        entry.deliveryTask = null;
      });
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
    entry.tearingDown = (async () => {
      try {
        return await entry.adapter.teardown({
          agent,
          reason,
          machine: entry.machine,
          dispatch: entry.dispatch,
          workspace: entry.workspace,
          cwd: entry.cwd,
          branch: entry.branch,
        });
      } catch (error) {
        if (['box_report_pending', 'box_delete_pending'].includes(error.code)) {
          entry.pendingBoxReport = error.boxReport;
          persist(entry);
        }
        throw error;
      } finally {
        await bridge?.close();
      }
    })();
    try {
      return await entry.tearingDown;
    } finally {
      entry.tearingDown = null;
    }
  }
  async function end(entry, outcome, reason) {
    entry.pendingEnd ||= {
      idempotency_key: key(),
      outcome,
      reason,
      observed_at: new Date(clock.now()).toISOString(),
    };
    entry.status = 'ending';
    persist(entry);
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
    } catch {
      log('worker ending state pending');
    }
    try {
      if (entry.pendingBoxReport) await retryBoxReport(entry);
      const result = await teardown(entry, outcome);
      if (result?.retainedReason) {
        entry.retainedReason = result.retainedReason;
        entry.pendingEnd.reason = result.retainedReason;
        persist(entry);
      } else entry.retainedReason = null;
      if (!entry.pendingBoxReport) entry.pendingBoxReport = null;
      persist(entry);
    } catch (error) {
      log('worker teardown failed');
      if (entry.machine.kind === 'box') throw error;
    }
    try {
      await endRequest(entry);
      state.delete(entry.id);
      active.delete(entry.id);
      log('worker ended');
    } catch (error) {
      log('worker end pending');
      throw error;
    }
  }
  async function endRequest(entry) {
    try {
      return await request(path(entry.id, 'end'), entry.pendingEnd, entry.lease);
    } catch (error) {
      if (error.code !== 'conflict') throw error;
      try {
        const claim = await claimDispatch(entry.id);
        if (!claim.lease_token) throw new Error('Worker claim replay is incomplete');
        entry.lease = claim.lease_token;
        persist(entry);
      } catch (claimError) {
        if (claimError.code !== 'conflict') throw claimError;
        // Docket no longer owns this dispatch. Its end is already settled.
        return;
      }
      return request(path(entry.id, 'end'), entry.pendingEnd, entry.lease);
    }
  }
  async function requeue(entry, reason) {
    entry.pendingRequeue ||= { idempotency_key: key(), reason };
    persist(entry);
    try {
      await request(path(entry.id, 'requeue'), entry.pendingRequeue, entry.lease);
      state.delete(entry.id);
      active.delete(entry.id);
      log('worker returned to queue');
    } catch (error) {
      active.delete(entry.id);
      replayed = false;
      throw error;
    }
  }
  const claimDispatch = (id) =>
    request(path(id, 'claim'), {
      runner_id: runnerId,
      idempotency_key: `${runnerId}:${id}`,
    });
  function recordBoxFailure(entry, error) {
    if (error.boxReport) {
      entry.pendingBoxReport = error.boxReport;
      persist(entry);
    }
  }
  async function retryBoxReport(entry) {
    if (!entry.pendingBoxReport) return;
    const claim = await claimDispatch(entry.id);
    entry.lease = claim.lease_token;
    persist(entry);
    await machines.box.retryDeletedReport({
      dispatch: entry.dispatch,
      machine: entry.machine,
      lease: entry.lease,
      boxReport: entry.pendingBoxReport,
    });
    entry.pendingBoxReport = null;
    persist(entry);
  }
  function observe(entry, session, update) {
    if (session !== entry.acpSessionId) return;
    if (update.text) {
      entry.lastOutput = (entry.lastOutput + update.text).slice(-8 * 1024);
      entry.lastOutputAt = new Date(clock.now()).toISOString();
    }
  }
  async function launch(entry) {
    const resuming = Boolean(entry.runId && entry.mcpSessionId);
    entry.starting = true;
    entry.status = 'starting';
    persist(entry);
    const agentConfig = agents.get(entry.dispatch.agent);
    if (!agentConfig) throw new Error('Selected worker agent is not configured');
    entry.adapter = machines[entry.machine.kind];
    if (!entry.adapter) throw new Error('Selected worker machine is unavailable');
    const cwd = await entry.adapter.prepare({
      dispatch: entry.dispatch,
      workspace: entry.workspace,
      machine: entry.machine,
      lease: entry.lease,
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
    const bridge = await entry.adapter.openBridge({
      dispatch: entry.dispatch,
      machine: entry.machine,
      worktree: cwd,
      runHome: options.home,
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
    if (resuming) {
      await bridge.call('heartbeat', { run_id: entry.runId });
    }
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
    entry.mcpSessionId = bridge.sessionId;
    persist(entry);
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
    const pending = resuming
      ? await queuedMessages(entry).catch(() => {
          log('worker message read pending');
          return [];
        })
      : [];
    const newMessages = pending.filter(
      (message) => !(entry.messageReceipts || []).includes(message.id),
    );
    const prompt = resuming
      ? `Continue run ${entry.runId}; heartbeat first; read get_context { id: '${entry.dispatch.item_id}' }. ${brief}`
      : brief;
    const nextPrompt = newMessages.length
      ? `${prompt}\n\nMessages awaiting you:\n${newMessages.map((message) => message.body).join('\n\n')}`
      : prompt;
    if (!agent.alive()) throw new Error('Worker agent exited before its prompt');
    markMessagesPrompted(entry, newMessages);
    entry.turnRunning = true;
    entry.prompt = agent
      .prompt({ sessionId: entry.acpSessionId, prompt: [{ type: 'text', text: nextPrompt }] })
      .catch(() => {
        log('worker turn failed');
      })
      .then(() => acknowledgeMessages(entry, pending))
      .catch(() => log('worker message acknowledgment pending'))
      .finally(() => {
        entry.turnRunning = false;
      });
    log('worker started');
    entry.starting = false;
    entry.status = 'working';
    entry.wakePending = false;
    persist(entry);
  }
  async function dispatchOnce() {
    if (closed) return false;
    await replay();
    const available = await request('/agent/dispatches/wait');
    const dispatch = available.dispatch;
    if (
      !dispatch ||
      active.has(dispatch.id) ||
      claiming.has(dispatch.id) ||
      state.claims().some((claim) => claim.id === dispatch.id)
    )
      return false;
    if (!safeId.test(dispatch.id)) throw new Error('Docket returned an invalid dispatch ID');
    claiming.add(dispatch.id);
    state.put({ id: dispatch.id, dispatch, status: 'claiming', runId: dispatch.run_id || null });
    let claim;
    try {
      claim = await claimDispatch(dispatch.id);
    } catch (error) {
      claiming.delete(dispatch.id);
      if (error.code === 'conflict') state.delete(dispatch.id);
      else replayed = false;
      throw error;
    }
    if (active.has(dispatch.id)) {
      claiming.delete(dispatch.id);
      return false;
    }
    if (!claim.lease_token || !claim.machine || !claim.workspace) {
      claiming.delete(dispatch.id);
      replayed = false;
      throw new Error('Docket dispatch claim is incomplete');
    }
    const entry = {
      id: dispatch.id,
      dispatch: claim.dispatch || dispatch,
      lease: claim.lease_token,
      machine: claim.machine,
      workspace: claim.workspace,
      runId: claim.dispatch?.run_id || dispatch.run_id || null,
      mcpSessionId: null,
      agent: null,
      bridge: null,
      adapter: null,
      acpSessionId: null,
      starting: true,
      turnRunning: false,
      lastOutput: '',
      lastOutputAt: null,
      status: 'starting',
      messageReceipts: [],
    };
    persist(entry);
    active.set(entry.id, entry);
    claiming.delete(dispatch.id);
    const starting = launch(entry);
    starts.add(starting);
    try {
      await starting;
    } catch (error) {
      if (error instanceof BoxRequeueError) {
        await requeue(entry, error.reason);
        return false;
      }
      recordBoxFailure(entry, error);
      try {
        await end(
          entry,
          'failed',
          error.startReason ||
            (error.code === 'box_kept' ? error.message : 'Worker could not start'),
        );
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
  async function replay() {
    if (replayed || closed) return;
    if (replaying) return replaying;
    replaying = (async () => {
      let complete = true;
      for (const saved of state.claims()) {
        if (active.has(saved.id)) continue;
        if (claiming.has(saved.id)) {
          complete = false;
          continue;
        }
        try {
          if (saved.pendingEnd) {
            if (saved.pendingBoxReport) {
              await retryBoxReport(saved);
            }
            await endRequest(saved);
            state.delete(saved.id);
            continue;
          }
          if (saved.pendingRequeue) {
            try {
              await requeue(saved, saved.pendingRequeue.reason);
            } catch (error) {
              if (error.code !== 'conflict') throw error;
              const claim = await claimDispatch(saved.id);
              if (!claim.lease_token) throw new Error('Worker claim replay is incomplete');
              saved.lease = claim.lease_token;
              await requeue(saved, saved.pendingRequeue.reason);
            }
            continue;
          }
          let claim;
          try {
            claim = await claimDispatch(saved.id);
          } catch (error) {
            if (error.code !== 'conflict') throw error;
            state.delete(saved.id);
            log('worker replay claim settled');
            continue;
          }
          if (active.has(saved.id)) continue;
          if (claiming.has(saved.id)) {
            complete = false;
            continue;
          }
          const entry = {
            ...saved,
            dispatch: claim.dispatch || saved.dispatch,
            lease: claim.lease_token,
            machine: claim.machine || saved.machine,
            workspace: claim.workspace || saved.workspace,
            agent: null,
            bridge: null,
            adapter: machines[(claim.machine || saved.machine).kind],
            starting: false,
            turnRunning: false,
            lastOutput: '',
            lastOutputAt: null,
            branch: saved.workspace?.branch_hint?.replace(
              '<owner>',
              options.workerBranchOwner || '',
            ),
          };
          if (!entry.lease || !entry.adapter) throw new Error('Worker claim replay is incomplete');
          let observed = null;
          if (entry.status !== 'claiming' && entry.runId && !entry.pendingEnd) {
            observed = await runState(entry);
            if (observed === 'parked') entry.status = 'parked';
          }
          active.set(entry.id, entry);
          persist(entry);
          if (entry.status === 'claiming') {
            const starting = launch(entry);
            starts.add(starting);
            void starting
              .catch(async (error) => {
                if (error instanceof BoxRequeueError) await requeue(entry, error.reason);
                else {
                  recordBoxFailure(entry, error);
                  await end(
                    entry,
                    'failed',
                    error.startReason ||
                      (error.code === 'box_kept' ? error.message : 'Worker could not start'),
                  ).catch(() => {});
                }
              })
              .catch(() => log('worker replay start settlement pending'))
              .finally(() => {
                entry.starting = false;
                starts.delete(starting);
              });
          } else if (entry.status !== 'parked') {
            try {
              await end(
                entry,
                observed === 'finished' ? 'ended' : 'failed',
                terminal.has(observed) ? `Run ${observed}` : 'Runner restarted',
              );
            } catch {
              log('worker replay end pending');
            }
          }
        } catch {
          complete = false;
          log('worker replay pending');
        }
      }
      replayed = complete && state.claims().every((claim) => active.has(claim.id));
    })().finally(() => {
      replaying = null;
    });
    return replaying;
  }
  async function runState(entry) {
    const item = await callMcp('get_item', { id: entry.dispatch.item_id, fields: ['runs'] });
    const run = item?.item?.runs?.find((value) => (value.run_id || value.id) === entry.runId);
    return run?.run_state || run?.state || null;
  }
  function wake(entry, awakened) {
    if (entry.agent || entry.starting || entry.pendingEnd) return Promise.resolve();
    entry.wakePending = true;
    entry.starting = true;
    awakened.add(entry.id);
    const starting = (async () => {
      try {
        if (entry.tearingDown) await entry.tearingDown;
        if (entry.pendingRetainedReport) {
          await reportState(entry, 'parked', entry.retainedReason);
          entry.pendingRetainedReport = false;
          persist(entry);
        }
        await reportState(entry, 'starting', 'Waking parked worker');
        await launch(entry);
      } catch (error) {
        recordBoxFailure(entry, error);
        if (error.startReason) {
          await end(entry, 'failed', error.startReason).catch(() => {});
        } else {
          await teardown(entry, 'wake retry').catch(() => {});
          entry.status = 'parked';
          entry.wakePending = true;
          persist(entry);
          await reportState(
            entry,
            'parked',
            error.code === 'box_kept' ? error.message : 'Wake retry pending',
          ).catch(() => {});
          log('worker wake failed');
        }
      } finally {
        entry.starting = false;
      }
    })();
    starts.add(starting);
    void starting.then(
      () => starts.delete(starting),
      () => starts.delete(starting),
    );
    return starting;
  }
  async function heartbeatInner() {
    if (closed) return;
    await replay();
    const unavailable = new Set();
    for (const entry of active.values()) {
      if (!entry.pendingBoxReport) continue;
      try {
        const claim = await claimDispatch(entry.id);
        entry.lease = claim.lease_token;
        persist(entry);
      } catch {
        unavailable.add(entry.id);
        log('worker box report claim pending');
      }
    }
    const workers = [...active.values()]
      .filter((entry) => !unavailable.has(entry.id))
      .map((entry) => ({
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
    const awakened = new Set();
    const requests = batches.map((batch) => ({
      idempotency_key: key(),
      runner_id: runnerId,
      machines: [...machinesSeen.values()],
      workers: batch,
    }));
    const pendingHeartbeat = state.pendingHeartbeat();
    if (pendingHeartbeat) requests.unshift(pendingHeartbeat);
    for (const body of requests) {
      if (body !== pendingHeartbeat) state.setPendingHeartbeat(body);
      let report;
      try {
        report = await request('/agent/workers/heartbeat', body);
      } catch (error) {
        if (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status))
          state.clearPendingHeartbeat();
        throw error;
      }
      for (const instruction of report.instructions || []) {
        const entry = active.get(instruction.dispatch_id);
        if (instruction.action === 'stop' && entry) {
          let result = null;
          let stopError = null;
          try {
            if (entry.agent) result = await teardown(entry, 'stopped');
          } catch (error) {
            stopError = error;
            log('worker stop teardown pending');
          }
          entry.status = 'parked';
          entry.wakePending = false;
          const reason =
            result?.retainedReason ||
            (stopError?.code === 'box_delete_pending'
              ? 'Box kept: deletion pending'
              : stopError
                ? 'Box deletion report pending'
                : 'Stopped by owner');
          if (result?.retainedReason || stopError) {
            entry.retainedReason = reason;
            entry.pendingRetainedReport = true;
          }
          persist(entry);
          try {
            await reportState(entry, 'parked', reason);
            entry.pendingRetainedReport = false;
            persist(entry);
          } catch {
            log('worker stopped state pending');
          }
        } else if (
          instruction.action === 'wake' &&
          entry &&
          !entry.agent &&
          !entry.starting &&
          !entry.pendingEnd
        ) {
          void wake(entry, awakened);
        } else if (instruction.action === 'wake' && !entry) {
          const saved = state.claims().find((claim) => claim.id === instruction.dispatch_id);
          if (saved?.runId && !saved.pendingEnd) state.put({ ...saved, wakePending: true });
        }
      }
      state.clearPendingHeartbeat();
    }
    for (const entry of [...active.values()]) {
      if (!entry.wakePending || awakened.has(entry.id) || entry.agent || entry.starting) continue;
      try {
        const observed = await runState(entry);
        if (terminal.has(observed))
          await end(entry, observed === 'finished' ? 'ended' : 'failed', `Run ${observed}`);
        else void wake(entry, awakened);
      } catch {
        log('worker wake retry pending');
      }
    }
    for (const entry of [...active.values()]) {
      if (entry.pendingBoxReport) {
        try {
          await retryBoxReport(entry);
        } catch {
          log('worker box report pending');
        }
      }
      if (entry.pendingRetainedReport && !entry.starting) {
        try {
          await reportState(entry, 'parked', entry.retainedReason);
          entry.pendingRetainedReport = false;
          persist(entry);
        } catch {
          log('worker retained box reason pending');
        }
      }
      if (entry.pendingEnd) {
        await end(entry, entry.pendingEnd.outcome, entry.pendingEnd.reason).catch(() => {});
        continue;
      }
      if (!entry.runId || entry.starting || awakened.has(entry.id)) continue;
      try {
        const state = await runState(entry);
        if (terminal.has(state))
          await end(entry, state === 'finished' ? 'ended' : 'failed', `Run ${state}`);
        else if (state === 'parked' && entry.agent) {
          try {
            await reportState(entry, 'parked', 'Run parked');
          } catch {
            log('worker parked state pending');
          } finally {
            const result = await teardown(entry, 'parked');
            entry.status = 'parked';
            if (result?.retainedReason) {
              entry.retainedReason = result.retainedReason;
              entry.pendingRetainedReport = true;
              persist(entry);
              await reportState(entry, 'parked', result.retainedReason);
              entry.pendingRetainedReport = false;
            } else entry.retainedReason = null;
            persist(entry);
          }
          log('worker parked');
        } else if (entry.agent) {
          await entry.bridge.call('heartbeat', { run_id: entry.runId });
          if (entry.bridge.sessionId !== entry.mcpSessionId) {
            entry.mcpSessionId = entry.bridge.sessionId;
            persist(entry);
          }
          scheduleMessages(entry);
        }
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
    replay,
    activeCount: () => active.size,
    async waitForTurns() {
      await Promise.allSettled([...starts]);
      await Promise.all(
        [...active.values()].map((entry) => entry.deliveryTask || entry.prompt).filter(Boolean),
      );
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
