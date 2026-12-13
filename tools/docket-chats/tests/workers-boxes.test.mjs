import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createBoxAdapter } from '../lib/workers/boxes.mjs';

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

function fixture(options = {}) {
  let now = 0;
  let reachable = false;
  let clean = true;
  let pushed = true;
  const boxes = new Set();
  const commands = [];
  const events = [];
  const sshCalls = [];
  const notes = [];
  const resumed = [];
  let restoreFails = Boolean(options.restoreFailsOnce);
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
    async snapshotResume() {
      return { 'run.json': '{"run":"saved"}' };
    },
    async restoreResume(ctx) {
      if (restoreFails) {
        restoreFails = false;
        throw new Error('restore unavailable');
      }
      resumed.push(ctx.files);
    },
  };
  const command = async (argv) => {
    commands.push(argv);
    const [, action, name] = argv;
    if (action === 'create') boxes.add(name);
    if (action === 'reach' && !reachable) throw new Error('not ready');
    if (action === 'delete') boxes.delete(name);
    if (action === 'list') return JSON.stringify([...boxes]);
    return '';
  };
  const adapter = createBoxAdapter({
    home: options.home,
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
    resumed,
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
    ['list', 'create', 'reach', 'reach', 'setup', 'delete'],
  );
  assert.equal(f.sshCalls.find((x) => x[0] === 'start')[1], 'docket-dp--test.fake.invalid');
  assert.deepEqual(
    f.events.map((x) => x.event),
    ['created', 'reachable', 'setup', 'deleted'],
  );
  assert.equal(f.events.at(-1).box_name, 'docket-dp--test');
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
    const result = await f.adapter.teardown({
      ...ctx,
      reason: 'parked',
      cwd: '/workspaces/workers/dp_test',
      branch: 'eps5000/test',
    });
    assert.equal(f.boxes.has('docket-dp--test'), condition !== 'clean');
    if (condition === 'clean') assert.equal(f.events.at(-1).event, 'deleted');
    else assert.equal(result.retainedReason, 'Box kept: unpushed work on eps5000/test');
  }
});

test('terminal teardown retains an unpushed box and its remote worktree', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  await f.adapter.openBridge(ctx);
  f.setPushed(false);
  await f.adapter.teardown({ ...ctx, reason: 'ended', cwd: '/workspaces/workers/dp_test' });
  assert.equal(f.boxes.has('docket-dp--test'), true);
  assert.deepEqual(
    f.sshCalls.find((x) => x[0] === 'teardown'),
    ['teardown', 'parked'],
  );
  assert.equal(f.events.at(-1).event, 'setup');
});

test('a clean parked box saves its run credential for the next box', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-box-resume-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const f = fixture({ home });
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  await f.adapter.openBridge(ctx);
  await f.adapter.teardown({ ...ctx, reason: 'parked', cwd: '/workspaces/workers/dp_test' });
  assert.equal(f.boxes.size, 0);
  await f.adapter.prepare(ctx);
  await f.adapter.openBridge(ctx);
  assert.deepEqual(f.resumed, [{ 'run.json': '{"run":"saved"}' }]);
  await assert.rejects(readFile(join(home, 'workers', 'box-resume', 'dp_test.json')), {
    code: 'ENOENT',
  });
  await f.adapter.openBridge(ctx);
  assert.equal(f.resumed.length, 1);
  assert.equal(f.commands.filter((argv) => argv[1] === 'setup').length, 2);
  await f.adapter.teardown({ ...ctx, reason: 'ended' });
});

test('a failed restore keeps the credential and fails a new unstarted box', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-box-restore-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const f = fixture({ home, restoreFailsOnce: true });
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  await f.adapter.openBridge(ctx);
  await f.adapter.teardown({ ...ctx, reason: 'parked', cwd: '/workspaces/workers/dp_test' });
  await f.adapter.prepare(ctx);
  await assert.rejects(f.adapter.openBridge(ctx), { code: 'box_start_failed' });
  assert.equal(f.boxes.size, 0);
  await f.adapter.prepare({ ...ctx, dispatch: { ...dispatch, box_state: 'setup' } });
  await f.adapter.openBridge(ctx);
  assert.equal(f.resumed.length, 1);
  await assert.rejects(readFile(join(home, 'workers', 'box-resume', 'dp_test.json')), {
    code: 'ENOENT',
  });
});

test('setup repeats after a restart until success is saved for that box', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-box-setup-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const f = fixture({ home });
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  const factFile = join(home, 'workers', 'box-state', 'dp_test.json');
  await mkdir(join(home, 'workers', 'box-state'), { recursive: true });
  await writeFile(
    factFile,
    JSON.stringify({
      name: 'docket-dp--test',
      startedAt: 0,
      setupDone: false,
      agentStarted: false,
    }),
  );
  const restart = () =>
    createBoxAdapter({
      home,
      sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
      command: f.command,
      report: async () => {},
    });
  await restart().prepare({ ...ctx, dispatch: { ...dispatch, box_state: 'reachable' } });
  assert.equal(f.commands.filter((argv) => argv[1] === 'setup').length, 2);
  await restart().prepare({ ...ctx, dispatch: { ...dispatch, box_state: 'setup' } });
  assert.equal(f.commands.filter((argv) => argv[1] === 'setup').length, 2);
});

test('definitive setup failure deletes a proven new unstarted box and yields a step reason', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-box-unstarted-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const boxes = new Set();
  const actions = [];
  const adapter = createBoxAdapter({
    home,
    sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
    command: async (argv) => {
      const [, action, name] = argv;
      actions.push(action);
      if (action === 'list') return JSON.stringify([...boxes]);
      if (action === 'create') boxes.add(name);
      if (action === 'setup') throw new Error('setup refused');
      if (action === 'delete') boxes.delete(name);
      return '';
    },
    sleep: async () => {},
    report: async () => {},
  });
  await assert.rejects(
    adapter.prepare({ dispatch, machine, workspace: {}, lease: 'lease' }),
    (error) =>
      error.code === 'box_start_failed' && /^Setup failed on the new box:/.test(error.startReason),
  );
  assert.equal(boxes.size, 0);
  assert.ok(actions.includes('delete'));
});

test('a failed deletion report is retried and a listed missing box frees its slot', async () => {
  const f = fixture();
  let reports = 0;
  const adapter = createBoxAdapter({
    sshAdapter: {
      prepare: async () => '/workspaces/workers/dp_test',
      branchState: async () => ({ clean: true, pushed: true }),
      teardown: async () => {},
    },
    command: async (argv) => (argv[1] === 'reach' ? '' : f.command(argv)),
    sleep: async () => {},
    report: async (event) => {
      if (event.event === 'deleted' && ++reports <= 3) throw new Error('report unavailable');
      f.events.push(event);
    },
  });
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await adapter.prepare(ctx);
  await assert.rejects(
    adapter.teardown({ ...ctx, reason: 'ended', cwd: '/workspaces/workers/dp_test' }),
    { code: 'box_report_pending' },
  );
  assert.equal(f.boxes.size, 0);
  await adapter.prepare({ ...ctx, dispatch: { ...dispatch, box_state: 'setup' } });
  assert.ok(f.events.some((event) => event.event === 'deleted'));
  assert.equal(f.commands.filter((argv) => argv[1] === 'create').length, 2);
});

test('a successful inventory treats a vanished owned box as deleted; a failed inventory does not', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  f.boxes.clear();
  await f.adapter.prepare(ctx);
  assert.equal(f.events.filter((event) => event.event === 'deleted').length, 1);
  assert.equal(f.commands.filter((argv) => argv[1] === 'create').length, 2);
  const broken = createBoxAdapter({
    sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
    command: async (argv) => {
      if (argv[1] === 'list') throw new Error('provider unavailable');
      return f.command(argv);
    },
    report: async (event) => f.events.push(event),
  });
  await assert.rejects(broken.prepare(ctx), { code: 'box_requeue' });
  assert.equal(f.events.filter((event) => event.event === 'deleted').length, 1);
});

test('a restarted runner reports a vanished recorded box deleted before creating its replacement', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  f.boxes.clear();
  const restarted = createBoxAdapter({
    sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
    command: async (argv) => (argv[1] === 'reach' ? '' : f.command(argv)),
    report: async (event) => f.events.push(event),
  });
  await restarted.prepare({
    ...ctx,
    dispatch: { ...dispatch, box_state: 'setup', box_observed_at: new Date().toISOString() },
  });
  assert.deepEqual(
    f.events.slice(-4).map((event) => event.event),
    ['deleted', 'created', 'reachable', 'setup'],
  );
});

test('a deletion report survives a runner restart and requires a successful missing-box listing', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  let report;
  let firstBody;
  const first = createBoxAdapter({
    sshAdapter: {
      prepare: async () => '/workspaces/workers/dp_test',
      branchState: async () => ({ clean: true, pushed: true }),
      teardown: async () => {},
    },
    command: async (argv) => (argv[1] === 'reach' ? '' : f.command(argv)),
    sleep: async () => {},
    report: async (event) => {
      if (event.event === 'deleted') {
        firstBody ??= structuredClone(event);
        throw new Error('offline');
      }
    },
  });
  await first.prepare(ctx);
  await assert.rejects(
    first.teardown({ ...ctx, reason: 'ended', cwd: '/workspaces/workers/dp_test' }),
    (error) => {
      report = error.boxReport;
      return error.code === 'box_report_pending';
    },
  );
  const restarted = createBoxAdapter({
    sshAdapter: {},
    command: f.command,
    report: async (event) => f.events.push(event),
  });
  await restarted.retryDeletedReport({ dispatch, machine, lease: 'lease', boxReport: report });
  assert.equal(f.events.at(-1).event, 'deleted');
  assert.deepEqual(report.body, firstBody);
  assert.deepEqual(f.events.at(-1), firstBody);
  assert.equal(f.commands.filter((argv) => argv[1] === 'delete').length, 1);
});

test('a clean teardown closes the bridge before deleting its box', async () => {
  const order = [];
  let agentClosed = false;
  const adapter = createBoxAdapter({
    sshAdapter: {
      prepare: async () => '/workspaces/workers/dp_test',
      openBridge: async () => ({ close: async () => order.push('bridge close') }),
      branchState: async () => {
        assert.equal(agentClosed, true);
        return { clean: true, pushed: true };
      },
      teardown: async ({ agent }) => agent?.close(),
    },
    command: async (argv) => {
      if (argv[1] === 'delete') order.push('delete');
      return argv[1] === 'list' ? '[]' : '';
    },
    report: async () => {},
  });
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await adapter.prepare(ctx);
  await adapter.openBridge(ctx);
  await adapter.teardown({
    ...ctx,
    reason: 'ended',
    cwd: '/workspaces/workers/dp_test',
    agent: {
      close: async () => {
        agentClosed = true;
      },
    },
  });
  assert.deepEqual(order, ['bridge close', 'delete']);
});

test('a kept dirty box is reused on wake without another create or delete', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, workspace: {}, lease: 'lease' };
  await f.adapter.prepare(ctx);
  f.setClean(false);
  await f.adapter.teardown({ ...ctx, reason: 'parked', cwd: '/workspaces/workers/dp_test' });
  await f.adapter.prepare(ctx);
  assert.equal(f.commands.filter((argv) => argv[1] === 'create').length, 1);
  assert.equal(f.commands.filter((argv) => argv[1] === 'setup').length, 1);
  assert.equal(f.boxes.size, 1);
  assert.equal(f.events.filter((event) => event.event === 'created').length, 1);
});

test('a duplicate create refusal never deletes an existing unpushed box', async () => {
  const actions = [];
  const adapter = createBoxAdapter({
    sshAdapter: {},
    report: async () => {},
    command: async (argv) => {
      actions.push(argv[1]);
      if (argv[1] === 'list') return '[]'; // An eventually consistent inventory can lag.
      if (argv[1] === 'create') throw new Error('devbox already exists');
    },
  });
  await assert.rejects(adapter.prepare({ dispatch, machine, lease: 'lease' }), /already exists/i);
  assert.deepEqual(actions, ['list', 'create']);
});

test('empty or cut-off provider inventory never proves absence', async () => {
  for (const listed of ['', '{"boxes":["docket-dp--te']) {
    const actions = [];
    const adapter = createBoxAdapter({
      sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
      command: async (argv) => {
        actions.push(argv[1]);
        return listed;
      },
      report: async () => {},
    });
    await assert.rejects(adapter.prepare({ dispatch, machine, lease: 'lease' }), {
      code: 'box_requeue',
    });
    assert.deepEqual(actions, ['list']);
  }
});

test('an unfamiliar provider refusal never deletes a recorded box name', async () => {
  for (const box_state of ['setup', 'deleted']) {
    const actions = [];
    const adapter = createBoxAdapter({
      sshAdapter: {},
      command: async (argv) => {
        actions.push(argv[1]);
        if (argv[1] === 'list') return '[]';
        if (argv[1] === 'create') throw new Error('E42');
      },
      report: async () => {},
    });
    await assert.rejects(
      adapter.prepare({
        dispatch: { ...dispatch, box_state, box_name: 'docket-dp--test' },
        machine,
        lease: 'lease',
      }),
      /E42/,
    );
    assert.deepEqual(actions, ['list', 'create']);
  }
});

test('a restarted runner reattaches to a listed kept box without creating it again', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-box-kept-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const f = fixture({ home });
  const ctx = { dispatch, machine, lease: 'lease', workspace: {} };
  await f.adapter.prepare(ctx);
  f.setClean(false);
  await f.adapter.teardown({ ...ctx, reason: 'parked', cwd: '/workspaces/workers/dp_test' });
  const restarted = createBoxAdapter({
    home,
    sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
    command: f.command,
    report: async (event) => f.events.push(event),
    sleep: async () => {},
  });
  await restarted.prepare({
    ...ctx,
    dispatch: { ...dispatch, box_state: 'setup', box_observed_at: new Date().toISOString() },
  });
  assert.equal(f.commands.filter((argv) => argv[1] === 'create').length, 1);
  assert.equal(f.commands.filter((argv) => argv[1] === 'setup').length, 1);
  assert.equal(f.commands.filter((argv) => argv[1] === 'delete').length, 0);
});

test('a restarted runner keeps a listed box when its saved facts are missing', async () => {
  const f = fixture();
  const ctx = { dispatch, machine, lease: 'lease', workspace: {} };
  await f.adapter.prepare(ctx);
  const restarted = createBoxAdapter({
    sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
    command: f.command,
    report: async () => {},
  });
  await assert.rejects(
    restarted.prepare({
      ...ctx,
      dispatch: { ...dispatch, box_state: 'setup' },
    }),
    { code: 'box_kept' },
  );
  assert.equal(f.boxes.size, 1);
  assert.equal(f.commands.filter((argv) => argv[1] === 'delete').length, 0);
});

test('a listed reused box never repeats saved successful setup when the event is behind', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-box-setup-saved-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const f = fixture({ home });
  const ctx = { dispatch, machine, lease: 'lease', workspace: {} };
  await f.adapter.prepare(ctx);
  const restarted = createBoxAdapter({
    home,
    sshAdapter: { prepare: async () => '/workspaces/workers/dp_test' },
    command: f.command,
    report: async (event) => f.events.push(event),
  });
  await restarted.prepare({ ...ctx, dispatch: { ...dispatch, box_state: 'created' } });
  assert.equal(f.commands.filter((argv) => argv[1] === 'setup').length, 1);
});

test('provider reach and delete commands require the dispatch name placeholder', async () => {
  for (const key of ['reach', 'delete']) {
    const f = fixture();
    const unsafe = { ...machine, config: { ...machine.config, [key]: ['fake', key, 'other-box'] } };
    await assert.rejects(
      f.adapter.prepare({ dispatch, machine: unsafe, lease: 'lease' }),
      /name placeholder/i,
    );
    assert.equal(f.commands.length, 0);
  }
});

test('box names are provider-safe and distinct for dispatch IDs differing in case', async () => {
  const names = [];
  for (const id of ['dp_01ARZ3NDEKTSV4RRFFQ69G5FAV', 'dp_01arz3ndektsv4rrffq69g5fav']) {
    const f = fixture();
    const run = { ...dispatch, id };
    await f.adapter.prepare({ dispatch: run, machine, lease: 'lease' });
    names.push(f.commands.find((argv) => argv[1] === 'create')[2]);
  }
  assert.notEqual(names[0], names[1]);
  for (const name of names) assert.match(name, /^docket-[a-z0-9-]{1,56}$/);
});

test('execFile timeout code retries even without timeout text; argv timeout flag does not classify other errors', async () => {
  for (const code of ['ETIMEDOUT', 'ENOSPC']) {
    let creates = 0;
    const adapter = createBoxAdapter({
      sshAdapter: {},
      sleep: async () => {},
      report: async () => {},
      command: async (argv) => {
        if (argv[1] === 'create') {
          creates++;
          throw Object.assign(
            new Error('Command failed: devbox create --auto_stop_idle_timeout 45m'),
            { code },
          );
        }
        if (argv[1] === 'delete') throw new Error('devbox not found');
        if (argv[1] === 'list') return '[]';
      },
    });
    await assert.rejects(
      adapter.prepare({ dispatch, machine, lease: 'lease' }),
      code === 'ETIMEDOUT' ? { code: 'box_requeue' } : { code: 'ENOSPC' },
    );
    assert.equal(creates, code === 'ETIMEDOUT' ? 3 : 1);
  }
});

test('failed partial-create cleanup retries deletion before another create', async () => {
  let creates = 0;
  let deletes = 0;
  const adapter = createBoxAdapter({
    sshAdapter: {},
    sleep: async () => {},
    report: async () => {},
    command: async (argv) => {
      if (argv[1] === 'list') return '[]';
      if (argv[1] === 'create') {
        creates++;
        throw Object.assign(new Error('provider timed out'), { code: 'ETIMEDOUT' });
      }
      if (argv[1] === 'delete') {
        deletes++;
        if (deletes === 1) throw new Error('temporary delete failure');
      }
    },
  });
  await assert.rejects(adapter.prepare({ dispatch, machine, lease: 'lease' }), {
    code: 'box_requeue',
  });
  assert.equal(creates, 3);
  assert.equal(deletes, 4);
});

test('persistent partial-create cleanup failure records the owned box for later cleanup', async () => {
  let creates = 0;
  const events = [];
  const adapter = createBoxAdapter({
    sshAdapter: {},
    sleep: async () => {},
    report: async (event) => events.push(event),
    command: async (argv) => {
      if (argv[1] === 'list') return '[]';
      if (argv[1] === 'create') {
        creates++;
        throw Object.assign(new Error('provider timed out'), { code: 'ETIMEDOUT' });
      }
      if (argv[1] === 'delete') throw new Error('delete unavailable');
    },
  });
  await assert.rejects(
    adapter.prepare({ dispatch, machine, lease: 'lease' }),
    /Partial box cleanup failed/,
  );
  assert.equal(creates, 1);
  assert.deepEqual(
    events.map((event) => event.event),
    ['failed'],
  );
  assert.equal(events[0].box_name, 'docket-dp--test');
});

test('provider inventory counts only Docket boxes and blocks a wake at the hard cap', async () => {
  let creates = 0;
  const adapter = createBoxAdapter({
    sshAdapter: {},
    report: async () => {},
    command: async (argv) => {
      if (argv[1] === 'list')
        return JSON.stringify({
          boxes: [
            { name: 'other-user-box' },
            { name: 'docket-dp--one' },
            { name: 'docket-dp--two' },
            { name: 'docket-dp--three' },
          ],
        });
      if (argv[1] === 'create') creates++;
    },
  });
  await assert.rejects(adapter.prepare({ dispatch, machine, lease: 'lease' }), {
    code: 'box_requeue',
    reason: 'Box provider is at its slot cap',
  });
  assert.equal(creates, 0);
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
      if (argv[1] === 'list') return '[]';
      if (argv[1] === 'create') {
        attempts++;
        f.boxes.add(argv[2]);
        throw Object.assign(new Error('devbox create failed'), {
          stderr: 'HCS_E_CONNECTION_TIMEOUT',
        });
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

test('capacity refusal requeues when the attempted box never existed', async () => {
  const actions = [];
  const adapter = createBoxAdapter({
    sshAdapter: {},
    command: async (argv) => {
      actions.push(argv[1]);
      if (argv[1] === 'list') return '[]';
      if (argv[1] === 'create') throw new Error('Provider capacity reached');
      if (argv[1] === 'delete') throw new Error('devbox not found');
    },
  });
  await assert.rejects(adapter.prepare({ dispatch, machine, lease: 'lease' }), {
    code: 'box_requeue',
    reason: 'Box provider is at capacity',
  });
  assert.deepEqual(actions, ['list', 'create', 'delete']);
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

test('fake provider commands create and delete only their local Docker container', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-box-provider-'));
  const nonce = randomUUID().replaceAll('-', '').slice(0, 12);
  const image = `docket-box-provider-${nonce}:test`;
  const run = { ...dispatch, id: `dp_${nonce}` };
  const name = `docket-dp--${nonce}`;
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
    sshAdapter: {
      prepare: async () => '/workspaces/workers/' + run.id,
      branchState: async () => ({ clean: true, pushed: true }),
      teardown: async () => {},
    },
    report: async () => {},
    command: async (argv) =>
      argv[1] === 'list' ? '[]' : (await exec(argv[0], argv.slice(1))).stdout.trim(),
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
