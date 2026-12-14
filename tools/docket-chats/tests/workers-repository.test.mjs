import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMachines } from '../lib/workers/machines.mjs';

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
