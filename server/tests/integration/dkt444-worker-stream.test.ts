import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { insertItem, insertProject, tempDir } from '../helpers.js';
import { createTestServer } from './harness.js';

it('worker bridge keeps a live Docket stream while its session claims a lead', async () => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const url = `http://127.0.0.1:${port}`;
  const server = createTestServer({
    env: {
      DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}`,
      DOCKET_TEXT_ONLY_CLIENTS: '',
      DOCKET_ENGINE_WRITES: 'build',
    },
    log: () => {},
  });
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-444', status: 'ready' });
  const http = serve({ fetch: server.app.fetch, hostname: '127.0.0.1', port });
  const tmp = tempDir('dkt444-worker-stream-');
  const script = join(tmp.dir, 'docket-mcp.cjs');
  writeFileSync(script, mcpClientScript());
  const module = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'bridge.mjs')).href
  );
  const bridge = await module
    .createBridge({ bridgePath: script, home: tmp.dir, baseUrl: url })
    .open({ scope: 'worker', project_key: 'RCP' });
  const child = spawn(bridge.mcpServer.command, bridge.mcpServer.args, {
    env: {
      ...process.env,
      ...Object.fromEntries(
        bridge.mcpServer.env.map((entry: { name: string; value: string }) => [
          entry.name,
          entry.value,
        ]),
      ),
      DOCKET_TOKEN: server.runtime.secrets.agentToken(),
      DOCKET_RESUME_DIR: join(tmp.dir, 'private'),
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n',
    );
    await bridge.ready();
    const claimed = await bridge.call('claim_lead', {
      id: 'RCP-444',
      agent_label: 'rcp-444-implementer',
      brief: 'Worker brief',
      orchestrator: { name: 'docket', dispatch_id: 'dp_worker', session_id: bridge.sessionId },
    });
    expect(claimed.run_id).toMatch(/^run_/);
  } finally {
    child.stdin.end();
    if (child.exitCode === null) await once(child, 'exit');
    await bridge.close();
    await new Promise<void>((done) => http.close(() => done()));
    await server.cleanup();
    tmp.cleanup();
  }
});
