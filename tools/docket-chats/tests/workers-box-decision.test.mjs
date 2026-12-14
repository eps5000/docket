import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOX_PHASES, BOX_EVENT_TYPES, decideBox } from '../lib/workers/box-state.mjs';

const phases = [
  'claiming',
  'creating',
  'preparing',
  'running',
  'stopping',
  'kept',
  'deleting',
  'settling',
  'closed',
];
const eventTypes = [
  'pulse',
  'result',
  'list',
  'exit',
  'work',
  'report',
  'wake',
  'park',
  'end',
  'requeue',
  'agent_exited',
  'custody_refused',
  'link_lost',
];

function variants(type) {
  if (type === 'pulse') return [{ type, now: 1_000_000 }];
  if (type === 'result')
    return ['done', 'not_done', 'unknown'].map((outcome) => ({ type, outcome }));
  if (type === 'list')
    return ['present', 'absent', 'unknown'].map((presence) => ({ type, presence }));
  if (type === 'exit') return ['confirmed', 'running', 'unknown'].map((state) => ({ type, state }));
  if (type === 'work') return ['safe', 'unsafe', 'unknown'].map((state) => ({ type, state }));
  if (type === 'report') return ['accepted', 'refused'].map((status) => ({ type, status }));
  return [{ type }];
}

function record(phase, mayWork, remoteExit, origin) {
  return {
    version: 1,
    dispatchId: 'dp_test',
    claimAttempt: 'attempt-a',
    generation: 0,
    provider: 'fake',
    name: 'docket-dp--test',
    phase,
    want: 'parked',
    mayWork,
    setupDone: true,
    credentialRestored: true,
    remoteExit,
    origin,
    presence: 'present',
    deletedReportAccepted: false,
    slotReleased: false,
    action: null,
    awaits: ['pulse'],
  };
}

test('every phase and event variant preserves delete, slot and wake-source invariants', () => {
  assert.deepEqual(BOX_PHASES, phases);
  assert.deepEqual(BOX_EVENT_TYPES, eventTypes);
  let pairs = 0;
  for (const phase of BOX_PHASES)
    for (const type of BOX_EVENT_TYPES)
      for (const event of variants(type))
        for (const mayWork of [false, true])
          for (const remoteExit of ['confirmed', 'unknown'])
            for (const origin of ['safe', 'unsafe', 'unknown']) {
              const before = record(phase, mayWork, remoteExit, origin);
              const frozen = structuredClone(before);
              const first = decideBox(before, event);
              const second = decideBox(before, event);
              assert.deepEqual(before, frozen, `${phase}/${type} mutated its input`);
              assert.deepEqual(first, second, `${phase}/${type} depends on hidden state`);
              assert.equal(Array.isArray(first.action) && first.action.length > 1, false);
              if (first.action?.kind === 'delete')
                assert.ok(
                  !before.mayWork ||
                    (first.record.remoteExit === 'confirmed' && first.record.origin === 'safe'),
                  `${phase}/${type} deleted without proof`,
                );
              if (first.record.slotReleased)
                assert.ok(
                  first.record.presence === 'absent' && first.record.deletedReportAccepted,
                  `${phase}/${type} freed an unconfirmed box slot`,
                );
              if (first.record.phase !== 'closed')
                assert.ok(
                  first.action || first.record.nextDueAt || first.record.awaits?.length,
                  `${phase}/${type} has no action, timer or external wake`,
                );
              pairs++;
            }
  assert.ok(pairs > 1_000);
});

test('a parked safe box can be deleted, while a wake during deletion stays pending', () => {
  const safe = record('kept', true, 'confirmed', 'safe');
  const deleteDecision = decideBox(safe, { type: 'work', state: 'safe' });
  assert.equal(deleteDecision.record.phase, 'deleting');
  const wakeDecision = decideBox(
    { ...safe, phase: 'deleting', action: { kind: 'delete' } },
    { type: 'wake' },
  );
  assert.equal(wakeDecision.record.wakePending, true);
  assert.notEqual(wakeDecision.action?.kind, 'launch');
});

test('unknown create waits for complete absence across thirty minutes and a deleted acknowledgement', () => {
  const started = {
    ...record('creating', false, 'unknown', 'unknown'),
    createStarted: true,
    createAttempt: 1,
    createOutcomeUnknown: true,
    createEndedAt: 1_000_000,
    presence: 'unknown',
    deletedBody: { event: 'deleted', box_hours: 0 },
  };
  const first = decideBox(started, { type: 'list', presence: 'absent', now: 1_000_000 });
  assert.equal(first.record.phase, 'creating');
  assert.notEqual(first.action?.kind, 'create');
  const waiting = decideBox(first.record, { type: 'pulse', now: 1_060_000 });
  assert.equal(waiting.action?.kind, 'list');
  const final = decideBox(waiting.record, {
    type: 'list',
    presence: 'absent',
    now: 1_000_000 + 30 * 60_000,
  });
  assert.equal(final.record.phase, 'settling');
  assert.deepEqual(final.record.givenUpCreate, {
    provider: 'fake',
    name: 'docket-dp--test',
    generation: 0,
    attempt: 1,
    at: 1_000_000 + 30 * 60_000,
  });
  assert.equal(final.action?.kind, 'report');
  assert.equal(final.record.slotReleased, false);
  const accepted = decideBox(final.record, { type: 'report', status: 'accepted' });
  assert.equal(accepted.record.slotReleased, true);
});

test('unknown SSH contact retries with pauses then keeps the box without SSH polling', () => {
  let r = { ...record('stopping', true, 'unknown', 'unknown'), action: { kind: 'stop' } };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const failed = decideBox(r, { type: 'result', outcome: 'unknown', now: 1000 * attempt });
    r = failed.record;
    if (attempt < 3) {
      assert.equal(failed.action, undefined);
      assert.equal(decideBox(r, { type: 'pulse', now: r.nextDueAt - 1 }).action, undefined);
      const retry = decideBox(r, { type: 'pulse', now: r.nextDueAt });
      assert.equal(retry.action?.kind, 'stop');
      r = retry.record;
    }
  }
  assert.equal(r.phase, 'kept');
  const pulse = decideBox(r, { type: 'pulse', now: 1_000_000 });
  assert.equal(pulse.action?.kind, 'release_run');
  assert.notEqual(pulse.action?.kind, 'stop');
});
