import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { runChannel } from '../../manual-workers/channel.mjs';

const source = (name) => fileURLToPath(new URL('../../manual-workers/' + name, import.meta.url));

test('no-docket-port-forward: provisioning installs only the repo client and the local Orca forward', () => {
  const script = readFileSync(source('remote-worker-provision.sh'), 'utf8');
  execFileSync('bash', ['-n', source('remote-worker-provision.sh')]);
  assert.doesNotMatch(
    script,
    /\s-R|['"]-R|RemoteForward|742[01]|DOCKET_TOKEN|\/tok\b|[a-z]:[\\/]Users[\\/]/,
  );
  assert.match(script, /'-L','127\.0\.0\.1:\$\{PORT\}:127\.0\.0\.1:6768'/);
  for (const name of [
    'docket-mcp.cjs',
    'receive-channel.cjs',
    'render-client.mjs',
    'devbox-docket.yaml',
  ])
    assert.ok(script.includes('$HERE/' + name), name);
});

test(
  'no-docket-port-forward: one authenticated, revocable gateway per manual worker',
  { timeout: 15000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'manual-worker-'));
    const cleanup = [];
    t.after(async () => {
      for (const stop of cleanup) await stop();
      rmSync(home, { recursive: true, force: true });
    });
    const seen = [];
    const upstream = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      seen.push([
        req.method,
        req.url,
        req.headers.authorization,
        req.headers['x-docket-gateway-key'],
      ]);
      res.writeHead(200, { 'mcp-session-id': 'test', 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: { method: body && JSON.parse(body).method } }));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    t.after(() => upstream.close());
    const baseUrl = 'http://127.0.0.1:' + upstream.address().port;
    async function start(worker) {
      const controller = new AbortController();
      let child, argv;
      const launched = Promise.withResolvers();
      const launch = (exe, args) => {
        argv = args;
        child = spawn(process.execPath, [source('receive-channel.cjs')], {
          env: { HOME: home, USERPROFILE: home },
          stdio: ['pipe', 'pipe', 'inherit'],
        });
        launched.resolve(once(createInterface({ input: child.stdout }), 'line'));
        return child;
      };
      const done = runChannel({
        box: 'test',
        worker,
        ssh: 'ssh',
        baseUrl,
        launch,
        signal: controller.signal,
      });
      cleanup.push(async () => {
        controller.abort();
        await done;
      });
      const [line] = await Promise.race([
        launched.promise,
        done.then(() => {
          throw Error('channel stopped');
        }),
      ]);
      const file = join(home, '.docket', 'manual', worker, 'channel.json');
      const { key, port } = JSON.parse(readFileSync(file));
      assert.equal(line, 'Ready for DOCKET_WORKER_ID=' + worker + ' on loopback port ' + port);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(
        argv.filter((a) => a.startsWith('-R') || a.includes(':') || a.includes('RemoteForward')),
        ['-R', `127.0.0.1:${port}:127.0.0.1:${port}`],
      );
      assert.ok(!argv.join(' ').includes(key));
      return {
        url: 'http://127.0.0.1:' + port,
        key,
        stop: async () => {
          controller.abort();
          assert.equal(await done, 0);
          assert.ok(!existsSync(file));
        },
      };
    }
    const first = await start('one');
    const other = await start('two');
    assert.notEqual(first.key, other.key);
    for (const [path, key] of [
      ['/mcp', null],
      ['/mcp', other.key],
      ['/api/bootstrap', first.key],
      ['/api/resource-register/host-list', first.key],
      ['/mcp?q=x', first.key],
    ]) {
      const response = await fetch(first.url + path, {
        headers: key ? { 'x-docket-gateway-key': key } : {},
      });
      assert.equal(response.status, 403);
    }
    assert.deepEqual(seen, []);
    copyFileSync(source('docket-mcp.cjs'), join(home, 'docket-mcp.cjs'));
    writeFileSync(
      join(home, 'docket-mcp-bridge.cjs'),
      execFileSync(process.execPath, ['--experimental-strip-types', source('render-client.mjs')]),
    );
    const client = spawn(
      process.execPath,
      [
        '-e',
        `(async()=>{
    const c=await require('./docket-mcp.cjs')({clientName:'codex'});
    await c.list(); await c.close();
  })()`,
      ],
      {
        cwd: home,
        env: { HOME: home, USERPROFILE: home, DOCKET_WORKER_ID: 'one', DOCKET_TOKEN: 'unused' },
        stdio: 'inherit',
      },
    );
    assert.equal((await once(client, 'exit'))[0], 0);
    assert.deepEqual(
      seen,
      ['POST', 'POST', 'POST', 'DELETE'].map((method) => [method, '/mcp', undefined, undefined]),
    );
    await first.stop();
    await assert.rejects(fetch(first.url + '/mcp'));
    assert.equal((await fetch(other.url + '/mcp')).status, 403);
    await other.stop();
  },
);
