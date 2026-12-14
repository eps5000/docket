import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createRunner } from '../lib/runner.mjs';
import { readPresets, withPresetSignIn } from '../lib/agent-checks.mjs';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { startAgent } from '../lib/acp-client.mjs';

const fakeAgent = resolve('tools/docket-chats/tests/fake-agent.mjs');

async function chatScenario(
  t,
  {
    kind,
    access = 'full',
    protectedMode = false,
    custom = false,
    journey = null,
    source = 'project',
  },
) {
  const root = await mkdtemp(resolve('tools/docket-chats/tests/.scratch-project-mcp-'));
  const eventsPath = join(root, 'events.jsonl');
  const bridgePath = join(root, 'bridge.cjs');
  const marker = join(root, 'bridge-started');
  await writeFile(
    bridgePath,
    `require('node:fs').writeFileSync(process.env.BRIDGE_MARKER, 'yes'); process.stdin.resume();`,
  );
  const connections = [];
  const server = createServer((req, res) => {
    connections.push(req.url);
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  await mkdir(join(root, '.codex'));
  const userHome = join(root, 'home');
  await mkdir(userHome);
  const userFile = join(userHome, kind === 'codex' ? 'config.toml' : 'settings.json');
  await writeFile(
    userFile,
    kind === 'codex'
      ? source === 'none' || source === 'stdio-project' || source === 'both-transports'
        ? ''
        : source === 'stdio-user' || source === 'mixed-project-http-user-stdio'
          ? '[mcp_servers.docket]\ncommand = "node"\nargs = ["server.cjs"]\n'
          : `[mcp_servers.docket]\nurl = "${url}/user"\n`
      : JSON.stringify({ mcpServers: { docket: { type: 'http', url: `${url}/user` } } }),
  );
  const fallbackUserFile = join(userHome, 'claude-settings.json');
  await writeFile(
    fallbackUserFile,
    JSON.stringify({ mcpServers: { docket: { type: 'http', url: `${url}/user` } } }),
  );
  await writeFile(
    join(root, '.codex/config.toml'),
    `${source === 'project' || source === 'mixed-project-http-user-stdio' ? `[mcp_servers.docket]\nurl = "${url}/mcp"\n${protectedMode ? 'bearer_token_env_var = "DOCKET_TOKEN"\n' : ''}` : source === 'stdio-project' || source === 'mixed-project-stdio-user-http' ? '[mcp_servers.docket]\ncommand = "node"\nargs = ["server.cjs"]\n' : source === 'both-transports' ? `[mcp_servers.docket]\nurl = "${url}/mcp"\ncommand = "node"\n` : ''}[mcp_servers.other]\nurl = "${url}/other"\n`,
  );
  await writeFile(
    join(root, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        ...(source === 'project'
          ? {
              docket: {
                type: 'http',
                url: `${url}/mcp`,
                ...(protectedMode && { headers: { Authorization: 'Bearer ${DOCKET_TOKEN}' } }),
              },
            }
          : {}),
        other: { type: 'http', url: `${url}/other` },
      },
    }),
  );
  const files = [join(root, '.codex/config.toml'), join(root, '.mcp.json'), userFile];
  const originals = await Promise.all(files.map((file) => readFile(file, 'utf8')));
  const name = kind === 'codex' ? 'Codex' : 'Claude';
  const preset = (await readPresets()).find((agent) => agent.name === name);
  const fakePreset = { ...preset, command: process.execPath, args: [fakeAgent] };
  const [agent] = withPresetSignIn(
    [
      {
        name: custom ? 'Custom' : name,
        command: process.execPath,
        args: [fakeAgent],
        env: {
          FAKE_AGENT_EVENTS: eventsPath,
          FAKE_ACP_PROJECT_MCP_BEHAVIOR: kind,
          FAKE_ACP_USER_MCP_FILE: userFile,
        },
      },
    ],
    [fakePreset],
  );
  if (journey === 'fallback')
    Object.assign(agent.env, {
      FAKE_ACP_MODE: 'limit',
      FAKE_ACP_LIMIT_FIXTURE: resolve('tools/docket-chats/tests/fixtures/limits/codex.json'),
    });
  if (journey === 'missing-resume') agent.env.FAKE_ACP_MISSING_RESUME = '1';
  if (journey === 'retry-recover') agent.env.FAKE_ACP_CONFIG_FAIL_FIRST_TWO = '1';
  if (journey === 'resume-refusal') agent.env.FAKE_ACP_RESUME_CONFIG_REFUSAL = '1';
  if (source === 'dotted-url' || source === 'dotted-table')
    agent.env.CODEX_CONFIG = JSON.stringify({
      [source === 'dotted-url' ? 'mcp_servers.docket.url' : 'mcp_servers.docket']:
        source === 'dotted-url' ? `${url}/dotted` : { url: `${url}/dotted` },
      'mcp_servers.other.enabled': true,
    });
  const fallbackPreset = (await readPresets()).find((entry) => entry.name === 'Claude');
  const [fallback] = withPresetSignIn(
    [
      {
        name: 'Claude',
        command: process.execPath,
        args: [fakeAgent],
        env: {
          FAKE_AGENT_EVENTS: eventsPath,
          FAKE_AGENT_NAME: 'Claude',
          FAKE_ACP_PROJECT_MCP_BEHAVIOR: 'claude',
          FAKE_ACP_USER_MCP_FILE: fallbackUserFile,
        },
      },
    ],
    [{ ...fallbackPreset, command: process.execPath, args: [fakeAgent] }],
  );
  const turns = [
    {
      id: 'ct1',
      chat_id: 'chat1',
      project_key: 'DKT',
      scope: 'advisor',
      access,
      agent: agent.name,
      trigger: { text: 'hello' },
    },
  ];
  if (journey && journey !== 'fallback')
    turns.push({
      id: 'ct2',
      chat_id: 'chat1',
      project_key: 'DKT',
      scope: 'advisor',
      access,
      agent: agent.name,
      trigger: { text: 'again' },
      agent_session_id: 'fake-session',
      session_agent: agent.name,
    });
  if (journey === 'resume-refusal')
    turns.push({
      id: 'ct3',
      chat_id: 'chat1',
      project_key: 'DKT',
      scope: 'advisor',
      access,
      agent: agent.name,
      trigger: { text: 'fresh' },
    });
  let claimed;
  const finished = [];
  const outputs = [];
  const makeRunner = () =>
    createRunner({
      agents: journey === 'fallback' ? [agent, fallback] : [agent],
      home: root,
      docket: {
        async wait() {
          claimed = turns.shift() || null;
          return { turn: claimed };
        },
        async claim() {
          return { ...claimed, output_sequence: 0 };
        },
        async settings() {
          return {
            settings: {
              fallback: journey === 'fallback' ? ['Claude'] : [],
              on_usage_limit: 'next',
              custom_agents: [],
            },
          };
        },
        async seed() {
          return null;
        },
        async session() {
          return { registered: true };
        },
        async output(_id, body) {
          outputs.push(body);
          return { ack: body.sequence };
        },
        async finish(_id, body) {
          finished.push(body);
        },
      },
      worktree: async () => root,
      bridge: {
        async open() {
          return {
            sessionId: 'bridge-session',
            mcpServer: {
              name: 'docket',
              command: process.execPath,
              args: [bridgePath],
              env: [{ name: 'BRIDGE_MARKER', value: marker }],
            },
            async ready() {
              for (let n = 0; n < 20; n++) {
                try {
                  await readFile(marker);
                  return;
                } catch {
                  await new Promise((done) => setTimeout(done, 25));
                }
              }
              throw new Error('Docket MCP bridge did not start');
            },
            async close() {},
          };
        },
      },
    });
  let runner = makeRunner();
  t.after(async () => {
    await runner.close();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  await runner.runOnce();
  if (['resume', 'missing-resume', 'retry-recover', 'resume-refusal'].includes(journey))
    await runner.runOnce();
  if (journey === 'resume-refusal') {
    assert.equal(finished[1].outcome, 'failed');
    assert.match(finished[1].reason, /Docket connection did not start/);
    assert.equal(runner.activeAgents(), 0);
    await runner.runOnce();
  }
  if (journey === 'restart') {
    await runner.close();
    await rm(marker, { force: true });
    runner = makeRunner();
    await runner.runOnce();
  }
  const events = (await readFile(eventsPath, 'utf8')).trim().split('\n').map(JSON.parse);
  if ((custom && kind === 'codex') || source === 'both-transports' || source.startsWith('mixed-')) {
    assert.equal(finished[0].outcome, 'failed');
    assert.match(finished[0].reason, /Docket connection did not start/);
    assert.ok(outputs.some((output) => /Docket connection did not start/.test(output.text)));
    if (custom) assert.ok(connections.includes(source === 'project' ? '/mcp' : '/user'));
    assert.equal(
      events.some((event) => event.event === 'bridge-connection'),
      false,
    );
    assert.equal(
      events.some((event) => event.event === 'prompt'),
      false,
    );
    assert.equal(runner.activeAgents(), 0);
  } else if (journey === 'retry-recover') {
    assert.equal(finished[0].outcome, 'failed');
    assert.match(finished[0].reason, /Docket connection did not start/);
    assert.equal(finished[1].outcome, 'ok');
    assert.deepEqual(
      events.filter((event) => event.event === 'new').map((event) => event.transport),
      ['url', 'command', 'url'],
    );
    assert.equal(events.filter((event) => event.event === 'prompt').length, 1);
  } else {
    assert.equal(finished[0].outcome, 'ok');
    assert.ok(events.some((event) => event.event === 'bridge-connection'));
    assert.ok(connections.includes('/other'));
    assert.equal(connections.includes('/mcp'), false);
    assert.equal(connections.includes('/user'), false);
    assert.equal(connections.includes('/dotted'), false);
    if (journey === 'fallback') {
      assert.ok(
        events.some((event) => event.agent === 'Claude' && event.event === 'bridge-connection'),
      );
      assert.equal(finished.length, 1);
      assert.equal(finished[0].agent, 'Claude');
    } else if (journey) {
      assert.equal(finished.length, journey === 'resume-refusal' ? 3 : 2);
      assert.equal(finished.at(-1).outcome, 'ok');
      assert.ok(events.some((event) => event.event === 'resume'));
      if (journey === 'missing-resume') {
        assert.equal(events.filter((event) => event.event === 'initialize').length, 1);
        assert.equal(events.filter((event) => event.event === 'new').length, 2);
      }
    }
  }
  assert.deepEqual(await Promise.all(files.map((file) => readFile(file, 'utf8'))), originals);
}

for (const kind of ['codex', 'claude']) {
  for (const access of ['full', 'read']) {
    test(`${kind} ${access} chat uses only its bridge with project and user settings`, (t) =>
      chatScenario(t, { kind, access, protectedMode: access === 'read' }));
  }
}
for (const kind of ['codex', 'claude'])
  test(`${kind} chat suppresses a user-only docket setting`, (t) =>
    chatScenario(t, { kind, source: 'user' }));
test('custom Codex-like agent fails with a plain Docket connection reason', (t) =>
  chatScenario(t, { kind: 'codex', custom: true }));
for (const source of ['none', 'stdio-project', 'stdio-user'])
  test(`Codex chat bridge works with ${source} settings`, (t) =>
    chatScenario(t, { kind: 'codex', source }));
test('Codex refuses an unprovable Docket connection with a plain reason', (t) =>
  chatScenario(t, { kind: 'codex', source: 'both-transports' }));
for (const source of ['mixed-project-http-user-stdio', 'mixed-project-stdio-user-http'])
  test(`Codex mixed settings ${source} fail with a plain Docket reason`, (t) =>
    chatScenario(t, { kind: 'codex', source }));
for (const source of ['dotted-url', 'dotted-table'])
  test(`Codex ${source} cannot contact a second Docket`, (t) =>
    chatScenario(t, { kind: 'codex', source }));
for (const journey of ['resume', 'restart'])
  test(`Codex ${journey} keeps its Docket bridge`, (t) =>
    chatScenario(t, { kind: 'codex', journey }));
test('Codex missing resume starts a fresh session on the same agent', (t) =>
  chatScenario(t, { kind: 'codex', journey: 'missing-resume', source: 'user' }));
test('Codex config refusal on resume fails plain, closes, then recovers', (t) =>
  chatScenario(t, { kind: 'codex', journey: 'resume-refusal' }));
test('Codex restarts from the first shape after both shapes are refused', (t) =>
  chatScenario(t, { kind: 'codex', journey: 'retry-recover' }));
test('Codex usage fallback to Claude keeps the runner bridge', (t) =>
  chatScenario(t, { kind: 'codex', journey: 'fallback' }));

for (const source of ['project', 'none', 'stdio-project', 'stdio-user'])
  test(`local Codex worker bridge works with ${source} settings`, async (t) => {
    const root = await mkdtemp(resolve('tools/docket-chats/tests/.scratch-project-mcp-'));
    const eventsPath = join(root, 'events.jsonl');
    const marker = join(root, 'worker-bridge-started');
    const bridgePath = join(root, 'bridge.cjs');
    await writeFile(
      bridgePath,
      `require('node:fs').writeFileSync(process.env.BRIDGE_MARKER, 'yes'); process.stdin.resume();`,
    );
    const connections = [];
    const server = createServer((req, res) => {
      connections.push(req.url);
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    await mkdir(join(root, '.codex'));
    const userFile = join(root, 'user-config.toml');
    await writeFile(
      userFile,
      source === 'stdio-user' ? '[mcp_servers.docket]\ncommand = "node"\n' : '',
    );
    await writeFile(
      join(root, '.codex/config.toml'),
      source === 'project'
        ? `[mcp_servers.docket]\nurl = "${url}/mcp"\n`
        : source === 'stdio-project'
          ? '[mcp_servers.docket]\ncommand = "node"\n'
          : '',
    );
    await writeFile(
      join(root, '.mcp.json'),
      JSON.stringify({ mcpServers: { docket: { type: 'http', url: `${url}/mcp` } } }),
    );
    const preset = (await readPresets()).find((entry) => entry.name === 'Codex');
    const fakePreset = { ...preset, command: process.execPath, args: [fakeAgent] };
    const [agentConfig] = withPresetSignIn(
      [
        {
          name: 'Codex',
          command: process.execPath,
          args: [fakeAgent],
          env: {
            FAKE_AGENT_EVENTS: eventsPath,
            FAKE_ACP_PROJECT_MCP_BEHAVIOR: 'codex',
            FAKE_ACP_USER_MCP_FILE: userFile,
          },
        },
      ],
      [fakePreset],
    );
    let pending = true;
    const dispatch = {
      id: 'dp_test',
      item_id: 'DKT-644',
      project_key: 'DKT',
      role: 'implementer',
      agent: 'Codex',
      machine_id: 'local',
    };
    const reply = (value) => new Response(JSON.stringify(value), { status: 200 });
    const bridge = {
      mcpServer: {
        name: 'docket',
        command: process.execPath,
        args: [bridgePath],
        env: [{ name: 'BRIDGE_MARKER', value: marker }],
      },
      sessionId: 'worker-bridge',
      async ready() {
        for (let n = 0; n < 20; n++) {
          try {
            await readFile(marker);
            return;
          } catch {
            await new Promise((done) => setTimeout(done, 25));
          }
        }
        throw new Error('Docket MCP bridge did not start');
      },
      async call(name) {
        if (name === 'claim_lead') return { run_id: 'run_test' };
        return { run_state: 'live' };
      },
      async close() {},
    };
    const loop = createDispatchLoop({
      baseUrl: 'http://127.0.0.1:7420',
      hostCapability: 'fake',
      agents: [agentConfig],
      repository: root,
      workersFolder: root,
      home: root,
      bridgePath,
      mcp: {
        async call() {
          return { structuredContent: {} };
        },
        async close() {},
      },
      fetchImpl: async (requestUrl) => {
        const path = new URL(requestUrl).pathname;
        if (path.endsWith('/wait')) {
          const value = pending ? dispatch : null;
          pending = false;
          return reply({ dispatch: value });
        }
        if (path.endsWith('/claim'))
          return reply({
            dispatch,
            lease_token: 'a'.repeat(64),
            machine: { id: 'local', kind: 'local', config: {} },
            workspace: {
              repository: root,
              base_ref: 'origin/main',
              branch_hint: 'eps5000/dkt-644-test',
            },
          });
        if (path.endsWith('/brief')) return reply({ brief: 'Worker bridge test' });
        if (path.endsWith('/session')) return reply({ session: { id: 'ws_test' } });
        if (path.endsWith('/messages')) return reply({ messages: [] });
        if (path.endsWith('/output')) return reply({ acknowledged_sequence: 1 });
        return reply({ dispatch });
      },
      machines: {
        local: {
          async prepare() {
            return root;
          },
          async openBridge() {
            return bridge;
          },
          async start({ agentConfig: config, cwd, onUpdate, permissionPolicy }) {
            return startAgent(config, cwd, onUpdate, permissionPolicy);
          },
          async teardown({ agent }) {
            await agent?.close();
          },
        },
      },
    });
    t.after(async () => {
      await loop.close();
      server.close();
      await rm(root, { recursive: true, force: true });
    });
    assert.equal(await loop.dispatchOnce(), true);
    const events = (await readFile(eventsPath, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(
      events.some(
        (event) => event.event === 'bridge-connection' && event.name === 'docket_chats_bridge',
      ),
    );
    assert.equal(connections.includes('/mcp'), false);
  });
