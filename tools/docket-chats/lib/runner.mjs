import { createDocket, DocketError } from './docket.mjs';
import { createWorktree } from './worktree.mjs';
import { startAgent } from './acp-client.mjs';
import { checkAgents } from './agent-checks.mjs';
import { allowsPermission, readOnlyMode } from './permissions.mjs';
import { createBridge } from './bridge.mjs';
import { earliestReset, nextAgent, usageLimit } from './fallback.mjs';
import { validateAgentCommand } from './config.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IDLE_MS = 15 * 60_000;
const HEARTBEAT_MS = 10 * 60_000;
const REFRESH_MS = 24 * 60 * 60_000;
const MAX_OWNER_PROMPT_BYTES = 64 * 1024;
const LOAD_REPLAY_QUIET_MS = 100;
const MANUAL_SWITCH_LINE =
  'Agent could not complete the turn. Manual switch to another agent is available.\n';
const defaultClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
const advisorBrief =
  "You are this project's Docket advisor. Read the current Docket records before answering. Record work and decisions through Docket tools.";

function turnTokenCounts(result) {
  const reported = result?._meta?.usage ?? result?.usage;
  if (!reported || typeof reported !== 'object') return null;
  const input = reported.input_tokens ?? reported.inputTokens;
  const output = reported.output_tokens ?? reported.outputTokens;
  const counts = {};
  if (Number.isSafeInteger(input) && input >= 0) counts.input_tokens = input;
  if (Number.isSafeInteger(output) && output >= 0) counts.output_tokens = output;
  return Object.keys(counts).length ? counts : null;
}

function ownerPrompt(messages) {
  if (!Array.isArray(messages)) return '';
  let remaining = MAX_OWNER_PROMPT_BYTES;
  const kept = [];
  for (const message of messages.slice().reverse()) {
    if (remaining === 0) break;
    if (typeof message?.body !== 'string') continue;
    let body = '';
    for (const char of message.body) {
      const size = Buffer.byteLength(char, 'utf8');
      if (size > remaining) break;
      body += char;
      remaining -= size;
    }
    kept.push(body);
  }
  const omitted =
    messages.length > kept.length ||
    kept.some((body, index) => body !== messages[messages.length - 1 - index]?.body);
  return `${omitted ? '[Earlier owner message text truncated to 64 KiB]\n' : ''}${kept.reverse().join('\n\n')}`;
}

export function createRunner(options) {
  const clock = options.clock || defaultClock;
  const docket = options.docket || createDocket(options);
  const worktree = options.worktree || createWorktree(options);
  const agents = new Map(options.agents.map((agent) => [agent.name, { ...agent }]));
  let customAgents = new Map();
  const bridgeFactory = options.bridge || createBridge(options);
  const active = new Map();
  const hosted = new Map();
  const busyChats = new Set();
  const running = new Set();
  const limitedAgents = new Map();
  let checkedAgents = null;
  let checkedAt = -Infinity;
  let checkingAgents = null;
  const log = options.log || (() => {});
  const stateFile = options.home && join(options.home, 'state.json');
  let sessionState = {};
  if (stateFile) {
    try {
      sessionState = JSON.parse(readFileSync(stateFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const saveState = () => {
    if (!stateFile) return;
    mkdirSync(options.home, { recursive: true, mode: 0o700 });
    writeFileSync(stateFile, JSON.stringify(sessionState), { mode: 0o600 });
  };

  async function retry(operation) {
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof DocketError) || !['unreachable', 'unavailable'].includes(error.code))
          throw error;
        await clock.sleep(1000);
      }
    }
  }
  async function closeEntry(chatId, entry) {
    active.delete(chatId);
    await entry.agent.close();
    await entry.bridge?.close();
  }
  async function closeIdle() {
    for (const [chatId, entry] of active) {
      if (!busyChats.has(chatId) && clock.now() - entry.lastUsed >= IDLE_MS)
        await closeEntry(chatId, entry);
    }
  }
  async function heartbeatHostedRuns() {
    for (const entry of hosted.values()) {
      if (clock.now() - entry.lastBeat >= HEARTBEAT_MS) {
        if (!(entry.managedByProxy && active.has(entry.chatId))) await entry.heartbeat();
        entry.lastBeat = clock.now();
      }
    }
  }
  async function heartbeatRunner() {
    if (!checkedAgents || clock.now() - checkedAt >= 5 * 60_000) {
      checkingAgents ||= checkAgents(
        [...agents.values(), ...customAgents.values()],
        options.repository || process.cwd(),
      );
      try {
        checkedAgents = await checkingAgents;
        checkedAt = clock.now();
      } finally {
        checkingAgents = null;
      }
    }
    const result = await docket.heartbeat({
      version: 'DKT-433',
      agents: checkedAgents,
    });
    if (Array.isArray(result?.project_agents)) {
      const next = new Map();
      for (const project of result.project_agents) {
        for (const agent of project.agents || []) {
          try {
            validateAgentCommand(agent);
            next.set(`${project.project_key}:${agent.name}`, {
              ...agent,
              project_key: project.project_key,
            });
          } catch {
            /* Reject untrusted host settings too. */
          }
        }
      }
      if (JSON.stringify([...next]) !== JSON.stringify([...customAgents])) {
        customAgents = next;
        checkedAt = -Infinity;
        return heartbeatRunner();
      }
    }
    return result;
  }
  async function claimNext() {
    await closeIdle();
    await heartbeatHostedRuns();
    const available = await docket.wait();
    const queued = available.turn;
    if (!queued || busyChats.has(queued.chat_id)) return null;
    const claimed = await retry(() => docket.claim(queued.id));
    return { ...queued, ...claimed, access: claimed.access === 'full' ? 'full' : 'read' };
  }
  async function processTurn(turn) {
    let sequence = turn.output_sequence || 0;
    let pending = [];
    let lastPost = -Infinity;
    let outputChain = Promise.resolve();
    let outputFailure = null;
    let usage = null;
    let sessionId = null;
    function enqueue(value) {
      if (outputFailure) return;
      if (value.usage) usage = value.usage;
      if (value.text) pending.push(value);
      if (pending.length)
        outputChain = outputChain.then(flush).catch((error) => {
          outputFailure = error;
          pending = [];
        });
    }
    async function flush() {
      if (!pending.length) return;
      const batch = pending.splice(0);
      const segments = [];
      for (const part of batch) {
        const kind = part.kind === 'line' ? 'line' : 'text';
        const last = segments.at(-1);
        if (last?.kind === kind) last.text += part.text;
        else segments.push({ kind, text: part.text });
      }
      const chunks = [];
      for (const segment of segments) {
        let chunk = '';
        let bytes = 0;
        for (const char of segment.text) {
          const size = Buffer.byteLength(char, 'utf8');
          if (bytes + size > 32 * 1024) {
            chunks.push({ kind: segment.kind, text: chunk });
            chunk = '';
            bytes = 0;
          }
          chunk += char;
          bytes += size;
        }
        if (chunk) chunks.push({ kind: segment.kind, text: chunk });
      }
      for (const part of chunks) {
        const elapsed = clock.now() - lastPost;
        if (elapsed < 500) await clock.sleep(500 - elapsed);
        const body = { sequence: ++sequence, ...part };
        const acknowledged = await retry(() => docket.output(turn.id, body));
        if (acknowledged.ack !== body.sequence)
          throw new Error('Docket output acknowledgement mismatch');
        lastPost = clock.now();
      }
    }
    let outcome = 'ok';
    let reason;
    let entry;
    let limited;
    let fallback = [];
    try {
      const settings = (await retry(() => docket.settings(turn.project_key))).settings;
      fallback = settings.on_usage_limit === 'wait' ? [] : settings.fallback;
      const nextProjectAgents = new Map();
      for (const agent of settings.custom_agents || []) {
        validateAgentCommand(agent);
        nextProjectAgents.set(`${turn.project_key}:${agent.name}`, {
          ...agent,
          project_key: turn.project_key,
        });
      }
      const previousProjectAgents = [...customAgents].filter(([key]) =>
        key.startsWith(`${turn.project_key}:`),
      );
      if (JSON.stringify(previousProjectAgents) !== JSON.stringify([...nextProjectAgents]))
        checkedAt = -Infinity;
      for (const key of customAgents.keys())
        if (key.startsWith(`${turn.project_key}:`)) customAgents.delete(key);
      for (const [key, agent] of nextProjectAgents) customAgents.set(key, agent);
    } catch {
      outcome = 'failed';
      reason = 'Project chat settings could not be read';
    }
    const order = [turn.agent, ...(Array.isArray(fallback) ? fallback : [])];
    let agentName = reason ? null : nextAgent(turn.agent, fallback, limitedAgents, clock.now());
    if (agentName && agentName !== turn.agent)
      enqueue({
        kind: 'line',
        text: `Switching to ${agentName} while ${turn.agent} is usage limited.\n`,
      });
    while (agentName) {
      sessionId = null;
      try {
        const config =
          customAgents.get(`${turn.project_key}:${agentName}`) || agents.get(agentName);
        if (!config) throw new Error('Agent is not configured');
        const cwd = await worktree(turn);
        entry = active.get(turn.chat_id);
        if (entry && (entry.name !== agentName || !entry.agent.alive())) {
          await closeEntry(turn.chat_id, entry);
          entry = null;
        }
        if (!entry) {
          const bridge = await bridgeFactory.open(turn);
          const updates = { current: null };
          const policy = { access: turn.access === 'full' ? 'full' : 'read' };
          const agent = await startAgent(
            config,
            cwd,
            (id, update) => updates.current?.(id, update),
            (params, worktreeRoot) => allowsPermission(policy.access, params, worktreeRoot),
          );
          entry = {
            name: agentName,
            agent,
            bridge,
            updates,
            policy,
            startedAt: clock.now(),
            lastUsed: clock.now(),
            cwd,
          };
          active.set(turn.chat_id, entry);
        }
        entry.policy.access = turn.access === 'full' ? 'full' : 'read';
        // session/load may replay earlier replies and usage; no turn owns those updates.
        entry.updates.current = null;
        const replayMessageIds = new Set();
        const replayToolIds = new Set();
        let replayActivity = null;
        const dropReplay = (id, update) => {
          if (id !== sessionId) return;
          if (update.messageId) replayMessageIds.add(update.messageId);
          if (update.toolCallId) replayToolIds.add(update.toolCallId);
          replayActivity?.();
        };
        const mcpServers = [entry.bridge.mcpServer];
        const savedSession = sessionState[turn.chat_id];
        let sessionModes = entry.modes || savedSession?.modes || null;
        let normalModeId = entry.normalModeId || savedSession?.normalModeId || null;
        const previous =
          turn.agent_session_id &&
          turn.session_agent === agentName &&
          savedSession?.id === turn.agent_session_id &&
          savedSession?.agent === agentName &&
          clock.now() - savedSession.createdAt < REFRESH_MS;
        if (previous && entry.agent.capabilities.loadSession) {
          sessionId = turn.agent_session_id;
          entry.updates.current = dropReplay;
          try {
            const loaded = await entry.agent.loadSession({ sessionId, cwd, mcpServers });
            if (loaded.modes) sessionModes = loaded.modes;
            // Some ACP agents deliver load notifications after the response. Drain a
            // quiet interval, then fence any later replay by its message/tool ID.
            await new Promise((resolve) => {
              let timer;
              replayActivity = () => {
                clearTimeout(timer);
                timer = setTimeout(resolve, LOAD_REPLAY_QUIET_MS);
              };
              replayActivity();
            });
            replayActivity = null;
          } catch {
            sessionId = null;
            entry.updates.current = null;
          }
        }
        let seed = null;
        if (!sessionId) {
          try {
            seed = await docket.seed(turn.chat_id);
          } catch (error) {
            if (!(error instanceof DocketError) || error.code !== 'not_found') throw error;
          }
          const created = await entry.agent.newSession({ cwd, mcpServers });
          sessionId = created.sessionId;
          sessionModes = created.modes || null;
          const readModeId = readOnlyMode(sessionModes);
          normalModeId =
            sessionModes?.currentModeId === readModeId
              ? sessionModes?.availableModes?.find(({ id }) => id !== readModeId)?.id || null
              : sessionModes?.currentModeId || null;
          entry.appliedModeId = sessionModes?.currentModeId || null;
          sessionState[turn.chat_id] = {
            id: sessionId,
            agent: agentName,
            createdAt: clock.now(),
            cost: null,
            modes: sessionModes,
            normalModeId,
          };
          saveState();
        }
        entry.modes = sessionModes;
        entry.normalModeId = normalModeId;
        const modeId = entry.policy.access === 'read' ? readOnlyMode(sessionModes) : normalModeId;
        if (modeId && entry.appliedModeId !== modeId) {
          await entry.agent.setMode(sessionId, modeId);
          entry.appliedModeId = modeId;
        }
        await entry.bridge.ready?.();
        await retry(() =>
          docket.session(turn.id, {
            mcp_session_id: entry.bridge.sessionId,
            agent_session_id: sessionId,
            agent: agentName,
          }),
        );
        const epicLeadBrief =
          turn.scope === 'epic'
            ? `You are the ${turn.role} for epic ${turn.item_id}. Use Docket MCP through this turn's registered bridge session. Read get_context on ${turn.item_id} first. If you have no live run for this epic, ${turn.role === 'planner' ? `claim_lead on ${turn.item_id} when no lead is held, then start_run as its planning child with that lead's run_id as parent_run_id; if a planning lead already exists, start_run under that lead using the normal planning workflow` : `claim_lead on ${turn.item_id} as its producer when Ready`}. Keep your run_id and do not claim a second run when one is already live. If another agent holds the lead, report the conflict instead of taking it over.`
            : '';
        const currentOwnerIds = new Set((turn.owner_messages || []).map((message) => message.id));
        const ownerText = ownerPrompt(turn.owner_messages);
        const promptText = seed
          ? [
              epicLeadBrief,
              seed.role_skill_key && `Use Docket role skill ${seed.role_skill_key}.`,
              seed.brief_md,
              seed.memory_md,
              seed.memory_marks?.length &&
                `Current memory status: ${JSON.stringify(seed.memory_marks)}`,
              seed.digest_text,
              ...(seed.messages || [])
                .filter((message) => !currentOwnerIds.has(message.id))
                .map((message) => message.body),
            ]
              .filter(Boolean)
              .join('\n\n') +
            '\n\n' +
            JSON.stringify(turn.trigger)
          : (turn.scope === 'advisor' && !previous ? advisorBrief + '\n\n' : '') +
            (epicLeadBrief ? epicLeadBrief + '\n\n' : '') +
            JSON.stringify(turn.trigger);
        const promptRequest = entry.agent.prompt({
          sessionId,
          prompt: [{ type: 'text', text: [promptText, ownerText].filter(Boolean).join('\n\n') }],
        });
        entry.updates.current = (id, update) => {
          if (
            id === sessionId &&
            (!update.messageId || !replayMessageIds.has(update.messageId)) &&
            (!update.toolCallId || !replayToolIds.has(update.toolCallId))
          )
            enqueue(update);
        };
        let result;
        try {
          result = await promptRequest;
        } finally {
          entry.updates.current = null;
        }
        const turnTokens = turnTokenCounts(result);
        if (turnTokens) usage = { ...(usage ?? {}), ...turnTokens };
        if (result.stopReason === 'cancelled') {
          outcome = 'interrupted';
          reason = 'Agent turn was canceled';
        } else if (result.stopReason !== 'end_turn') {
          outcome = 'failed';
          reason = 'Agent stopped before completing the turn';
          enqueue({ kind: 'line', text: MANUAL_SWITCH_LINE });
        }
        entry.lastUsed = clock.now();
        const cost = usage?.cost;
        if (cost && cost.currency === 'USD') {
          const previousCost = sessionState[turn.chat_id]?.cost;
          const delta = cost.amount - (previousCost?.currency === 'USD' ? previousCost.amount : 0);
          if (delta >= 0) {
            usage = { ...usage, cost_usd: delta };
            sessionState[turn.chat_id].cost = cost;
            saveState();
          }
        }
        for (const runId of (await entry.bridge.hostedRuns?.()) || []) {
          hosted.set(runId, {
            runId,
            chatId: turn.chat_id,
            managedByProxy: true,
            heartbeat: () => entry.bridge.heartbeat(runId),
            lastBeat: clock.now(),
          });
        }
      } catch (error) {
        const reset = usageLimit(error, clock.now());
        if (reset) {
          limitedAgents.set(agentName, reset);
          if (entry) {
            entry.updates.current = null;
            await closeEntry(turn.chat_id, entry);
            entry = null;
          }
          delete sessionState[turn.chat_id];
          saveState();
          const next = nextAgent(turn.agent, fallback, limitedAgents, clock.now());
          if (next) {
            enqueue({
              kind: 'line',
              text: `Switching to ${next} while ${agentName} is usage limited.\n`,
            });
            await outputChain;
            if (outputFailure) {
              outcome = 'failed';
              reason = 'Docket refused streamed output';
              break;
            }
            agentName = next;
            continue;
          }
          limited = earliestReset(limitedAgents, order, clock.now());
          outcome = 'usage_limit';
          enqueue({ kind: 'line', text: `Waiting for usage reset at ${limited.reset_at}.\n` });
          break;
        }
        const message = String(error?.message || '');
        outcome =
          error?.code === -32000 || /auth_required|authentication required/i.test(message)
            ? 'signed_out'
            : entry && !entry.agent.alive()
              ? 'interrupted'
              : 'failed';
        reason =
          outcome === 'signed_out'
            ? 'Agent sign-in is required'
            : outcome === 'interrupted'
              ? 'Agent process ended during the turn'
              : 'Agent turn could not start or complete';
        if (outcome === 'failed')
          enqueue({
            kind: 'line',
            text: MANUAL_SWITCH_LINE,
          });
        log(`turn ${turn.id}: ${outcome}`);
        if (entry && !entry.agent.alive()) await closeEntry(turn.chat_id, entry);
      }
      break;
    }
    if (!agentName && !reason) {
      limited = earliestReset(limitedAgents, order, clock.now());
      outcome = 'usage_limit';
      enqueue({ kind: 'line', text: `Waiting for usage reset at ${limited.reset_at}.\n` });
    }
    await outputChain;
    if (outputFailure) {
      outcome = 'failed';
      reason = 'Docket refused streamed output';
    }
    await retry(() =>
      docket.finish(turn.id, {
        outcome,
        ...(limited && { agent: limited.agent, reset_at: limited.reset_at }),
        ...(reason && { reason }),
        usage,
        cost_usd: usage?.cost_usd ?? null,
      }),
    );
    if (entry) entry.updates.current = null;
    return true;
  }
  async function runOnce() {
    const turn = await claimNext();
    if (!turn) return false;
    busyChats.add(turn.chat_id);
    try {
      await processTurn(turn);
    } finally {
      busyChats.delete(turn.chat_id);
    }
    return true;
  }
  async function dispatchOnce() {
    const turn = await claimNext();
    if (!turn) return false;
    busyChats.add(turn.chat_id);
    const task = processTurn(turn)
      .catch(() => log(`turn ${turn.id}: runner_error`))
      .finally(() => {
        busyChats.delete(turn.chat_id);
        running.delete(task);
      });
    running.add(task);
    return true;
  }
  return {
    runOnce,
    dispatchOnce,
    closeIdle,
    heartbeatHostedRuns,
    heartbeatRunner,
    activeAgents: () => active.size,
    state: () => ({ active: [...active.keys()], hosted: [...hosted.keys()] }),
    setAgentCommand(name, command) {
      agents.get(name).command = command;
    },
    setHostedRun(chatId, runId, heartbeat) {
      hosted.set(runId, { chatId, runId, heartbeat, lastBeat: clock.now() });
    },
    async close() {
      await Promise.allSettled([...running]);
      for (const [id, entry] of active) await closeEntry(id, entry);
    },
  };
}
