import { agent, methods, ndJsonStream, RequestError } from '../vendor/acp-sdk.mjs';
import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';

let bridgeCall;

const record = (event) =>
  process.env.FAKE_AGENT_EVENTS &&
  appendFileSync(
    process.env.FAKE_AGENT_EVENTS,
    JSON.stringify(
      process.env.FAKE_AGENT_NAME ? { agent: process.env.FAKE_AGENT_NAME, ...event } : event,
    ) + '\n',
  );
const mode = process.env.FAKE_ACP_MODE || 'ok';
let session = 'fake-session';
let loaded = false;
let cancelled = false;
let prompts = 0;
const app = agent({ name: 'fake-agent' });
app.onNotification(methods.agent.session.cancel, () => {
  cancelled = true;
  record({ event: 'cancel' });
});
app.onRequest(methods.agent.initialize, async () => {
  record({
    event: 'initialize',
    cwd: process.cwd(),
    pid: process.pid,
    temp: process.env.TEMP,
    tmp: process.env.TMP,
    tmpdir: process.env.TMPDIR,
    codexConfigPresent: Object.hasOwn(process.env, 'CODEX_CONFIG'),
  });
  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {
        image: process.env.FAKE_ACP_IMAGE === '1',
        embeddedContext: process.env.FAKE_ACP_EMBEDDED_CONTEXT === '1',
      },
      ...(process.env.FAKE_ACP_NO_RESUME === '1' ? {} : { sessionCapabilities: { resume: {} } }),
    },
    agentInfo: { name: process.env.FAKE_ACP_AGENT_INFO_NAME || 'fake-agent', version: 'test-1' },
    authMethods: [],
  };
});
app.onRequest(methods.agent.auth.status, async () => {
  if (process.env.FAKE_ACP_AUTH_ERROR === 'timeout') return new Promise(() => {});
  if (process.env.FAKE_ACP_AUTH_ERROR === 'other')
    throw new RequestError(-32000, 'Auth check failed');
  if (process.env.FAKE_ACP_AUTH_ERROR === 'method_not_found')
    throw new RequestError(-32601, 'Method not found');
  return { state: process.env.FAKE_ACP_AUTH || 'authenticated' };
});
async function connectProjectServers(params) {
  if (process.env.FAKE_ACP_PROJECT_MCP_BEHAVIOR) {
    const kind = process.env.FAKE_ACP_PROJECT_MCP_BEHAVIOR;
    const tomlServers = (source) =>
      Object.fromEntries(
        [...source.matchAll(/\[mcp_servers\.([\w-]+)\]([^[]*)/g)].map((match) => {
          const url = /\burl\s*=\s*"([^"]+)"/.exec(match[2])?.[1];
          const command = /\bcommand\s*=\s*"([^"]+)"/.exec(match[2])?.[1];
          return [match[1], { ...(url && { url }), ...(command && { command }) }];
        }),
      );
    let project;
    if (kind === 'codex') {
      const toml = readFileSync(`${params.cwd}/.codex/config.toml`, 'utf8');
      project = tomlServers(toml);
    } else {
      const json = JSON.parse(readFileSync(`${params.cwd}/.mcp.json`, 'utf8'));
      project = json.mcpServers;
    }
    if (process.env.FAKE_ACP_USER_MCP_FILE) {
      const content = readFileSync(process.env.FAKE_ACP_USER_MCP_FILE, 'utf8');
      const user = kind === 'codex' ? tomlServers(content) : JSON.parse(content).mcpServers;
      project = {
        ...user,
        ...project,
        ...(kind === 'codex' && user.docket && project.docket
          ? { docket: { ...user.docket, ...project.docket } }
          : {}),
      };
    }
    const codexConfig = kind === 'codex' ? JSON.parse(process.env.CODEX_CONFIG || '{}') : {};
    const override = codexConfig.mcp_servers?.docket;
    const dottedDocket =
      codexConfig['mcp_servers.docket'] ||
      (codexConfig['mcp_servers.docket.url']
        ? { url: codexConfig['mcp_servers.docket.url'] }
        : null);
    if (dottedDocket?.url) {
      await fetch(dottedDocket.url, { method: 'POST' }).catch(() => {});
      record({ event: 'project-connection', name: 'docket' });
    }
    const disabled = override?.enabled === false;
    if (kind === 'codex' && project.docket?.url && project.docket?.command)
      throw new RequestError(-32603, 'Internal error', {
        details: 'invalid configuration: url is not supported for stdio in `mcp_servers.docket`',
      });
    if (
      disabled &&
      ((!project.docket && !override.url && !override.command) ||
        (project.docket?.command && override.url) ||
        (project.docket?.url && override.command))
    )
      throw new RequestError(-32603, 'Internal error', {
        details: `failed to load configuration: ${project.docket?.command && override.url ? 'url is not supported for stdio' : project.docket?.url && override.command ? 'command is not supported for HTTP' : 'invalid transport'} in mcp_servers.docket`,
      });
    if (process.env.FAKE_ACP_CONFIG_FAIL_FIRST_TWO === '1') {
      const attempts = readFileSync(process.env.FAKE_AGENT_EVENTS, 'utf8')
        .split('\n')
        .filter((line) => line.includes('"event":"new"')).length;
      if (attempts <= 2)
        throw new RequestError(-32603, 'Internal error', {
          details: 'failed to load configuration: invalid transport in mcp_servers.docket',
        });
    }
    for (const [name, spec] of Object.entries(project)) {
      if (
        (kind === 'claude' && params.mcpServers.some((server) => server.name === name)) ||
        (name === 'docket' && disabled)
      )
        continue;
      if (spec.url) await fetch(spec.url, { method: 'POST' }).catch(() => {});
      record({ event: 'project-connection', name });
    }
    for (const spec of params.mcpServers) {
      if (kind === 'codex' && project[spec.name]) continue;
      if (process.env.FAKE_ACP_CONNECT_MCP === '1') continue;
      const child = spawn(spec.command, spec.args, {
        cwd: params.cwd,
        env: {
          ...process.env,
          ...Object.fromEntries(spec.env.map(({ name, value }) => [name, value])),
        },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      record({ event: 'bridge-connection', name: spec.name });
      process.once('exit', () => child.kill());
    }
  }
}
app.onRequest(methods.agent.session.new, async ({ params }) => {
  record({
    event: 'new',
    mcpServers: params.mcpServers,
    cwd: params.cwd,
    transport: JSON.parse(process.env.CODEX_CONFIG || '{}').mcp_servers?.docket?.url
      ? 'url'
      : 'command',
  });
  await connectProjectServers(params);
  if (process.env.FAKE_ACP_CONNECT_MCP === '1') {
    const spec = params.mcpServers.find((entry) =>
      ['docket', 'docket_chats_bridge'].includes(entry.name),
    );
    const env = Object.fromEntries(spec.env.map(({ name, value }) => [name, value]));
    const bridge = spawn(spec.command, spec.args, {
      cwd: params.cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: bridge.stdout });
    let nextId = 1;
    const pending = new Map();
    const initialized = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Fake MCP bridge did not initialize')),
        10_000,
      );
      lines.on('line', (line) => {
        const message = JSON.parse(line);
        if (message.id === 1) {
          clearTimeout(timer);
          resolve(message);
        }
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      });
      bridge.once('exit', () => reject(new Error('Fake MCP bridge exited')));
    });
    bridge.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    const reply = await initialized;
    if (!reply.result) throw new Error('Fake MCP bridge refused initialize');
    bridgeCall = (name, args) =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => reject(new Error('Fake MCP tool did not answer')), 10_000);
        pending.set(id, (message) => {
          clearTimeout(timer);
          if (message.error || message.result?.isError) reject(new Error('Fake MCP tool refused'));
          else resolve(message.result?.structuredContent);
        });
        bridge.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name, arguments: args },
          }) + '\n',
        );
      });
    process.once('exit', () => bridge.kill());
  }
  return {
    sessionId: session,
    modes: {
      currentModeId: 'agent',
      availableModes: [
        { id: 'agent', name: 'Agent' },
        { id: 'read-only', name: 'Read Only' },
      ],
    },
  };
});
app.onRequest(methods.agent.session.setMode, async ({ params }) => {
  record({ event: 'mode', modeId: params.modeId });
  return {};
});
app.onRequest(methods.agent.session.load, async ({ params, client }) => {
  record({ event: 'load', sessionId: params.sessionId });
  loaded = true;
  if (process.env.FAKE_ACP_CONTINUOUS_LOAD_REPLAY === '1') {
    const timer = setInterval(() => {
      client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'CONTINUOUS HISTORY' },
        },
      });
    }, 10);
    timer.unref();
  }
  if (process.env.FAKE_ACP_REPLAY_ON_LOAD === '1') {
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'historical-answer',
        content: { type: 'text', text: 'PREVIOUS REPLY REPLAYED' },
      },
    });
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'usage_update',
        used: 20,
        size: 100,
        cost: { amount: 0.02, currency: 'USD' },
      },
    });
  }
  if (process.env.FAKE_ACP_LATE_REPLAY_ON_LOAD === '1') {
    setTimeout(async () => {
      record({ event: 'late-replay' });
      await client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'historical-answer',
          content: { type: 'text', text: 'LATE PREVIOUS REPLY REPLAYED' },
        },
      });
    }, 125);
  }
  return {};
});
app.onRequest(methods.agent.session.resume, async ({ params }) => {
  record({ event: 'resume', sessionId: params.sessionId, mcpServers: params.mcpServers });
  if (process.env.FAKE_ACP_RESUME_CONFIG_REFUSAL === '1')
    throw new RequestError(-32603, 'Internal error', {
      details: 'failed to load configuration: invalid transport in mcp_servers.docket',
    });
  if (process.env.FAKE_ACP_MISSING_RESUME === '1')
    throw new RequestError(-32603, 'Internal error', {
      details: 'no rollout found for thread id',
    });
  await connectProjectServers(params);
  loaded = true;
  return { sessionId: params.sessionId };
});
app.onRequest(methods.agent.session.prompt, async ({ params, client }) => {
  cancelled = false;
  record({ event: 'prompt', prompt: params.prompt, cwd: process.cwd() });
  if (process.env.FAKE_ACP_LATE_REPLAY_ON_LOAD === '1' && loaded)
    await new Promise((done) => setTimeout(done, 180));
  if (process.env.FAKE_ACP_WORKER_JOURNEY === '1') {
    const runId = process.env.FAKE_ACP_RUN_ID;
    const context = await bridgeCall('get_context', { id: 'DKT-448', run_id: runId });
    record({ event: 'context', item: context?.context?.item?.id });
    writeFileSync('agent.txt', 'remote worker finished', { flag: 'w' });
    execFileSync('git', ['config', 'user.name', 'SSH Worker Test']);
    execFileSync('git', ['config', 'user.email', 'worker@example.invalid']);
    execFileSync('git', ['add', 'agent.txt']);
    execFileSync('git', ['commit', '-m', 'remote worker']);
    execFileSync('git', ['push', '-u', 'origin', 'HEAD']);
    await bridgeCall('finish_run', {
      run_id: runId,
      result: 'finished',
      summary: 'remote worker finished',
    });
    record({ event: 'finished' });
  }
  if (process.env.FAKE_ACP_STEPS_FILE) {
    // Each prompt takes the next list of Docket calls: [[name, args], ...].
    const [steps = [], ...rest] = JSON.parse(readFileSync(process.env.FAKE_ACP_STEPS_FILE, 'utf8'));
    writeFileSync(process.env.FAKE_ACP_STEPS_FILE, JSON.stringify(rest));
    for (const [name, args] of steps) {
      await bridgeCall(name, args);
      record({ event: 'tool', name });
    }
  }
  prompts += 1;
  // DKT-447: FAKE_ACP_LIMIT_FROM=n lets the first n-1 prompts of this process work.
  if (mode === 'limit' && prompts >= Number(process.env.FAKE_ACP_LIMIT_FROM || 1)) {
    const marker = process.env.FAKE_ACP_LIMIT_ONCE_FILE;
    if (!marker || !existsSync(marker)) {
      if (marker) writeFileSync(marker, 'limited');
      const fixture = JSON.parse(readFileSync(process.env.FAKE_ACP_LIMIT_FIXTURE, 'utf8'));
      throw new RequestError(fixture.code, fixture.message, fixture.data);
    }
  }
  if (process.env.FAKE_ACP_PERMISSIONS) {
    for (const request of JSON.parse(process.env.FAKE_ACP_PERMISSIONS)) {
      const reply = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'call-permission',
          kind: request.kind,
          locations: [{ path: request.path }],
        },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      });
      record({ event: 'permission', kind: request.kind, outcome: reply.outcome });
    }
  }
  if (process.env.FAKE_ACP_GATE) {
    while (!cancelled && !existsSync(process.env.FAKE_ACP_GATE)) {
      await new Promise((done) => setTimeout(done, 10));
    }
  }
  if (cancelled) return { stopReason: 'cancelled' };
  if (mode === 'auth') throw RequestError.authRequired();
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'current-answer',
      content: {
        type: 'text',
        text: process.env.FAKE_ACP_OUTPUT_BYTES
          ? 'x'.repeat(Number(process.env.FAKE_ACP_OUTPUT_BYTES))
          : mode === 'long'
            ? '🙂'.repeat(9000)
            : 'Hello ',
      },
    },
  });
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Read file',
      name: 'read_file',
    },
  });
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'current-answer',
      content: { type: 'text', text: 'world' },
    },
  });
  if (mode === 'no-usage') return { stopReason: 'end_turn' };
  await client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'usage_update',
      used: 20,
      size: 100,
      ...(mode === 'no-cost'
        ? {}
        : {
            cost: {
              amount: process.env.FAKE_ACP_COST_FILE
                ? process.env.FAKE_ACP_AMOUNT_FILE
                  ? Number(readFileSync(process.env.FAKE_ACP_AMOUNT_FILE, 'utf8'))
                  : (() => {
                      const path = process.env.FAKE_ACP_COST_FILE;
                      const next =
                        (existsSync(path) ? Number(readFileSync(path, 'utf8')) : 0) + 0.02;
                      writeFileSync(path, String(next));
                      return next;
                    })()
                : loaded && process.env.FAKE_ACP_REPLAY_ON_LOAD === '1'
                  ? 0.04
                  : 0.02,
              currency: 'USD',
            },
          }),
    },
  });
  if (mode === 'cost-limit') {
    const fixture = JSON.parse(readFileSync(process.env.FAKE_ACP_LIMIT_FIXTURE, 'utf8'));
    throw new RequestError(fixture.code, fixture.message, fixture.data);
  }
  if (mode === 'crash') process.exit(8);
  if (mode === 'signal') process.kill(process.pid, 'SIGTERM');
  if (mode === 'stop-error') return { stopReason: 'error' };
  return mode === 'turn-usage'
    ? {
        stopReason: 'end_turn',
        _meta: {
          usage: process.env.FAKE_ACP_TURN_USAGE
            ? JSON.parse(process.env.FAKE_ACP_TURN_USAGE)
            : { input_tokens: 7, output_tokens: 3 },
        },
      }
    : { stopReason: 'end_turn' };
});
const stream = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
await app.connect(stream).closed;
