import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { allowsPermission, readOnlyMode } from '../lib/permissions.mjs';

const cwd = resolve('tools/docket-chats');
const toolCall = (kind, path) => ({ toolCall: { kind, locations: path ? [{ path }] : [] } });

test('full access permits worktree requests but rejects named paths outside it', () => {
  assert.equal(allowsPermission('full', toolCall('edit', resolve(cwd, 'README.md')), cwd), true);
  assert.equal(allowsPermission('full', toolCall('execute', resolve(cwd, 'lib')), cwd), true);
  assert.equal(
    allowsPermission('full', toolCall('edit', resolve(cwd, '..', 'elsewhere')), cwd),
    false,
  );
  assert.equal(allowsPermission('full', toolCall('other', resolve(cwd, 'README.md')), cwd), false);
  assert.equal(allowsPermission('full', toolCall('execute'), cwd), false);
  assert.equal(
    allowsPermission(
      'full',
      toolCall('edit', `${cwd}${sep}..${sep}docket-chats${sep}README.md`),
      cwd,
    ),
    false,
  );
});

test('read access refuses edits and commands and selects an offered read-only mode', () => {
  assert.equal(allowsPermission('read', toolCall('read', resolve(cwd, 'README.md')), cwd), true);
  for (const kind of ['edit', 'delete', 'move', 'execute', 'other'])
    assert.equal(allowsPermission('read', toolCall(kind, resolve(cwd, 'README.md')), cwd), false);
  assert.equal(
    readOnlyMode({
      availableModes: [
        { id: 'agent', name: 'Agent' },
        { id: 'read-only', name: 'Read Only' },
      ],
    }),
    'read-only',
  );
});

test('full access refuses a path escaping through a worktree symlink', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-permission-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  try {
    await symlink(
      tmpdir(),
      join(root, 'escape'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('symlink creation unavailable');
    throw error;
  }
  assert.equal(
    allowsPermission('full', toolCall('edit', join(root, 'escape', 'outside.txt')), root),
    false,
  );
});

test('full access refuses an in-tree directory link or Windows junction', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-permission-inside-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'actual'));
  await writeFile(join(root, 'actual', 'file.txt'), 'safe');
  const alias = join(root, 'alias');
  try {
    await symlink(join(root, 'actual'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('link creation unavailable');
    throw error;
  }
  assert.equal(allowsPermission('full', toolCall('edit', join(alias, 'file.txt')), root), false);
});

test('full access refuses an in-tree file symlink', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'docket-permission-file-link-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'actual.txt'), 'safe');
  const alias = join(root, 'alias.txt');
  try {
    await symlink(join(root, 'actual.txt'), alias, 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('file symlink creation unavailable');
    throw error;
  }
  assert.equal(allowsPermission('full', toolCall('edit', alias), root), false);
});
