import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./docket-lead-release.mjs', import.meta.url));

test('host helper sends one bounded release to loopback with host proof', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'docket-lead-release-'));
  const keyFile = join(folder, 'host-capability');
  const key = 'fake-host-capability-32-characters-only';
  await writeFile(keyFile, key);
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({
      path: request.url,
      method: request.method,
      capability: request.headers['x-docket-host-capability'],
      body: JSON.parse(body),
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ id: 'DKT-226', released_run_id: 'run_old' }));
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const env = {
      ...process.env,
      DOCKET_SYNC_HOST_KEY_FILE: keyFile,
      DOCKET_BASE_URL: `http://127.0.0.1:${address.port}`,
    };
    const result = await run(process.execPath, [script, 'DKT-226', 'Lost session.'], { env });
    assert.match(result.stdout, /DKT-226: released run_old/);
    assert.deepEqual(requests, [
      {
        path: '/agent/standalone-lead-release',
        method: 'POST',
        capability: key,
        body: { id: 'DKT-226', reason: 'Lost session.' },
      },
    ]);
    await assert.rejects(
      run(process.execPath, [script, 'DKT-226'], {
        env: { ...env, DOCKET_BASE_URL: 'https://example.com' },
      }),
      { code: 2 },
    );
    assert.equal(requests.length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  }
});
