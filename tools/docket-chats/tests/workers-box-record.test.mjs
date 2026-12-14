import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, open, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideBox, newBoxRecord } from '../lib/workers/box-state.mjs';
import { boxRecordPath, openBoxStore, readBoxRecord } from '../lib/workers/box-record.mjs';

const NOW = Date.parse('2026-12-14T08:00:00Z');
const within = (promise) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), 2000);
    }),
  ]).finally(() => clearTimeout(timer));
};
const until = (predicate) =>
  within(
    new Promise((done) => {
      const check = () => (predicate() ? done() : setImmediate(check));
      check();
    }),
  );
const identity = (name, claimAttempt = 7) => ({
  dispatchId: `dp_${name}`,
  claimAttempt,
  provider: 'namespace',
  boxName: `box-${name}`,
});

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'docket-box-record-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('the whole decision is durable before send, including a wake and a given-up create', async (t) => {
  const dir = await folder(t);
  const id = identity('order');
  const sent = [];
  const store = await openBoxStore(dir, {
    send: async (_, action) => {
      const saved = await readBoxRecord(dir, id.dispatchId);
      assert.equal(saved.step?.key, action.key);
      assert.deepEqual(saved.givenUpCreates, [id.boxName]);
      sent.push(action.kind);
    },
  });
  t.after(() =>
    store.close().catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
  );
  await store.start(NOW);
  await store.begin({ ...id, givenUpCreates: [id.boxName] });
  const claim = await store.advance(id.dispatchId, { type: 'tick' }, NOW);
  assert.equal(claim.action.kind, 'claim');
  await until(() => sent.length === 1);
  assert.deepEqual(sent, ['claim']);
  const wake = await store.advance(
    id.dispatchId,
    { type: 'want', want: 'run', by: 'docket', reason: 'Wake' },
    NOW + 1,
  );
  assert.equal((await readBoxRecord(dir, id.dispatchId)).want, 'run');
  assert.equal(wake.record.want, 'run');
});

test('a real create step is a valid saved record before its provider call', async (t) => {
  const dir = await folder(t);
  const id = identity('create_step');
  const store = await openBoxStore(dir, { send: async () => {} });
  t.after(() => store.close());
  await store.start(NOW);
  await store.begin(id);
  const claim = await store.advance(id.dispatchId, { type: 'tick' }, NOW);
  const list = await store.advance(
    id.dispatchId,
    { type: 'answer', key: claim.action.key, result: 'done' },
    NOW + 1,
  );
  assert.equal(list.action.kind, 'list');
  const create = await store.advance(
    id.dispatchId,
    { type: 'answer', key: list.action.key, result: 'done', present: false },
    NOW + 2,
  );
  assert.equal(create.action.kind, 'create');
  const saved = await readBoxRecord(dir, id.dispatchId);
  assert.equal(saved.create, 'sent');
  assert.equal(saved.step.key, create.action.key);
});

test('a process crash at write, flush, and rename preserves a whole old or new record', async (t) => {
  for (const stage of ['write', 'flush', 'rename']) {
    const dir = await folder(t);
    const id = identity(`crash_${stage}`);
    const store = await openBoxStore(dir, { send: async () => {} });
    await store.start(NOW);
    await store.begin(id);
    await store.close();
    const marker = join(dir, 'sent');
    const code = `
      import { openBoxStore } from ${JSON.stringify(new URL('../lib/workers/box-record.mjs', import.meta.url).href)};
      import { writeFile } from 'node:fs/promises';
      const store = await openBoxStore(process.argv[1], {
        send: async () => writeFile(process.argv[3], 'sent'),
        onStage: (at) => { if (at === process.argv[2]) process.exit(23); },
      });
      await store.start(${NOW});
    `;
    const child = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      code,
      dir,
      stage,
      marker,
    ]);
    assert.equal(child.status, 23, `${stage}: ${child.stderr}`);
    const saved = await readBoxRecord(dir, id.dispatchId);
    assert.equal(saved.claim, stage === 'rename' ? 'sent' : 'not_sent');
    await assert.rejects(readFile(marker));
    const reopened = await openBoxStore(dir, { send: async () => {} });
    await reopened.start(NOW + 1);
    await reopened.close();
  }
});

test('an unreadable, newer, or wrongly typed file is kept and reported without stopping another box', async (t) => {
  const dir = await folder(t);
  const ids = ['half', 'newer', 'typed', 'good'].map((name) => identity(name));
  const first = await openBoxStore(dir, { send: async () => {} });
  await first.start(NOW);
  for (const id of ids) await first.begin(id);
  await first.close();
  const path = (id) => boxRecordPath(dir, id.dispatchId);
  await writeFile(path(ids[0]), '{"version":1,"record":');
  const newer = JSON.parse(await readFile(path(ids[1]), 'utf8'));
  newer.version = 99;
  await writeFile(path(ids[1]), JSON.stringify(newer));
  const typed = JSON.parse(await readFile(path(ids[2]), 'utf8'));
  typed.record.want = 7;
  await writeFile(path(ids[2]), JSON.stringify(typed));
  const reported = [];
  const sent = [];
  const second = await openBoxStore(dir, {
    reportUnusable: async (problem) => {
      reported.push(problem);
      if (problem.reason === 'newer_version') throw new Error('reporter is offline');
    },
    send: async (id, action) => sent.push([id.boxName, action.kind]),
  });
  t.after(() =>
    second.close().catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
  );
  const problems = await second.start(NOW + 1);
  assert.equal(reported.length, 3);
  assert.equal(problems.length, 3);
  assert.deepEqual(sent, [[ids[3].boxName, 'claim']]);
  for (const id of ids.slice(0, 3)) await assert.rejects(second.begin(id));
  await assert.rejects(second.begin({ ...ids[0], boxName: 'another-name' }));
  assert.equal((await readBoxRecord(dir, ids[3].dispatchId)).claim, 'sent');
});

test('only one process owns the store and rename works with an open Windows reader', async (t) => {
  const dir = await folder(t);
  const id = identity('reader');
  const first = await openBoxStore(dir, { send: async () => {} });
  t.after(() =>
    first.close().catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
  );
  await first.start(NOW);
  await first.begin(id);
  await assert.rejects(openBoxStore(dir, { send: async () => {} }), /writer|lock/i);
  const contender = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import { openBoxStore } from ${JSON.stringify(new URL('../lib/workers/box-record.mjs', import.meta.url).href)};
     try { await openBoxStore(process.argv[1], { send: async () => {} }); process.exit(8); }
     catch (error) { process.exit(error.code === 'writer_locked' ? 0 : 9); }`,
    dir,
  ]);
  assert.equal(contender.status, 0, `${contender.stderr}`);
  const reader = await open(boxRecordPath(dir, id.dispatchId), 'r');
  const released = new Promise((done) => setTimeout(() => done(reader.close()), 50));
  try {
    await first.advance(id.dispatchId, { type: 'tick' }, NOW);
    assert.equal((await readBoxRecord(dir, id.dispatchId)).claim, 'sent');
  } finally {
    await released;
  }
  await first.close();
  const second = await openBoxStore(dir, { send: async () => {} });
  await second.close();
});

test('a slow send does not hold either box or the next event', async (t) => {
  const dir = await folder(t);
  const a = identity('slow_a');
  const b = identity('slow_b');
  let release;
  const held = new Promise((done) => {
    release = done;
  });
  const sent = [];
  const store = await openBoxStore(dir, {
    send: async (box, action) => {
      sent.push([box.dispatchId, action.kind]);
      if (box.dispatchId === a.dispatchId) return held;
    },
  });
  await store.start(NOW);
  await store.begin(a);
  await store.begin(b);
  await within(store.advance(a.dispatchId, { type: 'tick' }, NOW));
  await within(
    store.advance(
      a.dispatchId,
      { type: 'want', want: 'end', by: 'ticket', reason: 'Canceled' },
      NOW + 1,
    ),
  );
  await within(store.advance(b.dispatchId, { type: 'tick' }, NOW + 2));
  assert.equal((await readBoxRecord(dir, a.dispatchId)).want, 'end');
  assert.equal((await readBoxRecord(dir, b.dispatchId)).claim, 'sent');
  assert.deepEqual(sent, [
    [a.dispatchId, 'claim'],
    [b.dispatchId, 'claim'],
  ]);
  release();
  await store.close();
});

test('a send can feed its own answer back through advance', async (t) => {
  const dir = await folder(t);
  const id = identity('feedback');
  let answered;
  const answerReady = new Promise((done) => {
    answered = done;
  });
  let store;
  store = await openBoxStore(dir, {
    send: async (_, action) => {
      if (action.kind !== 'claim') return;
      await store.advance(
        id.dispatchId,
        { type: 'answer', key: action.key, result: 'done' },
        NOW + 1,
      );
      answered();
    },
  });
  await store.start(NOW);
  await store.begin(id);
  await within(store.advance(id.dispatchId, { type: 'tick' }, NOW));
  await within(answerReady);
  assert.equal((await readBoxRecord(dir, id.dispatchId)).claim, 'accepted');
  await store.close();
});

test('a rejected send is reported and leaves both boxes usable', async (t) => {
  const dir = await folder(t);
  const a = identity('reject_a');
  const b = identity('reject_b');
  const failures = [];
  const store = await openBoxStore(dir, {
    send: async (box) => {
      if (box.dispatchId === a.dispatchId) throw new Error('offline');
    },
    reportSendFailure: async (problem) => failures.push(problem),
  });
  await store.start(NOW);
  await store.begin(a);
  await store.begin(b);
  const first = await within(store.advance(a.dispatchId, { type: 'tick' }, NOW));
  await within(store.advance(b.dispatchId, { type: 'tick' }, NOW + 1));
  await within(
    store.advance(
      a.dispatchId,
      { type: 'want', want: 'end', by: 'ticket', reason: 'Canceled' },
      NOW + 2,
    ),
  );
  await new Promise((done) => setImmediate(done));
  assert.equal(failures.length, 1);
  assert.equal(failures[0].box.dispatchId, a.dispatchId);
  assert.equal(failures[0].key, first.action.key);
  assert.equal((await readBoxRecord(dir, b.dispatchId)).claim, 'sent');
  await store.close();
});

test('an error after rename sends nothing and requires a fresh store before another event', async (t) => {
  const dir = await folder(t);
  const id = identity('rename_error');
  let failAfterRename = false;
  const sent = [];
  const store = await openBoxStore(dir, {
    send: async (_, action) => sent.push(action.kind),
    onStage: (stage) => {
      if (failAfterRename && stage === 'rename') throw new Error('simulated crash');
    },
  });
  await store.start(NOW);
  await store.begin(id);
  failAfterRename = true;
  await assert.rejects(store.advance(id.dispatchId, { type: 'tick' }, NOW), /simulated crash/);
  assert.equal((await readBoxRecord(dir, id.dispatchId)).claim, 'sent');
  assert.deepEqual(sent, []);
  await assert.rejects(
    store.advance(id.dispatchId, { type: 'tick' }, NOW + 1),
    /store_not_started/,
  );
  await store.close();
  const restarted = await openBoxStore(dir, { send: async (_, action) => sent.push(action.kind) });
  await restarted.start(NOW + 2);
  assert.deepEqual(sent, ['claim']);
  await restarted.close();
});

test('a requeue is the only doorway to a higher attempt, and secrets never enter the record', async (t) => {
  const dir = await folder(t);
  const id = identity('handoff');
  const store = await openBoxStore(dir, {
    send: async () => {},
    knownSecrets: ['known-super-secret-value'],
  });
  t.after(() =>
    store.close().catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
  );
  await store.start(NOW);
  await store.begin({ ...id, givenUpCreates: [id.boxName] });
  await assert.rejects(store.begin(identity('handoff', 8)), /requeue/i);
  await store.advance(
    id.dispatchId,
    {
      type: 'want',
      want: 'end',
      by: 'worker',
      reason: 'sk-abcdefghijklmnopqr known-super-secret-value',
    },
    NOW + 1,
  );
  const bytes = await readFile(boxRecordPath(dir, id.dispatchId), 'utf8');
  assert.doesNotMatch(bytes, /sk-abcdefghijklmnopqr|known-super-secret-value/);
  assert.match(bytes, /\[masked secret\]/);
  await assert.rejects(store.begin({ ...identity('bad'), leaseToken: 'secret' }), /secret|field/i);
});

test('accepted requeue permits only a higher attempt carrying every given-up create', async (t) => {
  const dir = await folder(t);
  const id = identity('requeue');
  const key = 'dp_requeue:7:requeue_dispatch:9';
  const record = newBoxRecord({ ...id, givenUpCreates: [id.boxName] });
  Object.assign(record, {
    claim: 'accepted',
    create: 'unclear',
    want: 'end',
    acceptedState: 'starting',
    reserved: false,
    deletedAccepted: true,
    seen: 'absent',
    absentSince: NOW - 31 * 60_000,
    seenAt: NOW,
    step: {
      kind: 'requeue_dispatch',
      key,
      row: '14',
      body: { idempotency_key: key, reason: 'No capacity' },
      sentAt: NOW,
    },
    owed: {
      requeue_dispatch: { key, row: '14', body: { idempotency_key: key, reason: 'No capacity' } },
    },
  });
  await writeFile(
    boxRecordPath(dir, id.dispatchId),
    JSON.stringify({ version: 1, record, settlement: null }),
  );
  const sent = [];
  const store = await openBoxStore(dir, {
    send: async (_, action) => {
      const saved = await readBoxRecord(dir, id.dispatchId);
      assert.deepEqual(saved.givenUpCreates, [id.boxName]);
      assert.equal(saved.step?.key, action.key);
      sent.push(action.kind);
    },
  });
  t.after(() =>
    store.close().catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    }),
  );
  await store.start(NOW + 1);
  await until(() => sent.length === 1);
  assert.deepEqual(sent, ['heartbeat']);
  const heartbeat = store.read(id.dispatchId);
  await store.advance(
    id.dispatchId,
    { type: 'answer', key: heartbeat.step.key, result: 'done' },
    NOW + 2,
  );
  await until(() => sent.length === 2);
  assert.deepEqual(sent, ['heartbeat', 'requeue_dispatch']);
  const sentRecord = store.read(id.dispatchId);
  await store.advance(
    id.dispatchId,
    { type: 'answer', key: sentRecord.step.key, result: 'done' },
    NOW + 3,
  );
  await assert.rejects(
    store.begin({ ...identity('requeue', 8), givenUpCreates: [] }),
    /given_up|identity/i,
  );
  const next = await store.begin({ ...identity('requeue', 8), givenUpCreates: [id.boxName] });
  assert.equal(next.claimAttempt, 8);
  assert.deepEqual((await readBoxRecord(dir, id.dispatchId)).givenUpCreates, [id.boxName]);
  await assert.rejects(
    store.begin({ ...identity('requeue', 9), givenUpCreates: [id.boxName] }),
    /requeue/i,
  );
});

test('legacy lock leftovers cannot shut the store, including an empty lock and a reused pid', async (t) => {
  for (const contents of ['', JSON.stringify({ pid: process.pid, nonce: 'old-boot' })]) {
    const dir = await folder(t);
    await writeFile(join(dir, '.box-writer.lock'), contents);
    await writeFile(join(dir, '.box-writer.lock.reclaim'), 'orphan');
    const store = await within(openBoxStore(dir, { send: async () => {} }));
    await store.start(NOW);
    await store.close();
  }
});

test('writer lock uses the real folder path, including another spelling and a junction', async (t) => {
  const dir = await folder(t);
  const alias = `${dir}-alias`;
  await symlink(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => rm(alias, { force: true }));
  const owner = await openBoxStore(dir, { send: async () => {} });
  t.after(() => owner.close());
  await assert.rejects(openBoxStore(alias, { send: async () => {} }), /writer|lock/i);
  if (process.platform === 'win32') {
    await assert.rejects(openBoxStore(dir.toUpperCase(), { send: async () => {} }), /writer|lock/i);
  }
});

test('a killed real owner releases its lock, and two starters racing after a stale lock yield one winner', async (t) => {
  const dir = await folder(t);
  const module = JSON.stringify(new URL('../lib/workers/box-record.mjs', import.meta.url).href);
  const owner = spawn(process.execPath, [
    '--input-type=module',
    '-e',
    `
    import { openBoxStore } from ${module};
    await openBoxStore(process.argv[1], { send: async () => {} });
    console.log('ready'); setInterval(() => {}, 1000);
  `,
    dir,
  ]);
  await within(
    new Promise((done, reject) => {
      owner.stdout.once('data', done);
      owner.once('error', reject);
    }),
  );
  owner.kill('SIGKILL');
  await new Promise((done) => owner.once('exit', done));
  const reopened = await within(openBoxStore(dir, { send: async () => {} }));
  await reopened.start(NOW);
  await reopened.close();
  await writeFile(join(dir, '.box-writer.lock'), '');
  await writeFile(join(dir, '.box-writer.lock.reclaim'), 'orphan');
  const contender = `
    import { openBoxStore } from ${module};
    try {
      const store = await openBoxStore(process.argv[1], { send: async () => {} });
      console.log('winner'); await new Promise((done) => setTimeout(done, 800)); await store.close();
    } catch { console.log('blocked'); }
  `;
  const run = () =>
    new Promise((done, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', contender, dir]);
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.once('error', reject);
      child.once('exit', () => done(output.trim()));
    });
  const outcomes = await Promise.all([run(), run()]);
  assert.deepEqual(outcomes.sort(), ['blocked', 'winner']);
});

test('a decision fault quarantines only its box and a disk failure releases the lock on close', async (t) => {
  const dir = await folder(t);
  const bad = identity('impossible');
  const good = identity('possible');
  const seed = await openBoxStore(dir, { send: async () => {} });
  await seed.start(NOW);
  await seed.begin(bad);
  await seed.begin(good);
  await seed.close();
  const reported = [];
  const sent = [];
  const store = await openBoxStore(dir, {
    decide: (record, event, now) => {
      if (record.dispatchId === bad.dispatchId) throw new Error('impossible but well typed');
      return decideBox(record, event, now);
    },
    reportUnusable: async (problem) => reported.push(problem),
    send: async (box) => sent.push(box.dispatchId),
  });
  const problems = await store.start(NOW + 1);
  assert.equal(problems.length, 1);
  assert.equal(reported.length, 1);
  assert.deepEqual(sent, [good.dispatchId]);
  assert.throws(() => store.read(bad.dispatchId), /unavailable/);
  await assert.rejects(store.advance(bad.dispatchId, { type: 'tick' }, NOW + 2), /unavailable/);
  await store.close();
  const disk = await openBoxStore(dir, {
    send: async () => {},
    onStage: () => {
      const error = new Error('disk failed');
      error.code = 'EIO';
      throw error;
    },
  });
  await assert.rejects(disk.start(NOW + 3), /disk failed/);
  await disk.close();
  const after = await openBoxStore(dir, { send: async () => {} });
  await after.close();
});

test('start checks every file before sending an action', async (t) => {
  const dir = await folder(t);
  const choices = ['load_a', 'load_b'].map((name) => identity(name));
  choices.sort((a, b) =>
    boxRecordPath(dir, a.dispatchId).localeCompare(boxRecordPath(dir, b.dispatchId)),
  );
  const [good, bad] = choices;
  const seed = await openBoxStore(dir, { send: async () => {} });
  await seed.start(NOW);
  await seed.begin(good);
  await seed.begin(bad);
  await seed.close();
  await writeFile(boxRecordPath(dir, bad.dispatchId), '{broken');
  const reported = [];
  const store = await openBoxStore(dir, {
    reportUnusable: async (problem) => reported.push(problem),
    send: async () => assert.equal(reported.length, 1, 'later file was not checked yet'),
  });
  await store.start(NOW + 1);
  await store.close();
});

test('start removes only its own orphan temporary files', async (t) => {
  const dir = await folder(t);
  const id = identity('tmp');
  const own = `${boxRecordPath(dir, id.dispatchId)}.123e4567-e89b-12d3-a456-426614174000.tmp`;
  const other = join(dir, 'owner-notes.tmp');
  const lookalike = `${boxRecordPath(dir, id.dispatchId)}.not-a-uuid.tmp`;
  for (const file of [own, other, lookalike]) await writeFile(file, 'keep?');
  const store = await openBoxStore(dir, { send: async () => {} });
  await store.start(NOW);
  await store.close();
  await assert.rejects(readFile(own), /ENOENT/);
  assert.equal(await readFile(other, 'utf8'), 'keep?');
  assert.equal(await readFile(lookalike, 'utf8'), 'keep?');
});
