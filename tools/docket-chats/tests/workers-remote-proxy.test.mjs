import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { connect } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

async function proxy(t, respond) {
  const root = await mkdtemp(join(tmpdir(), 'docket-proxy-test-'));
  const upstream = createServer(respond);
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const spec = join(root, 'proxy.json');
  await writeFile(
    spec,
    JSON.stringify({ forwardPort: upstream.address().port, key: 'gateway', proxyKey: 'private' }),
  );
  const child = spawn(
    process.execPath,
    [resolve('tools/docket-chats/lib/workers/remote-proxy.cjs'), spec],
    {
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  const port = await new Promise((resolvePort, reject) => {
    child.stdout.once('data', (chunk) => resolvePort(JSON.parse(chunk.toString()).port));
    child.once('error', reject);
  });
  t.after(async () => {
    child.kill();
    upstream.closeAllConnections();
    await new Promise((resolveClose) => upstream.close(resolveClose));
    await rm(root, { recursive: true, force: true });
  });
  return { child, port };
}

test('remote proxy flushes MCP stream headers and closes a dropped stream', async (t) => {
  let key;
  const { port } = await proxy(t, (request, response) => {
    key = request.headers['x-docket-gateway-key'];
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    setTimeout(() => response.destroy(), 400);
  });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 1200);
  t.after(() => clearTimeout(timer));
  const start = performance.now();
  const response = await fetch(`http://127.0.0.1:${port}/private/mcp`, { signal: abort.signal });
  assert.equal(response.status, 200);
  assert.ok(performance.now() - start < 250, 'proxy must flush MCP headers');
  const result = await Promise.race([
    response.text().then(
      () => 'ended',
      () => 'dropped',
    ),
    new Promise((done) => setTimeout(() => done('timeout'), 800)),
  ]);
  abort.abort();
  assert.notEqual(result, 'timeout');
  assert.equal(key, 'gateway');
});

test('remote proxy exits and drops its key when SSH stdio closes', async (t) => {
  const { child, port } = await proxy(t, (_request, response) => response.writeHead(200).end());
  child.stdin.end();
  const result = await Promise.race([
    once(child, 'exit').then(() => 'exited'),
    new Promise((done) => setTimeout(() => done('timeout'), 1000)),
  ]);
  assert.equal(result, 'exited');
  await assert.rejects(fetch(`http://127.0.0.1:${port}/private/mcp`));
});

test('malformed Trailer header cannot crash the remote proxy', async (t) => {
  const { child, port } = await proxy(t, (_request, response) => response.writeHead(200).end());
  await new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('proxy did not answer the malformed request'));
    }, 2_000);
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    };
    socket.on('connect', () =>
      socket.write(
        'GET /private/mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nTrailer: X-Extra\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
      ),
    );
    socket.on('data', done);
    socket.on('error', done);
    socket.on('close', done);
  });
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(child.exitCode, null, 'a malformed request must not kill the proxy');
  assert.equal((await fetch(`http://127.0.0.1:${port}/private/mcp`)).status, 200);
});
