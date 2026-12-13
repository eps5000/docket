import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = 'tools/docket-chats';
test('Linux CI runs the fake ACP suite including the POSIX launcher test', async () => {
  const workflow = await readFile('.github/workflows/ci.yml', 'utf8');
  assert.match(
    workflow,
    /lint:\s+[\s\S]*?runs-on: ubuntu-latest[\s\S]*?node --test tools\/docket-chats\/tests\/\*\.test\.mjs/,
  );
});
test('launchers pass configured Docket URL and host key to the runner', async () => {
  for (const file of ['launch.ps1', 'launch.sh']) {
    const source = await readFile(join(root, file), 'utf8');
    assert.match(source, /DOCKET_SYNC_HOST_KEY_FILE/);
    assert.match(source, /DOCKET_CHATS_URL/);
    assert.match(source, /docket-chats\.mjs/);
  }
});

test('Windows manager installs and removes a headless scheduled task and README covers custom ACP agents', async () => {
  const manage = await readFile(join(root, 'manage.ps1'), 'utf8');
  assert.match(manage, /Register-ScheduledTask/);
  assert.match(manage, /Unregister-ScheduledTask/);
  assert.match(manage, /WindowStyle Hidden/);
  const readme = await readFile(join(root, 'README.md'), 'utf8');
  assert.match(readme, /Claude Code 2\.1\.328/);
  assert.match(readme, /ACP agent/i);
  assert.match(readme, /host key/i);
});

test('Windows manager copies the complete installed runtime into an isolated folder', async (t) => {
  if (process.platform !== 'win32')
    return t.skip('PowerShell Scheduled Task installer is Windows only');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-manage-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const script = resolve(root, 'manage.ps1').replaceAll("'", "''");
  const path = temp.replaceAll("'", "''");
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `. '${script}'; $env:LOCALAPPDATA='${path}'; Copy-Known (Get-Paths)`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  for (const file of [
    'app/docket-chats.mjs',
    'app/lib/agent-checks.mjs',
    'app/lib/node-requirement.mjs',
    'app/lib/fallback.mjs',
    'app/lib/permissions.mjs',
    'app/lib/workers/state.mjs',
    'app/vendor/acp-sdk.mjs',
  ])
    assert.ok((await stat(join(temp, 'docket-chats', file))).isFile(), file);
  await import(
    pathToFileURL(join(temp, 'docket-chats', 'app', 'lib', 'workers', 'dispatch-loop.mjs')).href
  );
});

test('Windows manager lists every worker module needed by the installed runner', async () => {
  const manage = await readFile(join(root, 'manage.ps1'), 'utf8');
  const workerFiles = manage.match(/\$script:WorkerFiles = @\(([^)]*)\)/)?.[1] || '';
  assert.match(workerFiles, /'state\.mjs'/);
});

test('Windows manager registers, re-registers and removes with a fake task scheduler', async (t) => {
  if (process.platform !== 'win32')
    return t.skip('PowerShell Scheduled Task installer is Windows only');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-lifecycle-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-File',
      resolve(root, 'tests/manage-lifecycle.ps1'),
      '-TempRoot',
      temp,
      '-Source',
      resolve(root, 'manage.ps1'),
      '-Node',
      process.execPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /PROVEN: install, repeat install, remove/);
});

test('PowerShell launcher passes URL and host key path to its child', async (t) => {
  if (process.platform !== 'win32') return t.skip('PowerShell launcher is Windows only');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-launch-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const capture = join(temp, 'capture.txt');
  const fakeNode = join(temp, 'fake-node.cmd');
  await writeFile(
    fakeNode,
    `@echo off\r\n>"${capture}" echo %DOCKET_CHATS_URL%\r\n>>"${capture}" echo %DOCKET_SYNC_HOST_KEY_FILE%\r\n>>"${capture}" echo %*\r\n`,
  );
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-File',
      resolve(root, 'launch.ps1'),
      '-Node',
      fakeNode,
      '-Config',
      join(temp, 'config.json'),
      '-DocketUrl',
      'http://127.0.0.1:7421',
      '-HostKeyFile',
      join(temp, 'host-capability'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  const lines = (await readFile(capture, 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines[0], 'http://127.0.0.1:7421');
  assert.equal(lines[1], join(temp, 'host-capability'));
  assert.match(lines[2], /docket-chats\.mjs/);
});

test('POSIX launcher passes URL and host key path to its child', async (t) => {
  if (process.platform === 'win32')
    return t.skip('POSIX path semantics are tested on macOS and Linux');
  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-sh-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const capture = join(temp, 'capture.txt');
  const fakeNode = join(temp, 'node');
  await writeFile(
    fakeNode,
    `#!/bin/sh\nprintf '%s\\n%s\\n%s\\n' "$DOCKET_CHATS_URL" "$DOCKET_SYNC_HOST_KEY_FILE" "$*" > '${capture.replaceAll("'", "'\\''")}'\n`,
  );
  await chmod(fakeNode, 0o755);
  const result = spawnSync(
    'bash',
    [
      resolve(root, 'launch.sh'),
      join(temp, 'config.json'),
      'http://127.0.0.1:7421',
      join(temp, 'host-capability'),
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${temp}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
      },
    },
  );
  if (result.error?.code === 'ENOENT') return t.skip('bash is unavailable');
  assert.equal(result.status, 0, result.stderr);
  const lines = (await readFile(capture, 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines[0], 'http://127.0.0.1:7421');
  assert.equal(lines[1], join(temp, 'host-capability'));
  assert.match(lines[2], /config\.json/);
});
