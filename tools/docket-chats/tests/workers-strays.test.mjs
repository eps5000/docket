import assert from 'node:assert/strict';
import test from 'node:test';
import { createBoxSweep } from '../lib/workers/box-sweep.mjs';
import { boxName } from '../lib/workers/boxes.mjs';

test('only complete listings report counts, without sending personal names or touching strays', async () => {
  const instance = 'aaaaaaaa';
  const unknown = boxName('dp_ABC', instance);
  const foreign = boxName('dp_DEF', 'bbbbbbbb');
  const reports = [],
    lookups = [],
    logs = [];
  let listing = null;
  let partial = false;
  let saved = {};
  const sweep = createBoxSweep({
    request: async (path, body) => {
      if (path === '/agent/boxes/machines') {
        const fail = [process.execPath, '-e', 'process.exit(1)', '{name}'];
        const config = {
          provider: 'namespace',
          list: [
            process.execPath,
            '-e',
            'console.log(' + JSON.stringify(JSON.stringify(listing)) + ')',
          ],
          reach: fail,
          create: fail,
          delete: fail,
        };
        return {
          instance,
          report_strays: true,
          machines: [{ id: 'wm_box', provider: 'namespace', config }],
        };
      }
      if (path === '/agent/boxes/lookup') {
        lookups.push(body.names);
        return { boxes: partial ? [] : [{ name: unknown, known: false }] };
      }
      if (path === '/agent/boxes/strays') {
        reports.push(body);
        return { ok: true };
      }
      throw Error(path);
    },
    adapter: {},
    state: {
      runnerId: 'runner',
      sweep: () => saved,
      setSweep: (value) => {
        saved = value;
      },
    },
    records: () => [],
    clock: { now: () => Date.now() },
    mask: (text) => text,
    log: (line) => logs.push(line),
  });
  await sweep.run();
  assert.deepEqual(reports, []);
  listing = [unknown, foreign, 'docket-dp--old', 'personal', 'personal'];
  await sweep.run();
  assert.deepEqual(lookups, [[unknown]]);
  assert.deepEqual(reports, [{ machine_id: 'wm_box', provider: 'namespace', count: 2 }]);
  partial = true;
  await sweep.run();
  listing = null;
  await sweep.run();
  assert.equal(reports.length, 1);
  listing = [];
  await sweep.run();
  assert.deepEqual(reports.at(-1), { machine_id: 'wm_box', provider: 'namespace', count: 0 });
  assert.equal(reports.length, 2);
  assert.ok(!logs.some((line) => /Box (delete|reach)|sweep failed/.test(line)));
});
