import { execFile, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '../vendor/acp-sdk.mjs';
import { nodeRequirementReason } from './node-requirement.mjs';

const execFileAsync = promisify(execFile);

export function resolveAgentCommand(
  config,
  platform = process.platform,
  nodePath = process.execPath,
) {
  if (platform === 'win32' && /^(npx|npx\.cmd)$/i.test(config.command)) {
    const cli = join(dirname(nodePath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (!existsSync(cli)) throw new Error('npx is unavailable beside Node');
    return { command: nodePath, args: [cli, ...(config.args || [])] };
  }
  return { command: config.command, args: config.args || [] };
}

export function plainUpdate(update) {
  if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
    return { text: update.content.text };
  if (update.sessionUpdate === 'tool_call')
    return {
      text: `\n${typeof update.title === 'string' && update.title.trim() ? `used tool ${update.title.replace(/\s+/g, ' ').trim().slice(0, 120)}` : 'used a tool'}\n`,
      kind: 'line',
    };
  if (update.sessionUpdate === 'usage_update') return { usage: { cost: update.cost ?? null } };
  return null;
}

async function taskkillTree(pid) {
  await execFileAsync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
    windowsHide: true,
    timeout: 5_000,
  });
}

function startupReason(config, stderr) {
  const requirement = nodeRequirementReason(config, process.versions.node, stderr);
  if (requirement) return requirement;
  if (/\b(?:EBADENGINE|unsupported engine|needs? (?:a newer )?node)\b/i.test(stderr))
    return 'needs a newer Node';
  if (
    /\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ENOENT)\b|npm error.*(?:cache|install)/i.test(
      stderr,
    )
  )
    return 'the npx install is incomplete: clear its npm cache entry';
  const lines = stderr
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const line of lines.reverse()) {
    if (!line || /^(?:at |npm (?:error|warn|notice)|node\.js v)/i.test(line)) continue;
    if (line.length > 160 || !/^[\p{L}\p{N} .,;:!?()'_-]+$/u.test(line)) continue;
    if (
      /\b(?:token|secret|password|credential|api.?key|bearer)\b|\b\d{9,}\b|[a-z0-9]{24,}/i.test(
        line,
      )
    )
      continue;
    return line;
  }
  return 'Agent could not start';
}

async function waitForExit(exited, ms) {
  let timer;
  const timed = new Promise((done) => {
    timer = setTimeout(() => done(false), ms);
  });
  try {
    return await Promise.race([exited.then(() => true), timed]);
  } finally {
    clearTimeout(timer);
  }
}

export async function closeAgentProcess(connection, child, options = {}) {
  const {
    platform = process.platform,
    graceMs = 2_000,
    signalGroup = process.kill,
    killTree = taskkillTree,
  } = options;
  connection.close();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (platform === 'win32') {
    try {
      await killTree(child.pid);
    } catch {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        await killTree(child.pid);
      } catch {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill('SIGKILL');
        throw new Error('Agent process tree could not be stopped');
      }
    }
  } else {
    try {
      signalGroup(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    await waitForExit(exited, graceMs);
    try {
      signalGroup(-child.pid, 'SIGKILL');
    } catch {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
  if (!(await waitForExit(exited, graceMs))) throw new Error('Agent process did not exit');
}

async function startAgentProcess(
  config,
  cwd,
  onUpdate,
  permissionPolicy = () => false,
  { wire, signal },
) {
  signal?.throwIfAborted();
  const nodeReason = nodeRequirementReason(config);
  if (nodeReason) throw Object.assign(new Error(nodeReason), { startReason: nodeReason });
  let launch;
  try {
    launch = resolveAgentCommand(config);
  } catch {
    throw Object.assign(new Error('npx is unavailable beside Node'), {
      startReason: 'npx is unavailable beside Node',
    });
  }
  const child = spawn(launch.command, launch.args, {
    cwd,
    env: { ...process.env, ...(config.env || {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-8192);
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  }).catch((error) => {
    const reason =
      error?.code === 'ENOENT' ? 'Agent command was not found' : 'Agent could not start';
    throw Object.assign(new Error(reason), { startReason: reason });
  });
  const app = client({ name: 'docket-chats' });
  app.onNotification(methods.client.session.update, ({ params }) => {
    const value = plainUpdate(params.update);
    if (value) onUpdate(params.sessionId, value);
  });
  app.onRequest(methods.client.session.requestPermission, async ({ params }) => {
    const allowed = await permissionPolicy(params, cwd);
    const choice = params.options.find((option) =>
      allowed ? option.kind === 'allow_once' : option.kind === 'reject_once',
    );
    return choice
      ? { outcome: { outcome: 'selected', optionId: choice.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  });
  // A remote agent's stream also carries the link to its wrapper (workers/ssh.mjs).
  const wired = wire?.(child);
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(wired?.stdout ?? child.stdout),
  );
  const connection = app.connect(stream);
  let init;
  try {
    init = await connection.agent.request(
      methods.agent.initialize,
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'docket-chats', version: '1' },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      },
      {
        cancellationSignal: AbortSignal.any([
          AbortSignal.timeout(30_000),
          ...(signal ? [signal] : []),
        ]),
        stopWaitingOnCancel: true,
      },
    );
    if (init.protocolVersion !== PROTOCOL_VERSION)
      throw new Error('ACP protocol version unsupported');
  } catch (error) {
    wired?.stop();
    try {
      await closeAgentProcess(connection, child);
    } catch {
      /* retain the initialize failure */
    }
    const failure = error instanceof Error ? error : new Error('Agent could not initialize');
    failure.startReason = startupReason(config, stderr);
    throw failure;
  }
  return {
    capabilities: init.agentCapabilities || {},
    agentInfo: init.agentInfo || {},
    authMethods: init.authMethods || [],
    async authStatus(timeoutMs = 5_000) {
      return connection.agent.request(
        methods.agent.auth.status,
        {},
        {
          cancellationSignal: AbortSignal.timeout(timeoutMs),
          stopWaitingOnCancel: true,
        },
      );
    },
    async setMode(sessionId, modeId) {
      return connection.agent.request(
        methods.agent.session.setMode,
        { sessionId, modeId },
        {
          cancellationSignal: AbortSignal.timeout(5_000),
          stopWaitingOnCancel: true,
        },
      );
    },
    async newSession(params) {
      return connection.agent.request(methods.agent.session.new, params, {
        cancellationSignal: AbortSignal.timeout(30_000),
        stopWaitingOnCancel: true,
      });
    },
    async loadSession(params) {
      return connection.agent.request(methods.agent.session.load, params, {
        cancellationSignal: AbortSignal.timeout(30_000),
        stopWaitingOnCancel: true,
      });
    },
    async resumeSession(params) {
      return connection.agent.request(methods.agent.session.resume, params, {
        cancellationSignal: AbortSignal.timeout(30_000),
        stopWaitingOnCancel: true,
      });
    },
    async prompt(params) {
      return connection.agent.request(methods.agent.session.prompt, params);
    },
    async cancel(sessionId) {
      return connection.agent.notify(methods.agent.session.cancel, { sessionId });
    },
    async close() {
      wired?.stop();
      await closeAgentProcess(connection, child);
    },
    alive: () => child.exitCode === null && child.signalCode === null && !connection.signal.aborted,
  };
}

function mergeConfigJson(base, override, replacePaths, prefix = '') {
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const path = prefix ? `${prefix}.${key}` : key;
    merged[key] =
      value && typeof value === 'object' && !Array.isArray(value) && !replacePaths.has(path)
        ? mergeConfigJson(
            merged[key] && typeof merged[key] === 'object' && !Array.isArray(merged[key])
              ? merged[key]
              : {},
            value,
            replacePaths,
            path,
          )
        : value;
  }
  return merged;
}

export function agentConfigVariant(config, override) {
  const env = { ...config.env };
  const replacePaths = new Set(config.config_env_json_replace || []);
  for (const [key, value] of Object.entries(override)) {
    const raw = env[key] ?? process.env[key];
    let original;
    try {
      original = raw ? JSON.parse(raw) : {};
    } catch {
      const reason = `${key} is not valid JSON`;
      throw Object.assign(new Error(reason), { startReason: reason });
    }
    if (!original || typeof original !== 'object' || Array.isArray(original)) {
      const reason = `${key} must be a JSON object`;
      throw Object.assign(new Error(reason), { startReason: reason });
    }
    const isolated = { ...original };
    for (const path of Object.keys(isolated))
      if (path === 'mcp_servers.docket' || path.startsWith('mcp_servers.docket.'))
        delete isolated[path];
    if (isolated.mcp_servers && typeof isolated.mcp_servers === 'object') {
      isolated.mcp_servers = { ...isolated.mcp_servers };
      for (const path of Object.keys(isolated.mcp_servers))
        if (path.startsWith('docket.')) delete isolated.mcp_servers[path];
    }
    env[key] = JSON.stringify(mergeConfigJson(isolated, value, replacePaths));
  }
  return { ...config, env };
}

function docketConfigRefusal(error) {
  return (
    [-32600, -32603].includes(error?.code) &&
    typeof error?.data?.details === 'string' &&
    /(?:failed to load|invalid) configuration:.*\bmcp_servers\.docket\b/is.test(error.data.details)
  );
}

export async function startAgent(
  config,
  cwd,
  onUpdate,
  permissionPolicy = () => false,
  options = {},
) {
  if (!config.config_env_json)
    return startAgentProcess(config, cwd, onUpdate, permissionPolicy, options);
  const startVariant = async (override) => {
    const variant = agentConfigVariant(config, override);
    await options.prepareVariant?.(variant);
    return startAgentProcess(variant, cwd, onUpdate, permissionPolicy, options);
  };
  let variant = 0;
  let agent = await startVariant(config.config_env_json);
  const session = async (method, params) => {
    try {
      return await agent[method](params);
    } catch (error) {
      if (variant !== 0 || !config.config_env_json_fallback || !docketConfigRefusal(error)) {
        if (docketConfigRefusal(error)) error.docketConnectionFailure = true;
        throw error;
      }
      await agent.close();
      variant = 1;
      try {
        agent = await startVariant(config.config_env_json_fallback);
        return await agent[method](params);
      } catch (fallbackError) {
        if (docketConfigRefusal(fallbackError)) fallbackError.docketConnectionFailure = true;
        throw fallbackError;
      }
    }
  };
  return {
    get capabilities() {
      return agent.capabilities;
    },
    get agentInfo() {
      return agent.agentInfo;
    },
    get authMethods() {
      return agent.authMethods;
    },
    authStatus: (...args) => agent.authStatus(...args),
    setMode: (...args) => agent.setMode(...args),
    newSession: (params) => session('newSession', params),
    loadSession: (params) => session('loadSession', params),
    resumeSession: (params) => session('resumeSession', params),
    prompt: (...args) => agent.prompt(...args),
    cancel: (...args) => agent.cancel(...args),
    close: () => agent.close(),
    alive: () => agent.alive(),
  };
}
