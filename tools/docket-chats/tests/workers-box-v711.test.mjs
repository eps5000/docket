import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as state from '../lib/workers/box-state.mjs';
import {
  BOX_RECORD_VERSION,
  boxRecordPath,
  openBoxStore,
  readBoxRecord,
} from '../lib/workers/box-record.mjs';

const NOW = Date.parse('2026-12-14T10:00:00Z');
const id = (name, claimAttempt = 1) => ({
  dispatchId: `dp_${name}`,
  claimAttempt,
  provider: 'namespace',
  boxName: `box-${name}`,
});
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'docket-v711-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function seed(dir, identities) {
  const store = await openBoxStore(dir, { send: async () => {} });
  await store.start(NOW);
  for (const identity of identities) await store.begin(identity);
  await store.close();
}
async function edit(dir, identity, change) {
  const path = boxRecordPath(dir, identity.dispatchId);
  const envelope = JSON.parse(await readFile(path, 'utf8'));
  change(envelope.record);
  await writeFile(path, JSON.stringify(envelope));
}

test('v7.11: closed refused claims and lost requeues admit a higher attempt', async (t) => {
  const dir = await folder(t);
  const refused = id('refused');
  const lost = id('lost_requeue');
  const open = id('open_kept');
  const unsafe = id('lost_work');
  await seed(dir, [refused, lost, open, unsafe]);
  await edit(dir, refused, (r) => Object.assign(r, { claim: 'refused', closed: true }));
  await edit(dir, lost, (r) =>
    Object.assign(r, {
      claim: 'accepted',
      want: 'end',
      ended: true,
      closed: true,
      givenUpCreates: [lost.boxName],
      deletedAccepted: true,
      custody: 'lost',
    }),
  );
  await edit(dir, open, (r) =>
    Object.assign(r, {
      claim: 'accepted',
      want: 'end',
      launch: 'launch-1',
    }),
  );
  await edit(dir, unsafe, (r) =>
    Object.assign(r, {
      claim: 'accepted',
      want: 'end',
      ended: true,
      closed: true,
      lostWork: true,
      deletedAccepted: true,
    }),
  );
  const store = await openBoxStore(dir, { send: async () => {} });
  t.after(() => store.close());
  await store.start(NOW + 1);
  assert.equal((await store.begin(id('refused', 2))).claimAttempt, 2);
  await assert.rejects(store.begin(id('lost_requeue', 2)), /given.up|identity/i);
  assert.equal(
    (await store.begin({ ...id('lost_requeue', 2), givenUpCreates: [lost.boxName] })).claimAttempt,
    2,
  );
  await assert.rejects(store.begin(id('open_kept', 2)), /requeue|closed/i);
  await assert.rejects(store.begin(id('lost_work', 2)), /requeue|lost.work/i);
});

test('v7.11: sender and caller cannot mutate a saved report body', async (t) => {
  const dir = await folder(t);
  const identity = id('copies');
  await seed(dir, [identity]);
  await edit(dir, identity, (r) =>
    Object.assign(r, {
      claim: 'accepted',
      want: 'park',
      reason: 'Waiting',
      by: 'owner',
      run: 'parked',
      reserved: true,
      acceptedState: 'starting',
      startingAt: NOW,
    }),
  );
  const sent = [];
  const store = await openBoxStore(dir, {
    send: async (_, action) => {
      sent.push(structuredClone(action));
      if (action.body) {
        action.body.lease_token = 'secret-token';
        action.body.reason = 'changed by sender';
      }
    },
  });
  t.after(() => store.close());
  await store.start(NOW + 1);
  const heartbeat = store.read(identity.dispatchId).step;
  const first = await store.advance(
    identity.dispatchId,
    {
      type: 'answer',
      key: heartbeat.key,
      result: 'done',
    },
    NOW + 2,
  );
  assert.equal(first.action.kind, 'report_parked');
  const original = structuredClone(first.action.body);
  first.record.custody = 'lost';
  first.action.body.reason = 'changed by caller';
  assert.equal(store.read(identity.dispatchId).custody, 'held');
  await store.advance(
    identity.dispatchId,
    {
      type: 'answer',
      key: first.action.key,
      result: 'unclear',
    },
    NOW + 3,
  );
  const repeat = await store.advance(identity.dispatchId, { type: 'tick' }, NOW + 60_003);
  assert.equal(repeat.action.kind, 'report_parked');
  assert.deepEqual(repeat.action.body, original);
  assert.equal((await readBoxRecord(dir, identity.dispatchId)).step.body.lease_token, undefined);
});

test('v7.11: failed save rejects only its box and a later retry works', async (t) => {
  const dir = await folder(t);
  const a = id('save_a');
  const b = id('save_b');
  let failWrite = false;
  const sent = [];
  const problems = [];
  const store = await openBoxStore(dir, {
    send: async (box) => sent.push(box.dispatchId),
    reportUnusable: async (problem) => problems.push(problem),
    onStage: (stage) => {
      if (stage === 'write' && failWrite) {
        failWrite = false;
        const error = new Error('file held');
        error.code = 'EBUSY';
        throw error;
      }
    },
  });
  t.after(() => store.close());
  await store.start(NOW);
  await store.begin(a);
  await store.begin(b);
  failWrite = true;
  await assert.rejects(
    store.advance(a.dispatchId, { type: 'tick' }, NOW + 1),
    (error) => error.code === 'save_failed',
  );
  assert.equal(store.read(a.dispatchId).claim, 'not_sent');
  await store.advance(b.dispatchId, { type: 'tick' }, NOW + 2);
  await store.advance(a.dispatchId, { type: 'tick' }, NOW + 3);
  assert.deepEqual(sent, [b.dispatchId, a.dispatchId]);
  assert.ok(problems.some((problem) => problem.dispatchId === a.dispatchId));
});

test('v7.11: uncertain post-rename save quarantines one box and retry recovers it', async (t) => {
  const dir = await folder(t);
  const a = id('rename_a');
  const b = id('rename_b');
  await seed(dir, [a, b]);
  let failAfterRename = false;
  const reported = [];
  const store = await openBoxStore(dir, {
    send: async () => {},
    reportUnusable: async (problem) => reported.push(problem),
    onStage: (stage) => {
      if (stage === 'rename' && failAfterRename) {
        failAfterRename = false;
        throw new Error('folder flush failed');
      }
    },
  });
  t.after(() => store.close());
  await store.start(NOW + 1);
  failAfterRename = true;
  await assert.rejects(store.advance(a.dispatchId, { type: 'tick' }, NOW + 2));
  assert.throws(() => store.read(a.dispatchId), /unavailable/);
  await store.advance(b.dispatchId, { type: 'tick' }, NOW + 3);
  assert.deepEqual(await store.retry(NOW + 4), []);
  assert.equal(store.read(a.dispatchId).dispatchId, a.dispatchId);
  assert.equal(reported.length, 1);
});

test('v7.11: start isolates a failed save and retry restores its box', async (t) => {
  const dir = await folder(t);
  const ids = [id('start_a'), id('start_b')].sort((a, b) =>
    boxRecordPath(dir, a.dispatchId).localeCompare(boxRecordPath(dir, b.dispatchId)),
  );
  await seed(dir, ids);
  let failWrite = true;
  const reported = [];
  const sent = [];
  const store = await openBoxStore(dir, {
    send: async (box) => sent.push(box.dispatchId),
    reportUnusable: async (problem) => reported.push(problem),
    onStage: (stage) => {
      if (stage === 'write' && failWrite) {
        failWrite = false;
        const error = new Error('held file');
        error.code = 'EBUSY';
        throw error;
      }
    },
  });
  t.after(() => store.close());
  const problems = await store.start(NOW + 1);
  assert.equal(problems.length, 1);
  assert.deepEqual(sent, [ids[1].dispatchId]);
  assert.equal(reported.length, 1);
  assert.deepEqual(await store.retry(NOW + 2), []);
  assert.equal(store.read(ids[0].dispatchId).dispatchId, ids[0].dispatchId);
});

test('v7.11: decision texts are masked, late secrets can be added, and faults are reported', async (t) => {
  const dir = await folder(t);
  const identity = id('masked');
  const problems = [];
  let fault = false;
  const store = await openBoxStore(dir, {
    send: async () => {},
    reportUnusable: async (problem) => problems.push(problem),
    decide: (record, event, now) => {
      if (fault) throw new Error('decision fault');
      const result = state.decideBox(record, event, now);
      if (result.action) {
        result.record.reason = 'authorization: basic abcdefghijklmnop';
        result.record.step.body = { reason: 'late-token-value-1234567890' };
        result.action.body = result.record.step.body;
      }
      return result;
    },
  });
  t.after(() => store.close());
  await store.start(NOW);
  store.addKnownSecret('late-token-value-1234567890');
  await store.begin(identity);
  const result = await store.advance(identity.dispatchId, { type: 'tick' }, NOW + 1);
  assert.match(result.record.reason, /masked secret/);
  assert.match(result.action.body.reason, /masked secret/);
  assert.doesNotMatch(
    await readFile(boxRecordPath(dir, identity.dispatchId), 'utf8'),
    /abcdefghijklmnop|late-token-value/,
  );
  fault = true;
  await assert.rejects(
    store.advance(identity.dispatchId, { type: 'tick' }, NOW + 2),
    /decision_failed/,
  );
  assert.ok(problems.some((problem) => problem.dispatchId === identity.dispatchId));
});

test('v7.11: record facts and allowed values require an explicit version change', () => {
  const fields = Object.keys(state.newBoxRecord(id('schema'))).sort();
  assert.equal(BOX_RECORD_VERSION, 1);
  assert.deepEqual(
    fields,
    [
      'acceptedParkReason',
      'acceptedState',
      'absentSince',
      'agent',
      'beatDue',
      'boxName',
      'by',
      'claim',
      'claimAttempt',
      'closed',
      'create',
      'createAt',
      'custody',
      'deleteSent',
      'deletedAccepted',
      'dispatchId',
      'ended',
      'finish',
      'finished',
      'generation',
      'givenUpCreates',
      'interruptedSinceStarting',
      'lastContact',
      'launch',
      'launches',
      'listAskedAt',
      'listedPresent',
      'lostWork',
      'notice',
      'owed',
      'parkRefusals',
      'pause',
      'prepare',
      'prepares',
      'provider',
      'reason',
      'releaseRefusals',
      'reserved',
      'run',
      'runBound',
      'seen',
      'seenAt',
      'seq',
      'startingAt',
      'step',
      'stopTried',
      'strayDeleteAt',
      'tellRefusals',
      'unreadableSince',
      'want',
    ].sort(),
  );
  assert.ok(state.BOX_RECORD_ENUMS);
  assert.deepEqual(state.BOX_RECORD_ENUMS.create, [
    'not_sent',
    'sent',
    'done',
    'refused_capacity',
    'refused_other',
    'unclear',
  ]);
});

test('v7.11: a definite finish makes the provider stop eligible again', () => {
  const r = state.newBoxRecord(id('stop_again'));
  Object.assign(r, {
    claim: 'accepted',
    want: 'end',
    reason: 'End',
    by: 'owner',
    create: 'done',
    seen: 'present',
    seenAt: NOW,
    startingAt: NOW,
    launch: 'launch-1',
    agent: 'interrupted',
    stopTried: true,
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 0 },
    step: {
      kind: 'finish',
      key: 'finish-1',
      row: '9',
      body: { launch_id: 'launch-1' },
      sentAt: NOW,
    },
  });
  const result = state.decideBox(
    r,
    {
      type: 'answer',
      key: 'finish-1',
      result: 'done',
      launch_id: 'launch-1',
      stopped: true,
      clean: false,
    },
    NOW + 1,
  );
  assert.equal(result.action?.kind, 'stop_box');
});
