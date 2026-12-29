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
import { runChannel, runCli } from '../../manual-workers/channel.mjs';

const source = (name) => fileURLToPath(new URL('../../manual-workers/' + name, import.meta.url));

test('manual CLI opens exactly one channel against the selected upstream', () => {
  const opened = [];
  const cli = (...args) =>
    runCli(['box', 'worker', ...args], { ssh: 'ssh' }, (options) => opened.push(options.baseUrl));
  cli();
  cli('production');
  cli('dev');
  for (const value of ['both', 'production,dev', 'http://example.org', '']) {
    assert.throws(() => cli(value));
  }
  assert.throws(() => cli('production', 'dev'));
  assert.deepEqual(opened, [
    'http://127.0.0.1:7420',
    'http://127.0.0.1:7420',
    'http://127.0.0.1:7421',
  ]);
});

test('no-docket-port-forward: provisioning installs only the repo client and the local Orca forward', () => {
  const script = readFileSync(source('remote-worker-provision.sh'), 'utf8');
  execFileSync('bash', ['-n', source('remote-worker-provision.sh')]);
  assert.doesNotMatch(
    script,
    /\s-R|['"]-R|RemoteForward|742[01]|DOCKET_TOKEN|TEMP|[a-z]:[\\/]Users[\\/]/,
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
    const rehearsalRequests = [];
    const rehearsal = createServer((req, res) => {
      rehearsalRequests.push([
        req.method,
        req.url,
        req.headers.authorization,
        req.headers['x-docket-gateway-key'],
      ]);
      res.end('changed cursor=2 events=1\n');
    });
    rehearsal.listen(0, '127.0.0.1');
    await once(rehearsal, 'listening');
    t.after(() => rehearsal.close());
    async function start(worker, upstream) {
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
        baseUrl: upstream,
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
    const first = await start('one', baseUrl);
    const other = await start('two', 'http://127.0.0.1:' + rehearsal.address().port);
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
    writeFileSync(
      join(home, 'docket-wait.sh'),
      execFileSync(process.execPath, [
        '--experimental-strip-types',
        source('render-client.mjs'),
        'wait',
      ]),
    );
    const wait = spawn(
      'bash',
      ['docket-wait.sh', '--cursor', '1', '--timeout', '0', '--url', baseUrl],
      {
        cwd: home,
        env: {
          HOME: home,
          USERPROFILE: home,
          PATH: process.env.PATH,
          DOCKET_WORKER_ID: 'two',
          DOCKET_TOKEN: 'unused',
        },
        stdio: 'inherit',
      },
    );
    assert.equal((await once(wait, 'exit'))[0], 0);
    assert.equal(seen.length, 4);
    assert.deepEqual(rehearsalRequests, [
      ['GET', '/agent/changes/wait?format=text&cursor=1&timeout_s=0', undefined, undefined],
    ]);
    await first.stop();
    await assert.rejects(fetch(first.url + '/mcp'));
    assert.equal((await fetch(other.url + '/mcp')).status, 403);
    await other.stop();
  },
);
