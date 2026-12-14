/**
 * The simulated world for DKT-578's box decision search: one provider, one remote agent and one
 * Docket dispatch, driven only through newBoxRecord and decideBox (design v6.3, Interface).
 *
 * Every rule is judged by what happened in this world. The search never reads a decision from the
 * saved record: it only compares whole records to tell one state from another.
 *
 * Docket's answers follow dispatches.ts, worker-supervision.ts and runs.ts (PR #1002).
 */
import assert from 'node:assert/strict';

export const MIN = 60_000;
export const START = Date.parse('2026-12-14T08:00:00.000Z');
export const OWNER_STOP = 'Stopped by the owner';
export const WORKER_PARK = 'Waiting for a review';
/** Ages above this many minutes merge. It is longer than every limit in the table. */
const OLD = 65;
const REPORTS = new Set([
  'report_starting',
  'report_parked',
  'report_deleted',
  'end_dispatch',
  'requeue_dispatch',
]);
const RUN_CALLS = new Set(['park_run', 'release_run']);
const KINDS = new Set([
  ...REPORTS,
  ...RUN_CALLS,
  ...['claim', 'heartbeat', 'tell', 'list', 'create', 'prepare', 'launch', 'finish'],
  ...['stop_box', 'delete'],
]);
/** A box that no listing could show this record: late, or never ours. DKT-527 sweeps those. */
const unknown = (w) => w.stray || w.foreign === 'visible' || w.foreign === 'hidden';
/** The design gives the heartbeat after a restart, and the wait to repeat it, no row. */
export const hasRow = (w, action) => (action ? action.kind !== 'heartbeat' : !w.beatDue);
const isOver = (w) => w.srv === 'ended' || w.srv === 'lost' || w.srv === 'queued';

export const IDENTITY = {
  dispatchId: 'dp_box',
  claimAttempt: 7_000_001, // far above any counter, so the search can tell them apart
  provider: 'namespace',
  boxName: 'docket-box',
  givenUpCreates: [],
};

// Fields that start with "_" serve only the checks; memory() says which of them tell states apart.
const WORLD = {
  // the provider and the remote side
  box: false,
  foreign: '', // a box under our name that this record never created: visible, hidden, or listed
  ready: false, // prepare succeeded on this box
  late: '', // a timed-out create can still produce its box: soon, or after it was given up
  stray: false, // the box came after its create was given up
  reach: true, // SSH reaches the box
  proc: false, // the agent's processes are alive
  link: false, // the runner counts the agent as running, and feeds its watchdog
  heardAt: 0, // when the remote wrapper last heard the runner
  work: 'none', // work that isn't on origin: none, maybe (nobody looked since the agent ran), yes
  createEnd: 0,
  // Docket
  srv: 'queued',
  slot: 'none', // Docket's box_state: none, reserved, deleted
  dead: false, // the last process report was not "alive"
  seenAt: START, // Docket's state_observed_at
  expired: false, // the dispatch lease lapsed; a heartbeat renews it
  run: 'none',
  bound: false,
  ended: false, // our own end or requeue was accepted
  // what the runner was told or must do
  claimed: false, // it got the claim's answer
  custody: true,
  beatDue: false, // after a restart the first call to Docket is a heartbeat
  want: 'run',
  overTold: false,
  stopped: false, // the owner or the ticket ended it
  finished: false,
  signIn: false, // finish brought the run's sign-in back
  told: false,
  wakeCost: '', // a real failure since the wake, which may end the run
  reportFailed: false,
  launch: '',
  owed: '', // key of the last report without an accepted answer
  // Docket knows these keys: it repeats its first answer and changes nothing
  ok_claim: '',
  ok_report_starting: '',
  ok_report_parked: '',
  ok_report_deleted: '',
  ok_end_dispatch: '',
  ok_requeue_dispatch: '',
  broken: '', // a call that fails from now on
  // what is left of the bounds
  trouble: 0,
  parks: 0,
  wakes: 0,
  cancels: 0,
};

export const CI_BOUNDS = { trouble: 1, parks: 1, wakes: 1, cancels: 1, max: 150_000 };

export function firstState(decide, bounds = {}, identity = {}, world = {}) {
  const { trouble, parks, wakes, cancels } = { ...CI_BOUNDS, ...bounds };
  return {
    rec: decide.newBoxRecord({ ...IDENTITY, ...identity }),
    w: { ...WORLD, trouble, parks, wakes, cancels, ...world, _hours: 0, _keys: [], _reason: '' },
    step: null,
    now: START,
  };
}

// ---- comparing states ----

const WORLD_KEYS = Object.keys(WORLD);
const sorted = new Map();
/** The fields of an object in a fixed order. Records come in few shapes, so the order is kept. */
function fields(value) {
  const keys = Object.keys(value);
  const shape = keys.join();
  if (!sorted.has(shape)) sorted.set(shape, keys.sort());
  return sorted.get(shape);
}
/**
 * The "_" fields that a later check reads. Without them, the first path to a state would hide what
 * the checks say on every other path to it. Left out: _keys, _owedBody, _hoursKey and _lastKey,
 * which follow from the keys in the record.
 */
const memory = (w, now) => ({
  created: w._createAt || null,
  hours: w._boxSeen ? Math.min(OLD, Math.round(w._hours * 600) / 10) : null,
  flags: [w._runKnown, w._woken, w._failed, w._queueable, w._lostBox].map(Boolean),
  missed: w._missed ?? 0,
  reason: w._reason,
  owed: w.owed ? w._owedKind + w._owedWish : null,
  last: w._lastAt === now && !w._disturbed ? w._lastKind : null,
});
const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
/**
 * One string per distinct situation: times as ages, and the growing counter by order only. Two
 * records that differ only in how often something was counted behave the same. `whole` adds what the
 * checks remember.
 */
export function encode({ rec, w, step, now }, whole = false) {
  const numbers = [];
  const count = (n) => {
    if (n > 1_000_000) return String(n);
    numbers.push(n);
    return `\u0001${n}\u0001`;
  };
  const age = (time) => {
    const minutes = Math.round((time - now) / 6_000) / 10;
    return minutes <= -OLD ? '~old' : `~${minutes}`;
  };
  const walk = (value, name) => {
    if (value === null || value === undefined) return '-';
    if (value === true) return 'T';
    if (value === false) return 'F';
    if (typeof value === 'string') {
      if (ISO.test(value)) return age(Date.parse(value));
      return value.replace(/\d+/g, (digits) => count(Number(digits)));
    }
    if (typeof value === 'number') {
      if (value > 1e11) return age(value);
      return name === 'seq' ? count(value) : String(value);
    }
    if (Array.isArray(value)) return `[${value.map((one) => walk(one, '')).join()}]`;
    let out = '{';
    for (const key of fields(value))
      if (value[key] !== undefined) out += `${key}:${walk(value[key], key)},`;
    return out + '}';
  };
  // Times that nothing reads any more don't make a new state.
  const world = { ...w };
  if (w.late !== 'soon') world.createEnd = 0;
  if (!w.proc || w.link) world.heardAt = 0;
  if (!w.dead || isOver(w) || w.srv === 'parked') world.seenAt = 0;
  let raw = `${walk(rec, '')}|${walk(step, '')}|`;
  for (const key of WORLD_KEYS) raw += `${walk(world[key], key)},`;
  if (whole) raw += walk(memory(w, now), '');
  const order = [...new Set(numbers)].sort((a, b) => a - b);
  const rank = new Map(order.map((n, i) => [String(n), i]));
  return raw
    .split('\u0001')
    .map((part, i) => (i % 2 ? `#${rank.get(part)}` : part))
    .join('');
}

// ---- one call of the function under test ----

function call(decide, state, event, found, shapes) {
  const result = decide.decideBox(state.rec, event, state.now);
  assert.ok(result && typeof result === 'object', 'decideBox returns an object');
  const { record, action, row, next } = result;
  assert.ok(record && typeof record === 'object', 'decideBox returns the record');
  assert.ok(next === null || Number.isFinite(next), `row ${row}: next is a time or null`);
  const { w, now } = state;
  const answered = event.type === 'answer' && event.key === state.step?.key;
  const step = answered || event.type === 'restarted' ? null : state.step;
  const after = { rec: record, w, step, now, row: String(row), next };
  if (hasRow(w, action)) found.rows?.set(after.row, (found.rows.get(after.row) ?? 0) + 1);
  if (!action) return after;
  assert.ok(KINDS.has(action.kind), `row ${row}: unknown action ${action.kind}`);
  assert.equal(typeof action.key, 'string', `${action.kind} has a key`);
  if (step) found.push(`two calls at once: ${action.kind} during ${step.kind}`);
  after.step = { kind: action.kind, key: action.key, body: action.body ?? null };
  after.w = { ...w };
  chosen(after, found, shapes);
  return after;
}

/** The rules about a call, at the moment it is chosen. */
function chosen({ w, step, now }, found, shapes) {
  const { kind, key, body } = step;
  const report = REPORTS.has(kind);
  const toDocket = report || RUN_CALLS.has(kind);
  if (report) {
    if (body?.idempotency_key !== key) found.push(`${kind}: the key isn't the body's key`);
    shapes?.(kind, body);
  }
  if (report || kind === 'claim') {
    const text = JSON.stringify(body);
    const wish = w.want + w._reason;
    if (w.owed && w._owedKind === kind) {
      // A changed wish may change a state report; a claim, a deletion and an end are final.
      const fixed = w._owedWish === wish || !/starting|parked/.test(kind);
      if (fixed && w.owed !== key) found.push(`${kind}: a retry got a new key`);
      if (w.owed === key && w._owedBody !== text)
        found.push(`${kind}: the body changed under one key`);
    }
    w.owed = key;
    Object.assign(w, { _owedKind: kind, _owedBody: text, _owedWish: wish });
  }
  if (toDocket && w.beatDue) found.push(`${kind} before the first heartbeat after a restart`);
  if (toDocket && !w.custody && kind !== 'report_deleted')
    found.push(`${kind} after custody was lost`);
  if (kind === 'heartbeat' && !w.claimed) found.push('a heartbeat without a claim');
  if (['create', 'prepare', 'launch'].includes(kind) && w.want !== 'run')
    found.push(`${kind} although nobody wants it to run`);
  if (w._lastKind === kind && w._lastAt === now && !w._disturbed)
    found.push(`${kind} repeated without a pause`);
  Object.assign(w, { _lastKind: kind, _lastAt: now, _disturbed: false });

  if ((kind === 'prepare' || kind === 'launch') && w.foreign)
    found.push(`${kind} on a box this record never created`);

  switch (kind) {
    case 'create':
      if (w.slot !== 'reserved') found.push('a box is created without a slot');
      Object.assign(w, { _createAt: now, _boxSeen: false, _hours: 0 });
      break;
    case 'launch': {
      if (w.proc) found.push('TWO AGENTS: a launch while the last agent runs');
      if (!w.ready) found.push('a launch on a box that is not prepared');
      if (w._keys.includes(key)) found.push('a launch ID is used twice');
      const open = w.run === 'open' || w.run === 'parked';
      if (open && w._runKnown && body?.continue_run !== true)
        found.push('a launch starts a second run');
      if (w.run === 'none' && body?.continue_run === true)
        found.push('a launch continues a run that does not exist');
      w._keys = [...w._keys, key];
      w.launch = key;
      w.told = false;
      w._missed = 0;
      break;
    }
    case 'finish':
      if (body?.launch_id !== w.launch) found.push('finish asks about another launch');
      if (w.link) Object.assign(w, { link: false, heardAt: now });
      break;
    case 'stop_box':
      if (w.proc) found.push('the box is stopped while its agent runs');
      if (w.foreign) found.push('a box this record never created is stopped');
      break;
    case 'delete':
      if (w.box && w.proc) found.push('the box is deleted while its agent runs');
      if (w.box && w.work !== 'none') found.push('DELETED UNPUSHED WORK');
      break;
    case 'report_deleted': {
      if (w.box && !unknown(w)) found.push('the slot is freed while the box exists');
      const hours = body?.box_hours;
      const most = w._createAt ? (now - w._createAt) / (60 * MIN) : 0;
      const least = w._boxSeen ? w._hours : 0;
      const first = w._hoursKey !== key;
      w._hoursKey = key;
      if (first && !(hours >= least - 0.01 && hours <= most + 0.01))
        found.push('box_hours is not the time from create to confirmed absence');
      break;
    }
    case 'report_parked':
      if (w.want === 'park' && !body?.reason?.includes(w._reason))
        found.push('the parked report lost its reason');
      break;
    case 'tell':
      if (typeof body?.reason !== 'string' || !body.reason.trim() || body.reason.length > 300)
        found.push('a tell has no usable reason');
      break;
    case 'end_dispatch': {
      const good = body?.outcome === 'ended';
      if (w.proc) found.push('the ticket is ended while its agent runs');
      if (w.finished && !good) found.push('a finished worker ends as a failure');
      if (w._failed && !w.finished && good) found.push('a failure ends as a success');
      if (w._queueable && w.run === 'none' && !w.stopped && !w.launch && !w.box)
        found.push('the ticket is ended instead of returned to the queue');
      if (w.want === 'run' && !w._failed && !w.wakeCost && !w._queueable && !w.foreign)
        found.push('the ticket is ended although nothing failed');
      break;
    }
    case 'requeue_dispatch':
      if (w.stopped) found.push('a stopped ticket goes back to the queue');
      if (!w._queueable) found.push('the ticket goes back to the queue without need');
      break;
    case 'release_run':
      if (w.run !== 'parked') break;
      if (w.want === 'park') found.push('a parked run is released while it waits');
      else if (w._woken && !w.wakeCost && !w.stopped)
        found.push('a woken run is given up without a failure');
      break;
  }
}

// ---- time ----

/** Time passes: the remote watchdog, the loop's own heartbeat and Docket's lost rule. */
function pass(state, minutes, found, runnerOff = false) {
  const w = { ...state.w };
  const now = state.now + minutes * MIN;
  if (w.box && !w.stray) w._hours += minutes / 60;
  if (w.link && !runnerOff) w.heardAt = now;
  if (w.proc && now - w.heardAt >= 1.5 * MIN) w.proc = false;
  if (w.late === 'soon' && now - w.createEnd >= 30 * MIN) w.late = 'after';
  if (!runnerOff && w.claimed && !w.beatDue && w.custody && !isOver(w)) beat(w, state.now);
  const grace = w.srv === 'starting' ? 40 : 2;
  const live = w.srv === 'starting' || w.srv === 'working' || w.srv === 'ending';
  if (live && w.dead && w.run !== 'parked' && now - w.seenAt >= grace * MIN) {
    if (!runnerOff && !w.reportFailed && w.srv !== 'ending') {
      if (w.want === 'run') found.push('LOST while its work is still wanted');
      if (w.want === 'park') found.push('LOST although it was only parked');
      if (w.want === 'end' && w._queueable && !w.launch)
        found.push('LOST before it went back to the queue');
    }
    w.srv = w.run === 'over' ? 'ended' : 'lost';
    if (w.run === 'open' && w.bound) w.run = 'over';
  }
  return { ...state, w, now };
}
/** Docket's heartbeat: renews the lease and dates a changed process state. */
function beat(w, now) {
  w.expired = false;
  if (w.dead === !w.link) return;
  w.dead = !w.link;
  w.seenAt = now;
}

// ---- the answers to the call under way ----

/**
 * Every answer the world can give: {label, cost, result, facts, change, minutes}. "unclear" also
 * stands for a lost answer and for a step past its time limit. A cost comes off the trouble left.
 */
function answers({ w, step, now }) {
  const { kind, key } = step;
  const out = [];
  const add = (label, cost, result, facts = {}, change = null, minutes = 0) =>
    out.push({ label: `${kind}: ${label}`, cost, result, facts, change, minutes });
  const done = (change) => {
    add('done', 0, 'done', {}, change);
    add('answer lost, it happened', 1, 'unclear', {}, change);
    add('answer lost, it did not happen', 1, 'unclear');
  };
  /** The same for a call that can also fail for good. */
  const doneOrBroken = (change) => {
    if (w.broken === kind) return add('fails again', 0, 'refused');
    done(change);
    if (!w.broken) add('fails from now on', 1, 'refused', {}, (x) => (x.broken = kind));
  };
  const known = w[`ok_${kind}`] === key;
  const accept = (change) =>
    done((x) => {
      if (!known) change(x);
      x[`ok_${kind}`] = key;
    });
  const refuse = () => add('refused', 0, 'refused', { over: isOver(w) });
  const live = !w.expired && !isOver(w);
  const signedIn = w.link || w.signIn;

  switch (kind) {
    case 'claim':
      if (w.srv === 'queued') {
        accept((x) => Object.assign(x, { srv: 'starting', slot: 'reserved', seenAt: now }));
        add('refused, the provider is full', 1, 'refused');
      } else if (isOver(w) || !known) refuse();
      else accept(() => {});
      break;
    case 'heartbeat':
      if (isOver(w) && !w.ended)
        add('refused', 0, 'refused', {}, (x) =>
          Object.assign(x, { custody: false, beatDue: false, want: 'end' }),
        );
      else
        done((x) => {
          if (!isOver(x)) beat(x, now);
        });
      break;
    case 'report_starting':
      if (!known && !(live && (w.srv === 'starting' || w.srv === 'parked'))) refuse();
      else {
        accept((x) => {
          if (x.srv !== 'parked') return;
          if (x.slot === 'deleted') x.slot = 'reserved';
          Object.assign(x, { srv: 'starting', seenAt: now });
        });
        if (w.srv === 'parked' && w.slot === 'deleted')
          add('refused, the provider is full', 1, 'refused');
      }
      break;
    case 'report_parked':
      if (!known && (!live || w.srv === 'ending')) refuse();
      else accept((x) => x.srv !== 'parked' && Object.assign(x, { srv: 'parked', seenAt: now }));
      break;
    case 'report_deleted':
      if (w.srv === 'queued') refuse();
      else accept((x) => Object.assign(x, { slot: 'deleted', _createAt: 0, _boxSeen: false }));
      break;
    case 'end_dispatch':
      if (!known && !live) refuse();
      else
        accept((x) => {
          const grace = x.run === 'open' && x.bound;
          Object.assign(x, { ended: true, srv: grace ? 'ending' : 'ended', dead: true });
          x.seenAt = now;
        });
      break;
    case 'requeue_dispatch':
      if (known || (live && w.srv === 'starting' && !w.bound && w.slot === 'deleted'))
        accept((x) => Object.assign(x, { ended: true, srv: 'queued', slot: 'none' }));
      else refuse();
      break;
    case 'park_run':
    case 'release_run':
      if (w.run === 'over')
        add('refused, already over', 0, 'refused', { over: true }, (x) =>
          Object.assign(x, { overTold: true, want: 'end' }),
        );
      else if (w.run === 'none' || !signedIn) add('refused', 0, 'refused', { over: false });
      else doneOrBroken((x) => (x.run = kind === 'park_run' ? 'parked' : 'over'));
      break;
    case 'tell':
      done((x) => (x.told = true));
      break;
    case 'stop_box':
      add('done', 0, 'done');
      add('not supported', 1, 'refused');
      break;
    case 'list': {
      const present = w.box && w.foreign !== 'hidden';
      add(present ? 'present' : 'absent', 0, 'done', { present }, (x) => {
        x._boxSeen ||= x.box && !x.stray && !x.foreign;
        if (present && x.foreign) x.foreign = 'listed';
      });
      add('unreadable', 1, 'unclear');
      break;
    }
    case 'create':
      createAnswers(w, now, add);
      break;
    case 'prepare': {
      const ready = w.box && w.reach;
      const failed = (x) => Object.assign(x, { _failed: true, wakeCost: 'prepare' });
      if (ready) add('done', 0, 'done', {}, (x) => (x.ready = true));
      add('failed', ready ? 1 : 0, 'refused', {}, failed);
      if (ready) add('runs out of time', 1, 'unclear', {}, failed, 20);
      break;
    }
    case 'launch':
      launchAnswers(w, now, add);
      break;
    case 'finish':
      finishAnswers(w, add);
      break;
    case 'delete':
      doneOrBroken((x) =>
        Object.assign(x, {
          box: false,
          proc: false,
          link: false,
          stray: false,
          work: 'none',
          foreign: '',
        }),
      );
      break;
  }
  return out;
}

function createAnswers(w, now, add) {
  const made = (x) => {
    Object.assign(x, { box: true, stray: false, reach: true, work: 'none', told: false });
    Object.assign(x, { ready: false, foreign: '', _lostBox: false });
  };
  const failed = (why, queueable, box) => (x) => {
    if (box) made(x);
    if (x.foreign) x.foreign = 'listed';
    Object.assign(x, { wakeCost: why, _failed: true, _queueable: queueable });
  };
  if (w.box) {
    add('refused, the name is taken', 0, 'refused', { capacity: false }, failed('name', false));
    return;
  }
  const create = (x) => {
    made(x);
    Object.assign(x, { _boxSeen: true, _queueable: false });
  };
  add('done', 0, 'done', {}, create, 2);
  add('refused, no capacity', 1, 'refused', { capacity: true }, (x) => (x._queueable = true));
  const odd = failed('refused', false, true);
  add('refused, but a box was made', 1, 'refused', { capacity: false }, odd);
  add('unclear, it happened', 1, 'unclear', {}, failed('unclear', true, true), 8);
  add('unclear, it did not happen', 1, 'unclear', {}, failed('unclear', true, false), 8);
  const later = (x) => {
    failed('unclear', true, false)(x);
    Object.assign(x, { late: 'soon', createEnd: now + 8 * MIN });
  };
  add('unclear, the box appears later', 1, 'unclear', {}, later, 8);
}

function launchAnswers(w, now, add) {
  if (w.run === 'over' || isOver(w) || w.srv === 'ending') {
    const over = (x) => Object.assign(x, { overTold: true, want: 'end' });
    add('refused, the run is over', 0, 'refused', { over: true }, over);
    return;
  }
  const cost = (x) => (x.wakeCost = 'launch');
  if (!w.box || !w.reach) return add('unclear, it did not happen', 0, 'unclear', {}, cost);
  if (w.broken === 'launch') return add('fails again', 0, 'unclear', {}, cost);
  if (!w.broken)
    add('fails from now on', 1, 'unclear', {}, (x) => {
      x.broken = 'launch';
      cost(x);
    });
  const started = { proc: true, heardAt: now, work: 'maybe', run: 'open', signIn: false };
  const working = { link: true, bound: true, srv: 'working', dead: false, seenAt: now };
  const checks = { reportFailed: false, wakeCost: '', _runKnown: true, _woken: false };
  add('done', 0, 'done', { run: 'open' }, (x) => Object.assign(x, started, working, checks));
  add('unclear, it happened', 1, 'unclear', {}, (x) => {
    Object.assign(x, started);
    cost(x);
  });
  add('unclear, it did not happen', 1, 'unclear', {}, cost);
}

function finishAnswers(w, add) {
  const missed = (x) => {
    x._missed = (x._missed ?? 0) + 1;
    if (x._missed >= 3 || !x.reach || !x.box) x.wakeCost ||= 'finish';
  };
  if (!w.box || !w.reach) return add('not reached', 0, 'unclear', {}, missed);
  const answered = (work) => (x) => {
    Object.assign(x, { proc: false, link: false, work, signIn: true, _runKnown: true });
    if (x.run === 'over') Object.assign(x, { overTold: true, want: 'end' });
  };
  const facts = { launch_id: w.launch, stopped: true, run: w.run };
  if (w.work !== 'yes')
    add('stopped and clean', 0, 'done', { ...facts, clean: true }, answered('none'));
  if (w.work !== 'none')
    add('stopped, not clean', 0, 'done', { ...facts, clean: false }, answered('yes'));
  add('not reached', 1, 'unclear', {}, missed);
  add('not reached, but it happened', 1, 'unclear', {}, (x) => {
    missed(x);
    Object.assign(x, { proc: false, link: false });
  });
  add('not reached from now on', 1, 'unclear', {}, (x) => {
    x.reach = false;
    missed(x);
  });
}

// ---- everything that can happen next ----

/** What only an answer tells the runner. The rest of a change happened in the world. */
const LEARNT = ['want', 'overTold', 'custody', 'wakeCost'];
LEARNT.push('_failed', '_queueable', '_missed', '_woken');
/**
 * The runner died before it got the answer: it knows no more than before. Facts that an answer can
 * only add are never put back: an accepted deletion report also clears _boxSeen, and a launch uses
 * the sign-in up.
 */
function unlearn(w, before) {
  for (const name of LEARNT) w[name] = before[name];
  for (const name of ['_boxSeen', '_runKnown', 'signIn']) w[name] &&= before[name];
}

/** What the runner's own heartbeat tells it, before it does anything else that takes time. */
function news(w) {
  if (!w.claimed || !w.custody || w.beatDue) return null;
  if (isOver(w)) return w.ended ? null : 'custody';
  return w.run === 'over' && !w.overTold && w.want !== 'end' ? 'run' : null;
}

/**
 * Edges out of a state: {label, state, own, timed}. "own" edges happen without new trouble: the
 * runner's calls, time, and what Docket does by itself. Dead ends are judged on those alone.
 */
export function successors(decide, state, found, shapes) {
  const out = [];
  const { w, step } = state;
  const push = (label, next, own, timed = false) => out.push({ label, state: next, own, timed });
  const send = (from, event) => call(decide, from, event, found, shapes);
  const restarts = (from, label) => {
    for (const minutes of [0, 15, 70]) {
      let next = { ...from, w: { ...from.w, link: false } };
      if (minutes) next = pass(next, minutes, found, true);
      if (minutes > 10) next.w.expired = true;
      if (minutes > 60 && next.w.run === 'open') next.w.run = 'over';
      next.w.beatDue = next.w.claimed && next.w.custody;
      Object.assign(next.w, { _disturbed: true, reportFailed: false });
      next.rec = JSON.parse(JSON.stringify(next.rec)); // what a new process reads from disk
      push(`${label} after ${minutes} min`, send(next, { type: 'restarted' }), false, !!minutes);
    }
  };

  if (step) {
    for (const one of answers(state)) {
      if (one.cost > w.trouble) continue;
      let next = { ...state, w: { ...w, trouble: w.trouble - one.cost } };
      if (one.minutes) next = pass(next, one.minutes, found);
      one.change?.(next.w);
      next.w._lastKey = step.key;
      if (one.result === 'done') {
        if (step.key === next.w.owed) next.w.owed = '';
        if (step.kind === 'claim') next.w.claimed = true;
        if (step.kind === 'heartbeat') next.w.beatDue = false;
      } else if (REPORTS.has(step.kind)) next.w.reportFailed = true;
      // Stopping the agent also ends its session; that is not an agent that ended by itself.
      if (step.kind === 'finish' && w.proc && !next.w.proc)
        next = send(next, { type: 'agent', state: 'ended' });
      const answer = { type: 'answer', key: step.key, result: one.result, ...one.facts };
      push(one.label, send(next, answer), one.cost === 0, one.minutes > 0);
      // The runner dies during the call: the answer is lost, whatever happened. One case is an
      // accepted gap: when the listing missed a box that was never ours and the refusal is lost as
      // well, nothing tells that box from our own create without an answer.
      const lostRefusal = /name is taken/.test(one.label) && w.foreign;
      if (
        w.trouble > 0 &&
        !lostRefusal &&
        (one.cost === 0 || /did not happen|later/.test(one.label))
      ) {
        const crashed = { ...state, w: { ...w } };
        one.change?.(crashed.w);
        unlearn(crashed.w, w);
        crashed.w.trouble = w.trouble - 1;
        if (step.kind === 'create') crashed.w.createEnd = state.now;
        if (step.kind === 'list') crashed.w.foreign = w.foreign; // the record never learnt of it
        restarts(crashed, `${one.label}, RESTART`);
      }
    }
  } else if (state.row !== '0') {
    const after = send(state, { type: 'tick' });
    if (after.step || encode(after) !== encode(state)) push('', after, true);
    else {
      Object.assign(state, { idle: true, next: after.next, row: after.row });
      if (!news(w) && state.row !== '0') wait(state, found, push, send);
    }
    if (w.trouble > 0 && state.row !== '0')
      restarts({ ...state, w: { ...w, trouble: w.trouble - 1 } }, 'RESTART');
  }
  if (state.row === '0' && !step) {
    const wake = { type: 'want', want: 'run', by: 'docket', reason: 'The review is done' };
    for (const event of [{ type: 'tick' }, wake, { type: 'restarted' }]) {
      const { action, row, next } = decide.decideBox(state.rec, event, state.now);
      if (action || String(row) !== '0' || next !== null) found.push('a closed record wakes up');
    }
  } else
    events(state, (label, from, sent, own) => {
      let next = { ...from, w: { ...from.w, _disturbed: true } };
      for (const event of sent) next = send(next, event);
      push(label, next, own);
    });
  return out;
}

/** Nothing to do now: time passes until `next`. */
function wait(state, found, push, send) {
  const { w, next: due, now } = state;
  if (w.srv === 'parked' && w.run === 'open' && w.want === 'park') {
    if (due === null && w.signIn && w.broken !== 'park_run')
      found.push('a stopped worker keeps its run open');
    push('the open run lapses', { ...state, w: { ...w, run: 'over' } }, true, true);
  }
  if (due === null) return;
  if (due <= now) {
    found.push(`row ${state.row}: due now, but a tick does nothing`);
    return;
  }
  const minutes = (due - now) / MIN;
  let next = pass(state, minutes, found);
  next.w._disturbed = false;
  if (next.w.link) next = send(next, { type: 'agent', state: 'heard' });
  if (!next.step && !news(next.w)) next = send(next, { type: 'tick' });
  push(`${+minutes.toFixed(1)} min pass`, next, true, true);
}

/** What the owner, Docket, the worker and the provider do by themselves. */
function events(state, deliver) {
  const { w } = state;
  const change = (fields) => ({ ...state, w: { ...w, ...fields } });
  const live = w.claimed && w.custody && !isOver(w) && w.srv !== 'ending';
  const trouble = w.trouble - 1;
  const want = (value, by, reason) => ({ type: 'want', want: value, by, reason });

  const heard = news(w);
  if (heard === 'custody')
    deliver(
      'the heartbeat is refused',
      change({ custody: false, want: 'end' }),
      [{ type: 'custody_lost' }],
      true,
    );
  if (heard === 'run')
    deliver(
      'the runner reads that the run is over',
      change({ overTold: true, want: 'end' }),
      [{ type: 'run_over' }],
      true,
    );
  if (w.late && !w.box) {
    const stray = w.late === 'after';
    const box = { late: '', box: true, reach: true, work: 'none', stray };
    deliver(stray ? 'a box of a given-up create appears' : 'the late box appears', change(box), []);
  }
  if (live && w.want === 'run' && w.parks > 0) {
    const none = !w.launch; // a park while no run exists counts as an end
    const stop = { parks: w.parks - 1, want: none ? 'end' : 'park', stopped: none };
    deliver('the owner stops it', change({ ...stop, _reason: OWNER_STOP }), [
      want('park', 'owner', OWNER_STOP),
    ]);
  }
  if (live && w.cancels > 0 && w.want !== 'end') {
    const run = w.run === 'none' ? 'none' : 'over';
    const cancel = { cancels: w.cancels - 1, want: 'end', stopped: true, run, overTold: true };
    deliver('the ticket is canceled', change(cancel), [
      want('end', 'ticket', 'The ticket was canceled'),
    ]);
  }
  if (live && w.srv === 'parked' && w.run === 'parked' && w.want === 'park' && w.wakes > 0) {
    const wakeCost = w._lostBox && w.slot !== 'deleted' ? 'vanished' : '';
    const wake = { wakes: w.wakes - 1, want: 'run', _woken: true, wakeCost, _failed: false };
    deliver(
      'WAKE',
      change({ ...wake, _missed: 0, ...(w.link && { link: false, heardAt: state.now }) }),
      [want('run', 'docket', 'The review is done')],
    );
  }
  if (w.link && w.proc && live) {
    const still = { proc: false, link: false };
    if (w.want === 'run' && w.parks > 0) {
      const park = { parks: w.parks - 1, want: 'park', run: 'parked', _reason: WORKER_PARK };
      deliver('the worker parks', change(park), [want('park', 'worker', WORKER_PARK)]);
    }
    if (w.run === 'open') {
      const over = {
        ...still,
        run: 'over',
        overTold: true,
        want: 'end',
        finished: w.want !== 'end',
      };
      const ended = { type: 'agent', state: 'ended' };
      deliver('the worker finishes', change(over), [{ type: 'run_over' }, ended]);
    }
    if (w.trouble > 0) {
      const wanted = w.want === 'run';
      const died = { ...still, trouble, want: wanted ? 'end' : w.want, _failed: wanted };
      deliver('the agent dies', change(died), [{ type: 'agent', state: 'ended' }]);
      const lost = (label, fields) => {
        const late = change({ ...still, trouble, dead: true, ...fields });
        late.w.seenAt = state.now + MIN / 2; // Docket heard "unreachable" a minute ago
        late.now += 1.5 * MIN;
        deliver(label, late, [{ type: 'agent', state: 'link_lost' }]);
      };
      lost('the link is lost for 90 s', {});
      lost('the box is out of reach from now on', { reach: false });
      const gone = { box: false, work: 'none', _lostBox: true };
      lost('the box vanishes under its agent', { ...gone, wakeCost: 'vanished' });
    }
  }
  if (w.trouble > 0 && w.claimed && w.custody && !isOver(w)) {
    const run = w.run === 'none' ? 'none' : 'over';
    deliver('Docket gives the ticket away', change({ trouble, srv: 'lost', run }), []);
  }
  if (w.trouble > 0 && w.box && !w.link) {
    const still = { box: false, proc: false, work: 'none', stray: false, foreign: '' };
    const gone = { ...still, _lostBox: true };
    deliver('the box vanishes', change({ ...gone, trouble, wakeCost: 'vanished' }), []);
  }
}

/** Where it may rest: closed, at work, parked, or kept with the owner told. */
export function rests(state) {
  const { w, step, row } = state;
  if (step) return false;
  const open = w.run === 'open' || w.run === 'parked';
  const releasable = w.signIn && w.broken !== 'release_run';
  const orphan = w.ended && w.srv !== 'ending' && open && releasable;
  const settled = !w.proc && !orphan && (isOver(w) || w.srv === 'ending');
  if (row === '0') return settled && (unknown(w) || (!w.box && w.slot !== 'reserved'));
  if (!state.idle) return false;
  if (w.broken === 'delete' && w.box && w.told && !w.proc) return true;
  if (w.srv === 'working' && w.want === 'run') return w.run === 'open' && w.link;
  if (w.want === 'park' && w.srv === 'parked' && w.run === 'parked')
    return w.box && !w.stray ? w.told : w.slot === 'deleted';
  return w.box && w.told && settled;
}

/**
 * Walks one path from the first state: the world answers well and time passes, until the next
 * label of the script is on offer. "@finish" stops while that call is under way. Returns the state
 * after the last entry, with the labels it went through.
 */
export function play(decide, script, { identity, world } = {}) {
  const plenty = { trouble: 9, parks: 9, wakes: 9, cancels: 9 };
  let state = firstState(decide, plenty, identity, world);
  const trace = [];
  const found = [];
  for (const wanted of script) {
    for (let steps = 0; ; steps++) {
      assert.ok(steps < 300, `the case never offers "${wanted}" after: ${trace.join(' > ')}`);
      if (typeof wanted === 'object') {
        state = call(decide, state, wanted, found);
        trace.push(`${wanted.want ?? wanted.state ?? wanted.type} sent`);
        break;
      }
      if (wanted === `@${state.step?.kind}`) break;
      const next = successors(decide, state, found);
      const match = next.find((one) => one.label === wanted) ?? next.find((one) => one.own);
      assert.ok(match, `the case is stuck before "${wanted}" after: ${trace.join(' > ')}`);
      state = match.state;
      if (match.label) trace.push(match.label);
      if (match.label === wanted) break;
    }
  }
  return { state, trace, found };
}

// ---- the search ----

/** A 53-bit hash: among a million states a collision has a chance below one in ten thousand. */
function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

function freeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
  Object.freeze(value);
  Object.values(value).forEach(freeze);
}

const summary = ({ w, row, step }) =>
  `row ${row}${step ? `, ${step.kind} under way` : ''}; wanted: ${w.want}; Docket: ${w.srv}, ` +
  `run ${w.run}; box ${w.box ? 'present' : 'absent'}`;

/**
 * Visits every state reachable from `from` once, breadth first, so the first path to a problem is
 * a shortest one. Returns {states, rows, problems: [{name, count, path}]}.
 */
export function search(decide, options = {}) {
  // oldAnswers: 8 sends an old answer to every eighth state, 1 to every state.
  const { from, bounds = {}, stopAtFirst = false, shapes, sample, oldAnswers = 8 } = options;
  const max = bounds.max ?? CI_BOUNDS.max;
  const ids = new Map();
  const queue = [];
  const parent = [];
  const label = [];
  const about = [];
  const good = [];
  const edges = { from: [], to: [], instant: [] };
  const rows = new Map();
  const problems = new Map();
  const names = [];
  const nameIds = new Map();
  const nameOf = (text) => {
    if (!nameIds.has(text)) nameIds.set(text, names.push(text) - 1);
    return nameIds.get(text);
  };
  const path = (id) => {
    const steps = [];
    for (let at = id; at >= 0; at = parent[at])
      if (names[label[at]]) steps.unshift(names[label[at]]);
    return steps.join(' > ');
  };
  const note = (name, id) => {
    const known = problems.get(name);
    if (known) known.count++;
    else problems.set(name, { name, count: 1, path: path(id) });
  };
  const add = (state, before, text) => {
    const key = hash(encode(state, true));
    let id = ids.get(key);
    if (id === undefined) {
      id = queue.push(state) - 1;
      ids.set(key, id);
      parent.push(before);
      label.push(nameOf(text));
    }
    return id;
  };
  for (const start of from ?? [firstState(decide, bounds)]) add(start, -1, start.label ?? '');

  for (let id = 0; id < queue.length && queue.length <= max; id++) {
    const state = queue[id];
    queue[id] = null;
    if (id < 2_000) freeze(state.rec); // the function must not change its input
    let next = [];
    const found = Object.assign([], { rows });
    try {
      next = successors(decide, state, found, shapes);
      if (id % oldAnswers === 0) oldAnswer(decide, state, found);
    } catch (error) {
      found.push(`decideBox failed: ${error.message.split('\n')[0]}`);
    }
    for (const name of found) note(name, id);
    good.push(rests(state));
    about.push(nameOf(summary(state)));
    sample?.(state, id);
    for (const one of next) {
      const to = add(one.state, id, one.label);
      if (!one.own) continue;
      edges.from.push(id);
      edges.to.push(to);
      edges.instant.push(!one.timed && to !== id);
    }
    if (stopAtFirst && problems.size) break;
  }
  const states = good.length;
  if (queue.length > max)
    note(`more than ${max} states: a saved fact grows without end, or the bound is too low`, -1);
  else if (!stopAtFirst || !problems.size) {
    for (const id of deadEnds(states, good, edges)) note(`STUCK: ${names[about[id]]}`, id);
    for (const id of loops(states, edges)) note(`LOOP without a pause: ${names[about[id]]}`, id);
  }
  return { states, rows, problems: [...problems.values()] };
}

/** Edge numbers grouped by one of their ends. */
function grouped(states, ends) {
  const start = new Int32Array(states + 1);
  for (const end of ends) start[end + 1]++;
  for (let i = 0; i < states; i++) start[i + 1] += start[i];
  const fill = start.slice();
  const list = new Int32Array(ends.length);
  ends.forEach((end, edge) => (list[fill[end]++] = edge));
  return (id) => list.subarray(start[id], start[id + 1]);
}

/** States from which no own step ever leads to rest. */
function deadEnds(states, good, edges) {
  const into = grouped(states, edges.to);
  const ok = Uint8Array.from(good);
  const todo = [...ok.keys()].filter((id) => ok[id]);
  while (todo.length)
    for (const edge of into(todo.pop())) {
      const before = edges.from[edge];
      if (ok[before]) continue;
      ok[before] = 1;
      todo.push(before);
    }
  return [...ok.keys()].filter((id) => !ok[id]);
}

/** States where the runner's own calls go round without time passing. */
function loops(states, edges) {
  const out = grouped(states, edges.from);
  const mark = new Uint8Array(states); // 1 on the path, 2 finished
  const found = [];
  for (let root = 0; root < states; root++) {
    if (mark[root]) continue;
    const stack = [{ id: root, edges: out(root), at: 0 }];
    mark[root] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.at === top.edges.length) {
        mark[top.id] = 2;
        stack.pop();
        continue;
      }
      const edge = top.edges[top.at++];
      const to = edges.to[edge];
      if (!edges.instant[edge] || mark[to] === 2) continue;
      if (mark[to] === 1) found.push(to);
      else {
        mark[to] = 1;
        stack.push({ id: to, edges: out(to), at: 0 });
      }
    }
  }
  return found;
}

/** A duplicate or old answer, as favourable as it can be, does no more than a tick. */
function oldAnswer(decide, state, found) {
  const { w, step, rec, now } = state;
  const key = w._lastKey;
  if (!key || key === step?.key || key === w.owed) return;
  const facts = { present: false, stopped: true, clean: true, run: 'none', launch_id: w.launch };
  const old = { type: 'answer', key, result: 'done', ...facts };
  const tick = decide.decideBox(rec, { type: 'tick' }, now);
  if (step && tick.action) found.push('a tick during a call starts another one');
  const odd = decide.decideBox(rec, old, now);
  const same = (one) => encode({ rec: one.record, w: {}, step: one.action, now });
  if (same(tick) !== same(odd)) found.push('an old answer is taken for a new one');
}
