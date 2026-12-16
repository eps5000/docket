import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOfBox } from '../lib/workers/box-sweep.mjs';
import { boxName } from '../lib/workers/boxes.mjs';

// DKT-527. No test here uses a real box or a cloud account; Git runs on local folders only.
const require = createRequire(import.meta.url);
const box = require('../lib/workers/remote-agent.cjs');

const execGit = async (cwd, args) => {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch (error) {
    throw Object.assign(new Error('git failed'), { gitStderr: String(error.stderr || '') });
  }
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

/** A box's private folder after a launch: its clone, box.json and the run credential's copy. */
function boxFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-sweep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '--bare', '-q', '-b', 'main', origin);
  const cwd = join(dir, 'clone');
  git(dir, 'clone', '-q', origin, cwd);
  for (const [key, value] of [
    ['user.email', 'worker@example.invalid'],
    ['user.name', 'Worker'],
    ['commit.gpgsign', 'false'],
  ])
    git(cwd, 'config', key, value);
  writeFileSync(join(cwd, 'a.txt'), 'one\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'one');
  git(cwd, 'push', '-q', 'origin', 'HEAD:main');
  const folder = join(dir, 'private');
  mkdirSync(join(folder, 'resume', 'bucket'), { recursive: true });
  const url = git(cwd, 'config', '--get', 'remote.origin.url').trim();
  writeFileSync(join(folder, 'box.json'), JSON.stringify({ generation: 1, cwd, origin: url }));
  writeFileSync(join(folder, 'run-copy.json'), JSON.stringify({ launch_id: 'launch_1' }));
  writeFileSync(join(folder, 'resume', 'bucket', 'run_1.json'), '{}');
  return { folder, cwd };
}

test('the read-only work check leaves the run credential where it is and still says what it finds', async (t) => {
  const { folder, cwd } = boxFolder(t);
  const asked = { folder, launchId: 'launch_1', gitTimeoutMs: 20_000, readOnly: true };
  assert.deepEqual(await box.workState(asked, execGit), { clean: true });
  assert.ok(existsSync(join(folder, 'run-copy.json')), 'the copy stays');
  assert.ok(existsSync(join(folder, 'resume', 'bucket', 'run_1.json')), 'the credential stays');
  writeFileSync(join(cwd, 'b.txt'), 'two\n');
  assert.deepEqual(await box.workState(asked, execGit), { clean: false, reason: 'uncommitted' });
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'two');
  assert.deepEqual(await box.workState(asked, execGit), { clean: false, reason: 'not_on_origin' });
  // The check at the end of a launch still takes the copy away (DKT-681).
  await box.workState({ ...asked, readOnly: false }, execGit);
  assert.equal(existsSync(join(folder, 'run-copy.json')), false);
});

test('a clone-local insteadOf that sends the fetch elsewhere keeps the box (DKT-775 N1)', async (t) => {
  const { folder, cwd } = boxFolder(t);
  const asked = { folder, launchId: 'launch_1', gitTimeoutMs: 20_000, readOnly: true };
  const origin = git(cwd, 'config', '--get', 'remote.origin.url').trim();
  const side = join(folder, '..', 'side.git');
  git(join(folder, '..'), 'clone', '-q', '--bare', origin, side);
  writeFileSync(join(cwd, 'b.txt'), 'two\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'only on the side');
  git(cwd, 'push', '-q', side, 'HEAD:main');
  git(cwd, 'config', '--local', `url.${side}.insteadOf`, origin);
  assert.deepEqual(await box.workState(asked, execGit), { clean: false, reason: 'origin_changed' });
  git(cwd, 'config', '--local', '--unset', `url.${side}.insteadOf`);
  // Fetch takes the first of several origin URLs.
  git(cwd, 'config', 'remote.origin.url', side);
  git(cwd, 'config', '--add', 'remote.origin.url', origin);
  assert.deepEqual(await box.workState(asked, execGit), { clean: false, reason: 'origin_changed' });
  git(cwd, 'config', '--replace-all', 'remote.origin.url', origin);
  assert.deepEqual(await box.workState(asked, execGit), { clean: false, reason: 'not_on_origin' });
});

test('a box name gives back its dispatch, and nothing else is read as one', () => {
  // DKT-750: only for its own Docket instance.
  for (const id of ['dp_box', 'dp_01K9AbC_d', 'dp_A_B', 'dp_x9']) {
    assert.equal(dispatchOfBox(boxName(id, 'aaaaaaaa'), 'aaaaaaaa'), id);
    assert.equal(dispatchOfBox(boxName(id, 'aaaaaaaa'), 'bbbbbbbb'), null);
  }
  for (const name of [
    'docket-',
    'somebody-else',
    'docket-dp-box',
    'docket-dp--box',
    'docket-aaaaaaaa-',
    'docket-aaaaaaaa--1',
    'docket-aaaaaaaa-A',
  ])
    assert.equal(dispatchOfBox(name, 'aaaaaaaa'), null);
});
