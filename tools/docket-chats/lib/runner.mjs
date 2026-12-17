import { createDocket, DocketError } from './docket.mjs';
import { createWorktree, RepositoryError } from './worktree.mjs';
import { startAgent } from './acp-client.mjs';
import { checkAgents, signInStep } from './agent-checks.mjs';
import { allowsPermission, readOnlyMode } from './permissions.mjs';
import { createBridge, bridgeServerForAgent } from './bridge.mjs';
import { earliestReset, nextAgent, turnTokenCounts, usageLimit } from './fallback.mjs';
import { validateAgentCommand } from './config.mjs';
import { publishMentionFiles, trackedMentionFiles } from './mention-files.mjs';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const IDLE_MS = 15 * 60_000;
const HEARTBEAT_MS = 10 * 60_000;
const REFRESH_MS = 24 * 60 * 60_000;
const LEASE_RENEW_MS = 15_000;
const PROMPT_STALL_MS = 30 * 60_000;
const TURN_LEASE_MS = 10 * 60_000;
const MAX_TURN_OUTPUT_BYTES = 1024 * 1024;
const MAX_OWNER_PROMPT_BYTES = 64 * 1024;
const MAX_CHAT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_CHAT_FILES_PER_MESSAGE = 10;
const MAX_CHAT_PROMPT_FILE_BYTES = MAX_CHAT_FILE_BYTES * MAX_CHAT_FILES_PER_MESSAGE;
const MANUAL_SWITCH_LINE =
  'Agent could not complete the turn. Manual switch to another agent is available.\n';
const defaultClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
const advisorBrief =
  "You are this project's Docket advisor. Read the current Docket records before answering. Record work and decisions through Docket tools.";

export function ownerPrompt(messages) {
  if (!Array.isArray(messages)) return '';
  let remaining = MAX_OWNER_PROMPT_BYTES;
  const kept = [];
  for (const message of messages.slice().reverse()) {
    if (remaining === 0) break;
    if (typeof message?.body !== 'string') continue;
    const source =
      Array.isArray(message.mentions) && message.mentions.length
        ? `${message.body}\n\nMentioned references (identifiers only): ${JSON.stringify(message.mentions.map(({ kind, id }) => ({ kind, id })))}`
        : message.body;
    let body = '';
    for (const char of source) {
      const size = Buffer.byteLength(char, 'utf8');
      if (size > remaining) break;
      body += char;
      remaining -= size;
    }
    kept.push(body);
  }
  const omitted =
    messages.length > kept.length ||
    kept.some((body, index) => !body.startsWith(messages[messages.length - 1 - index]?.body ?? ''));
  return `${omitted ? '[Earlier owner message text truncated to 64 KiB]\n' : ''}${kept.reverse().join('\n\n')}`;
}

/** Recheck live checkout paths just before passing identifiers to an agent. */
export async function safeOwnerMessages(messages, cwd, git) {
  if (!messages?.some((message) => message.mentions?.some((ref) => ref.kind === 'file')))
    return messages;
  let files = new Set();
  try {
    files = new Set(await trackedMentionFiles(cwd, git));
  } catch {
    // A checkout or index error must not admit stale file references.
  }
  return messages.map((message) => {
    const kept = message.mentions?.filter((ref) => ref.kind !== 'file' || files.has(ref.id));
    let body = message.body;
    const dropped = new Set(
      message.mentions
        ?.filter((ref) => ref.kind === 'file' && !files.has(ref.id))
        .map((ref) => ref.id),
    );
    for (const path of dropped) {
      const token = `@${path}`;
      const note =
        '(a file reference was not passed: it is outside the project folder or not a regular file)';
      body = body.includes(token) ? body.replaceAll(token, note) : `${body}\n${note}`;
    }
    return { ...message, body, mentions: kept };
  });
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
  const removeTemp = options.removeTemp || rmSync;
  const stateFile = options.home && join(options.home, 'state.json');
  const agentTempRoot = options.home && join(options.home, 'agent-temp');
  let runnerTempRoot = null;
  if (agentTempRoot) {
    // The runner owns only this child of its private home, never the shared host Temp.
    mkdirSync(agentTempRoot, { recursive: true, mode: 0o700 });
    for (const child of readdirSync(agentTempRoot, { withFileTypes: true })) {
      const match = child.isDirectory() && /^(\d+)-[\w-]+$/.exec(child.name);
      if (!match) continue;
      const pid = Number(match[1]);
      if (!Number.isSafeInteger(pid) || pid <= 0) continue;
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch (error) {
        alive = error.code !== 'ESRCH';
      }
      if (!alive) {
        try {
          removeTemp(join(agentTempRoot, child.name), {
            recursive: true,
            force: true,
            maxRetries: 2,
            retryDelay: 100,
          });
        } catch {
          // A locked abandoned folder can be retried on a later start.
        }
      }
    }
    runnerTempRoot = mkdtempSync(join(agentTempRoot, `${process.pid}-`));
  }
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
    const started = clock.now();
    for (;;) {
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof DocketError) || !['unreachable', 'unavailable'].includes(error.code))
          throw error;
        if (clock.now() - started >= TURN_LEASE_MS) throw new DocketError('retry_exhausted');
        await clock.sleep(1000);
      }
    }
  }
  async function closeEntry(chatId, entry) {
    active.delete(chatId);
    try {
      await entry.agent.close();
    } finally {
      try {
        await entry.bridge?.close();
      } finally {
        if (entry.tempDir) {
          try {
            rmSync(entry.tempDir, {
              recursive: true,
              force: true,
              maxRetries: 10,
              retryDelay: 100,
            });
          } catch {
            log('agent_temp_cleanup_failed'); // Startup cleanup handles a locked folder later.
          }
        }
      }
    }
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
        options.home || process.cwd(),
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
    let after;
    // A lease can expire while an old ACP prompt is still resolving. Skip its
    // newly eligible chat without starving unrelated queued chats.
    for (let checked = 0; checked <= busyChats.size; checked++) {
      const queued = (await docket.wait(after)).turn;
      if (!queued) return null;
      if (busyChats.has(queued.chat_id)) {
        after = queued.id;
        continue;
      }
      const claimed = await retry(() => docket.claim(queued.id));
      return { ...queued, ...claimed, access: claimed.access === 'full' ? 'full' : 'read' };
    }
    return null;
  }
  async function processTurn(turn) {
    let sequence = turn.output_sequence || 0;
    let pending = [];
    let lastPost = -Infinity;
    let outputChain = Promise.resolve();
    let outputFailure = null;
    let outputBytes = 0;
    let outputOmitted = false;
    let turnError = null;
    let abandoned = false;
    let abortPrompt;
    let promptRequest;
    let usage = null;
    let sessionId = null;
    let accumulatedCost = 0;
    let costReported = false;
    let step = 'project_settings';
    function noteError(category) {
      turnError ??= category;
    }
    function abandon(error) {
      abandoned = true;
      noteError(error.code === 'lease_lost' ? 'lease_lost' : 'retry_exhausted');
      abortPrompt?.(error);
    }
    function chargeAttemptCost() {
      const cost = usage?.cost;
      if (cost?.currency !== 'USD' || !Number.isFinite(cost.amount) || cost.amount < 0) return;
      if (!sessionState[turn.chat_id]) return;
      const previousCost = sessionState[turn.chat_id]?.cost;
      const rawDelta = cost.amount - (previousCost?.currency === 'USD' ? previousCost.amount : 0);
      const delta = rawDelta < 0 ? cost.amount : rawDelta;
      if (!Number.isFinite(delta) || delta < 0) return;
      accumulatedCost += delta;
      costReported = true;
      sessionState[turn.chat_id].cost = cost;
      saveState();
    }
    function enqueue(value) {
      if (outputFailure) return;
      if (value.usage) usage = value.usage;
      if (value.text && !outputOmitted) {
        const available = MAX_TURN_OUTPUT_BYTES - outputBytes;
        let text = value.text;
        if (Buffer.byteLength(text, 'utf8') > available) {
          const chars = [];
          let bytes = 0;
          for (const char of text) {
            const size = Buffer.byteLength(char, 'utf8');
            if (bytes + size > available) break;
            chars.push(char);
            bytes += size;
          }
          text = chars.join('');
          outputOmitted = true;
        }
        outputBytes += Buffer.byteLength(text, 'utf8');
        if (text) pending.push({ ...value, text });
        if (outputOmitted)
          pending.push({ kind: 'line', text: 'Some agent output was left out.\n' });
      }
      if (pending.length)
        outputChain = outputChain.then(flush).catch((error) => {
          outputFailure = error;
          pending = [];
          if (
            error instanceof DocketError &&
            ['lease_lost', 'retry_exhausted'].includes(error.code)
          )
            abandon(error);
          else
            noteError(
              error instanceof DocketError && error.code === 'rejected'
                ? 'output_rejected'
                : 'output_failed',
            );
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
        let acknowledged;
        for (let attempt = 0; ; attempt++) {
          try {
            acknowledged = await retry(() => docket.output(turn.id, body));
            break;
          } catch (error) {
            if (!(error instanceof DocketError) || error.code !== 'output_too_soon' || attempt >= 3)
              throw error;
            await clock.sleep(550);
          }
        }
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
    let worktreeWarning = null;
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
    } catch (error) {
      if (error instanceof DocketError && error.code === 'retry_exhausted') abandon(error);
      outcome = 'failed';
      reason = 'Project chat settings could not be read';
      noteError(step);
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
        step = 'agent_start';
        if (!config) throw new Error('Agent is not configured');
        let renewingWorktree = null;
        const worktreeTimer = setInterval(() => {
          if (renewingWorktree || abandoned) return;
          renewingWorktree = retry(() => docket.renew(turn.id))
            .catch((error) => {
              if (
                error instanceof DocketError &&
                ['lease_lost', 'retry_exhausted'].includes(error.code)
              )
                abandon(error);
              else noteError('lease_renew_failed');
            })
            .finally(() => {
              renewingWorktree = null;
            });
        }, options.leaseRenewMs ?? LEASE_RENEW_MS);
        worktreeTimer.unref?.();
        let setupTimedOut = false;
        const setupTimer = setTimeout(() => {
          setupTimedOut = true;
          clearInterval(worktreeTimer);
        }, options.setupTimeoutMs ?? 600_000);
        setupTimer.unref?.();
        let folder;
        try {
          folder = await worktree(turn, {
            onCloneStart: async (project) => {
              enqueue({
                kind: 'line',
                text: `Getting ${project}'s code for the first time. This can take a minute.\n`,
              });
              await outputChain;
              if (abandoned) throw new DocketError('lease_lost');
              if (outputFailure) throw outputFailure;
            },
          });
        } finally {
          clearInterval(worktreeTimer);
          clearTimeout(setupTimer);
          if (renewingWorktree) await renewingWorktree;
        }
        if (setupTimedOut)
          throw new RepositoryError(
            `${turn.project_name || turn.project_key}'s chat code setup took too long. Check Git access on this PC, then try again.`,
          );
        if (abandoned) throw new DocketError('lease_lost');
        const cwd = typeof folder === 'string' ? folder : folder.cwd;
        if (typeof docket.mentionFiles === 'function') {
          try {
            await publishMentionFiles(docket, turn.id, cwd, options.mentionGit);
          } catch {
            // A file catalog is optional to running a chat. The UI keeps Files absent until it arrives.
            log('mention_files_unavailable');
          }
        }
        if (folder.noticeKind === 'moved')
          enqueue({
            kind: 'line',
            text: `The old ${folder.oldFolderName} chat folder was moved or deleted. This chat now uses ${folder.newFolderName} in your chats folder.\n`,
          });
        else if (folder.notice)
          enqueue({
            kind: 'line',
            text: `This chat's old folder had the wrong repository. ${folder.oldFolderName} in your chats folder was left in place; a new folder has ${folder.projectName}'s code.\n`,
          });
        worktreeWarning = folder.warning || null;
        entry = active.get(turn.chat_id);
        if (entry && (entry.name !== agentName || entry.cwd !== cwd || !entry.agent.alive())) {
          await closeEntry(turn.chat_id, entry);
          entry = null;
        }
        if (!entry) {
          step = 'docket_connection';
          const bridge = await bridgeFactory.open(turn);
          const updates = { current: null };
          const policy = { access: turn.access === 'full' ? 'full' : 'read' };
          const tempDir = runnerTempRoot ? mkdtempSync(join(runnerTempRoot, 'agent-')) : null;
          let agent;
          try {
            step = 'agent_start';
            agent = await startAgent(
              tempDir
                ? {
                    ...config,
                    env: { ...config.env, TEMP: tempDir, TMP: tempDir, TMPDIR: tempDir },
                  }
                : config,
              cwd,
              (id, update) => updates.current?.(id, update),
              (params, worktreeRoot) => allowsPermission(policy.access, params, worktreeRoot),
            );
          } catch (error) {
            if (tempDir) {
              try {
                rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
              } catch {
                log('agent_temp_cleanup_failed');
              }
            }
            await bridge.close();
            throw error;
          }
          entry = {
            name: agentName,
            agent,
            bridge,
            updates,
            policy,
            startedAt: clock.now(),
            lastUsed: clock.now(),
            cwd,
            tempDir,
          };
          if (
            config.cost_resets_on_process_start === true &&
            sessionState[turn.chat_id]?.agent === agentName
          ) {
            sessionState[turn.chat_id].cost = null;
            saveState();
          }
          active.set(turn.chat_id, entry);
        }
        entry.policy.access = turn.access === 'full' ? 'full' : 'read';
        // No ACP updates belong to this turn before its new prompt is sent.
        entry.updates.current = null;
        const mcpServers = [bridgeServerForAgent(config, entry.bridge.mcpServer)];
        const savedSession = sessionState[turn.chat_id];
        let sessionModes = entry.modes || savedSession?.modes || null;
        let normalModeId = entry.normalModeId || savedSession?.normalModeId || null;
        const previous =
          !folder.created &&
          turn.agent_session_id &&
          turn.session_agent === agentName &&
          savedSession?.id === turn.agent_session_id &&
          savedSession?.agent === agentName &&
          (savedSession.cwd === cwd || (!savedSession.cwd && !folder.migrated)) &&
          clock.now() - savedSession.createdAt < REFRESH_MS;
        if (previous && entry.agent.capabilities.sessionCapabilities?.resume) {
          sessionId = turn.agent_session_id;
          try {
            step = 'session_resume';
            const resumed = await entry.agent.resumeSession({ sessionId, cwd, mcpServers });
            if (resumed.modes) sessionModes = resumed.modes;
          } catch (error) {
            if (error.docketConnectionFailure) throw error;
            sessionId = null;
          }
        }
        let seed = null;
        let freshSession = false;
        if (!sessionId) {
          freshSession = true;
          try {
            step = 'docket_seed';
            seed = await docket.seed(turn.chat_id);
          } catch (error) {
            if (!(error instanceof DocketError) || error.code !== 'not_found') throw error;
          }
          step = 'session_new';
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
            cwd,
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
          step = 'session_mode';
          await entry.agent.setMode(sessionId, modeId);
          entry.appliedModeId = modeId;
        }
        step = 'docket_connection';
        await entry.bridge.ready?.();
        const sessionBody = {
          mcp_session_id: entry.bridge.sessionId,
          agent_session_id: sessionId,
          agent: agentName,
        };
        await retry(() => docket.session(turn.id, sessionBody));
        const epicLeadBrief =
          turn.scope === 'epic'
            ? `You are the ${turn.role} for epic ${turn.item_id}. Use Docket MCP through this turn's registered bridge session. Read get_context on ${turn.item_id} first. If you have no live run for this epic, ${turn.role === 'planner' ? `claim_lead on ${turn.item_id} when no lead is held, then start_run as its planning child with that lead's run_id as parent_run_id; if a planning lead already exists, start_run under that lead using the normal planning workflow` : `claim_lead on ${turn.item_id} as its producer when Ready`}. Keep your run_id and do not claim a second run when one is already live. If another agent holds the lead, report the conflict instead of taking it over.`
            : '';
        const currentOwnerIds = new Set((turn.owner_messages || []).map((message) => message.id));
        const ownerText = ownerPrompt(
          await safeOwnerMessages(turn.owner_messages, cwd, options.mentionGit),
        );
        const promptFiles = [];
        const unreadableFiles = [];
        const capabilities = entry.agent.capabilities?.promptCapabilities || {};
        const codexAdapter =
          /^codex(?:-acp)?$/i.test(entry.agent.agentInfo?.name || '') ||
          (config.args || []).some((arg) => /@agentclientprotocol\/codex-acp(?:@|$)/.test(arg));
        let promptFileBytes = 0;
        for (const ownerMessage of turn.owner_messages || []) {
          let messageFileCount = 0;
          for (const file of ownerMessage.attachments || []) {
            let why = null;
            if (!file.available) why = `it was sent only to the original agent`;
            else if (messageFileCount >= MAX_CHAT_FILES_PER_MESSAGE)
              why = `the message already has ${MAX_CHAT_FILES_PER_MESSAGE} files`;
            else if (Number.isFinite(file.size) && file.size > MAX_CHAT_FILE_BYTES)
              why = `the file exceeds the 10 MB chat limit`;
            else if (file.kind === 'image' && !capabilities.image)
              why = `${agentName} cannot read pictures in an ACP prompt`;
            else if (file.kind !== 'image' && !capabilities.embeddedContext)
              why = `${agentName} cannot read attached files in an ACP prompt`;
            if (why) {
              unreadableFiles.push(`${file.name} was not passed to ${agentName}: ${why}.`);
              continue;
            }
            try {
              if (file.kind === 'pdf' && codexAdapter) {
                const rendition = await docket.attachmentText(turn.id, file.id);
                if (!rendition.text) {
                  unreadableFiles.push(
                    `${file.name} was not passed to ${agentName}: ${rendition.reason || 'the PDF has no readable text'}.`,
                  );
                  continue;
                }
                const size = Buffer.byteLength(rendition.text, 'utf8');
                if (promptFileBytes + size > MAX_CHAT_PROMPT_FILE_BYTES) {
                  unreadableFiles.push(
                    `${file.name} was not passed to ${agentName}: the prompt's file limit is 100 MB.`,
                  );
                  continue;
                }
                promptFileBytes += size;
                messageFileCount++;
                promptFiles.push({
                  type: 'resource',
                  resource: {
                    uri: `docket://chat/${turn.chat_id}/attachment/${file.id}/${encodeURIComponent(file.name)}`,
                    mimeType: 'text/plain',
                    text: rendition.text,
                  },
                });
                enqueue({
                  kind: 'line',
                  text: `${file.name} was passed to ${agentName} as text.\n`,
                });
                continue;
              }
              const bytes = await docket.attachment(turn.id, file.id, MAX_CHAT_FILE_BYTES);
              if (promptFileBytes + bytes.length > MAX_CHAT_PROMPT_FILE_BYTES) {
                unreadableFiles.push(
                  `${file.name} was not passed to ${agentName}: the prompt's file limit is 100 MB.`,
                );
                continue;
              }
              promptFileBytes += bytes.length;
              messageFileCount++;
              if (file.kind === 'image')
                promptFiles.push({
                  type: 'image',
                  data: bytes.toString('base64'),
                  mimeType: file.mime,
                });
              else
                promptFiles.push({
                  type: 'resource',
                  resource: {
                    uri: `docket://chat/${turn.chat_id}/attachment/${file.id}/${encodeURIComponent(file.name)}`,
                    mimeType: file.mime,
                    ...(file.kind === 'pdf'
                      ? { blob: bytes.toString('base64') }
                      : { text: bytes.toString('utf8') }),
                  },
                });
            } catch (error) {
              unreadableFiles.push(
                `${file.name} was not passed to ${agentName}: ${error?.code === 'attachment_too_large' ? 'the file exceeds the 10 MB chat limit' : 'the file could not be read'}.`,
              );
            }
          }
        }
        for (const line of unreadableFiles) enqueue({ kind: 'line', text: `${line}\n` });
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
          : (turn.scope === 'advisor' && freshSession ? advisorBrief + '\n\n' : '') +
            (epicLeadBrief ? epicLeadBrief + '\n\n' : '') +
            JSON.stringify(turn.trigger);
        let stallTimer;
        let stall;
        const stalled = new Promise((_, reject) => {
          stall = () => {
            clearTimeout(stallTimer);
            stallTimer = setTimeout(
              () =>
                reject(Object.assign(new Error('ACP prompt stalled'), { code: 'prompt_stalled' })),
              options.promptStallMs ?? PROMPT_STALL_MS,
            );
            stallTimer.unref?.();
          };
        });
        entry.updates.current = (id, update) => {
          if (id === sessionId) {
            stall();
            enqueue(update);
          }
        };
        let renewing = null;
        const renewTimer = setInterval(() => {
          if (renewing || abandoned) return;
          renewing = retry(() => docket.session(turn.id, sessionBody))
            .catch((error) => {
              if (
                error instanceof DocketError &&
                ['lease_lost', 'retry_exhausted'].includes(error.code)
              )
                abandon(error);
              else noteError('lease_renew_failed');
            })
            .finally(() => {
              renewing = null;
            });
        }, options.leaseRenewMs ?? LEASE_RENEW_MS);
        renewTimer.unref?.();
        stall();
        let result;
        try {
          step = 'prompt';
          const aborted = new Promise((_, reject) => {
            abortPrompt = reject;
          });
          aborted.catch(() => {});
          if (abandoned) throw new DocketError('lease_lost');
          promptRequest = entry.agent.prompt({
            sessionId,
            prompt: [
              {
                type: 'text',
                text: [worktreeWarning, promptText, ownerText, ...unreadableFiles]
                  .filter(Boolean)
                  .join('\n\n'),
              },
              ...promptFiles,
            ],
          });
          result = await Promise.race([promptRequest, stalled, aborted]);
        } finally {
          clearTimeout(stallTimer);
          clearInterval(renewTimer);
          if (renewing) await renewing;
          abortPrompt = null;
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
        chargeAttemptCost();
        step = 'hosted_runs';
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
        if (error instanceof DocketError && ['lease_lost', 'retry_exhausted'].includes(error.code))
          abandon(error);
        if (abandoned) {
          outcome = 'interrupted';
          reason = 'Runner lost the chat turn lease';
          if (entry) {
            entry.updates.current = null;
            if (promptRequest && sessionId) {
              await entry.agent.cancel(sessionId).catch(() => {});
              await Promise.race([
                promptRequest.catch(() => {}),
                new Promise((done) => setTimeout(done, 3_000)),
              ]);
            }
            await closeEntry(turn.chat_id, entry);
            entry = null;
          }
          break;
        }
        chargeAttemptCost();
        const reset = usageLimit(error, clock.now());
        if (reset) {
          usage = null;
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
        if (error instanceof RepositoryError) {
          outcome = 'failed';
          reason = error.message;
          enqueue({ kind: 'line', text: `${reason}\n` });
          noteError('project_repository');
          const oldEntry = entry || active.get(turn.chat_id);
          if (oldEntry) await closeEntry(turn.chat_id, oldEntry);
          entry = null;
          break;
        }
        const message = String(error?.message || '');
        const promptStalled = error?.code === 'prompt_stalled';
        outcome = promptStalled
          ? 'failed'
          : error?.code === -32000 || /auth_required|authentication required/i.test(message)
            ? 'signed_out'
            : entry && !entry.agent.alive()
              ? 'interrupted'
              : 'failed';
        reason = promptStalled
          ? 'Agent stopped responding; the turn ended'
          : step === 'docket_connection' || error.docketConnectionFailure
            ? "The chat's Docket connection did not start. Check this agent's docket MCP entry and that Docket is running, then retry or switch agents."
            : step === 'agent_start' && error.startReason
              ? `${agentName} could not start: ${error.startReason}. Check its agent settings, then retry or switch agents.`
              : outcome === 'signed_out'
                ? `${agentName} is signed out. ${signInStep(customAgents.get(`${turn.project_key}:${agentName}`) || agents.get(agentName)) || 'Sign in with this agent using its own CLI.'}`
                : outcome === 'interrupted'
                  ? 'Agent process ended during the turn'
                  : 'Agent turn could not start or complete';
        if (
          (outcome === 'failed' || outcome === 'signed_out') &&
          step !== 'docket_connection' &&
          !error.docketConnectionFailure
        )
          enqueue({
            kind: 'line',
            text: MANUAL_SWITCH_LINE,
          });
        else if (step === 'docket_connection' || error.docketConnectionFailure)
          enqueue({ kind: 'line', text: `${reason}\n` });
        noteError(promptStalled ? 'prompt_stalled' : step);
        if (
          entry &&
          (promptStalled ||
            step === 'docket_connection' ||
            error.docketConnectionFailure ||
            !entry.agent.alive())
        ) {
          await closeEntry(turn.chat_id, entry);
          entry = null;
        }
      }
      break;
    }
    if (!agentName && !reason) {
      limited = earliestReset(limitedAgents, order, clock.now());
      outcome = 'usage_limit';
      enqueue({ kind: 'line', text: `Waiting for usage reset at ${limited.reset_at}.\n` });
    }
    await outputChain;
    if (costReported) usage = { ...(usage ?? {}), cost_usd: accumulatedCost };
    if (abandoned) {
      if (entry) await closeEntry(turn.chat_id, entry);
      log(`turn ${turn.id}: ${turnError} interrupted`);
      return true;
    }
    if (outputFailure) {
      outcome = 'failed';
      reason = 'Docket refused streamed output';
    }
    try {
      await retry(() =>
        docket.finish(turn.id, {
          outcome,
          ...((limited || agentName) && { agent: limited?.agent ?? agentName }),
          ...(limited && { reset_at: limited.reset_at }),
          ...(reason && { reason }),
          usage,
          cost_usd: usage?.cost_usd ?? null,
        }),
      );
    } catch (error) {
      if (
        !(error instanceof DocketError) ||
        !['lease_lost', 'retry_exhausted'].includes(error.code)
      )
        throw error;
      abandon(error);
      if (entry) await closeEntry(turn.chat_id, entry);
    }
    if (turnError) log(`turn ${turn.id}: ${turnError} ${abandoned ? 'interrupted' : outcome}`);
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
      if (runnerTempRoot)
        try {
          rmSync(runnerTempRoot, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
        } catch {
          log('agent_temp_cleanup_failed');
        }
    },
  };
}
