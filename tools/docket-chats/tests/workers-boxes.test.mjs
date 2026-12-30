import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxName, createBoxCommands } from '../lib/workers/boxes.mjs';

// No test here uses a real box or a cloud account.
const FAKE = fileURLToPath(new URL('./fake-provider.mjs', import.meta.url));
const NAME = 'docket-aaaaaaaa-01k-a';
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

const turns = async (count) => {
  for (let turn = 0; turn < count; turn++) await new Promise((done) => setImmediate(done));
};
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
  'rpc error: code = ResourceExhausted desc = failed to create devbox: per-user devbox limit reached (3). Remove unused devboxes or ask your Namespace administrator to increase the limit, then retry (rid=in7qasi0lnpvtf5b6699pho10g)\n';
const NAME_TAKEN = `rpc error: code = AlreadyExists desc = failed to create devbox: devbox name "${NAME}" already exists (rid=m8tbfrmfjftu1871455qj1rpok)\n`;
const NAMESPACE = { config: { provider: 'namespace' } };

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
  // The core lists before each create, and a list without a sign-in is unclear too.
  ...all(
    'exit 1, namespace: not signed in (real)',
    { exit: 1, err: SIGNED_OUT },
    unclear,
    NAMESPACE,
  ),
  ...all('exit 1, the same text from another provider', { exit: 1, err: SIGNED_OUT }, unclear),
  ...all(
    'exit 1, namespace: a refusal in output that was cut off',
    { exit: 1, err: SIGNED_OUT, flood: 'stderr' },
    unclear,
    NAMESPACE,
  ),
  ...all('no answer until the limit', { out: boxFor(NAME), then: 'hang' }, unclear, {
    limitMs: 1500,
  }),
  ...all('stopped by the runner', { out: boxFor(NAME), then: 'hang' }, unclear, { abort: true }),
  ...all('killed while its child lives', { children: 1, then: 'die' }, unclear),
  ...all('exit 0 while its child still writes', { out: boxFor(NAME), children: 1 }, unclear),
  ...all('cannot be started', {}, unclear, { missing: true }),
  ...[
    ['no slot left (real)', { err: LIMIT_REACHED }, true],
    ['no slot left, on stdout', { out: LIMIT_REACHED }, true],
    ['the name is taken (real)', { err: NAME_TAKEN }, false],
    ['the same in colour', { err: `\x1b[31m${NAME_TAKEN.trim()}\x1b[0m\r\n` }, false],
    ['the name is too long (real)', { err: 'name must be at most 63 characters\n' }, false],
  ].map(([does, plan, capacity]) => ({
    command: 'create',
    does: `exit 1, namespace: ${does}`,
    plan: { exit: 1, ...plan },
    ...NAMESPACE,
    expected: { result: 'refused', capacity },
  })),
  // Every other text of the same provider is unclear: the box may exist already.
  ...[
    `${LIMIT_REACHED}${LIMIT_REACHED}`,
    `Creating devbox...\n${LIMIT_REACHED}`,
    `${LIMIT_REACHED}Some other line\n`,
    `failed to activate devbox: ${LIMIT_REACHED}`,
    LIMIT_REACHED.replace('\n', ' and more\n'),
    LIMIT_REACHED.replace('per-user devbox', 'retry'),
    NAME_TAKEN.replace(NAME, 'docket-other'),
    `created\n${NAME_TAKEN}`,
    `\x1b[32mcreated\x1b[0m\n${SIGNED_OUT}`,
    `failed to activate devbox: ${SIGNED_OUT}`,
    'host name must be at most 63 characters\n',
    'failed to activate devbox: rpc error: code = ResourceExhausted desc = no machine\n',
    'failed to activate devbox: rpc error: code = PermissionDenied desc = no\n',
    'failed to activate devbox: rpc error: code = Unauthenticated desc = token expired\n',
    'Devbox is running\nrpc error: code = PermissionDenied desc = no\n',
    'provisioned\nrpc error: code = Unauthenticated desc = token expired\n',
    'failed to clone repository: rpc error: code = PermissionDenied desc = no\n',
    'rpc error: code = ResourceExhausted desc = stream terminated by RST_STREAM with error code: ENHANCE_YOUR_CALM\n',
    'rpc error: code = ResourceExhausted desc = grpc: received message after decompression larger than max (5 vs. 4)\n',
    'rpc error: code = ResourceExhausted desc = grpc: received message larger than max\n',
    'rpc error: code = ResourceExhausted desc = no slot\n',
    'rpc error: code = PermissionDenied desc = not a member\n',
    'rpc error: code = Unauthenticated desc = token expired\n',
    'rpc error: code = InvalidArgument desc = could not pull base image (rid=vt)\n',
    'failed while waiting for instance readiness: rpc error: code = Unauthenticated desc = token expired\n',
    'failed to setup SSH: open .ssh/config: permission denied\n',
    'failed to set up the box: code = InvalidArgument\n',
    'box is ready\nrpc error: code = PermissionDenied\n',
    'started\nrpc error: code = PermissionDenied\n',
    'booted\nrpc error: code = InvalidArgument\n',
    'mkdir /home/me/.cli: file already exists\n',
    'write /home/me/.cli/state: invalid argument\n',
    'write /home/me/.cli/state: disk quota exceeded\n',
    'Instance limit has been reached\n',
    'retry limit reached\n',
    'instance memory limit exceeded\n',
    'time limit exceeded while creating\n',
    'rate limit exceeded\n',
    'created the box\nunauthorized\n',
    'unauthorized\n',
    'Error: you have exceeded your CPU quota\n',
    'invalid size "zz", expected one of: s, m, l, xl\n',
    "name must contain only letters, digits or '-'\n",
  ].map((err) => ({
    command: 'create',
    does: `exit 1, namespace: ${JSON.stringify(err.replaceAll(LIMIT_REACHED, '<no slot left>\n'))}`,
    plan: { exit: 1, err },
    ...NAMESPACE,
    expected: unclear,
  })),
  ...[LIMIT_REACHED, NAME_TAKEN, 'name must be at most 63 characters\n'].map((err) => ({
    command: 'create',
    does: `exit 1, a provider without known answers: ${JSON.stringify(err)}`,
    plan: { exit: 1, err },
    expected: unclear,
  })),
  {
    command: 'create',
    does: 'namespace: killed after a refusal text',
    plan: { err: LIMIT_REACHED, then: 'die' },
    ...NAMESPACE,
    // Windows gives a killed process exit code 1, like any failure; the provider did say no.
    expected: process.platform === 'win32' ? no : unclear,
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
    ['one list inside an object', `{"boxes":${boxFor(NAME)}}`, { present: true }],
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
    ['a next page deeper inside', '{"boxes":[],"meta":{"pagination":{"next_page":2}}}'],
    ['a next link', '{"boxes":[],"links":{"pages":{"next":"https://example.invalid/2"}}}'],
    ['a total above the list', '{"boxes":[],"total":5}'],
    ['page 1 of 3', '{"boxes":[],"page":1,"pages":3}'],
    ['no success', '{"success":false,"boxes":[]}'],
    ['any other field', '{"boxes":[],"region":"ord"}'],
    ['only errors', '{"errors":["region down"]}'],
    ['no errors, and no list', '{"errors":[]}'],
    ['only warnings', '{"Warnings":[]}'],
    ['another provider’s "no boxes" sentence', `${EMPTY}\n[\n]\n`],
  ].map(([does, out]) => ({
    command: 'list',
    does: `exit 0, ${does}`,
    plan: { out },
    expected: unclear,
  })),
  ...[
    ['could not reach region fra1, list is incomplete', unclear],
    ['rpc error: code = Unavailable', unclear],
    ['partial answer', unclear],
    ['2 boxes failed to load', unclear],
    ['\x1b[31merror\x1b[0m reading one box', unclear],
    ['unable to read region fra1', unclear],
    ['cannot read region fra1', unclear],
    ["can't read region fra1", unclear],
    ['region fra1 unreachable', unclear],
    ['access to region fra1 denied', unclear],
    ['region fra1 skipped', unclear],
    ['region fra1 is missing from this list', unclear],
    ['Warning: old data', unclear],
    ['A new version of the CLI is available: 0.0.217', { result: 'done', present: false }],
  ].map(([err, expected]) => ({
    command: 'list',
    does: `exit 0, a list, and on stderr: ${JSON.stringify(err)}`,
    plan: { out: boxFor('other'), err: `${err}\n` },
    expected,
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
        if (row.missing)
          config[row.command] = [
            join(tmpdir(), 'no-such-provider-cli'),
            ...(row.command === 'list' ? [] : ['{name}']),
          ];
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
        assert.equal(log.length, answer.result === 'done' ? 0 : 1);
        assert.equal(getEventListeners(control.signal, 'abort').length, 0);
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

test('each command stops at its own limit when no other is given, create after 8 minutes', async (t) => {
  for (const [command, minutes] of Object.entries({
    create: 8,
    reach: 1,
    setup: 15,
    list: 1,
    stop: 2,
    delete: 2,
  })) {
    const { boxes, dir } = await provider(t, { then: 'hang' });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let answer;
    const answering = boxes[command](NAME).then((value) => (answer = value));
    while (!existsSync(join(dir, 'ready'))) await turns(1);
    t.mock.timers.tick(minutes * 60_000 - 1);
    await turns(50);
    assert.equal(answer, undefined, command);
    t.mock.timers.tick(1);
    assert.equal((await answering).why, 'limit', command);
    t.mock.timers.reset();
  }
});

test('a child that nobody can find holds up a stopped call for 10 seconds, no longer', async (t) => {
  const { boxes, dir, lines } = await provider(t, { lost: true, then: 'hang' });
  const control = new AbortController();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer;
  const answering = boxes.create(NAME, { signal: control.signal }).then((one) => (answer = one));
  while (!existsSync(join(dir, 'ready'))) await turns(1);
  const [child, command] = await lines('pids');
  control.abort();
  while (alive(command)) await turns(1);
  t.mock.timers.tick(9_999);
  await turns(50);
  assert.equal(answer, undefined);
  t.mock.timers.tick(1);
  assert.deepEqual(await answering, { result: 'unclear', why: 'stopped' });
  assert.ok(alive(child), 'the known gap: nothing names where this process came from');
});

test('list answers the names alone when no box is asked for', async (t) => {
  const { boxes } = await provider(t, { out: boxFor('other', NAME) });
  const whole = { result: 'done', names: ['other', NAME] };
  assert.deepEqual(await boxes.list(), whole);
  assert.deepEqual(await boxes.list(undefined, { limitMs: 60_000 }), whole);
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
      if (command === 'list' && name === undefined) continue;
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

test('a refusal logs its text too, and a log or mask that fails never changes the answer', async (t) => {
  const refused = await provider(t, { exit: 1, err: LIMIT_REACHED }, NAMESPACE.config);
  await refused.boxes.create(NAME);
  assert.match(refused.log[0], /^Box create refused \(capacity\): .*devbox limit reached/);
  const broken = () => {
    throw new Error('disk full');
  };
  const raw = [];
  for (const options of [
    { log: broken },
    { log: async () => broken() },
    { mask: broken, log: (line) => raw.push(line) },
  ]) {
    const { boxes } = await provider(t, { exit: 1, err: LIMIT_REACHED }, NAMESPACE.config, options);
    assert.equal((await boxes.create(NAME)).capacity, true);
  }
  assert.deepEqual(raw, [], 'a text that could not be masked is not logged');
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
    [{ list: ['cli', 'list', '{name}'] }, /every box/],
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
    if (key === 'daytona') {
      // FR-022/023: price and slots require project size and account limits.
      // The owner sets the weekly budget.
      assert.deepEqual(Object.keys(preset), ['config']);
      assert.deepEqual(Object.keys(preset.config.box_settings).sort(), [
        'provider_lifecycle',
        'time_limits',
      ]);
    } else {
      assert.ok(Number.isInteger(preset.slots) && preset.slots > 0);
      assert.ok(preset.hourly_price_usd > 0 && preset.weekly_cap_usd > 0);
    }
    createBoxCommands(preset.config);
    for (const [field, value] of Object.entries(preset.config)) {
      const local =
        key === 'daytona' && ['box_settings', 'reach_each_connect', 'docket_link'].includes(field);
      assert.ok(local || known.includes(field), `${key}: ${field}`);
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
  // DKT-750: Docket's formula is in shared; server/tests/unit/dkt750-box-name.test.ts compares
  // the two on many IDs. This checks the runner's copy reads the same source rule.
  const shared = /export function boxName\(dispatchId: string, instance: string\): string \{/;
  assert.match(source.replace(/\r/g, ''), /instanceBoxName\(id, instance\)/);
  const api = await readFile(
    new URL('../../../shared/src/api/agent-workers.ts', import.meta.url),
    'utf8',
  );
  assert.match(api, shared, 'the name formula moved in shared/src/api/agent-workers.ts');
  assert.equal(boxName('dp_01K', 'aaaaaaaa'), 'docket-aaaaaaaa-01k');
  assert.equal(boxName('dp_a_B', 'aaaaaaaa'), 'docket-aaaaaaaa--a--b');
  for (const id of ['', 'dp_', 'x_1', 'dp_a b', 'dp_a-b', `dp_${'A'.repeat(48)}`, null])
    assert.throws(() => boxName(id, 'aaaaaaaa'), /dispatch/i);
  assert.throws(() => boxName('dp_01K', 'AAAAAAAA'), /instance/i);
});
