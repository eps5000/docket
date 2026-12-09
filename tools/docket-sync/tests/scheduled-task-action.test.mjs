import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const tools = fileURLToPath(new URL('../..', import.meta.url));

for (const [name, path] of [
  ['Sync', 'docket-sync/manage.ps1'],
  ['Relay', 'docket-relay/manage.ps1'],
  ['Updater', 'docket-deploy/manage.ps1'],
]) {
  test(`${name} registers the shared generated task action`, () => {
    const source = readFileSync(join(tools, path), 'utf8');
    assert.match(source, /windows-task-action\.mjs/);
    assert.match(source, /New-ScheduledTaskAction\s+-Execute\s+\$taskSpec\.execute\s+-Argument\s+\$taskSpec\.arguments/);
  });
}
