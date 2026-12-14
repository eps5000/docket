import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideBox } from '../lib/workers/box-state.mjs';

const box = (phase, extra = {}) => ({
  version: 1,
  dispatchId: 'dp_box',
  provider: 'fake',
  name: 'docket-dp--box',
  phase,
  want: 'running',
  generation: 0,
  claimAttempt: 'claim-A',
  mayWork: false,
  presence: 'present',
  remoteExit: 'unknown',
  origin: 'unknown',
  setupDone: true,
  credentialRestored: true,
  reached: true,
  createdReportAccepted: true,
  deletedReportAccepted: false,
  slotReleased: false,
  ...extra,
});
const move = (r, event) => decideBox(r, event);

test('review 1: each launch clears old exit, origin and stop proof', () => {
  const r = box('preparing', {
    mayWork: true,
    remoteExit: 'confirmed',
    origin: 'safe',
    stopDone: true,
  });
  const next = move(r, { type: 'pulse', now: 100 });
  assert.equal(next.action?.kind, 'launch');
  assert.equal(next.record.remoteExit, 'unknown');
  assert.equal(next.record.origin, 'unknown');
  assert.equal(next.record.stopDone, false);
});

test('review 2: a kept-box wake checks old exit and exhausted SSH releases the run', () => {
  const kept = box('kept', {
    want: 'parked',
    mayWork: true,
    remoteExit: 'unknown',
    origin: 'unsafe',
  });
  const wake = move(kept, { type: 'wake' });
  assert.notEqual(wake.action?.kind, 'launch');
  assert.notEqual(wake.record.phase, 'preparing');
  assert.equal(wake.record.wakePending, true);
  const exhausted = move(
    box('preparing', {
      action: { kind: 'reach' },
      sshAttempts: 2,
      pendingRunRelease: true,
    }),
    { type: 'result', outcome: 'unknown', now: 1000 },
  );
  assert.equal(exhausted.record.want, 'ended');
  assert.equal(exhausted.record.pendingRunRelease, true);
  assert.notEqual(exhausted.record.phase, 'kept');
});

test('review 3: end and custody refusal cannot be overturned by a late wake', () => {
  for (const event of ['end', 'custody_refused']) {
    const ended = move(box('closed', { want: 'parked', presence: 'absent' }), { type: event });
    const wake = move(ended.record, { type: 'wake' });
    assert.equal(wake.record.want, 'ended');
    assert.equal(wake.record.wakePending, false);
    assert.notEqual(wake.action?.kind, 'claim');
  }
});

test('review 4: agent exit does not turn an owner park into an end', () => {
  for (const phase of ['stopping', 'kept', 'deleting', 'settling', 'closed']) {
    const next = move(box(phase, { want: 'parked', mayWork: true }), { type: 'agent_exited' });
    assert.equal(next.record.want, 'parked', phase);
    assert.notEqual(next.record.phase, 'running', phase);
    if (phase === 'kept') assert.equal(next.record.phase, 'stopping');
  }
});

test('review 5: custody loss skips created and final writes but still reports deleted', () => {
  const r = box('settling', {
    want: 'ended',
    custodyLost: true,
    presence: 'absent',
    pendingReport: { kind: 'created', key: 'created-key', body: { event: 'created' } },
    deletedBody: { event: 'deleted', box_hours: 0 },
  });
  const next = move(r, { type: 'pulse', now: 100 });
  assert.equal(next.record.pendingReport?.kind, 'deleted');
  assert.equal(next.action?.kind, 'report');
  const accepted = move(next.record, { type: 'report', status: 'accepted' });
  assert.equal(accepted.record.phase, 'closed');
  assert.notEqual(accepted.action?.kind, 'end_dispatch');
});

test('review 6: report keys differ for new claims after requeue', () => {
  const report = (claimAttempt) =>
    move(
      box('settling', {
        claimAttempt,
        want: 'ended',
        presence: 'absent',
        deletedBody: { event: 'deleted', box_hours: 0 },
      }),
      { type: 'pulse', now: 100 },
    ).record.pendingReport.key;
  assert.notEqual(report('claim-A'), report('claim-B'));
});

test('review 7: wake resets all generation facts in one move', () => {
  const stale = box('closed', {
    want: 'parked',
    presence: 'absent',
    createOutcomeUnknown: true,
    createEndedAt: 100,
    firstAbsentAt: 100,
    createStarted: true,
    finish: { kind: 'end_dispatch', key: 'old' },
    deletedBody: { box_hours: 7 },
    givenUpCreate: {
      provider: 'fake',
      name: 'docket-dp--box',
      generation: 0,
      attempt: 'claim-A',
      at: 100,
    },
    setupDone: true,
    credentialRestored: true,
    mayWork: true,
  });
  const wake = move(stale, { type: 'wake' });
  assert.equal(wake.record.createOutcomeUnknown, false);
  assert.equal(wake.record.createEndedAt, null);
  assert.equal(wake.record.finish, null);
  assert.notDeepEqual(wake.record.deletedBody, { box_hours: 7 });
  assert.deepEqual(wake.record.givenUpCreate, stale.givenUpCreate);
  assert.equal(wake.record.mayWork, false);
  const claimed = move(wake.record, { type: 'result', outcome: 'done' });
  assert.equal(claimed.action?.kind, 'create');
});

test('review 8: failed and timed-out create reserve a final outcome after absence', () => {
  const start = box('creating', {
    action: { kind: 'create' },
    createStarted: true,
    presence: 'unknown',
  });
  const failed = move(start, { type: 'result', outcome: 'not_done', now: 100 });
  const absent = move(failed.record, { type: 'list', presence: 'absent', now: 101 });
  assert.equal(absent.record.phase, 'settling');
  assert.equal(absent.record.want, 'ended');
  assert.ok(['end_dispatch', 'requeue_dispatch'].includes(absent.record.finish?.kind));
});

test('review 9: running exit stops, unknown exit is bounded, pending created never blocks stop', () => {
  const exit = move(box('running', { mayWork: true }), { type: 'exit', state: 'confirmed' });
  assert.equal(exit.record.phase, 'stopping');
  const pending = move(
    box('running', {
      mayWork: true,
      pendingReport: { kind: 'created', key: 'old', body: {} },
    }),
    { type: 'park' },
  );
  assert.equal(pending.action?.kind, 'stop');
  let unknown = box('stopping', { mayWork: true, action: { kind: 'confirm_exit' } });
  for (let n = 0; n < 3; n++) {
    unknown = move(unknown, { type: 'exit', state: 'unknown', now: 1000 * n }).record;
    if (n < 2) unknown = move(unknown, { type: 'pulse', now: unknown.nextDueAt }).record;
  }
  assert.equal(unknown.phase, 'kept');
});

test('review 13: generated wants and pending facts enforce independent safety sequences', () => {
  for (const proof of ['unsafe', 'unknown']) {
    const before = box('stopping', {
      want: 'parked',
      mayWork: true,
      remoteExit: 'confirmed',
      origin: 'unknown',
      action: { kind: 'prove_work' },
    });
    const after = move(before, { type: 'work', state: proof });
    assert.equal(after.record.phase, 'kept');
    assert.notEqual(after.action?.kind, 'delete');
    assert.equal(after.record.slotReleased, false);
  }
  for (const want of ['running', 'parked', 'ended'])
    for (const phase of ['preparing', 'running', 'stopping', 'deleting', 'settling', 'closed'])
      for (const mayWork of [false, true]) {
        const r = box(phase, {
          want,
          mayWork,
          pendingReport: { kind: 'created', key: 'c', body: {} },
        });
        const after = move(r, { type: 'wake' });
        if (want === 'ended') {
          assert.equal(after.record.want, 'ended');
          assert.notEqual(after.action?.kind, 'launch');
          assert.notEqual(after.action?.kind, 'claim');
        }
        if (after.action?.kind === 'delete')
          assert.ok(
            !after.record.mayWork ||
              (after.record.remoteExit === 'confirmed' && after.record.origin === 'safe'),
          );
        if (after.record.slotReleased)
          assert.ok(after.record.presence === 'absent' && after.record.deletedReportAccepted);
      }
});
