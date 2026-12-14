import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createMachines } from '../lib/workers/machines.mjs';
import { execGit, repositoryIdentity } from '../lib/worktree.mjs';

const exec = promisify(execFile);

async function fixtureRepository(root, name) {
  const origin = join(root, `${name}.git`);
  const checkout = join(root, name);
  await exec('git', ['init', '--bare', origin]);
  await exec('git', ['init', '-b', 'main', checkout]);
  await exec('git', ['-C', checkout, 'config', 'user.name', 'Fixture']);
  await exec('git', ['-C', checkout, 'config', 'user.email', 'fixture@example.invalid']);
  await exec('git', ['-C', checkout, 'remote', 'add', 'origin', origin]);
  await writeFile(join(checkout, 'repository.txt'), name);
  await exec('git', ['-C', checkout, 'add', '.']);
  await exec('git', ['-C', checkout, 'commit', '-m', 'main']);
  await exec('git', ['-C', checkout, 'push', '-u', 'origin', 'main']);
  await exec('git', ['--git-dir', origin, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  return { origin, checkout };
}

test('a different project starts in its own repository at main', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-repositories-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const other = await fixtureRepository(root, 'other');
  const workersFolder = join(root, 'workers');
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder,
    workerBranchOwner: 'eps5000',
  }).local;
  const cwd = await machine.prepare({
    dispatch: { item_id: 'OTH-1', project_key: 'OTH' },
    workspace: {
      repository: other.origin,
      base_ref: 'origin/main',
      branch_hint: '<owner>/oth-1-build',
    },
  });
  assert.equal(cwd, join(workersFolder, 'OTH-1'));
  assert.equal(await readFile(join(cwd, 'repository.txt'), 'utf8'), 'other');
  assert.equal(
    (await exec('git', ['-C', cwd, 'branch', '--show-current'])).stdout.trim(),
    'eps5000/oth-1-build',
  );
  assert.equal(
    (await exec('git', ['-C', cwd, 'rev-parse', 'HEAD'])).stdout.trim(),
    (await exec('git', ['-C', other.checkout, 'rev-parse', 'HEAD'])).stdout.trim(),
  );
});

test('a project without a repository fails before Git', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-no-repository-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const machine = createMachines({ repository: root, workersFolder: join(root, 'workers') }).local;
  await assert.rejects(
    machine.prepare({
      dispatch: { item_id: 'OTH-1', project_key: 'OTH' },
      workspace: { repository: null, base_ref: 'origin/main', branch_hint: 'eps5000/oth-1' },
    }),
    { message: 'OTH has no repository set. Set its GitHub repository in Settings.' },
  );
});

test('repository identity requires the exact host, owner and name', () => {
  assert.equal(repositoryIdentity('eps5000/docket'), 'github.com/eps5000/docket');
  assert.equal(
    repositoryIdentity('git@github.com:eps5000/docket.git'),
    'github.com/eps5000/docket',
  );
  assert.equal(
    repositoryIdentity('https://github.com/eps5000/docket.git'),
    'github.com/eps5000/docket',
  );
  assert.notEqual(
    repositoryIdentity('https://other.example/eps5000/docket.git'),
    repositoryIdentity('eps5000/docket'),
  );
  assert.equal(repositoryIdentity('https://github.com/other/eps5000/docket.git'), null);
  assert.notEqual(
    repositoryIdentity('https://github.com/other/docket.git'),
    repositoryIdentity('eps5000/docket'),
  );
});

test('two projects use separate worktrees and keep the other repository clone', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-pair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const other = await fixtureRepository(root, 'other');
  const workersFolder = join(root, 'workers');
  const cacheRoot = join(workersFolder, '.repositories');
  await mkdir(cacheRoot, { recursive: true });
  const hash = createHash('sha256')
    .update(repositoryIdentity(other.origin))
    .digest('hex')
    .slice(0, 12);
  const oldHalfClone = join(cacheRoot, `.clone-${hash}-${randomUUID()}`);
  const recentHalfClone = join(cacheRoot, `.clone-${hash}-${randomUUID()}`);
  await mkdir(oldHalfClone);
  await mkdir(recentHalfClone);
  const old = new Date(Date.now() - 2 * 86_400_000);
  await utimes(oldHalfClone, old, old);
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder,
    workerBranchOwner: 'eps5000',
  }).local;
  const args = (id, origin) => ({
    dispatch: { item_id: id, project_key: id.slice(0, 3) },
    workspace: {
      repository: origin,
      base_ref: 'origin/main',
      branch_hint: `eps5000/${id.toLowerCase()}-build`,
    },
  });
  const [first, second] = await Promise.all([
    machine.prepare(args('DKT-1', docket.origin)),
    machine.prepare(args('OTH-1', other.origin)),
  ]);
  assert.notEqual(first, second);
  assert.equal(await readFile(join(first, 'repository.txt'), 'utf8'), 'docket');
  assert.equal(await readFile(join(second, 'repository.txt'), 'utf8'), 'other');
  assert.equal(await machine.prepare(args('DKT-1', docket.origin)), first);
  assert.equal(await machine.prepare(args('OTH-1', other.origin)), second);
  const cache = (await readdir(join(workersFolder, '.repositories'))).filter(
    (name) => !name.startsWith('.'),
  );
  assert.equal(cache.length, 1);
  const leftovers = await readdir(cacheRoot);
  assert.equal(leftovers.includes(oldHalfClone.split(/[\\/]/).at(-1)), false);
  assert.equal(leftovers.includes(recentHalfClone.split(/[\\/]/).at(-1)), true);
});

test('an origin branch is resumed in a new clone', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-origin-branch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const other = await fixtureRepository(root, 'other');
  await exec('git', ['-C', other.checkout, 'switch', '-c', 'eps5000/oth-1-build']);
  await writeFile(join(other.checkout, 'branch.txt'), 'already pushed');
  await exec('git', ['-C', other.checkout, 'add', '.']);
  await exec('git', ['-C', other.checkout, 'commit', '-m', 'worker branch']);
  await exec('git', ['-C', other.checkout, 'push', '-u', 'origin', 'eps5000/oth-1-build']);
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder: join(root, 'workers'),
    workerBranchOwner: 'eps5000',
  }).local;
  const cwd = await machine.prepare({
    dispatch: { item_id: 'OTH-1', project_key: 'OTH' },
    workspace: {
      repository: other.origin,
      base_ref: 'origin/main',
      branch_hint: 'eps5000/oth-1-build',
    },
  });
  assert.equal(await readFile(join(cwd, 'branch.txt'), 'utf8'), 'already pushed');
  assert.equal(
    (await exec('git', ['-C', cwd, 'rev-parse', 'HEAD'])).stdout.trim(),
    (await exec('git', ['-C', other.checkout, 'rev-parse', 'HEAD'])).stdout.trim(),
  );
});

test('a renamed worker folder is preserved and cannot be replaced', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-renamed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const workersFolder = join(root, 'workers');
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder,
    workerBranchOwner: 'eps5000',
  }).local;
  const args = {
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: {
      repository: docket.origin,
      base_ref: 'origin/main',
      branch_hint: 'eps5000/dkt-1-build',
    },
  };
  const cwd = await machine.prepare(args);
  await writeFile(join(cwd, 'uncommitted.txt'), 'kept');
  const renamed = `${cwd}-saved`;
  await rename(cwd, renamed);
  await assert.rejects(machine.prepare(args), /missing or renamed/);
  assert.equal(await readFile(join(renamed, 'uncommitted.txt'), 'utf8'), 'kept');
});

test('Git child never receives interactive sign-in settings and times out with an open pipe', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-git-timeout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inspect = join(root, 'inspect.cjs');
  await writeFile(
    inspect,
    'process.stdout.write(JSON.stringify({prompt:process.env.GIT_TERMINAL_PROMPT,credential:process.env.GCM_INTERACTIVE,askpass:process.env.GIT_ASKPASS}));',
  );
  const values = JSON.parse(await execGit(root, [inspect], 5_000, process.execPath));
  assert.equal(values.prompt, '0');
  assert.equal(values.credential, 'never');
  assert.equal(values.askpass, '__docket_git_prompt_disabled__');
  const hang = join(root, 'hang.cjs');
  await writeFile(
    hang,
    "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},1000)'],{stdio:'inherit'});\n",
  );
  const began = Date.now();
  await assert.rejects(execGit(root, [hang], 100, process.execPath), /Git command timed out/);
  assert.ok(Date.now() - began < 3_000);
});
