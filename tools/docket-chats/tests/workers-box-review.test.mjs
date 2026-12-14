import assert from 'node:assert/strict';
import test from 'node:test';
import { decideBox, newBoxRecord } from '../lib/workers/box-state.mjs';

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
  const r = claimed({ step: s, owed: { report_starting: { key: s.key, body: s.body } } });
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
    createEnd: NOW - 68 * MIN,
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

test('review 12: a given-up name with later launched work cannot be deleted', () => {
  const r = claimed({
    create: 'done',
    prepare: 'done',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
    launch: 'launch-1',
    launchedEver: true,
    agent: 'interrupted',
    finish: { launchId: 'launch-1', stopped: true, clean: true, tries: 0 },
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

test('review 17: a wake after restart pauses before another launch', () => {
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
  const afterRestart = go(r, { type: 'restarted' }).record;
  const afterHeartbeat = { ...afterRestart, beatDue: false, step: null };
  const next = go(afterHeartbeat, {
    type: 'want',
    want: 'run',
    by: 'docket',
    reason: 'Review done',
  });
  assert.notEqual(next.action?.kind, 'launch');
  assert.ok(next.next >= NOW + 10 * MIN);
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
    told: true,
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

test('review minor: a new generation keeps launchedEver', () => {
  const r = claimed({
    create: 'done',
    seen: 'absent',
    absentSince: NOW - 3 * MIN,
    seenAt: NOW,
    reserved: false,
    deletedAccepted: true,
    launchedEver: true,
  });
  assert.equal(go(r).record.launchedEver, true);
});
