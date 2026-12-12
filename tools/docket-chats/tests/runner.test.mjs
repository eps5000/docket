import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createRunner } from '../lib/runner.mjs';

const fixture = resolve('tools/docket-chats/tests/fake-agent.mjs');
async function harness(t, mode = 'ok') {
  const root = await mkdtemp(join(tmpdir(), 'docket-chats-test-'));
  const events = join(root, 'agent-events.jsonl');
  const posts = [];
  const turns = [
    { id: 'ct_1', chat_id: 'chat_1', project_key: 'DKT', scope: 'advisor', agent: 'fixture', model: 'test', trigger: { text: 'private owner message' } },
    { id: 'ct_2', chat_id: 'chat_1', project_key: 'DKT', scope: 'advisor', agent: 'fixture', model: 'test', trigger: { text: 'second message' }, agent_session_id: 'fake-session', session_agent: 'fixture' },
  ];
  let failOutputOnce = false;
  const server = createServer(async (req, res) => {
    assert.equal(req.headers['x-docket-host-capability'], 'fake-host-capability');
    const path = req.url;
    let text = '';
    if (req.method === 'POST') for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null;
    const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (path === '/agent/chats/turns/wait') return reply(200, { turn: turns.shift() || null });
    if (path.endsWith('/claim')) return reply(200, { ...body, lease_until: Date.now() + 60_000 });
    if (path.endsWith('/output') && failOutputOnce) { failOutputOnce = false; return reply(503, { code: 'unavailable' }); }
    if (path.endsWith('/output')) { posts.push({ path, body, at: clock.now() }); return reply(200, { ack: body.sequence }); }
    if (path.endsWith('/finish')) { posts.push({ path, body, at: clock.now() }); return reply(200, { state: body.outcome }); }
    if (path.endsWith('/session')) { posts.push({ path, body, at: clock.now() }); return reply(200, { registered: true }); }
    if (path === '/agent/chats/chat_1/seed') return reply(404, { code: 'not_found' });
    if (path === '/agent/chats/runner-heartbeat') return reply(200, { ok: true });
    return reply(404, { code: 'not_found' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const clock = { time: 0, now() { return this.time; }, async sleep(ms) { this.time += ms; } };
  const runner = createRunner({
    baseUrl: `http://127.0.0.1:${server.address().port}`, hostCapability: 'fake-host-capability',
    chatsFolder: root, repository: resolve('.'),
    agents: [{ name: 'fixture', command: process.execPath, args: [fixture], env: { FAKE_AGENT_EVENTS: events, FAKE_ACP_MODE: mode } }],
    bridge: { async open() { return { sessionId: 'mcp-fixture', mcpServer: { name: 'docket', command: process.execPath, args: ['fake-bridge'], env: [] }, async heartbeat() {}, async close() {} }; } },
    worktree: async (target) => target, clock, log: (message) => posts.push({ log: message }),
  });
  t.after(async () => { await runner.close(); server.close(); await rm(root, { recursive: true, force: true }); });
  return { root, runner, posts, events, clock, failNextOutput() { failOutputOnce = true; } };
}

test('claimed turns use ACP new/load, stream bounded posts, usage, and idle close', async (t) => {
  const h = await harness(t);
  await h.runner.runOnce();
  await h.runner.runOnce();
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((e) => e.event === 'initialize').length, 1);
  assert.equal(events.filter((e) => e.event === 'new').length, 1);
  assert.equal(events.filter((e) => e.event === 'load').length, 1);
  assert.equal(events.find((e) => e.event === 'new').mcpServers[0].name, 'docket');
  assert.equal(events.find((e) => e.event === 'initialize').cwd, h.root);
  const outputs = h.posts.filter((p) => p.path?.endsWith('/output'));
  assert.ok(outputs.length >= 2);
  for (let i = 1; i < outputs.length; i++) if (outputs[i].path === outputs[i - 1].path) assert.ok(outputs[i].at - outputs[i - 1].at >= 500);
  assert.equal(h.posts.filter((p) => p.path?.endsWith('/finish')).length, 2);
  assert.equal(h.posts.find((p) => p.path?.endsWith('/finish')).body.outcome, 'ok');
  assert.ok(h.posts.find((p) => p.path?.endsWith('/finish')).body.usage);
  h.clock.time += 900_001;
  await h.runner.closeIdle();
  assert.equal(h.runner.activeAgents(), 0);
});

test('startup, auth and crash errors have plain outcomes and no message logging', async (t) => {
  for (const mode of ['missing', 'auth', 'crash']) {
    await t.test(mode, async (sub) => {
      const h = await harness(sub, mode);
      if (mode === 'missing') h.runner.setAgentCommand('fixture', join(h.root, 'missing-agent'));
      await h.runner.runOnce();
      const finish = h.posts.find((p) => p.path?.endsWith('/finish'))?.body;
      assert.equal(finish?.outcome, mode === 'auth' ? 'signed_out' : mode === 'crash' ? 'interrupted' : 'failed');
      assert.ok(typeof finish.reason === 'string' && !finish.reason.includes('private'));
      assert.ok(!h.posts.some((p) => p.log?.includes('private owner message')));
    });
  }
});

test('Docket output outage reconnects without stopping ACP or double finishing', async (t) => {
  const h = await harness(t);
  h.failNextOutput();
  await h.runner.runOnce();
  assert.equal(h.posts.filter((p) => p.path?.endsWith('/finish')).length, 1);
  assert.match(h.posts.filter((p) => p.path?.endsWith('/output')).map((p) => p.body.text).join(''), /Hello .*world/);
});

test('hosted run heartbeat, missing seed fallback, and key-free state', async (t) => {
  const h = await harness(t);
  const beats = [];
  h.runner.setHostedRun('chat_1', 'run_fixture', async () => beats.push(h.clock.now()));
  await h.runner.runOnce();
  h.clock.time += 600_000;
  await h.runner.heartbeatHostedRuns();
  assert.deepEqual(beats, [600_000]);
  const events = (await readFile(h.events, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.match(JSON.stringify(events.find((e) => e.event === 'prompt').prompt), /advisor/i);
  const state = JSON.stringify(h.runner.state());
  assert.ok(!/api.?key|token|fake-host-capability/i.test(state));
});
