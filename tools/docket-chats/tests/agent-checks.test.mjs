import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readPresets, checkAgents } from '../lib/agent-checks.mjs';
import { createRunner } from '../lib/runner.mjs';
import { resolveAgentCommand } from '../lib/acp-client.mjs';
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
  }
  const agents = presets.map((agent, i) => ({
    ...agent,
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
});
