import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { spawn } from 'node:child_process';
import { createGateway } from '../lib/workers/gateway.mjs';

async function fixture(t, responder) {
  const seen = [];
  const docket = createServer((request, response) => {
    seen.push({ method: request.method, path: request.url });
    responder(request, response);
  });
  docket.listen(0, '127.0.0.1');
  await once(docket, 'listening');
  const gateway = createGateway({ baseUrl: `http://127.0.0.1:${docket.address().port}` });
  const dispatch = await gateway.open({ dispatchId: 'dp_security' });
  t.after(async () => {
    docket.closeAllConnections();
    await gateway.close();
    await new Promise((resolve) => docket.close(resolve));
  });
  return { seen, dispatch, url: `http://127.0.0.1:${dispatch.address.port}` };
}

function raw(port, message, timeout = 1500) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let reply = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('gateway left the request connection open'));
    }, timeout);
    socket.on('connect', () => socket.write(message));
    socket.on('data', (chunk) => (reply += chunk));
    socket.on('error', reject);
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(reply);
    });
  });
}

test('chunked GET cannot smuggle a second request through the keyed gateway', async (t) => {
  const { seen, dispatch } = await fixture(t, (_request, response) =>
    response.writeHead(202).end(),
  );
  const reply = await raw(
    dispatch.address.port,
    `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${dispatch.key}\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n0\r\n\r\nPUT /api/projects/RCP/worker-settings HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n`,
  );
  assert.match(reply, /^HTTP\/1\.1 403 /);
  assert.deepEqual(seen, []);
});

test('gateway flushes MCP stream headers and ends a dropped upstream stream', async (t) => {
  const { dispatch, url } = await fixture(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    setTimeout(() => response.destroy(), 500);
  });
  const start = performance.now();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 1500);
  t.after(() => {
    clearTimeout(timer);
    abort.abort();
  });
  const response = await fetch(url + '/mcp', {
    headers: { 'x-docket-gateway-key': dispatch.key },
    signal: abort.signal,
  });
  assert.equal(response.status, 200);
  assert.ok(performance.now() - start < 250, 'MCP stream headers must arrive before body data');
  const outcome = await Promise.race([
    response.text().then(
      () => 'ended',
      () => 'dropped',
    ),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 1000)),
  ]);
  abort.abort();
  assert.notEqual(outcome, 'timeout');
});

test('gateway closes a keyless upload and caps keyed POST bodies', async (t) => {
  const { seen, dispatch } = await fixture(t, (_request, response) =>
    response.writeHead(202).end(),
  );
  const reply = await raw(
    dispatch.address.port,
    'GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 200000000\r\nConnection: keep-alive\r\n\r\n',
  );
  assert.match(reply, /^HTTP\/1\.1 403 /);
  const large = await raw(
    dispatch.address.port,
    `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${dispatch.key}\r\nContent-Length: 1048577\r\nConnection: keep-alive\r\n\r\n`,
  );
  assert.match(large, /^HTTP\/1\.1 413 /);
  assert.deepEqual(seen, []);
});

test('oversize chunked POST is refused without killing the gateway process', async (t) => {
  const script = `
    import { createServer } from 'node:http';
    import { once } from 'node:events';
    import { createGateway } from ${JSON.stringify(new URL('../lib/workers/gateway.mjs', import.meta.url).href)};
    const upstream = createServer((_req, res) => res.writeHead(202).end());
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const gateway = createGateway({ baseUrl: 'http://127.0.0.1:' + upstream.address().port });
    const dispatch = await gateway.open({ dispatchId: 'dp_chunked_limit' });
    process.stdout.write(JSON.stringify({ port: dispatch.address.port, key: dispatch.key }) + '\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  t.after(() => child.kill());
  const ready = await new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('\n')) resolve(JSON.parse(stdout.slice(0, stdout.indexOf('\n'))));
    });
    child.once('exit', () => reject(new Error(`gateway child exited before ready: ${stderr}`)));
  });
  const body = `${'x'.repeat(1_048_577).length.toString(16)}\r\n${'x'.repeat(1_048_577)}\r\n0\r\n\r\n`;
  const reply = await raw(
    ready.port,
    `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${ready.key}\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n${body}`,
    5_000,
  ).catch(() => '');
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(child.exitCode, null, stderr);
  assert.match(reply, /^HTTP\/1\.1 413 /);
  const valid = await raw(
    ready.port,
    `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${ready.key}\r\nConnection: close\r\n\r\n`,
  );
  assert.match(valid, /^HTTP\/1\.1 202 /);
});

test('invalid upstream status returns 502 without killing the gateway process', async (t) => {
  const script = `
    import { createServer } from 'node:net';
    import { once } from 'node:events';
    import { createGateway } from ${JSON.stringify(new URL('../lib/workers/gateway.mjs', import.meta.url).href)};
    const upstream = createServer((socket) => socket.once('data', () => socket.end('HTTP/1.1 99 Invalid\\r\\nContent-Length: 0\\r\\n\\r\\n')));
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const gateway = createGateway({ baseUrl: 'http://127.0.0.1:' + upstream.address().port });
    const dispatch = await gateway.open({ dispatchId: 'dp_bad_status' });
    process.stdout.write(JSON.stringify({ port: dispatch.address.port, key: dispatch.key }) + '\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  t.after(() => child.kill());
  const ready = await new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('\n')) resolve(JSON.parse(stdout.slice(0, stdout.indexOf('\n'))));
    });
    child.once('exit', () => reject(new Error(`gateway child exited before ready: ${stderr}`)));
  });
  const reply = await raw(
    ready.port,
    `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${ready.key}\r\nConnection: close\r\n\r\n`,
  ).catch(() => '');
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(child.exitCode, null, stderr);
  assert.match(reply, /^HTTP\/1\.1 502 /);
});

test('extra upstream bytes cannot crash a gateway after response headers', async (t) => {
  const script = `
    import { createServer } from 'node:net';
    import { once } from 'node:events';
    import { createGateway } from ${JSON.stringify(new URL('../lib/workers/gateway.mjs', import.meta.url).href)};
    let count = 0;
    const upstream = createServer((socket) => socket.once('data', () => {
      socket.end(++count === 1
        ? 'HTTP/1.1 200 OK\\r\\nContent-Length: 1\\r\\n\\r\\nab'
        : 'HTTP/1.1 202 Accepted\\r\\nContent-Length: 0\\r\\n\\r\\n');
    }));
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const gateway = createGateway({ baseUrl: 'http://127.0.0.1:' + upstream.address().port });
    const dispatch = await gateway.open({ dispatchId: 'dp_extra_bytes' });
    process.stdout.write(JSON.stringify({ port: dispatch.address.port, key: dispatch.key }) + '\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  t.after(() => child.kill());
  const ready = await new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('\n')) resolve(JSON.parse(stdout.slice(0, stdout.indexOf('\n'))));
    });
    child.once('exit', () => reject(new Error(`gateway child exited before ready: ${stderr}`)));
  });
  const request = `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${ready.key}\r\nConnection: close\r\n\r\n`;
  await raw(ready.port, request).catch(() => '');
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(child.exitCode, null, stderr);
  const healthy = await raw(ready.port, request);
  assert.match(healthy, /^HTTP\/1\.1 202 /);
});

test('an upstream reset after stream headers does not look like a complete reply', async (t) => {
  const upstream = createTcpServer((socket) =>
    socket.once('data', () => {
      socket.write(
        'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/event-stream\r\n\r\n4\r\ndata\r\n',
      );
      setTimeout(() => socket.resetAndDestroy(), 20);
    }),
  );
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const gateway = createGateway({ baseUrl: `http://127.0.0.1:${upstream.address().port}` });
  const dispatch = await gateway.open({ dispatchId: 'dp_stream_reset' });
  t.after(async () => {
    await dispatch.close();
    await gateway.close();
    await new Promise((done) => upstream.close(done));
  });
  const wire = await new Promise((resolve, reject) => {
    const socket = connect(dispatch.address.port, '127.0.0.1');
    let reply = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('gateway left the dropped stream open'));
    }, 1500);
    const done = () => {
      clearTimeout(timer);
      resolve(reply);
    };
    socket.on('connect', () =>
      socket.write(
        `GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nx-docket-gateway-key: ${dispatch.key}\r\nConnection: close\r\n\r\n`,
      ),
    );
    socket.on('data', (chunk) => (reply += chunk));
    socket.on('error', done);
    socket.on('close', done);
  });
  assert.match(wire, /^HTTP\/1\.1 200 /);
  assert.match(wire, /\r\n4\r\ndata\r\n$/);
});

test('gateway forwards the checked canonical route', async (t) => {
  const { seen, dispatch } = await fixture(t, (_request, response) =>
    response.writeHead(202).end(),
  );
  const status = await new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: '127.0.0.1',
      port: dispatch.address.port,
      path: '/foo/../mcp',
      headers: { 'x-docket-gateway-key': dispatch.key },
    });
    request.on('response', (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
    request.end();
  });
  assert.equal(status, 202);
  assert.deepEqual(seen, [{ method: 'GET', path: '/mcp' }]);
});
