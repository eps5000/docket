import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { allowsPermission, readOnlyMode } from '../lib/permissions.mjs';

const cwd = resolve('tools/docket-chats');
const toolCall = (kind, path) => ({ toolCall: { kind, locations: path ? [{ path }] : [] } });

test('full access permits worktree requests but rejects named paths outside it', () => {
  assert.equal(allowsPermission('full', toolCall('edit', resolve(cwd, 'README.md')), cwd), true);
  assert.equal(allowsPermission('full', toolCall('execute', resolve(cwd, 'lib')), cwd), true);
  assert.equal(allowsPermission('full', toolCall('edit', resolve(cwd, '..', 'elsewhere')), cwd), false);
});

test('read access refuses edits and commands and selects an offered read-only mode', () => {
  assert.equal(allowsPermission('read', toolCall('read', resolve(cwd, 'README.md')), cwd), true);
  for (const kind of ['edit', 'delete', 'move', 'execute', 'other'])
    assert.equal(allowsPermission('read', toolCall(kind, resolve(cwd, 'README.md')), cwd), false);
  assert.equal(readOnlyMode({ availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'read-only', name: 'Read Only' }] }), 'read-only');
});
