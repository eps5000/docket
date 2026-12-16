// DKT-775: an SSH worker's remote worktree is reported to Docket when it is prepared, and removed
// at the dispatch's end only after Docket answers that it is registered and one remote call has
// proven its work on origin and nothing running in it. Made-up credentials only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { execGit } from '../lib/worktree.mjs';

const require = createRequire(import.meta.url);
const remote = require('../lib/workers/remote-agent.cjs');
const LEASE = 'b'.repeat(64);
const MINUTE = 60_000;
const linux = process.platform === 'linux';

async function waitFor(predicate, label) {
  for (let i = 0; i < 400; i++) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Timed out waiting for ${label}`);
}

/** A runner on an SSH machine against a fake Docket; the machine's adapter is a fake too. */
async function runner(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'docket-rwt-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const calls = [];
  const removals = [];
  const docket = {
    runState: 'open',
    registered: true,
    ended: true,
    instructions: [],
    events: options.events || (() => ({ status: 200 })),
    lookup: options.lookup || (() => ({ status: 200 })),
  };
  const results = [];
  let now = 0;
  const dispatch = {
    id: 'dp_ssh',
    item_id: 'RCP-1',
    project_key: 'RCP',
    role: 'implementer',
    agent: 'fake',
    model: null,
    machine_id: 'wm_ssh',
    run_id: null,
  };
  let offered = false;
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, body, lease: init.headers['x-docket-dispatch-lease'] });
    const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === '/agent/dispatches/wait') {
      if (offered) return reply({ dispatch: null });
      offered = true;
      return reply({ dispatch, machine: { id: 'wm_ssh', kind: options.kind || 'ssh' } });
    }
    if (path.endsWith('/claim'))
      return reply({
        dispatch,
        lease_token: LEASE,
        machine: {
          id: 'wm_ssh',
          kind: options.kind || 'ssh',
          config: { target: 'homebox', work_dir: '/srv/docket' },
        },
        workspace: {
          repository: 'acme/meals',
          base_ref: 'origin/main',
          branch_hint: 'eps5000/rcp-1-meals',
        },
      });
    if (path.endsWith('/brief')) return reply({ brief: 'Build it.' });
    if (path.endsWith('/messages')) return reply({ messages: [] });
    if (path === '/agent/workers/heartbeat')
      return reply({
        accepted: true,
        workers: body.workers.map((one) => ({ dispatch_id: one.dispatch_id, accepted: true })),
        instructions: docket.instructions.splice(0),
      });
    if (path === '/agent/worktrees/events') {
      const answer = docket.events(body);
      if (answer.status !== 200) return reply({}, answer.status);
      return reply({
        dispatch_id: body.dispatch_id,
        registered: docket.registered,
        state: body.event === 'removed' ? 'released' : 'active',
      });
    }
    if (path === '/agent/worktrees/lookup') {
      const answer = docket.lookup(body);
      if (answer.status !== 200) return reply({}, answer.status);
      return reply({
        worktrees: body.dispatch_ids.map((id) => ({
          dispatch_id: id,
          registered: docket.registered,
          ended: docket.ended,
        })),
      });
    }
    if (/\/(session|state|end|output)$/.test(path)) return reply({ dispatch });
    throw new Error(`Unknown fake route ${path}`);
  };
  const mcp = {
    async call(name) {
      if (name === 'get_item')
        return {
          structuredContent: {
            item: { status: 'progress', runs: [{ run_id: 'run_1', run_state: docket.runState }] },
          },
        };
      throw new Error(`Unknown fake MCP call ${name}`);
    },
    async close() {},
  };
  const agent = {
    alive: () => true,
    async newSession() {
      return { sessionId: 'acp_1' };
    },
    async prompt() {
      return {};
    },
    async close() {},
  };
  const ssh = {
    async prepare() {
      if (options.prepare) await options.prepare(calls);
      return '/srv/docket/dp_ssh';
    },
    async openBridge() {
      return {
        mcpServer: { name: 'docket', command: 'node', args: ['bridge'], env: [] },
        sessionId: 'mcp_1',
        async ready() {},
        async call(name) {
          if (name === 'claim_lead') return { run_id: 'run_1' };
          if (name === 'heartbeat') return { run_state: 'live' };
          throw new Error(`Unknown bridge call ${name}`);
        },
        async close() {},
      };
    },
    async start() {
      return agent;
    },
    async teardown() {},
    async removeWorktree(args) {
      removals.push(args);
      return results.shift() || { result: 'removed' };
    },
  };
  const config = {
    baseUrl: 'http://127.0.0.1:7420',
    hostCapability: 'made-up-host-capability',
    agents: [{ name: 'fake', command: 'fake-agent', args: [] }],
    home,
    bridgePath: 'fake-bridge',
    workerBranchOwner: 'eps5000',
    fetchImpl,
    mcp,
    machines: { local: ssh, ssh },
    machineChecks: false,
    clock: { now: () => now },
    log: () => {},
  };
  let loop = createDispatchLoop(config);
  t.after(() => loop.close());
  const reports = (event) =>
    calls.filter((one) => one.path === '/agent/worktrees/events' && one.body.event === event);
  const lookups = () => calls.filter((one) => one.path === '/agent/worktrees/lookup');
  // DKT-792: read in one step, as the runner saves: an async read in this process could hold
  // state.json open across a save, which Windows refuses (and the save then waits out its bound).
  const saved = async () =>
    JSON.parse(readFileSync(join(home, 'workers', 'state.json'), 'utf8')).claims;
  return {
    docket,
    calls,
    removals,
    results,
    reports,
    lookups,
    saved,
    get loop() {
      return loop;
    },
    advance: (ms) => (now += ms),
    async start() {
      await loop.dispatchOnce();
      await loop.waitForStarts();
    },
    /** The run as Docket shows it; the next heartbeat acts on it. */
    async beat(runState) {
      if (runState) docket.runState = runState;
      await loop.heartbeat();
    },
    async restart() {
      await loop.close();
      loop = createDispatchLoop(config);
      await loop.replay();
    },
  };
}

test('reports a prepared SSH worktree once, under the lease, and again until Docket answers', async (t) => {
  let failures = 1;
  const r = await runner(t, {
    events: (body) =>
      body.event === 'prepared' && failures-- > 0 ? { status: 503 } : { status: 200 },
  });
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'the first prepared report');
  const [first] = r.reports('prepared');
  const { idempotency_key, runner_id, ...rest } = first.body;
  assert.equal(typeof idempotency_key, 'string');
  assert.equal(typeof runner_id, 'string');
  assert.deepEqual(rest, { dispatch_id: 'dp_ssh', event: 'prepared', lease_token: LEASE });
  assert.deepEqual((await r.saved())[0].worktree, {
    folder: '/srv/docket/dp_ssh',
    repository: 'https://github.com/acme/meals.git',
    reported: false,
  });
  await r.beat();
  await waitFor(() => r.reports('prepared').length === 2, 'the prepared report sent again');
  assert.equal(r.reports('prepared')[1].body.idempotency_key, first.body.idempotency_key);
  await waitFor(async () => (await r.saved())[0].worktree.reported === true, 'the answer saved');
  await r.beat();
  await r.beat();
  assert.equal(r.reports('prepared').length, 2);
});

test('registers the worktree before the clone starts, so a failed clone is checked and removed too', async (t) => {
  let before = null;
  const r = await runner(t, {
    prepare: (calls) => {
      before = calls.filter((one) => one.body?.event === 'prepared').length;
      throw new Error('clone failed');
    },
  });
  await r.start().catch(() => {});
  await waitFor(() => r.removals.length === 1, 'the removal after the failed start');
  assert.equal(before, 1, 'prepared was reported before the clone');
  assert.equal(r.removals[0].folder, '/srv/docket/dp_ssh');
  await waitFor(() => r.reports('removed').length === 1, 'removed');
});

test('a local worker reports no remote worktree', async (t) => {
  const r = await runner(t, { kind: 'local' });
  await r.start();
  await r.beat('finished');
  await r.loop.close();
  assert.equal(r.reports('prepared').length, 0);
  assert.equal(r.lookups().length, 0);
  assert.equal(r.removals.length, 0);
});

for (const [state, end] of [
  ['finished', 'the run finished'],
  ['interrupted', 'the owner released the ticket or canceled it'],
]) {
  test(`removes the worktree at the dispatch's end (${end}), only after Docket answered that it is registered`, async (t) => {
    const r = await runner(t);
    await r.start();
    await waitFor(() => r.reports('prepared').length === 1, 'prepared');
    await r.beat(state);
    await waitFor(() => r.reports('removed').length === 1, 'the removed report');
    const ask = r.calls.findIndex((one) => one.path === '/agent/worktrees/lookup');
    const end = r.calls.findIndex((one) => one.path.endsWith('/end'));
    assert.ok(end >= 0 && ask > end, 'the lookup comes after the end');
    assert.deepEqual(r.lookups()[0].body.dispatch_ids, ['dp_ssh']);
    assert.equal(r.removals.length, 1);
    assert.deepEqual(
      {
        folder: r.removals[0].folder,
        repository: r.removals[0].repository,
        machine: r.removals[0].machine.id,
        dispatch: r.removals[0].dispatch.id,
      },
      {
        folder: '/srv/docket/dp_ssh',
        repository: 'https://github.com/acme/meals.git',
        machine: 'wm_ssh',
        dispatch: 'dp_ssh',
      },
    );
    assert.equal(r.reports('removed')[0].lease, undefined);
    await waitFor(async () => (await r.saved()).length === 0, 'the claim forgotten');
  });
}

test('never removes a worktree that Docket does not answer is registered', async (t) => {
  const r = await runner(t);
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'prepared');
  r.docket.registered = false;
  await r.beat('finished');
  await waitFor(() => r.lookups().length === 1, 'the lookup');
  await waitFor(async () => (await r.saved()).length === 0, 'the claim forgotten');
  assert.equal(r.removals.length, 0);
  assert.equal(r.reports('removed').length + r.reports('kept').length, 0);
});

test('an older Docket without the routes: nothing is reported again, checked or removed', async (t) => {
  const r = await runner(t, { events: () => ({ status: 404 }), lookup: () => ({ status: 404 }) });
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'prepared');
  await r.beat();
  await r.beat('finished');
  await waitFor(async () => (await r.saved()).length === 0, 'the claim forgotten');
  assert.equal(r.reports('prepared').length, 1);
  assert.equal(r.lookups().length, 0);
  assert.equal(r.removals.length, 0);
});

test('a Docket without the lookup route: the worktree is never removed', async (t) => {
  const r = await runner(t, { lookup: () => ({ status: 404 }) });
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'prepared');
  await r.beat('finished');
  await waitFor(() => r.lookups().length === 1, 'the lookup');
  await waitFor(async () => (await r.saved()).length === 0, 'the claim forgotten');
  assert.equal(r.removals.length, 0);
});

test('never removes a worktree before Docket answers that its dispatch ended for this runner', async (t) => {
  const r = await runner(t);
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'prepared');
  r.docket.ended = false;
  await r.beat('finished');
  await waitFor(() => r.lookups().length === 1, 'the lookup');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(r.removals.length, 0);
  assert.equal((await r.saved())[0]?.worktree?.folder, '/srv/docket/dp_ssh');
});

test('a parked worker, also one the owner stopped, keeps its worktree', async (t) => {
  const r = await runner(t);
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'prepared');
  r.docket.instructions.push({
    action: 'stop',
    dispatch_id: 'dp_ssh',
    reason: 'Stopped by the owner',
  });
  await r.beat();
  await waitFor(
    () => r.calls.some((one) => one.path.endsWith('/state') && one.body.state === 'parked'),
    'the park',
  );
  r.advance(30 * MINUTE);
  await r.beat('parked');
  await r.beat('parked');
  assert.equal(r.lookups().length, 0);
  assert.equal(r.removals.length, 0);
  assert.equal((await r.saved())[0].worktree.folder, '/srv/docket/dp_ssh');
});

test('a kept worktree is reported with its reason and checked again every 10 minutes and at start, until it is gone', async (t) => {
  const r = await runner(t);
  r.results.push({ result: 'kept', reason: 'uncommitted' }, { result: 'unreachable' });
  await r.start();
  await waitFor(() => r.reports('prepared').length === 1, 'prepared');
  await r.beat('finished');
  await waitFor(() => r.reports('kept').length === 1, 'the kept report');
  assert.equal(r.reports('kept')[0].body.reason, 'uncommitted');
  await waitFor(async () => (await r.saved())[0].worktree.kept === 'uncommitted', 'kept saved');
  r.advance(9 * MINUTE);
  await r.beat();
  assert.equal(r.removals.length, 1);
  r.advance(MINUTE);
  await r.beat();
  // The machine can't be reached: nothing is reported, and it is tried again.
  await waitFor(() => r.removals.length === 2, 'the recheck');
  assert.equal(r.reports('kept').length + r.reports('removed').length, 1);
  r.results.push({ result: 'gone' });
  await r.restart();
  await waitFor(() => r.reports('removed').length === 1, 'gone is reported removed');
  assert.equal(r.removals.length, 3);
  await waitFor(async () => (await r.saved()).length === 0, 'the claim forgotten');
});

// ---- The one remote call, on real Git clones.

async function clones(t) {
  const root = await mkdtemp(join(tmpdir(), 'docket-rwt-git-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execGit(cwd, args, 30_000);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  await git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  await git(root, 'clone', '-q', origin, seed);
  await git(
    seed,
    '-c',
    'user.email=t@example.invalid',
    '-c',
    'user.name=T',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'start',
  );
  await git(seed, 'push', '-q', 'origin', 'HEAD:main');
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const folder = join(workDir, 'dp_ssh');
  await git(root, 'clone', '-q', origin, folder);
  await git(folder, 'switch', '-q', '-c', 'eps5000/rcp-1-meals');
  const commit = (message) =>
    git(
      folder,
      '-c',
      'user.email=t@example.invalid',
      '-c',
      'user.name=T',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
    );
  const remove = (fields = {}, exec = execGit) =>
    remote.removeWorktree(
      { workDir, dispatchId: 'dp_ssh', origin, gitTimeoutMs: 30_000, settleMs: 500, ...fields },
      exec,
    );
  const push = () => git(folder, 'push', '-q', 'origin', 'HEAD:refs/heads/eps5000/rcp-1-meals');
  /** Runs Git as given, and once, before the first fetch, the change that a test makes meanwhile. */
  const duringFetch = (change) => {
    let done = false;
    return async (cwd, args, timeout) => {
      if (!done && args.includes('fetch')) {
        done = true;
        await change();
      }
      return execGit(cwd, args, timeout);
    };
  };
  return { root, origin, workDir, folder, git, commit, remove, push, duringFetch };
}

test('a folder already gone is reported gone', async (t) => {
  const c = await clones(t);
  await rm(c.folder, { recursive: true, force: true });
  assert.deepEqual(await c.remove(), { gone: true });
});

test('a folder that is no repository of its own is kept as unreadable', async (t) => {
  const c = await clones(t);
  await rm(c.folder, { recursive: true, force: true });
  await mkdir(c.folder);
  await writeFile(join(c.folder, 'notes.txt'), 'draft\n');
  assert.deepEqual(await c.remove(), { clean: false, reason: 'unreadable' });
  assert.ok(existsSync(join(c.folder, 'notes.txt')));
});

test(
  'a worktree whose Git state is unclear (a lock left behind) is kept as unreadable',
  { skip: !linux },
  async (t) => {
    const c = await clones(t);
    await c.git(c.folder, 'push', '-q', 'origin', 'HEAD:refs/heads/eps5000/rcp-1-meals');
    await writeFile(join(c.folder, '.git', 'index.lock'), '');
    assert.deepEqual(await c.remove(), { clean: false, reason: 'unreadable' });
    assert.ok(existsSync(join(c.folder, '.git')));
  },
);

test('a work folder that cannot be resolved (a disk not mounted) is kept, never reported gone', async (t) => {
  const c = await clones(t);
  assert.deepEqual(await c.remove({ workDir: join(c.root, 'not-mounted') }), {
    clean: false,
    reason: 'unreadable',
  });
  assert.ok(existsSync(join(c.folder, '.git')));
});

/** A process started in cwd and left running until the test ends. */
async function running(t, command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: 'ignore' });
  t.after(() => child.kill());
  await new Promise((resolve) => child.once('spawn', resolve));
  await new Promise((resolve) => setTimeout(resolve, 200));
  return child;
}

test(
  'a process that only holds a file open in the worktree counts as running in it',
  { skip: !linux, timeout: 60_000 },
  async (t) => {
    const c = await clones(t);
    await c.push();
    const reader = await running(t, 'tail', ['-f', join(c.folder, '.git', 'HEAD')], c.root);
    assert.deepEqual(await c.remove(), { clean: false, reason: 'agent_running' });
    assert.equal(reader.exitCode, null);
    assert.ok(existsSync(c.folder));
  },
);

test(
  'a process whose current folder is a subfolder of the worktree counts as running in it',
  { skip: !linux, timeout: 60_000 },
  async (t) => {
    const c = await clones(t);
    await c.push();
    await mkdir(join(c.folder, 'sub'));
    await running(t, 'sleep', ['30'], join(c.folder, 'sub'));
    assert.deepEqual(await c.remove(), { clean: false, reason: 'agent_running' });
    assert.ok(existsSync(c.folder));
  },
);

test(
  'a process that starts in the worktree during the Git checks keeps it',
  { skip: !linux, timeout: 60_000 },
  async (t) => {
    const c = await clones(t);
    await c.push();
    const late = c.duringFetch(() => running(t, 'sleep', ['30'], c.folder));
    assert.deepEqual(await c.remove({}, late), { clean: false, reason: 'agent_running' });
    assert.ok(existsSync(join(c.folder, '.git')));
  },
);

test(
  'a folder swapped for a link during the Git checks is never removed',
  { skip: !linux },
  async (t) => {
    const c = await clones(t);
    await c.push();
    const elsewhere = join(c.root, 'elsewhere');
    await c.git(c.root, 'clone', '-q', c.origin, elsewhere);
    const moved = join(c.root, 'moved');
    const swap = c.duringFetch(async () => {
      await rename(c.folder, moved);
      await symlink(elsewhere, c.folder);
    });
    assert.deepEqual(await c.remove({}, swap), { clean: false, reason: 'unreadable' });
    assert.ok(existsSync(join(elsewhere, '.git')));
    assert.ok(existsSync(join(moved, '.git')));
  },
);

test(
  'a clone-local insteadOf or pushInsteadOf that redirects origin keeps the worktree',
  { skip: !linux },
  async (t) => {
    const c = await clones(t);
    const side = join(c.root, 'side.git');
    await c.git(c.root, 'clone', '-q', '--bare', c.origin, side);
    await c.commit('only on the side');
    await c.git(c.folder, 'push', '-q', side, 'HEAD:refs/heads/eps5000/rcp-1-meals');
    for (const key of [`url.${side}.insteadOf`, `url.${side}.pushInsteadOf`]) {
      await c.git(c.folder, 'config', '--local', key, c.origin);
      assert.deepEqual(await c.remove(), { clean: false, reason: 'origin_changed' }, key);
      await c.git(c.folder, 'config', '--local', '--unset', key);
    }
    // Fetch takes the first of several origin URLs; the recorded one last proves nothing.
    await c.git(c.folder, 'config', 'remote.origin.url', side);
    await c.git(c.folder, 'config', '--add', 'remote.origin.url', c.origin);
    assert.deepEqual(await c.remove(), { clean: false, reason: 'origin_changed' });
    await c.git(c.folder, 'config', '--replace-all', 'remote.origin.url', c.origin);
    assert.ok(existsSync(join(c.folder, '.git')));
    assert.deepEqual(await c.remove(), { clean: false, reason: 'not_on_origin' });
  },
);

test('only <workDir>/<dispatch id>: another dispatch ID or path is refused and nothing is removed', async (t) => {
  const c = await clones(t);
  for (const dispatchId of ['..', 'dp_ssh/..', '../work/dp_ssh', ''])
    await assert.rejects(c.remove({ dispatchId }), /Invalid dispatch/);
  assert.ok(existsSync(c.folder));
});

test('removes a clean worktree whose work is all on origin', { skip: !linux }, async (t) => {
  const c = await clones(t);
  await c.commit('work');
  await c.git(c.folder, 'push', '-q', 'origin', 'HEAD:refs/heads/eps5000/rcp-1-meals');
  assert.deepEqual(await c.remove(), { removed: true });
  assert.equal(existsSync(c.folder), false);
  assert.ok(existsSync(c.workDir));
});

test(
  'keeps a dirty, unpushed or stashed worktree, or one whose origin changed',
  { skip: !linux },
  async (t) => {
    const c = await clones(t);
    await writeFile(join(c.folder, 'notes.txt'), 'draft\n');
    assert.deepEqual(await c.remove(), { clean: false, reason: 'uncommitted' });
    await c.git(c.folder, 'add', 'notes.txt');
    await c.commit('notes');
    assert.deepEqual(await c.remove(), { clean: false, reason: 'not_on_origin' });
    await c.git(c.folder, 'push', '-q', 'origin', 'HEAD:refs/heads/eps5000/rcp-1-meals');
    assert.deepEqual(await c.remove({ origin: 'https://github.com/acme/other.git' }), {
      clean: false,
      reason: 'origin_changed',
    });
    await writeFile(join(c.folder, 'notes.txt'), 'more\n');
    await c.git(c.folder, '-c', 'user.email=t@example.invalid', '-c', 'user.name=T', 'stash', '-q');
    assert.deepEqual(await c.remove(), { clean: false, reason: 'stash' });
    assert.ok(existsSync(join(c.folder, '.git')));
  },
);

test(
  'keeps a worktree while a process runs in it, and never stops that process',
  { skip: !linux, timeout: 60_000 },
  async (t) => {
    const c = await clones(t);
    const sleeper = spawn('sleep', ['30'], { cwd: c.folder, stdio: 'ignore' });
    t.after(() => sleeper.kill());
    await new Promise((resolve) => sleeper.once('spawn', resolve));
    assert.deepEqual(await c.remove(), { clean: false, reason: 'agent_running' });
    assert.equal(sleeper.exitCode, null);
    assert.ok(existsSync(c.folder));
    sleeper.kill();
    await new Promise((resolve) => sleeper.once('exit', resolve));
    assert.deepEqual(await c.remove(), { removed: true });
  },
);

test('never follows a symlink in place of the folder', { skip: !linux }, async (t) => {
  const c = await clones(t);
  const elsewhere = join(c.root, 'elsewhere');
  await rm(elsewhere, { recursive: true, force: true });
  await c.git(c.root, 'clone', '-q', c.origin, elsewhere);
  await rm(c.folder, { recursive: true, force: true });
  await symlink(elsewhere, c.folder);
  assert.deepEqual(await c.remove(), { clean: false, reason: 'unreadable' });
  assert.ok(existsSync(join(elsewhere, '.git')));
});
