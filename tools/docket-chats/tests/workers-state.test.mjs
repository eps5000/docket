// DKT-792: the runner saves workers/state.json even while another program (a virus scanner, the
// indexer, a backup) briefly holds it, which Windows answers with EPERM, EACCES or EBUSY.
// The rename and the platform are injected through `fs` and `process.platform`, so the retry runs
// in Linux CI too. Made-up IDs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createWorkerState } from '../lib/workers/state.mjs';

const realPlatform = process.platform;

function home(t) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The platform the retry sees, for this test only. */
function platform(t, name) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...real, value: name });
  t.after(() => Object.defineProperty(process, 'platform', real));
}

/** renameSync throws `refuse(call)`'s code while it gives one, then renames. Returns the call count. */
function refuseRename(t, refuse) {
  const real = fs.renameSync;
  let calls = 0;
  const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
    calls += 1;
    const code = refuse(calls);
    if (code) {
      const error = new Error(`${code}: operation not permitted, rename '${from}' -> '${to}'`);
      error.code = code;
      throw error;
    }
    return real(from, to);
  });
  // state.mjs imports renameSync by name: this makes that binding see the mock.
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
  return () => calls;
}

const folder = (dir) => join(dir, 'workers');
const savedIds = (dir) =>
  JSON.parse(readFileSync(join(folder(dir), 'state.json'), 'utf8')).claims.map((claim) => claim.id);
const temporaries = (dir) => readdirSync(folder(dir)).filter((name) => name.endsWith('.tmp'));

test('the save succeeds when Windows refuses the rename with EPERM a few times', (t) => {
  platform(t, 'win32');
  const dir = home(t);
  const state = createWorkerState(dir, 'runner-made-up');
  const calls = refuseRename(t, (call) => (call <= 3 ? 'EPERM' : null));
  state.put({ id: 'dp_first', status: 'claiming' });
  assert.equal(calls(), 4);
  assert.deepEqual(savedIds(dir), ['dp_first']);
  assert.deepEqual(temporaries(dir), []);
});

for (const code of ['EACCES', 'EBUSY']) {
  test(`a held file's ${code} is tried again too`, (t) => {
    platform(t, 'win32');
    const dir = home(t);
    const state = createWorkerState(dir, 'runner-made-up');
    const calls = refuseRename(t, (call) => (call === 1 ? code : null));
    state.put({ id: 'dp_first' });
    assert.equal(calls(), 2);
    assert.deepEqual(savedIds(dir), ['dp_first']);
  });
}

test('a file held past the bound fails the save after about 2 seconds; the next save writes everything', async (t) => {
  const { HELD_WAIT_MS } = await import('../lib/workers/held-rename.mjs');
  platform(t, 'win32');
  const dir = home(t);
  const state = createWorkerState(dir, 'runner-made-up');
  state.put({ id: 'dp_first' });
  let held = true;
  const started = performance.now();
  // A synchronous retry can't be timed out from outside: 5 seconds past the bound, the injected
  // rename answers EXDEV, which ends a retry that lost its bound with the wrong error.
  const lost = () => performance.now() - started > HELD_WAIT_MS + 5_000;
  refuseRename(t, () => (held ? (lost() ? 'EXDEV' : 'EPERM') : null));
  assert.throws(() => state.put({ id: 'dp_second' }), { code: 'EPERM' });
  const waited = performance.now() - started;
  assert.ok(waited >= HELD_WAIT_MS - 50 && waited < HELD_WAIT_MS + 1500, `waited ${waited} ms`);
  assert.ok(HELD_WAIT_MS >= 1000 && HELD_WAIT_MS <= 3000, `bound ${HELD_WAIT_MS} ms`);
  // The caller has the error; the file still holds the last good save and no temporary file stays.
  assert.deepEqual(savedIds(dir), ['dp_first']);
  assert.deepEqual(temporaries(dir), []);
  // Memory kept dp_second, so the next save writes the full state.
  held = false;
  state.put({ id: 'dp_third' });
  assert.deepEqual(savedIds(dir), ['dp_first', 'dp_second', 'dp_third']);
});

test('only a held file is tried again, and only on Windows', (t) => {
  const dir = home(t);
  const state = createWorkerState(dir, 'runner-made-up');
  platform(t, 'win32');
  let calls = refuseRename(t, () => 'EXDEV');
  assert.throws(() => state.put({ id: 'dp_first' }), { code: 'EXDEV' });
  assert.equal(calls(), 1);
  assert.deepEqual(temporaries(dir), []);
  fs.renameSync.mock.restore();
  platform(t, 'linux');
  calls = refuseRename(t, () => 'EPERM');
  assert.throws(() => state.put({ id: 'dp_second' }), { code: 'EPERM' });
  assert.equal(calls(), 1);
});

test(
  'on Windows the save succeeds while another program holds state.json open',
  { skip: realPlatform !== 'win32' && 'Windows only: Linux allows the rename' },
  async (t) => {
    const dir = home(t);
    const state = createWorkerState(dir, 'runner-made-up');
    const file = join(folder(dir), 'state.json');
    // Another process, as a scanner would be: it opens the file, says so, and closes it 300 ms later.
    const holder = spawn(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs');
         const fd = fs.openSync(process.argv[1], 'r');
         process.stdout.write('held\\n');
         setTimeout(() => fs.closeSync(fd), 300);`,
        file,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    t.after(() => holder.kill());
    await new Promise((done, reject) => {
      holder.stdout.on('data', (chunk) => String(chunk).includes('held') && done());
      holder.once('exit', () => reject(new Error('the holder ended before it held the file')));
    });
    state.put({ id: 'dp_first' });
    assert.deepEqual(savedIds(dir), ['dp_first']);
    assert.deepEqual(temporaries(dir), []);
  },
);
