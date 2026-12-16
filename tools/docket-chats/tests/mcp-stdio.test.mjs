import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createBridge } from '../lib/bridge.mjs';

test('chat heartbeat survives a closed session file', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-chat-heartbeat-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const script = join(home, 'bridge.cjs');
  await writeFile(
    script,
    'module.exports = () => ({ call: async (name) => ({ structuredContent: { name } }), close: async () => {} });\n',
  );
  const bridge = await createBridge({ bridgePath: script, home }).open({ scope: 'worker' });
  await bridge.close();
  assert.deepEqual(await bridge.heartbeat('run_test'), {
    structuredContent: { name: 'heartbeat' },
  });
});

test('stdio MCP proxy uses the installed bridge and exposes its session ID', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-chats-bridge-'));
  const bridgePath = join(home, 'docket-mcp.cjs');
  const sessionFile = join(home, 'session.json');
  const callsFile = join(home, 'calls.jsonl');
  await writeFile(
    bridgePath,
    `let firstFinish = true; const fs = require('node:fs');
    module.exports = () => ({
    call: async (name, args) => { fs.appendFileSync(process.env.FAKE_BRIDGE_CALLS, JSON.stringify({name,args})+'\\n');
      if (name === 'whoami') return {structuredContent:{session_id:'mcp-session'}};
      if (name === 'claim_lead') return {structuredContent:{run_id:'run_fake'}};
      if (name === 'start_run') return {structuredContent:{run_id:args.dispatch ? 'run_worker' : 'run_helper'}};
      if (name === 'finish_run' && firstFinish) {firstFinish=false; return {isError:true,structuredContent:{code:'unavailable'}};}
      return {structuredContent:{ok:true}}; },
    list: async () => ({tools:[{name:'whoami'}]}), close: async () => {},
  });`,
  );
  const child = spawn(process.execPath, [resolve('tools/docket-chats/lib/mcp-stdio.cjs')], {
    env: {
      ...process.env,
      DOCKET_CHATS_BRIDGE_PATH: bridgePath,
      DOCKET_CHATS_SESSION_FILE: sessionFile,
      DOCKET_CHATS_WORKER: '1',
      DOCKET_CHATS_TEST_HEARTBEAT_MS: '20',
      NODE_ENV: 'test',
      FAKE_BRIDGE_CALLS: callsFile,
    },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  t.after(async () => {
    if (child.exitCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    await rm(home, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  const replies = [];
  lines.on('line', (line) => replies.push(JSON.parse(line)));
  async function request(id, method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 100; i++) {
      const found = replies.find((reply) => reply.id === id);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('MCP proxy did not respond');
  }
  assert.equal((await request(1, 'initialize')).result.serverInfo.name, 'docket-chats-bridge');
  assert.equal((await request(2, 'tools/list')).result.tools[0].name, 'whoami');
  assert.equal(
    (await request(3, 'tools/call', { name: 'claim_lead', arguments: {} })).result.structuredContent
      .run_id,
    'run_fake',
  );
  const control = JSON.parse(await readFile(sessionFile, 'utf8'));
  assert.equal(control.session_id, 'mcp-session');
  assert.deepEqual(control.run_ids, ['run_fake']);
  assert.equal(typeof control.control_port, 'number');
  assert.equal(
    (await fetch(`http://127.0.0.1:${control.control_port}`, { method: 'POST' })).status,
    403,
  );
  const throughBridge = await fetch(`http://127.0.0.1:${control.control_port}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${control.control_token}` },
    body: JSON.stringify({ name: 'heartbeat', args: { run_id: 'run_fake' } }),
  });
  assert.equal((await throughBridge.json()).structuredContent.ok, true);
  const rejected = await request(4, 'tools/call', {
    name: 'finish_run',
    arguments: { run_id: 'run_fake' },
  });
  assert.equal(rejected.result.isError, true);
  assert.deepEqual(JSON.parse(await readFile(sessionFile, 'utf8')).run_ids, ['run_fake']);
  let heartbeatObserved = false;
  for (let i = 0; i < 100; i++) {
    heartbeatObserved = (await readFile(callsFile, 'utf8')).includes('"name":"heartbeat"');
    if (heartbeatObserved) break;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.equal(heartbeatObserved, true);
  await request(5, 'tools/call', { name: 'finish_run', arguments: { run_id: 'run_fake' } });
  assert.deepEqual(JSON.parse(await readFile(sessionFile, 'utf8')).run_ids, []);
  // DKT-531: the run of a requested worker belongs to that worker's own bridge, not to this one.
  await request(6, 'tools/call', { name: 'start_run', arguments: { dispatch: 'reviewer' } });
  await request(7, 'tools/call', { name: 'start_run', arguments: {} });
  assert.deepEqual(JSON.parse(await readFile(sessionFile, 'utf8')).run_ids, ['run_helper']);
});

test('DKT-791: a refused tool call keeps Docket code and message', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-bridge-refusal-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const refusal = {
    code: 'epic_not_ready',
    message: 'RCP-2 cannot start while its workflow phase is inbox.',
  };
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ isError: true, structuredContent: refusal }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const bridge = await createBridge({ bridgePath: join(home, 'unused.cjs'), home }).open({
    scope: 'worker',
  });
  const sessionFile = bridge.mcpServer.env.find((e) => e.name === 'DOCKET_CHATS_SESSION_FILE');
  await writeFile(
    sessionFile.value,
    JSON.stringify({ session_id: 's', control_port: server.address().port, control_token: 't' }),
  );
  await assert.rejects(bridge.call('claim_lead', { id: 'RCP-2' }), (error) => {
    assert.equal(error.message, 'Docket claim_lead refused');
    assert.deepEqual(error.refusal, refusal);
    return true;
  });
});
