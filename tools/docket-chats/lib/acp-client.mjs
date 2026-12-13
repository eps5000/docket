import { execFile, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '../vendor/acp-sdk.mjs';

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

function plainUpdate(update) {
  if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
    return { text: update.content.text };
  if (update.sessionUpdate === 'tool_call')
    return {
      text: `\nused tool ${String(update.name || 'tool').replace(/[\r\n]/g, ' ')}\n`,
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
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      throw new Error('Agent process tree could not be stopped');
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

export async function startAgent(config, cwd, onUpdate, permissionPolicy = () => false) {
  const launch = resolveAgentCommand(config);
  const child = spawn(launch.command, launch.args, {
    cwd,
    env: { ...process.env, ...(config.env || {}) },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  }).catch(() => {
    throw new Error('Agent could not start');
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
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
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
      { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true },
    );
    if (init.protocolVersion !== PROTOCOL_VERSION)
      throw new Error('ACP protocol version unsupported');
  } catch (error) {
    try {
      await closeAgentProcess(connection, child);
    } catch {
      /* retain the initialize failure */
    }
    throw error;
  }
  return {
    capabilities: init.agentCapabilities || {},
    agentInfo: init.agentInfo || {},
    authMethods: init.authMethods || [],
    async authStatus() {
      return connection.agent.request(
        methods.agent.auth.status,
        {},
        {
          cancellationSignal: AbortSignal.timeout(5_000),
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
    async close() {
      await closeAgentProcess(connection, child);
    },
    alive: () => child.exitCode === null && child.signalCode === null && !connection.signal.aborted,
  };
}
