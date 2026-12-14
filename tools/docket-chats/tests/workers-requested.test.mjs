// DKT-531: a requested worker's own folder, and the reasons of DKT-634's last review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createMachines, workerPermission } from '../lib/workers/machines.mjs';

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

test('a clean folder of a requested worker is removed at its end; one with work is kept', async (t) => {
  const { at, commit, local, turn } = fixture(t);
  const cleanup = async (id, work = () => {}) => {
    const cwd = await local.prepare(turn(id));
    work(cwd);
    return [await local.cleanup({ ...turn(id), cwd }), existsSync(cwd)];
  };
  assert.deepEqual(await cleanup('dp_clean'), ['removed', false]);
  assert.ok(!git(at('clone'), 'worktree', 'list').includes('dp_clean'));
  assert.deepEqual(await cleanup('dp_file', (cwd) => writeFileSync(join(cwd, 'notes'), 'x')), [
    'kept',
    true,
  ]);
  assert.deepEqual(await cleanup('dp_commit', (cwd) => commit(cwd, 'own work')), ['kept', true]);
  // Never a folder that another dispatch or an implementer owns.
  const cwd = await local.prepare(turn('dp_other'));
  assert.equal(await local.cleanup({ ...turn('dp_mine'), cwd }), 'kept');
  assert.ok(existsSync(cwd));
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

test('a read-only worker without a read-only agent mode may run commands but not edit', (t) => {
  const { at } = fixture(t);
  const cwd = at('clone');
  const ask = (kind, readOnly) =>
    workerPermission({ toolCall: { kind, locations: [{ path: join(cwd, 'base') }] } }, cwd, cwd, {
      readOnly,
    });
  assert.deepEqual(
    ['read', 'execute', 'edit', 'delete', 'move'].map((kind) => ask(kind, true)),
    [true, true, false, false, false],
  );
  assert.equal(ask('edit', false), true);
});
