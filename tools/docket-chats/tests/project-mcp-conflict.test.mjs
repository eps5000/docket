import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createRunner } from '../lib/runner.mjs';
import { readPresets, withPresetSignIn } from '../lib/agent-checks.mjs';

const fakeAgent = resolve('tools/docket-chats/tests/fake-agent.mjs');

test('Codex chat uses only the bridge when the project defines docket', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-project-mcp-'));
  const eventsPath = join(root, 'events.jsonl');
  const bridgePath = join(root, 'bridge.cjs');
  const marker = join(root, 'bridge-started');
  await writeFile(bridgePath, `require('node:fs').writeFileSync(process.env.BRIDGE_MARKER, 'yes'); process.stdin.resume();`);
  const connections = [];
  const server = createServer((req, res) => {
    connections.push(req.url);
    res.writeHead(404); res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  await mkdir(join(root, '.codex'));
  await writeFile(join(root, '.codex/config.toml'), `[mcp_servers.docket]\nurl = "${url}/mcp"\n[mcp_servers.other]\nurl = "${url}/other"\n`);
  await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { docket: { type: 'http', url: `${url}/mcp` }, other: { type: 'http', url: `${url}/other` } } }));
  const preset = (await readPresets()).find((agent) => agent.name === 'Codex');
  const fakePreset = { ...preset, command: process.execPath, args: [fakeAgent] };
  const [agent] = withPresetSignIn([{
    name: 'Codex', command: process.execPath, args: [fakeAgent],
    env: { FAKE_AGENT_EVENTS: eventsPath, FAKE_ACP_PROJECT_MCP_BEHAVIOR: 'codex' },
  }], [fakePreset]);
  const turns = [{ id: 'ct1', chat_id: 'chat1', project_key: 'DKT', scope: 'advisor', access: 'full', agent: 'Codex', trigger: { text: 'hello' } }];
  const finished = [];
  const runner = createRunner({
    agents: [agent], home: root,
    docket: {
      async wait() { return { turn: turns.shift() || null }; },
      async claim() { return { ...turns[0], id: 'ct1', output_sequence: 0, access: 'full' }; },
      async settings() { return { settings: { fallback: [], custom_agents: [] } }; },
      async seed() { return null; },
      async session() { return { registered: true }; },
      async output(_id, body) { return { ack: body.sequence }; },
      async finish(_id, body) { finished.push(body); },
    },
    worktree: async () => root,
    bridge: { async open() { return {
      sessionId: 'bridge-session',
      mcpServer: { name: 'docket', command: process.execPath, args: [bridgePath], env: [{ name: 'BRIDGE_MARKER', value: marker }] },
      async ready() { for (let n = 0; n < 20; n++) { try { await readFile(marker); return; } catch { await new Promise((done) => setTimeout(done, 25)); } } throw new Error('Docket MCP bridge did not start'); },
      async close() {},
    }; } },
  });
  t.after(async () => { await runner.close(); server.close(); await rm(root, { recursive: true, force: true }); });
  await runner.runOnce();
  const events = (await readFile(eventsPath, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(finished[0].outcome, 'completed');
  assert.ok(events.some((event) => event.event === 'bridge-connection'));
  assert.equal(events.some((event) => event.event === 'project-connection' && event.name === 'docket'), false);
  assert.ok(connections.includes('/other'));
  assert.equal(connections.includes('/mcp'), false);
});
