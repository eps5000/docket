// DKT-531: a requested worker's own folder, and the reasons of DKT-634's last review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createDispatchLoop } from '../lib/workers/dispatch-loop.mjs';
import { createMachines } from '../lib/workers/machines.mjs';

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'docket-requested-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...parts) => join(root, ...parts);
  git(root, 'init', '--bare', '-b', 'main', 'origin.git');
  git(root, 'clone', at('origin.git'), 'author');
  git(at('author'), 'checkout', '-B', 'main');
  const commit = (cwd, name) => {
    writeFileSync(join(cwd, name), name);
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-m', name);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  commit(at('author'), 'base');
  git(at('author'), 'push', 'origin', 'main');
  git(root, 'clone', at('origin.git'), 'clone');
  const logs = [];
  const { local } = createMachines({
    repository: at('clone'),
    workersFolder: at('workers'),
    log: (line) => logs.push(line),
  });
  const turn = (id, commit, extra = {}) => ({
    dispatch: { id, item_id: 'DKT-1', project_key: 'DKT', requested_by: 'producer', ...extra },
    workspace: {
      repository: at('origin.git'),
      base_ref: 'origin/main',
      branch_hint: 'me/dkt-1',
      ...(commit ? { commit } : {}),
    },
  });
  return { at, commit, local, logs, turn };
}

test('a requested worker gets its own folder at its commit, or at the latest main', async (t) => {
  const { at, commit, local, turn } = fixture(t);
  git(at('author'), 'switch', '-c', 'ticket');
  const head = commit(at('author'), 'reviewed');
  commit(at('author'), 'later');
  git(at('author'), 'push', 'origin', 'ticket');
  git(at('author'), 'switch', 'main');
  const main = commit(at('author'), 'newer main');
  git(at('author'), 'push', 'origin', 'main');

  const reviewer = await local.prepare(turn('dp_reviewer', head));
  const verifier = await local.prepare(turn('dp_verifier'));
  assert.deepEqual(
    [reviewer, verifier],
    [at('workers', 'dp_reviewer'), at('workers', 'dp_verifier')],
  );
  assert.equal(git(reviewer, 'rev-parse', 'HEAD'), head);
  assert.equal(git(verifier, 'rev-parse', 'HEAD'), main);
  for (const cwd of [reviewer, verifier]) assert.equal(git(cwd, 'branch', '--show-current'), '');
  // A wake finds the same commit, also when main moved on.
  commit(at('author'), 'newest main');
  git(at('author'), 'push', 'origin', 'main');
  assert.equal(await local.prepare(turn('dp_verifier')), verifier);
  assert.equal(git(verifier, 'rev-parse', 'HEAD'), main);
});

test('a requested worker starts at the latest main also right after another fetch', async (t) => {
  const { at, commit, local, turn } = fixture(t);
  await local.prepare(turn('dp_first'));
  const main = commit(at('author'), 'merged since');
  git(at('author'), 'push', 'origin', 'main');
  assert.equal(git(await local.prepare(turn('dp_second')), 'rev-parse', 'HEAD'), main);
});

test('a commit that origin does not have is named, also when this PC has it', async (t) => {
  const { at, commit, local, turn } = fixture(t);
  const names = (sha, id) =>
    assert.rejects(local.prepare(turn(id, sha)), (error) => {
      const said = `Commit ${sha.slice(0, 12)} isn't on a branch of origin.git. Push it, then ask for this worker again.`;
      assert.equal(error.message, said);
      return true;
    });
  await names('a'.repeat(40), 'dp_missing');
  const elsewhere = commit(at('author'), 'not pushed');
  await names(elsewhere, 'dp_unpushed');
  git(at('clone'), 'switch', '-c', 'own');
  const own = commit(at('clone'), 'only in this clone');
  await names(own, 'dp_only_here');
  git(at('clone'), 'push', 'origin', 'own');
  assert.equal(git(await local.prepare(turn('dp_pushed', own)), 'rev-parse', 'HEAD'), own);
  // The head of a pull request from a fork is on no branch of origin, for the second worker too.
  git(at('author'), 'push', 'origin', 'HEAD:refs/pull/1/head');
  for (const id of ['dp_fork', 'dp_fork_again'])
    assert.equal(git(await local.prepare(turn(id, elsewhere)), 'rev-parse', 'HEAD'), elsewhere);
});

test('a commit that could not be fetched is named as such, not as missing (DKT-700)', async (t) => {
  const { at, commit, local, turn } = fixture(t);
  const elsewhere = commit(at('author'), 'not here');
  git(at('author'), 'push', 'origin', 'HEAD:refs/heads/elsewhere');
  await local.prepare(turn('dp_first'));
  // Main still fetches; only the commit's own fetch fails, and origin never said it lacks it.
  const hook = at('clone', '.git', 'hooks', 'reference-transaction');
  writeFileSync(hook, '#!/bin/sh\n[ "$1" = prepared ] && grep -q refs/docket/ && exit 1\nexit 0\n');
  chmodSync(hook, 0o755);
  await assert.rejects(local.prepare(turn('dp_offline', elsewhere)), (error) => {
    assert.match(
      error.message,
      new RegExp(`^Commit ${elsewhere.slice(0, 12)} could not be fetched from`),
    );
    return true;
  });
});

test('a clean folder of a requested worker is removed at its end; one with work is kept', async (t) => {
  const { at, commit, local, turn } = fixture(t);
  const cleanup = async (id, work = () => {}) => {
    const cwd = await local.prepare(turn(id));
    work(cwd);
    return [await local.cleanup(turn(id)), existsSync(cwd)];
  };
  assert.deepEqual(await cleanup('dp_clean'), ['removed', false]);
  assert.ok(!git(at('clone'), 'worktree', 'list').includes('dp_clean'));
  assert.deepEqual(await cleanup('dp_file', (cwd) => writeFileSync(join(cwd, 'notes'), 'x')), [
    'kept',
    true,
  ]);
  assert.deepEqual(await cleanup('dp_commit', (cwd) => commit(cwd, 'own work')), ['kept', true]);
  assert.equal(await local.cleanup(turn('dp_never_made')), 'none');
  assert.equal(await local.cleanup(turn('dp_clean', null, { requested_by: 'docket' })), 'kept');
});

/** The real loop and folders; the bridge, the agent and Docket are stand-ins. */
function runner(t, role = 'reviewer', requested_by = 'producer') {
  const world = fixture(t);
  const { dispatch, workspace } = world.turn('dp_loop', null, {
    role,
    requested_by,
    agent: 'fake',
    run_id:
      requested_by === 'producer' || (requested_by === 'docket' && role === 'investigator')
        ? 'run_child'
        : null,
  });
  const docket = { offered: true, claim: 200, ends: 0 };
  const folder = world.at('workers', 'dp_loop');
  const start = (machine = {}) =>
    createDispatchLoop({
      home: world.at('home'),
      hostCapability: 'key',
      workerBranchOwner: 'me',
      agents: [{ name: 'fake' }],
      log: (line) => world.logs.push(line),
      mcp: { call: async () => ({ structuredContent: {} }) },
      machines: { local: { ...world.local, teardown: async () => {}, ...machine } },
      fetchImpl: async (url) => {
        const step = new URL(url).pathname.split('/').at(-1);
        if (step === 'claim' && docket.claim !== 200)
          return new Response('{}', { status: docket.claim });
        if (step === 'end') docket.ends++;
        const offer = step === 'wait' && docket.offered;
        if (offer) docket.offered = false;
        const claim = { dispatch, workspace, lease_token: 'lease', brief: 'Brief' };
        return Response.json(
          step === 'wait'
            ? { dispatch: offer ? dispatch : null }
            : { ...claim, machine: { id: 'wm', kind: 'local' } },
        );
      },
    });
  return { ...world, docket, folder, start };
}
/** Stops the runner when the folder is there and no session was opened yet. */
async function stopAfterPrepare({ start }) {
  let reached;
  const prepared = new Promise((done) => (reached = done));
  const openBridge = () => (reached(), new Promise(() => {}));
  void start({ openBridge }).dispatchOnce();
  await prepared;
}

for (const claim of [200, 409])
  for (const dirty of [false, true])
    test(`the next runner finds the folder of a stopped start: claim ${claim}, dirty ${dirty}`, async (t) => {
      const world = runner(t);
      await stopAfterPrepare(world);
      assert.ok(existsSync(world.folder));
      if (dirty) writeFileSync(join(world.folder, 'notes'), 'x');
      world.docket.claim = claim;
      const next = world.start();
      await next.replay();
      await next.close();
      assert.equal(existsSync(world.folder), dirty);
      assert.equal(world.docket.ends, claim === 200 ? 1 : 0);
      const kept = world.logs.filter((line) => line === 'worker folder kept: dp_loop');
      assert.equal(kept.length, dirty ? 1 : 0);
    });

test('the role decides what a worker may do, on this PC and where the machine checks the paths', async (t) => {
  const asked = async (role, requested_by, modes) => {
    const { at, start } = runner(t, role, requested_by);
    let policy;
    const loop = start({
      openBridge: async () => ({ call: async () => ({}), close: async () => {} }),
      start: async ({ permissionPolicy }) => {
        policy = permissionPolicy;
        return { newSession: async () => ({ modes }), setMode: async () => {} };
      },
    });
    await loop.dispatchOnce().catch(() => {});
    await loop.close();
    const root = at(
      'workers',
      requested_by === 'producer' || (requested_by === 'docket' && role === 'investigator')
        ? 'dp_loop'
        : 'DKT-1',
    );
    const kinds = ['read', 'execute', 'edit', 'delete', 'move'];
    const allowed = (path, cwd, options) =>
      kinds.filter((kind) => policy({ toolCall: { kind, locations: [{ path }] } }, cwd, options));
    const here = allowed(join(root, 'base'), root);
    assert.deepEqual(allowed('/there/base', '/there', { pathsChecked: true }), here);
    assert.deepEqual(allowed(at('elsewhere'), root), []);
    return here.join(' ');
  };
  for (const role of ['reviewer', 'verifier', 'investigator'])
    assert.equal(await asked(role, 'producer'), 'read execute');
  assert.equal(await asked('investigator', 'docket'), 'read execute');
  assert.equal(await asked('planner', 'producer'), 'read execute edit delete move');
  assert.equal(await asked('implementer', 'docket'), 'read execute edit delete move');
  const modes = { availableModes: [{ id: 'read-only', name: 'Read only' }] };
  assert.equal(await asked('reviewer', 'producer', modes), 'read');
});

test('a half-made or missing worker folder names a way that works', async (t) => {
  const { at, local, turn } = fixture(t);
  const implementer = turn('dp_impl', null, { requested_by: 'docket' });
  const follow = async (expected) => {
    const { message } = await local.prepare(implementer).then(assert.fail, (error) => error);
    assert.match(message, expected);
    assert.match(message, /project's own clone/);
    assert.match(message, /deletes? (any|the) files in (it|that folder)/);
    assert.ok(message.length <= 300, `${message.length} characters`);
    const [, flags, folder] = /git worktree remove ((?:-f )*)"([^"]+)"/.exec(message);
    git(at('clone'), 'worktree', 'remove', ...flags.trim().split(' '), folder);
    const cwd = await local.prepare(implementer);
    assert.equal(git(cwd, 'branch', '--show-current'), 'me/dkt-1');
  };
  // Git leaves this behind when it is killed midway: registered, locked, and no index.
  const target = at('workers', 'DKT-1');
  mkdirSync(at('workers', '.repositories'), { recursive: true });
  git(at('clone'), 'worktree', 'add', '--no-checkout', '--detach', target);
  git(at('clone'), 'worktree', 'lock', '--reason', 'initializing', target);
  const digest = createHash('sha256').update(target).digest('hex');
  writeFileSync(at('workers', '.repositories', `.creating-${digest}`), '');
  await follow(/incomplete/);
  rmSync(target, { recursive: true });
  git(at('clone'), 'worktree', 'lock', target);
  await follow(/missing or renamed/);
});

test('a worker folder with other work keeps its exact reason', async (t) => {
  const { commit, local, turn } = fixture(t);
  const implementer = turn('dp_impl', null, { requested_by: 'docket' });
  const cwd = await local.prepare(implementer);
  git(cwd, 'switch', '-c', 'another');
  await assert.rejects(local.prepare(implementer), /Worker worktree has a different branch/);
  git(cwd, 'checkout', '--detach');
  commit(cwd, 'detached work');
  await assert.rejects(local.prepare(implementer), /Detached worker worktree has local work/);
});
