import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const runner = fileURLToPath(new URL('./smoke.mjs', import.meta.url));

async function fakeDocket(rejectReady, run, redirectTarget) {
  const calls = [];
  const server = createServer(async (request, response) => {
    if (request.method === 'DELETE') {
      if (rejectReady === 'close-redirect') {
        response.writeHead(307, { location: redirectTarget }).end();
        return;
      }
      response.writeHead(202).end();
      return;
    }

    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.method === 'PATCH') {
      const args = JSON.parse(body);
      calls.push({ name: 'ownerPatch', args });
      assert.equal(request.url, '/api/items/RCP-101');
      assert.deepEqual(args, { expected_version: 2, status: 'ready' });
      if (rejectReady === 'owner-only-denied') {
        response.writeHead(403, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { code: 'owner_required' } }));
        return;
      }
      if (rejectReady === 'owner-only-redirect') {
        response.writeHead(307, { location: redirectTarget }).end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ item: { id: 'RCP-101', status: 'ready', version: 3 } }));
      return;
    }
    const rpc = JSON.parse(body);
    if (rpc.method === 'notifications/initialized') {
      response.writeHead(202).end();
      return;
    }

    const reply = (result) => {
      response.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'fake-smoke-session',
      });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
    };
    if (rpc.method === 'initialize') {
      reply({ protocolVersion: '2025-06-18', capabilities: {} });
      return;
    }

    assert.equal(rpc.method, 'tools/call');
    const { name, arguments: args } = rpc.params;
    calls.push({ name, args });
    if (name === 'create_item') {
      reply({ structuredContent: { item: { id: 'RCP-101' } } });
      return;
    }

    assert.equal(name, 'set_status');
    assert.equal(args.id, 'RCP-101');
    if (args.status === 'ready') {
      const created = calls[0].args;
      const shaped =
        created.outcome_md?.trim() && created.acceptance?.length > 0 && created.shared === 'none';
      if (!shaped || (rejectReady && rejectReady !== 'close-redirect')) {
        reply({
          isError: true,
          structuredContent: rejectReady?.startsWith?.('owner-only')
            ? { code: 'ready_owner_only' }
            : undefined,
          content: [
            {
              type: 'text',
              text: rejectReady?.startsWith?.('owner-only')
                ? 'ready_owner_only: Only the owner moves tickets to Ready in RCP.'
                : rejectReady
                  ? 'design_review: synthetic Ready hold'
                  : 'not_declared: outcome, acceptance and shared changes required',
            },
          ],
        });
        return;
      }
    }
    reply({ structuredContent: { item: { id: 'RCP-101', status: args.status, version: 2 } } });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`, calls);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function runSmoke(command, base, args = [], trapFetch = false) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, DOCKET_URL: base };
    if (base === undefined) delete env.DOCKET_URL;
    delete env.DOCKET_TOKEN;
    const noContactImport = `data:text/javascript,${encodeURIComponent(
      "globalThis.fetch = async () => { process.stderr.write('CONTACT\\n'); throw new Error('CONTACT'); }",
    )}`;
    const child = spawn(
      process.execPath,
      [...(trapFetch ? ['--import', noContactImport] : []), runner, command, ...args],
      {
        env,
        windowsHide: true,
        signal: AbortSignal.timeout(10_000),
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function prepare(base) {
  return runSmoke('prepare', base, ['codex']);
}

test('every command refuses implicit, installed, dev and hostname routes without contact', async () => {
  const bases = [
    undefined,
    'http://127.0.0.1:7420',
    'http://127.0.0.1:7421',
    'http://localhost:7420',
    'http://localhost:7421',
    'http://127.0.0.1.:7420',
  ];
  for (const [command, args] of [
    ['preflight', []],
    ['prepare', ['codex']],
    ['check', ['codex', 'RCP-101']],
    ['pdf', []],
  ]) {
    for (const base of bases) {
      const result = await runSmoke(command, base, args, true);
      assert.equal(result.code, 1, `${command} ${base}`);
      assert.match(result.stderr, /Set DOCKET_URL to the verified disposable Docket/);
      assert.doesNotMatch(result.stderr, /CONTACT/);
      assert.doesNotMatch(result.stdout, /Prepared|Paste this into the client/);
    }
  }
});

test('every command refuses a loopback redirect without contacting its target', async () => {
  let targetCalls = 0;
  const target = createServer((_request, response) => {
    targetCalls++;
    response.writeHead(200).end('target');
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  const targetUrl = `http://127.0.0.1:${target.address().port}`;
  const redirect = createServer((_request, response) => {
    response.writeHead(302, { location: targetUrl });
    response.end();
  });
  await new Promise((resolve) => redirect.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${redirect.address().port}`;
    for (const [command, args] of [
      ['preflight', []],
      ['prepare', ['codex']],
      ['check', ['codex', 'RCP-101']],
      ['pdf', []],
    ]) {
      const result = await runSmoke(command, base, args);
      assert.equal(result.code, 1, command);
      assert.equal(targetCalls, 0, command);
    }
  } finally {
    await new Promise((resolve) => redirect.close(resolve));
    await new Promise((resolve) => target.close(resolve));
  }
});

test('prepare creates a shaped sample item and reaches Ready before printing the prompt', async () => {
  await fakeDocket(false, async (base, calls) => {
    const result = await prepare(base);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(
      calls.map((call) => call.name),
      ['create_item', 'set_status', 'set_status'],
    );
    assert.equal(calls[0].args.project, 'RCP');
    assert.match(calls[0].args.outcome_md, /Codex CLI \(host\)/);
    assert.equal(calls[0].args.acceptance.length, 1);
    assert.equal(calls[0].args.shared, 'none');
    assert.deepEqual(
      calls.slice(1).map((call) => call.args.status),
      ['planning', 'ready'],
    );
    assert.match(result.stdout, /Prepared RCP-101 for Codex CLI \(host\)/);
    assert.match(result.stdout, /claim_lead on RCP-101/);
  });
});

test('prepare reports a rejected Ready gate and does not print a client prompt', async () => {
  await fakeDocket(true, async (base, calls) => {
    const result = await prepare(base);
    assert.equal(result.code, 1);
    assert.deepEqual(
      calls.slice(1).map((call) => call.args.status),
      ['planning', 'ready'],
    );
    assert.match(
      result.stderr,
      /Couldn't move RCP-101 to ready: design_review: synthetic Ready hold/,
    );
    assert.doesNotMatch(result.stdout, /Paste this into the client|claim_lead on RCP-101/);
  });
});

test('prepare uses the local owner route when RCP Ready is owner-only', async () => {
  await fakeDocket('owner-only', async (base, calls) => {
    const result = await prepare(base);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      calls.map((call) => call.name),
      ['create_item', 'set_status', 'set_status', 'ownerPatch'],
    );
    assert.match(result.stdout, /Prepared RCP-101 for Codex CLI \(host\)/);
    assert.match(result.stdout, /claim_lead on RCP-101/);
  });
});

test('prepare stops when the owner route is unavailable', async () => {
  await fakeDocket('owner-only-denied', async (base, calls) => {
    const result = await prepare(base);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /owner route: HTTP 403/);
    assert.doesNotMatch(result.stdout, /Prepared|Paste this into the client/);
    assert.equal(calls.at(-1).name, 'ownerPatch');
  });
});

test('owner Ready and MCP close never follow redirects', async () => {
  let targetCalls = 0;
  const target = createServer((_request, response) => {
    targetCalls++;
    response.writeHead(200).end('target');
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  try {
    const targetUrl = `http://127.0.0.1:${target.address().port}`;
    await fakeDocket(
      'owner-only-redirect',
      async (base) => {
        const result = await prepare(base);
        assert.equal(result.code, 1);
        assert.equal(targetCalls, 0);
      },
      targetUrl,
    );
    await fakeDocket(
      'close-redirect',
      async (base) => {
        const result = await prepare(base);
        assert.equal(result.code, 0, result.stderr);
        assert.equal(targetCalls, 0);
      },
      targetUrl,
    );
  } finally {
    await new Promise((resolve) => target.close(resolve));
  }
});

test('preflight readyz never follows a redirect', async () => {
  let targetCalls = 0;
  const target = createServer((_request, response) => {
    targetCalls++;
    response.writeHead(200).end('target');
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  const source = createServer((request, response) => {
    if (request.url === '/healthz') response.writeHead(200).end('healthy');
    else response.writeHead(302, { location: `http://127.0.0.1:${target.address().port}` }).end();
  });
  await new Promise((resolve) => source.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runSmoke('preflight', `http://127.0.0.1:${source.address().port}`);
    assert.equal(result.code, 1);
    assert.equal(targetCalls, 0);
  } finally {
    await new Promise((resolve) => source.close(resolve));
    await new Promise((resolve) => target.close(resolve));
  }
});
