import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBoxSweep, dispatchOfBox } from '../lib/workers/box-sweep.mjs';
import { boxName, readBoxName } from '../lib/workers/boxes.mjs';

// DKT-750: production and docket-dev, restored from production's backup, share one provider
// account. Each runner's sweep acts only on boxes of its own Docket instance. Fake provider only:
// no test here uses a real box or a cloud account.
const PRODUCTION = 'aaaaaaaa';
const DEV = 'bbbbbbbb';
const ENDED = 'dp_01KCV2X9P4T7GQ0M5N8R3S6W1Y';
const RUNNING = 'dp_01KCV2XA00000000000000000Z';
const fakeCloud = resolve(import.meta.dirname, 'fake-cloud.mjs');

/** One provider whose boxes are files; `calls` lists every command it got. */
function cloud(t) {
  const dir = mkdtempSync(join(tmpdir(), 'docket-instance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(dir, 'boxes'));
  const fake = [process.execPath, fakeCloud, dir];
  const config = { provider: 'namespace', list: [...fake, 'list'] };
  for (const kind of ['create', 'reach', 'delete']) config[kind] = [...fake, kind, '{name}'];
  return {
    config,
    add: (name) => writeFileSync(join(dir, 'boxes', name), ''),
    boxes: () => readdirSync(join(dir, 'boxes')).sort(),
    calls: () =>
      existsSync(join(dir, 'calls'))
        ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').filter(Boolean)
        : [],
  };
}

/** Production's database, and docket-dev made from a copy of it with an instance of its own. */
const database = {
  dispatches: {
    [ENDED]: { state: 'ended', runner_id: 'production-runner', project_key: 'DKT' },
    [RUNNING]: { state: 'working', runner_id: 'production-runner', project_key: 'DKT' },
  },
};

/** A Docket that answers the sweep's two reads from its own database, as the server does. */
function docket(instance, data, provider) {
  const asked = [];
  return {
    asked,
    request: async (path, body) => {
      asked.push({ path, body });
      if (path === '/agent/boxes/machines')
        return {
          ...(instance && { instance }),
          machines: [{ id: 'wm_box', provider: 'namespace', config: provider.config }],
        };
      if (path === '/agent/boxes/lookup')
        return {
          boxes: body.names.map((name) => {
            const row = data.dispatches[dispatchOfBox(name, instance)];
            return {
              name,
              known: !!row,
              ended: row?.state === 'ended',
              mine: row?.runner_id === body.runner_id,
              claimed_by_other: !!row?.runner_id && row.runner_id !== body.runner_id,
              providers: row ? ['namespace'] : [],
              registered: [],
              ...(row && { project_key: row.project_key }),
            };
          }),
        };
      throw Object.assign(new Error(`not expected: ${path}`), { status: 404 });
    },
  };
}

function runner(at, runnerId) {
  let map = {};
  const logs = [];
  const sweep = createBoxSweep({
    request: at.request,
    adapter: {
      checkWork: () => {
        throw new Error('The sweep woke a box');
      },
    },
    state: { runnerId, sweep: () => map, setSweep: (next) => (map = next) },
    clock: { now: () => Date.now() },
    log: (line) => logs.push(line),
    mask: (text) => text,
    records: () => [],
    readRecord: () => {
      throw new Error('no record');
    },
  });
  return { sweep, logs };
}

test("a box name carries its Docket's instance and stays within the provider's 63 characters", () => {
  assert.equal(boxName(ENDED, PRODUCTION), 'docket-aaaaaaaa-01kcv2x9p4t7gq0m5n8r3s6w1y');
  assert.equal(boxName(`dp_${'Z'.repeat(26)}`, PRODUCTION).length, 42);
  assert.equal(boxName(`dp_${'A'.repeat(47)}`, PRODUCTION).length, 63);
  assert.throws(() => boxName(`dp_${'A'.repeat(48)}`, PRODUCTION));
  assert.throws(() => boxName(ENDED, 'not-one'));
  assert.equal(dispatchOfBox(boxName(ENDED, PRODUCTION), PRODUCTION), ENDED);
  assert.equal(dispatchOfBox(boxName(ENDED, PRODUCTION), DEV), null);
  assert.deepEqual(readBoxName(boxName(ENDED, DEV)), { instance: DEV, dispatchId: ENDED });
  assert.deepEqual(readBoxName('docket-dp--box'), { older: true });
  assert.equal(readBoxName('somebody-else'), null);
});

test("docket-dev's sweep never looks up, checks, wakes or deletes production's boxes, and logs each once", async (t) => {
  const provider = cloud(t);
  const theirs = [boxName(ENDED, PRODUCTION), boxName(RUNNING, PRODUCTION)];
  for (const name of [...theirs, 'docket-dp--old', 'somebody-else']) provider.add(name);
  const before = provider.boxes();
  const dev = docket(DEV, structuredClone(database), provider);
  const { sweep, logs } = runner(dev, 'dev-runner');
  await sweep.run();
  await sweep.run();
  assert.deepEqual(provider.calls(), ['list', 'list'], 'only listed, never touched');
  assert.deepEqual(provider.boxes(), before);
  assert.deepEqual(
    dev.asked.map((one) => one.path),
    ['/agent/boxes/machines', '/agent/boxes/machines'],
    'never looked up',
  );
  assert.deepEqual(logs.sort(), [
    `Box ${theirs[0]} at namespace: another Docket's box (instance ${PRODUCTION}); the runner never touches it`,
    `Box ${theirs[1]} at namespace: another Docket's box (instance ${PRODUCTION}); the runner never touches it`,
    'Box docket-dp--old at namespace: named before Docket instances (DKT-750); the runner never touches it',
  ]);
  assert.ok(!logs.some((line) => line.includes('Not started by Docket')));
});

test("production's sweep looks up its own boxes only, from the same database", async (t) => {
  const provider = cloud(t);
  const ours = [boxName(ENDED, PRODUCTION), boxName(RUNNING, PRODUCTION)];
  const devs = boxName(ENDED, DEV);
  for (const name of [...ours, devs, 'docket-dp--old']) provider.add(name);
  const production = docket(PRODUCTION, structuredClone(database), provider);
  const { sweep, logs } = runner(production, 'production-runner');
  await sweep.run();
  const looked = production.asked.filter((one) => one.path === '/agent/boxes/lookup');
  assert.deepEqual(looked.flatMap((one) => one.body.names).sort(), [...ours].sort());
  assert.deepEqual(provider.calls(), ['list']);
  assert.ok(
    logs.includes(
      `Box ${devs} at namespace: another Docket's box (instance ${DEV}); the runner never touches it`,
    ),
  );
});

test('the sweep does nothing for a Docket that names no instance (an older Docket)', async (t) => {
  const provider = cloud(t);
  provider.add(boxName(ENDED, PRODUCTION));
  provider.add('docket-dp--old');
  const older = docket(null, structuredClone(database), provider);
  const { sweep, logs } = runner(older, 'production-runner');
  await sweep.run();
  assert.deepEqual(provider.calls(), [], 'not even listed');
  assert.deepEqual(
    older.asked.map((one) => one.path),
    ['/agent/boxes/machines'],
  );
  assert.deepEqual(logs, []);
});
