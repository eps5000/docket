import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = 'tools/docket-chats';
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
