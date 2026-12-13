import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('Install starts and confirms the owned chat runner task', async (t) => {
  const powershell = ['powershell', 'pwsh'].find((command) => {
    const probe = spawnSync(
      command,
      ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'],
      {
        encoding: 'utf8',
      },
    );
    return !probe.error || probe.error.code !== 'ENOENT';
  });
  if (!powershell) return t.skip('PowerShell is absent');

  const temp = await mkdtemp(join(tmpdir(), 'docket-chats-install-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const result = spawnSync(
    powershell,
    [
      '-NoProfile',
      '-File',
      resolve('tools/docket-chats/tests/manage-install.ps1'),
      '-TempRoot',
      temp,
      '-Source',
      resolve('tools/docket-chats/manage.ps1'),
      '-Node',
      process.execPath,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /PROVEN: install, reinstall, ownership and start failure/);
});
