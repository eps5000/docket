import { channel } from 'node:diagnostics_channel';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, stat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBoxCommands } from '../lib/workers/boxes.mjs';
import { createCredentials, saveProviderKey } from '../lib/workers/credentials.mjs';
import { fakeDaytona } from './fake-daytona.mjs';

const name = 'docket-aaaaaaaa-abc';
const preset = JSON.parse(await readFile(new URL('../providers.json', import.meta.url))).daytona;
const flags = [
  '--region',
  'us',
  '--auto-stop',
  '31',
  '--auto-archive',
  '1550',
  '--cpu',
  '8',
  '--memory',
  '16',
  '--disk',
  '10',
  '--auto-delete',
];
async function fixture(t) {
  const fake = await fakeDaytona(t);
  const home = await mkdtemp(join(tmpdir(), 'daytona-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const credentials = createCredentials({ home });
  fake.key = 'fake-daytona-first-value';
  await saveProviderKey(home, 'daytona', fake.key);
  const log = [];
  const secrets = new Set();
  const command = (...extra) =>
    createBoxCommands(
      {
        ...preset.config,
        box_settings: { create_flags: [...flags, ...extra] },
      },
      {
        readProviderKey: credentials.readProviderKey,
        daytonaTestUrl: fake.url,
        home,
        addKnownSecret: (value) => {
          secrets.add(value);
          credentials.addKnownSecret(value);
        },
        log: (line) => log.push(line),
      },
    );
  return { fake, home, credentials, log, secrets, command, box: command('1440') };
}
test('Daytona preset keeps files and renews access over stream', () => {
  assert.ok(preset);
  assert.equal(preset.config.stop_keeps_files, true);
  assert.equal(preset.config.docket_link, 'stream');
  assert.equal(preset.config.reach_each_connect, true);
  assert.deepEqual(preset.config.box_settings.provider_lifecycle, {
    auto_stop_min: 45,
    auto_archive_min: 1440,
  });
});
test('Daytona creates the claimed shape and snapshot, lists all pages, checks, stops and deletes', async (t) => {
  const { box, fake, command } = await fixture(t);
  assert.deepEqual(await box.create(name), { result: 'done' });
  const body = {
    name,
    target: 'us',
    cpu: 8,
    memory: 16,
    disk: 10,
    autoStopInterval: 31,
    autoArchiveInterval: 1550,
    autoDeleteInterval: 1440,
    labels: { docket: 'true', dispatch: 'dp_ABC', instance: 'aaaaaaaa' },
  };
  assert.deepEqual(fake.calls[0].body, body);
  assert.deepEqual(await command('never', '--snapshot', 'docket-test').create(name), {
    result: 'done',
  });
  assert.deepEqual(fake.calls[1].body, {
    ...body,
    autoDeleteInterval: -1,
    snapshot: 'docket-test',
  });
  assert.deepEqual(await box.list(), { result: 'done', names: ['first', 'second'] });
  assert.equal(fake.calls[3].cursor, 'page +2');
  assert.equal(await box.check(), 'works');
  assert.deepEqual(await box.stop(name), { result: 'done' });
  assert.deepEqual(await box.delete(name), { result: 'done' });
  assert.deepEqual(
    fake.calls.map((c) => c.method + ' ' + c.path),
    [
      'POST /sandbox',
      'POST /sandbox',
      ...Array(4).fill('GET /sandbox'),
      'POST /sandbox/' + name + '/stop',
      'DELETE /sandbox/' + name + '/ssh-access',
      'DELETE /sandbox/' + name,
    ],
  );
  assert.ok(fake.calls.every((c) => c.authorized));
});
test('only whole Daytona refusals count and incomplete pages never establish absence', async (t) => {
  const { box, fake, log } = await fixture(t);
  for (const [status, message, why] of [
    [409, 'Sandbox with name already exists', 'exists'],
    ...['memory', 'CPU', 'disk'].map((resource) => [
      400,
      'Total ' + resource + ' limit exceeded: details',
      'capacity',
    ]),
    [400, 'Other Total memory limit exceeded'],
    [503, 'refused: key'],
  ]) {
    fake.reply = (_, res) => {
      res.statusCode = status;
      return { message: message + ' private-body' };
    };
    assert.deepEqual(
      await box.create(name),
      why
        ? { result: 'refused', why, capacity: why === 'capacity' }
        : { result: 'unclear', why: 'failed' },
    );
  }
  fake.reply = ({ cursor }, res) => {
    if (cursor) res.statusCode = 500;
    return { items: [{ name: 'partial' }], nextCursor: 'again' };
  };
  assert.equal((await box.list()).result, 'unclear');
  for (const page of [
    { items: [] },
    { items: [{}], nextCursor: null },
    { items: [], nextCursor: 'same' },
  ]) {
    fake.reply = () => page;
    assert.equal((await box.list()).result, 'unclear');
  }
  assert.doesNotMatch(log.join(' '), /private-body|partial/);
});
test('Daytona rejects only the saved key used for the call and rotates without restart', async (t) => {
  const { box, home, fake, credentials, log } = await fixture(t);
  const children = [];
  const capture = ({ process: child }) => children.push(child);
  const spawned = channel('child_process');
  spawned.subscribe(capture);
  t.after(() => spawned.unsubscribe(capture));
  const old = fake.key;
  for (const status of [401, 403]) {
    fake.reply = (_, res) => {
      res.statusCode = status;
      return { message: old };
    };
    assert.deepEqual(await box.list(), { result: 'refused', why: 'key' });
    assert.equal((await credentials.providerKeyStatus()).daytona.accepted, false);
    assert.equal(await box.check(), 'key not accepted');
  }
  fake.key = 'fake-daytona-replacement';
  await saveProviderKey(home, 'daytona', fake.key);
  assert.equal((await credentials.providerKeyStatus()).daytona.accepted, undefined);
  fake.reply = () => ({ state: 'started' });
  assert.equal((await box.create(name)).result, 'done');
  assert.ok(fake.calls.every((c) => c.authorized));
  assert.equal((await credentials.providerKeyStatus()).daytona.accepted, true);
  const argv = children.map((child) => child.spawnargs);
  assert.ok(argv.some((args) => args.includes('create')));
  assert.doesNotMatch(
    JSON.stringify([argv, log, fake.calls, await credentials.providerKeyStatus()]),
    /fake-daytona-/,
  );
});
test('vendored Daytona SDK contains no OpenTelemetry runtime or imports', async () => {
  const bundle = await readFile(new URL('../vendor/daytona-sdk.mjs', import.meta.url), 'utf8');
  assert.equal(
    /opentelemetry|OTLPTraceExporter|BatchSpanProcessor|DAYTONA_\w*OTEL/i.test(bundle),
    false,
  );
});

test('a late refusal cannot mark the replacement key and missing keys never contact Daytona', async (t) => {
  const { home, credentials, fake, box } = await fixture(t);
  const observation = {};
  await credentials.readProviderKey('daytona', observation);
  await saveProviderKey(home, 'daytona', 'fake-daytona-third-value');
  await observation.record(false);
  assert.equal((await credentials.providerKeyStatus()).daytona.accepted, undefined);
  await rm(join(home, 'provider-keys', 'daytona'));
  assert.equal(await box.check(), 'no key saved');
  assert.equal(fake.calls.length, 0);
});

test('docket-box check daytona prints a plain result and no provider diagnostics', async (t) => {
  const fake = await fakeDaytona(t);
  fake.key = 'fake-daytona-check-value';
  const run = () =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../lib/workers/providers/daytona.mjs', import.meta.url)),
        'check',
        'daytona',
      ],
      {
        env: {
          ...process.env,
          DOCKET_BOX_KEY: fake.key,
          DOCKET_DAYTONA_TEST_URL: fake.url,
          DAYTONA_OTEL_ENABLED: 'true',
        },
      },
    );
  assert.deepEqual(await run(), { stdout: 'works\n', stderr: '' });
  fake.reply = (_, res) => {
    res.statusCode = 403;
    return { message: fake.key };
  };
  await assert.rejects(run(), { stdout: '', stderr: 'key not accepted\n', code: 1 });
  assert.equal(fake.calls.length, 3);
});

test('Daytona reach pins the gateway privately, masks each token and revokes all before delete', async (t) => {
  const { box, fake, home, secrets, log, credentials } = await fixture(t);
  const live = new Set();
  let serial = 0;
  fake.reply = ({ method, path }) => {
    if (path.endsWith('/ssh-access')) {
      if (method === 'DELETE') {
        live.clear();
        return {};
      }
      const token = 'fake-access-token-' + ++serial;
      live.add(token);
      return { token };
    }
    return { state: 'started' };
  };
  for (let i = 1; i <= 2; i++) {
    const answer = await box.reach(name);
    assert.equal(answer.result, 'done');
    const file = join(home, 'provider-hosts');
    const known = join(home, 'daytona-known-hosts');
    for (const path of [file, known]) assert.equal((await stat(path)).mode & 0o077, 0);
    const { stdout } = await promisify(execFile)('ssh', [
      '-G',
      '-F',
      file,
      name + '.daytona.docket',
    ]);
    const token = 'fake-access-token-' + i;
    assert.ok(stdout.includes('user ' + token + '\n'));
    assert.ok(stdout.includes('hostname ssh.app.daytona.io\n'));
    assert.ok(stdout.includes('stricthostkeychecking accept-new'));
    assert.ok(stdout.includes(known));
    assert.ok(secrets.has(token));
    assert.ok(!credentials.mask('ssh error ' + token).includes(token));
    assert.ok(!JSON.stringify([answer, log]).includes(token));
  }
  assert.equal(live.size, 2);
  assert.equal((await box.delete(name)).result, 'done');
  assert.equal(live.size, 0);
  assert.equal(fake.calls.at(-2).path, '/sandbox/' + name + '/ssh-access');
});

test('Daytona rejects malformed SSH entries and stops deletion on failed revoke', async (t) => {
  const { fake, box, home, log } = await fixture(t);
  fake.reply = () => ({ token: 'fake-invalid-token\nHost *' });
  assert.equal((await box.reach(name)).result, 'unclear');
  await assert.rejects(stat(join(home, 'provider-hosts')), { code: 'ENOENT' });
  fake.reply = (_, res) => {
    res.statusCode = 503;
    return { message: 'fake-invalid-token' };
  };
  assert.equal((await box.delete(name)).result, 'unclear');
  assert.equal(fake.calls.at(-1).path, '/sandbox/' + name + '/ssh-access');
  assert.ok(!log.join(' ').includes('fake-invalid-token'));
});

test('Daytona renewals preserve existing stream aliases and their options', async (t) => {
  const { fake, box, home } = await fixture(t);
  const hosts = join(home, 'provider-hosts');
  const other = 'Host other-stream\n  HostName other.example.org\n  User other-user\n';
  await writeFile(hosts, other, { mode: 0o600 });
  fake.reply = () => ({ token: 'fake-daytona-token-value' });
  for (let i = 0; i < 2; i++) assert.equal((await box.reach(name)).result, 'done');
  const { stdout } = await promisify(execFile)('ssh', ['-G', '-F', hosts, 'other-stream']);
  assert.ok(stdout.includes('hostname other.example.org\n'));
  assert.ok(stdout.includes('user other-user\n'));
  assert.equal((await readFile(hosts, 'utf8')).match(/Include /g)?.length, 1);
});

async function snapshotFixture(t) {
  const { projectSnapshot } = await import('../lib/workers/box-loop.mjs');
  const { home, fake, box } = await fixture(t);
  const dockerfile = join(home, 'Dockerfile');
  await writeFile(dockerfile, 'FROM alpine\n');
  const snapshots = new Map(),
    sandboxes = [];
  let failure;
  fake.reply = ({ method, path, body }, res) => {
    if (path.startsWith('/snapshots') && failure === 'rights') {
      res.statusCode = 403;
      return { message: 'Access denied' };
    }
    if (path === '/snapshots' && method === 'POST') {
      const item = {
        name: body.name,
        id: 'snapshot-' + fake.calls.length,
        state: failure === 'build' ? 'build_failed' : 'active',
        createdAt: new Date(1000 * fake.calls.length).toISOString(),
      };
      snapshots.set(item.name, item);
      return { ...item, state: 'building' };
    }
    if (path === '/snapshots') return { items: [...snapshots.values()], page: 1, totalPages: 1 };
    if (path.startsWith('/snapshots/')) {
      const id = path.split('/').pop();
      if (method === 'DELETE') {
        const match = [...snapshots.values()].find((item) => item.id === id);
        return match && snapshots.delete(match.name);
      }
      if (!snapshots.has(id)) res.statusCode = 404;
      return snapshots.get(id) ?? {};
    }
    if (method === 'POST') {
      assert.equal(snapshots.get(body.snapshot)?.state, 'active');
      sandboxes.push(body);
      return { state: 'started' };
    }
    return { items: sandboxes, nextCursor: null };
  };
  const git = (...args) =>
    promisify(execFile)(
      'git',
      [
        '-c',
        'user.name=eps5000',
        '-c',
        'user.email=6395599+eps5000@users.noreply.github.com',
        ...args,
      ],
      { cwd: home },
    );
  await git('init', '-b', 'main');
  const commit = async () => {
    await git('add', '--', 'Dockerfile');
    await git('commit', '-m', 'Dockerfile change');
  };
  await commit();
  let serial = 100;
  const progress = [];
  const start = (vcpu = 8, repository = home, token) =>
    projectSnapshot(
      {
        dispatch: { project_key: 'DKT' },
        workspace: { repository, base_ref: 'origin/main' },
        commands: () => box,
        name: 'docket-aaaaaaaa-' + serial++,
      },
      {
        dockerfile: 'Dockerfile',
        size: { vcpu, ram_gib: 16, disk_gib: 10 },
        time_limits: { snapshot_min: 1 },
      },
      undefined,
      async () => token,
      (message) => progress.push(message),
    );
  return {
    progress,
    start,
    home,
    commit,
    snapshots,
    sandboxes,
    dockerfile,
    fake,
    fail: (why) => {
      failure = why;
    },
  };
}

test('Dockerfile starts share a build, reuse it, and prune only unused project snapshots', async (t) => {
  const { progress, start, snapshots, sandboxes, dockerfile, fake, commit } =
    await snapshotFixture(t);
  for (const result of await Promise.all([start(), start()])) assert.equal(result.result, 'done');
  assert.equal(progress.filter((step) => step === 'Building Daytona snapshot').length, 2);
  assert.equal(progress.at(-1), 'Starting Daytona sandbox');
  await writeFile(dockerfile, 'FROM uncommitted\n');
  await start();
  const builds = () => fake.calls.filter((c) => c.path === '/snapshots' && c.method === 'POST');
  assert.equal(builds().length, 1);
  const first = builds()[0].body;
  assert.match(first.name, /^docket-DKT-[a-f0-9]{12}$/);
  assert.equal(first.buildInfo.dockerfileContent, 'FROM alpine\n');
  assert.deepEqual(
    sandboxes.map((s) => s.snapshot),
    Array(3).fill(first.name),
  );
  await writeFile(dockerfile, 'FROM debian\n');
  await commit();
  await start();
  assert.equal(builds().length, 2);
  assert.ok(snapshots.has(first.name));
  sandboxes.length = 0;
  const foreign = 'docket-DKT-extra-0123456789ab';
  snapshots.set(foreign, { name: foreign, id: foreign, createdAt: first.createdAt });
  await start(4);
  assert.equal(builds().length, 3);
  assert.equal(builds()[2].body.cpu, 4);
  assert.deepEqual([...snapshots.keys()], [foreign, builds()[2].body.name]);
});
test('snapshot rights, failed builds and missing files fail before sandbox creation', async (t) => {
  const { start, fail, sandboxes, dockerfile, commit } = await snapshotFixture(t);
  fail('rights');
  assert.deepEqual(await start(), { result: 'refused', why: 'snapshot_rights' });
  fail('build');
  assert.equal((await start()).why, 'snapshot_build');
  await rm(dockerfile);
  await commit();
  assert.equal((await start()).why, 'dockerfile');
  assert.equal(sandboxes.length, 0);
});

test('a COPY source uses the Dockerfile context and denied upload access stops the build', async (t) => {
  const { home, box, fake } = await fixture(t);
  const dockerfile = join(home, 'Dockerfile');
  await writeFile(dockerfile, 'FROM alpine\nCOPY input.txt /input.txt\n');
  await writeFile(join(home, 'input.txt'), 'fixture');
  fake.reply = ({ path }, res) => {
    res.statusCode = path === '/object-storage/push-access' ? 403 : 404;
    return { message: res.statusCode === 403 ? 'Access denied' : 'Not found' };
  };
  const result = await box.snapshotEnsure(name, {
    snapshot: 'docket-DKT-123456789abc',
    dockerfile,
    size: { vcpu: 2, ram_gib: 4, disk_gib: 10 },
    limitMs: 10000,
  });
  assert.deepEqual(
    fake.calls.map((c) => c.path),
    ['/snapshots/docket-DKT-123456789abc', '/object-storage/push-access'],
  );
  assert.deepEqual(result, { result: 'refused', why: 'snapshot_rights' });
});

test('pruning preserves private lookalikes with no Docket creation record', async (t) => {
  const { start, snapshots, fake } = await snapshotFixture(t);
  const manual = 'docket-DKT-0123456789ab';
  snapshots.set(manual, {
    name: manual,
    id: 'manual-id',
    general: false,
    createdAt: new Date(0).toISOString(),
  });
  assert.equal((await start()).result, 'done');
  assert.deepEqual(
    fake.calls.filter((c) => c.method === 'DELETE').map((c) => c.path),
    [],
  );
  assert.ok(snapshots.has(manual));
});

test(
  'private GitHub snapshot clone uses the saved project token only for clone',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { start, home } = await snapshotFixture(t);
    const original = process.env.PATH;
    const git = (await promisify(execFile)('which', ['git'])).stdout.trim();
    const secret = 'fixture-private-github-value';
    const shim = join(home, 'git');
    await writeFile(
      shim,
      `#!/bin/sh
case "$*" in
  *fixture-private-github-value*) exit 10 ;;
  *https://github.com/example/private.git*)
    test "$GIT_CONFIG_PARAMETERS" = "'credential.helper='" || exit 11
    test "$("$GIT_ASKPASS" "Password for 'https://x-access-token@github.com': ")" = fixture-private-github-value || exit 12
    if "$GIT_ASKPASS" "Password for 'https://x-access-token@example.com': "; then exit 13; fi
    for last do :; done
    exec "${git}" clone --no-checkout --branch main -- "${home}" "$last" ;;
  *) test -z "$DOCKET_GIT_PASSWORD" || exit 14
    exec "${git}" "$@" ;;
esac
`,
      { mode: 0o700 },
    );
    process.env.PATH = home + ':' + original;
    try {
      assert.equal((await start(8, 'example/private', secret)).result, 'done');
    } finally {
      process.env.PATH = original;
    }
  },
);
