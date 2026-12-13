import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunner } from '../lib/runner.mjs';
import { createDocket, DocketError } from '../lib/docket.mjs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');

async function harness(
  t,
  { turns = ['chat_a'], gate = false, refuse = null, stallMs = 250, staleTemp = false } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'dkt-532-turn-'));
  if (staleTemp) await mkdir(join(root, 'agent-temp', 'stale'), { recursive: true });
  const gatePath = join(root, 'gate');
  const events = join(root, 'events.jsonl');
  const records = [];
  const logs = [];
  const queued = turns.map((chatId, index) => ({
    id: `ct_${index + 1}`,
    chat_id: chatId,
    project_key: 'DKT',
    scope: 'advisor',
    role: 'advisor',
    agent: 'fixture',
    access: 'full',
    trigger: [{ type: 'owner_message' }],
    owner_messages: [{ id: `cm_${index + 1}`, body: `owner ${index + 1}` }],
  }));
  const claimed = new Set();
  let refused = false;
  const docket = {
    async wait(after) {
      const start = after ? queued.findIndex((turn) => turn.id === after) + 1 : 0;
      return { turn: queued.slice(start).find((turn) => !claimed.has(turn.id)) ?? null };
    },
    async claim(id) {
      claimed.add(id);
      return { access: 'full', output_sequence: 0 };
    },
    async settings() {
      return {
        settings: { agent: 'fixture', fallback: [], custom_agents: [], on_usage_limit: 'next' },
      };
    },
    async seed() {
      throw new DocketError('not_found', 404);
    },
    async session(id, body) {
      records.push({ operation: 'session', id, body });
      return { registered: true };
    },
    async output(id, body) {
      if (refuse && !refused) {
        refused = true;
        throw new DocketError(refuse, refuse === 'output_too_soon' ? 409 : 400);
      }
      records.push({ operation: 'output', id, body });
      return { ack: body.sequence };
    },
    async finish(id, body) {
      records.push({ operation: 'finish', id, body });
      return { state: body.outcome === 'ok' ? 'done' : 'failed' };
    },
  };
  const runner = createRunner({
    docket,
    worktree: async () => root,
    bridge: {
      async open() {
        return {
          sessionId: 'mcp-fixture',
          mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] },
          async close() {},
        };
      },
    },
    home: root,
    repository: resolve('.'),
    agents: [
      {
        name: 'fixture',
        command: process.execPath,
        args: [fixture],
        env: { FAKE_AGENT_EVENTS: events, ...(gate ? { FAKE_ACP_GATE: gatePath } : {}) },
      },
    ],
    promptStallMs: stallMs,
    leaseRenewMs: 40,
    log: (line) => logs.push(line),
  });
  t.after(async () => {
    if (gate) await writeFile(gatePath, 'release').catch(() => {});
    await runner.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, runner, records, logs, events, queued, gatePath };
}

async function until(predicate, timeoutMs = 2000) {
  const untilAt = Date.now() + timeoutMs;
  while (Date.now() < untilAt) {
    if (await predicate()) return true;
    await new Promise((done) => setTimeout(done, 10));
  }
  return false;
}

test('a server spacing refusal retries the same output and preserves all later text', async (t) => {
  const h = await harness(t, { refuse: 'output_too_soon' });
  await h.runner.runOnce();
  const text = h.records
    .filter((r) => r.operation === 'output')
    .map((r) => r.body.text)
    .join('');
  assert.match(text, /Hello [\s\S]*world/);
  assert.equal(h.records.find((r) => r.operation === 'finish')?.body.outcome, 'ok');
});

test('the HTTP client recognizes only the server spacing conflict as retryable', async () => {
  let message = 'Wait at least 500 ms between output posts.';
  const docket = createDocket({
    hostCapability: 'fixture',
    fetchImpl: async (url) =>
      new Response(
        JSON.stringify(
          url.endsWith('/claim')
            ? { lease_token: 'a'.repeat(64) }
            : { error: { code: 'conflict', message } },
        ),
        {
          status: url.endsWith('/claim') ? 200 : 409,
          headers: { 'content-type': 'application/json' },
        },
      ),
  });
  await docket.claim('ct_1');
  await assert.rejects(
    docket.output('ct_1', { sequence: 1, kind: 'text', text: 'a' }),
    (error) => error.code === 'output_too_soon',
  );
  message = 'Send the next output sequence.';
  await assert.rejects(
    docket.output('ct_1', { sequence: 1, kind: 'text', text: 'a' }),
    (error) => error.code === 'rejected',
  );
});

test('each agent gets a private temp folder and a restart clears abandoned folders', async (t) => {
  const h = await harness(t, { turns: ['chat_a', 'chat_b'], staleTemp: true });
  assert.equal(existsSync(join(h.root, 'agent-temp', 'stale')), false);
  await h.runner.runOnce();
  await h.runner.runOnce();
  const starts = (await readFile(h.events, 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((event) => event.event === 'initialize');
  assert.equal(starts.length, 2);
  const tempFolders = starts.map((event) => event.temp);
  assert.equal(new Set(tempFolders).size, 2);
  for (const event of starts) {
    assert.ok(event.temp.startsWith(join(h.root, 'agent-temp')));
    assert.equal(event.temp, event.tmp);
    assert.equal(event.temp, event.tmpdir);
    assert.equal(existsSync(event.temp), true);
  }
  await h.runner.close();
  for (const folder of tempFolders) assert.equal(existsSync(folder), false);
});

test('a permanent output refusal ends failed and logs one private-safe error line', async (t) => {
  const h = await harness(t, { refuse: 'rejected' });
  await h.runner.runOnce();
  const finish = h.records.find((r) => r.operation === 'finish');
  assert.equal(finish?.body.outcome, 'failed');
  assert.match(finish.body.reason, /output/i);
  assert.deepEqual(h.logs, ['turn ct_1: output_rejected']);
  assert.ok(!h.logs[0].includes('owner 1'));
});

test('a stuck ACP prompt fails plainly and frees its chat', async (t) => {
  const h = await harness(t, { gate: true, stallMs: 200 });
  assert.equal(await h.runner.dispatchOnce(), true);
  assert.equal(await until(() => h.records.some((r) => r.operation === 'finish'), 4000), true);
  const finish = h.records.find((r) => r.operation === 'finish');
  assert.equal(finish.body.outcome, 'failed');
  assert.match(finish.body.reason, /agent.*respond|stalled/i);
  assert.deepEqual(h.logs, ['turn ct_1: prompt_stalled']);
});

test('a quiet but live turn renews its lease before completion', async (t) => {
  const h = await harness(t, { gate: true, stallMs: 1000 });
  assert.equal(await h.runner.dispatchOnce(), true);
  assert.equal(
    await until(() => h.records.filter((r) => r.operation === 'session').length >= 2),
    true,
  );
  await writeFile(h.gatePath, 'release');
  assert.equal(await until(() => h.records.some((r) => r.operation === 'finish')), true);
  assert.equal(h.records.find((r) => r.operation === 'finish').body.outcome, 'ok');
});

test('a queued turn in a busy chat cannot block another chat', async (t) => {
  const h = await harness(t, { turns: ['chat_a', 'chat_a', 'chat_b'], gate: true, stallMs: 1000 });
  assert.equal(await h.runner.dispatchOnce(), true);
  assert.equal(
    await until(async () =>
      (await readFile(h.events, 'utf8').catch(() => '')).includes('"event":"prompt"'),
    ),
    true,
  );
  assert.equal(await h.runner.dispatchOnce(), true);
  assert.equal(
    await until(() => h.records.some((r) => r.operation === 'session' && r.id === 'ct_3')),
    true,
  );
  await writeFile(h.gatePath, 'release');
});
