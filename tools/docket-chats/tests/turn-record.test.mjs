import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunner } from '../lib/runner.mjs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');

async function harness(t, agentModes = { Primary: 'ok' }, fallback = [], options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'docket-turn-record-'));
  const events = join(root, 'events.jsonl');
  const costFile = join(root, 'cost');
  const amountFile = (name) => join(root, `${name}-amount`);
  const turns = [];
  const sessions = [];
  const finishes = [];
  const outputs = [];
  const logs = [];
  const clock = {
    time: 0,
    now() {
      return this.time;
    },
    async sleep(ms) {
      this.time += ms;
    },
  };
  const docket = {
    async wait() {
      return { turn: turns.shift() ?? null };
    },
    async claim(id) {
      return { ...allTurns.find((turn) => turn.id === id), output_sequence: 0 };
    },
    async settings() {
      return { settings: { fallback, custom_agents: [] } };
    },
    async seed() {
      return null;
    },
    async session(id, body) {
      sessions.push({ id, ...body });
      return { registered: true };
    },
    async output(id, body) {
      outputs.push({ id, ...body });
      return { ack: body.sequence };
    },
    async finish(id, body) {
      finishes.push({ id, ...body });
      return { state: 'done' };
    },
  };
  const allTurns = [];
  const addTurn = (id, agent = 'Primary') => {
    const turn = {
      id,
      chat_id: 'chat_1',
      project_key: 'DKT',
      scope: 'advisor',
      access: 'full',
      agent,
      trigger: { type: 'owner_message' },
      owner_messages: [{ id: `cm_${id}`, body: id }],
      ...(allTurns.length && { agent_session_id: 'fake-session', session_agent: agent }),
    };
    turns.push(turn);
    allTurns.push(turn);
  };
  const makeRunner = () =>
    createRunner({
      home: root,
      docket,
      clock,
      worktree: async () => root,
      log: (line) => logs.push(line),
      agents: Object.entries(agentModes).map(([name, mode]) => ({
        name,
        command: process.execPath,
        args: [fixture],
        ...(options.resetCostAgents?.includes(name) && { cost_resets_on_process_start: true }),
        env: {
          FAKE_AGENT_EVENTS: events,
          FAKE_AGENT_NAME: name,
          FAKE_ACP_MODE: mode,
          FAKE_ACP_COST_FILE: costFile,
          ...(options.amountMode && { FAKE_ACP_AMOUNT_FILE: amountFile(name) }),
          ...(['limit', 'cost-limit'].includes(mode) && {
            FAKE_ACP_LIMIT_FIXTURE: resolve('tools/docket-chats/tests/fixtures/limits/claude.json'),
          }),
          ...(mode === 'turn-usage' && {
            FAKE_ACP_TURN_USAGE: JSON.stringify({
              inputTokens: 50_000,
              cachedReadTokens: 905_600,
              cachedWriteTokens: 100,
              outputTokens: 125,
            }),
          }),
        },
      })),
      bridge: {
        async open() {
          return {
            sessionId: 'mcp-fixture',
            mcpServer: {
              name: 'docket',
              command: process.execPath,
              args: ['fake-bridge'],
              env: [],
            },
            async close() {},
          };
        },
      },
    });
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    events,
    costFile,
    amountFile,
    clock,
    addTurn,
    makeRunner,
    sessions,
    finishes,
    outputs,
    logs,
  };
}

test('a restarted agent cost counter starts a new baseline, without changing earlier turns', async (t) => {
  const h = await harness(t);
  h.addTurn('ct_1');
  h.addTurn('ct_2');
  let runner = h.makeRunner();
  await runner.runOnce();
  await runner.runOnce();
  await runner.close();
  assert.deepEqual(
    h.finishes.map((finish) => finish.cost_usd),
    [0.02, 0.02],
  );
  await writeFile(h.costFile, '0');
  h.addTurn('ct_3');
  runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.deepEqual(
    h.finishes.map((finish) => finish.cost_usd),
    [0.02, 0.02, 0.02],
  );
  h.addTurn('ct_4');
  runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.deepEqual(
    h.finishes.map((finish) => finish.cost_usd),
    [0.02, 0.02, 0.02, 0.02],
  );
});

test('a 15-minute idle close resumes with a reset cost counter', async (t) => {
  const h = await harness(t);
  h.addTurn('ct_1');
  h.addTurn('ct_2');
  const runner = h.makeRunner();
  await runner.runOnce();
  await runner.runOnce();
  h.clock.time += 900_001;
  await runner.closeIdle();
  await writeFile(h.costFile, '0');
  h.addTurn('ct_3');
  await runner.runOnce();
  await runner.close();
  assert.deepEqual(
    h.finishes.map((finish) => finish.cost_usd),
    [0.02, 0.02, 0.02],
  );
});

test('reported cached input is included in a turn token count', async (t) => {
  const h = await harness(t, { Primary: 'turn-usage' });
  h.addTurn('ct_1');
  const runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.equal(h.finishes[0].usage.input_tokens, 955_700);
  assert.equal(h.finishes[0].usage.output_tokens, 125);
});

test('a usage-limit fallback records the agent that actually answered', async (t) => {
  const h = await harness(t, { Primary: 'limit', Backup: 'ok' }, ['Backup']);
  h.addTurn('ct_1');
  const runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.deepEqual(
    h.sessions.map((session) => session.agent),
    ['Primary', 'Backup'],
  );
  assert.equal(h.finishes[0].agent, 'Backup');
});

test('a failed turn logs the stage that failed once', async (t) => {
  const h = await harness(t, {});
  h.addTurn('ct_1');
  const runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.equal(h.finishes[0].outcome, 'failed');
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0], /agent_start/);
});

test('a crashed agent still records the cost it reported before exit', async (t) => {
  const h = await harness(t, { Primary: 'crash' });
  h.addTurn('ct_1');
  const runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.equal(h.finishes[0].outcome, 'interrupted');
  assert.equal(h.finishes[0].cost_usd, 0.02);
});

test('a marked agent starts its cost total at zero after a process restart', async (t) => {
  const h = await harness(t, { Primary: 'ok' }, [], {
    amountMode: true,
    resetCostAgents: ['Primary'],
  });
  await writeFile(h.amountFile('Primary'), '0.02');
  h.addTurn('ct_1');
  let runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  await writeFile(h.amountFile('Primary'), '0.30');
  h.addTurn('ct_2');
  runner = h.makeRunner();
  await runner.runOnce();
  await runner.close();
  assert.deepEqual(
    h.finishes.map((finish) => finish.cost_usd),
    [0.02, 0.3],
  );
});

for (const [backupMode, backupCost] of [
  ['no-usage', 0],
  ['no-cost', 0],
  ['ok', 0.2],
]) {
  test(`a limited attempt's cost is retained when fallback reports ${backupMode}`, async (t) => {
    const modes = { Primary: 'ok', Backup: backupMode };
    const h = await harness(t, modes, ['Backup'], { amountMode: true });
    await writeFile(h.amountFile('Primary'), '3.00');
    await writeFile(h.amountFile('Backup'), String(backupCost));
    h.addTurn('ct_1');
    let runner = h.makeRunner();
    await runner.runOnce();
    await runner.close();
    modes.Primary = 'cost-limit';
    await writeFile(h.amountFile('Primary'), '3.10');
    h.addTurn('ct_2');
    runner = h.makeRunner();
    await runner.runOnce();
    await runner.close();
    assert.equal(h.finishes[1].outcome, 'ok');
    assert.ok(Math.abs(h.finishes[1].cost_usd - (0.1 + backupCost)) < 1e-9);
  });
}
