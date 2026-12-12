import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { client, methods, ndJsonStream, PROTOCOL_VERSION } from '../vendor/acp-sdk.mjs';

function plainUpdate(update) {
  if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
    return { text: update.content.text };
  if (update.sessionUpdate === 'tool_call')
    return {
      text: `\nused tool ${String(update.name || 'tool').replace(/[\r\n]/g, ' ')}\n`,
      kind: 'line',
    };
  if (update.sessionUpdate === 'usage_update')
    return { usage: { used: update.used, size: update.size, cost: update.cost ?? null } };
  return null;
}

export async function closeAgentProcess(connection, child) {
  connection.close();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  await exited;
}

export async function startAgent(config, cwd, onUpdate, permissionPolicy = () => false) {
  const child = spawn(config.command, config.args || [], {
    cwd,
    env: { ...process.env, ...(config.env || {}) },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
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
    connection.close();
    child.kill();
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
    async prompt(params) {
      return connection.agent.request(methods.agent.session.prompt, params);
    },
    async close() {
      await closeAgentProcess(connection, child);
    },
    alive: () => child.exitCode === null && child.signalCode === null && !connection.signal.aborted,
  };
}
