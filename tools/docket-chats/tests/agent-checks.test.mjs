import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  readPresets,
  withPresetSignIn,
  checkAgents,
  nodeRequirementReason,
  signInStep,
} from '../lib/agent-checks.mjs';
import { createRunner } from '../lib/runner.mjs';
import { resolveAgentCommand, agentConfigVariant } from '../lib/acp-client.mjs';
import { existsSync } from 'node:fs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');

test('Claude and Codex pinned presets plus a user agent get ACP checks and heartbeat states', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-agent-checks-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const presets = await readPresets();
  const fakeNode = join(root, 'node.exe');
  const fakeNpx = join(root, 'node_modules', 'npm', 'bin', 'npx-cli.js');
  await mkdir(join(root, 'node_modules', 'npm', 'bin'), { recursive: true });
  await writeFile(fakeNpx, '');
  assert.deepEqual(
    presets.map(({ name }) => name),
    ['Claude', 'Codex'],
  );
  for (const preset of presets) {
    assert.equal(preset.command, 'npx');
    assert.match(
      preset.args.join(' '),
      /@agentclientprotocol\/(claude-agent-acp|codex-acp)@\d+\.\d+\.\d+/,
    );
    const launch = resolveAgentCommand(preset, 'win32', fakeNode);
    assert.equal(launch.command, fakeNode);
    assert.ok(existsSync(launch.args[0]), 'Windows npx JS entry must exist');
    assert.deepEqual(launch.args.slice(1), preset.args);
    if (process.platform === 'win32')
      assert.ok(existsSync(resolveAgentCommand(preset, 'win32', process.execPath).args[0]));
    for (const platform of ['win32', 'linux']) {
      const step = signInStep(preset, platform);
      const command = platform === 'win32' ? 'npx.cmd' : 'npx';
      assert.ok(step.includes(`${command} ${[...preset.args, ...preset.sign_in_args].join(' ')}`));
      assert.ok(step.length <= 160);
      assert.doesNotMatch(step, /run: (?:claude|codex)\b/i);
    }
  }
  const agents = presets.map((agent, i) => ({
    ...agent,
    sign_in: signInStep(agent),
    command: process.execPath,
    args: [fixture],
    env: {
      FAKE_AGENT_EVENTS: join(root, `${i}.jsonl`),
      FAKE_ACP_AUTH: i ? 'unauthenticated' : 'authenticated',
    },
  }));
  agents.push({
    name: 'Custom',
    command: process.execPath,
    args: [fixture],
    env: {
      FAKE_AGENT_EVENTS: join(root, 'custom.jsonl'),
      FAKE_ACP_AUTH: 'not_required',
    },
  });
  const states = await checkAgents(agents, root);
  assert.deepEqual(
    states.map(({ name, starts, signed_in }) => [name, starts, signed_in]),
    [
      ['Claude', true, true],
      ['Codex', true, false],
      ['Custom', true, true],
    ],
  );
  assert.ok(states.every(({ version }) => version === 'test-1'));
  assert.equal(states[1].sign_in, signInStep(presets[1]));
  for (const path of ['0.jsonl', '1.jsonl', 'custom.jsonl'])
    assert.match(await readFile(join(root, path), 'utf8'), /"event":"initialize"/);
  let heartbeat;
  const runner = createRunner({
    agents,
    repository: root,
    docket: {
      heartbeat: async (body) => {
        heartbeat = body;
      },
    },
    worktree: () => root,
    bridge: {},
  });
  await runner.heartbeatRunner();
  assert.deepEqual(
    heartbeat.agents.map(({ name, starts, signed_in }) => [name, starts, signed_in]),
    [
      ['Claude', true, true],
      ['Codex', true, false],
      ['Custom', true, true],
    ],
  );
  assert.equal(heartbeat.agents[1].sign_in, signInStep(presets[1]));
});

test('a missing command reports unavailable without leaking command text', async () => {
  const states = await checkAgents(
    [{ name: 'Missing', command: 'missing-private-command' }],
    tmpdir(),
  );
  assert.deepEqual(
    states.map(({ name, starts, signed_in }) => [name, starts, signed_in]),
    [['Missing', false, false]],
  );
  assert.doesNotMatch(JSON.stringify(states), /missing-private-command/);
  assert.equal(states[0].reason, 'Agent command was not found');
});

test('an exact older installed preset gains its step without changing custom commands', async () => {
  const presets = await readPresets();
  const older = presets.map(
    ({ sign_in_args: _args, cost_resets_on_process_start: _cost, ...agent }) => agent,
  );
  older[0].sign_in = 'Run claude auth login in PowerShell.';
  older[1].sign_in = 'Run codex login in PowerShell.';
  const custom = { name: 'Codex', command: 'my-agent', args: ['--acp'] };
  const merged = withPresetSignIn([...older, custom], presets);
  assert.equal(signInStep(merged[0], 'win32'), signInStep(presets[0], 'win32'));
  assert.equal(signInStep(merged[1], 'win32'), signInStep(presets[1], 'win32'));
  assert.equal(merged[0].sign_in, undefined);
  assert.equal(merged[1].sign_in, undefined);
  assert.equal(merged[2].sign_in, undefined);
  assert.equal(merged[0].cost_resets_on_process_start, true);
  assert.equal(merged[1].cost_resets_on_process_start, undefined);
  assert.equal(merged[2].cost_resets_on_process_start, undefined);
});

test('Codex preset isolates its bridge and retains other session config', async () => {
  const presets = await readPresets();
  const codex = presets.find((entry) => entry.name === 'Codex');
  const [shipped, custom] = withPresetSignIn(
    [
      {
        name: codex.name,
        command: codex.command,
        args: codex.args,
        env: {
          CODEX_CONFIG: JSON.stringify({
            features: { example: true },
            mcp_servers: {
              other: { url: 'http://127.0.0.1:1/mcp' },
              docket: { url: 'http://127.0.0.1:2/mcp' },
            },
          }),
        },
      },
      { name: 'Codex', command: 'my-agent', args: ['--acp'] },
    ],
    presets,
  );
  assert.equal(shipped.bridge_server_name, 'docket_chats_bridge');
  assert.deepEqual(
    JSON.parse(agentConfigVariant(shipped, shipped.config_env_json).env.CODEX_CONFIG),
    {
      features: { example: true },
      mcp_servers: {
        other: { url: 'http://127.0.0.1:1/mcp' },
        docket: { enabled: false, url: 'http://127.0.0.1:9/mcp' },
      },
    },
  );
  assert.deepEqual(
    JSON.parse(agentConfigVariant(shipped, shipped.config_env_json_fallback).env.CODEX_CONFIG),
    {
      features: { example: true },
      mcp_servers: {
        other: { url: 'http://127.0.0.1:1/mcp' },
        docket: { enabled: false, command: 'none' },
      },
    },
  );
  assert.equal(custom.bridge_server_name, undefined);
  assert.equal(custom.env, undefined);
});

test('Codex preset clears dotted docket keys and keeps other dotted settings', async () => {
  const preset = (await readPresets()).find((entry) => entry.name === 'Codex');
  for (const dotted of [
    { 'mcp_servers.docket.url': 'http://127.0.0.1:2/mcp' },
    { 'mcp_servers.docket': { url: 'http://127.0.0.1:2/mcp' } },
  ]) {
    const config = agentConfigVariant(
      {
        ...preset,
        env: { CODEX_CONFIG: JSON.stringify({ ...dotted, 'mcp_servers.other.enabled': true }) },
      },
      preset.config_env_json,
    );
    const json = JSON.parse(config.env.CODEX_CONFIG);
    assert.equal(json['mcp_servers.docket'], undefined);
    assert.equal(json['mcp_servers.docket.url'], undefined);
    assert.equal(json['mcp_servers.other.enabled'], true);
    assert.equal(json.mcp_servers.docket.enabled, false);
  }
});

test('invalid Codex config makes only Codex unavailable while Claude still starts', async () => {
  const presets = (await readPresets()).map((preset) => ({
    ...preset,
    command: process.execPath,
    args: [fixture],
  }));
  const agents = withPresetSignIn(
    presets.map((preset) => ({
      name: preset.name,
      command: process.execPath,
      args: [fixture],
      ...(preset.name === 'Codex' && { env: { CODEX_CONFIG: '{invalid' } }),
    })),
    presets,
  );
  const states = await checkAgents(agents, resolve('.'));
  assert.equal(states.find((state) => state.name === 'Codex').state, 'unavailable');
  assert.equal(states.find((state) => state.name === 'Claude').state, 'ready');
  assert.match(states.find((state) => state.name === 'Codex').reason, /CODEX_CONFIG/);
});

test('auth/status timeout and errors are unknown; only method not found can imply ready', async () => {
  for (const [failure, expected] of [
    ['timeout', 'auth_unknown'],
    ['other', 'auth_unknown'],
    ['method_not_found', 'ready'],
  ]) {
    const [state] = await checkAgents(
      [
        {
          name: 'Claude',
          command: process.execPath,
          args: [fixture],
          env: { FAKE_ACP_AUTH_ERROR: failure },
        },
      ],
      tmpdir(),
      { authTimeoutMs: 40 },
    );
    assert.equal(state.state, expected, failure);
    assert.equal(state.signed_in, expected === 'ready' ? true : null, failure);
  }
});

test('a failed initialize reports a bounded, private startup reason in the heartbeat', async () => {
  const config = {
    name: 'Broken',
    command: process.execPath,
    args: ['-e', 'console.error("Agent needs a newer Node runtime"); process.exit(1)'],
  };
  const [state] = await checkAgents([config], tmpdir());
  assert.equal(state.state, 'unavailable');
  assert.equal(state.reason, 'needs a newer Node');
  assert.equal(state.starts, false);
  let heartbeat;
  const runner = createRunner({
    agents: [config],
    repository: tmpdir(),
    docket: {
      heartbeat: async (body) => {
        heartbeat = body;
      },
    },
    worktree: () => tmpdir(),
    bridge: {},
  });
  await runner.heartbeatRunner();
  assert.equal(heartbeat.agents[0].reason, 'needs a newer Node');
});

test('ACP auth/status unknown is not a sign-out', async () => {
  const [state] = await checkAgents(
    [
      {
        name: 'Codex',
        command: process.execPath,
        args: [fixture],
        env: { FAKE_ACP_AUTH: 'unknown' },
      },
    ],
    tmpdir(),
  );
  assert.equal(state.state, 'auth_unknown');
  assert.equal(state.signed_in, null);
});

test('a known adapter minimum reports the exact installed Node mismatch', () => {
  assert.equal(
    nodeRequirementReason(
      {
        name: 'Codex',
        command: 'npx',
        args: ['-y', '@agentclientprotocol/codex-acp@2.14.0'],
        tested_node_min: '22.15.0',
        node_engines: '>=22',
      },
      '22.12.0',
    ),
    'codex-acp 2.14.0 needs Node 22.15 or newer; found 22.12',
  );
  assert.equal(
    nodeRequirementReason({ name: 'Other', command: 'agent', node_engines: '>=23' }, '22.12.0'),
    'Agent needs Node 23.0 or newer; found 22.12',
  );
  assert.equal(
    nodeRequirementReason(
      { name: 'Codex', command: 'npx', args: ['-y', '@agentclientprotocol/codex-acp@2.12.0'] },
      '22.12.0',
      'SyntaxError: node:zlib does not provide createZstdDecompress',
    ),
    'codex-acp 2.12.0 needs Node 22.15 or newer; found 22.12',
  );
});

test('startup stderr never exposes a secret or an unbounded error line', async () => {
  for (const message of ['token secret=private-value', 'x'.repeat(300)]) {
    const [state] = await checkAgents(
      [
        {
          name: 'Broken',
          command: process.execPath,
          args: ['-e', `console.error(${JSON.stringify(message)}); process.exit(1)`],
        },
      ],
      tmpdir(),
    );
    assert.equal(state.state, 'unavailable');
    assert.equal(state.reason, 'Agent could not start');
    assert.ok(state.reason.length <= 160);
    assert.doesNotMatch(JSON.stringify(state), /private-value|x{24}/);
  }
});
