import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:http2';
import { Duplex, PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createGateway } from '../lib/workers/gateway.mjs';
import { readProxy, watchStream } from '../lib/workers/stream-link.mjs';

test(
  'stream retains the gateway key check and carries calls while a wait is open',
  { timeout: 5000 },
  async (t) => {
    const seen = [];
    let finish;
    const docket = createServer((req, res) => {
      seen.push(req.url);
      res.writeHead(200, { 'mcp-session-id': 'session' });
      res.flushHeaders();
      if (req.url.startsWith('/agent/')) finish = () => res.end('change');
      else res.end('reply');
    });
    docket.listen(0, '127.0.0.1');
    await once(docket, 'listening');
    const gateway = createGateway({ baseUrl: `http://127.0.0.1:${docket.address().port}` });
    const gate = await gateway.open({ dispatchId: 'dp_stream' });
    const stdin = new PassThrough(),
      stdout = new PassThrough();
    const tunnel = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      kill: () => stdout.destroy(),
    });
    const ready = readProxy(tunnel, gate.address.port);
    const preface = new PassThrough();
    const client = connect('http://localhost', {
      createConnection: () => Duplex.from({ readable: stdin, writable: preface }),
    });
    t.after(async () => {
      client.destroy();
      await gateway.close();
      docket.closeAllConnections();
      docket.close();
    });
    await once(preface, 'readable');
    stdout.write('{"po');
    stdout.write(Buffer.concat([Buffer.from('rt":42}\n'), preface.read()]));
    preface.pipe(stdout);
    assert.deepEqual(await ready, { port: 42 });
    async function get(path, key) {
      const stream = client.request({
        ':path': path,
        ...(key ? { 'x-docket-gateway-key': key } : {}),
      });
      const [headers] = await once(stream, 'response');
      return { headers, stream };
    }
    const wait = await get('/agent/changes/wait?after=1', gate.key);
    assert.equal(wait.headers[':status'], 200);
    for (const [path, key] of [['/mcp'], ['/mcp', 'wrong'], ['/api/workers', gate.key]]) {
      const denied = await get(path, key);
      assert.equal(denied.headers[':status'], 403);
      denied.stream.resume();
    }
    const reply = await get('/mcp', gate.key);
    assert.equal(reply.headers['mcp-session-id'], 'session');
    reply.stream.resume();
    finish();
    let body = '';
    for await (const chunk of wait.stream) body += chunk;
    assert.equal(body, 'change');
    assert.deepEqual(seen, ['/agent/changes/wait?after=1', '/mcp']);
  },
);

test('closing during a reach cancels recovery even if the provider answers late', async () => {
  const tunnel = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  const late = Promise.withResolvers();
  let signal;
  let calls = 0;
  const stop = watchStream({
    tunnel,
    reach(slot) {
      signal = slot;
      return late.promise;
    },
    connect: () => calls++,
    lost: assert.fail,
  });
  tunnel.emit('exit');
  stop();
  assert.equal(signal.aborted, true);
  late.resolve({ result: 'done' });
  await late.promise;
  assert.equal(calls, 0);
});

test('without reach, a drop reconnects directly and close prevents another retry', async () => {
  const child = () => Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  const tunnel = child(),
    replacement = child();
  let attempts = 0;
  const stop = watchStream({
    tunnel,
    connect: async () => {
      attempts++;
      return replacement;
    },
    lost: assert.fail,
  });
  tunnel.emit('exit');
  await Promise.resolve();
  assert.equal(replacement.listenerCount('exit'), 1);
  stop();
  replacement.emit('exit');
  assert.equal(attempts, 1);
});
