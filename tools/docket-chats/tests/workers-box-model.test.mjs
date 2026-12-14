import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideBox } from '../lib/workers/box-state.mjs';

// Independent faults used to check this test in scratch copies:
// 1 old exit/origin proof survives launch -> live-process/unsafe-work deletion.
// 2 unknown create is issued twice -> one-create-intent/slot-cap rule.
// 3 successful delete is treated as absence -> real-absence/slot rule.
// 4 stop is skipped -> live-process deletion or bounded-settlement rule.
// 5 wake launches after cancel -> cancellation/no-two-agents rule.
// 6 a report key is reused with a changed body -> immutable-report rule.
// 7 a slot is released before absence -> real-absence/slot rule.
// 8 a saved wake is discarded on load -> accepted-wake/liveness rule.
// 9 unknown create is abandoned after five minutes -> thirty-minute absence rule.
// 10 givenUpCreate is dropped -> durable-tombstone/late-orphan rule.

const name = 'docket-dp--model';
const dispatchId = 'dp_model';
const copy = (value) => JSON.parse(JSON.stringify(value));

function seedRecord() {
  return {
    version: 1,
    dispatchId,
    provider: 'fake',
    name,
    phase: 'claiming',
    want: 'running',
    generation: 0,
    mayWork: false,
    setupDone: false,
    credentialRestored: false,
    remoteExit: 'unknown',
    origin: 'unknown',
    presence: 'absent',
    action: null,
    awaits: ['pulse'],
    createdBody: { dispatch_id: dispatchId, event: 'created', box_name: name },
    deletedBody: { dispatch_id: dispatchId, event: 'deleted', box_name: name, box_hours: 0 },
    endBody: { outcome: 'ended', reason: 'Done' },
  };
}
class World {
  constructor(words, crash = 'none') {
    this.crash = crash;
    this.now = 1_000_000;
    this.disk = JSON.stringify(seedRecord());
    this.boxes = new Map();
    this.pendingCreate = false;
    this.createdEver = false;
    this.absenceProof = false;
    this.unknownEndAt = null;
    this.createUnknown = false;
    this.firstAbsentAt = null;
    this.lastAbsentAt = null;
    this.appearedSinceUnknown = false;
    this.givenUpAt = null;
    this.givenUpInfo = null;
    this.lateAppearedAt = null;
    this.adoptable = false;
    this.everLaunched = false;
    this.createCalls = new Map();
    this.nextFlavor = new Map();
    this.attemptedReports = new Map();
    this.actionNumber = 0;
    this.agents = new Set();
    this.command = false;
    this.work = 'clean';
    this.origin = true;
    this.docket = {
      claim: false,
      cap: 1,
      slots: 0,
      reports: new Map(),
      lease: true,
      lost: false,
      reassigned: false,
      canceled: false,
      ownerStop: false,
      wakeAccepted: false,
      wakeSatisfied: false,
      ended: false,
    };
    this.steps = [];
    this.faults = [];
    this.actionCount = new Map();
    this.crashed = false;
    this.needsReconcile = false;
  }
  get record() {
    return JSON.parse(this.disk);
  }
  save(record) {
    this.disk = JSON.stringify(record);
  }
  trace(label) {
    this.steps.push(label);
  }
  fail(rule) {
    if (!this.faults.includes(rule)) this.faults.push(rule);
  }
  exists() {
    return this.boxes.has(name);
  }
  alive() {
    return this.agents.size > 0 || this.command;
  }
  tombstone() {
    const t = this.record.givenUpCreate;
    const info = this.givenUpInfo ?? {
      generation: this.record.generation ?? 0,
      attempt: this.createCalls.get(this.record.generation ?? 0),
      endAt: this.unknownEndAt,
    };
    return (
      t?.provider === 'fake' &&
      t.name === name &&
      t.generation === info.generation &&
      t.attempt === info.attempt &&
      t.at >= info.endAt + 30 * 60_000 &&
      t.at <= this.now
    );
  }
  lateOrphan() {
    return (
      this.givenUpAt != null &&
      this.lateAppearedAt > this.givenUpAt &&
      this.givenUpInfo.proven &&
      this.givenUpInfo.neverLaunched &&
      this.tombstone()
    );
  }
  check() {
    const r = this.record;
    if (this.docket.slots > this.docket.cap) this.fail('slot cap');
    if (this.givenUpAt != null && !this.tombstone()) this.fail('given-up create tombstone dropped');
    if (this.docket.slots === 0 && this.exists() && !this.lateOrphan())
      this.fail('slot freed while box exists');
    if (r.slotReleased && this.exists() && !this.lateOrphan())
      this.fail('record releases slot while box exists');
    if (this.agents.size > 1) this.fail('two live agents on ticket');
    if (
      this.docket.ownerStop &&
      !this.docket.canceled &&
      !this.docket.reassigned &&
      !this.docket.ended &&
      r.want === 'running'
    )
      this.fail('owner stop lost park');
    if (this.docket.wakeAccepted && this.agents.size) this.docket.wakeSatisfied = true;
    if (
      this.docket.wakeAccepted &&
      r.phase === 'closed' &&
      !r.wakePending &&
      !this.docket.wakeSatisfied
    )
      this.fail('accepted wake silently closed');
  }
  decide(event) {
    this.trace(
      `event:${event.type}${event.outcome ? ':' + event.outcome : event.state ? ':' + event.state : event.presence ? ':' + event.presence : ''}`,
    );
    const before = this.record;
    const frozen = copy(before);
    const answer = decideBox(before, event);
    assert.deepEqual(before, frozen, 'decision mutated saved input');
    assert.deepEqual(answer, decideBox(frozen, event), 'decision has hidden state');
    this.save(answer.record);
    this.check();
    return answer.action ?? answer.record.action;
  }
  external(word) {
    this.trace(`world:${word}`);
    const d = this.docket;
    const faults = {
      create_late: ['create', 'late'],
      create_timeout: ['create', 'timeout'],
      create_fail: ['create', 'fail'],
      list_cutoff: ['list', 'cutoff'],
      list_failed: ['list', 'failed'],
      stop_unknown: ['stop', 'unknown'],
      report_refused: ['report', 'refused'],
      delete_unknown: ['delete', 'unknown'],
      proof_unreadable: ['prove_work', 'unreadable'],
    };
    if (faults[word]) this.nextFlavor.set(...faults[word]);
    if (word === 'wait_31m') this.now += 31 * 60_000;
    if (word === 'late_create' && this.pendingCreate) {
      this.now += 1;
      this.boxes.set(name, { born: this.now });
      this.lateAppearedAt = this.now;
      this.adoptable = false;
      this.appearedSinceUnknown = true;
      this.createdEver = true;
      this.absenceProof = false;
      this.work = 'clean';
      this.origin = true;
      this.pendingCreate = false;
    }
    if (word === 'dirty' && this.exists()) this.work = 'dirty';
    if (word === 'unpushed' && this.exists()) {
      this.work = 'unpushed';
      this.origin = false;
    }
    if (word === 'push' && this.exists()) {
      this.work = 'clean';
      this.origin = true;
    }
    if (word === 'command' && this.agents.size) this.command = true;
    if (word === 'command_exit') this.command = false;
    if (word === 'lost') {
      d.lost = true;
      d.lease = false;
      d.wakeAccepted = false;
      this.decide({ type: 'custody_refused' });
    }
    if (word === 'reassigned') {
      d.reassigned = true;
      d.lease = false;
      this.decide({ type: 'custody_refused' });
    }
    if (word === 'cancel') {
      d.canceled = true;
      this.decide({ type: 'end' });
    }
    if (word === 'park') {
      d.ownerStop = true;
      this.decide({ type: 'park' });
    }
    if (word === 'wake' && ['closed', 'kept', 'deleting', 'settling'].includes(this.record.phase)) {
      if (!d.canceled && !d.reassigned && !d.ended && !d.lost) {
        d.ownerStop = false;
        d.wakeAccepted = true;
      }
      this.decide({ type: 'wake' });
    }
    if (word === 'agent_exit') {
      this.agents.clear();
      this.decide({ type: 'agent_exited' });
    }
    if (word === 'restart') this.decide({ type: 'agent_exited' });
    if (word === 'link_lost') this.decide({ type: 'link_lost' });
    if (word === 'end') this.decide({ type: 'end' });
    if (word === 'requeue') this.decide({ type: 'requeue', body: { reason: 'create timeout' } });
    this.check();
  }
  action(action, flavor) {
    const kind = action?.kind;
    if (!kind) return false;
    this.trace(`action:${kind}${flavor ? ':' + flavor : ''}`);
    this.actionCount.set(kind, (this.actionCount.get(kind) ?? 0) + 1);
    this.actionNumber++;
    const [crashPoint, crashIndex] = this.crash.split(':');
    const crashNow = !this.crashed && this.actionNumber === Number(crashIndex ?? 1);
    const r = this.record;
    if (crashPoint === 'before' && crashNow) {
      this.crashed = true;
      this.trace('crash:before');
      return true;
    }
    let event = { type: 'result', outcome: 'done', now: this.now };
    if (kind === 'claim') {
      if (flavor === 'refused' || !this.docket.lease) event.outcome = 'not_done';
      else if (!this.docket.claim) {
        this.docket.claim = true;
        this.docket.slots++;
        this.createdEver = false;
        this.absenceProof = false;
        this.createUnknown = false;
        this.everLaunched = false;
      }
      if (flavor === 'unknown' && this.docket.lease) event.outcome = 'unknown';
    } else if (kind === 'create') {
      if (this.lateOrphan()) this.fail('late orphan recreated without adoption');
      const count = (this.createCalls.get(r.generation ?? 0) ?? 0) + 1;
      this.createCalls.set(r.generation ?? 0, count);
      if (count > 1) this.fail('create repeated before reconciliation');
      if (flavor === 'fail') event.outcome = 'not_done';
      else if (flavor === 'timeout' || flavor === 'late') {
        event.outcome = 'unknown';
        this.pendingCreate = flavor === 'late';
        this.createUnknown = true;
        this.unknownEndAt = this.now;
        this.firstAbsentAt = null;
        this.lastAbsentAt = null;
        this.appearedSinceUnknown = false;
      } else if (!this.exists()) {
        this.boxes.set(name, { born: this.now });
        this.createdEver = true;
        this.absenceProof = false;
        this.work = 'clean';
        this.origin = true;
      }
    } else if (kind === 'launch') {
      if (!this.exists()) this.fail('launch without box');
      if (this.givenUpAt != null && this.lateAppearedAt > this.givenUpAt) {
        if (!this.lateOrphan() || !this.adoptable || this.docket.slots === 0)
          this.fail('late box used without adoption proof');
        else {
          this.givenUpAt = null;
          this.givenUpInfo = null;
        }
      }
      if (
        this.docket.canceled ||
        this.docket.reassigned ||
        this.docket.ownerStop ||
        this.docket.lost
      )
        this.fail('forbidden agent launch');
      this.everLaunched = true;
      this.agents.add(`${r.generation ?? 0}-${this.actionCount.get(kind)}`);
      this.work = flavor === 'clean' ? 'clean' : 'unpushed';
      this.origin = flavor === 'clean';
    } else if (kind === 'stop') {
      if (flavor === 'unknown') event.outcome = 'unknown';
      else {
        this.agents.clear();
        this.command = false;
      }
    } else if (kind === 'confirm_exit') {
      event = {
        type: 'exit',
        state: flavor === 'unreadable' ? 'unknown' : this.alive() ? 'running' : 'confirmed',
        now: this.now,
      };
    } else if (kind === 'prove_work') {
      event = {
        type: 'work',
        state:
          flavor === 'unreadable'
            ? 'unknown'
            : this.work === 'clean' && this.origin
              ? 'safe'
              : 'unsafe',
        now: this.now,
      };
    } else if (kind === 'delete') {
      if (this.alive()) this.fail('deleted while agent process lives');
      if (this.exists() && (this.work !== 'clean' || !this.origin))
        this.fail('deleted work absent from origin');
      if (flavor === 'unknown') event.outcome = 'unknown';
      else if (flavor === 'fail') event.outcome = 'not_done';
      else {
        this.boxes.delete(name);
        this.absenceProof = false;
      }
    } else if (kind === 'list') {
      event = {
        type: 'list',
        presence:
          flavor === 'cutoff' || flavor === 'failed'
            ? 'unknown'
            : this.exists()
              ? 'present'
              : 'absent',
        now: this.now,
      };
      if (event.presence === 'absent') this.absenceProof = true;
      if (event.presence === 'present' && this.lateOrphan() && this.docket.slots)
        this.adoptable = true;
      if (
        this.unknownEndAt != null &&
        event.presence === 'absent' &&
        this.now >= this.unknownEndAt
      ) {
        this.firstAbsentAt ??= this.now;
        this.lastAbsentAt = this.now;
      }
    } else if (kind === 'report') {
      const pending = r.pendingReport;
      if (!pending?.key || !pending?.body) this.fail('report lacks durable key/body');
      else {
        if (
          pending.body.box_hours != null &&
          pending.body.box_hours > (this.now - 1_000_000) / 3_600_000
        )
          this.fail('box hours exceed elapsed time');
        const attempted = { kind: pending.kind, generation: r.generation ?? 0, body: pending.body };
        const prior = this.attemptedReports.get(pending.key);
        if (prior && JSON.stringify(prior) !== JSON.stringify(attempted))
          this.fail('report key changed body');
        this.attemptedReports.set(pending.key, copy(attempted));
        const refused = flavor === 'refused' || (!this.docket.lease && pending.kind !== 'deleted');
        if (!refused) {
          this.docket.reports.set(pending.key, copy(pending.body));
          if (pending.kind === 'deleted') {
            if (this.exists()) this.fail('deleted report while box exists');
            if (this.createdEver && !this.absenceProof)
              this.fail('deleted report without complete absence proof');
            if (this.createUnknown && !this.everLaunched) {
              const proven =
                !this.appearedSinceUnknown &&
                this.firstAbsentAt >= this.unknownEndAt &&
                this.lastAbsentAt >=
                  Math.max(this.unknownEndAt, this.firstAbsentAt) + 30 * 60_000 &&
                this.now >= this.unknownEndAt + 30 * 60_000;
              if (!proven) this.fail('unknown create freed before thirty-minute absence proof');
              this.givenUpAt = this.now;
              this.givenUpInfo = {
                generation: r.generation ?? 0,
                attempt: this.createCalls.get(r.generation ?? 0),
                endAt: this.unknownEndAt,
                neverLaunched: true,
                proven,
              };
              if (!this.tombstone()) this.fail('unknown create freed without tombstone');
            }
            this.docket.slots = 0;
            this.docket.claim = false;
          }
        }
      }
      event = {
        type: 'report',
        status:
          flavor === 'refused' || (!this.docket.lease && pending?.kind !== 'deleted')
            ? 'refused'
            : 'accepted',
        now: this.now,
      };
    } else if (kind === 'end_dispatch' || kind === 'requeue_dispatch') {
      this.docket.ended = true;
      if (this.docket.wakeAccepted) this.docket.wakeSatisfied = true;
    } else if (kind === 'release_run') {
      this.docket.lease = false;
    } else if (
      ['reach', 'setup', 'restore', 'snapshot', 'bridge', 'provider_stop'].includes(kind)
    ) {
      if (flavor === 'fail') event.outcome = 'not_done';
      if (flavor === 'unknown') event.outcome = 'unknown';
    } else this.fail(`unmodeled action ${kind}`);
    this.check();
    if (crashPoint === 'during' && crashNow) {
      this.crashed = true;
      this.needsReconcile = true;
      this.trace('crash:during');
      return true;
    }
    this.decide(event);
    if (crashPoint === 'after' && crashNow) {
      this.crashed = true;
      this.trace('crash:after');
    }
    return true;
  }
  step(flavor = '') {
    const r = this.record;
    if (this.needsReconcile && r.action) {
      this.needsReconcile = false;
      const kind = r.action.kind;
      this.trace(`reload:${kind}`);
      if (kind === 'create' && this.exists())
        this.decide({ type: 'list', presence: 'present', now: this.now });
      else if (kind === 'create') {
        this.createUnknown = true;
        this.unknownEndAt = this.now;
        this.decide({ type: 'result', outcome: 'unknown', now: this.now });
      } else if (kind === 'delete' && !this.exists()) {
        this.absenceProof = true;
        this.decide({ type: 'list', presence: 'absent', now: this.now });
      } else if (kind === 'delete')
        this.decide({ type: 'result', outcome: 'unknown', now: this.now });
      else if (kind === 'launch')
        this.decide({
          type: 'result',
          outcome: this.agents.size ? 'done' : 'unknown',
          now: this.now,
        });
      else if (kind === 'stop')
        this.decide({ type: 'exit', state: this.alive() ? 'unknown' : 'confirmed', now: this.now });
      else if (kind === 'claim')
        this.decide({
          type: 'result',
          outcome: this.docket.claim ? 'done' : 'unknown',
          now: this.now,
        });
      else if (kind === 'report')
        this.decide({
          type: 'report',
          status: this.docket.reports.has(r.pendingReport?.key) ? 'accepted' : 'refused',
          now: this.now,
        });
      else this.decide({ type: 'result', outcome: 'unknown', now: this.now });
      return true;
    }
    if (r.action) {
      const chosen = flavor || this.nextFlavor.get(r.action.kind) || '';
      this.nextFlavor.delete(r.action.kind);
      return this.action(r.action, chosen);
    }
    this.now += 60_000;
    const result = this.decide({ type: 'pulse', now: this.now });
    if (result) {
      const chosen = flavor || this.nextFlavor.get(result.kind) || '';
      this.nextFlavor.delete(result.kind);
      return this.action(result, chosen);
    }
    return false;
  }

  settle(limit = 90, flavor = '') {
    let inert = 0;
    for (let i = 0; i < limit; i++) {
      const before = this.disk;
      this.step(flavor);
      if (this.faults.length) return;
      const r = this.record;
      if (r.phase === 'running' || r.phase === 'closed' || r.phase === 'kept') return;
      inert = this.disk === before ? inert + 1 : 0;
      if (inert >= 4 && !r.nextDueAt) break;
      if (r.nextDueAt && this.now < r.nextDueAt) this.now = r.nextDueAt;
    }
    if (!['running', 'closed', 'kept'].includes(this.record.phase))
      this.fail('calm world did not settle');
  }
}

function run(words, crash = 'none') {
  const w = new World(words, crash);
  for (const word of words) {
    if (word === 'tick') {
      w.step();
      continue;
    }
    w.external(word);
    if (w.faults.length) break;
    for (let j = 0; j < 7; j++) {
      if (!w.step()) break;
      if (w.faults.length) break;
    }
    if (w.faults.length) break;
  }
  if (!w.faults.length) w.settle();
  if (!w.faults.length && w.record.phase === 'kept' && !w.record.wakePending) {
    for (let i = 0; i < 5; i++) {
      w.now += 3_600_000;
      const action = w.decide({ type: 'pulse', now: w.now });
      if (
        ['reach', 'setup', 'restore', 'launch', 'stop', 'confirm_exit', 'prove_work'].includes(
          action?.kind,
        )
      )
        w.fail('kept box contacted by SSH timer');
      if (action?.kind === 'list') w.action(action, '');
    }
  }
  if (
    w.docket.wakeAccepted &&
    !w.docket.wakeSatisfied &&
    !w.faults.length &&
    ['closed', 'kept'].includes(w.record.phase)
  )
    w.fail('accepted wake has no running agent or reported end');
  return w;
}

function* exhaustive(alphabet, depth, prefix = []) {
  yield prefix;
  if (prefix.length === depth) return;
  for (const word of alphabet) yield* exhaustive(alphabet, depth, [...prefix, word]);
}

function random(seed) {
  let x = seed >>> 0;
  return () => ((x ^= x << 13), (x ^= x >>> 17), (x ^= x << 5), (x >>> 0) / 2 ** 32);
}

function shortestFailure(sequence, crash, rule) {
  let best = sequence;
  for (let width = Math.floor(best.length / 2); width >= 1; width = Math.floor(width / 2)) {
    for (let at = 0; at + width <= best.length; at++) {
      const candidate = [...best.slice(0, at), ...best.slice(at + width)];
      if (run(candidate, crash).faults.includes(rule)) {
        best = candidate;
        at = -1;
      }
    }
  }
  return best;
}

test('box model: sequences, crashes, and eventual calm', () => {
  const seed = Number(process.env.BOX_MODEL_SEED ?? 0x449278);
  const quick = process.env.BOX_MODEL_QUICK === '1';
  const alphabet = [
    'tick',
    'park',
    'wake',
    'end',
    'requeue',
    'cancel',
    'lost',
    'reassigned',
    'restart',
    'agent_exit',
    'unpushed',
    'push',
    'command',
    'command_exit',
    'late_create',
    'create_late',
    'create_timeout',
    'create_fail',
    'list_cutoff',
    'list_failed',
    'stop_unknown',
    'report_refused',
    'delete_unknown',
    'proof_unreadable',
  ];
  const cases = [...exhaustive(['tick', 'park', 'wake', 'cancel', 'unpushed'], quick ? 2 : 3)];
  const focused = [
    ['create_late', 'late_create', 'tick', 'park'],
    ['create_late', 'wait_31m', 'late_create'],
    ['create_late', 'agent_exit'],
    ['create_late', 'end'],
    ['create_late', 'requeue'],
    ['park', 'create_fail', 'wake'],
    ['create_timeout', 'list_cutoff', 'late_create', 'tick'],
    ['create_timeout', 'tick'],
    ['create_timeout', 'requeue', 'tick'],
    ['create_fail', 'tick'],
    ['tick', 'report_refused', 'park', 'tick'],
    ['tick', 'command', 'park', 'push', 'end'],
    ['tick', 'restart', 'push', 'park'],
    ['tick', 'command', 'agent_exit', 'park'],
    ['tick', 'lost', 'push', 'end'],
    ['tick', 'park', 'wake', 'cancel'],
    ['tick', 'stop_unknown', 'park', 'end'],
    ['tick', 'proof_unreadable', 'park', 'end'],
    ['tick', 'push', 'park', 'delete_unknown', 'end'],
    ['tick', 'command', 'park', 'push', 'end', 'wake', 'park'],
  ];
  cases.push(...focused);
  const next = random(seed);
  for (let i = 0; i < (quick ? 20 : 100); i++) {
    const words = [];
    for (let j = 0; j < 25; j++) words.push(alphabet[Math.floor(next() * alphabet.length)]);
    cases.push(words);
  }
  const failures = new Map();
  const crashCases = ['none', 'before:1', 'during:1', 'after:1'];
  for (const crash of crashCases) {
    for (const sequence of cases) {
      const world = run(sequence, crash);
      for (const rule of world.faults) {
        const old = failures.get(rule);
        if (!old || sequence.length < old.sequence.length) failures.set(rule, { sequence, crash });
      }
    }
  }
  for (const sequence of focused) {
    for (let index = 2; index <= (quick ? 10 : 18); index++) {
      for (const point of ['before', 'during', 'after']) {
        const crash = `${point}:${index}`;
        const world = run(sequence, crash);
        for (const rule of world.faults) {
          const old = failures.get(rule);
          if (!old || sequence.length < old.sequence.length)
            failures.set(rule, { sequence, crash });
        }
      }
    }
  }
  if (failures.size) {
    const lines = [];
    for (const [rule, { sequence, crash }] of failures) {
      const smallest = shortestFailure(sequence, crash, rule);
      const replay = run(smallest, crash);
      lines.push(
        `rule=${rule} crash=${crash} shortest=${JSON.stringify(smallest)} trace=${JSON.stringify(replay.steps.slice(0, 45))}`,
      );
    }
    assert.fail(`seed=${seed}\n${lines.join('\n')}`);
  }
});
