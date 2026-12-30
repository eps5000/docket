import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostCapabilityPath } from '../docket.mjs';
import { bridgeServerForAgent } from '../bridge.mjs';
import { RepositoryError } from '../worktree.mjs';
import { allowsKind, readOnlyMode } from '../permissions.mjs';
import { requestedWorker, limitStop } from './ssh.mjs';
import { createMachineReport, createMachines, workerPermission } from './machines.mjs';
import { createWorkerState } from './state.mjs';
import { createBoxLoop } from './box-loop.mjs';
import { BOX_PRESET_HEADER, createPresetReader } from './boxes.mjs';
import { createCredentials, signInMethod } from './credentials.mjs';
import { placement, sshCloneUrl } from './ssh.mjs';
import { earliestReset, nextAgent, turnTokenCounts, usageLimit } from '../fallback.mjs';

const NEVER = new AbortController().signal;
const terminal = new Set(['finished', 'failed', 'interrupted', 'ended']);
const require = createRequire(import.meta.url);
const safeId = /^dp_[A-Za-z0-9_]+$/;
const readOnlyRoles = new Set(['reviewer', 'verifier', 'investigator']);
/** DKT-531: a producer's request, whose run exists before its worker does. */
const requested = (entry) => requestedWorker(entry.dispatch);
/** Whether a worker holds the run: a requested one only once Docket bound it to its session. */
const claimed = (entry) => Boolean(entry.runId && (!requested(entry) || entry.bound));
const clockDefault = { now: () => Date.now() };
const utcClock = (iso) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;
/** DKT-775: how often a kept SSH worktree is checked again. */
const WORKTREE_RECHECK_MS = 10 * 60_000;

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
  /** DKT-451: sign-ins and tokens are read here. Its log has fixed lines only; /end reasons are masked. */
  const credentials = options.credentials || createCredentials({ home: options.home });
  const log = options.log || (() => {});
  /** DKT-447: agents at their usage limit on this runner, until their reset. */
  const limitedAgents = new Map();
  const tokenHeader = () => {
    const saved = credentials.savedProjectsNow();
    const status = credentials.providerKeyStatusNow?.();
    const encoded = status && Buffer.from(JSON.stringify(status)).toString('base64url');
    return {
      ...(saved && { 'x-docket-runner-github-tokens': saved.join(',') }),
      ...(encoded && encoded.length <= 4096 && { 'x-docket-runner-provider-keys': encoded }),
    };
  };
  tokenHeader(); // The first read starts now, so that the first heartbeats can carry it.
  /** DKT-787: providers.json's box presets, masked, for Settings; an older Docket ignores them. */
  const presets = createPresetReader({
    path: options.providersPath || fileURLToPath(new URL('../../providers.json', import.meta.url)),
    mask: credentials.mask,
    log,
  });
  const presetHeader = () => {
    const value = presets.now();
    return value === undefined ? {} : { [BOX_PRESET_HEADER]: value };
  };
  presetHeader();
  /** DKT-757: idle machine checks and their reports, created once request() exists. */
  let machineReport = null;
  /** DKT-701: the installed runner switches cloud boxes on; tests choose. */
  let boxes = null;
  const starts = new Set();
  const backgroundStarts = new Set();
  const docketStartReason =
    "The worker's Docket connection did not start. Check this agent's docket MCP entry and that Docket is running, then retry.";
  const startFailureReason = (error) =>
    (error.docketConnectionFailure
      ? docketStartReason
      : error.startReason ||
        (error instanceof RepositoryError
          ? error.message
          : error.code === 'unavailable'
            ? 'Docket could not record the worker start. Retry when Docket is available.'
            : 'Worker could not start')
    ).slice(0, 300);
  const claiming = new Set();
  const cleaning = new Map();
  /** DKT-775: prepared reports under way, by dispatch, and when kept worktrees are due again. */
  const reporting = new Set();
  let worktreesDue = 0;
  let beating = null;
  let replaying = null;
  let replayed = false;
  let closed = false;

  function persist(entry) {
    if (entry.gone) return;
    state.put({
      id: entry.id,
      dispatch: entry.dispatch,
      lease: entry.lease,
      machine: entry.machine,
      workspace: entry.workspace,
      runId: entry.runId,
      bound: Boolean(entry.bound),
      ended: Boolean(entry.ended),
      mcpSessionId: entry.mcpSessionId || null,
      status: entry.status,
      messageReceipts: entry.messageReceipts || [],
      pendingWakeMessages: entry.pendingWakeMessages || [],
      messageReadPending: Boolean(entry.messageReadPending),
      wakePending: Boolean(entry.wakePending),
      wakePauseRetries: entry.wakePauseRetries || 0,
      wakeRetryAfter: entry.wakeRetryAfter || 0,
      pendingEnd: entry.pendingEnd || null,
      pendingParkReport: entry.pendingParkReport || null,
      parkedReported: Boolean(entry.parkedReported),
      parkReportFinal: Boolean(entry.parkReportFinal),
      wakeFailureReason: entry.wakeFailureReason || null,
      stopRequested: Boolean(entry.stopRequested),
      stopBeforeBind: Boolean(entry.stopBeforeBind),
      stopReason: entry.stopReason || null,
      stopDone: Boolean(entry.stopDone),
      offered: entry.offered,
      box: entry.box,
      primaryAgent: entry.primaryAgent || null,
      usage: entry.usage || null,
      pendingLimits: entry.pendingLimits || [],
      worktree: entry.worktree || null,
    });
  }

  async function capability() {
    const key =
      options.hostCapability ||
      (await readFile(options.capabilityFile || hostCapabilityPath(), 'utf8')).trim();
    if (!key) throw new Error('Worker host capability is unavailable');
    return key;
  }
  async function request(path, body, lease, runsBoxes = boxes?.on(), signal = NEVER, extra = {}) {
    const response = await fetchImpl(root + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: {
        accept: 'application/json',
        'x-docket-host-capability': await capability(),
        'x-docket-runner-can': 'requested-workers',
        ...(runsBoxes ? { 'x-docket-runner-boxes': 'yes' } : {}),
        ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
        // DKT-451: which projects have a GitHub token here; an older Docket ignores it.
        ...(path === '/agent/workers/heartbeat' && tokenHeader()),
        ...(path === '/agent/workers/heartbeat' && presetHeader()),
        ...extra,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.any([AbortSignal.timeout(30_000), signal]),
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
    return (result.messages || []).filter(
      (message) => !entry.recentAcknowledgments?.has(message.id),
    );
  }
  async function acknowledgeMessages(entry, messages) {
    if (messages.length === 0) return;
    const ids = messages.map((message) => message.id).join(',');
    await request(`${path(entry.id, 'messages')}?ack=${ids}`, undefined, entry.lease);
    const delivered = new Set(messages.map((message) => message.id));
    entry.recentAcknowledgments ||= new Map();
    const cutoff = clock.now() - 60_000;
    for (const [id, at] of entry.recentAcknowledgments)
      if (at < cutoff) entry.recentAcknowledgments.delete(id);
    for (const id of delivered) entry.recentAcknowledgments.set(id, clock.now());
    entry.messageReceipts = (entry.messageReceipts || []).filter((id) => !delivered.has(id));
    persist(entry);
  }
  function markMessagesPrompted(entry, messages) {
    const ids = new Set(entry.messageReceipts || []);
    for (const message of messages) ids.add(message.id);
    entry.messageReceipts = [...ids];
    entry.pendingWakeMessages = (entry.pendingWakeMessages || []).filter(
      (message) => !ids.has(message.id),
    );
    entry.wakePending = entry.pendingWakeMessages.length > 0;
    persist(entry);
  }
  function rememberWakeMessages(entry, fetched) {
    if (entry.wakePending || entry.messageReadPending || entry.pendingWakeMessages?.length) {
      const prompted = new Set(entry.messageReceipts || []);
      const pending = new Map(
        (entry.pendingWakeMessages || [])
          .filter((message) => !entry.recentAcknowledgments?.has(message.id))
          .map((message) => [message.id, message]),
      );
      for (const message of fetched)
        if (!prompted.has(message.id) && !entry.recentAcknowledgments?.has(message.id))
          pending.set(message.id, message);
      entry.pendingWakeMessages = [...pending.values()];
      entry.wakePending = pending.size > 0;
      entry.messageReadPending = false;
      persist(entry);
    }
    const messages = new Map(
      (entry.pendingWakeMessages || [])
        .filter((message) => !entry.recentAcknowledgments?.has(message.id))
        .map((message) => [message.id, message]),
    );
    for (const message of fetched)
      if (!entry.recentAcknowledgments?.has(message.id)) messages.set(message.id, message);
    return [...messages.values()];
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
    const agent = entry.agent;
    const sessionId = entry.acpSessionId;
    let limit = null;
    entry.delivering = true;
    try {
      const messages = rememberWakeMessages(entry, await queuedMessages(entry));
      for (const message of messages) {
        if (entry.agent !== agent || !agent.alive() || entry.pendingEnd) break;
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
        entry.prompt = agent
          .prompt({
            sessionId,
            prompt: [{ type: 'text', text: message.body }],
          })
          .then(
            (result) => addTokens(entry, result),
            (error) => {
              failed = true;
              limit = usageLimit(error, clock.now());
              if (!limit) log('worker message delivery pending');
            },
          )
          .finally(() => {
            entry.turnRunning = false;
          });
        await entry.prompt;
        // DKT-447: the next agent gets this message; it is not acknowledged for this one.
        if (limit) {
          giveBack(entry, [message]);
          break;
        }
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
    if (limit) scheduleLimit(entry, agent, limit);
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
  /**
   * A parked worker has no agent whose next delivery would acknowledge what it was already told.
   * In the background: a hanging answer must not hold the shared heartbeat.
   */
  function scheduleAcknowledgment(entry) {
    // Docket takes at most 50 in one call; the next heartbeat sends the rest.
    const ids = (entry.messageReceipts || []).slice(0, 50);
    if (!ids.length || entry.agent || entry.acknowledging) return;
    entry.acknowledging = acknowledgeMessages(
      entry,
      ids.map((id) => ({ id })),
    )
      .catch(() => log('worker message acknowledgment pending'))
      .finally(() => {
        entry.acknowledging = null;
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
  async function reportParked(entry, reason, observedParked = false) {
    if (entry.parkedReported || entry.parkReportFinal) return;
    if (!entry.pendingParkReport) {
      entry.pendingParkReport = {
        idempotency_key: key(),
        state: 'parked',
        reason,
        observed_at: new Date(clock.now()).toISOString(),
      };
      persist(entry);
    }
    if (!observedParked && claimed(entry) && (await runState(entry)) !== 'parked') {
      entry.pendingParkReport = null;
      persist(entry);
      return;
    }
    try {
      await request(path(entry.id, 'state'), entry.pendingParkReport, entry.lease);
      entry.pendingParkReport = null;
      entry.parkedReported = true;
      persist(entry);
    } catch (error) {
      if ([400, 413].includes(error.status)) {
        entry.pendingParkReport = null;
        entry.parkReportFinal = true;
        persist(entry);
      }
      throw error;
    }
  }
  async function reportWakeFailure(entry) {
    if (!entry.wakeFailureReason) return;
    if (entry.pendingParkReport) await reportParked(entry, entry.pendingParkReport.reason, true);
    entry.parkedReported = false;
    entry.parkReportFinal = false;
    await reportParked(entry, entry.wakeFailureReason, true);
    entry.wakeFailureReason = null;
    persist(entry);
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
        await entry.adapter.teardown({
          agent,
          reason,
          machine: entry.machine,
          dispatch: entry.dispatch,
          workspace: entry.workspace,
          cwd: entry.cwd,
        });
      } finally {
        await bridge?.close();
      }
    })();
    try {
      await entry.tearingDown;
    } finally {
      entry.tearingDown = null;
    }
  }
  async function end(entry, outcome, reason) {
    reason = credentials.mask(reason);
    entry.pendingEnd ||= {
      idempotency_key: key(),
      outcome,
      reason,
      observed_at: new Date(clock.now()).toISOString(),
      // DKT-447: shown only; null says the agents reported none.
      usage: usageReport(entry),
    };
    entry.status = 'ending';
    persist(entry);
    if (outcome === 'failed' && entry.runId && !requested(entry) && entry.bridge) {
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
      await teardown(entry, outcome);
    } catch {
      log('worker teardown failed');
    }
    await reportPrepared(entry);
    try {
      await endRequest(entry);
      settle(entry);
      log('worker ended');
    } catch (error) {
      log('worker end pending');
      throw error;
    }
  }
  /**
   * The end is recorded. A requested worker's clean folder goes, outside the shared heartbeat. It is
   * named after the dispatch, so it is found also when the runner stopped while it was made.
   */
  function settle(entry) {
    active.delete(entry.id);
    if (cleaning.has(entry.id)) return;
    if (entry.machine?.kind === 'ssh' && entry.worktree) {
      entry.ended = true;
      persist(entry);
      return void cleanWorktree(entry);
    }
    // Without a machine its claim was never answered, so there is no folder yet.
    if (!requested(entry) || !entry.machine) return state.delete(entry.id);
    entry.ended = true;
    persist(entry);
    const { dispatch, workspace, machine } = entry;
    const task = (async () => machines[machine.kind].cleanup?.({ dispatch, workspace, machine }))()
      .catch(() => 'kept')
      .then((result) => {
        if (!['removed', 'none'].includes(result)) log(`worker folder kept: ${entry.id}`);
        state.delete(entry.id);
      })
      .finally(() => cleaning.delete(entry.id));
    cleaning.set(entry.id, task);
  }
  /** DKT-775: Docket registers an SSH worker's worktree. Sent until answered; a start never waits. */
  async function reportPrepared(entry) {
    const tree = entry.worktree;
    if (tree?.reported !== false || reporting.has(entry.id)) return;
    reporting.add(entry.id);
    try {
      await request('/agent/worktrees/events', {
        idempotency_key: `${runnerId}:${entry.id}:worktree-prepared`,
        dispatch_id: entry.id,
        runner_id: runnerId,
        event: 'prepared',
        lease_token: entry.lease,
      });
      tree.reported = true;
    } catch (error) {
      // An older Docket has no such route: this worktree is never registered, so never removed.
      if (![400, 404].includes(error.status)) return log('worker folder report pending');
      tree.reported = 'unsupported';
    } finally {
      reporting.delete(entry.id);
    }
    persist(entry);
  }
  /**
   * DKT-775: an ended SSH dispatch's worktree goes only once Docket answers that it is registered,
   * and only through the machine's one checked removal. Kept, it stays saved and is checked again.
   */
  function cleanWorktree(entry) {
    if (cleaning.has(entry.id)) return cleaning.get(entry.id);
    const forget = () => {
      log(`worker folder kept: ${entry.id}`);
      state.delete(entry.id);
    };
    const report = (body) =>
      request('/agent/worktrees/events', {
        idempotency_key: key(),
        dispatch_id: entry.id,
        runner_id: runnerId,
        ...body,
      });
    const task = (async () => {
      const tree = entry.worktree;
      if (tree.reported === 'unsupported') return forget();
      let found;
      try {
        const look = { runner_id: runnerId, dispatch_ids: [entry.id] };
        [found] = (await request('/agent/worktrees/lookup', look)).worktrees || [];
      } catch (error) {
        if ([400, 404].includes(error.status)) return forget();
        throw error;
      }
      if (!found?.registered) return forget();
      if (!found.ended) return;
      const outcome = await machines.ssh
        .removeWorktree({
          dispatch: entry.dispatch,
          machine: entry.machine,
          folder: tree.folder,
          repository: tree.repository,
          start: tree.commit,
          token: await credentials.token(entry.dispatch.project_key),
        })
        .catch(() => ({ result: 'kept', reason: 'unreadable' }));
      if (outcome.result === 'unreachable') return log('worker folder check pending');
      if (['removed', 'gone'].includes(outcome.result)) {
        await report({ event: 'removed' });
        return state.delete(entry.id);
      }
      await report({ event: 'kept', reason: outcome.reason });
      entry.worktree = { ...tree, kept: outcome.reason };
      persist(entry);
      log(`worker folder kept: ${entry.id}`);
    })()
      .catch(() => log('worker folder check pending'))
      .finally(() => cleaning.delete(entry.id));
    cleaning.set(entry.id, task);
    return task;
  }
  /** DKT-775: at start (replay) and then every 10 minutes, each kept SSH worktree again. */
  function recheckWorktrees() {
    if (clock.now() < worktreesDue) return;
    worktreesDue = clock.now() + WORKTREE_RECHECK_MS;
    for (const saved of state.claims())
      if (saved.ended && saved.worktree && !active.has(saved.id)) void cleanWorktree(saved);
  }
  async function endRequest(entry) {
    try {
      return await request(path(entry.id, 'end'), entry.pendingEnd, entry.lease);
    } catch (error) {
      if (error.code !== 'conflict') throw error;
      try {
        const claim = await claimDispatch(entry);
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
  const claimDispatch = ({ id, offered, lease }) =>
    request(path(id, 'claim'), {
      runner_id: runnerId,
      idempotency_key: `${runnerId}:${id}`,
      // An older Docket doesn't name the machine, and refuses a field that it doesn't know. Docket
      // can also be rolled back later, so the replay of a claim that is held leaves it out.
      ...(offered && !lease ? { machine_id: offered.id } : {}),
    });
  function observe(entry, session, update) {
    if (session !== entry.acpSessionId) return;
    const cost = update.usage?.cost;
    if (cost?.currency === 'USD' && Number.isFinite(cost.amount) && cost.amount >= 0) {
      // An ACP session reports its running total: the last one counts, per session.
      entry.usage = { ...entry.usage, costs: { ...entry.usage?.costs, [session]: cost.amount } };
      persist(entry);
    }
    if (update.text) {
      entry.lastOutput = (entry.lastOutput + update.text).slice(-8 * 1024);
      entry.lastOutputAt = new Date(clock.now()).toISOString();
    }
  }
  // The steps of a start, the same on every kind of machine. launch() looks for a stop between them.
  const runsReadOnly = (entry) => requested(entry) && readOnlyRoles.has(entry.dispatch.role);
  const workerLabel = ({ dispatch }) => `${dispatch.item_id.toLowerCase()}-${dispatch.role}`;
  function chooseBranch(entry) {
    if (requested(entry)) return;
    entry.branch = entry.workspace.branch_hint?.replace('<owner>', options.workerBranchOwner || '');
    if (!entry.branch) throw new Error('Worker branch is unavailable');
  }
  async function readBrief(entry) {
    const query =
      `?workspace_path=${encodeURIComponent(entry.cwd)}` +
      (entry.branch ? `&branch=${encodeURIComponent(entry.branch)}` : '');
    const { brief } = await request(path(entry.id, 'brief') + query, undefined, entry.lease);
    if (typeof brief !== 'string' || !brief) throw new Error('Docket worker brief is unavailable');
    return brief;
  }
  async function openBridge(entry) {
    try {
      entry.bridge = await entry.adapter.openBridge({
        dispatch: entry.dispatch,
        machine: entry.machine,
        worktree: entry.cwd,
        runHome: options.home,
        ...entry.launch,
      });
    } catch (error) {
      error.docketConnectionFailure = true;
      throw error;
    }
    return entry.bridge;
  }
  async function startWorkerAgent(entry, agentConfig) {
    const { cwd } = entry;
    const readOnly = runsReadOnly(entry);
    // DKT-451: a remote machine gets this launch's sign-in and token first. Never in a heartbeat.
    if (entry.adapter.handOver) {
      const copy = signInMethod(entry.workspace, agentConfig.name) === 'copy_from_this_pc';
      const signIn = copy ? await credentials.signIn(agentConfig) : null;
      const token = await credentials.token(entry.dispatch.project_key);
      if (signIn || token)
        await entry.adapter.handOver({
          dispatch: entry.dispatch,
          machine: entry.machine,
          signIn,
          token,
          ...entry.launch,
        });
    }
    entry.agent = await entry.adapter.start({
      agentConfig,
      cwd,
      machine: entry.machine,
      dispatch: entry.dispatch,
      workspace: entry.workspace,
      onUpdate: (id, update) => observe(entry, id, update),
      permissionPolicy: (params, rootPath, { pathsChecked = false } = {}) =>
        allowsKind(entry.readMode ? 'read' : readOnly ? 'check' : 'full', params) &&
        (pathsChecked || workerPermission(params, rootPath, cwd)),
      ...entry.launch,
    });
    return entry.agent;
  }
  async function openAgentSession(entry, agentConfig, agent, bridge) {
    const created = await agent.newSession({
      cwd: entry.cwd,
      mcpServers: [
        agentConfig.config_env_json
          ? bridgeServerForAgent(agentConfig, bridge.mcpServer)
          : bridge.mcpServer,
      ],
    });
    entry.acpSessionId = created.sessionId;
    entry.readMode = runsReadOnly(entry) ? readOnlyMode(created.modes) : null;
    if (entry.readMode) await agent.setMode(created.sessionId, entry.readMode);
  }
  async function bridgeReady(bridge) {
    try {
      await bridge.ready?.();
    } catch (error) {
      error.docketConnectionFailure = true;
      throw error;
    }
  }
  async function claimRun(entry, bridge, brief) {
    const claim = await bridge
      .call('claim_lead', {
        id: entry.dispatch.item_id,
        agent_label: workerLabel(entry),
        branch: entry.branch,
        workspace: { path: entry.cwd, branch: entry.branch, base_ref: entry.workspace.base_ref },
        orchestrator: { name: 'docket', dispatch_id: entry.id, session_id: bridge.sessionId },
        brief,
      })
      .catch((error) => {
        // DKT-791: Docket's refusal says why and what to do; the owner reads it, not "could not start".
        if (error?.refusal?.message)
          error.startReason = `Docket refused the claim: ${error.refusal.message}`;
        throw error;
      });
    entry.runId = claim?.run_id;
    if (!entry.runId) throw new Error('Docket worker claim did not return a run');
    persist(entry);
  }
  /** What binds a requested worker's run to its session. */
  async function createBind(entry, bridge) {
    const { item_id } = entry.dispatch;
    const agent_label = workerLabel(entry);
    try {
      const owner = { run_id: entry.runId, agent_label, item_id };
      const { digest } = await bridge.call('create_run_credential', owner);
      return { agent_label, workspace: { path: entry.cwd }, resume_token_digest: digest };
    } catch (error) {
      error.startReason =
        "The worker's Docket connection could not save its way back to its run. Reinstall the runner, then ask for the worker again.";
      throw error;
    }
  }
  async function recordSession(entry, bridge, bind) {
    entry.mcpSessionId = bridge.sessionId;
    persist(entry);
    const openSession = () => request(path(entry.id, 'session'), session, entry.lease);
    const session = {
      idempotency_key: key(),
      agent: entry.dispatch.agent,
      model: entry.dispatch.model ?? null,
      acp_session_id: entry.acpSessionId,
      mcp_session_id: bridge.sessionId ?? null,
      run_id: entry.runId,
      ...bind,
    };
    // A lost answer of the bind is asked for again: the same key gets the same answer.
    await openSession().catch((error) => {
      if (!bind || error.status) throw error;
      return openSession();
    });
    entry.bound = requested(entry);
    persist(entry);
  }
  async function reportWorking(entry) {
    entry.pendingParkReport = null;
    entry.parkedReported = false;
    entry.parkReportFinal = false;
    entry.wakeFailureReason = null;
    persist(entry);
    try {
      await reportState(entry, 'working', 'Agent started');
    } catch (error) {
      error.startReason =
        'Docket could not record the worker start. Retry when Docket is available.';
      throw error;
    }
  }
  /** Returns when the prompt is on its way; the turn goes on in entry.prompt. */
  async function sendFirstPrompt(entry, agent, brief, resuming) {
    let messageReadFailed = false;
    const fetched = resuming
      ? await queuedMessages(entry).catch(() => {
          log('worker message read pending');
          messageReadFailed = true;
          return [];
        })
      : [];
    if (messageReadFailed) {
      entry.messageReadPending = true;
      entry.wakePending = Boolean(entry.pendingWakeMessages?.length);
      persist(entry);
    }
    const pending = messageReadFailed
      ? entry.pendingWakeMessages || []
      : rememberWakeMessages(entry, fetched);
    const newMessages = pending.filter(
      (message) =>
        !(entry.messageReceipts || []).includes(message.id) &&
        !entry.recentAcknowledgments?.has(message.id),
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
    let limit = null;
    entry.prompt = agent
      .prompt({ sessionId: entry.acpSessionId, prompt: [{ type: 'text', text: nextPrompt }] })
      .then(
        (result) => addTokens(entry, result),
        (error) => {
          limit = usageLimit(error, clock.now());
          if (!limit) log('worker turn failed');
        },
      )
      // DKT-447: what a limited agent was told goes to the next one, unacknowledged.
      .then(() => (limit ? giveBack(entry, newMessages) : acknowledgeMessages(entry, pending)))
      .catch(() => log('worker message acknowledgment pending'))
      .finally(() => {
        entry.turnRunning = false;
        if (limit) scheduleLimit(entry, agent, limit);
      });
  }
  function addTokens(entry, result) {
    const counts = turnTokenCounts(result);
    if (!counts) return;
    const usage = { ...entry.usage };
    for (const [name, value] of Object.entries(counts)) usage[name] = (usage[name] || 0) + value;
    entry.usage = usage;
    persist(entry);
  }
  /** DKT-447: what the end report says the agents reported; null when they reported nothing. */
  function usageReport(entry) {
    const { input_tokens, output_tokens, costs } = entry.usage || {};
    const amounts = Object.values(costs || {});
    const report = {
      ...(input_tokens !== undefined && { input_tokens }),
      ...(output_tokens !== undefined && { output_tokens }),
      ...(amounts.length && { cost_usd: amounts.reduce((sum, amount) => sum + amount, 0) }),
    };
    return Object.keys(report).length ? report : null;
  }
  function giveBack(entry, messages) {
    const ids = new Set(messages.map((message) => message.id));
    entry.messageReceipts = (entry.messageReceipts || []).filter((id) => !ids.has(id));
    persist(entry);
  }
  /**
   * DKT-447: an agent at its usage limit. Docket learns the fact; the worker goes on with the next
   * agent of the role's order on the same run, or parks the run until the earliest reset. A box
   * worker only parks: its box loop then parks the box (DKT-700); switching there is DKT-781.
   */
  function scheduleLimit(entry, agent, reset) {
    const task = onLimit(entry, agent, reset).catch(() => log('worker usage limit pending'));
    starts.add(task);
    backgroundStarts.add(task);
    task.finally(() => {
      starts.delete(task);
      backgroundStarts.delete(task);
    });
  }
  async function onLimit(entry, agent, reset) {
    if (entry.agent !== agent || entry.pendingEnd || entry.stopRequested || entry.stopping) return;
    if (closed) return;
    const limited = entry.dispatch.agent;
    limitedAgents.set(limited, reset);
    entry.pendingLimits = [
      ...(entry.pendingLimits || []),
      {
        idempotency_key: key(),
        agent: limited,
        reset_at: reset,
        observed_at: new Date(clock.now()).toISOString(),
      },
    ];
    persist(entry);
    void sendLimits(entry);
    const box = Boolean(entry.box);
    const order = box ? [limited] : await agentOrder(entry);
    const next = order.length
      ? nextAgent(order[0], order.slice(1), limitedAgents, clock.now())
      : null;
    if (entry.agent !== agent || entry.pendingEnd || entry.stopRequested || closed) return;
    if (!box) entry.starting = entry.limiting = true; // The heartbeat leaves it alone meanwhile.
    try {
      if (next) {
        await teardown(entry, 'usage limit');
        entry.dispatch = { ...entry.dispatch, agent: next };
        persist(entry);
        log('worker switched agent');
      } else await parkForReset(entry, order, box);
    } finally {
      if (!box) entry.starting = entry.limiting = false;
    }
    // The same steps as a wake: a new session of the next agent on the same run, no claim.
    if (next) await wake(entry, new Set());
  }
  /** The project's order for this worker: its first agent, then the fallback, as configured here. */
  async function agentOrder(entry) {
    let settings = null;
    try {
      const path = `/agent/chats/projects/${encodeURIComponent(entry.dispatch.project_key)}/settings`;
      ({ settings } = await request(path));
    } catch {
      log('worker agent order unavailable'); // Unknown: it waits for the reset, it doesn't guess.
    }
    const fallback =
      settings && settings.on_usage_limit !== 'wait' && Array.isArray(settings.fallback)
        ? settings.fallback
        : [];
    entry.primaryAgent ||= entry.dispatch.agent;
    return [...new Set([entry.primaryAgent, entry.dispatch.agent, ...fallback])].filter((name) =>
      agents.has(name),
    );
  }
  async function parkForReset(entry, order, box) {
    const now = clock.now();
    const earliest = earliestReset(limitedAgents, order, now) || {
      agent: entry.dispatch.agent,
      reset_at: limitedAgents.get(entry.dispatch.agent),
    };
    const reason = `Usage limit: no working agent until ${utcClock(earliest.reset_at)}`;
    try {
      await entry.bridge.call('park_run', {
        run_id: entry.runId,
        reason,
        waiting_on: { until: earliest.reset_at },
      });
    } catch {
      log('worker usage-limit park failed');
      return;
    }
    if (box) return;
    // It wakes on the agent that is free first.
    entry.dispatch = { ...entry.dispatch, agent: earliest.agent };
    persist(entry);
    try {
      await reportParked(entry, reason, true);
    } catch {
      log('worker parked state pending');
    }
    await teardown(entry, 'parked');
    entry.status = 'parked';
    persist(entry);
    log('worker parked');
  }
  /** Sent until Docket answers; a refusal (an older Docket has no such route) drops the report. */
  async function sendLimits(entry) {
    if (entry.sendingLimits) return;
    entry.sendingLimits = true;
    try {
      for (const body of [...(entry.pendingLimits || [])]) {
        try {
          await request(path(entry.id, 'limit'), body, entry.lease);
        } catch (error) {
          if (!(error.status >= 400 && error.status < 500)) break;
        }
        entry.pendingLimits = entry.pendingLimits.filter((one) => one !== body);
        persist(entry);
      }
    } finally {
      entry.sendingLimits = false;
    }
  }
  /**
   * DKT-687: the owner's stop. It runs beside the heartbeat, so no other worker waits for it. A
   * start in progress stops at its next step; a working agent is taken down now.
   */
  function stop(entry, reason) {
    entry.stopReason = reason;
    if (entry.starting) {
      if (entry.stopRequested) return;
      entry.stopRequested = true;
      // A requested worker that Docket hadn't bound yet holds no run: its stop ends it.
      entry.stopBeforeBind = requested(entry) && !entry.bound;
      persist(entry);
      return;
    }
    // Docket says it again at each heartbeat until a wake lifts it: one stop is enough.
    if (entry.stopping || entry.stopDone) return;
    entry.stopping = stopped(entry)
      .catch(() => log('worker stop pending'))
      .finally(() => {
        entry.stopping = null;
      });
  }
  /** Nothing of the worker runs any more. A claimed run stays parked: Docket parked it. */
  async function stopped(entry) {
    const reason = entry.stopReason;
    entry.stopRequested = false;
    if (limitStop(entry.dispatch, reason) || !claimed(entry) || entry.stopBeforeBind)
      return end(entry, 'interrupted', reason);
    // Before the teardown yields: a wake or message read pending from before the stop is over.
    entry.stopDone = true;
    entry.status = 'parked';
    entry.wakePending = false;
    entry.messageReadPending = false;
    entry.pendingWakeMessages = [];
    // The park before a wake was reported; this one says why it is parked now.
    entry.parkedReported = false;
    entry.parkReportFinal = false;
    entry.pendingParkReport = null;
    persist(entry);
    await teardown(entry, 'stopped');
    await reportParked(entry, reason, true);
  }
  async function launch(entry) {
    const resuming = claimed(entry) && Boolean(entry.mcpSessionId);
    const binding = requested(entry) && !entry.bound;
    const cancelStoppedStart = async () => {
      if (entry.stopRequested) {
        await stopped(entry);
        return true;
      }
      if (closed) {
        await teardown(entry, 'closing');
        return true;
      }
      return false;
    };
    entry.starting = true;
    entry.status = 'starting';
    persist(entry);
    const agentConfig = agents.get(entry.dispatch.agent);
    if (!agentConfig) throw new Error('Selected worker agent is not configured');
    entry.adapter = entry.machine.kind === 'box' ? null : machines[entry.machine.kind];
    if (!entry.adapter) throw new Error('Selected worker machine is unavailable');
    // DKT-775: registered before the clone starts, so a clone that fails half way has a row too.
    if (entry.machine.kind === 'ssh' && !entry.worktree) {
      let folder = null;
      try {
        const { workDir, path } = placement(entry.machine);
        folder = path.join(workDir, entry.dispatch.id);
      } catch {
        /* A machine without a safe work folder: prepare refuses it and makes no folder. */
      }
      if (folder) {
        const commit = requested(entry) ? entry.workspace.commit : undefined;
        entry.worktree = {
          folder,
          repository: sshCloneUrl(entry.workspace.repository),
          ...(commit && { commit }),
          reported: false,
        };
        persist(entry);
      }
    }
    await reportPrepared(entry);
    entry.cwd = await entry.adapter.prepare({
      dispatch: entry.dispatch,
      workspace: entry.workspace,
      machine: entry.machine,
      token: await credentials.token(entry.dispatch.project_key),
    });
    if (await cancelStoppedStart()) return;
    chooseBranch(entry);
    // The bind stores a requested worker's brief, so its prompt is read back after that.
    let brief = binding ? null : await readBrief(entry);
    if (await cancelStoppedStart()) return;
    const bridge = await openBridge(entry);
    if (await cancelStoppedStart()) return;
    const agent = await startWorkerAgent(entry, agentConfig);
    if (await cancelStoppedStart()) return;
    await openAgentSession(entry, agentConfig, agent, bridge);
    if (await cancelStoppedStart()) return;
    await bridgeReady(bridge);
    if (await cancelStoppedStart()) return;
    if (resuming) {
      const resumed = await bridge.call('heartbeat', { run_id: entry.runId });
      if (await cancelStoppedStart()) return;
      if (resumed?.run_state === 'parked') {
        const error = new Error('Worker run remains parked');
        error.code = 'run_parked';
        throw error;
      }
      entry.wakePauseRetries = 0;
      entry.wakeRetryAfter = 0;
    }
    if (!entry.runId) {
      await claimRun(entry, bridge, brief);
      if (await cancelStoppedStart()) return;
    }
    let bind = null;
    if (binding) {
      bind = await createBind(entry, bridge);
      if (await cancelStoppedStart()) return;
    }
    await recordSession(entry, bridge, bind);
    if (await cancelStoppedStart()) return;
    brief ??= await readBrief(entry);
    await reportWorking(entry);
    if (await cancelStoppedStart()) return;
    await sendFirstPrompt(entry, agent, brief, resuming);
    log('worker started');
    entry.starting = false;
    entry.status = 'working';
    persist(entry);
  }
  async function dispatchOnce() {
    if (closed) return false;
    await replay();
    // DKT-700 (gap 9): box dispatches whose record can't be used; an older Docket ignores this.
    const skips = boxes?.skips() || [];
    const skip = skips.length ? { 'x-docket-runner-skip': skips.join(',') } : {};
    const wait = (can) =>
      request('/agent/dispatches/wait', undefined, undefined, can, undefined, skip);
    let { dispatch, machine } = await wait();
    if (dispatch && machine?.kind === 'box') {
      if (await boxes?.take(dispatch, machine)) return true;
      // This one waits. The others don't: what would Docket offer a runner without boxes?
      ({ dispatch, machine } = await wait(false));
    }
    if (
      !dispatch ||
      machine?.kind === 'box' ||
      active.has(dispatch.id) ||
      claiming.has(dispatch.id) ||
      state.claims().some((claim) => claim.id === dispatch.id)
    )
      return false;
    if (!safeId.test(dispatch.id)) throw new Error('Docket returned an invalid dispatch ID');
    claiming.add(dispatch.id);
    const runId = dispatch.run_id || null;
    state.put({ id: dispatch.id, dispatch, status: 'claiming', runId, offered: machine });
    let claim;
    try {
      claim = await claimDispatch({ id: dispatch.id, offered: machine });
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
      offered: machine,
      runId: claim.dispatch?.run_id || runId,
      primaryAgent: (claim.dispatch || dispatch).agent,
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
      pendingWakeMessages: [],
      messageReadPending: false,
    };
    persist(entry);
    active.set(entry.id, entry);
    claiming.delete(dispatch.id);
    const starting = launch(entry);
    starts.add(starting);
    try {
      await starting;
    } catch (error) {
      try {
        await end(entry, 'failed', startFailureReason(error));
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
        if (active.has(saved.id) || saved.box) continue;
        if (claiming.has(saved.id)) {
          complete = false;
          continue;
        }
        try {
          if (saved.ended || saved.pendingEnd) {
            if (!saved.ended) await endRequest(saved);
            settle(saved);
            continue;
          }
          let claim;
          try {
            claim = await claimDispatch(saved);
          } catch (error) {
            if (error.code !== 'conflict') throw error;
            settle(saved);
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
          };
          if (!entry.lease || !entry.adapter) throw new Error('Worker claim replay is incomplete');
          let observed = null;
          if (entry.status !== 'claiming' && claimed(entry) && !entry.pendingEnd) {
            observed = await runState(entry);
            if (observed === 'parked') entry.status = 'parked';
          }
          // A heartbeat may have saved a wake while this claim was in flight.
          const latest = state.claims().find((claim) => claim.id === entry.id);
          entry.wakePending = latest?.wakePending ?? entry.wakePending;
          entry.messageReadPending = latest?.messageReadPending ?? entry.messageReadPending;
          entry.pendingWakeMessages = latest?.pendingWakeMessages ?? entry.pendingWakeMessages;
          active.set(entry.id, entry);
          persist(entry);
          if (entry.status === 'claiming') {
            const starting = launch(entry);
            const settled = starting
              .catch((error) => end(entry, 'failed', startFailureReason(error)).catch(() => {}))
              .finally(() => {
                entry.starting = false;
                starts.delete(settled);
                backgroundStarts.delete(settled);
              });
            starts.add(settled);
            backgroundStarts.add(settled);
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
      replayed =
        complete &&
        state.claims().every((claim) => active.has(claim.id) || claim.ended || claim.box);
    })().finally(() => {
      replaying = null;
    });
    return replaying;
  }
  async function readRun(entry, fields = ['runs']) {
    const { item } = (await callMcp('get_item', { id: entry.dispatch.item_id, fields })) || {};
    const run = item?.runs?.find((value) =>
      entry.runId
        ? (value.run_id || value.id) === entry.runId
        : value.orchestrator?.dispatch_id === entry.id,
    );
    const now = run?.run_state || run?.state || null;
    return { status: item?.status, state: now, over: terminal.has(now) };
  }
  const runState = async (entry) => (entry.runId ? (await readRun(entry)).state : null);
  async function wake(entry, awakened) {
    if (entry.agent || entry.starting || entry.pendingEnd) return;
    // Docket's wake lifts the owner's stop: a later stop is carried out again.
    entry.stopDone = false;
    entry.wakePending = true;
    persist(entry);
    entry.starting = true;
    awakened.add(entry.id);
    try {
      if (entry.tearingDown) await entry.tearingDown;
      if (!closed && !(await waitsForReset(entry))) await launch(entry);
    } catch (error) {
      await teardown(entry, 'wake retry').catch(() => {});
      entry.status = 'parked';
      entry.wakePending = true;
      if (error.code !== 'run_parked') entry.wakeFailureReason = startFailureReason(error);
      if (error.code === 'run_parked') {
        entry.wakePauseRetries = (entry.wakePauseRetries || 0) + 1;
        entry.wakeRetryAfter =
          clock.now() + Math.min(60_000 * 2 ** (entry.wakePauseRetries - 1), 15 * 60_000);
      }
      persist(entry);
      if (error.code === 'run_parked')
        await reportParked(entry, 'Wake retry pending', true).catch(() => {});
      else await reportWakeFailure(entry).catch(() => {});
      log('worker wake failed');
    } finally {
      entry.starting = false;
    }
  }
  /**
   * DKT-447: a wake whose agent is at its usage limit (as any worker of this runner found) goes on
   * with the next free agent of the order; with none free it starts nothing, says why, and waits
   * for the earliest reset.
   */
  async function waitsForReset(entry) {
    const reset = limitedAgents.get(entry.dispatch.agent);
    if (!reset || Date.parse(reset) <= clock.now()) return false;
    const order = await agentOrder(entry);
    const now = clock.now();
    const next = order.length ? nextAgent(order[0], order.slice(1), limitedAgents, now) : null;
    const earliest = next ? null : earliestReset(limitedAgents, order, now);
    entry.dispatch = { ...entry.dispatch, agent: next || earliest?.agent || entry.dispatch.agent };
    if (next) {
      persist(entry);
      log('worker switched agent');
      return false;
    }
    const until = earliest?.reset_at || reset;
    entry.wakeRetryAfter = Date.parse(until);
    // The row says why it waits now, not what parked it before (such as the owner's stop).
    entry.parkedReported = false;
    entry.parkReportFinal = false;
    entry.pendingParkReport = null;
    persist(entry);
    log('worker wake waits for the usage limit');
    await reportParked(entry, `Usage limit: no working agent until ${utcClock(until)}`, true).catch(
      () => log('worker parked state pending'),
    );
    return true;
  }
  function scheduleWake(entry, awakened) {
    const task = wake(entry, awakened);
    starts.add(task);
    backgroundStarts.add(task);
    task
      .catch(() => log('worker wake pending'))
      .finally(() => {
        starts.delete(task);
        backgroundStarts.delete(task);
      });
  }
  async function heartbeatInner() {
    if (closed) return;
    boxes?.beat();
    await replay();
    await machineReport.refresh();
    recheckWorktrees();
    for (const entry of active.values()) {
      if (entry.pendingEnd) continue;
      void reportPrepared(entry);
      scheduleAcknowledgment(entry);
      if (entry.pendingLimits?.length) void sendLimits(entry);
      if (entry.pendingParkReport && !entry.starting)
        await reportParked(entry, entry.pendingParkReport.reason).catch(() =>
          log('worker parked state pending'),
        );
      if (entry.wakeFailureReason && !entry.starting)
        await reportWakeFailure(entry).catch(() => log('worker wake failure pending'));
      if (
        entry.status === 'parked' &&
        !entry.pendingParkReport &&
        !entry.wakeFailureReason &&
        !entry.parkedReported &&
        !entry.parkReportFinal &&
        claimed(entry)
      ) {
        try {
          if ((await runState(entry)) === 'parked') await reportParked(entry, 'Run parked', true);
        } catch {
          log('worker parked state pending');
        }
      }
    }
    const workers = [...active.values()].map((entry) => ({
      dispatch_id: entry.id,
      lease_token: entry.lease,
      process_state: entry.agent?.alive() || entry.starting ? 'alive' : 'exited',
      turn_state: entry.agent ? (entry.turnRunning ? 'running' : 'idle') : 'parked',
      // DKT-451: the agent may print what it was handed; Docket gets it masked.
      ...(entry.lastOutput
        ? { last_output: credentials.mask(entry.lastOutput), last_output_at: entry.lastOutputAt }
        : {}),
    }));
    workers.push(...(boxes?.workers() || []));
    // DKT-757: This PC's memory rides on its worker's report too, once Docket lists machines.
    const machinesSeen = new Map(
      [...[...active.values()].map((entry) => entry.machine), ...(boxes?.machines() || [])].map(
        ({ id, kind }) => [
          id,
          {
            id,
            state: 'ready',
            facts: {
              version: 'DKT-444',
              ...(kind === 'local' &&
                machineReport.known() && { free_memory_mb: machineReport.freeMemory() }),
            },
          },
        ],
      ),
    );
    for (const report of machineReport.reports(new Set(machinesSeen.keys())))
      machinesSeen.set(report.id, report);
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
        if ([400, 413].includes(error.status)) state.clearPendingHeartbeat();
        throw error;
      }
      // DKT-700: a box's stop comes before what the answer says of it, so that a pause that ends
      // in the same answer starts nothing.
      const stopped = new Set();
      for (const instruction of report.instructions || [])
        if (instruction.action === 'stop' && (await boxes?.instructed(instruction)))
          stopped.add(instruction);
      if (boxes)
        for (const worker of body.workers) {
          const heard = report.workers?.find((one) => one.dispatch_id === worker.dispatch_id);
          if (heard) boxes.heard(worker, heard);
        }
      for (const instruction of report.instructions || []) {
        if (stopped.has(instruction) || (await boxes?.instructed(instruction))) continue;
        const entry = active.get(instruction.dispatch_id);
        if (instruction.action === 'stop' && entry) {
          stop(entry, instruction.reason);
        } else if (
          instruction.action === 'wake' &&
          entry &&
          !entry.agent &&
          !entry.starting &&
          !entry.pendingEnd
        ) {
          scheduleWake(entry, awakened);
        } else if (instruction.action === 'wake' && entry?.limiting && !entry.pendingEnd) {
          // DKT-447: Docket sends each wake once; one that comes while a limit parks the worker
          // is kept, and the heartbeat after the park wakes it (on a free agent, or at the reset).
          entry.wakePending = true;
          persist(entry);
        } else if (instruction.action === 'wake' && !entry) {
          const saved = state.claims().find((claim) => claim.id === instruction.dispatch_id);
          if (saved?.runId && !saved.pendingEnd) state.put({ ...saved, wakePending: true });
        }
      }
      state.clearPendingHeartbeat();
    }
    for (const entry of [...active.values()]) {
      if (awakened.has(entry.id) || entry.agent || entry.starting) continue;
      if (entry.messageReadPending && !entry.wakePending) {
        try {
          const messages = (await queuedMessages(entry)).filter(
            (message) => message.from !== 'docket',
          );
          rememberWakeMessages(entry, messages);
        } catch {
          log('worker message read pending');
          continue;
        }
      }
      if (!entry.wakePending) continue;
      if (clock.now() < (entry.wakeRetryAfter || 0)) continue;
      try {
        const observed = await runState(entry);
        if (terminal.has(observed))
          await end(entry, observed === 'finished' ? 'ended' : 'failed', `Run ${observed}`);
        else scheduleWake(entry, awakened);
      } catch {
        log('worker wake retry pending');
      }
    }
    for (const entry of [...active.values()]) {
      if (entry.pendingEnd) {
        await end(entry, entry.pendingEnd.outcome, entry.pendingEnd.reason).catch(() => {});
        continue;
      }
      if (!claimed(entry) || entry.starting || awakened.has(entry.id)) continue;
      try {
        const state = await runState(entry);
        if (terminal.has(state))
          await end(entry, state === 'finished' ? 'ended' : 'failed', `Run ${state}`);
        else if (state === 'parked' && entry.agent) {
          try {
            await reportParked(entry, 'Run parked', true);
          } catch {
            log('worker parked state pending');
          } finally {
            await teardown(entry, 'parked');
            entry.status = 'parked';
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
  machineReport = createMachineReport({
    // Tests that count every provider call switch the idle checks off, as they do the sweep.
    enabled: options.machineChecks !== false,
    request: (path) => request(path),
    ssh: machines.ssh,
    agents,
    boxCommands: options.boxCommands,
    readProviderKey: credentials.readProviderKey,
    freemem: options.freemem,
    clock,
    log,
    mask: (text) => credentials.mask(text),
  });
  if (options.boxes)
    boxes = createBoxLoop({
      options,
      adapter: machines.box,
      clock,
      state,
      host: {
        log,
        agents,
        runnerId,
        request,
        path,
        persist,
        startFailureReason,
        scheduleMessages,
        usageReport,
        credentials,
        readRun: (entry) => readRun(entry, ['status', 'runs']),
        createClient: (client) => require(resolve(options.bridgePath))(client),
        steps: {
          chooseBranch,
          readBrief,
          openBridge,
          startWorkerAgent,
          openAgentSession,
          bridgeReady,
          claimRun,
          createBind,
          recordSession,
          sendFirstPrompt,
        },
      },
    });
  return {
    dispatchOnce,
    heartbeat,
    replay,
    waitForBoxes: async () => boxes?.idle(),
    waitForMachineChecks: () => machineReport.idle(),
    boxRecords: () => boxes?.boxRecords() || [],
    activeCount: () => active.size + (boxes?.count() || 0),
    waitForStarts: () => Promise.allSettled([...backgroundStarts]),
    async waitForTurns() {
      await Promise.allSettled([...backgroundStarts]);
      await Promise.all(
        [...active.values()].map((entry) => entry.deliveryTask || entry.prompt).filter(Boolean),
      );
    },
    async close() {
      closed = true;
      machineReport.close();
      await boxes?.close();
      await Promise.allSettled([...starts]);
      if (beating) await beating.catch(() => {});
      for (const entry of active.values()) await teardown(entry, 'closing');
      await Promise.allSettled(cleaning.values());
      await mcp.close?.();
    },
  };
}
