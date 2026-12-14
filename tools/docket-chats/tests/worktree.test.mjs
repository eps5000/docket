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
  const ensure = createWorktree({ repository, chatsFolder });
  const turn = { scope: 'advisor', project_key: 'DKT', repository: origin, main_branch: 'main' };
  const target = await ensure(turn);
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
  assert.equal(await ensure(turn), target);
  assert.notEqual((await git(target, 'rev-parse', 'HEAD')).stdout.trim(), before);
  assert.equal((await readFile(join(target, 'README.md'), 'utf8')).trim(), 'second');
  assert.equal(await readFile(join(target, 'agent-note.md'), 'utf8'), 'agent work\n');
  await git(repository, 'remote', 'set-url', 'origin', join(home, 'missing-origin.git'));
  assert.equal(await ensure(turn), target);
  const outside = join(home, 'outside');
  await mkdir(outside);
  await symlink(
    outside,
    join(chatsFolder, 'DKT-2'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(ensure({ scope: 'epic', item_id: 'DKT-2' }), /symlink|outside/i);
  const beforeGit = createWorktree({ repository: join(home, 'missing-repository'), chatsFolder });
  await assert.rejects(beforeGit({ scope: 'epic', item_id: 'DKT-2' }), /symlink|outside/i);
});
