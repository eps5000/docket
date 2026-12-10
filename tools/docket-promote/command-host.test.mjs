import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deploy, deployProcessRows } from './command-host.mjs';

test('hidden elevated Node command has a distinct hold; serve is not a writer', () => {
  assert.deepEqual(
    deployProcessRows([{ ProcessId: 10, CommandLine: 'node docket-deploy.mjs serve' }]),
    [],
  );
  assert.deepEqual(
    deployProcessRows([{ ProcessId: 11, CommandLine: 'node docket-deploy.mjs deploy' }]),
    [{ pid: 11 }],
  );
  assert.throws(() => deployProcessRows([{ ProcessId: 12, CommandLine: null }]), {
    code: 'DEPLOY_PROCESS_UNREADABLE',
  });
});

test('fake deploy writes stdout and recovery steps to a private per-attempt file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'docket-promote-fake-'));
  try {
    const dir = join(root, 'app', 'deploy');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'docket-deploy.mjs'),
      "process.stdout.write('backup archive: fake.tar.gz\\n'); process.stderr.write('recovery_steps: inspect fake\\n'); process.exitCode = 4;\n",
    );
    assert.equal(await deploy('a'.repeat(40), join(root, 'private.json'), root), 4);
    const logs = (await readdir(root)).filter((name) => /^deploy-attempt-.*\.log$/.test(name));
    assert.equal(logs.length, 1);
    const content = await readFile(join(root, logs[0]), 'utf8');
    assert.match(content, /backup archive: fake\.tar\.gz/);
    assert.match(content, /recovery_steps: inspect fake/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
