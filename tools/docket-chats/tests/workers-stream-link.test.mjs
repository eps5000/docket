import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:http2';
import { Duplex, PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createGateway } from '../lib/workers/gateway.mjs';
import { readProxy } from '../lib/workers/stream-link.mjs';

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
