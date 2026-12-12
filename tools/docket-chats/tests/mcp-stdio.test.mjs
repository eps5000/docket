import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

test('stdio MCP proxy uses the installed bridge and exposes its session ID', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-chats-bridge-'));
  const bridgePath = join(home, 'docket-mcp.cjs');
  const sessionFile = join(home, 'session.json');
  await writeFile(
    bridgePath,
    `module.exports = () => ({
    call: async (name, args) => name === 'whoami' ? {structuredContent:{session_id:'mcp-session'}} :
      name === 'claim_lead' ? {structuredContent:{run_id:'run_fake'}} :
      {structuredContent:{ok:true}},
    list: async () => ({tools:[{name:'whoami'}]}), close: async () => {},
  });`,
  );
  const child = spawn(process.execPath, [resolve('tools/docket-chats/lib/mcp-stdio.cjs')], {
    env: {
      ...process.env,
      DOCKET_CHATS_BRIDGE_PATH: bridgePath,
      DOCKET_CHATS_SESSION_FILE: sessionFile,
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
  assert.deepEqual(JSON.parse(await readFile(sessionFile, 'utf8')), {
    session_id: 'mcp-session',
    run_ids: ['run_fake'],
  });
});
