import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createBoxAdapter, sweepBoxes } from '../lib/workers/boxes.mjs';
import { runBoxCleanup } from '../lib/workers/cleanup.mjs';

const dispatch = { id: 'dp_test', item_id: 'DKT-1', project_key: 'DKT' };
const machine = {
  id: 'wm_box',
  kind: 'box',
  slots: 3,
  hourly_price_usd: 0.24,
  config: {
    provider: 'fake',
    create: ['fake', 'create', '{name}'],
    reach: ['fake', 'reach', '{name}'],
    setup: ['fake', 'setup', '{name}'],
    list: ['fake', 'list'],
    delete: ['fake', 'delete', '{name}'],
    target: '{name}.fake.invalid',
    work_dir: '/workspaces/workers',
  },
};
const exec = promisify(execFile);

function fixture() {
  let now = 0;
  let reachable = false;
  let clean = true;
  let pushed = true;
  const boxes = new Set();
  const commands = [];
  const events = [];
  const sshCalls = [];
  const notes = [];
  const ssh = {
    async prepare(ctx) {
      sshCalls.push(['prepare', ctx.machine.config.target]);
      return '/workspaces/workers/dp_test';
    },
    async openBridge(ctx) {
      sshCalls.push(['bridge', ctx.machine.config.target]);
      return {
        mcpServer: {},
        sessionId: 'session',
        ready: async () => {},
        call: async (name, args) => {
          if (name === 'add_note') notes.push(args.text);
          return {};
        },
        close: async () => {},
      };
    },
    async start(ctx) {
      sshCalls.push(['start', ctx.machine.config.target]);
      return { close: async () => {} };
    },
    async branchState() {
      return { clean, pushed };
    },
    async teardown(ctx) {
      sshCalls.push(['teardown', ctx.reason]);
      await ctx.agent?.close();
    },
  };
  const command = async (argv) => {
    commands.push(argv);
    const [, action, name] = argv;
    if (action === 'create') boxes.add(name);
    if (action === 'reach' && !reachable) throw new Error('not ready');
    if (action === 'delete') boxes.delete(name);
    if (action === 'list') return [...boxes].join('\n');
    return '';
  };
  const adapter = createBoxAdapter({
    sshAdapter: ssh,
    command,
    clock: { now: () => now },
    sleep: async () => {
      now += 1000;
      reachable = true;
    },
    report: async (event) => events.push(event),
  });
  return {
    adapter,
    boxes,
    commands,
    events,
    sshCalls,
    notes,
    setClean(value) {
      clean = value;
    },
    setPushed(value) {
      pushed = value;
    },
    advance(ms) {
      now += ms;
    },
    command,
  };
}

test('fake provider creates docket-named box, waits for reach, sets up SSH worker and records deletion hours', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  assert.equal(await f.adapter.prepare(ctx), '/workspaces/workers/dp_test');
  const bridge = await f.adapter.openBridge(ctx);
  const agent = await f.adapter.start({ ...ctx, cwd: '/workspaces/workers/dp_test' });
  f.advance(30 * 60_000);
  await f.adapter.teardown({ ...ctx, agent, cwd: '/workspaces/workers/dp_test', reason: 'ended' });
  await bridge.close();
  assert.deepEqual(
    f.commands.map((x) => x[1]),
    ['create', 'reach', 'reach', 'setup', 'delete'],
  );
  assert.equal(f.sshCalls.find((x) => x[0] === 'start')[1], 'docket-dp_test.fake.invalid');
  assert.deepEqual(
    f.events.map((x) => x.event),
    ['created', 'reachable', 'setup', 'deleted'],
  );
  assert.equal(f.events.at(-1).box_name, 'docket-dp_test');
  assert.ok(f.events.at(-1).box_hours >= 0.5);
  assert.equal(f.boxes.size, 0);
});

test('park keeps a dirty or unpushed box and tells the worker; clean pushed branch deletes it', async () => {
  for (const condition of ['dirty', 'unpushed', 'clean']) {
    const f = fixture();
    const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
    await f.adapter.prepare(ctx);
    await f.adapter.openBridge(ctx);
    if (condition === 'dirty') f.setClean(false);
    if (condition === 'unpushed') f.setPushed(false);
    await f.adapter.teardown({ ...ctx, reason: 'parked', cwd: '/workspaces/workers/dp_test' });
    assert.equal(f.boxes.has('docket-dp_test'), condition !== 'clean');
    if (condition === 'clean') assert.equal(f.events.at(-1).event, 'deleted');
    else assert.match(f.notes.join(' '), /push/i);
  }
});

test('a timed-out create cleans every partial box and requeues after bounded attempts', async () => {
  const f = fixture();
  let attempts = 0;
  const adapter = createBoxAdapter({
    sshAdapter: {},
    clock: { now: () => attempts * 1000 },
    sleep: async () => {},
    report: async () => {},
    command: async (argv) => {
      if (argv[1] === 'create') {
        attempts++;
        f.boxes.add(argv[2]);
        throw new Error('HCS_E_CONNECTION_TIMEOUT');
      }
      if (argv[1] === 'delete') f.boxes.delete(argv[2]);
    },
  });
  await assert.rejects(
    adapter.prepare({ dispatch, machine, workspace: {}, lease: 'lease' }),
    (error) => {
      assert.equal(error.code, 'box_requeue');
      assert.match(error.reason, /create/i);
      return true;
    },
  );
  assert.equal(attempts, 3);
  assert.equal(f.boxes.size, 0);
});

test('sweep deletes only recorded ended docket boxes, retains unknown and retries failed deletes', async () => {
  const boxes = new Set(['docket-dp_ended', 'docket-dp_unknown', 'devbox-run-owner']);
  let now = 0;
  let fail = true;
  const deleted = [];
  const problems = [];
  const args = {
    providers: [
      {
        ...machine,
        config: { ...machine.config, list: ['fake', 'list'], delete: ['fake', 'delete', '{name}'] },
      },
    ],
    records: [
      { dispatch_id: 'dp_ended', box_name: 'docket-dp_ended', state: 'ended', provider: 'fake' },
    ],
    clock: { now: () => now },
    command: async (argv) => {
      if (argv[1] === 'list') return [...boxes].join('\n');
      if (argv[1] === 'delete') {
        if (fail) throw new Error('delete unavailable');
        boxes.delete(argv[2]);
        deleted.push(argv[2]);
      }
    },
    onProblem: async (problem) => problems.push(problem),
  };
  const first = await sweepBoxes(args);
  assert.equal(first.unknown[0], 'docket-dp_unknown');
  assert.equal(first.unknown_reason, 'Not started by Docket');
  assert.equal(boxes.has('devbox-run-owner'), true);
  assert.equal(deleted.length, 0);
  now = 60 * 60_000 + 1;
  await sweepBoxes(args);
  assert.equal(problems[0].kind, 'dispatch_resources');
  fail = false;
  now += 10 * 60_000;
  await sweepBoxes(args);
  assert.deepEqual(deleted, ['docket-dp_ended']);
  assert.equal(boxes.has('docket-dp_unknown'), true);
});

test('Namespace preset matches recorded pilot commands, price and three-slot cap', async () => {
  const providers = JSON.parse(
    await readFile(new URL('../providers.json', import.meta.url), 'utf8'),
  );
  const namespace = providers.namespace;
  assert.equal(namespace.slots, 3);
  assert.equal(namespace.hourly_price_usd, 0.24);
  assert.deepEqual(namespace.create.slice(0, 4), ['devbox', 'create', '--name', '{name}']);
  assert.ok(namespace.create.includes('builtin:default'));
  assert.ok(namespace.create.includes('45m'));
  assert.deepEqual(namespace.reach, ['devbox', 'configure-ssh', '{name}']);
  assert.deepEqual(namespace.delete, ['devbox', 'delete', '{name}', '--force']);
});

test('host cleanup inventories provider records and reports only an owned ended deletion', async () => {
  const requests = [];
  const commands = [];
  const record = {
    dispatch_id: 'dp_ended',
    box_name: 'docket-dp_ended',
    state: 'ended',
    provider: 'fake',
    box_observed_at: '2026-12-13T10:00:00.000Z',
  };
  const result = await runBoxCleanup({
    hostCapability: 'host-key',
    clock: { now: () => Date.parse('2026-12-13T10:30:00.000Z') },
    command: async (args) => {
      commands.push(args);
      return args[1] === 'list' ? 'docket-dp_ended\ndocket-dp_unknown\nowner-devbox-run' : '';
    },
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(
        JSON.stringify(
          init.method === 'POST' ? { accepted: true } : { providers: [machine], records: [record] },
        ),
        { status: 200 },
      );
    },
  });
  assert.deepEqual(result.deleted, ['docket-dp_ended']);
  assert.deepEqual(result.unknown, ['docket-dp_unknown']);
  assert.deepEqual(
    commands.map((args) => args[1]),
    ['list', 'delete'],
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.headers['x-docket-host-capability'], 'host-key');
  const report = JSON.parse(requests[1].init.body);
  assert.equal(report.box_name, 'docket-dp_ended');
  assert.equal(report.event, 'deleted');
  assert.equal(report.box_hours, 0.5);
});

test('fake provider commands create and delete only their local Docker container', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-box-provider-'));
  const nonce = randomUUID().replaceAll('-', '').slice(0, 12);
  const image = `docket-box-provider-${nonce}:test`;
  const run = { ...dispatch, id: `dp_${nonce}` };
  const name = `docket-${run.id}`;
  t.after(async () => {
    await exec('docker', ['rm', '-f', name]).catch(() => {});
    await exec('docker', ['image', 'rm', image]).catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'Dockerfile'), 'FROM scratch\nCMD ["/bin/true"]\n');
  await exec('docker', ['build', '-q', '-t', image, root], { timeout: 120_000 });
  const containerMachine = {
    ...machine,
    config: {
      ...machine.config,
      create: ['docker', 'create', '--name', '{name}', image],
      reach: ['docker', 'inspect', '{name}'],
      setup: ['docker', 'inspect', '{name}'],
      delete: ['docker', 'rm', '-f', '{name}'],
    },
  };
  const adapter = createBoxAdapter({
    sshAdapter: { prepare: async () => '/workspaces/workers/' + run.id, teardown: async () => {} },
    report: async () => {},
  });
  await adapter.prepare({
    dispatch: run,
    machine: containerMachine,
    workspace: {},
    lease: 'lease',
  });
  assert.equal(
    (await exec('docker', ['inspect', '--format', '{{.Name}}', name])).stdout.trim(),
    '/' + name,
  );
  await adapter.teardown({ dispatch: run, machine: containerMachine, reason: 'ended' });
  await assert.rejects(exec('docker', ['inspect', name]));
});
