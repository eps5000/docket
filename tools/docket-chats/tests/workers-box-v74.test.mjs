import assert from 'node:assert/strict';
import test from 'node:test';
import { decideBox, newBoxRecord } from '../lib/workers/box-state.mjs';

const MIN = 60_000;
const NOW = Date.parse('2026-12-14T12:00:00Z');
const fresh = (more = {}) =>
  Object.assign(
    newBoxRecord({
      dispatchId: 'dp_v74',
      claimAttempt: 1,
      provider: 'namespace',
      boxName: 'box-v74',
    }),
    { claim: 'accepted', reserved: true, acceptedState: 'starting', startingAt: NOW - 20 * MIN },
    more,
  );
const go = (r, event = { type: 'tick' }, now = NOW) => decideBox(r, event, now);
const answered = (r, extra = {}, now = NOW) =>
  go(r, { type: 'answer', key: r.step.key, result: 'done', ...extra }, now);

test('v7.4 finding 1: a starting refresh carries the outstanding unreadable notice', () => {
  let r = fresh({ unreadableSince: NOW - 70 * MIN, startingAt: NOW - 5 * MIN });
  r = go(r).record;
  assert.equal(r.step.kind, 'tell');
  r = answered(r).record;
  assert.equal(r.step.kind, 'list');
  const refreshed = go(r, { type: 'answer', key: r.step.key, result: 'refused' }, NOW + 11 * MIN);
  assert.equal(refreshed.action?.kind, 'report_parked');
  assert.match(refreshed.action.body.reason, /listing unreadable/i);
});

test('v7.4 finding 2: an accepted loss notice is not owed again after a wake', () => {
  let r = fresh({
    want: 'park',
    run: 'parked',
    create: 'done',
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    seen: 'absent',
    seenAt: NOW,
    absentSince: NOW - 3 * MIN,
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    reason: 'Waiting',
  });
  r = go(r).record;
  assert.equal(r.step.kind, 'tell');
  r = answered(r).record;
  r = go(r, { type: 'want', want: 'run', by: 'owner', reason: 'Wake' }).record;
  r = Object.assign(r, {
    want: 'park',
    reason: 'Waiting again',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting again',
    run: 'parked',
    create: 'not_sent',
    launch: null,
    agent: 'none',
    finish: { launchId: null, stopped: false, clean: false, tries: 0 },
    reserved: false,
    deletedAccepted: true,
    listedPresent: false,
    seen: 'unknown',
    step: null,
    owed: {},
    pause: {},
  });
  assert.notEqual(go(r).action?.kind, 'tell');
});

test('v7.4 finding 3: a listed box after interrupted create ends the unlaunchable wake', () => {
  const r = fresh({
    lostWork: true,
    run: 'parked',
    create: 'unclear',
    listedPresent: true,
    seen: 'present',
    seenAt: NOW,
    acceptedState: 'parked',
    startingAt: NOW,
  });
  assert.equal(go(r).record.want, 'end');
});

test('v7.4 finding 4: cancel during a given-up create still deletes its listed box', () => {
  const r = fresh({
    want: 'end',
    by: 'ticket',
    reason: 'Canceled',
    givenUpCreates: ['box-v74'],
    listedPresent: true,
    seen: 'present',
    seenAt: NOW,
    create: 'not_sent',
    startingAt: NOW,
  });
  assert.equal(go(r).action?.kind, 'delete');
});

test('v7.4 finding 5: owner park during an unanswered launch remains a park', () => {
  const r = fresh({
    create: 'done',
    prepare: 'done',
    launch: 'launch-1',
    agent: 'none',
    run: 'maybe',
    step: { kind: 'launch', key: 'launch-1', row: '7a', body: null, sentAt: NOW - MIN },
  });
  const parked = go(r, { type: 'want', want: 'park', by: 'owner', reason: 'Stop' });
  assert.equal(parked.record.want, 'park');
  assert.equal(go(parked.record, { type: 'restarted' }).record.want, 'park');
});

test('v7.6: launch sent from no run records maybe before its answer', () => {
  const r = fresh({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    seenAt: NOW,
    startingAt: NOW,
  });
  const sent = go(r);
  assert.equal(sent.action?.kind, 'launch');
  assert.equal(sent.record.run, 'maybe');
});

test('v7.6: parking repeats after an unclear answer and an explicit no-run answer ends a park', () => {
  let r = fresh({
    want: 'park',
    run: 'parking',
    acceptedState: 'parked',
    acceptedParkReason: 'Stop',
    reason: 'Stop',
    startingAt: NOW,
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
  });
  const first = go(r);
  assert.equal(first.action?.kind, 'park_run');
  r = go(first.record, { type: 'answer', key: first.action.key, result: 'unclear' }).record;
  const repeated = go(r, { type: 'tick' }, NOW + MIN);
  assert.equal(repeated.action?.kind, 'park_run');
  const none = go(
    repeated.record,
    {
      type: 'answer',
      key: repeated.action.key,
      result: 'done',
      run: 'none',
    },
    NOW + MIN,
  );
  assert.equal(none.record.want, 'end');
});

test('v7.4: an older accepted state report cannot erase a current notice', () => {
  const r = fresh({
    notice: { fact: 'cant_list', accepted: true },
    step: {
      kind: 'report_starting',
      key: 'old-starting',
      row: '4a',
      body: { state: 'starting', reason: 'Preparing box' },
      sentAt: NOW - MIN,
    },
    startingAt: NOW,
  });
  const answeredOld = go(r, { type: 'answer', key: 'old-starting', result: 'done' });
  assert.equal(answeredOld.record.notice.accepted, false);
});

test('v7.6: a lost launch preserves the work-lost notice until an agent really runs', () => {
  const r = fresh({
    create: 'done',
    prepare: 'done',
    seen: 'present',
    seenAt: NOW,
    startingAt: NOW,
    notice: { fact: 'work_lost', accepted: false },
  });
  const sent = go(r);
  assert.equal(sent.action?.kind, 'launch');
  assert.equal(sent.record.notice.fact, 'work_lost');
  const lostAnswer = go(sent.record, {
    type: 'answer',
    key: sent.action.key,
    result: 'unclear',
  });
  assert.equal(lostAnswer.record.notice.fact, 'work_lost');
  const done = go(sent.record, {
    type: 'answer',
    key: sent.action.key,
    result: 'done',
    run: 'open',
  });
  assert.equal(done.record.notice.fact, null);
});

test('v7.7 row 4d: a contradictory listed box still reports an owner stop', () => {
  const r = fresh({
    run: 'parked',
    want: 'run',
    create: 'sent',
    seen: 'unknown',
    startingAt: NOW,
    step: { kind: 'create', key: 'create-1', row: '5', body: null, sentAt: NOW - MIN },
  });
  const refused = go(r, {
    type: 'answer',
    key: 'create-1',
    result: 'refused',
    capacity: true,
  });
  assert.equal(refused.action?.kind, 'list');
  const park = go(refused.record, {
    type: 'want',
    want: 'park',
    by: 'owner',
    reason: 'Stopped by owner',
  });
  const listed = go(park.record, {
    type: 'answer',
    key: refused.action.key,
    result: 'done',
    present: true,
  });
  assert.equal(listed.action?.kind, 'report_parked');
  assert.match(listed.action.body.reason, /Stopped by owner/);
});

test('v7.7: a refused wake create with prior loss keeps listing without a false notice', () => {
  const r = fresh({
    run: 'parked',
    lostWork: true,
    notice: { fact: 'work_lost', accepted: true },
    create: 'sent',
    seen: 'absent',
    seenAt: NOW,
    absentSince: NOW,
    listedPresent: false,
    startingAt: NOW,
    step: { kind: 'create', key: 'wake-create', row: '5', body: null, sentAt: NOW - MIN },
  });
  const refused = go(r, {
    type: 'answer',
    key: 'wake-create',
    result: 'refused',
    capacity: true,
  });
  assert.equal(refused.row, '10');
  const listing = go(refused.record, { type: 'tick' }, NOW + 10 * MIN);
  assert.equal(listing.action?.kind, 'list');
  assert.deepEqual(refused.record.notice, { fact: 'work_lost', accepted: true });
});

test('v7.7: an untold work loss outranks a newer kept-box fact', () => {
  const r = fresh({
    lostWork: true,
    notice: { fact: 'work_lost', accepted: false },
    create: 'unclear',
    listedPresent: true,
    seen: 'unknown',
    startingAt: NOW,
    want: 'park',
    run: 'parked',
    reason: 'Waiting',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    step: { kind: 'list', key: 'listed-again', row: '10', body: null, sentAt: NOW - MIN },
  });
  const listed = go(r, {
    type: 'answer',
    key: 'listed-again',
    result: 'done',
    present: true,
  });
  assert.deepEqual(listed.record.notice, { fact: 'work_lost', accepted: false });
  assert.equal(listed.action?.kind, 'tell');
  assert.match(listed.action.body.reason, /vanished/i);
});

test('v7.8: a clean finish can delete after refused parks', () => {
  const r = fresh({
    want: 'park',
    run: 'held',
    by: 'owner',
    reason: 'Stopped by owner',
    acceptedState: 'parked',
    acceptedParkReason: 'Stopped by owner',
    parkRefusals: 3,
    create: 'done',
    seen: 'present',
    listedPresent: true,
    launch: 'launch-1',
    agent: 'interrupted',
    startingAt: NOW,
    step: {
      kind: 'finish',
      key: 'finish-1',
      row: '9',
      body: { launch_id: 'launch-1' },
      sentAt: NOW - MIN,
    },
  });
  const finished = go(r, {
    type: 'answer',
    key: 'finish-1',
    result: 'done',
    launch_id: 'launch-1',
    stopped: true,
    clean: true,
  });
  const listed = go(
    finished.record,
    {
      type: 'answer',
      key: finished.action.key,
      result: 'done',
      present: true,
    },
    NOW + MIN,
  );
  assert.equal(listed.action?.kind, 'list');
  assert.equal(listed.record.notice.fact, null);
  const deleting = go(listed.record, {
    type: 'answer',
    key: listed.action.key,
    result: 'done',
    present: true,
  });
  assert.equal(deleting.row, '11');
  assert.equal(deleting.action, null);
  assert.equal(go(deleting.record, { type: 'tick' }, NOW + MIN).action?.kind, 'delete');
});

test('v7.7: no-run park answer preserves the owner stop reason', () => {
  const r = fresh({
    want: 'park',
    by: 'owner',
    reason: 'Stopped by owner',
    run: 'parking',
    acceptedState: 'parked',
    acceptedParkReason: 'Stopped by owner',
    create: 'done',
    seen: 'present',
    listedPresent: true,
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: false, clean: false, tries: 3 },
    startingAt: NOW,
    step: { kind: 'park_run', key: 'park-1', row: '4b', body: null, sentAt: NOW - MIN },
  });
  const noRun = go(r, { type: 'answer', key: 'park-1', result: 'refused', run: 'none' });
  assert.equal(noRun.record.want, 'end');
  assert.equal(noRun.record.reason, 'Stopped by owner');
  assert.equal(noRun.record.by, 'owner');
});

test('v7.8: park_run keeps a ten-minute retry after three refusals', () => {
  const r = fresh({
    want: 'park',
    run: 'held',
    reason: 'Waiting',
    by: 'owner',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    startingAt: NOW,
    parkRefusals: 3,
    reserved: false,
    deletedAccepted: true,
    pause: { '4b': { park_run: NOW + 10 * MIN } },
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    seen: 'absent',
    seenAt: NOW,
    absentSince: NOW - 3 * MIN,
  });
  const waiting = go(r);
  assert.equal(waiting.action, null);
  assert.equal(waiting.next, NOW + 10 * MIN);
  const retry = go(waiting.record, { type: 'tick' }, NOW + 10 * MIN);
  assert.equal(retry.action?.kind, 'park_run');
});

test('v7.8: three park refusals do not keep a clean box', () => {
  const r = fresh({
    want: 'park',
    run: 'parking',
    reason: 'Waiting',
    by: 'owner',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    create: 'done',
    seen: 'present',
    seenAt: NOW,
    launch: 'launch-1',
    agent: 'interrupted',
    stopTried: true,
    finish: { launchId: 'launch-1', stopped: true, clean: true, tries: 3 },
    parkRefusals: 3,
    pause: { '4b': { park_run: NOW + 10 * MIN } },
  });
  const result = go(r);
  assert.equal(result.row, '11');
  assert.equal(result.action?.kind, 'delete');
});

test('v7.8: first end retries a previously definite dirty finish', () => {
  const r = fresh({
    want: 'park',
    run: 'parked',
    reason: 'Waiting',
    by: 'worker',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    create: 'done',
    seen: 'present',
    seenAt: NOW,
    startingAt: NOW,
    launch: 'launch-1',
    agent: 'interrupted',
    stopTried: true,
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    notice: { fact: 'kept', accepted: true },
  });
  const ended = go(r, { type: 'want', want: 'end', by: 'owner', reason: 'End' });
  assert.equal(ended.action?.kind, 'finish');
  const missed = go(ended.record, {
    type: 'answer',
    key: ended.action.key,
    result: 'refused',
  });
  assert.equal(missed.record.finish.tries, 1);
  const retry = go(missed.record, { type: 'tick' }, NOW + MIN);
  assert.equal(retry.action?.kind, 'finish');
});

test('v7.9 A: a paused provider stop does not delay the kept notice', () => {
  const r = fresh({
    want: 'end',
    reason: 'Worker finished',
    by: 'worker',
    create: 'done',
    seen: 'present',
    seenAt: NOW,
    startingAt: NOW,
    launch: 'launch-1',
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: false, tries: 3 },
    pause: { 10: { stop_box: NOW + MIN } },
  });
  const result = go(r);
  assert.equal(result.action?.kind, 'tell');
  assert.equal(result.record.notice.fact, 'kept');
});

test('v7.9 C: row 11 inherits the first stray delete and its pause', () => {
  const r = fresh({
    want: 'end',
    reason: 'Canceled',
    by: 'ticket',
    create: 'not_sent',
    givenUpCreates: ['box-v74'],
    seen: 'unknown',
    seenAt: null,
    listedPresent: true,
    startingAt: NOW,
    strayDeleteAt: NOW - 70 * MIN,
    unreadableSince: NOW - 65 * MIN,
  });
  const notice = go(r);
  assert.equal(notice.action?.kind, 'tell');
  assert.equal(notice.record.notice.fact, 'cant_delete');
  const listing = fresh({
    want: 'end',
    reason: 'Canceled',
    by: 'ticket',
    create: 'not_sent',
    givenUpCreates: ['box-v74'],
    seen: 'unknown',
    seenAt: null,
    listedPresent: true,
    startingAt: NOW,
    strayDeleteAt: NOW - 9 * MIN,
    listAskedAt: NOW - MIN,
    step: { kind: 'list', key: 'list-1', row: '11', body: null, sentAt: NOW - MIN },
  });
  const unreadable = go(listing, { type: 'answer', key: 'list-1', result: 'refused' });
  assert.equal(unreadable.next, NOW + 10 * MIN);
});

test('v7.9 D: a loss without a new create or listing releases the empty slot', () => {
  const r = fresh({
    want: 'park',
    reason: 'Waiting',
    by: 'owner',
    run: 'parked',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    lostWork: true,
    notice: { fact: 'work_lost', accepted: true },
    create: 'not_sent',
    listedPresent: false,
    seen: 'unknown',
    seenAt: null,
  });
  const result = go(r);
  assert.equal(result.row, '12');
  assert.equal(result.action?.kind, 'report_deleted');
  assert.equal(result.action.body.box_hours, 0);
});

test('v7.10: an unanswered starting that took a slot is dropped after owner park', () => {
  const r = fresh({
    want: 'park',
    reason: 'Stopped by owner',
    by: 'owner',
    run: 'parked',
    acceptedState: 'parked',
    acceptedParkReason: 'Waiting',
    startingAt: NOW,
    reserved: true,
    deletedAccepted: false,
    create: 'not_sent',
    listedPresent: false,
    seen: 'unknown',
    owed: {
      report_starting: {
        key: 'starting-1',
        row: '4c',
        takesSlot: true,
        body: { idempotency_key: 'starting-1', state: 'starting' },
      },
    },
  });
  const parked = go(r);
  assert.equal(parked.action?.kind, 'report_parked');
  assert.equal(parked.record.owed.report_starting, undefined);
  assert.equal(parked.record.reserved, true);
  assert.equal(parked.record.acceptedState, 'starting');
  const deleted = go(parked.record, {
    type: 'answer',
    key: parked.action.key,
    result: 'done',
  });
  assert.equal(deleted.action?.kind, 'report_deleted');
  assert.equal(deleted.action.body.box_hours, 0);
});

test('v7.4 finding 6: an unanswered park run is released before an owner end', () => {
  let r = fresh({
    want: 'park',
    run: 'held',
    runBound: true,
    create: 'done',
    seen: 'present',
    launch: 'launch-1',
    agent: 'running',
    acceptedState: 'parked',
    acceptedParkReason: 'Stop',
    reason: 'Stop',
  });
  r = go(r).record;
  assert.equal(r.step.kind, 'park_run');
  r = go(r, { type: 'want', want: 'end', by: 'owner', reason: 'End' }).record;
  r = go(r, { type: 'restarted' }).record;
  if (r.step?.kind === 'heartbeat') r = answered(r).record;
  r.agent = 'interrupted';
  r.finish = { launchId: 'launch-1', stopped: true, clean: false, tries: 3 };
  r.step = null;
  r.stopTried = true;
  r.notice = { fact: 'kept', accepted: true };
  assert.equal(go(r).action?.kind, 'release_run');
});

test('v7.4 finding 7: a refused create reports zero hours for its slot', () => {
  const r = fresh({
    want: 'end',
    create: 'refused_capacity',
    createAt: NOW - 3 * 60 * MIN,
    seen: 'absent',
    seenAt: NOW,
    absentSince: NOW - 3 * MIN,
  });
  const deletion = go(r);
  assert.equal(deletion.action?.kind, 'report_deleted');
  assert.equal(deletion.action.body.box_hours, 0);
});
