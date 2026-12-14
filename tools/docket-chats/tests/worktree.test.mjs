import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktree } from '../lib/worktree.mjs';

const exec = promisify(execFile);
async function git(cwd, ...args) {
  return exec('git', args, { cwd, windowsHide: true });
}

test('new chat gets latest main; clean detached folders advance without losing untracked agent work', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'docket-chat-git-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const origin = join(home, 'origin.git');
  const repository = join(home, 'project');
  const chatsFolder = join(home, 'chats');
  await git(home, 'init', '--bare', '-b', 'main', origin);
  await git(home, 'clone', origin, repository);
  await git(repository, 'checkout', '-b', 'main');
  await writeFile(join(repository, 'README.md'), 'first\n');
  await git(repository, 'add', 'README.md');
  await git(
    repository,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-am',
    'first',
  );
  await git(repository, 'push', '-u', 'origin', 'main');
  const ensure = createWorktree({ repository, chatsFolder, fetchIntervalMs: 0 });
  const turn = { scope: 'advisor', project_key: 'DKT', repository: origin, main_branch: 'main' };
  const { cwd: target } = await ensure(turn);
  assert.equal((await readFile(join(target, 'README.md'), 'utf8')).trim(), 'first');
  await writeFile(join(target, 'agent-note.md'), 'agent work\n');
  const before = (await git(target, 'rev-parse', 'HEAD')).stdout.trim();
  await writeFile(join(repository, 'README.md'), 'second\n');
  await git(
    repository,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-am',
    'second',
  );
  await git(repository, 'push', 'origin', 'main');
  assert.equal((await ensure(turn)).cwd, target);
  assert.notEqual((await git(target, 'rev-parse', 'HEAD')).stdout.trim(), before);
  assert.equal((await readFile(join(target, 'README.md'), 'utf8')).trim(), 'second');
  assert.equal(await readFile(join(target, 'agent-note.md'), 'utf8'), 'agent work\n');
  const advanceMain = async (text) => {
    await writeFile(join(repository, 'README.md'), `${text}\n`);
    await git(
      repository,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-am',
      text,
    );
    await git(repository, 'push', 'origin', 'main');
  };
  await git(target, 'switch', '-c', 'agent-branch');
  await advanceMain('third');
  const branched = await ensure(turn);
  assert.equal(branched.cwd, target);
  assert.match(branched.warning, /commit [0-9a-f]{12}.*may be behind/i);
  assert.equal((await readFile(join(target, 'README.md'), 'utf8')).trim(), 'second');
  const dirty = (await ensure({ ...turn, scope: 'epic', item_id: 'DKT-3' })).cwd;
  await writeFile(join(dirty, 'README.md'), 'agent edit\n');
  await advanceMain('fourth');
  assert.match(
    (await ensure({ ...turn, scope: 'epic', item_id: 'DKT-3' })).warning,
    /commit [0-9a-f]{12}.*may be behind/i,
  );
  assert.equal((await readFile(join(dirty, 'README.md'), 'utf8')).trim(), 'agent edit');
  const committed = (await ensure({ ...turn, scope: 'epic', item_id: 'DKT-4' })).cwd;
  await writeFile(join(committed, 'agent-commit.md'), 'agent commit\n');
  await git(committed, 'add', 'agent-commit.md');
  await git(
    committed,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'agent work',
  );
  const agentHead = (await git(committed, 'rev-parse', 'HEAD')).stdout.trim();
  await advanceMain('fifth');
  assert.match(
    (await ensure({ ...turn, scope: 'epic', item_id: 'DKT-4' })).warning,
    /commit [0-9a-f]{12}.*may be behind/i,
  );
  assert.equal((await git(committed, 'rev-parse', 'HEAD')).stdout.trim(), agentHead);
  const [parallelA, parallelB] = await Promise.all([
    ensure({ ...turn, scope: 'epic', item_id: 'DKT-5' }),
    ensure({ ...turn, scope: 'epic', item_id: 'DKT-6' }),
  ]);
  assert.notEqual(parallelA.cwd, parallelB.cwd);
  assert.equal((await git(parallelA.cwd, 'remote', 'get-url', 'origin')).stdout.trim(), origin);
  assert.equal((await git(parallelB.cwd, 'remote', 'get-url', 'origin')).stdout.trim(), origin);
  await writeFile(join(parallelA.cwd, 'collision.md'), 'agent untracked\n');
  await writeFile(join(repository, 'collision.md'), 'main tracked\n');
  await git(repository, 'add', 'collision.md');
  await git(
    repository,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'collision',
  );
  await git(repository, 'push', 'origin', 'main');
  assert.match(
    (await ensure({ ...turn, scope: 'epic', item_id: 'DKT-5' })).warning,
    /may be behind/,
  );
  assert.equal(await readFile(join(parallelA.cwd, 'collision.md'), 'utf8'), 'agent untracked\n');
  const cachedEnsure = createWorktree({ repository, chatsFolder });
  const fetchStart = performance.now();
  await cachedEnsure(turn);
  const fetchMs = performance.now() - fetchStart;
  const cachedStart = performance.now();
  await cachedEnsure(turn);
  const cachedMs = performance.now() - cachedStart;
  t.diagnostic(
    `local bare repository: fetched turn ${fetchMs.toFixed(0)} ms; cached turn ${cachedMs.toFixed(0)} ms`,
  );
  await git(repository, 'remote', 'set-url', 'origin', join(home, 'missing-origin.git'));
  const migrated = await ensure(turn);
  assert.notEqual(migrated.cwd, target);
  assert.equal(migrated.migrated, true);
  assert.equal(await readFile(join(target, 'agent-note.md'), 'utf8'), 'agent work\n');
  const outside = join(home, 'outside');
  await mkdir(outside);
  await symlink(
    outside,
    join(chatsFolder, 'DKT-2'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(
    ensure({ ...turn, scope: 'epic', item_id: 'DKT-2' }),
    /symlink|outside|unsafe/i,
  );
  const beforeGit = createWorktree({ repository: join(home, 'missing-repository'), chatsFolder });
  await assert.rejects(
    beforeGit({ ...turn, scope: 'epic', item_id: 'DKT-2' }),
    /symlink|outside|unsafe/i,
  );
});
