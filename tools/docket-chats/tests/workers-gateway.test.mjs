import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createGateway } from '../lib/workers/gateway.mjs';
import { createSshAdapter } from '../lib/workers/ssh.mjs';

test('SSH placement refuses a repository source outside the project name contract', async () => {
  const adapter = createSshAdapter({ baseUrl: 'http://127.0.0.1:7420' });
  await assert.rejects(
    adapter.prepare({
      dispatch: { id: 'dp_test' },
      machine: { config: { target: 'example', work_dir: '/tmp/workers' } },
      workspace: {
        repository: 'ext::sh -c id',
        base_ref: 'origin/main',
        branch_hint: 'owner/ticket',
      },
    }),
    /repository or branch is invalid/,
  );
  await adapter.close();
});

test('a dispatch gateway forwards only its keyed MCP and wait calls and revokes the key', async (t) => {
  const seen = [];
  const docket = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({
      method: req.method,
      path: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    });
    res.writeHead(202, { 'content-type': 'application/json', 'mcp-session-id': 'session-test' });
    res.end(JSON.stringify({ ok: true }));
  });
  docket.listen(0, '127.0.0.1');
  await once(docket, 'listening');
  t.after(() => docket.close());
  const docketAddress = docket.address();
  const gateway = createGateway({ baseUrl: `http://127.0.0.1:${docketAddress.port}` });
  const dispatch = await gateway.open({ dispatchId: 'dp_test' });
  t.after(() => gateway.close());
  assert.equal(dispatch.address.host, '127.0.0.1');
  assert.equal(docketAddress.address, '127.0.0.1');
  const url = `http://127.0.0.1:${dispatch.address.port}`;
  const call = (path, headers = {}, method = 'GET') =>
    fetch(url + path, { method, headers, redirect: 'manual' });
  assert.equal((await call('/mcp')).status, 403);
  assert.equal((await call('/mcp', { 'x-docket-gateway-key': 'wrong' })).status, 403);
  assert.equal((await call('/api/workers', { 'x-docket-gateway-key': dispatch.key })).status, 403);
  assert.equal(
    (await call('/agent/dispatches/wait', { 'x-docket-gateway-key': dispatch.key })).status,
    403,
  );
  assert.equal((await call('/mcp/extra', { 'x-docket-gateway-key': dispatch.key })).status, 403);
  assert.equal(seen.length, 0);
  const mcp = await call(
    '/mcp',
    { 'x-docket-gateway-key': dispatch.key, authorization: 'Bearer run-credential' },
    'POST',
  );
  assert.equal(mcp.status, 202);
  assert.equal(mcp.headers.get('mcp-session-id'), 'session-test');
  const wait = await call('/agent/changes/wait?cursor=42', {
    'x-docket-gateway-key': dispatch.key,
  });
  assert.equal(wait.status, 202);
  assert.deepEqual(
    seen.map((x) => x.path),
    ['/mcp', '/agent/changes/wait?cursor=42'],
  );
  assert.equal(seen[0].headers.authorization, 'Bearer run-credential');
  assert.equal(seen[0].headers['x-docket-gateway-key'], undefined);
  const other = await gateway.open({ dispatchId: 'dp_other' });
  const otherUrl = `http://127.0.0.1:${other.address.port}/mcp`;
  assert.equal(
    (await fetch(otherUrl, { headers: { 'x-docket-gateway-key': dispatch.key } })).status,
    403,
  );
  assert.equal(
    (await fetch(otherUrl, { headers: { 'x-docket-gateway-key': other.key } })).status,
    202,
  );
  await other.close();
  await dispatch.close();
  await assert.rejects(call('/mcp', { 'x-docket-gateway-key': dispatch.key }));
});
