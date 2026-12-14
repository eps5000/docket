import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxName, createBoxCommands } from '../lib/workers/boxes.mjs';

// No test here uses a real box or a cloud account.
const FAKE = fileURLToPath(new URL('./fake-provider.mjs', import.meta.url));
const NAME = 'docket-dp--01k-a';
const COMMANDS = ['create', 'reach', 'setup', 'list', 'stop', 'delete'];
const EMPTY = 'No devbox available yet. Try running `devbox create`.';
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function provider(t, plan = {}, changes = {}, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'docket-boxes-'));
  const lines = async (file) =>
    existsSync(join(dir, file)) ? (await readFile(join(dir, file), 'utf8')).trim().split('\n') : [];
  t.after(async () => {
    for (const pid of await lines('pids')) {
      try {
        process.kill(Number(pid), 'SIGKILL');
      } catch {
        // Already gone, as it should be.
      }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await writeFile(join(dir, 'plan.json'), JSON.stringify(plan));
  const call = (kind) => [process.execPath, FAKE, dir, kind, '{name}'];
  const config = {
    provider: 'fake',
    ...Object.fromEntries(COMMANDS.map((kind) => [kind, call(kind)])),
    list: [process.execPath, FAKE, dir, 'list'],
    stop_keeps_files: true,
    ...changes,
  };
  const log = [];
  return {
    dir,
    log,
    lines,
    boxes: createBoxCommands(config, { log: (line) => log.push(line), drainMs: 300, ...options }),
  };
}

const alive = (pid) => {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};
async function allGone(pids) {
  const deadline = Date.now() + 5000;
  while (pids.some(alive) && Date.now() < deadline) await wait(50);
  return pids.filter(alive);
}

const unclear = { result: 'unclear' };
const done = { result: 'done' };
const no = { result: 'refused' };
const boxFor = (...names) => JSON.stringify(names.map((name) => ({ id: 'x', name })));
const all = (does, plan, expected, extra = {}) =>
  COMMANDS.map((command) => ({ command, does, plan, expected, ...extra }));
const except = (rows, command, expected) =>
  rows.map((row) => (row.command === command ? { ...row, expected } : row));
const SIGNED_OUT = '{"error":{"message":"not logged in, run `devbox login` to authenticate"}}\n';
const LIMIT_REACHED =
  'rpc error: code = ResourceExhausted desc = failed to create devbox: per-user devbox limit reached (3). Remove unused devboxes, then retry (rid=in7qasi0)\n';

// What the provider did, and the answer the core gets. The texts marked "real" come from devbox 0.0.216.
const ANSWERS = [
  ...except(all('exit 0', { out: 'ok\n', err: 'Warning: an old file\n' }, done), 'list', unclear),
  ...except(all('exit 0, no output', {}, done), 'list', unclear),
  ...all('exit 1, no output', { exit: 1 }, unclear),
  ...all('exit 1, a text nobody knows', { exit: 1, err: 'something odd happened\n' }, unclear),
  ...all(
    'exit 1, connection lost (real)',
    { exit: 1, err: 'rpc error: code = Unavailable desc = connection error: dial tcp: refused\n' },
    unclear,
  ),
  ...all('exit 1, timed out', { exit: 1, err: 'HCS_E_CONNECTION_TIMEOUT\n' }, unclear),
  ...except(all('exit 1, not signed in (real)', { exit: 1, err: SIGNED_OUT }, no), 'list', unclear),
  ...all(
    'exit 1, a refusal in output that was cut off',
    { exit: 1, err: SIGNED_OUT, flood: 'stderr' },
    unclear,
  ),
  ...all('no answer until the limit', { out: boxFor(NAME), then: 'hang' }, unclear, {
    limitMs: 1500,
  }),
  ...all('stopped by the runner', { out: boxFor(NAME), then: 'hang' }, unclear, { abort: true }),
  ...all('killed while its child lives', { children: 1, then: 'die' }, unclear),
  ...all('exit 0 while its child still writes', { out: boxFor(NAME), children: 1 }, unclear),
  ...all('cannot be started', {}, unclear, { missing: true }),
  ...[
    ['no slot left (real)', LIMIT_REACHED, true],
    ['quota used up', 'Error: you have exceeded your CPU quota\n', true],
    ['no machine free', 'No capacity in region ord\n', true],
    [
      'the name is taken (real)',
      `rpc error: code = AlreadyExists desc = failed to create devbox: devbox name "${NAME}" already exists (rid=m8)\n`,
      false,
    ],
    ['the name is too long (real)', 'name must be at most 63 characters\n', false],
    ['a bad size (real)', 'invalid size "zz", expected one of: s, m, l, xl\n', false],
    [
      'a bad image (real)',
      'rpc error: code = InvalidArgument desc = could not pull base image (rid=vt)\n',
      false,
    ],
    ['a bad option', 'unknown flag: --nope\n', false],
  ].map(([does, err, capacity]) => ({
    command: 'create',
    does: `exit 1, ${does}`,
    plan: { exit: 1, err },
    expected: { result: 'refused', capacity },
  })),
  ...[
    ['a time limit, not a quota', 'time limit exceeded while creating\n'],
    ['too many requests', 'rate limit exceeded\n'],
    [
      'a code that only looks like capacity',
      'rpc error: code = ResourceExhausted desc = grpc: received message larger than max\n',
    ],
    ['a box was made before it failed', 'created the box, then: permission denied\n'],
  ].map(([does, err]) => ({
    command: 'create',
    does: `exit 1, ${does}`,
    plan: { exit: 1, err },
    expected: unclear,
  })),
  {
    command: 'create',
    does: 'exit 1, only the box name holds a telling word',
    name: 'docket-quota-exceeded',
    plan: { exit: 1, err: 'could not finish docket-quota-exceeded\n' },
    expected: unclear,
  },
  {
    command: 'create',
    does: 'exit 0 with more output than is kept',
    plan: { flood: 'stdout' },
    expected: done,
  },
  {
    command: 'delete',
    does: 'exit 1, no such box (real): never proof that it is gone',
    plan: { exit: 1, err: `rpc error: code = NotFound desc = no such devbox "${NAME}"\n` },
    expected: unclear,
  },
  ...[
    ['a list of objects with our box', boxFor('other', NAME), { present: true }],
    ['a list of names with our box', JSON.stringify([NAME]), { present: true, names: [NAME] }],
    ['a list without our box', boxFor('other', `${NAME}b`), { present: false }],
    ['an empty list', '[\n]\n', { present: false, names: [] }],
    ['one list inside an object', `{"boxes":${boxFor(NAME)},"total":1}`, { present: true }],
    ['an empty list inside an object', '{"boxes":[]}', { present: false }],
  ].map(([does, out, facts]) => ({
    command: 'list',
    does: `exit 0, ${does}`,
    plan: { out },
    expected: { result: 'done', ...facts },
  })),
  ...[
    ['a list cut off in the middle', boxFor('other', NAME).slice(0, -8)],
    ['a text, not JSON', 'NAME  STATE\nother running\n'],
    ['a warning before the list', `Some boxes could not be read\n${boxFor('other')}`],
    ['a text after the list', `${boxFor('other')}\nand 3 more`],
    ['null', 'null'],
    ['an object without a list', '{"boxes":{}}'],
    ['two lists in one object', '{"boxes":[],"errors":[]}'],
    ['a list deeper inside', '{"data":{"boxes":[]}}'],
    ['an entry without a name', '[{"id":"x"}]'],
    ['an entry with an empty name', '[""]'],
    ['an entry whose name is not text', '[{"name":7}]'],
    ['an entry that is a list', '[["a"]]'],
    ['a list with a next page', '{"boxes":[],"next_page_token":"abc"}'],
    ['a list that says it is not whole', '{"boxes":[],"truncated":true}'],
    ['another provider’s "no boxes" sentence', `${EMPTY}\n[\n]\n`],
  ].map(([does, out]) => ({
    command: 'list',
    does: `exit 0, ${does}`,
    plan: { out },
    expected: unclear,
  })),
  {
    command: 'list',
    does: 'exit 0, broken characters',
    plan: { base64: Buffer.from([0x5b, 0x22, 0xff, 0x22, 0x5d]).toString('base64') },
    expected: unclear,
  },
  {
    command: 'list',
    does: 'exit 0, more output than is kept',
    plan: { out: '[]', flood: 'stdout' },
    expected: unclear,
  },
  {
    command: 'list',
    does: 'exit 1 with a whole list',
    plan: { out: boxFor(NAME), exit: 1 },
    expected: unclear,
  },
  ...[
    ['its "no boxes" sentence, then an empty list (real)', `${EMPTY}\n[\n]\n`, true],
    ['that sentence, then a list with a box', `${EMPTY}\n${boxFor('other')}`],
    ['that sentence alone', `${EMPTY}\n`],
    ['that sentence twice', `${EMPTY}\n${EMPTY}\n[]`],
    ['a text before that sentence', `Careful.\n${EMPTY}\n[]`],
    ['a text after that sentence', `${EMPTY} Or wait.\n[]`],
    ['a changed sentence', `No devbox yet.\n[]`],
  ].map(([does, out, ok]) => ({
    command: 'list',
    does: `exit 0, namespace: ${does}`,
    plan: { out },
    config: { provider: 'namespace' },
    expected: ok ? { result: 'done', present: false, names: [] } : unclear,
  })),
];

test('every provider answer is done, refused or unclear, and any doubt is unclear', async (t) => {
  let next = 0;
  const worker = async () => {
    while (next < ANSWERS.length) {
      const row = ANSWERS[next++];
      await t.test(`${row.command}: ${row.does}`, async (t) => {
        const config = { ...row.config };
        if (row.missing) config[row.command] = [join(tmpdir(), 'no-such-provider-cli'), '{name}'];
        const { boxes, log, lines, dir } = await provider(t, row.plan, config);
        const control = new AbortController();
        const name = row.name ?? NAME;
        const answering = boxes[row.command](name, {
          signal: control.signal,
          ...(row.limitMs && { limitMs: row.limitMs }),
        });
        if (row.abort) {
          while (!existsSync(join(dir, 'ready'))) await wait(20);
          control.abort();
        }
        const answer = await answering;
        for (const [fact, value] of Object.entries(row.expected))
          assert.deepEqual(answer[fact], value, `${fact} in ${JSON.stringify(answer)}`);
        if (answer.result !== 'done') assert.match(answer.why, /^[a-z_]+$/);
        assert.equal('capacity' in answer, row.command === 'create' && answer.result === 'refused');
        assert.equal('present' in answer, row.command === 'list' && answer.result === 'done');
        assert.equal(log.length, answer.result === 'unclear' ? 1 : 0);
        assert.deepEqual(await allGone(await lines('pids')), [], 'a process of the call lives on');
        if (!row.missing)
          assert.deepEqual(await lines('calls'), [
            JSON.stringify(row.command === 'list' ? ['list'] : [row.command, name]),
          ]);
      });
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
});

test('a call that is stopped ends its whole process tree within seconds', async (t) => {
  for (const [label, plan] of [
    ['children that hold the output', { children: 3, then: 'hang' }],
    ['children in a session of their own', { children: 3, apart: true, then: 'hang' }],
  ]) {
    for (const how of ['limit', 'signal']) {
      const { boxes, lines, dir } = await provider(t, plan);
      const control = new AbortController();
      const answering = boxes.setup(NAME, {
        signal: control.signal,
        limitMs: how === 'limit' ? 3000 : 60_000,
      });
      while (!existsSync(join(dir, 'ready'))) await wait(20);
      if (how === 'signal') control.abort();
      const pids = await lines('pids');
      assert.equal(pids.length, 4);
      const { result, why } = await answering;
      const began = Date.now();
      assert.deepEqual([result, why], ['unclear', how === 'limit' ? 'limit' : 'stopped']);
      assert.deepEqual(await allGone(pids), [], `${label}, ${how}`);
      assert.ok(Date.now() - began < 5000);
    }
  }
});

test('create stops after 8 minutes when no other limit is given', async (t) => {
  const { boxes, dir } = await provider(t, { then: 'hang' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer;
  const answering = boxes.create(NAME).then((value) => (answer = value));
  while (!existsSync(join(dir, 'ready'))) await new Promise((done) => setImmediate(done));
  t.mock.timers.tick(8 * 60_000 - 1);
  for (let turn = 0; turn < 50; turn++) await new Promise((done) => setImmediate(done));
  assert.equal(answer, undefined);
  t.mock.timers.tick(1);
  assert.equal((await answering).why, 'limit');
});

test('a call whose stop signal came first starts nothing, and a senseless limit is an error', async (t) => {
  const { boxes, lines } = await provider(t);
  for (const command of COMMANDS)
    assert.equal((await boxes[command](NAME, { signal: AbortSignal.abort() })).result, 'unclear');
  for (const limitMs of [0, -1, NaN, Infinity, 2 ** 31, '5'])
    await assert.rejects(boxes.create(NAME, { limitMs }), /limit/i);
  assert.deepEqual(await lines('calls'), []);
});

test('stop runs only with a stop command that is marked as keeping files', async (t) => {
  for (const changes of [
    { stop: undefined },
    { stop_keeps_files: undefined },
    { stop_keeps_files: false },
  ]) {
    const { boxes, lines } = await provider(t, {}, changes);
    assert.deepEqual(await boxes.stop(NAME), { result: 'refused', why: 'not_marked' });
    assert.deepEqual(await lines('calls'), []);
  }
});

test('a provider without a setup command needs none', async (t) => {
  const { boxes, lines } = await provider(t, {}, { setup: undefined });
  assert.deepEqual(await boxes.setup(NAME), { result: 'done' });
  assert.deepEqual(await lines('calls'), []);
});

test('a name that is no box name is refused before anything starts', async (t) => {
  const { boxes, lines } = await provider(t);
  for (const name of ['', '-x', 'a b', 'A', '{name}', '--force', 'a'.repeat(64), undefined, null])
    for (const command of COMMANDS) {
      const answer = await boxes[command](name);
      assert.equal(answer.result, 'refused', `${command} ${name}`);
      assert.equal(answer.why, 'name_or_argument');
    }
  assert.deepEqual(await lines('calls'), []);
  assert.equal((await boxes.create('a'.repeat(63))).result, 'done');
});

test('an unclear answer logs the unexpected text, masked and short', async (t) => {
  const secret = `ghp_${'a1'.repeat(15)}`;
  const { boxes, log } = await provider(
    t,
    { out: `No boxes here, ${secret}\nnext line ${'long '.repeat(400)}\n[]` },
    { provider: 'namespace' },
  );
  await boxes.list(NAME);
  assert.equal(log.length, 1);
  assert.match(log[0], /^Box list unclear \(not_a_list\): .*No boxes here, \[masked secret\]/);
  assert.doesNotMatch(log[0], /ghp_|\n/);
  assert.ok(log[0].length < 500);
});

test('a config that cannot work is an error before any call', () => {
  const good = {
    provider: 'fake',
    create: ['cli', 'create', '{name}'],
    reach: ['cli', 'reach', '{name}'],
    list: ['cli', 'list'],
    delete: ['cli', 'delete', '{name}'],
  };
  createBoxCommands(good);
  for (const [change, message] of [
    [{ provider: '' }, /provider/],
    [{ provider: 7 }, /provider/],
    [{ create: undefined }, /create/],
    [{ list: [] }, /list/],
    [{ list: 'cli list' }, /list/],
    [{ reach: ['cli', 'reach'] }, /reach.*name/],
    [{ delete: ['cli', 'delete', '--all'] }, /delete.*name/],
    [{ stop: ['cli', 'stop', '--all'] }, /stop.*name/],
    [{ create: ['cli', '{name}', 'a\nb'] }, /create/],
    [{ create: ['cli', '{name}', ''] }, /create/],
    [{ setup: ['bash', '-c', 'echo {name}'] }, /shell/],
    [{ create: ['cli', '{name}', '--token=abc'] }, /credentials/],
    [{ stop_keeps_files: 'yes' }, /stop_keeps_files/],
  ])
    assert.throws(() => createBoxCommands({ ...good, ...change }), message, JSON.stringify(change));
  for (const config of [null, undefined, []]) assert.throws(() => createBoxCommands(config));
});

test('every shipped preset follows the config rules', async () => {
  const presets = JSON.parse(await readFile(new URL('../providers.json', import.meta.url), 'utf8'));
  assert.ok(Object.keys(presets).length > 0);
  const known = [
    ...['provider', 'create', 'reach', 'setup', 'list', 'delete'],
    ...['stop', 'stop_keeps_files', 'target', 'work_dir'],
  ];
  for (const [key, preset] of Object.entries(presets)) {
    assert.equal(preset.config.provider, key);
    assert.ok(Number.isInteger(preset.slots) && preset.slots > 0);
    assert.ok(preset.hourly_price_usd > 0 && preset.weekly_cap_usd > 0);
    createBoxCommands(preset.config);
    for (const [field, value] of Object.entries(preset.config)) {
      assert.ok(known.includes(field), `${key}: ${field}`);
      // The host API's own bounds for a command.
      if (Array.isArray(value))
        assert.ok(value.length <= 30 && value.every((part) => part.length <= 500));
    }
    assert.match(
      preset.config.target.replaceAll('{name}', 'a'.repeat(63)),
      /^[a-z0-9][a-z0-9.-]+$/,
    );
    assert.match(preset.config.work_dir, /^\/[a-z0-9/]+$/);
  }
  // Measured on 2026-12-14: a stop keeps the files (docs/decisions/DKT-680.md).
  assert.equal(presets.namespace.config.stop_keeps_files, true);
});

test('the box name is the one the server gives a dispatch', async () => {
  const source = await readFile(
    new URL('../../../server/src/domain/dispatches.ts', import.meta.url),
    'utf8',
  );
  const body = /const boxName = \(id: string\) => \{\r?\n([\s\S]*?)\r?\n\};/.exec(source)?.[1];
  assert.ok(body, 'the name formula moved in dispatches.ts');
  const server = new Function('id', 'ToolError', body);
  for (const id of [
    'dp_01M9T8JMC0XB5GW4QTRFYQKY7T',
    'dp_ABCDEFGHJKMNPQRSTVWXYZ9876',
    'dp_test',
    'dp_a_B',
  ])
    assert.equal(boxName(id), server(id, Error));
  assert.equal(boxName('dp_01K'), 'docket-dp--01-k');
  for (const id of ['', 'dp_', 'x_1', 'dp_a b', 'dp_a-b', `dp_${'A'.repeat(40)}`, null])
    assert.throws(() => boxName(id), /dispatch/i);
});
