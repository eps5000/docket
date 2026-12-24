import { requestedWorker } from '../lib/workers/ssh.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { decideBox, newBoxRecord } from '../lib/workers/box-state.mjs';
import { boxStop, queueRefused } from '../lib/workers/box-loop.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const MIN = 60_000;
const fresh = () =>
  newBoxRecord({ dispatchId: 'dp', claimAttempt: 1, provider: 'namespace', boxName: 'docket-dp' });
const claimed = (more = {}) =>
  Object.assign(fresh(), {
    claim: 'accepted',
    reserved: true,
    acceptedState: 'starting',
    startingAt: NOW,
    ...more,
  });
const go = (record, event = { type: 'tick' }, now = NOW) => decideBox(record, event, now);
const answer = (record, result = 'done', facts = {}, now = NOW) =>
  go(record, { type: 'answer', key: record.step.key, result, ...facts }, now);
const step = (kind, row = '1', body = null) => ({
  kind,
  key: `dp:1:${kind}:1`,
  row,
  body,
  sentAt: NOW - MIN,
});

test('review 1: a real launch resets the consecutive launch count', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    launches: 2,
    launch: 'launch-2',
    step: step('launch', '7a'),
  });
  assert.equal(
    go(r, { type: 'answer', key: r.step.key, result: 'done', run: 'open' }).record.launches,
    0,
  );
});

test('review 2: no tell after our end or lost custody', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    stopTried: true,
    want: 'end',
    ended: true,
  });
  assert.notEqual(go(r).action?.kind, 'tell');
  assert.notEqual(go({ ...r, ended: false, custody: 'lost' }).action?.kind, 'tell');
});

test('review 3: hearing a running agent invalidates absent listings', () => {
  const r = claimed({
    create: 'done',
    launch: 'launch-1',
    agent: 'running',
    seen: 'absent',
    seenAt: NOW,
    absentSince: NOW - 20 * MIN,
  });
  const next = go(r, { type: 'agent', state: 'heard' }).record;
  assert.equal(next.seen, 'unknown');
  assert.equal(next.absentSince, null);
});

test('review 4: a worker park already parked the run', () => {
  const r = claimed({ run: 'held', create: 'done', seen: 'present' });
  assert.equal(
    go(r, { type: 'want', want: 'park', by: 'worker', reason: 'Waiting for review' }).record.run,
    'parked',
  );
});

test('review 5: a refused starting is neither owed nor reserved', () => {
  const s = step('report_starting', '4c', { idempotency_key: 'key', state: 'starting' });
  s.takesSlot = true;
  const r = claimed({
    step: s,
    owed: { report_starting: { key: s.key, body: s.body, takesSlot: true } },
  });
  const next = go(r, { type: 'answer', key: s.key, result: 'refused' }).record;
  assert.equal(next.reserved, false);
  assert.equal(next.owed.report_starting, undefined);
});

test('review 6: a cleaned given-up name still needs a new starting slot', () => {
  const r = claimed({
    reserved: false,
    deletedAccepted: true,
    acceptedState: 'parked',
    run: 'parked',
    givenUpCreates: ['docket-dp'],
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    create: 'not_sent',
  });
  assert.equal(go(r).action?.kind, 'report_starting');
});

test('review 7: a kept-box notice states the box fact', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    stopTried: true,
    want: 'park',
    run: 'parked',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting for a review',
    reason: 'Waiting for a review',
  });
  assert.match(go(r).action?.body?.reason ?? '', /box|work/i);
});

test('review 8: unreadable listings get an owner notice after one hour', () => {
  const r = claimed({
    create: 'unclear',
    createAt: NOW - 70 * MIN,
    listAskedAt: NOW - 68 * MIN,
    unreadableSince: NOW - 68 * MIN,
    seen: 'unknown',
    want: 'end',
  });
  assert.equal(go(r).action?.kind, 'tell');
});

test('review 9: a parked last accepted state cannot requeue', () => {
  const r = claimed({
    create: 'refused_capacity',
    createAt: NOW - 40 * MIN,
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    deletedAccepted: true,
    reserved: false,
    acceptedState: 'parked',
    want: 'end',
  });
  assert.equal(go(r).action?.kind, 'end_dispatch');
});

test('review 10: a restart during prepare fails preparation without ending want', () => {
  const r = claimed({ create: 'done', seen: 'present', step: step('prepare', '6') });
  const next = go(r, { type: 'restarted' }).record;
  assert.equal(next.prepare, 'failed');
  assert.equal(next.want, 'run');
});

test('review 11: a held run is settled before deletion even without a launch', () => {
  const r = claimed({
    create: 'done',
    prepare: 'failed',
    seen: 'present',
    run: 'held',
    runBound: false,
    want: 'end',
  });
  assert.equal(go(r).action?.kind, 'release_run');
});

test('review 12: a given-up name with lost work cannot be deleted', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 0 },
    givenUpCreates: ['docket-dp'],
  });
  const nextGeneration = go(r).record;
  const seenAgain = {
    ...nextGeneration,
    seen: 'present',
    absentSince: null,
    seenAt: NOW + MIN,
    reserved: true,
    acceptedState: 'starting',
  };
  assert.notEqual(go(seenAgain, { type: 'tick' }, NOW + MIN).action?.kind, 'delete');
});

test('review 13: over on a report means run over, not custody lost', () => {
  const s = step('report_parked', '4b', { idempotency_key: 'key', state: 'parked', reason: 'x' });
  const r = claimed({
    step: s,
    owed: { report_parked: { key: s.key, body: s.body } },
    want: 'park',
  });
  const next = go(r, { type: 'answer', key: s.key, result: 'refused', over: true }).record;
  assert.equal(next.custody, 'held');
  assert.equal(next.run, 'over');
});

test('review 14: a finish for another launch never authorizes launch', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'other', stopped: true, clean: true, tries: 1 },
  });
  assert.notEqual(go(r).action?.kind, 'launch');
});

test('review 15: an unreleased run is named in the end reason', () => {
  const r = claimed({
    run: 'parked',
    releaseRefusals: 3,
    want: 'end',
    create: 'not_sent',
    seen: 'absent',
    deletedAccepted: true,
    reserved: false,
    reason: 'Stopped by owner',
  });
  assert.match(go(r).action?.body?.reason ?? '', /run.*release|release.*run/i);
});

test('review 16: an owed end prevents a starting refresh', () => {
  const r = claimed({
    startingAt: NOW - 20 * MIN,
    want: 'end',
    owed: {
      end_dispatch: {
        key: 'key',
        body: { idempotency_key: 'key', outcome: 'failed', reason: 'Stopped' },
      },
    },
  });
  assert.notEqual(go(r).row, '4a');
});

test('review 17: a restart after wake pauses before another launch', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: true, tries: 0 },
    run: 'parked',
    want: 'park',
  });
  const woke = go(r, {
    type: 'want',
    want: 'run',
    by: 'docket',
    reason: 'Review done',
  }).record;
  const afterRestart = go(woke, { type: 'restarted' });
  assert.equal(afterRestart.record.pause['16']?.all, NOW + 10 * MIN);
  assert.equal(afterRestart.action?.kind, 'heartbeat');
  assert.notEqual(answer(afterRestart.record).action?.kind, 'launch');
});

test('review minor: the first end keeps its actor and reason', () => {
  const r = claimed({ want: 'end', by: 'ticket', reason: 'The ticket was canceled' });
  const next = go(r, { type: 'want', want: 'end', by: 'docket', reason: 'Run is over' }).record;
  assert.equal(next.by, 'ticket');
  assert.equal(next.reason, 'The ticket was canceled');
});

test('v6.9: a ticket cancellation replaces an internal capacity end before settlement', () => {
  const r = claimed({
    create: 'refused_capacity',
    want: 'end',
    by: 'docket',
    reason: 'No box capacity',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
  });
  const next = go(r, {
    type: 'want',
    want: 'end',
    by: 'ticket',
    reason: 'The ticket was canceled',
  });
  assert.equal(next.record.by, 'ticket');
  assert.equal(next.action?.kind, 'end_dispatch');
  assert.equal(next.action.body.reason, 'The ticket was canceled');
  assert.equal(next.action.body.outcome, 'interrupted');
});

test('review minor: a refused tell never blocks a due listing', () => {
  const s = step('tell', '10', { reason: 'Box kept' });
  const r = claimed({
    create: 'done',
    seen: 'present',
    seenAt: NOW - 11 * MIN,
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    stopTried: true,
    want: 'park',
    run: 'parked',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    reason: 'Waiting',
    step: s,
  });
  const next = go(r, { type: 'answer', key: s.key, result: 'refused' });
  assert.equal(next.action?.kind, 'list');
});

test('review minor: box hours stop at confirmed absence and the API maximum', () => {
  const r = claimed({
    create: 'done',
    createAt: NOW - 9000 * 60 * MIN,
    seen: 'absent',
    seenAt: NOW - MIN,
    absentSince: NOW - 3 * MIN,
  });
  const action = go(r).action;
  assert.equal(action?.kind, 'report_deleted');
  assert.equal(action.body.box_hours, 8760);
});

test('review minor: an unsafe agent is revisited when its watchdog can stop it', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    seenAt: NOW,
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: null, stopped: false, clean: false, tries: 3 },
    lastContact: NOW - 2 * MIN,
    stopTried: true,
    notice: { fact: 'kept', accepted: true },
    want: 'end',
  });
  const next = go(r);
  assert.equal(next.row, '10');
  assert.equal(next.next, NOW + MIN);
});

test('review minor: a restart does not spend a finish try', () => {
  const s = step('finish', '9', { launch_id: 'launch-1' });
  const r = claimed({
    create: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: null, stopped: false, clean: false, tries: 1 },
    step: s,
  });
  assert.equal(go(r, { type: 'restarted' }).record.finish.tries, 1);
});

test('review minor: a new generation keeps lostWork', () => {
  const r = claimed({
    create: 'done',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
    lostWork: true,
  });
  assert.equal(go(r).record.lostWork, true);
});

test('v6.10: an unknown saved value cannot free a slot after reported absence', () => {
  const r = claimed({
    create: 'unrecognized',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
  });
  const next = go(r);
  assert.equal(next.row, '2');
  assert.notEqual(next.action?.kind, 'report_deleted');
});

test('v6.11: Docket finished state alone decides a successful end', () => {
  const r = claimed({
    run: 'held',
    runBound: true,
    create: 'done',
    prepare: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'running',
  });
  const externallyOver = go(r, { type: 'run_over', finished: false }).record;
  assert.equal(go(externallyOver, { type: 'agent', state: 'ended' }).record.finished, false);
  assert.equal(go(r, { type: 'run_over', finished: true }).record.finished, true);
  const reportedOver = claimed({ step: step('report_parked', '4b') });
  assert.equal(
    go(reportedOver, {
      type: 'answer',
      key: reportedOver.step.key,
      result: 'done',
      over: true,
      finished: true,
    }).record.finished,
    true,
  );
});

test('v7 finding 1: a refused starting without a new slot retains the old slot', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    agent: 'interrupted',
    acceptedState: 'parked',
    interruptedSinceStarting: true,
  });
  const sent = go(r);
  assert.equal(sent.action?.kind, 'report_starting');
  const refused = answer(sent.record, 'refused').record;
  assert.equal(refused.reserved, true);
  assert.equal(refused.deletedAccepted, false);
});

test('v7 finding 2: an old create does not make a fresh deletion slow', () => {
  const r = claimed({ create: 'done', createAt: NOW - 90 * MIN, seen: 'present', want: 'end' });
  const deleting = go(r);
  assert.equal(deleting.action?.kind, 'delete');
  const afterDelete = answer(deleting.record).record;
  assert.notEqual(go(afterDelete).action?.kind, 'tell');
  const firstList = go(afterDelete, { type: 'tick' }, NOW + MIN);
  assert.equal(firstList.action?.kind, 'list');
});

test('v7 finding 3: a refused tell and release retain separate pauses', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    seenAt: NOW,
    launch: 'launch-1',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    agent: 'interrupted',
    stopTried: true,
    run: 'parked',
    want: 'end',
  });
  const telling = go(r);
  assert.equal(telling.action?.kind, 'tell');
  const releasing = answer(telling.record, 'refused');
  assert.equal(releasing.action?.kind, 'release_run');
  const afterRefusal = answer(releasing.record, 'refused');
  assert.equal(afterRefusal.action, null);
  assert.ok(afterRefusal.next > NOW);
});

test('v7 finding 4: a long park reason is stable across its report answer', () => {
  const r = claimed({ create: 'done', seen: 'present', run: 'held', agent: 'running' });
  const reason = `${'a'.repeat(299)} ${'b'.repeat(10)}`;
  const parked = go(r, { type: 'want', want: 'park', by: 'owner', reason });
  assert.equal(parked.action?.kind, 'report_parked');
  const accepted = answer(parked.record);
  assert.notEqual(accepted.action?.kind, 'report_parked');
});

test('v7 finding 5: an owner park after internal end keeps the owner stop', () => {
  const r = claimed({ seen: 'absent', seenAt: NOW, claimAt: NOW });
  const creating = go(r);
  assert.equal(creating.action?.kind, 'create');
  const failed = answer(creating.record, 'refused', { capacity: true }).record;
  const ownerStop = go(failed, { type: 'want', want: 'park', by: 'owner', reason: 'Stop now' });
  assert.equal(ownerStop.record.want, 'end');
  assert.equal(ownerStop.record.by, 'owner');
  assert.equal(ownerStop.record.reason, 'Stop now');
});

test('v7 finding 6: restart after wake delays launch on a parked run', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    run: 'parked',
    want: 'park',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: true, tries: 0 },
  });
  const woke = go(r, { type: 'want', want: 'run', by: 'docket', reason: 'Review done' }).record;
  const restarted = go(woke, { type: 'restarted' });
  assert.equal(restarted.record.pause['16']?.all, NOW + 10 * MIN);
  assert.equal(restarted.action?.kind, 'heartbeat');
  assert.notEqual(answer(restarted.record).action?.kind, 'launch');
});

test('v7 finding 7: losing an unsafe box changes the notice after hearing its agent', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    seenAt: NOW - 11 * MIN,
    launch: 'launch-1',
    agent: 'running',
    notice: { fact: 'kept', accepted: true },
    want: 'park',
    run: 'parked',
    reason: 'Waiting',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    step: step('list', '8'),
  });
  const heard = go(r, { type: 'agent', state: 'heard' }).record;
  assert.equal(heard.seen, 'unknown');
  const lostLink = go(heard, { type: 'agent', state: 'link_lost' }).record;
  const absent = answer(lostLink, 'done', { present: false });
  assert.equal(absent.action?.kind, 'finish');
  const dirty = answer(absent.record, 'done', {
    launch_id: 'launch-1',
    stopped: true,
    clean: false,
  });
  assert.equal(dirty.action?.kind, 'stop_box');
  const stoppedBox = answer(dirty.record);
  assert.notEqual(stoppedBox.action?.kind, 'tell');
  const listing = go(stoppedBox.record, { type: 'tick' }, NOW + 10 * MIN);
  assert.equal(listing.action?.kind, 'list');
  const firstAbsence = answer(listing.record, 'done', { present: false }, NOW + 10 * MIN);
  const confirming = go(firstAbsence.record, { type: 'tick' }, NOW + 20 * MIN);
  assert.equal(confirming.action?.kind, 'list');
  const gone = answer(confirming.record, 'done', { present: false }, NOW + 20 * MIN);
  assert.ok(['tell', 'report_parked'].includes(gone.action?.kind));
  assert.match(gone.action.body.reason, /vanished|lost/i);
});

test('v7 finding 8: the worker parking a run is saved after an owner end', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    run: 'held',
    agent: 'running',
    launch: 'launch-1',
  });
  const stopped = go(r, { type: 'want', want: 'end', by: 'owner', reason: 'Stop' }).record;
  const workerParked = go(stopped, {
    type: 'want',
    want: 'park',
    by: 'worker',
    reason: 'Waiting',
  }).record;
  assert.equal(workerParked.want, 'end');
  assert.equal(workerParked.run, 'parked');
});

test('v7 finding 9: a kept box is told again after three refusals and a listing', () => {
  const r = claimed({
    create: 'done',
    seen: 'present',
    seenAt: NOW - 11 * MIN,
    launch: 'launch-1',
    agent: 'interrupted',
    stopTried: true,
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    want: 'park',
    run: 'parked',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    reason: 'Waiting',
    notice: { fact: 'kept', accepted: false },
    tellRefusals: { kept: 2 },
  });
  const telling = go(r);
  assert.equal(telling.action?.kind, 'tell');
  const listing = answer(telling.record, 'refused');
  assert.equal(listing.action?.kind, 'list');
  const listed = answer(listing.record, 'done', { present: true });
  const again = go(listed.record, { type: 'tick' }, NOW + 10 * MIN);
  assert.equal(again.action?.kind, 'tell');
});

test('v7 finding 10: one false absence cannot release a once-listed box', () => {
  const r = claimed({
    create: 'not_sent',
    seen: 'unknown',
    want: 'end',
    custody: 'lost',
    step: step('list', '10'),
  });
  const found = answer(r, 'done', { present: true });
  assert.equal(found.record.listedPresent, true);
  const listing = go(found.record, { type: 'tick' }, NOW + 10 * MIN);
  assert.equal(listing.action?.kind, 'list');
  const missed = answer(listing.record, 'done', { present: false }, NOW + 10 * MIN);
  assert.notEqual(missed.action?.kind, 'report_deleted');
  assert.equal(missed.record.reserved, true);
});

test('v7.1: a sent requeue keeps its kind after an owner end', () => {
  const r = claimed({
    create: 'refused_capacity',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
    want: 'end',
    by: 'docket',
    reason: 'No box capacity',
  });
  const sent = go(r);
  assert.equal(sent.action?.kind, 'requeue_dispatch');
  const owner = go(sent.record, { type: 'want', want: 'end', by: 'owner', reason: 'Stop' });
  const restarted = go(owner.record, { type: 'restarted' });
  assert.equal(restarted.action?.kind, 'heartbeat');
  const retried = answer(restarted.record);
  assert.equal(retried.action?.kind, 'requeue_dispatch');
  assert.equal(retried.action?.key, sent.action.key);
});

test('v7.1: restart clears only state-report pauses', () => {
  const r = claimed({
    want: 'park',
    reason: 'Waiting',
    run: 'parked',
    acceptedState: 'starting',
    pause: { '4b': { report_parked: NOW + MIN, list: NOW + 5 * MIN } },
  });
  const restarted = go(r, { type: 'restarted' });
  assert.equal(restarted.record.pause['4b'].report_parked, undefined);
  assert.equal(restarted.record.pause['4b'].list, NOW + 5 * MIN);
  assert.equal(restarted.action?.kind, 'heartbeat');
  assert.equal(answer(restarted.record).action?.kind, 'report_parked');
});

test('DKT-687: a box put aside queues the same want once in a row, and keeps the order of different ones', () => {
  const queue = [];
  const park = { type: 'want', want: 'park', by: 'owner', reason: 'Stopped by the owner' };
  // Docket repeats the owner's stop at each heartbeat while the box is put aside.
  for (let beat = 0; beat < 5; beat++) queueRefused(queue, { ...park });
  queueRefused(queue, { type: 'tick' });
  assert.deepEqual(queue, [park]);
  const run = { type: 'want', want: 'run', by: 'docket', reason: 'Woken' };
  queueRefused(queue, run);
  queueRefused(queue, { ...park });
  assert.deepEqual(queue, [park, run, park]);
});

test('a Docket limit ends the box interrupted without requeue or a later wake', () => {
  const r = claimed({
    create: 'refused_capacity',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
  });
  const stopped = go(r, { type: 'want', want: 'end', by: 'docket', reason: 'investigator_limit' });
  assert.equal(stopped.action?.kind, 'end_dispatch');
  assert.equal(stopped.action.body.outcome, 'interrupted');
  assert.equal(stopped.action.body.reason, 'investigator_limit');
  assert.equal(
    go(stopped.record, { type: 'want', want: 'run', by: 'docket', reason: 'Wake' }).record.want,
    'end',
  );
});

test('the box adapter translates only the Docket investigator limit to a terminal stop', () => {
  const limit = 'investigator_limit';
  const owner = 'Stopped by the owner';
  for (const requested_by of ['producer', 'docket', 'owner']) {
    const roles = ['implementer', 'takeover', 'planner', 'verifier', 'reviewer', 'investigator'];
    // 1eaa8084: only producer requests used the precreated-run path.
    assert.equal(
      roles.map((role) => Number(requestedWorker({ requested_by, role }))).join(''),
      { producer: '111111', docket: '000001', owner: '000000' }[requested_by],
    );
    for (const role of roles)
      for (const reason of [owner, limit]) {
        const event = boxStop({ requested_by, role }, reason);
        const terminal = requested_by === 'docket' && role === 'investigator' && reason === limit;
        assert.deepEqual(event, {
          type: 'want',
          want: terminal ? 'end' : 'park',
          by: terminal ? 'docket' : 'owner',
          reason,
        });
        const worker = claimed({
          create: 'done',
          prepare: 'done',
          seen: 'present',
          run: 'held',
          runBound: true,
          launch: 'launch-1',
          agent: 'running',
          acceptedState: 'working',
        });
        const stopped = go(worker, event);
        assert.equal(stopped.record.want, terminal ? 'end' : 'park');
        const wake = go(stopped.record, {
          type: 'want',
          want: 'run',
          by: 'docket',
          reason: 'Wake',
        });
        assert.equal(wake.record.want, terminal ? 'end' : 'run');
        if (terminal) {
          assert.equal(wake.record.by, 'docket');
          assert.notEqual(wake.action?.kind, 'launch');
          assert.notEqual(wake.action?.kind, 'requeue_dispatch');
        }
      }
  }
});
