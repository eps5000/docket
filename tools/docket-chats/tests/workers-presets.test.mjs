// DKT-787: the runner reads providers.json and sends its box presets to Docket with the worker
// heartbeat, in a header an older Docket ignores. Allow-listed keys only, bounded, masked.
// Made-up values only: no cloud account, no box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { boxSettingProblem } from '../lib/workers/box-loop.mjs';
import {
  BOX_PRESET_HEADER,
  BOX_PRESET_KEYS,
  BOX_PRESET_LIMITS,
  boxPresets,
  boxPresetsHeader,
  createPresetReader,
} from '../lib/workers/boxes.mjs';
import { maskText } from '../lib/workers/box-record.mjs';

const SHIPPED = fileURLToPath(new URL('../providers.json', import.meta.url));
const SECRET = `ghp_${'Made0Up1Token2'.repeat(3)}`;
const decode = (value) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
const settle = () => new Promise((done) => setTimeout(done, 20));
const mask = (text) => maskText(text, []);

const fakeConfig = (provider = 'fakecloud') => ({
  provider,
  create: ['fakecloud', 'create', '{name}'],
  reach: ['fakecloud', 'reach', '{name}'],
  list: ['fakecloud', 'list'],
  delete: ['fakecloud', 'delete', '{name}'],
});

test('the shipped Namespace preset is read with every allow-listed key it has', async () => {
  const presets = boxPresets(JSON.parse(await readFile(SHIPPED, 'utf8')), { mask });
  assert.equal(presets.length, 2);
  assert.equal(presets[1].name, 'daytona');
  assert.deepEqual(presets[1].list, ['docket-box', 'daytona', 'list']);
  const [namespace] = presets;
  assert.equal(namespace.name, 'namespace');
  assert.equal(namespace.provider, 'namespace');
  assert.deepEqual(namespace.reach, ['devbox', 'configure-ssh', '{name}']);
  assert.deepEqual(namespace.stop, ['devbox', 'stop', '{name}', '--force']);
  assert.equal(namespace.stop_keeps_files, true);
  assert.equal(namespace.target, '{name}.devbox.namespace');
  assert.equal(namespace.work_dir, '/workspaces/workers');
  assert.equal(namespace.slots, 3);
  assert.equal(namespace.hourly_price_usd, 0.24);
  assert.equal(namespace.weekly_cap_usd, 20);
  for (const key of Object.keys(namespace)) assert.ok(BOX_PRESET_KEYS.includes(key), key);
});

test('a box saved from the Namespace preset passes the box loop’s target and work_dir check', async () => {
  const [namespace] = boxPresets(JSON.parse(await readFile(SHIPPED, 'utf8')), { mask });
  // As Settings saves it: the config keys of the preset, and nothing of slots or prices.
  const { name, slots, hourly_price_usd, weekly_cap_usd, ...config } = namespace;
  assert.ok(name && slots && hourly_price_usd && weekly_cap_usd);
  assert.equal(boxSettingProblem({ name: 'Namespace', config }), undefined);
  const { target, work_dir, ...typedIn } = config;
  assert.ok(target && work_dir);
  assert.equal(
    boxSettingProblem({ name: 'Namespace', config: typedIn }),
    'Namespace has no target and no work_dir',
  );
});

test('only allow-listed keys leave the runner, and a secret-shaped value is masked', () => {
  const presets = boxPresets(
    {
      leaky: {
        slots: 2,
        hourly_price_usd: 1,
        weekly_cap_usd: 5,
        api_key: 'top-level-unknown-key-value',
        config: {
          ...fakeConfig(),
          create: ['fakecloud', 'create', '{name}', '--token', SECRET],
          token: 'an-unknown-key-in-the-config',
          name_prefix: 'not-on-the-list',
        },
      },
    },
    { mask },
  );
  const text = JSON.stringify(presets);
  assert.ok(!text.includes(SECRET), 'the token never leaves the runner');
  assert.ok(!/api_key|"token"|name_prefix|unknown/.test(text), text);
  assert.deepEqual(presets[0].create, [
    'fakecloud',
    'create',
    '{name}',
    '--token',
    '[masked secret]',
  ]);
  assert.deepEqual(Object.keys(presets[0]).sort(), [
    'create',
    'delete',
    'hourly_price_usd',
    'list',
    'name',
    'provider',
    'reach',
    'slots',
    'weekly_cap_usd',
  ]);
});

test('a secret-shaped name, target or working folder is masked as well as a command', () => {
  const [preset] = boxPresets(
    {
      [`n-${SECRET}`]: {
        config: { ...fakeConfig(), target: `${SECRET}.example`, work_dir: `/w/${SECRET}` },
      },
    },
    { mask },
  );
  assert.equal(preset.name, 'n-[masked secret]');
  assert.equal(preset.target, '[masked secret].example');
  assert.equal(preset.work_dir, '/w/[masked secret]');
});

test('a credential-shaped value is dropped whole, so Settings shows the preset as unusable', () => {
  const [preset] = boxPresets(
    {
      shapes: {
        config: {
          ...fakeConfig(),
          create: ['fakecloud', 'create', '{name}', '--token=made-up-value', '--password=x1'],
          reach: ['fakecloud', 'reach', '{name}', '--secret', 'made-up-value'],
          list: ['fakecloud', 'list', '-H', 'Authorization: Bearer', 'made-up'],
          delete: ['NSC_TOKEN=made-up', 'API_KEY=x', 'fakecloud', 'delete', '{name}'],
          setup: ['curl', 'https://user:made-up-pass@example.com/x', 'Bearer', 'abc'],
          target: 'user:made-up-pass@box.example',
        },
      },
    },
    { mask },
  );
  const M = '[masked secret]';
  assert.deepEqual(preset.create, ['fakecloud', 'create', '{name}', M, M]);
  assert.deepEqual(preset.reach, ['fakecloud', 'reach', '{name}', '--secret', M]);
  assert.deepEqual(preset.list, ['fakecloud', 'list', '-H', M, M]);
  assert.deepEqual(preset.delete, [M, M, 'fakecloud', 'delete', '{name}']);
  assert.deepEqual(preset.setup, ['curl', M, 'Bearer', M]);
  assert.equal(preset.target, M);
  assert.ok(!JSON.stringify(preset).includes('made-up'));
  // Round 2: a credential name anywhere, as a word part; a header; Bearer of any length.
  const shapes = [
    '--env=GITHUB_TOKEN=made-up',
    'NSC_AUTH=made-up',
    'apiToken=made-up',
    'ACCESS_TOKEN_VALUE=made-up',
    'https://example.com/x?token=made-up',
    'https://example.com/x?a=1&access_token=made-up',
    'https://example.com/x?client_secret=made-up',
    'X-Api-Key: made-up',
    'Authorization: Basic made-up',
    'Private-Token: made-up',
    'Authorization: Bearer abc123',
    'Bearer abc',
  ];
  const [round2] = boxPresets(
    {
      r2: {
        config: {
          ...fakeConfig(),
          setup: ['fakecloud', ...shapes],
          target: 'box.example/x?password=made-up',
        },
      },
    },
    { mask },
  );
  assert.deepEqual(round2.setup, ['fakecloud', ...shapes.map(() => M)]);
  assert.equal(round2.target, M);
  // Ordinary flags and assignments stay: key and token only as a whole word part, and a flag that
  // names a file; -p, --pass and --auth with a separate value are left alone (-p is often a port).
  const ordinary = [
    '--keyboard=us',
    '--monkey=1',
    '--token-file=/etc/x',
    '--token-file',
    '/etc/x',
    'builtin:default',
    '-p',
    '2222',
  ];
  const [kept] = boxPresets(
    { ok2: { config: { ...fakeConfig(), setup: ['fakecloud', ...ordinary] } } },
    { mask },
  );
  assert.deepEqual(kept.setup, ['fakecloud', ...ordinary]);
  // Ordinary flags and assignments stay.
  const [plain] = boxPresets(
    {
      ok: {
        config: {
          ...fakeConfig(),
          setup: ['env', 'PATH=/usr/bin', '--no_checkout', '--size', 's'],
        },
      },
    },
    { mask },
  );
  assert.deepEqual(plain.setup, ['env', 'PATH=/usr/bin', '--no_checkout', '--size', 's']);
});

test('a broken providers.json and a left-out preset are logged once each, until that changes', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'docket-787-log-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'providers.json');
  const logged = [];
  const reader = createPresetReader({ path, mask, log: (line) => logged.push(line), everyMs: 0 });
  const read = async () => {
    reader.now();
    await settle();
  };
  await writeFile(path, '{ not json');
  await read();
  await read();
  assert.deepEqual(logged, ["Box presets not sent: providers.json can't be read or isn't JSON"]);
  const big = (i) => ({
    config: { ...fakeConfig(`big${i}`), setup: Array.from({ length: 30 }, () => 's'.repeat(120)) },
  });
  await writeFile(path, JSON.stringify({ a: big(0), b: big(1) }));
  await read();
  await read();
  assert.equal(logged.length, 2);
  assert.match(logged[1], /^Box preset b left out/);
  await writeFile(path, '{ not json');
  await read();
  assert.equal(logged.length, 3);
});

test('a secret the runner knows is masked too, not only the usual shapes', () => {
  const known = 'made-up-sign-in-secret-0123456789';
  const presets = boxPresets(
    { mine: { config: { ...fakeConfig(), setup: ['sh', '-c', `echo ${known}`] } } },
    { mask: (text) => maskText(text, [known]) },
  );
  assert.deepEqual(presets[0].setup, ['sh', '-c', 'echo [masked secret]']);
});

test('presets are bounded in count, in each value and in the header’s length', () => {
  const many = Object.fromEntries(
    Array.from({ length: 14 }, (_, i) => [`p${i}`, { config: fakeConfig(`cloud${i}`) }]),
  );
  assert.equal(boxPresets(many, { mask }).length, BOX_PRESET_LIMITS.count);
  assert.equal(BOX_PRESET_LIMITS.count, 10);

  const wrong = boxPresets(
    {
      long: { config: { ...fakeConfig(), create: ['fakecloud', 'x'.repeat(501), '{name}'] } },
      slots: { slots: 0, config: fakeConfig() },
      price: { hourly_price_usd: -1, config: fakeConfig() },
      keeps: { config: { ...fakeConfig(), stop_keeps_files: 'yes' } },
      nolist: { config: { ...fakeConfig(), list: [] } },
      name: { config: { ...fakeConfig(), provider: '' } },
      fine: { config: fakeConfig() },
    },
    { mask },
  );
  assert.deepEqual(
    wrong.map((preset) => preset.name),
    ['fine'],
  );

  // Big presets: only as many as fit in the header's bound go; the header stays inside it.
  const big = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [
      `big${i}`,
      {
        config: {
          ...fakeConfig(`big${i}`),
          setup: Array.from({ length: 30 }, (_, j) => `${'s'.repeat(40)}${j}`),
        },
      },
    ]),
  );
  const logged = [];
  const header = boxPresetsHeader(boxPresets(big, { mask }), (line) => logged.push(line));
  assert.ok(header.length <= BOX_PRESET_LIMITS.header_chars, `${header.length}`);
  assert.equal(BOX_PRESET_LIMITS.header_chars, 8192);
  const sent = decode(header);
  assert.ok(sent.length > 0 && sent.length < 10, `${sent.length}`);
  assert.deepEqual(
    sent.map((preset) => preset.name),
    Array.from({ length: sent.length }, (_, i) => `big${i}`),
  );
  assert.ok(
    logged.some((line) => line.includes(`big${sent.length}`)),
    logged.join('\n'),
  );
  assert.ok(/^[A-Za-z0-9_-]*$/.test(header), 'plain ASCII');
});

/** A runner with a fake Docket that records each request's headers and body. */
async function runner(t, providersPath, credentials) {
  const root = await mkdtemp(join(tmpdir(), 'docket-787-'));
  const requests = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    requests.push({ path, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const reply = (body) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    if (path === '/agent/workers/machines') return reply({ machines: [] });
    if (path === '/agent/workers/heartbeat')
      return reply({ accepted: true, machines: [], workers: [], instructions: [] });
    return new Response('{}', { status: 404 });
  };
  const loop = createDispatchLoop({
    home: root,
    runnerId: 'runner-787',
    baseUrl: 'http://127.0.0.1:7420',
    hostCapability: 'host_test_capability',
    fetchImpl,
    mcp: { close: async () => {} },
    agents: [],
    machines: { local: {}, ssh: {}, box: {} },
    providersPath,
    ...(credentials && { credentials }),
    log: () => {},
  });
  t.after(async () => {
    await loop.close();
    await rm(root, { recursive: true, force: true });
  });
  return { loop, requests, root };
}

test('the heartbeat carries the presets in a header; its body is the one an older Docket takes', async (t) => {
  const x = await runner(t, SHIPPED);
  await x.loop.heartbeat();
  await settle();
  await x.loop.heartbeat();
  const beats = x.requests.filter((request) => request.path === '/agent/workers/heartbeat');
  const last = beats.at(-1);
  const sent = decode(last.headers[BOX_PRESET_HEADER]);
  assert.equal(BOX_PRESET_HEADER, 'x-docket-runner-box-presets');
  assert.deepEqual(
    sent.map((preset) => [preset.name, preset.target, preset.work_dir]),
    [
      ['namespace', '{name}.devbox.namespace', '/workspaces/workers'],
      ['daytona', '{name}.daytona.docket', '/home/daytona/workers'],
    ],
  );
  // A newer runner with an older Docket: the strict body has exactly its four keys.
  for (const beat of beats)
    assert.deepEqual(Object.keys(beat.body).sort(), [
      'idempotency_key',
      'machines',
      'runner_id',
      'workers',
    ]);
  assert.ok(!JSON.stringify(beats.map((beat) => beat.body)).includes('devbox'));
  // Only the heartbeat carries them.
  for (const request of x.requests.filter((one) => one.path !== '/agent/workers/heartbeat'))
    assert.equal(request.headers[BOX_PRESET_HEADER], undefined, request.path);
});

test('a missing or broken providers.json sends no header, so Docket keeps what it had', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'docket-787-file-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const broken = join(folder, 'providers.json');
  await writeFile(broken, '{ not json');
  for (const path of [join(folder, 'missing.json'), broken]) {
    const x = await runner(t, path);
    await x.loop.heartbeat();
    await settle();
    await x.loop.heartbeat();
    const beat = x.requests.filter((one) => one.path === '/agent/workers/heartbeat').at(-1);
    assert.equal(beat.headers[BOX_PRESET_HEADER], undefined, path);
  }
});

test('the heartbeat masks a secret only the runner knows (its credentials’ mask)', async (t) => {
  const known = 'made-up-sign-in-secret-0123456789';
  const folder = await mkdtemp(join(tmpdir(), 'docket-787-known-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'providers.json');
  await writeFile(
    path,
    JSON.stringify({ mine: { config: { ...fakeConfig(), setup: ['fakecloud', 'login', known] } } }),
  );
  const credentials = {
    savedProjectsNow: () => undefined,
    mask: (text) => maskText(String(text), [known]),
  };
  const x = await runner(t, path, credentials);
  await x.loop.heartbeat();
  await settle();
  await x.loop.heartbeat();
  const beat = x.requests.filter((one) => one.path === '/agent/workers/heartbeat').at(-1);
  const [sent] = decode(beat.headers[BOX_PRESET_HEADER]);
  assert.deepEqual(sent.setup, ['fakecloud', 'login', '[masked secret]']);
});
