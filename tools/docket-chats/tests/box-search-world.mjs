/**
 * The simulated world for DKT-578's box decision search: one provider, one remote agent and one
 * Docket dispatch, driven only through newBoxRecord and decideBox (design v7.15, Interface).
 *
 * Every rule is judged by what happened in this world. The search compares whole saved records to
 * tell one state from another, and reads one decision from them: whether the function has already
 * given the ticket up by itself when the owner stops it (events, below).
 *
 * Docket's answers follow dispatches.ts, worker-supervision.ts and runs.ts (PR #1002).
 */
import assert from 'node:assert/strict';

export const MIN = 60_000;
export const START = Date.parse('2026-12-14T08:00:00.000Z');
export const OWNER_STOP = 'Stopped by the owner';
export const OWNER_END = 'Ended by the owner';
export const WORKER_PARK = 'Waiting for a review';
export const WOKEN = 'The review is done';
export const CANCELED = 'The ticket was canceled';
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
const DOWN = 15; // minutes that Docket is down at most
const YEAR = 8_760; // the most box hours that Docket accepts
const KINDS = new Set([
  ...REPORTS,
  ...RUN_CALLS,
  ...['claim', 'heartbeat', 'tell', 'list', 'create', 'prepare', 'launch', 'finish'],
  ...['stop_box', 'delete'],
]);
/** A box that no listing could show this record: late, or never ours. DKT-527 sweeps those. */
export const unknown = (w) => w.stray || w.foreign === 'visible' || w.foreign === 'hidden';
export const has = (w, fact) => !!w.told?.includes(fact);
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
  tried: false, // a prepare was sent to this box; it may still be running
  listing: '', // what is wrong with the provider's listings: misses (the box), unreadable
  full: false, // the provider has no room
  used: false, // a box of this name was taken as gone although its work was not pushed
  stopTried: false, // the provider stop was sent since the last launch or answered finish
  halted: '', // what came of it at the provider: stopped, or "not supported"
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
  finished: '', // the worker ended its own run: unread, known, or known too late to count
  signIn: false, // finish brought the run's sign-in back
  releaseFails: 0,
  endSent: false, // an end or requeue was sent
  waits: false, // the worker parked its own run, with what it waits for
  told: '', // the facts that Docket accepted since the last wake or launch: kept, lost, stuck, unread
  shown: '', // the fact in the one reason that Docket keeps
  notice: '', // the fact that the owner must see now
  tellFails: 0, // tries of the last tell without a good answer
  changedAt: START, // when anything but a listing last happened
  deleting: 0, // since the first delete of this box
  blind: 0, // since the first listing for a deletion or a create that could not be read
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
  broken: '', // a call that fails from now on, or "Docket" while it doesn't answer at all
  faultAt: 0, // when the last lasting fault began: full, listing or Docket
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
/** The pauses of rows 9, 5 and 11, and 10: minutes after the first, second and every later call. */
const TRIES = [1, 4, 4];
const STEPS = [1, 5, 10];
const LISTS = { 5: STEPS, 11: STEPS, 10: [10, 10, 10] };
const until = ({ n, at }, pauses) => (at && n ? at + pauses[Math.min(n, 3) - 1] * MIN : 0);
/** When a tell without a good answer may be repeated: after three tries, with the next listing. */
const tellDue = (w) =>
  (w._tellAt ?? 0) + (w.tellFails < 3 || w._list?.at > w._tellAt ? 1 : 10) * MIN;
/** park_run: every minute, and after three refusals every 10 minutes. `old` is from an earlier wait. */
const askUntil = ({ n, at, old }) => at + (n >= 3 || old ? 10 : 1) * MIN;
/** In row 15 the pause of a refused tell comes first: at most 10 minutes more (an accepted gap). */
const askLimit = ({ w, row }) => {
  const until = askUntil(w._ask);
  const tell = row === '15' && w._tells ? w._quiet : 0;
  return Math.max(until, Math.min(tell, until + 10 * MIN));
};
const pausing = (calls, pauses, now) => (until(calls, pauses) > now ? calls.at : null);
/** The last box is gone, and its slot isn't free yet. */
const vanished = (w) => w._lostBox && !w.box && w.slot !== 'deleted';
/**
 * The "_" fields that a later check reads. Without them, the first path to a state would hide what
 * the checks say on every other path to it. Left out: _keys, _owedBody, _hoursKey and _lastKey,
 * which follow from the keys in the record.
 */
const memory = (w, now) => ({
  created: w._createAt || null,
  hours: w._boxSeen ? Math.min(OLD, Math.round(w._hours * 600) / 10) : null,
  flags: [w._runKnown, w._woken, w._failed, w._queueable, vanished(w)].map(Boolean),
  missed: w._missed ?? 0,
  fooled: [
    w._missedBox,
    w._sent,
    w._toldKept,
    w._noRun,
    w._listed,
    w._lossSet,
    w._createRefused,
    w._owned,
    w._strayShown,
    !!w._missAt,
    stopDue(w) && now - w._fin.at > MIN,
    w._lossDue,
    w._left,
    w.srv === 'starting' && w._chance,
  ].map(Boolean),

  tell: w._tellAt && [w._tellFact === w._lastFact, tellDue(w) > now ? w._tellAt : 0],
  may: w._may || null,
  cuts: w._cuts || null,
  bad: w._bad?.at === now ? w._bad.kinds : null,
  absent: w._absentAt > w._createAt ? Math.min(OLD, (w._absentAt - w._createAt) / MIN) : null,
  calm: w._calm > now ? w._calm : null,
  quiet: w._tells && [w._tells, w._quiet > now ? w._quiet : 0],
  ask: w._ask && (w.want === 'park' || askUntil(w._ask) > now) && [w._ask, askUntil(w._ask) > now],
  finish: w._fin && [
    w._fin.n,
    w._fin.done,
    w._fin.clean,
    w._fin.sure,
    w._fin.self,
    w._fin.flying,
    pausing(w._fin, TRIES, now),
  ],
  delete: w._del && [w._del.n, w._del.row, pausing(w._del, STEPS, now)],
  list: w._list && [w._list.n, w._list.row, pausing(w._list, LISTS[w._list.row], now)],
  reason: w.want === 'park' || w.owed ? w._reason : '',
  asked: w._asked,
  owed: w.owed ? w._owedKind + w._owedWish : null,
  last: w._lastAt === now && !w._disturbed ? w._lastKind : null,
});
const ISO = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;
const split = new Map();
/** A string as texts and small numbers: the counters in keys. Few strings differ, so they are kept. */
function pieces(value) {
  let parts = split.get(value);
  if (!parts) {
    const counts = (one) => /^\d+$/.test(one) && Number(one) <= 1_000_000;
    parts = value.split(/(\d+)/).map((one) => (counts(one) ? Number(one) : one));
    if (split.size < 100_000) split.set(value, parts);
  }
  return parts;
}
/**
 * One string per distinct situation: times as ages, and the growing counter by order only. Two
 * records that differ only in how often something was counted behave the same. `whole` adds what the
 * checks remember.
 */
export function encode({ rec, w, step, now }, whole = false) {
  // texts[i] comes before numbers[i]; the last text is still being written.
  const texts = [];
  const numbers = [];
  let text = '';
  const count = (n) => {
    texts.push(text);
    numbers.push(n);
    text = '#';
  };
  const age = (time) => {
    const minutes = Math.round((time - now) / 6_000) / 10;
    text += minutes <= -OLD ? '~old' : `~${minutes}`;
  };
  const walk = (value, name) => {
    if (value === null || value === undefined) text += '-';
    else if (value === true) text += 'T';
    else if (value === false) text += 'F';
    else if (typeof value === 'string') {
      if (value.length >= 20 && ISO.test(value)) return age(Date.parse(value));
      for (const part of pieces(value))
        if (typeof part === 'number') count(part);
        else text += part;
    } else if (typeof value === 'number') {
      if (value > 1e11) age(value);
      else if (name === 'seq') count(value);
      else text += value;
    } else if (Array.isArray(value)) {
      text += '[';
      for (const one of value) {
        walk(one, '');
        text += ',';
      }
      text += ']';
    } else {
      text += '{';
      for (const key of fields(value))
        if (value[key] !== undefined) {
          text += key + ':';
          walk(value[key], key);
          text += ',';
        }
      text += '}';
    }
  };
  // Times that nothing reads any more don't make a new state.
  const unread = [];
  if (w.late !== 'soon') unread.push('createEnd');
  if (!w.full && !w.listing && w.broken !== 'Docket') unread.push('faultAt');
  if (!w.proc || w.link) unread.push('heardAt');
  if (!w.dead || isOver(w) || w.srv === 'parked') unread.push('seenAt');
  const silent = w.endSent || !w.custody;
  if (silent || has(w, 'stuck')) unread.push('deleting');
  if (silent || has(w, 'unread')) unread.push('blind');
  walk(rec, '');
  text += '|';
  walk(step, '');
  text += '|';
  for (const key of WORLD_KEYS) {
    walk(unread.includes(key) ? 0 : w[key], key);
    text += ',';
  }
  if (whole) walk(memory(w, now), '');
  const order = [...new Set(numbers)].sort((a, b) => a - b);
  let all = '';
  for (let i = 0; i < numbers.length; i++) all += texts[i] + order.indexOf(numbers[i]);
  return all + text;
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
  const after = { rec: record, w: facts(w, String(row), now), step, now, row: String(row), next };
  found.rows?.set(after.row, (found.rows.get(after.row) ?? 0) + 1);
  if (
    w.beatDue &&
    event.type !== 'custody_lost' &&
    (!action || action.kind === 'heartbeat') &&
    after.row !== '1'
  )
    found.push(`the heartbeat after a restart is row ${after.row}, not 1`);
  if (action && !REPORTS.has(action.kind) && !step && renewable(after.w, now))
    after.w = { ...after.w, _chance: true };
  if (!action) return after;
  assert.ok(KINDS.has(action.kind), `row ${row}: unknown action ${action.kind}`);
  assert.equal(typeof action.key, 'string', `${action.kind} has a key`);
  if (step) found.push(`two calls at once: ${action.kind} during ${step.kind}`);
  after.step = { kind: action.kind, key: action.key, body: action.body ?? null };
  after.w = { ...after.w };
  chosen(after, found, shapes);
  return after;
}

const FACTS = ['kept', 'lost', 'stuck', 'unread'];
/** The fact that a reason starts with. */
const factOf = (texts, reason) =>
  (texts && FACTS.find((fact) => reason?.startsWith(texts.get(fact)))) || '';
const more = (words, word) =>
  words.includes(word) ? words : [...words.split(' ').filter(Boolean), word].sort().join(' ');
/** A run is known, or a launch was sent since and no answer has said yet whether it opened one. */
const mayHaveRun = (w) => w._runKnown || (!!w.launch && !w._noRun);
/** An agent was launched in the box that stands there now. */
const launched = (w) => !!w._fin && !w.stray && !w.foreign;

/** Adds the facts that the function may have found by now: a later report has to carry them. */
function facts(w, row, now) {
  let may = w._may ?? '';
  if ((row === '10' || row === '4d') && (launched(w) || w._listed)) may = more(may, 'kept');
  if (w.deleting && now >= w.deleting + 60 * MIN) may = more(may, 'stuck');
  if (w.blind && now >= w.blind + 60 * MIN) may = more(may, 'unread');
  return may === (w._may ?? '') ? w : { ...w, _may: may };
}

/** Not a box that its create refused, or may have made without an answer after an earlier loss. */
const usable = (w) => w._owned || !(w._createRefused || w.used);

/** The box of this generation is gone although its work was not pushed: one loss, once. */
function lose(w) {
  if (w._lossSet) return;
  Object.assign(w, {
    _lossSet: true,
    _lossDue: true,
    notice: 'lost',
    _may: more(w._may ?? '', 'lost'),
  });
}
const unsafe = (w) => w._fin && !w._fin.clean && w._boxSeen;

/**
 * Docket keeps one reason, and each parked or starting report and each tell replaces it. So each of
 * them starts with the notice, if there is one, and ends with what the worker waits for.
 */
function reasons({ w, step, row }, found, retry) {
  const { kind, body } = step;
  const reason = body?.reason ?? '';
  const fact = factOf(found.texts, reason);
  step.fact = fact;
  if (fact === 'kept') w._toldKept = true;
  if (!found.texts || retry) return;
  const stands = w.notice && (w.notice === 'lost' || (w.notice === 'unread' ? w.blind : w.box));
  if (kind !== 'tell') {
    if (stands && !fact) found.push(`${kind} hides the notice "${w.notice}"`);
    if (fact && !w._may?.includes(fact))
      found.push(`${kind} carries "${fact}", which doesn't hold`);
    else if (w._lossDue && fact !== 'lost')
      found.push(`${kind} leaves out work lost before Docket accepted it`);
  }
  // Row 4a only renews a state that got old.
  if (w.want !== 'park' || row === '4a' || w._reason.length > 100) return;
  if (!reason.includes(w._reason)) found.push(`${kind} lost the reason of the park`);
}

/** The rules about a call, at the moment it is chosen. */
function chosen({ w, step, now, row }, found, shapes) {
  const { kind, key, body } = step;
  const report = REPORTS.has(kind);
  const toDocket = report || RUN_CALLS.has(kind);
  if (report) {
    if (body?.idempotency_key !== key) found.push(`${kind}: the key isn't the body's key`);
    shapes?.(kind, body);
  }
  const retry = w.owed === key;
  if (report || kind === 'claim') {
    const text = JSON.stringify(body);
    const notice = factOf(found.texts, body?.reason);
    const wish = w.want + w._reason + (row === '4a' ? ' renewed' : '') + notice;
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
  if (/parked|starting|tell/.test(kind)) reasons({ w, step, row }, found, retry);
  if (toDocket && w.beatDue) found.push(`${kind} before the first heartbeat after a restart`);
  if (toDocket && !w.custody && kind !== 'report_deleted')
    found.push(`${kind} after custody was lost`);
  if (kind === 'heartbeat' && !w.claimed) found.push('a heartbeat without a claim');
  if (['create', 'prepare', 'launch'].includes(kind) && w.want !== 'run')
    found.push(`${kind} although nobody wants it to run`);
  // Rows pause on their own, so one row may list right after another.
  const again = kind === 'list' ? `list ${row}` : kind;
  const anew = kind === 'finish' && spent(w._fin) && mayGiveUp(w);
  if (w._lastKind === again && w._lastAt === now && !w._disturbed && !anew)
    found.push(`${kind} repeated without a pause`);
  else if (w._bad?.at === now && w._bad.kinds.includes(again) && !w._disturbed && !anew)
    found.push(`${kind} repeated in the instant in which it failed`);
  if (w._disturbed) w._bad = null;
  Object.assign(w, { _lastKind: again, _lastAt: now, _disturbed: false });

  if ((kind === 'prepare' || kind === 'launch') && w.foreign)
    found.push(`${kind} on a box this record never created`);

  switch (kind) {
    case 'create':
      if (w.slot !== 'reserved') found.push('a box is created without a slot');
      if (now < (w._calm ?? 0)) found.push('a create within 10 minutes of a restart or a refusal');
      Object.assign(w, { _createAt: now, _boxSeen: false, _hours: 0, _missedBox: false });
      Object.assign(w, { _fin: null, _del: null, _list: null, deleting: 0, blind: 0 });
      Object.assign(w, { _missAt: 0, _left: false, _listed: false, _lossSet: false });
      Object.assign(w, { _createRefused: false, _owned: false });
      if (w.notice !== 'lost') w.notice = '';
      w._may = w._may?.replace(/kept|stuck/g, '').trim();
      break;
    case 'prepare':
      if (w.tried) found.push('a box is prepared again');
      if (w._cuts >= 3) found.push('a fourth prepare after three that a restart cut off');
      if (now < (w._calm ?? 0)) found.push('a prepare within 10 minutes of a restart');
      w.tried = true;
      break;
    case 'list': {
      const at = row === '4d' ? '10' : row;
      if (!LISTS[at]) break;
      const before = w._list?.row === at ? w._list : { n: 0 };
      if (now < until(before, LISTS[at]))
        found.push(`row ${at}: the box is listed before its pause`);
      w._list = { row: at, n: Math.min(before.n + 1, 3), at: now };
      break;
    }
    case 'launch': {
      if (w.proc) found.push('TWO AGENTS: a launch while the last agent runs');
      if (!w.ready) found.push('a launch on a box that is not prepared');
      if (w._keys.includes(key)) found.push('a launch ID is used twice');
      const open = w.run === 'open' || w.run === 'parked';
      if (open && w._runKnown && body?.continue_run !== true)
        found.push('a launch starts a second run');
      // After an unanswered launch the runner looks the run up, and starts fresh if there is none.
      if (mayHaveRun(w) && !w._runKnown && body?.continue_run !== true)
        found.push('a launch after an unanswered one can start a second run');
      if (w.run === 'none' && !mayHaveRun(w) && body?.continue_run === true)
        found.push('a launch continues a run that does not exist');
      if (now < (w._calm ?? 0)) found.push('a launch within 10 minutes of a restart');
      w._keys = [...w._keys, key];
      Object.assign(w, { launch: key, stopTried: false, _noRun: false });
      Object.assign(w, {
        _missed: 0,
        _sent: true,
        _fin: { n: 0 },
        _list: null,
      });
      break;
    }
    case 'finish':
      if (body?.launch_id !== w.launch) found.push('finish asks about another launch');
      if (w.link) Object.assign(w, { link: false, heardAt: now });
      // When the function itself gives up, the first end starts the tries again.
      if (spent(w._fin) && mayGiveUp(w)) w._fin = { n: 0, self: true, clean: w._fin.clean };
      if (w._fin?.done) found.push('finish is repeated after a definite answer');
      else if (w._fin?.n >= 3) found.push('finish is tried a fourth time');
      else if (w._fin && now < until(w._fin, TRIES)) found.push('finish is tried before its pause');
      w._fin = { ...w._fin, n: Math.min((w._fin?.n ?? 0) + 1, 4), at: now };
      break;
    case 'stop_box':
      if (w.stopTried) found.push('the provider stop is sent again without a new launch or finish');
      w.stopTried = true;
      if (w.proc) found.push('the box is stopped while its agent runs');
      if (w.foreign) found.push('a box this record never created is stopped');
      break;
    case 'delete': {
      if (w.box && w.proc) found.push('the box is deleted while its agent runs');
      if (w.box && w.work !== 'none') found.push('DELETED UNPUSHED WORK');
      // When its own box is removed and that box shows up at once, nobody can tell them apart.
      if (w.box && w.stray && w.used && !w._owned)
        found.push('a stray box that can hold lost work is deleted');
      const at = row === '5' ? '5' : '11';
      const before = w._del?.row === at ? w._del : { n: 0 };
      if (now < until(before, STEPS)) found.push(`row ${at}: the box is deleted before its pause`);
      w.deleting ||= now;
      Object.assign(w, { _del: { row: at, n: Math.min(before.n + 1, 3), at: now }, _list: null });
      break;
    }
    case 'report_starting':
      if (w._refusedKey === key) found.push('a refused starting is sent again with its old key');
      if (w.slot === 'deleted' && w.want !== 'run')
        found.push('a slot is taken for work that nobody wants');
      // Only a ticket that can still go back to the queue must stay in "starting" after its end.
      if (w.want !== 'run' && !(w._queueable && w.want === 'end' && !w.stopped && !mayHaveRun(w)))
        found.push('a starting is sent for work that nobody wants');
      if (now < (w._full ?? 0)) found.push('a refused starting is sent again within 10 minutes');
      break;
    case 'park_run':
      // Only a refusal must wait for 10 minutes, and only the third and later ones.
      if (
        w._ask &&
        !w._ask.free &&
        now < w._ask.at + (w._ask.refused && w._ask.n >= 3 ? 10 : 1) * MIN
      )
        found.push('park_run is sent before its pause');
      if (w.run === 'parked' && w.waits) found.push("park_run overwrites the worker's own wait");
      break;
    case 'report_deleted': {
      if (w.box && !unknown(w) && w.link) found.push('the slot is freed while its agent runs');
      else if (w.box && !unknown(w) && !w._missedBox)
        found.push('the slot is freed while the box exists');
      const loss = unsafe(w);
      w.used ||= !!loss;
      w._may = w._may?.replace(/kept|stuck|unread/g, '').trim();
      if (w.notice !== 'lost') w.notice = '';
      if (loss) lose(w);
      w._left = w.box && !unknown(w);
      w._owned = false;
      Object.assign(w, { deleting: 0, blind: 0, _del: null, _list: null });
      const hours = body?.box_hours;
      const absent = Math.max(w._absentAt ?? 0, w._createAt || 0);
      const cost = w._createAt && !w._createRefused;
      const most = cost ? Math.min(YEAR, (absent - w._createAt) / (60 * MIN)) : 0;
      const least = cost && w._boxSeen ? Math.min(YEAR, w._hours) : 0;
      const first = w._hoursKey !== key;
      w._hoursKey = key;
      if (first && !(hours >= least - 0.01 && hours <= most + 0.01))
        found.push('box_hours is not the time from create to confirmed absence');
      break;
    }
    case 'tell':
      if (typeof body?.reason !== 'string' || !body.reason.trim() || body.reason.length > 300)
        found.push('a tell has no usable reason');
      else saysFact(w, row, step.fact, found, now);
      if (w.endSent || !w.custody) found.push('a tell after the end, or without custody');
      if (w._tellFact !== step.fact)
        Object.assign(w, { _tellFact: step.fact, tellFails: 0, _tellAt: 0 });
      else if (w._tellAt && now < tellDue(w)) found.push('a refused tell is sent before its pause');
      break;
    case 'end_dispatch': {
      const good = body?.outcome === 'ended';
      if (w.proc) found.push('the ticket is ended while its agent runs');
      if (w.finished === 'known' && !good) found.push('a finished worker ends as a failure');
      if (!['known', 'too late'].includes(w.finished) && good)
        found.push('a worker that did not finish ends as a success');
      // An owner stop without a run ends the ticket, and then either wish may be the first one.
      const said = (wish) => body?.reason?.includes(wish);
      const asked = !!w._asked || [OWNER_STOP, OWNER_END, CANCELED].some(said);
      if (!good && (body?.outcome === 'interrupted') !== asked)
        found.push('only the owner or the ticket interrupts; any other end is a failure');
      if (w._asked && !body?.reason?.includes(w._asked))
        found.push('the end lost the reason of the owner or the ticket');
      if (body?.reason?.includes(WOKEN)) found.push('the end carries the reason of a wake');
      if (w.releaseFails >= 3 && w.run === 'parked' && !/releas/i.test(body?.reason))
        found.push("the end doesn't say that the run could not be released");
      // The record can still count on this box: nothing misled it, and no finish settled it.
      const kept = w.box && !unknown(w) && !w._missedBox && w._fin && w.work !== 'none';
      // Its own end also starts the tries again.
      const first = w.want === 'run' && !w._fin?.self;
      if (kept && (first || (!spent(w._fin) && !w._fin.sure)))
        found.push('the ticket is ended before finish had its three tries');
      if (kept && !w._toldKept && !w.endSent && !(w._quiet > now))
        found.push('the ticket is ended before anyone was told that its box is kept');
      // An open run with its worker is Docket's to release; a parked one is ours.
      if (w.run === 'parked' && w.releaseFails < 3)
        found.push('the ticket is ended while its run stays parked');
      if (w.want === 'park' && ['open', 'parked'].includes(w.run))
        found.push('a stopped ticket is ended although its run is there');
      else if (w.want === 'park' && mayHaveRun(w) && !w._runKnown)
        found.push('a stopped ticket is ended although its agent may have opened a run');
      w.endSent = true;
      const returns = w.srv === 'starting' && w.slot === 'deleted';
      if (w._queueable && returns && w.run === 'none' && !w.stopped && !w.launch && !w.box)
        found.push('the ticket is ended instead of returned to the queue');
      if (w.want === 'run' && !w._failed && !w.wakeCost && !w._queueable && !w.foreign)
        found.push('the ticket is ended although nothing failed');
      break;
    }
    case 'requeue_dispatch':
      if (w.ok_requeue_dispatch !== key && (w.srv === 'parked' || w.slot !== 'deleted'))
        found.push('a requeue that the server must refuse');
      w.endSent = true;
      if (w.stopped) found.push('a stopped ticket goes back to the queue');
      if (mayHaveRun(w)) found.push('a requeue although an agent may have opened a run');
      if (!w._queueable) found.push('the ticket goes back to the queue without need');
      break;
    case 'release_run':
      if (w.run !== 'parked') break;
      if (w.want === 'park' && !w.wakeCost) found.push('a parked run is released while it waits');
      else if (w._woken && !w.wakeCost && !w.stopped)
        found.push('a woken run is given up without a failure');
      break;
  }
}

/** A tell starts with the one fixed text of a fact that holds and that Docket has not accepted. */
function saysFact(w, row, fact, found, now) {
  if (row === '12' && unsafe(w)) lose(w);
  if (!found.texts) return;
  if (!fact) {
    if (row !== '2') found.push('a tell gives a reason instead of the fact');
    return; // row 2 says that the record was not understood
  }
  const slow = w._del ? 'stuck' : 'unread';
  const due = { '4d': 'kept', 5: slow, 10: 'kept', 11: slow, 12: 'lost', 15: 'lost' }[row];
  if (fact === 'lost') {
    if (!w._lossSet && !w._lossDue) found.push('a loss is told that never happened');
    else if (!w._lossDue) found.push('a lost box is told again');
  } else if (w._lossDue) found.push(`"${fact}" replaces work lost before Docket accepted it`);
  else if (due && fact !== due) found.push(`row ${row} tells "${fact}" instead of "${due}"`);
  if (fact === 'stuck' && now < w.deleting + 60 * MIN)
    found.push('a box is told as not deleted within an hour of the first delete');
  if (fact === 'unread' && !w._may?.includes('unread'))
    found.push('listings are told as unreadable without an hour of failures');
  if (fact === 'kept' && !launched(w) && !w._listed && !unknown(w))
    found.push('a box is told as kept that nobody launched on or listed');
  if (w._lastFact === fact && fact !== 'lost') found.push(`the fact "${fact}" is told again`);
  if (fact !== 'lost' || w._lossDue) w.notice = fact;
}

// ---- time ----

const START_LIMIT = 40 * MIN;
/**
 * A start is old enough for row 4a, and a report would still reach Docket in time. While the run is
 * parked, Docket waits longer than 40 minutes. Nobody can help it when Docket was out of reach, or
 * the runner off, from minute 15 until Docket calls the start lost.
 */
const renewable = (w, now) =>
  w.srv === 'starting' &&
  w.broken !== 'Docket' &&
  !w.beatDue &&
  w.custody &&
  now - w.seenAt >= 15 * MIN &&
  (w.run === 'parked' || now - w.seenAt < START_LIMIT);

/** Time passes: the remote watchdog, the loop's own heartbeat and Docket's lost rule. */
function pass(state, minutes, found, runnerOff = false, waits = false) {
  const w = { ...state.w };
  const now = state.now + minutes * MIN;
  if (w.box && !w.stray) w._hours += minutes / 60;
  if (w.link && !runnerOff) w.heardAt = now;
  if (w.proc && now - w.heardAt >= 1.5 * MIN) w.proc = false;
  if (w.late === 'soon' && now - w.createEnd >= 30 * MIN) w.late = 'after';
  const down = w.broken === 'Docket'; // it judges nobody either
  if (!runnerOff && !down && w.claimed && !w.beatDue && w.custody && !isOver(w)) beat(w, state.now);
  // Waiting lets the chance go by too, except in the pause after a report without an answer.
  const ripe = Math.max(state.now, w.seenAt + 15 * MIN);
  const pausing = w.owed && state.now < w.changedAt + MIN;
  if (waits && !pausing && ripe < now && renewable(w, ripe)) w._chance = true;
  const grace = (w.srv === 'starting' ? START_LIMIT : 2 * MIN) / MIN;
  const live = w.srv === 'starting' || w.srv === 'working' || w.srv === 'ending';
  if (live && !down && w.dead && w.run !== 'parked' && now - w.seenAt >= grace * MIN) {
    const avoidable = w.srv === 'starting' ? w._chance : w.srv !== 'ending';
    if (!runnerOff && !w.reportFailed && avoidable) {
      if (w.want === 'run') found.push('LOST while its work is still wanted');
      if (w.want === 'park') found.push('LOST although it was only parked');
      if (w.want === 'end' && w._queueable && !w.launch)
        found.push('LOST before it went back to the queue');
      else if (w.want === 'end' && w.srv === 'starting') found.push('LOST before its own end');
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
  w._chance = false;
}

/** A wake and the first end start the tries of finish again, also after a definite answer. */
const tryAgain = (w, flying = false) =>
  w._fin && w.want !== 'end' && !w._fin.self ? { _fin: { n: 0, flying, clean: w._fin.clean } } : {};

/** Carrying out a finish or a launch starts a stopped box again. */
const startBox = (w) => {
  if (w.halted === 'stopped') w.halted = '';
};

/** The last launch or answered finish has had no provider stop yet, and the box is kept. */
const stopDue = (w) => !w.stopTried && w._fin?.done && !w._fin.clean;

/** The runner learns that the run is over. */
const runOver = (w) => Object.assign(w, { ...tryAgain(w), overTold: true, want: 'end' });
/** All tries of finish are used. One that was under way when they started again may count. */
const spent = (fin) => !!fin && (fin.done || fin.n >= (fin.flying ? 2 : 3));

/** The function may give up by itself here, which starts the tries of finish again, once. */
const mayGiveUp = (w) =>
  !w._fin?.self && (w.want === 'run' || (w.want === 'park' && !['held', 'parked'].includes(w.run)));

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
  const fails = (x) => {
    // A failed tell of the last wait doesn't count for what must be told from now on.
    Object.assign(x, { tellFails: Math.min(3, x.tellFails + (step.late ? 0 : 1)), _tellAt: now });
    // The pause belongs to the call, so it outlives a wake, and a tell of another fact waits too.
    x._tells = Math.min(3, (x._tells ?? 0) + 1);
    x._quiet = now + (x._tells < 3 ? 1 : 10) * MIN;
  };
  if (REPORTS.has(kind) || RUN_CALLS.has(kind) || ['claim', 'heartbeat', 'tell'].includes(kind)) {
    const unheard = (x) => kind === 'tell' && fails(x);
    if (w.broken === 'Docket') {
      add('no answer, Docket is down', 0, 'unclear', {}, unheard);
      return out;
    }
    if (!w.broken)
      add('no answer, Docket is down from now on', 1, 'unclear', {}, (x) => {
        x.broken = 'Docket';
        unheard(x);
      });
  }
  const known = w[`ok_${kind}`] === key;
  const says = /parked|starting|tell/.test(kind);
  /** The function learns that Docket shows this fact, or none. */
  const learn = (x) => {
    if (!says) return;
    if (!step.late) x._lastFact = step.fact;
    if (step.fact) x.told = more(x.told, step.fact);
    if (step.fact === 'lost') x._lossDue = false;
  };
  const accept = (change) => {
    const happens = (x) => {
      if (!known) change(x);
      if (!known && says) x.shown = step.fact;
      x[`ok_${kind}`] = key;
    };
    const heard = (x) => {
      happens(x);
      learn(x);
    };
    add('done', 0, 'done', {}, heard);
    add('answer lost, it happened', 1, 'unclear', {}, happens);
    add('answer lost, it did not happen', 1, 'unclear');
  };
  // A lapsed lease or a lost dispatch is "refused"; "over" is about the run alone.
  const refuse = () =>
    w.run === 'over'
      ? add('refused, the run is over', 0, 'refused', { over: true }, runOver)
      : add('refused', 0, 'refused', { over: false });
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
          Object.assign(x, { custody: false, beatDue: false, want: 'end', ...tryAgain(x) }),
        );
      else
        done((x) => {
          if (!isOver(x)) beat(x, now);
        });
      break;
    case 'report_starting':
      if (!known && !(live && (w.srv === 'starting' || w.srv === 'parked'))) refuse();
      else {
        const taken = !known && w.srv === 'parked' && w.slot === 'deleted';
        const noRoom = (x) => Object.assign(x, { full: true, _full: now + 10 * MIN });
        if (taken) add('refused, the provider is full', w.full ? 0 : 1, 'refused', {}, noRoom);
        if (taken && w.full) break;
        const lapsed = (x) => (x._full = now + 10 * MIN);
        if (!known) add('refused, the lease lapsed', 1, 'refused', { over: false }, lapsed);
        accept((x) => {
          if (x.srv !== 'parked') return;
          if (x.slot === 'deleted') x.slot = 'reserved';
          Object.assign(x, { srv: 'starting', seenAt: now, _chance: false });
        });
      }
      break;
    case 'report_parked':
      if (!known && (!live || w.srv === 'ending')) refuse();
      else accept((x) => x.srv !== 'parked' && Object.assign(x, { srv: 'parked', seenAt: now }));
      break;
    case 'report_deleted':
      if (w.srv === 'queued') refuse();
      else
        accept((x) => {
          Object.assign(x, { slot: 'deleted', _createAt: 0, _boxSeen: false, _full: 0 });
          if (x.box) x.stray = true; // wrong listings, an accepted gap: the sweep finds it (DKT-527)
        });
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
      if (w.run === 'over') add('refused, already over', 0, 'refused', { over: true }, runOver);
      else if (w.run === 'none' || !signedIn) {
        // A refusal proves nothing, unless the runner found no run in Docket.
        add('refused', 0, 'refused', { over: false });
        if (kind === 'park_run' && w.run === 'none')
          add('refused, there is no run', 0, 'refused', { over: false, run: 'none' }, (x) => {
            x._noRun = true;
          });
      } else doneOrBroken((x) => (x.run = kind === 'park_run' ? 'parked' : 'over'));
      break;
    case 'tell': {
      const shows = (x) => (x.shown = step.fact);
      const told = (x) => {
        shows(x);
        learn(x);
        Object.assign(x, { tellFails: 0, _tellAt: 0, _tells: 0, _quiet: 0 });
      };
      if (!live || w.srv === 'ending') add('refused', 0, 'refused', {}, fails);
      else if (w.broken === 'tell') add('fails again', 0, 'refused', {}, fails);
      else {
        add('done', 0, 'done', {}, told);
        add('answer lost, it happened', 1, 'unclear', {}, (x) => (shows(x), fails(x)));
        add('answer lost, it did not happen', 1, 'unclear', {}, fails);
        if (!w.broken)
          add('fails from now on', 1, 'refused', {}, (x) => {
            x.broken = 'tell';
            fails(x);
          });
      }
      break;
    }
    case 'stop_box':
      if (w.halted !== 'not supported') add('done', 0, 'done', {}, (x) => (x.halted = 'stopped'));
      if (w.halted !== 'stopped')
        add('not supported', w.halted ? 0 : 1, 'refused', {}, (x) => (x.halted = 'not supported'));
      break;
    case 'list': {
      const shown = w.box && w.foreign !== 'hidden';
      const seen = (present) => (x) => {
        // One wrong listing proves nothing; two of them a minute apart are an accepted gap.
        if (!present && shown) x._missedBox ||= !!x._missAt && now - x._missAt >= MIN;
        x._missAt = present ? 0 : x._missAt || now;
        Object.assign(x, { blind: 0, ...(!present && { _absentAt: now }) });
        if (!present && shown) x.wakeCost ||= 'vanished';
        if (present) x._listed = true;
        else if (x._missAt && now - x._missAt >= MIN) x._listed = false;
        if (present) x._boxSeen ||= !x.stray && !x.foreign;
        if (present && x.foreign) Object.assign(x, { foreign: 'listed', wakeCost: 'name' });
        // A box that can hold lost work is kept, so the wake can't go on.
        x._strayShown = present && x.stray && x.used;
        // So is a box that wrong listings hid until its slot was freed: the next generation finds an
        // unknown box under its name.
        if (x._strayShown || (present && x._left && x.box)) x.wakeCost ||= 'name';
        if (present && !usable(x)) x.wakeCost ||= 'name';
      };
      if (w.listing === 'unreadable') {
        add('unreadable', 0, 'unclear', {}, (x) => (x.blind ||= now));
        break;
      }
      const present = shown && w.listing !== 'misses';
      add(present ? 'present' : 'absent', 0, 'done', { present }, seen(present));
      if (w.listing) break;
      add('unreadable from now on', 1, 'unclear', {}, (x) => {
        x.listing = 'unreadable';
        x.blind ||= now;
      });
      if (shown && w.foreign)
        add('misses the box once', 1, 'done', { present: false }, seen(false));
      if (shown && !w.foreign)
        add('misses the box from now on', 1, 'done', { present: false }, (x) => {
          x.listing = 'misses';
          seen(false)(x);
        });
      break;
    }
    case 'create':
      createAnswers(w, now, add);
      break;
    case 'prepare': {
      const ready = w.box && w.reach;
      const failed = (x) => Object.assign(x, { _failed: true, wakeCost: 'prepare' });
      if (ready) add('done', 0, 'done', {}, (x) => Object.assign(x, { ready: true, _missAt: 0 }));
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
  return out.flatMap((one) => withFinished(w, one));
}

/**
 * An answer that the run is over also says whether the worker finished. After a finish that the
 * runner hasn't read, it can say so, or still say no: then a later event or answer says yes.
 */
function withFinished(w, one) {
  const { facts, change, label } = one;
  if (!facts.over && facts.run !== 'over') return [one];
  const no = { ...one, facts: { ...facts, finished: false } };
  // The runner could not read the run's state, so it passes the answer on without "over".
  const { run, ...rest } = facts;
  delete rest.over;
  const silent = (x) => {
    change?.(x);
    const _fin = run ? { ...w._fin, done: true, sure: true, clean: facts.clean } : w._fin;
    Object.assign(x, { overTold: w.overTold, want: w.want, _fin });
  };
  const bare = { ...one, label: `${label}, its state unknown`, cost: 1, facts: rest };
  const blank = w.want === 'end' ? [] : [{ ...bare, change: silent }];
  if (w.finished !== 'unread') return [no, ...blank];
  const learn = (x) => {
    change?.(x);
    x.finished = w.stopped || w.endSent ? 'too late' : 'known';
  };
  return [
    no,
    ...blank,
    { ...one, label: `${label}, finished`, facts: { ...facts, finished: true }, change: learn },
  ];
}

function createAnswers(w, now, add) {
  const made = (x) => {
    Object.assign(x, { box: true, stray: false, reach: true, work: 'none' });
    Object.assign(x, { ready: false, tried: false, foreign: '', _lostBox: false });
    Object.assign(x, { stopTried: false });
    startBox(x);
  };
  const failed = (why, queueable, box) => (x) => {
    if (box) made(x);
    if (x.foreign) x.foreign = 'listed';
    Object.assign(x, { wakeCost: why, _failed: true, _queueable: queueable });
  };
  const refused = (change) => (x) => {
    change(x);
    x._createRefused = true;
  };
  if (w.box) {
    add(
      'refused, the name is taken',
      0,
      'refused',
      { capacity: false },
      refused(failed('name', false)),
    );
    if (!w.foreign) add('unclear, the name is taken', 1, 'unclear', {}, failed('name', true), 8);
    return;
  }
  const create = (x) => {
    made(x);
    Object.assign(x, { _boxSeen: true, _queueable: false, _owned: true });
  };
  const noRoom = (x) => Object.assign(x, { full: true, _queueable: true, _calm: now + 10 * MIN });
  add('refused, no capacity', w.full ? 0 : 1, 'refused', { capacity: true }, refused(noRoom));
  if (w.full) return;
  add('done', 0, 'done', {}, create, 2);
  add(
    'refused, no capacity, but a box was made',
    1,
    'refused',
    { capacity: true },
    refused((x) => {
      made(x);
      Object.assign(x, { wakeCost: 'name', _queueable: true });
    }),
  );
  const odd = failed('refused', false, true);
  add('refused, but a box was made', 1, 'refused', { capacity: false }, refused(odd));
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
    // It was the runner on the box that refused, so the listings before it say nothing.
    const over = (x) => Object.assign(runOver(x), { _missAt: 0 });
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
  const started = {
    proc: true,
    heardAt: now,
    work: 'maybe',
    run: 'open',
    signIn: false,
    waits: false,
  };
  const working = { link: true, bound: true, srv: 'working', dead: false, seenAt: now };
  const checks = { reportFailed: false, wakeCost: '', _runKnown: true, _woken: false, _calm: 0 };
  Object.assign(checks, { notice: '', _may: '', _lossDue: false, _lastFact: '', told: '' });
  Object.assign(checks, { _toldKept: false, _cuts: 0, _missAt: 0 });
  add('done', 0, 'done', { run: 'open' }, (x) => {
    Object.assign(x, started, working, checks);
    startBox(x);
  });
  add('unclear, it happened', 1, 'unclear', {}, (x) => {
    Object.assign(x, started);
    startBox(x);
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
    Object.assign(x, { proc: false, link: false, work, signIn: true, _missAt: 0 });
    startBox(x);
    x.stopTried = false;
    if (x.run === 'none') x._noRun = true;
    else x._runKnown = true;
    x._fin = { ...x._fin, done: true, sure: true, clean: work === 'none' };
    // The answer that ends the run is also the newest one about the box.
    if (x.run === 'over') runOver(x)._fin.sure = true;
  };
  const facts = { launch_id: w.launch, stopped: true, run: w.run };
  if (w.work !== 'yes')
    add('stopped and clean', 0, 'done', { ...facts, clean: true }, answered('none'));
  if (w.work !== 'none')
    add('stopped, not clean', 0, 'done', { ...facts, clean: false }, answered('yes'));
  add('not reached', 1, 'unclear', {}, missed);
  add('not reached, but it happened', 1, 'unclear', {}, (x) => {
    missed(x);
    startBox(x);
    Object.assign(x, { proc: false, link: false });
  });
  add('not reached from now on', 1, 'unclear', {}, (x) => {
    x.reach = false;
    missed(x);
  });
}

// ---- everything that can happen next ----

/** What only an answer tells the runner. The rest of a change happened in the world. */
const LEARNT = ['want', 'overTold', 'custody', 'wakeCost', 'tellFails', 'told', 'blind'];
LEARNT.push('_tellAt', '_tells', '_quiet', '_lastFact', '_missAt', '_missedBox');
LEARNT.push(
  '_failed',
  '_queueable',
  '_missed',
  '_woken',
  '_absentAt',
  '_calm',
  '_strayShown',
  '_fin',
);
LEARNT.push('finished', 'notice', '_may', '_lossDue', '_noRun', '_listed', '_toldKept');
LEARNT.push('_createRefused', '_cuts', '_owned', 'stopTried');
/**
 * The runner died before it got the answer: it knows no more than before. Facts that an answer can
 * only add are never put back: an accepted deletion report also clears _boxSeen, and a launch uses
 * the sign-in up.
 */
function unlearn(w, before) {
  for (const name of LEARNT) w[name] = before[name];
  for (const name of ['_boxSeen', '_runKnown', 'signIn']) w[name] &&= before[name];
}

/** Remembers when a lasting fault begins, and forgets it when nothing is wrong. */
function faulty(w, before, now) {
  const down = (one) => [one.full, one.listing, one.broken === 'Docket'].filter(Boolean).length;
  if (down(w) > down(before)) w.faultAt = now;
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
      Object.assign(next.w, { _disturbed: true, reportFailed: false, changedAt: next.now });
      // Pauses are saved, but a restart may start them again. An interrupted call is no try.
      for (const name of ['_fin', '_del', '_list'])
        if (next.w[name]) next.w[name] = { ...next.w[name], at: 0 };
      if (next.w._ask) next.w._ask = { ...next.w._ask, free: true };
      if (step?.kind === 'park_run') next.w._ask = { n: 0, ...w._ask, at: next.now, free: true };
      // The third prepare that a restart cut off counts as failed.
      if (step?.kind === 'prepare') next.w._cuts = (w._cuts ?? 0) + 1;
      if (next.w._cuts >= 3) Object.assign(next.w, { _failed: true, wakeCost: 'prepare' });
      const name = { finish: '_fin', delete: '_del', list: '_list' }[step?.kind];
      if (next.w[name]?.n) next.w[name].n--;
      if (w._woken && !w._sent && w.want === 'run') next.w._calm = next.now + 10 * MIN;
      next.rec = JSON.parse(JSON.stringify(next.rec)); // what a new process reads from disk
      push(`${label} after ${minutes} min`, send(next, { type: 'restarted' }), false, !!minutes);
    }
  };

  const bored = (!step || step.kind === 'list') && dull(w, state.now);
  if (step) {
    for (const one of answers(state)) {
      if (one.cost > (bored ? 0 : w.trouble)) continue;
      let next = { ...state, w: { ...w, trouble: w.trouble - one.cost } };
      if (one.minutes) next = pass(next, one.minutes, found);
      one.change?.(next.w);
      faulty(next.w, w, next.now);
      next.w._lastKey = step.key;
      if (step.kind !== 'list') next.w.changedAt = next.now;
      if (step.kind === 'release_run' && one.result === 'refused' && !one.facts.over)
        next.w.releaseFails = Math.min(3, w.releaseFails + 1);
      if (step.kind === 'park_run') {
        const refused = one.result === 'refused';
        const n = Math.min(3, (w._ask && !w._ask.old ? w._ask.n : 0) + (refused ? 1 : 0));
        next.w._ask = { n, at: next.now, refused };
      }
      if (one.result === 'done') {
        if (step.key === next.w.owed) next.w.owed = '';
        if (step.kind === 'claim') next.w.claimed = true;
        if (step.kind === 'heartbeat') next.w.beatDue = false;
      } else if (REPORTS.has(step.kind)) next.w.reportFailed = true;
      if (one.result !== 'done' && step.kind !== 'launch') {
        const kinds = w._bad?.at === next.now ? w._bad.kinds : [];
        next.w._bad = { at: next.now, kinds: [...new Set([...kinds, w._lastKind])].sort() };
      }
      // A refused starting is dropped; row 4c sends a new one with a new key.
      if (step.kind === 'report_starting' && one.result === 'refused')
        Object.assign(next.w, { _refusedKey: step.key, owed: '' });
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
        !bored &&
        !lostRefusal &&
        (one.cost === 0 || /did not happen|later/.test(one.label))
      ) {
        const crashed = { ...state, w: { ...w } };
        one.change?.(crashed.w);
        faulty(crashed.w, w, state.now);
        unlearn(crashed.w, w);
        crashed.w.trouble = w.trouble - 1;
        if (step.kind === 'create') crashed.w.createEnd = state.now;
        if (step.kind === 'list') crashed.w.foreign = w.foreign; // the record never learnt of it
        restarts(crashed, `${one.label}, RESTART`);
      }
    }
  } else if (state.row !== '0') {
    const after = send(state, { type: 'tick' });
    const still = () =>
      (after.w === w && JSON.stringify(after.rec) === JSON.stringify(state.rec)) ||
      encode(after) === encode(state);
    if (after.step || !still()) push('', after, true);
    else {
      Object.assign(state, { idle: true, next: after.next, row: after.row });
      if (!news(w) && state.row !== '0') {
        wait(decide, state, found, push, send);
        if (w.srv === 'parked' && w.run === 'open' && w.want === 'park')
          push('the open run lapses', { ...state, w: { ...w, run: 'over' } }, true, true);
      }
    }
    if (w.trouble > 0 && state.row !== '0' && !bored)
      restarts({ ...state, w: { ...w, trouble: w.trouble - 1 } }, 'RESTART');
  }
  if (state.row === '0' && !step) {
    const wake = { type: 'want', want: 'run', by: 'docket', reason: WOKEN };
    for (const event of [{ type: 'tick' }, wake, { type: 'restarted' }]) {
      const { action, row, next } = decide.decideBox(state.rec, event, state.now);
      if (action || String(row) !== '0' || next !== null) found.push('a closed record wakes up');
    }
  } else
    events(decide, state, (label, from, sent, own) => {
      let next = { ...from, w: { ...from.w, _disturbed: true, changedAt: from.now } };
      for (const event of sent) next = send(next, event);
      push(label, next, own);
    });
  return out;
}

/** Docket shows the fact that the owner must see, or it is due within the pause of a failed tell. */
function shows(state, found) {
  const { w, row, now } = state;
  if (!found.texts || w.broken === 'Docket' || w._quiet > now) return;
  if (w.endSent || !w.custody || isOver(w) || w.srv === 'ending') return;
  if (!['4d', '5', '8', '10', '11', '15'].includes(row)) return; // a report comes first, for minutes
  const keeps = ['4d', '10'].includes(row) && (launched(w) || w._listed);
  const stands = w.notice && (w.notice === 'lost' || (w.notice === 'unread' ? w.blind : w.box));
  const fact = w._lossDue ? 'lost' : keeps ? 'kept' : stands ? w.notice : '';
  if (fact && w.shown !== fact) found.push(`Docket does not show "${fact}"`);
}

/** Nothing to do now: time passes until `next`. */
function wait(decide, state, found, push, send) {
  const { w, next: due, now } = state;
  shows(state, found);
  // A "deleted" without an answer waits for its pause in the row that sent it first.
  const repeats = w.owed && w._owedKind === 'report_deleted';
  if (state.row === '12' && !repeats) found.push('something delays the report "deleted"');
  // The last finish may have started the box again: its stop is due within the longest pause.
  if (state.row === '10' && w.box && launched(w) && stopDue(w))
    if (due === null || due > w._fin.at + 11 * MIN)
      found.push('a kept box runs on at the provider');
  // A stopped worker's run is asked to park until the answer is no refusal, at most 10 minutes apart.
  const unsure = w.run === 'none' && mayHaveRun(w);
  const asks = w.srv === 'parked' && w.want === 'park' && (w.run === 'open' || unsure);
  const first = ['1', '2', '3a', '4a'].includes(state.row); // something else comes first
  if (asks && !first && w._fin && spent(w._fin) && w.custody)
    if (due === null || !w._ask || due > askLimit(state))
      found.push('a stopped worker keeps its run open');
  const slow = w._del ? 'stuck' : 'unread';
  const since = w._del ? w.deleting : w.blind;
  const row = ['5', '11'].includes(state.row); // elsewhere something else comes first, for minutes
  const tried = has(w, slow) || (w._tellFact === slow && w.tellFails);
  if (row && since && now - since > 71 * MIN && !tried && !w.endSent && w.custody && !isOver(w))
    found.push('nobody is told that a box could not be settled for an hour');
  // Just before the time it names, or a day later if it names none, there is still nothing to do.
  const early = due === null ? now + 24 * 60 * MIN : due - 1_000;
  if (early > now && decide.decideBox(state.rec, { type: 'tick' }, early).action)
    found.push(`row ${state.row}: a tick does something before the next time it names`);
  if (due === null || (w.broken === 'Docket' && now - w.faultAt >= DOWN * MIN)) return;
  if (due <= now) {
    found.push(`row ${state.row}: due now, but a tick does nothing`);
    return;
  }
  const minutes = (due - now) / MIN;
  let next = pass(state, minutes, found, false, true);
  next.w._disturbed = false;
  if (next.w.link) next = send(next, { type: 'agent', state: 'heard' });
  if (!next.step && !news(next.w)) next = send(next, { type: 'tick' });
  push(`${+minutes.toFixed(1)} min pass`, next, true, true);
}

/**
 * A bound: while a worker works, waits or is kept, things happen in the first 10 minutes or after an
 * hour. In between only the ages differ.
 */
function dull(w, now) {
  const quiet = (now - w.changedAt) / MIN;
  if (quiet <= 1.5 || quiet >= 60) return false;
  const works = quiet > 10.5 && w.link && w.want === 'run';
  const waits = w.want === 'park' && w.srv === 'parked' && w.run === 'parked';
  const over = !w.proc && (w.ended || !w.custody);
  return works || (waits && (w.box ? has(w, 'kept') : w.slot === 'deleted')) || (over && w.box);
}

/** The run of a waiting worker is parked, or nobody could find out that there is none. */
const mayRest = (w) => w.run === 'parked' || (w.run === 'none' && mayHaveRun(w));

/** What the owner, Docket, the worker and the provider do by themselves. */
function events(decide, state, deliver) {
  const { w } = state;
  const change = (fields) => ({ ...state, w: { ...w, ...fields } });
  const live = w.claimed && w.custody && !isOver(w) && w.srv !== 'ending';
  const trouble = w.trouble - 1;
  const want = (value, by, reason) => ({ type: 'want', want: value, by, reason });
  const again = tryAgain(w, state.step?.kind === 'finish');

  const heard = news(w);
  if (heard === 'custody')
    deliver(
      'the heartbeat is refused',
      change({ custody: false, want: 'end', ...again }),
      [{ type: 'custody_lost' }],
      true,
    );
  const unread = w.finished === 'unread';
  if (heard === 'run' || (unread && live && !w.beatDue)) {
    const finished = unread ? (w.stopped || w.endSent ? 'too late' : 'known') : '';
    deliver(
      `the runner reads that the run is ${unread ? 'finished' : 'over'}`,
      change({ overTold: true, want: 'end', finished, ...again }),
      [{ type: 'run_over', finished: unread }],
      true,
    );
  }
  if (dull(w, state.now)) return;
  if (w.late && !w.box) {
    const stray = w.late === 'after';
    const box = { late: '', box: true, reach: true, work: 'none', stray };
    deliver(stray ? 'a box of a given-up create appears' : 'the late box appears', change(box), []);
  }
  // A bound: a lasting fault ends at once, after one more listing or after an hour; Docket is down
  // for a minute or for a quarter of an hour.
  const lasted = (state.now - w.faultAt) / MIN;
  const ends = lasted <= 1.5 || (lasted >= 9.5 && lasted <= 12) || lasted >= 60;
  if (w.listing && ends) deliver('the listing is right again', change({ listing: '' }), []);
  if (w.full && ends) deliver('the provider has room again', change({ full: false }), []);
  if (w.broken === 'Docket' && (lasted <= 1.5 || lasted >= DOWN)) {
    // Nobody can keep the limit of 2 minutes while Docket is down, so it starts again. The 40
    // minutes of a start go on from the first accepted report, as in Docket.
    const again = w.dead && w.srv !== 'starting';
    const back = { broken: '', seenAt: again ? state.now : w.seenAt };
    deliver('Docket answers again', change(back), [], true);
  }
  // A bound: park_run works again right after a refusal that starts the long pauses.
  if (w.broken === 'park_run' && w._ask?.n >= 3 && w._ask.at === state.now)
    deliver('Docket accepts park_run again', change({ broken: '' }), []);
  if (w.box && !w.proc && !w.link && ((w.endSent && isOver(w)) || !w.custody)) {
    const gone = { box: false, work: 'none', stray: false, foreign: '', _lostBox: true };
    deliver('the owner removes the kept box', change(gone), []);
  }
  if (w.trouble > 0 && w.srv === 'parked' && w.run === 'parked' && w.want === 'park')
    deliver('Docket gives the parked run up', change({ trouble, run: 'over' }), []);
  if (live && w.want === 'run' && w.parks > 0) {
    // A park while no run exists counts as an end: nothing was launched yet, or an answer said
    // that there is no run. So does a park after the function gave the ticket up by itself,
    // which nobody can see from outside: the one fact that is read from the record, on purpose.
    const event = want('park', 'owner', OWNER_STOP);
    const gaveUp = state.rec.want === 'end';
    const none = gaveUp || !mayHaveRun(w);
    const stop = { parks: w.parks - 1, want: none ? 'end' : 'park', stopped: none };
    if (none && !gaveUp) Object.assign(stop, again);
    // The pause of the last call may outlive a wake, but the three quick tries start again.
    stop._ask = w._ask && { ...w._ask, old: true, free: true };
    if (none && !w.endSent) stop._asked = OWNER_STOP;
    // The function may just have given up by itself, which starts the tries again.
    if (!stop._fin && spent(w._fin) && !w._fin.self)
      stop._fin = {
        ...w._fin,
        n: 0,
        done: false,
        sure: false,
        self: true,
        flying: state.step?.kind === 'finish',
      };
    deliver('the owner stops it', change({ ...stop, _reason: OWNER_STOP }), [event]);
  }
  if (live && w.want === 'park' && w.waits && w._reason === WORKER_PARK && w.parks > 0)
    deliver(
      'the owner stops the waiting worker',
      change({ parks: w.parks - 1, _reason: OWNER_STOP }),
      [want('park', 'owner', OWNER_STOP)],
    );
  // A cancel also replaces an end that the function or Docket set.
  const open = w.want !== 'end' || (!w.stopped && !w.endSent && w.finished !== 'known');
  if (live && w.cancels > 0 && open) {
    const run = w.run === 'none' ? 'none' : 'over';
    const cancel = {
      cancels: w.cancels - 1,
      want: 'end',
      stopped: true,
      run,
      overTold: true,
      ...again,
    };
    // An owner stop may have become an end already (without a run, or after the function gave
    // up), and the first one stays.
    const stays = w.want === 'park' && (w._fin?.self || !['open', 'parked'].includes(w.run));
    if (!w.endSent && !stays) cancel._asked = CANCELED;
    deliver('the ticket is canceled', change(cancel), [want('end', 'ticket', CANCELED)]);
    // A bound: not for a run that its worker parked, whose release the failed wakes cover.
    if ((w.run === 'open' || (w.run === 'parked' && !w.waits)) && w.want !== 'end') {
      const stop = { ...cancel, run: w.run, overTold: false };
      if (!stays) stop._asked = OWNER_END;
      deliver('the owner ends it', change(stop), [want('end', 'owner', OWNER_END)]);
    }
  }
  if (live && w.srv === 'parked' && mayRest(w) && w.want === 'park' && w.wakes > 0) {
    const strange = w._strayShown || (w._listed && !usable(w));
    const wakeCost = vanished(w) ? 'vanished' : strange ? 'name' : '';
    const wake = { wakes: w.wakes - 1, want: 'run', _woken: true, wakeCost, _failed: false };
    if (w._fin)
      wake._fin = {
        ...w._fin,
        n: 0,
        done: false,
        sure: false,
        self: false,
        flying: state.step?.kind === 'finish',
      };
    Object.assign(wake, { _sent: false, _calm: 0, _full: 0 });
    // Only work lost is still to be told.
    const lost = w.notice === 'lost' ? 'lost' : '';
    Object.assign(wake, { notice: lost, _may: lost, told: has(w, lost || '-') ? lost : '' });
    Object.assign(wake, { tellFails: 0, _tellAt: 0, _cuts: 0 });
    if (!lost) wake._lastFact = '';
    wake._toldKept = w._toldKept && state.step?.kind === 'tell';
    const woken = change({ ...wake, _missed: 0 });
    if (w.link) Object.assign(woken.w, { link: false, heardAt: state.now });
    // An answer to the last wait's tell says nothing about what the owner must see from now on.
    if (state.step) woken.step = { ...state.step, late: true };
    deliver('WAKE', woken, [want('run', 'docket', WOKEN)]);
  }
  if (w.link && w.proc && live) {
    const still = { proc: false, link: false };
    if (w.want === 'run' && w.parks > 0) {
      const park = { parks: w.parks - 1, want: 'park', run: 'parked', _reason: WORKER_PARK };
      park.waits = true;
      deliver('the worker parks', change(park), [want('park', 'worker', WORKER_PARK)]);
    }
    if (w.run === 'open' && w.want === 'end' && w.parks > 0) {
      const park = { parks: w.parks - 1, run: 'parked', waits: true };
      deliver('the worker parks although it ends', change(park), [
        want('park', 'worker', WORKER_PARK),
      ]);
    }
    if (w.run === 'open') {
      const ended = { type: 'agent', state: 'ended' };
      const over = { ...still, run: 'over', ...again };
      const known = {
        overTold: true,
        want: 'end',
        finished: w.want === 'end' ? 'too late' : 'known',
      };
      deliver('the worker finishes', change({ ...over, ...known }), [
        { type: 'run_over', finished: true },
        ended,
      ]);
      // The runner sees the agent end before it reads the run.
      if (w.trouble > 0) {
        const later = { finished: 'unread', trouble, want: w.want === 'run' ? 'end' : w.want };
        later._failed = w.want === 'run';
        deliver('the worker finishes, which is read later', change({ ...over, ...later }), [ended]);
      }
    }
    if (w.trouble > 0) {
      const wanted = w.want === 'run';
      const died = { ...still, trouble, want: wanted ? 'end' : w.want, _failed: wanted };
      if (wanted) Object.assign(died, again);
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
  if (row === '0')
    return settled && ((unknown(w) && !w._listed) || (!w.box && w.slot !== 'reserved'));
  if (!state.idle) return false;
  // After our end, or without custody, Docket tells the owner from the box state (DKT-527).
  const deaf = w.broken === 'tell' && w.tellFails >= 3; // it goes on trying, every 10 minutes
  const told = (fact) => has(w, fact) || deaf || w.endSent || !w.custody;
  const slow = told('stuck') || told('unread');
  // A box in which no agent ran is deleted, unless this record didn't create it as far as anyone can
  // tell, or it may be an old one with lost work.
  const strange = w.foreign || w.used || w._createRefused;
  const keeps = w._fin ? w.stopTried || !launched(w) : strange;
  const kept = w.box && told('kept') && keeps;
  if (w.broken === 'delete' && w.box && !w.proc && slow) return true;
  if (w.listing === 'unreadable' && !w.proc && slow) return true;
  if (w.full && w.want === 'run' && w.srv === 'parked' && w.slot === 'deleted') return true;
  if (w.srv === 'working' && w.want === 'run') return w.run === 'open' && w.link;
  if (w._lossDue && w.want === 'park' && !told('lost')) return false;
  if (w.want === 'park' && w.srv === 'parked' && mayRest(w))
    return kept || ((!w.box || w.stray) && w.slot === 'deleted');
  return kept && settled;
}

const textsOf = new WeakMap();
/**
 * The one text of each fact: what two tells begin with that differ only in what the worker waits
 * for, with the punctuation between the two left out.
 */
export function factTexts(decide) {
  if (textsOf.has(decide)) return textsOf.get(decide);
  const clean = 'finish: stopped and clean';
  const dirty = 'finish: stopped, not clean';
  const ends = {
    kept: [dirty],
    lost: [dirty, 'tell: done', 'the box vanishes'],
    stuck: [clean, 'delete: fails from now on'],
    unread: [clean, 'list: unreadable from now on'],
  };
  const texts = new Map();
  for (const [fact, script] of Object.entries(ends)) {
    const [one, two] = ['the worker parks', 'the owner stops it'].map((park) => {
      const { state } = play(decide, ['launch: done', park, ...script, '@tell'], { texts: null });
      return state.step.body?.reason ?? '';
    });
    let n = 0;
    while (n < one.length && one[n] === two[n]) n++;
    const text = one.slice(0, n).replace(/[\s\p{P}]+$/u, '');
    assert.ok(text.length > 5, `a tell starts with the fact "${fact}": ${one} / ${two}`);
    assert.ok(one.length > n && two.length > n, `the tell "${one}" says what the worker waits for`);
    texts.set(fact, text);
  }
  for (const [fact, text] of texts)
    for (const [other, said] of texts)
      assert.ok(fact === other || !said.startsWith(text), `"${fact}" and "${other}" start alike`);
  textsOf.set(decide, texts);
  return texts;
}

/**
 * Walks one path from the first state: the world answers well and time passes, until the next
 * label of the script is on offer. "@finish" stops while that call is under way. Returns the state
 * after the last entry, with the labels it went through.
 */
export function play(decide, script, options = {}) {
  const { identity, world, shapes, texts = factTexts(decide) } = options;
  const plenty = { trouble: 9, parks: 9, wakes: 9, cancels: 9 };
  let state = firstState(decide, plenty, identity, world);
  const trace = [];
  const found = Object.assign([], { texts });
  for (const wanted of script) {
    for (let steps = 0; ; steps++) {
      assert.ok(steps < 300, `the case never offers "${wanted}" after: ${trace.join(' > ')}`);
      if (typeof wanted === 'object') {
        state = call(decide, state, wanted, found, shapes);
        trace.push(`${wanted.want ?? wanted.state ?? wanted.type} sent`);
        break;
      }
      if (wanted === `@${state.step?.kind}`) break;
      const next = successors(decide, state, found, shapes);
      const match = next.find((one) => one.label === wanted) ?? next.find((one) => one.own);
      assert.ok(match, `the case is stuck before "${wanted}" after: ${trace.join(' > ')}`);
      state = match.state;
      if (match.label) trace.push(match.label);
      if (match.label === wanted) break;
    }
  }
  return { state, trace, found: [...found] };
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
  // texts: the one text of each fact, if not the function's own.
  const { from, bounds = {}, stopAtFirst = false, shapes, sample, oldAnswers = 8 } = options;
  const { texts = factTexts(decide) } = options;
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
  // stopAtFirst: true stops at the first problem, a pattern at the first one that it matches.
  const wanted = () =>
    [...problems.keys()].filter((name) => stopAtFirst === true || stopAtFirst.test(name));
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
    const found = Object.assign([], { rows, texts });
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
    if (stopAtFirst && wanted().length) break;
  }
  const states = good.length;
  if (queue.length > max)
    note(`more than ${max} states: a saved fact grows without end, or the bound is too low`, -1);
  else if (!stopAtFirst || !wanted().length) {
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
