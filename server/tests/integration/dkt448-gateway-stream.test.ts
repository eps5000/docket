import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';
import { createTestServer } from './harness.js';

it('flushes a real Docket MCP stream through the keyed loopback gateway', async () => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>((done) => socket.close(() => done()));
  const docket = createTestServer({
    env: { DOCKET_ALLOWED_HOSTS: `127.0.0.1:${port}` },
    log: () => {},
  });
  const http = serve({ fetch: docket.app.fetch, hostname: '127.0.0.1', port });
  const module = await import(
    pathToFileURL(resolve('..', 'tools', 'docket-chats', 'lib', 'workers', 'gateway.mjs')).href
  );
  const gateway = module.createGateway({ baseUrl: `http://127.0.0.1:${port}` });
  const dispatch = await gateway.open({ dispatchId: 'dp_real_stream' });
  const url = `http://127.0.0.1:${dispatch.address.port}/mcp`;
  const headers = {
    'x-docket-gateway-key': dispatch.key,
    authorization: `Bearer ${docket.runtime.secrets.agentToken()}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  const abort = new AbortController();
  try {
    const initialized = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'docket-worker', version: '1' },
        },
      }),
    });
    expect(initialized.status).toBe(200);
    const session = initialized.headers.get('mcp-session-id');
    expect(session).toBeTruthy();
    const start = performance.now();
    const stream = await fetch(url, {
      headers: { ...headers, 'mcp-session-id': session!, accept: 'text/event-stream' },
      signal: abort.signal,
    });
    expect(stream.status).toBe(200);
    expect(performance.now() - start).toBeLessThan(2_000);
  } finally {
    abort.abort();
    await dispatch.close();
    await gateway.close();
    await new Promise<void>((done) => http.close(() => done()));
    await docket.cleanup();
  }
});
