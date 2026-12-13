import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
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
