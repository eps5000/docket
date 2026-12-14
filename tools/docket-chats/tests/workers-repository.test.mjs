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
  await assert.rejects(machine.prepare(args), /missing or renamed.*git worktree remove/i);
  assert.equal(await readFile(join(renamed, 'uncommitted.txt'), 'utf8'), 'kept');
});

test('Git child never receives interactive sign-in settings and times out with an open pipe', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-git-timeout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inspect = join(root, 'inspect.cjs');
  await writeFile(
    inspect,
    'process.stdout.write(JSON.stringify({prompt:process.env.GIT_TERMINAL_PROMPT,credential:process.env.GCM_INTERACTIVE,askpass:process.env.GIT_ASKPASS,words:process.env.LC_ALL}));',
  );
  const values = JSON.parse(await execGit(root, [inspect], 5_000, process.execPath));
  assert.equal(values.prompt, '0');
  assert.equal(values.credential, 'never');
  assert.equal(values.askpass, '__docket_git_prompt_disabled__');
  // The runner recognizes a refusal of Git by its English words.
  assert.equal(values.words, 'C');
  const hang = join(root, 'hang.cjs');
  await writeFile(
    hang,
    "const fs=require('node:fs');const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});fs.writeFileSync(process.argv[2],String(child.pid));\n",
  );
  const began = Date.now();
  const pidFile = join(root, 'git-child-pid');
  await assert.rejects(
    execGit(root, [hang, pidFile], 100, process.execPath),
    /Git command timed out/,
  );
  assert.ok(Date.now() - began < 3_000);
  const childPid = Number(await readFile(pidFile, 'utf8'));
  t.after(() => {
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {}
  });
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    try {
      process.kill(childPid, 0);
    } catch {
      alive = false;
    }
    if (alive) await new Promise((done) => setTimeout(done, 25));
  }
  assert.equal(alive, false, 'Git descendant survived the time limit');
});

test('a marked half-made worker folder gives its own reason and preserves files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-incomplete-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const workersFolder = join(root, 'workers');
  const target = join(workersFolder, 'DKT-1');
  await mkdir(join(workersFolder, '.repositories'), { recursive: true });
  await mkdir(target);
  await writeFile(join(target, 'uncommitted.txt'), 'keep');
  const marker = join(
    workersFolder,
    '.repositories',
    `.creating-${createHash('sha256').update(target).digest('hex')}`,
  );
  await writeFile(marker, '');
  const machine = createMachines({ repository: docket.checkout, workersFolder }).local;
  await assert.rejects(
    machine.prepare({
      dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
      workspace: {
        repository: docket.origin,
        base_ref: 'origin/main',
        branch_hint: 'eps5000/dkt-1',
      },
    }),
    /incomplete.*git worktree remove/i,
  );
  assert.equal(await readFile(join(target, 'uncommitted.txt'), 'utf8'), 'keep');
});

test('a missing remote worker branch is distinct from a failed remote probe', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-branch-probe-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const workersFolder = join(root, 'workers');
  const machine = createMachines({ repository: docket.checkout, workersFolder }).local;
  const workspace = {
    repository: docket.origin,
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-2',
  };
  await machine.prepare({
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: { ...workspace, branch_hint: 'eps5000/dkt-1' },
  });
  await rename(docket.origin, `${docket.origin}-offline`);
  await assert.rejects(
    machine.prepare({ dispatch: { item_id: 'DKT-2', project_key: 'DKT' }, workspace }),
    /Check Git access.*repository setting/i,
  );
  assert.equal(
    (
      await exec('git', ['-C', join(workersFolder, 'DKT-2'), 'branch', '--show-current'])
    ).stdout.trim(),
    '',
  );
});

test('a new worker branch has no main upstream and plain push cannot update main', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-no-track-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder: join(root, 'workers'),
  }).local;
  const cwd = await machine.prepare({
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: { repository: docket.origin, base_ref: 'origin/main', branch_hint: 'eps5000/dkt-1' },
  });
  await exec('git', ['-C', cwd, 'config', 'push.default', 'upstream']);
  await writeFile(join(cwd, 'worker.txt'), 'commit');
  await exec('git', ['-C', cwd, 'config', 'user.name', 'Fixture']);
  await exec('git', ['-C', cwd, 'config', 'user.email', 'fixture@example.invalid']);
  await exec('git', ['-C', cwd, 'add', '.']);
  await exec('git', ['-C', cwd, 'commit', '-m', 'worker']);
  const before = (
    await exec('git', ['--git-dir', docket.origin, 'rev-parse', 'refs/heads/main'])
  ).stdout.trim();
  await assert.rejects(exec('git', ['-C', cwd, 'push']));
  assert.equal(
    (await exec('git', ['--git-dir', docket.origin, 'rev-parse', 'refs/heads/main'])).stdout.trim(),
    before,
  );
});

test('a resumed worker uses the checked clone without a second fetch', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-resume-fetch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder: join(root, 'workers'),
  }).local;
  const args = {
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: { repository: docket.origin, base_ref: 'origin/main', branch_hint: 'eps5000/dkt-1' },
  };
  const cwd = await machine.prepare(args);
  await rename(docket.origin, `${docket.origin}-offline`);
  assert.equal(await machine.prepare(args), cwd);
});

test('a failed worker-branch fetch cannot silently start from main', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-branch-fetch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const other = await fixtureRepository(root, 'other');
  const workersFolder = join(root, 'workers');
  const workspace = {
    repository: other.origin,
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-2',
  };
  const normal = createMachines({ repository: docket.checkout, workersFolder }).local;
  await normal.prepare({
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: { ...workspace, branch_hint: 'eps5000/dkt-1' },
  });
  await exec('git', ['-C', other.checkout, 'switch', '-c', 'eps5000/dkt-2']);
  await writeFile(join(other.checkout, 'worker.txt'), 'pushed');
  await exec('git', ['-C', other.checkout, 'add', '.']);
  await exec('git', ['-C', other.checkout, 'commit', '-m', 'worker']);
  await exec('git', ['-C', other.checkout, 'push', '-u', 'origin', 'eps5000/dkt-2']);
  let switched = false;
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder,
    gitCommand: (cwd, args, timeout) => {
      if (args.includes('switch')) switched = true;
      if (args.join(' ') === 'fetch origin eps5000/dkt-2') throw new Error('branch fetch refused');
      return execGit(cwd, args, timeout);
    },
  }).local;
  await assert.rejects(
    machine.prepare({ dispatch: { item_id: 'DKT-2', project_key: 'DKT' }, workspace }),
    /Check Git access.*repository setting/i,
  );
  assert.equal(switched, false, 'branch switch ran after its fetch failed');
});

test('a suffix-matching remote branch does not replace the worker branch', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-remote-ref-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = await fixtureRepository(root, 'docket');
  await exec('git', ['-C', repo.checkout, 'switch', '-c', 'prefix/eps5000/dkt-2']);
  await writeFile(join(repo.checkout, 'suffix.txt'), 'wrong branch');
  await exec('git', ['-C', repo.checkout, 'add', '.']);
  await exec('git', ['-C', repo.checkout, 'commit', '-m', 'suffix']);
  await exec('git', ['-C', repo.checkout, 'push', 'origin', 'prefix/eps5000/dkt-2']);
  const machine = createMachines({
    repository: repo.checkout,
    workersFolder: join(root, 'workers'),
  }).local;
  const cwd = await machine.prepare({
    dispatch: { item_id: 'DKT-2', project_key: 'DKT' },
    workspace: { repository: repo.origin, base_ref: 'origin/main', branch_hint: 'eps5000/dkt-2' },
  });
  assert.equal(await readFile(join(cwd, 'repository.txt'), 'utf8'), 'docket');
  await assert.rejects(readFile(join(cwd, 'suffix.txt'), 'utf8'), { code: 'ENOENT' });
});

test('local branch preparation has a branch reason and recognizes another worktree', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-branch-reason-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = await fixtureRepository(root, 'docket');
  const workspace = {
    repository: repo.origin,
    base_ref: 'origin/main',
    branch_hint: 'eps5000/dkt-2',
  };
  const prepare = (gitCommand) =>
    createMachines({
      repository: repo.checkout,
      workersFolder: join(root, 'workers'),
      gitCommand,
    }).local.prepare({ dispatch: { item_id: 'DKT-2', project_key: 'DKT' }, workspace });
  for (const [stderr, expected] of [
    ['fatal: switch refused', /branch eps5000\/dkt-2.*could not be prepared/i],
    [
      "fatal: 'eps5000/dkt-2' is already used by worktree at '/tmp/other'",
      /branch eps5000\/dkt-2.*already open in another folder/i,
    ],
  ]) {
    await assert.rejects(
      prepare((cwd, args, timeout) => {
        if (args.includes('switch'))
          throw Object.assign(new Error('Git command failed (128)'), { gitStderr: stderr });
        return execGit(cwd, args, timeout);
      }),
      (error) => expected.test(error.message) && !/Check Git access/i.test(error.message),
    );
  }
});

test('a timed-out fast-forward merge stops the worker start', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-worker-merge-timeout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const docket = await fixtureRepository(root, 'docket');
  const workersFolder = join(root, 'workers');
  const args = {
    dispatch: { item_id: 'DKT-1', project_key: 'DKT' },
    workspace: { repository: docket.origin, base_ref: 'origin/main', branch_hint: 'eps5000/dkt-1' },
  };
  await createMachines({ repository: docket.checkout, workersFolder }).local.prepare(args);
  await writeFile(join(docket.checkout, 'new-main.txt'), 'main');
  await exec('git', ['-C', docket.checkout, 'add', '.']);
  await exec('git', ['-C', docket.checkout, 'commit', '-m', 'new main']);
  await exec('git', ['-C', docket.checkout, 'push', 'origin', 'main']);
  const machine = createMachines({
    repository: docket.checkout,
    workersFolder,
    gitCommand: (cwd, command, timeout) => {
      if (command.includes('merge')) throw new Error('Git command timed out');
      return execGit(cwd, command, timeout);
    },
  }).local;
  await assert.rejects(machine.prepare(args), /timed out|docket|repository/i);
});
