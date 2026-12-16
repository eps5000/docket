/**
 * DKT-578: exhaustive search over the real box decision function (design v7.15, "How it is checked").
 *
 * box-search-world.mjs simulates the provider, the remote agent and Docket. Every state that the
 * function and that world can reach within the bounds is visited once, and the rules are judged by
 * what happened in the world.
 *
 * CI runs the small bounds: about 120,000 states, 20 seconds. DOCKET_BOX_SEARCH=full runs all of them
 * on a devbox: 6 million states, six minutes and 1.4 GB, if node gets --max-old-space-size=1600.
 * A function that sends more calls visits more states and can need half as much again.
 *
 * The state store (atomic writes, a record that can't be read), the proof that work is on origin
 * and setup on a real box are DKT-563's. Here "finish" only says what it found.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CANCELED, CI_BOUNDS, IDENTITY, MIN, OWNER_END, OWNER_STOP } from './box-search-world.mjs';
import { START, WOKEN, WORKER_PARK } from './box-search-world.mjs';
import { factTexts, firstState, play, search, unknown } from './box-search-world.mjs';

const FULL = process.env.DOCKET_BOX_SEARCH === 'full';
// DOCKET_BOX_STATE tests another file with the same interface, for example a scratch copy.
const source = process.env.DOCKET_BOX_STATE ?? '../lib/workers/box-state.mjs';
const real = await import(source).catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return null;
});
const box = () => {
  assert.ok(real, 'tools/docket-chats/lib/workers/box-state.mjs does not exist yet');
  return real;
};

const ROWS = [
  ...['0', '1', '2', '3', '3a', '4a', '4b', '4c', '4d', '5', '6', '7a', '7b'],
  ...['8', '9', '10', '11', '12', '13', '14', '15', '16', '17'],
];
/**
 * Trouble is one lost, late or refused answer, one call that fails from now on, one runner restart
 * (0, 15 or 70 minutes), one dead agent, lost link, vanished box or lost ticket. Parks, wakes and
 * cancels come on top. Two starts have a box that this record never created: the first listing
 * shows it (visible), or misses it (hidden). In the third, "given up", the ticket is claimed again
 * after an unclear create, and that create's box can show up at any time. The last two
 * start later, at a moment that would cost too much trouble to reach: after a box with work was
 * lost, or with an owner's stop while the first launch is under way.
 *
 * One more bound (dull in the world): while a worker works, waits or is kept, events and trouble come
 * in the first 10 minutes after the last change, or after an hour. In between only ages differ.
 */
const BOUNDS = FULL
  ? [
      { trouble: 1, parks: 1, wakes: 1, cancels: 1 },
      { trouble: 2, parks: 0, wakes: 0, cancels: 0 },
      { trouble: 0, parks: 2, wakes: 2, cancels: 1 },
      { trouble: 0, parks: 3, wakes: 3, cancels: 0 },
      { trouble: 2, parks: 0, wakes: 0, cancels: 1, start: 'visible' },
      { trouble: 2, parks: 0, wakes: 0, cancels: 1, start: 'hidden' },
      { trouble: 1, parks: 0, wakes: 0, cancels: 1, start: 'given up' },
      { trouble: 0, parks: 2, wakes: 2, cancels: 0, start: 'given up' },
      { trouble: 1, parks: 1, wakes: 1, cancels: 0, start: 'after a loss' },
      { trouble: 1, parks: 0, wakes: 0, cancels: 1, start: 'stopped in the launch' },
    ]
  : [
      { trouble: 0, parks: 1, wakes: 1, cancels: 1 },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0 },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0, start: 'visible' },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0, start: 'hidden' },
      { trouble: 0, parks: 0, wakes: 0, cancels: 1, start: 'given up' },
      { trouble: 1, parks: 0, wakes: 1, cancels: 0, start: 'after a loss' },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0, start: 'stopped in the launch' },
    ];
const DEEP = FULL ? 1 : 0; // trouble added to the cases that the CI search covers almost as well
const MAX_STATES = FULL ? 5_000_000 : CI_BOUNDS.max;

const foreign = (how) => ({ box: true, foreign: how, work: 'yes' });
const list = (problems) =>
  problems
    .slice(0, 20)
    .map(({ name, count, path }) => `\n- ${name} (${count} times)\n    ${path}`)
    .join('') + (problems.length > 20 ? `\n  and ${problems.length - 20} more` : '');
const clean = (result, label) =>
  assert.equal(result.problems.length, 0, `${label}:${list(result.problems)}`);

// ---- the search itself ----

const WORKING = ['launch: done'];
const PARKED = [...WORKING, 'the worker parks', 'report_parked: done'];
const DIRTY = [...PARKED, 'finish: stopped, not clean'];
/** The kept box vanished, and that was told. */
const LOST = [...DIRTY, 'tell: done', 'the box vanishes', 'tell: done'];

const bodies = new Map(); // one example of each shape the function sent, by kind
const keep = (kind, body) => {
  const shape = `${kind} ${JSON.stringify(body)?.replace(/\d+/g, '0')}`;
  if (bodies.size < 5_000 && !bodies.has(shape)) bodies.set(shape, { kind, body });
};
/** Starts in the middle, by the walk that leads there. */
const STARTS = {
  'after a loss': [...LOST, 'report_deleted: done'],
  'stopped in the launch': ['@launch', 'the owner stops it'],
};
const perRow = new Map();
const samples = []; // states for the test of unknown values
const reached = new Map();

test('every reachable state is safe and leads to closed, at work, parked, or kept and told', (t) => {
  const decide = box();
  const started = Date.now();
  let states = 0;
  const problems = [];
  for (const { start = 'queue', ...bounds } of BOUNDS) {
    const again = start === 'given up';
    const world = again ? { late: 'after' } : /hid|vis/.test(start) ? foreign(start) : {};
    const first = STARTS[start]
      ? play(decide, STARTS[start]).state
      : firstState(decide, bounds, again ? claimedAgain(decide) : {}, world);
    first.w = { ...first.w, ...bounds };
    const result = search(decide, {
      from: [first],
      bounds: { ...bounds, max: MAX_STATES },
      shapes: keep,
      oldAnswers: 8,
      sample: (state, id) => {
        const few = (perRow.get(state.row) ?? 0) + 1;
        perRow.set(state.row, few);
        if (few <= 20 || id % (FULL ? 997 : 47) === 0) samples.push(state);
      },
    });
    states += result.states;
    for (const [row, count] of result.rows) reached.set(row, (reached.get(row) ?? 0) + count);
    problems.push(...result.problems);
    t.diagnostic(`${JSON.stringify({ start, ...bounds })}: ${result.states} states`);
  }
  const rows = ROWS.map((row) => `${row}: ${reached.get(row) ?? 0}`).join(', ');
  const memory = `${Math.round(process.resourceUsage().maxRSS / 1024)} MB at most`;
  const time = `${((Date.now() - started) / 1000).toFixed(1)} s`;
  t.diagnostic(`${states} states in ${time}, ${memory}; rows ${rows}`);
  clean({ problems }, `${states} states`);
});

/** What the function does with each saved word, one level deep, replaced by one nobody knows. */
function unknownValues(decide, seen) {
  const keep = new Set([...Object.keys(IDENTITY), 'key', 'kind']);
  const harm = new Set();
  const spoiled = function* (record, path = []) {
    for (const [name, value] of Object.entries(record)) {
      if (keep.has(name)) continue;
      const put = (inner) => ({ ...record, [name]: inner });
      if (typeof value === 'string' && /^[a-z_]+$/.test(value))
        yield { record: put('sideways'), name: [...path, name].join('.') };
      else if (value && typeof value === 'object' && !Array.isArray(value) && !path.length)
        for (const one of spoiled(value, [name])) yield { record: put(one.record), name: one.name };
    }
  };
  for (const { rec, w, step, now } of samples) {
    if (step) continue;
    for (const { record, name } of spoiled(rec)) {
      const result = decide.decideBox(record, { type: 'tick' }, now + 60 * MIN);
      const row = String(result.row);
      const kind = result.action?.kind;
      seen?.(row);
      const harmful =
        (kind === 'delete' && w.box && (w.work !== 'none' || w.proc || w.foreign)) ||
        (kind === 'report_deleted' && w.box && !unknown(w) && !w._missedBox) ||
        (kind === 'launch' && w.proc) ||
        (row === '17' && kind && kind !== 'tell');
      if (harmful) harm.add(`${name} unknown: ${kind} at row ${row}`);
    }
  }
  return [...harm];
}

test('an unknown value in the record destroys nothing and is told', () => {
  const decide = box();
  assert.ok(samples.length > 100, 'the search left its samples');
  const seen = (row) => reached.set(row, (reached.get(row) ?? 0) + 1);
  assert.deepEqual(unknownValues(decide, seen), []);
});

test('the search and the unknown values reach every row of the table', () => {
  box();
  assert.deepEqual(
    // 17 is for facts nobody foresaw. 7b and 16 only change facts: the decision goes on through the
    // table and carries the number of the row that acts. 3a only repeats a report, which carries the
    // row that sent it first. Their breaks below show that they work.
    ROWS.filter((row) => !reached.get(row) && !['3a', '7b', '16', '17'].includes(row)),
    [],
    'rows never reached',
  );
  assert.deepEqual(
    [...reached.keys()].filter((row) => !ROWS.includes(row)),
    [],
    'rows that the table does not have',
  );
});

// ---- bodies against the host API ----

/**
 * The host API's own schemas, taken out of server/src/api/agent-workers.ts each time, with the
 * schema that each route really uses. Nothing is copied here, so nothing can drift apart: a renamed
 * route, a new required field or a tighter limit fails the test below.
 */
function hostSchemas() {
  const file = new URL('../../../server/src/api/agent-workers.ts', import.meta.url);
  const text = readFileSync(file, 'utf8');
  const { z } = createRequire(new URL('../../../server/package.json', import.meta.url))('zod');
  const ts = createRequire(new URL('../../../package.json', import.meta.url))('typescript');
  const parsed = ts.createSourceFile('agent-workers.ts', text, ts.ScriptTarget.Latest, true);
  const constants = parsed.statements.filter(
    (one) => ts.isVariableStatement(one) && /^const \w+ =\s*z\b/.test(one.getText()),
  );
  const names = constants.map((one) => one.declarationList.declarations[0].name.getText());
  const code = `${constants.map((one) => one.getText()).join('\n')}\nreturn { ${names.join()} };`;
  // DKT-750: a box name's pattern comes from shared/src/api/agent-workers.ts, read the same way.
  const shared = readFileSync(
    new URL('../../../shared/src/api/agent-workers.ts', import.meta.url),
    'utf8',
  );
  const pattern = shared.match(/export const BOX_NAME = (\/.+\/[a-z]*);/)?.[1];
  assert.ok(pattern, 'BOX_NAME moved in shared/src/api/agent-workers.ts');
  const BOX_NAME = new Function(`return ${pattern}`)();
  // DKT-775: why an SSH worktree is kept, from the same file.
  const kept = shared.match(/export const WORKTREE_KEPT = (\[[^\]]+\]) as const;/)?.[1];
  assert.ok(kept, 'WORKTREE_KEPT moved in shared/src/api/agent-workers.ts');
  const WORKTREE_KEPT = new Function(`return ${kept}`)();
  const schemas = new Function('z', 'BOX_NAME', 'WORKTREE_KEPT', ts.transpile(code))(
    z,
    BOX_NAME,
    WORKTREE_KEPT,
  );
  const routes = new Map();
  for (const [, route, name] of text.matchAll(
    /app\.post\('([^']+)'(?:(?!app\.(?:post|get))[\s\S])*?await body\(c, (\w+)\)/g,
  ))
    routes.set(route, schemas[name]);
  return routes;
}
const ROUTES = {
  report_starting: '/agent/dispatches/:id/state',
  report_parked: '/agent/dispatches/:id/state',
  report_deleted: '/agent/boxes/events',
  end_dispatch: '/agent/dispatches/:id/end',
  requeue_dispatch: '/agent/dispatches/:id/requeue',
};

test("every report, end and requeue body fits the host API's own schema", () => {
  box();
  const routes = hostSchemas();
  const sent = new Set();
  for (const { kind, body } of bodies.values()) {
    sent.add(kind);
    const schema = routes.get(ROUTES[kind]);
    assert.ok(schema, `the host API has no route ${ROUTES[kind]}`);
    const lease = kind === 'report_deleted' ? { lease_token: 'a'.repeat(64) } : {};
    const result = schema.safeParse({ ...body, ...lease });
    assert.ok(result.success, `${kind} ${JSON.stringify(body)}: ${result.error}`);
    if (kind === 'report_starting') assert.equal(body.state, 'starting');
    if (kind === 'report_parked') assert.equal(body.state, 'parked');
    if (kind !== 'report_deleted') continue;
    assert.equal(body.event, 'deleted');
    assert.equal(body.dispatch_id, IDENTITY.dispatchId);
    assert.equal(body.box_name, IDENTITY.boxName);
    assert.equal(body.provider, IDENTITY.provider);
  }
  assert.deepEqual([...sent].sort(), Object.keys(ROUTES).sort(), 'every kind was sent');
});

test('the host schemas are really read: a wrong body is refused', () => {
  const routes = hostSchemas();
  for (const [kind, route] of Object.entries(ROUTES)) {
    const schema = routes.get(route);
    assert.ok(schema, `the host API has no route ${route} for ${kind}`);
    assert.equal(schema.safeParse({}).success, false, `${route} refuses an empty body`);
  }
  const requeue = routes.get(ROUTES.requeue_dispatch);
  assert.ok(requeue.safeParse({ idempotency_key: 'k', reason: 'No room' }).success);
  const outcome = { idempotency_key: 'k', reason: 'No room', outcome: 'failed' };
  assert.equal(requeue.safeParse(outcome).success, false, 'a requeue has no outcome');
});

// ---- the interface ----

test('a record is plain JSON, and the function changes neither its input nor the clock', () => {
  const decide = box();
  const record = decide.newBoxRecord(IDENTITY);
  assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
  assert.equal(typeof record.seq, 'number', 'the one counter is record.seq');
  const before = JSON.stringify(record);
  const first = decide.decideBox(record, { type: 'tick' }, START);
  assert.equal(JSON.stringify(record), before);
  assert.deepEqual(decide.decideBox(record, { type: 'tick' }, START), first);
  assert.equal(first.action.kind, 'claim');
});

test('round 4, 6: a ticket claimed again never reuses a key', () => {
  const decide = box();
  const key = (claimAttempt) =>
    decide.decideBox(decide.newBoxRecord({ ...IDENTITY, claimAttempt }), { type: 'tick' }, START)
      .action.key;
  assert.notEqual(key(1), key(2));
});

// ---- the findings of five code reviews and two design reviews ----

const DELETED = [...PARKED, 'finish: stopped and clean', 'report_deleted: done'];
/** A box that lived for 20 minutes is deleted; then a slot is taken and given back without a box. */
const twoSlots = (restart = '') => [
  ...[...WORKING, '10 min pass', '10 min pass', 'the worker parks', 'finish: stopped and clean'],
  ...[`report_deleted: done${restart}`, 'WAKE', 'report_starting: done', 'the ticket is canceled'],
];
const WAKE = { type: 'want', want: 'run', by: 'docket', reason: WOKEN };
const times = (n, ...steps) => Array(n).fill(steps).flat();
const count = (trace, start) => trace.filter((one) => one.startsWith(start)).length;
const sends = (trace, start) => trace.some((one) => one.startsWith(start));
/** The walk ends at the end of the ticket: its outcome and its reason. */
const endsAs =
  (outcome, reason = '') =>
  ({ state }) => {
    const { body } = state.step;
    assert.ok([outcome].flat().includes(body.outcome), `${body.outcome}: ${body.reason}`);
    assert.ok(body.reason.includes(reason), `"${body.reason}" doesn't say "${reason}"`);
  };
const noTell = ({ trace }) => assert.ok(!sends(trace, 'tell'), trace.join(' > '));
const LATE = times(7, '10 min pass'); // more than an hour
const FAILED = 'launch: unclear, it did not happen';
const NO_SUCCESS = ['failed', 'interrupted'];
const RELAUNCH = ['finish: stopped, not clean', 'launch: done'];
const AGAIN = ['WAKE', 'launch: done', 'the worker parks', 'finish: stopped, not clean'];
const BLIND = 'list: misses the box from now on';
/** A worker's box under a given-up name is kept; wrong listings hide it, and it is woken. */
const HIDDEN = [
  ...[...DIRTY, 'tell: done', BLIND, 'report_deleted: done', 'WAKE'],
  'the listing is right again',
];

/** A worker parks with unpushed work while the provider's listing can't be read. */
const UNSEEN = [
  ...['launch: done', '10 min pass', 'list: unreadable from now on', 'the worker parks'],
  'finish: stopped, not clean',
];
const DOWN = 'report_starting: no answer, Docket is down from now on';
/** The runner can't reach the box any more, and all tries of finish are used. */
const OUT = ['finish: not reached from now on', ...times(2, 'finish: not reached')];
/** A worker waits, and nobody could find out whether its launch opened a run. Its box is gone. */
const UNSURE = [
  ...['@launch', 'the owner stops it', FAILED, ...OUT, ...times(3, 'park_run: refused')],
  ...['the box vanishes', 'report_deleted: done', 'WAKE'],
];
/** An owner stop whose park_run is refused three times. */
const REFUSED = [
  ...['launch: done', 'the link is lost for 90 s', 'the owner stops it'],
  ...['finish: stopped, not clean', 'park_run: fails from now on'],
  ...times(2, 'park_run: fails again'),
];
const CUT = 'prepare: done, RESTART after 0 min';
/** Docket is down while a wake asks for a new slot. */
const SILENT = 'no answer, Docket is down';
const ASKING = [...LOST, 'report_deleted: done', 'WAKE', `report_starting: ${SILENT} from now on`];
/** The starting has had no answer for 15 minutes, and the last try gets none either. */
const askedLong = (happened) => [
  ...[...ASKING, ...times(14, `report_starting: ${SILENT}`), 'Docket answers again'],
  `report_starting: answer lost, it ${happened}`,
];
/** What was sent after the first such label. */
const since = (trace, label) => trace.slice(trace.indexOf(label) + 1);
const noStarting =
  (label) =>
  ({ state, trace }) => {
    assert.ok(!sends(since(trace, label), 'report_starting'), trace.join(' > '));
    assert.ok(sends(since(trace, label), 'report_parked: done'), trace.join(' > '));
    assert.equal(state.w.srv, 'parked', trace.join(' > '));
  };
/** Docket accepted the starting 70 minutes before the runner, which was off, repeats it. */
const REPEATED = [
  ...[...DELETED, 'WAKE', 'report_starting: done, RESTART after 70 min', 'heartbeat: done'],
  ...['report_starting: done', '@create'],
];
const UNREADABLE = 'list: unreadable from now on';
/**
 * No listing is readable, and Docket is down when a runner that was off for so many minutes says
 * hello. It was told in the first minute that no agent runs, and counts from there.
 */
const OUTAGE = (minutes) => [
  ...['create: refused, no capacity', UNREADABLE, '1 min pass', 'list: unreadable'],
  ...['RESTART after 0 min', `heartbeat: ${SILENT} from now on`],
  ...[`heartbeat: ${SILENT}, RESTART after ${minutes} min`, `heartbeat: ${SILENT}`],
  'Docket answers again',
];
const READABLE = 'the listing is right again';

/**
 * Each case walks to the finding's moment and then searches everything that follows, with `more`
 * further trouble. `then` looks at the walk itself. Findings not listed here were removed with
 * their case (design, "What is cut") or belong to the store, the remote proof or the loop.
 */
const CASES = [
  // round 1
  ['round 1, 1: a slow create is not lost', ['create: unclear, it happened']],
  [
    'round 1, 5; round 2, 6; round 3, 8: a failed deletion report is repeated unchanged',
    [
      ...['launch: done', 'the worker parks', 'finish: stopped and clean'],
      ...['report_deleted: answer lost, it happened', 'report_deleted: answer lost, it happened'],
    ],
    { more: 1 },
  ],
  [
    'round 1, 6: a new box after a wake is prepared again',
    [...DELETED, 'WAKE', 'create: done', 'launch: done'],
    { then: ({ trace }) => assert.equal(trace.filter((x) => x === 'prepare: done').length, 2) },
  ],
  // round 2
  [
    'round 2, 1: the agent is stopped before its box is deleted',
    ['launch: done', 'the worker finishes', 'delete: done'],
    { then: ({ trace }) => assert.ok(trace.includes('finish: stopped and clean')) },
  ],
  [
    'round 2, 2: an unreadable listing is not a missing box',
    [...DIRTY, 'list: unreadable from now on', 'the listing is right again', 'list: present'],
  ],
  ['round 2, 4: a wake whose new box fails', [...DELETED, 'WAKE', 'prepare: failed']],
  [
    'round 2, 8: "Stopped by the owner" reaches Docket',
    ['launch: done', 'the owner stops it', '@report_parked'],
    { then: ({ state }) => assert.match(state.step.body.reason, new RegExp(OWNER_STOP)) },
  ],
  // round 3
  [
    'round 3, 1: a wake during the deletion',
    [...PARKED, 'finish: stopped and clean', '@delete', 'WAKE'],
    { more: 1 },
  ],
  [
    'round 3, 2: a listing that lags and a refused create keep the unknown box',
    ['list: absent', 'create: refused, the name is taken'],
    { world: foreign('hidden') },
  ],
  [
    'round 3, 3: the remote agent outlives its link',
    ['launch: unclear, it happened', 'finish: not reached'],
    { more: 1 },
  ],
  ['round 3, 4: a restart while the agent works', ['launch: done', 'RESTART after 15 min']],
  ['round 3, 5: a refused delete is no deletion', [...PARKED, 'delete: fails from now on']],
  [
    'round 3, 6: a box that appears late',
    ['create: unclear, the box appears later', '5 min pass', 'the late box appears'],
  ],
  ['round 3, 9: a box that cannot be prepared', ['prepare: failed']],
  [
    'round 3, 10: a park whose box is out of reach',
    ['launch: done', 'the worker parks', 'finish: not reached from now on'],
  ],
  // round 4
  [
    'round 4, 1: a kept box is checked again after its wake',
    [...DIRTY, 'WAKE', 'launch: done', 'the worker finishes', 'finish: stopped, not clean'],
  ],
  [
    'round 4, 3: a late wake does not undo an end',
    [...DIRTY, 'the ticket is canceled', WAKE],
    { more: 1 },
  ],
  [
    'round 4, 4: an agent that ends does not end an owner stop',
    ['launch: done', 'the owner stops it', 'the agent dies', 'WAKE', 'launch: done'],
  ],
  [
    'round 4, 5: after custody is lost only the deletion is reported',
    ['launch: done', 'Docket gives the ticket away', 'the heartbeat is refused'],
    { more: 1 },
  ],
  ['round 4, 7: a wake starts a new generation', [...DELETED, 'WAKE', 'create: done']],
  ['round 4, 8: a create without room goes back to the queue', ['create: refused, no capacity']],
  ['round 4, 8: a timed-out create', ['create: unclear, it did not happen', '@requeue_dispatch']],
  // round 5
  [
    'round 5, 1: an unclear launch is checked before the next one',
    ['launch: unclear, it happened', '@launch'],
    { then: ({ trace }) => assert.ok(trace.some((x) => x.startsWith('finish: stopped'))) },
  ],
  [
    'round 5, 2: an ended kept box is watched until it is gone',
    [
      ...['launch: done', 'the worker finishes', 'finish: stopped, not clean'],
      ...['end_dispatch: done', 'the box vanishes', 'report_deleted: done'],
    ],
  ],
  [
    'round 5, 3: three missed checks leave an owner stop parked',
    [
      ...['launch: done', 'the owner stops it'],
      ...['finish: not reached', 'finish: not reached', 'finish: not reached', 'WAKE'],
    ],
  ],
  [
    'round 5, 4: an unreadable listing does not end a healthy worker',
    ['launch: done', 'list: unreadable from now on', '10 min pass', 'the worker finishes'],
  ],
  [
    'round 5, 5: a stop without an answer does not go round',
    ['launch: done', 'the worker parks', 'finish: not reached, but it happened'],
  ],
  [
    'round 5, 6: a wake after a long wait has its own time limit',
    [...DIRTY, '10 min pass', '10 min pass', '10 min pass', '10 min pass', 'WAKE', 'launch: done'],
  ],
  [
    'round 5, 7: a failed wake releases its run and ends',
    [...DELETED, 'WAKE', 'create: unclear, it did not happen', 'end_dispatch: done'],
    { then: ({ trace }) => assert.ok(trace.includes('release_run: done')) },
  ],
  [
    'round 5, 8: box hours are real hours',
    [
      ...['launch: done', ...Array(18).fill('10 min pass')],
      ...['the worker finishes', 'finish: stopped and clean', '@report_deleted'],
    ],
    {
      then: ({ state }) => {
        const hours = state.step.body.box_hours;
        assert.ok(hours > 3 && hours < 3.3, `3 hours at work became ${hours}`);
      },
    },
  ],
  [
    'round 5, 9: a create refused although the box is there',
    ['create: refused, but a box was made', 'list: present'],
    { more: 1 },
  ],
  // the first design review (v4)
  ['design 1, 1: an unanswered claim', ['claim: answer lost, it happened'], { more: DEEP }],
  [
    'design 1, 2: a wake that finds no slot waits for one',
    [
      ...[...DELETED, 'WAKE', 'report_starting: refused, the provider is full'],
      ...['10 min pass', 'the provider has room again', 'launch: done'],
    ],
  ],
  [
    'design 1, 4: an open run with its worker bound is only ended',
    ['launch: done', 'the agent dies', 'finish: stopped and clean', 'end_dispatch: done'],
    { then: ({ trace }) => assert.ok(!trace.some((x) => x.startsWith('release_run'))) },
  ],
  [
    'design 1, 6: nothing ends while the old agent may still run',
    ['launch: done', 'the ticket is canceled', 'finish: not reached from now on'],
  ],
  [
    'design 1, 7: an owner stop after a wake, then a failed create',
    [...DELETED, 'WAKE', '@create', 'the owner stops it', 'create: refused, no capacity', 'WAKE'],
  ],
  ['design 1, 8: an owner stop before any run', ['create: done', 'the owner stops it']],
  [
    'design 1, 8: a cancel after a refused create',
    ['create: refused, no capacity', 'the ticket is canceled', 'end_dispatch: done'],
  ],
  [
    'design 1, 9: one more check after a wake',
    [
      ...['launch: done', 'the worker parks'],
      ...['finish: not reached', 'finish: not reached', 'finish: not reached'],
      ...['WAKE', 'finish: stopped and clean', 'launch: done'],
    ],
  ],
  [
    'design 1, 10: a worker goes on after a restart, on its box and run',
    ['launch: done', 'RESTART after 0 min', 'finish: stopped, not clean', 'launch: done'],
    { then: ({ trace }) => assert.equal(trace.filter((x) => x === 'create: done').length, 1) },
  ],
  // the second design review (v5)
  [
    'design 2, 1: a lost link is not a lost worker',
    ['launch: done', 'the link is lost for 90 s', 'finish: not reached', 'launch: done'],
  ],
  [
    'design 2, 2: a wake without room takes its slot again',
    [
      ...[...DELETED, 'WAKE', 'create: refused, no capacity', 'the provider has room again'],
      ...['create: done', 'launch: done'],
    ],
  ],
  [
    'design 2, 3: an owner stop, then a lost link',
    ['launch: done', 'the owner stops it', 'the link is lost for 90 s', 'WAKE'],
  ],
  [
    'design 2, 4: the run of a stopped worker lapses',
    ['launch: done', 'the owner stops it', 'park_run: fails from now on', 'the open run lapses'],
  ],
  ['design 2, 5: a wake before the old agent is stopped', [...PARKED, 'WAKE'], { more: DEEP }],
  [
    'design 2, 6: a launch that never works',
    ['launch: fails from now on'],
    {
      then: ({ decide, state }) => {
        const { trace } = play(decide, ['launch: fails from now on', 'end_dispatch: done']);
        assert.equal(trace.filter((x) => x.startsWith('launch')).length, 3);
        assert.ok(state);
      },
    },
  ],
  [
    'design 2, 7: a restart while the ticket is being ended',
    ['launch: done', 'the agent dies', 'end_dispatch: done, RESTART after 0 min'],
    { more: 1 },
  ],
  [
    'design 2, 8: a short restart, then a lost link',
    ['prepare: done, RESTART after 15 min', 'launch: done', 'the link is lost for 90 s'],
  ],
  [
    'design 2, 10: a create without an answer outlasts the limit on a start',
    ['create: unclear, it did not happen', 'requeue_dispatch: done'],
    { then: ({ trace }) => assert.ok(trace.includes('report_starting: done')) },
  ],
  // found by this search (v6.1 to v6.3)
  [
    'search 1: a wake after a deletion report without an answer, then a cancel',
    [
      ...[...PARKED, 'finish: stopped and clean', 'report_deleted: answer lost, it happened'],
      ...['WAKE', 'the ticket is canceled'],
    ],
  ],
  [
    'search 2: a starting without an answer may hold a slot',
    [...DELETED, 'WAKE', 'report_starting: done, RESTART after 70 min', 'the ticket is canceled'],
  ],
  [
    'search 3: no slot is taken again after the deletion report',
    ['claim: done', 'the ticket is canceled', 'report_deleted: done, RESTART after 15 min'],
  ],
  [
    'search 4: a second deletion report in one generation has its own key',
    [
      ...[...DELETED, 'WAKE', 'report_starting: done', 'the owner stops it'],
      ...['report_deleted: done', 'WAKE', 'the ticket is canceled'],
    ],
  ],
  [
    'search 9: stopping the old agent for a wake does not end its run',
    [...PARKED, 'WAKE', 'finish: stopped and clean', 'launch: done'],
  ],
  // the review of the first coded table (658dd222); its findings 13 and 14 are played below
  [
    'review 1: a healthy worker lives through more than three restarts',
    ['launch: done', ...times(4, 'RESTART after 0 min', ...RELAUNCH)],
    { then: ({ trace }) => assert.equal(count(trace, 'launch: done'), 5) },
  ],
  [
    'review 1: a kept worker is woken more than three times',
    [...DIRTY, ...times(3, ...AGAIN), 'WAKE', 'launch: done'],
    { then: ({ trace }) => assert.equal(count(trace, 'launch: done'), 5) },
  ],
  [
    'review 2: the owner removes a kept box after the end',
    [
      ...['launch: done', 'the worker finishes', 'finish: stopped, not clean'],
      ...['end_dispatch: done', 'the owner removes the kept box', 'report_deleted: done'],
    ],
  ],
  [
    'review 2: the owner removes a kept box after custody was lost',
    [
      ...['launch: done', 'Docket gives the ticket away', 'the heartbeat is refused'],
      ...['finish: stopped, not clean', 'the owner removes the kept box', 'report_deleted: done'],
    ],
  ],
  [
    'review 2: a tell that is always refused holds up nothing',
    [
      ...[...DIRTY, 'tell: fails from now on', 'the box vanishes', 'report_deleted: done'],
      ...['WAKE', 'launch: done'],
    ],
  ],
  ...[
    ['a cancel', 'the ticket is canceled', 'end_dispatch: done'],
    ['an owner stop', 'the owner stops it', 'park_run: done'],
    ['a restart', 'RESTART after 0 min', 'report_starting: done'],
  ].map(([what, ...steps]) => [
    `review 3: listings miss the box of a live agent, then ${what}`,
    ['launch: done', BLIND, '10 min pass', ...steps],
    {
      then: ({ trace, state }) => {
        assert.equal(count(trace, 'report_deleted'), 0, trace.join(' > '));
        assert.ok(state.w.box);
      },
    },
  ]),
  [
    'review 4: a worker that parks keeps what it waits for',
    [...DIRTY, 'tell: done', 'list: present'],
    { then: ({ trace }) => assert.ok(!sends(trace, 'park_run'), trace.join(' > ')) },
  ],
  ...[
    ['a cancel', 'the ticket is canceled', 'end_dispatch: done'],
    ['an owner stop', 'the owner stops it', 'report_parked: done'],
  ].map(([what, ...steps]) => [
    `review 5: a refused starting is dropped after ${what}`,
    [...DELETED, 'WAKE', 'report_starting: refused, the provider is full', ...steps],
    { then: ({ trace }) => assert.equal(count(trace, 'report_starting'), 1) },
  ]),
  [
    'review 6: after a second deletion report a create needs a slot again',
    [
      ...[...DELETED, 'WAKE', 'report_starting: done', 'the owner stops it'],
      ...['report_deleted: done', 'WAKE', 'create: done'],
    ],
    { then: ({ trace }) => assert.equal(count(trace, 'report_starting: done'), 2) },
  ],
  [
    'review 8: a first listing that stays unreadable for an hour is told',
    ['list: unreadable from now on', 'tell: done'],
  ],
  [
    'review 8: an unclear create with unreadable listings is told',
    ['create: unclear, it did not happen', 'list: unreadable from now on', 'tell: done'],
  ],
  [
    'review 9: no requeue while the refused create left a box',
    ['create: refused, no capacity, but a box was made', 'list: present', '@end_dispatch'],
    { then: ({ trace }) => assert.ok(!sends(trace, 'requeue_dispatch'), trace.join(' > ')) },
  ],
  [
    'review 9: no requeue after an owner stop during an unclear create',
    ['@create', 'the owner stops it', 'create: unclear, it did not happen', '@end_dispatch'],
    { then: endsAs('interrupted', OWNER_STOP) },
  ],
  [
    'review 10: a prepare that a restart interrupted is not repeated on its box',
    ['prepare: done, RESTART after 0 min', 'delete: done', 'launch: done'],
    { then: ({ trace }) => assert.equal(count(trace, 'create: done'), 2) },
  ],
  [
    'review 11: a woken run ends although its new box cannot be deleted',
    [...DELETED, 'WAKE', 'prepare: failed', 'end_dispatch: done', 'delete: fails from now on'],
    { then: ({ trace }) => assert.ok(trace.includes('release_run: done'), trace.join(' > ')) },
  ],
  [
    'review 12: a given-up name that held a worker allows no delete, row 5',
    [...HIDDEN, 'list: present', '@end_dispatch'],
    { given: true, then: ({ trace }) => assert.ok(!sends(trace, 'delete'), trace.join(' > ')) },
  ],
  [
    'review 12: a given-up name that held a worker allows no delete, row 11',
    [...HIDDEN, 'list: present', 'the ticket is canceled', 'end_dispatch: done'],
    { given: true, then: ({ trace }) => assert.ok(!sends(trace, 'delete'), trace.join(' > ')) },
  ],
  [
    'review 15: the end names a run that could not be released',
    [...DELETED, 'WAKE', 'prepare: failed', 'release_run: fails from now on', '@end_dispatch'],
    {
      then: ({ state, trace }) => {
        assert.equal(count(trace, 'release_run'), 3);
        assert.match(state.step.body.reason, /releas/i);
      },
    },
  ],
  [
    'review 16: an accepted end without an answer is repeated 15 minutes later',
    [
      ...['create: done', 'the ticket is canceled'],
      ...['end_dispatch: done, RESTART after 15 min', 'end_dispatch: done'],
    ],
    { then: ({ trace }) => assert.ok(!sends(trace, 'report_parked'), trace.join(' > ')) },
  ],
  [
    'review 17: a delete that keeps failing waits 1, 5, then 10 minutes, and is told',
    [...PARKED, 'finish: stopped and clean', 'delete: fails from now on', 'tell: done'],
  ],
  [
    'review 17: a finish that a restart interrupted is no try',
    [
      ...['launch: unclear, it happened', 'finish: not reached from now on'],
      ...['finish: not reached', 'finish: not reached, RESTART after 0 min', 'finish: not reached'],
    ],
  ],
  [
    'review 17: a restart before the launch of a woken worker pauses for 10 minutes',
    [...DIRTY, 'WAKE', 'RESTART after 0 min', 'launch: done'],
  ],
  [
    'review, minor: a second stay on a kept box is stopped at the provider again',
    [...DIRTY, 'stop_box: done', ...AGAIN, 'stop_box: done'],
  ],
  [
    'review, minor: a parked run that Docket gave up is no success',
    [...DIRTY, 'tell: done', 'Docket gives the parked run up', '@end_dispatch'],
    { then: endsAs(NO_SUCCESS) },
  ],
  [
    'review, minor: a canceled parked worker is no success',
    [...DIRTY, 'the ticket is canceled', '@end_dispatch'],
    { then: endsAs('interrupted', CANCELED) },
  ],
  // found while the design went from v6.7 to v6.11
  [
    'v6.9: a cancel replaces the end after a refused create',
    ['list: absent', 'create: refused, no capacity', 'the ticket is canceled', '@end_dispatch'],
    { then: endsAs('interrupted', CANCELED) },
  ],
  [
    'v6.9: an owner stop replaces the end after a refused create',
    ['list: absent', 'create: refused, no capacity', 'the owner stops it', '@end_dispatch'],
    { then: endsAs('interrupted', OWNER_STOP) },
  ],
  [
    'v6.11: a lapsed run whose agent finish stopped is no success',
    [
      ...['launch: done', 'the owner stops it', 'report_parked: answer lost, it happened'],
      ...['the open run lapses', 'the runner reads that the run is over', '@end_dispatch'],
    ],
    { then: endsAs(NO_SUCCESS) },
  ],
  [
    'v6.11: an answer says that the worker finished',
    [
      ...['launch: done', 'the worker finishes, which is read later'],
      ...['finish: stopped and clean, finished', '@end_dispatch'],
    ],
    { then: endsAs('ended') },
  ],
  [
    'v6.11: an answer says no, then the runner reads that the worker finished',
    [
      ...['launch: done', 'the worker finishes, which is read later'],
      'finish: stopped, not clean',
      ...['the runner reads that the run is finished', '@end_dispatch'],
    ],
    { then: endsAs('ended') },
  ],
  // the second look at the coded table (ac2a29e9)
  [
    'again 1: a refused starting that took no slot changes nothing about the slot',
    [
      ...[
        'launch: done',
        'the link is lost for 90 s',
        'report_starting: refused, the lease lapsed',
      ],
      ...['the ticket is canceled', 'finish: stopped and clean', 'report_deleted: done'],
    ],
  ],
  [
    'again 1: the same when a long start is refreshed',
    [
      ...['create: unclear, it did not happen', 'report_starting: refused, the lease lapsed'],
      'report_deleted: done',
    ],
  ],
  [
    'again 2: an old box that is deleted at once is not told as stuck',
    [...WORKING, ...LATE, 'the worker parks', 'finish: stopped and clean', 'report_deleted: done'],
    { then: noTell },
  ],
  [
    'again 2: an hour without room is no hour of unreadable listings',
    [
      ...[...DELETED, 'WAKE', 'report_starting: refused, the provider is full', ...LATE],
      ...['the provider has room again', 'create: done'],
    ],
    { then: noTell },
  ],
  [
    "again 2: deleting a given-up create's box starts no hour for the next box",
    [
      ...['list: present', 'delete: done', ...WORKING, ...LATE, 'the worker parks'],
      ...['finish: stopped and clean', 'report_deleted: done'],
    ],
    { given: true, world: { box: true, stray: true }, then: noTell },
  ],
  [
    'again 3: tell and end do not take turns while Docket is down',
    [
      ...['launch: done', 'the owner ends it', 'finish: stopped, not clean'],
      ...[
        'tell: no answer, Docket is down from now on',
        'Docket answers again',
        'end_dispatch: done',
      ],
    ],
  ],
  [
    'again 6: the pause after a restart outlives a new generation',
    [
      ...PARKED,
      'finish: stopped and clean',
      '@delete',
      'WAKE',
      'delete: done, RESTART after 0 min',
      'create: done',
    ],
  ],
  [
    'again 7: a kept box that vanishes before its first listing is told',
    [
      ...[...WORKING, '10 min pass', ...DIRTY.slice(1), 'tell: done'],
      ...['the box vanishes', '@report_deleted'],
    ],
    { then: ({ trace }) => assert.equal(count(trace, 'tell: done'), 2) },
  ],
  [
    'again 8: a worker that parks while it is ended leaves no parked run behind',
    [
      ...['launch: done', '10 min pass', '@list', 'the owner ends it'],
      ...['the worker parks although it ends', 'finish: stopped, not clean', '@end_dispatch'],
    ],
    {
      then: (walk) => {
        assert.ok(walk.trace.includes('release_run: done'), walk.trace.join(' > '));
        endsAs('interrupted', OWNER_END)(walk);
      },
    },
  ],
  [
    'again 9: a kept box is told again after three refusals',
    [
      ...[...DIRTY, 'tell: no answer, Docket is down from now on'],
      ...['tell: no answer, Docket is down', 'Docket answers again', 'tell: done'],
    ],
  ],
  [
    'again 10: one wrong listing of a box we never created frees nothing',
    ['list: present', 'list: misses the box once', 'list: present'],
    {
      world: foreign('visible'),
      then: ({ trace }) => assert.ok(!sends(trace, 'report_deleted'), trace.join(' > ')),
    },
  ],
  [
    'again, contract: an unclear create does not own a box that can hold lost work',
    [
      ...[...DIRTY, 'tell: done', BLIND, 'report_deleted: done', 'WAKE'],
      ...['@create', 'the listing is right again', 'create: unclear, the name is taken'],
      ...['end_dispatch: done', 'list: present', 'list: present'],
    ],
    { then: ({ trace }) => assert.ok(!sends(trace, 'delete'), trace.join(' > ')) },
  ],
  [
    'v7.2: a listing that the runner left for an hour is no unreadable listing',
    ['list: absent, RESTART after 70 min', 'create: done'],
    { then: noTell },
  ],
  [
    'v7.2: lost work is told although the first tell fails',
    [
      ...[...DIRTY, 'tell: done', 'the box vanishes', 'tell: answer lost, it did not happen'],
      ...['report_deleted: done', 'tell: done'],
    ],
  ],
  [
    'v7.2: lost work is told although Docket is down for a while',
    [
      ...[...DIRTY, 'tell: done', 'the box vanishes'],
      ...['tell: no answer, Docket is down from now on', 'report_deleted: done', 'tell: done'],
    ],
  ],
  [
    'full size: unreadable listings do not shorten the pauses of a stray box',
    [
      ...['list: present', 'delete: done', 'list: absent', 'list: unreadable from now on'],
      'list: unreadable',
    ],
    { world: { box: true, stray: true }, given: true },
  ],
  [
    "full size: the function's own end starts the tries of finish again",
    [
      ...['launch: done', 'the box is out of reach from now on'],
      ...times(6, 'finish: not reached'),
    ],
  ],
  [
    'full size: the end of the run starts the tries of finish again',
    [
      ...['launch: done, RESTART after 70 min', 'finish: not reached from now on'],
      'the runner reads that the run is over',
      ...times(3, 'finish: not reached'),
    ],
  ],
  [
    'full size: a box is stopped at the provider although its listing can not be read',
    [...UNSEEN, 'stop_box: done'],
  ],
  [
    'full size: a starting without an answer takes no slot for a canceled ticket',
    [...DELETED, 'WAKE', DOWN, 'the ticket is canceled', 'Docket answers again'],
  ],
  [
    'a wake starts the count of launches again',
    [
      ...[...DIRTY, 'WAKE', FAILED, FAILED, 'the owner stops it'],
      ...['WAKE', FAILED, FAILED, 'launch: done'],
    ],
  ],
  [
    'the hours end at the listing, not at a later report',
    [
      ...DIRTY,
      'tell: done',
      'the box vanishes',
      'tell: done, RESTART after 70 min',
      '@report_deleted',
    ],
    { then: ({ state }) => assert.ok(state.step.body.box_hours < 0.6) },
  ],
  [
    'an end without an answer is never replaced by a requeue',
    [
      ...['create: refused, no capacity, but a box was made', 'list: present'],
      ...['end_dispatch: answer lost, it happened', 'the owner removes the kept box'],
      'report_deleted: done',
    ],
  ],
  // the third review of the code (contract v7.4 to v7.7)
  [
    'third review 1: the notice survives the report that renews a long start',
    [
      ...['list: unreadable from now on', 'tell: done', 'report_parked: done'],
      'report_starting: done',
    ],
    { then: ({ state }) => assert.equal(state.w.shown, 'unread') },
  ],
  [
    'third review 1: the notice survives an owner stop of a worker that waits',
    [...DIRTY, 'tell: done', 'the owner stops the waiting worker', 'report_parked: done'],
    { then: ({ state }) => assert.equal(state.w.shown, 'kept') },
  ],
  [
    'third review 2: a lost box is told once, also over two more waits',
    [
      ...[...LOST, 'WAKE', 'launch: done', 'the worker parks', 'finish: stopped and clean'],
      ...['report_deleted: done', 'WAKE', 'launch: done', 'the worker parks'],
      ...['finish: stopped and clean', 'report_deleted: done'],
    ],
    {
      then: ({ state, trace }) => {
        assert.equal(count(trace, 'tell: done'), 2, trace.join(' > ')); // kept, then lost
        assert.equal(state.w.shown, '', 'Docket shows what the worker waits for');
      },
    },
  ],
  [
    'third review 2: a loss that could not be told survives a wake',
    [
      ...[...DIRTY, 'tell: done', 'the box vanishes', 'tell: fails from now on'],
      ...['report_deleted: done', 'WAKE', 'report_starting: done'],
    ],
    { then: ({ state }) => assert.equal(state.w.shown, 'lost') },
  ],
  [
    'third review 3: after a loss, a restart during create does not leave a wake stuck',
    [...LOST, 'WAKE', 'create: done, RESTART after 0 min', 'list: present', '@end_dispatch'],
    { then: ({ trace }) => assert.ok(!sends(trace, 'delete'), trace.join(' > ')) },
  ],
  [
    'third review 4: a cancel does not keep the box of a given-up create',
    ['list: present', '@delete', 'the ticket is canceled', 'delete: done', 'end_dispatch: done'],
    { world: { box: true, stray: true }, given: true, then: noTell },
  ],
  ...[
    ['during the launch', ['@launch', 'the owner stops it', 'launch: done']],
    ['after a restart in it', ['launch: done, RESTART after 0 min', 'the owner stops it']],
  ].map(([when, script]) => [
    `third review 5: an owner stop ${when} stays a park`,
    [...script, 'park_run: done'],
    {
      then: ({ state, trace }) => {
        assert.equal(state.w.run, 'parked', trace.join(' > '));
        assert.ok(!sends(trace, 'end_dispatch'), trace.join(' > '));
      },
    },
  ]),
  [
    'third review 5, minor: a stop is asked although finish has no try left',
    [
      ...['launch: done', '@list', 'the box vanishes under its agent', 'the owner stops it'],
      ...['finish: not reached', '1 min pass', 'finish: not reached', '4 min pass'],
      ...['finish: not reached', '@park_run'],
    ],
  ],
  [
    'third review 6: a run whose park had no answer is released before the end',
    [
      ...['launch: done', 'the link is lost for 90 s', 'the owner stops it'],
      ...['finish: stopped, not clean', 'park_run: answer lost, it happened', 'the owner ends it'],
      ...[...OUT, '@end_dispatch'],
    ],
    { then: ({ trace }) => assert.ok(sends(trace, 'release_run: done'), trace.join(' > ')) },
  ],
  [
    'third review 7: a refused create has 0 hours',
    [...DELETED, 'WAKE', 'create: refused, no capacity', '@report_deleted'],
    { then: ({ state }) => assert.equal(state.step.body.box_hours, 0) },
  ],
  [
    'third review, minor: the third prepare that a restart cut off ends the ticket',
    [CUT, CUT, CUT, '@end_dispatch'],
    {
      then: (walk) => {
        assert.equal(count(walk.trace, 'create: done'), 3);
        endsAs(NO_SUCCESS)(walk);
      },
    },
  ],
  [
    'third review, minor: a wrong listing before and one after a launch are not two',
    [
      ...['launch: done', '10 min pass', BLIND, 'RESTART after 0 min'],
      ...['the listing is right again', 'finish: not reached', '1 min pass', ...RELAUNCH],
      ...['the owner ends it', ...OUT, BLIND],
    ],
    { then: ({ state }) => assert.notEqual(state.step?.kind, 'report_deleted') },
  ],
  [
    'v7.5: a park that nobody answered is asked again',
    ['launch: done', 'the owner stops it', 'park_run: answer lost, it did not happen'],
    { more: DEEP },
  ],
  [
    'v7.5: a park ends the ticket once Docket says that there is no run',
    [
      ...['@launch', 'the owner stops it', FAILED, ...OUT],
      ...['park_run: refused, there is no run', '@end_dispatch'],
    ],
    { then: endsAs('interrupted', OWNER_STOP) },
  ],
  [
    'v7.5: after three refusals a worker rests as parked, with its box kept and told',
    ['@launch', 'the owner stops it', FAILED, ...OUT, ...times(3, 'park_run: refused')],
    { cancels: 1 },
  ],
  [
    'v7.6: after a launch without an answer the ticket never goes back to the queue',
    [...UNSURE, 'create: unclear, it did not happen', '@end_dispatch'],
    { then: endsAs(NO_SUCCESS) },
  ],
  [
    'v7.6: the launch after one without an answer continues a run, if there is one',
    [...UNSURE, '@launch'],
    { then: ({ state }) => assert.equal(state.step.body.continue_run, true) },
  ],
  [
    'v7.6: an owner stop after a launch without an answer stays a park in the next box',
    [...UNSURE, 'create: done', 'the owner stops it', 'report_parked: done'],
    { then: ({ state }) => assert.equal(state.w.want, 'park') },
  ],
  [
    'third look of the search: a stop is reported although the record contradicts itself',
    [
      ...[...DELETED, 'WAKE', 'create: refused, no capacity, but a box was made'],
      ...['the owner stops it', 'report_parked: done'],
    ],
  ],
  [
    'v7.8: a run that could not be parked is parked as soon as Docket accepts it',
    [...REFUSED, 'Docket accepts park_run again', 'park_run: done'],
    {
      then: ({ state, trace }) => {
        assert.equal(state.w.run, 'parked', trace.join(' > '));
        assert.ok(state.now - START <= 20 * MIN, trace.join(' > '));
      },
    },
  ],
  [
    'v7.8: a refused park is also repeated at rest, after the box was deleted',
    [
      ...['launch: done', 'the link is lost for 90 s', 'the owner stops it'],
      ...['finish: stopped and clean', 'park_run: fails from now on', 'report_deleted: done'],
      ...[...times(4, 'park_run: fails again'), 'Docket accepts park_run again', 'park_run: done'],
    ],
    { then: ({ state }) => assert.equal(state.w.run, 'parked') },
  ],
  [
    'v7.8: the first end checks a kept box again, also after a definite answer',
    [...DIRTY, 'tell: done', 'the ticket is canceled', '@end_dispatch'],
    { then: ({ trace }) => assert.equal(count(trace, 'finish: stopped, not clean'), 2) },
  ],
  ...[
    ['the first end', ['the ticket is canceled']],
    ['a wake', ['WAKE', 'the owner stops it']],
  ].map(([what, script]) => [
    `v7.11: the finish that ${what} repeats starts a stopped box, so it is stopped once more`,
    [...DIRTY, 'stop_box: done', ...script, 'finish: stopped, not clean', 'stop_box: done'],
    {
      more: DEEP,
      then: ({ state }) => assert.equal(state.w.halted, 'stopped'),
    },
  ]),
  [
    'v7.11: a listing from before a refused launch does not count towards "gone"',
    [
      ...[...PARKED, 'finish: stopped and clean', 'list: misses the box from now on', 'WAKE'],
      ...['@launch', 'Docket gives the ticket away', 'launch: refused, the run is over'],
      ...['finish: not reached from now on', 'list: absent'],
    ],
    {
      then: ({ state, trace }) => {
        assert.equal(state.w._missedBox, false, trace.join(' > '));
        assert.notEqual(state.row, '0', `closed with its box: ${trace.join(' > ')}`);
      },
    },
  ],
  [
    'v7.12: Docket is down for 15 minutes after the stop: no slot for a stopped worker',
    [
      ...[...ASKING, 'the owner stops it', ...times(15, `report_parked: ${SILENT}`)],
      ...['Docket answers again', 'report_parked: done'],
    ],
    { more: DEEP, then: noStarting('the owner stops it') },
  ],
  ...['happened', 'did not happen'].map((happened) => [
    `v7.12: a starting without an answer for 15 minutes before the stop, it ${happened}`,
    [...askedLong(happened), 'the owner stops it', 'report_parked: done'],
    { more: DEEP, then: noStarting('the owner stops it') },
  ]),
  ...[
    ['a refused create', ['create: refused, no capacity', UNREADABLE]],
    ['a create without an answer', ['create: unclear, it happened', 'delete: done', UNREADABLE]],
  ].flatMap(([what, [create, ...steps]]) => {
    const hour = [...steps, ...times(7, 'list: unreadable'), READABLE];
    const long = ({ state, trace }) => assert.ok(state.now - START > 60 * MIN, trace.join(' > '));
    return [
      [
        `v7.12: over an hour until the box of ${what} is gone keeps the requeue`,
        [create, ...hour, 'requeue_dispatch: done'],
        {
          then: (walk) => {
            long(walk);
            assert.ok(count(walk.trace, 'report_starting: done') >= 2, walk.trace.join(' > '));
            assert.equal(walk.state.w.srv, 'queued', walk.trace.join(' > '));
          },
        },
      ],
      [
        `v7.12: the same after ${what} and a cancel is parked once, then ended`,
        [create, 'the ticket is canceled', ...hour, 'end_dispatch: done'],
        {
          then: (walk) => {
            long(walk);
            assert.equal(count(walk.trace, 'report_parked: done'), 1, walk.trace.join(' > '));
            assert.ok(!sends(walk.trace, 'report_starting'), walk.trace.join(' > '));
            assert.equal(walk.state.w.srv, 'ended', walk.trace.join(' > '));
          },
        },
      ],
    ];
  }),
  [
    'v7.13: a starting that was repeated after 70 minutes is as old as the first one',
    [...REPEATED, 'the ticket is canceled', 'create: done', 'end_dispatch: done'],
    { then: ({ state, trace }) => assert.equal(state.w.srv, 'ended', trace.join(' > ')) },
  ],
  ...[false, true].map((given) => [
    `v7.13: a cancel before any create${given ? ', after a given-up one' : ''}, with any listing`,
    ['claim: done', 'the ticket is canceled'],
    { given, more: 1 },
  ]),
  [
    'v7.15: nobody can help a start that gets lost in an outage from minute 1 to minute 71',
    [...OUTAGE(70)],
    { then: ({ state }) => assert.ok(state.now - START > 70 * MIN) },
  ],
  [
    'v7.15: the same after an outage of 15 minutes, which row 4a can make good',
    [...OUTAGE(15), 'report_parked: done', 'report_starting: done'],
    { then: ({ state }) => assert.ok(state.now - START < 40 * MIN) },
  ],
  [
    'v7.15: Docket is down for 70 minutes since the tell about an unknown box',
    [
      ...['list: absent', 'create: refused, the name is taken', 'list: present'],
      ...[`tell: ${SILENT} from now on`, `end_dispatch: ${SILENT}, RESTART after 70 min`],
      ...[`heartbeat: ${SILENT}`, 'Docket answers again'],
    ],
    { world: foreign('hidden'), cancels: 1 },
  ],
  // mistakes of this search itself
  [
    'world 1: after a deletion report whose answer was lost, a slot without a box has 0 hours',
    [...twoSlots(', RESTART after 70 min'), '@report_deleted'],
    { then: ({ state }) => assert.equal(state.step.body.box_hours, 0) },
  ],
];

/** The identity of a ticket claimed again after one record gave its create up. */
function claimedAgain(decide) {
  const first = play(decide, ['create: unclear, it did not happen', 'requeue_dispatch: done']);
  const { givenUpCreates } = first.state.rec;
  assert.equal(givenUpCreates?.length, 1, 'the create without an answer is in givenUpCreates');
  return { givenUpCreates, claimAttempt: IDENTITY.claimAttempt + 1 };
}

for (const [name, script, { world, given, more = 0, cancels = 0, then } = {}] of CASES)
  test(name, () => {
    const decide = box();
    const identity = given ? claimedAgain(decide) : {};
    const walked = play(decide, script, { world, identity, shapes: keep });
    assert.deepEqual(walked.found, [], walked.trace.join(' > '));
    then?.({ ...walked, decide });
    const { state } = walked;
    state.w = { ...state.w, trouble: more, parks: 0, wakes: 1, cancels };
    const result = search(decide, { from: [state], bounds: { max: MAX_STATES } });
    clean(result, walked.trace.join(' > '));
  });

test('design 1, 3; round 5, minor: a given-up create is carried into the next record', () => {
  const decide = box();
  // One record gives its create up; the ticket is claimed again and the old box shows up then.
  const identity = claimedAgain(decide);
  const world = { box: true, stray: true };
  const { trace } = play(decide, ['list: present', 'delete: done', 'launch: done'], {
    identity,
    world,
  });
  assert.ok(trace.includes('create: done'), trace.join(' > '));
  const bounds = { trouble: DEEP, parks: 0, wakes: 0, cancels: 0 };
  const from = [firstState(decide, bounds, identity, world)];
  const samplesOfList = [];
  clean(
    search(decide, {
      from,
      bounds,
      sample: ({ rec }) => samplesOfList.push(rec.givenUpCreates.length),
    }),
    'an old box in the way',
  );
  assert.ok(Math.min(...samplesOfList) >= 1, 'an entry of the list is never lost');
});

test('a kept box that vanishes with unpushed work is told, and the run stays parked', () => {
  const decide = box();
  const path = [...DIRTY, 'tell: done', 'list: present', 'the box vanishes', 'tell: done'];
  const { state, trace } = play(decide, path);
  assert.equal(state.w.srv, 'parked', trace.join(' > '));
  assert.equal(state.w.run, 'parked');
});

test('an agent that answers while the listing lacks its box is left alone', () => {
  const decide = box();
  const { state } = play(decide, ['launch: done', '@list']);
  const { rec, step, now } = state;
  const listing = { type: 'answer', key: step.key, result: 'done', present: false };
  let record = decide.decideBox(rec, listing, now).record;
  for (let minute = 1; minute <= 45; minute++) {
    const time = now + minute * MIN;
    record = decide.decideBox(record, { type: 'agent', state: 'heard' }, time).record;
    const { action, record: after } = decide.decideBox(record, { type: 'tick' }, time);
    record = after;
    if (!action) continue;
    assert.equal(action.kind, 'list', `${action.kind} under a healthy agent`);
    record = decide.decideBox(record, { ...listing, key: action.key }, time).record;
  }
});

test('a finish for another launch, or one that stopped nothing, proves nothing', () => {
  const decide = box();
  for (const odd of [{ launch_id: 'another' }, { stopped: false }]) {
    const { state } = play(decide, [...PARKED, '@finish']);
    const { rec, step, now } = state;
    const facts = { launch_id: step.body.launch_id, stopped: true, clean: true, run: 'parked' };
    const answer = { type: 'answer', key: step.key, result: 'done', ...facts, ...odd };
    let { record, action, next } = decide.decideBox(rec, answer, now);
    let time = now;
    for (let calls = 0; calls < 12; calls++) {
      assert.ok(!['delete', 'launch', 'report_deleted'].includes(action?.kind), action?.kind);
      const result = { list: 'done', finish: 'unclear' }[action?.kind] ?? 'done';
      if (action) {
        const reply = { type: 'answer', key: action.key, result, present: true };
        ({ record, action, next } = decide.decideBox(record, reply, time));
      } else {
        time = Math.max(time + MIN, next ?? 0);
        ({ record, action, next } = decide.decideBox(record, { type: 'tick' }, time));
      }
    }
  }
});

// ---- what the world can't offer: foreign facts, long lives, odd words ----

/** Plays on from a record by itself; `reply` answers each call. Returns the calls in order. */
function drive(decide, { rec, step, now }, reply, calls = 30) {
  const made = [];
  let record = rec;
  let action = step;
  let next = now;
  let time = now;
  for (let turns = 0; turns < 400 && made.length < calls; turns++) {
    let event = { type: 'tick' };
    if (action) {
      made.push({ ...action, time });
      event = { type: 'answer', key: action.key, result: 'done', ...reply(action, time) };
    } else if (next === null) break;
    else time = Math.max(time, next);
    ({ record, action, next } = decide.decideBox(record, event, time));
  }
  return Object.assign(made, { state: { rec: record, step: action, now: time } });
}
/** The record with an event that the world never sends, and the call that follows. */
const after = (decide, { rec, step, now }, event) => {
  const { record, action } = decide.decideBox(rec, event, now);
  return { rec: record, step: action ?? (event.type === 'answer' ? null : step), now };
};
const CLEAN = { stopped: true, clean: true };
const schemaOf = (kind) => hostSchemas().get(ROUTES[kind]);
const fits = (kind, body) => {
  const lease = kind === 'report_deleted' ? { lease_token: 'a'.repeat(64) } : {};
  const result = schemaOf(kind).safeParse({ ...body, ...lease });
  assert.ok(result.success, `${kind} ${JSON.stringify(body).slice(0, 200)}: ${result.error}`);
};

/** Fixed sequences. Each is also run against a broken function below. */
const PROBES = {
  'review 13: "over" in a refused report is about the run, not custody': (decide) => {
    for (const finished of [false, true, undefined]) {
      const { state } = play(decide, ['launch: done', 'the owner stops it', '@report_parked']);
      let first = true;
      const made = drive(decide, state, ({ kind, body }) => {
        const over = first && { result: 'refused', over: true, finished };
        first = false;
        if (kind === 'finish')
          return { ...CLEAN, launch_id: body.launch_id, run: 'over', finished };
        return over || { present: false };
      });
      const end = made.find(({ kind }) => kind === 'end_dispatch');
      assert.ok(end, `the ticket was never ended: ${made.map(({ kind }) => kind)}`);
      assert.equal(end.body.outcome === 'ended', finished === true, `${end.body.outcome}`);
    }
  },
  'review 13: a lapsed lease is refused without "over" and changes nothing': (decide) => {
    const { state } = play(decide, ['launch: done', 'the owner stops it', '@report_parked']);
    const made = drive(decide, state, () => ({ result: 'refused', over: false }), 2);
    assert.deepEqual([...new Set(made.map(({ key }) => key))], [state.step.key]);
    assert.ok(made[1].time >= state.now + MIN, 'the report waits a minute');
  },
  'review 14: a finish record that names another launch proves nothing': (decide) => {
    const { state } = play(decide, [...PARKED, 'finish: stopped and clean', '@list']);
    const id = state.w.launch;
    let changed = 0;
    const other = (value, inside = false) => {
      if (value === id && inside) return (changed++, `${id}9`);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, other(v, inside || /finish/i.test(k))]),
      );
    };
    const spoiled = { ...state, rec: other(state.rec) };
    assert.ok(changed, 'the record names the launch of its finish');
    const unclear = { type: 'answer', key: state.step.key, result: 'unclear' };
    const reply = ({ kind }) => ({ present: true, result: kind === 'finish' ? 'unclear' : 'done' });
    const idle = after(decide, spoiled, unclear);
    for (const start of [idle, after(decide, idle, WAKE)]) {
      const kinds = drive(decide, start, reply).map(({ kind }) => kind);
      for (const kind of ['launch', 'delete', 'report_deleted'])
        assert.ok(!kinds.includes(kind), `${kind} without proof: ${kinds}`);
      assert.ok(kinds.includes('tell'), `nobody is told: ${kinds}`);
    }
  },
  'a box that lived for more than a year has 8,760 hours': (decide) => {
    const { state } = play(decide, ['launch: done', '@list']);
    const late = { ...state, now: state.now + 370 * 24 * 60 * MIN };
    const gone = after(decide, late, { type: 'answer', key: state.step.key, result: 'unclear' });
    const made = drive(
      decide,
      after(decide, gone, { type: 'run_over', finished: true }),
      (call) => ({
        ...(call.kind === 'finish' && { ...CLEAN, launch_id: call.body.launch_id, run: 'over' }),
        present: false,
      }),
    );
    const { body } = made.find(({ kind }) => kind === 'report_deleted');
    assert.equal(body.box_hours, 8760);
    fits('report_deleted', body);
  },
  'a blank or long reason still fits the server': (decide) => {
    const spaced = `${'x'.repeat(299)} ${'y'.repeat(50)}`; // cut at 300, it ends in a space
    for (const reason of ['', '   ', 'x'.repeat(5_000), spaced])
      for (const want of ['park', 'end']) {
        const { state } = play(decide, ['launch: done']);
        const by = want === 'park' ? 'owner' : 'ticket';
        const start = after(decide, state, { type: 'want', want, by, reason });
        const made = drive(decide, start, ({ kind, body }) => ({
          ...(kind === 'finish' && { ...CLEAN, launch_id: body.launch_id, run: 'none' }),
          present: false,
        }));
        const sent = made.filter(({ kind }) => ROUTES[kind]);
        assert.ok(sent.length > 1, 'reports were sent');
        const parked = sent.filter(({ kind }) => kind === 'report_parked');
        assert.ok(parked.length <= 1, 'the same park is reported again and again');
        for (const { kind, body } of sent) fits(kind, body);
      }
  },
  'each stay tries again to park its run': (decide) => {
    const { state } = play(decide, ['launch: done', 'the owner stops it', '@park_run']);
    const stop = { type: 'want', want: 'park', by: 'owner', reason: OWNER_STOP };
    const reply = ({ kind, body }) => ({
      ...(kind === 'park_run' && { result: 'refused', over: false }),
      ...(kind === 'finish' && { ...CLEAN, clean: false, launch_id: body.launch_id, run: 'open' }),
      ...(kind === 'launch' && { run: 'open' }),
      present: true,
    });
    /** Three calls a minute or a few apart, then one every 10 minutes. */
    const asks = (made) => {
      const at = made.filter(({ kind }) => kind === 'park_run').map(({ time }) => time / MIN);
      const gaps = at.slice(1).map((time, i) => time - at[i]);
      assert.ok(gaps.length >= 4, `the call is not repeated: ${gaps}`);
      assert.ok(gaps[0] < 10 && gaps[1] < 10, `the first three wait too long: ${gaps}`);
      assert.deepEqual([...new Set(gaps.slice(2))], [10], `later calls: ${gaps}`);
    };
    const first = drive(decide, state, reply, 14);
    asks(first);
    const woken = drive(decide, after(decide, first.state, WAKE), reply, 6);
    assert.ok(
      woken.some(({ kind }) => kind === 'launch'),
      'the wake launches again',
    );
    asks(drive(decide, after(decide, woken.state, stop), reply, 14));
  },
  // factTexts also checks that each tell starts with its fact and then says what the worker waits for.
  'review 7: each fact has one text of its own': (decide) => {
    const words = { kept: /kept|keep/i, lost: /lost|gone|vanish/i, stuck: /delet/i };
    for (const [fact, text] of factTexts(decide))
      assert.match(text, words[fact] ?? /read|list/i, `the fact "${fact}" is told as "${text}"`);
  },
  'v7.4: a long reason never cuts the notice': (decide) => {
    const kept = factTexts(decide).get('kept');
    const { state } = play(decide, [...DIRTY, 'tell: done']);
    const want = { type: 'want', want: 'park', by: 'owner', reason: 'x'.repeat(5_000) };
    const made = drive(decide, after(decide, state, want), () => ({ present: true }), 6);
    const { body } = made.find(({ kind }) => kind === 'report_parked') ?? {};
    assert.ok(body, `the new reason is reported: ${made.map(({ kind }) => kind)}`);
    assert.ok(body.reason.startsWith(kept) && body.reason.includes('xxx'), body.reason);
    assert.ok(body.reason.length <= 300, `${body.reason.length} characters`);
  },
};
for (const [name, probe] of Object.entries(PROBES)) test(name, () => probe(box()));

// ---- deliberate breaks ----

/** The same function with one mistake: `decide(record, event, now, right)`. */
const wrap = (decide, wrong) => ({
  newBoxRecord: decide.newBoxRecord,
  decideBox: (record, event, now) => wrong(record, event, now, decide.decideBox),
});
/** It misreads an answer: `change` may return other facts for the call `kind`. */
const misread = (kind, change) => (record, event, now, right) => {
  const { pendingKind, ...rest } = record;
  const read =
    event.type === 'answer' && pendingKind?.kind === kind && pendingKind.key === event.key
      ? { ...event, ...change(event, pendingKind) }
      : event;
  return remember(right(rest, read, now), pendingKind, read);
};
/** Keeps the call under way next to the record, for the breaks that need to know it. */
const remember = (result, before, event) => {
  const over = event.type === 'restarted' || (event.type === 'answer' && event.key === before?.key);
  const pendingKind = result.action
    ? { kind: result.action.kind, key: result.action.key, body: result.action.body }
    : over
      ? undefined
      : before;
  return { ...result, record: { ...result.record, ...(pendingKind && { pendingKind }) } };
};
/** It leaves a call out and goes on as if the answer had been good. */
const leaveOut =
  (when, facts = () => ({})) =>
  (record, event, now, right) => {
    let result = right(record, event, now);
    for (let i = 0; i < 20 && result.action && when(result); i++) {
      const { key } = result.action;
      const answer = { type: 'answer', key, result: 'done', ...facts(result) };
      result = right(result.record, answer, now);
    }
    return result;
  };
/** It makes another call, or the same call with another body. */
const instead = (when, change) => (record, event, now, right) => {
  const result = right(record, event, now);
  if (!result.action || !when(result)) return result;
  return { ...result, action: { ...result.action, ...change(result.action, now) } };
};
/** It misses an event. */
const miss = (when) => (record, event, now, right) =>
  right(record, when(event, record) ? { type: 'tick' } : event, now);
const isKind =
  (...kinds) =>
  ({ action }) =>
    kinds.includes(action.kind);
const atRow =
  (...rows) =>
  ({ row }) =>
    rows.includes(String(row));
const body = (fields) => (action) => ({ body: { ...action.body, ...fields } });

/** It sends the hours of the last box again for a slot that had no box. */
const oldHours = (record, event, now, right) => {
  const { hours = 0, ...rest } = record;
  const { action, ...result } = right(rest, event, now);
  if (action?.kind !== 'report_deleted')
    return { ...result, action, record: { ...result.record, hours } };
  const body = { ...action.body, box_hours: Math.max(hours, action.body.box_hours) };
  const after = { ...result.record, hours: body.box_hours };
  return { ...result, action: { ...action, body }, record: after };
};

/** A mistake that needs to remember something: `wrong` gets the note and may change it. */
const noting = (wrong) => (record, event, now, right) => {
  const { note: before = {}, ...rest } = record;
  const note = { ...before };
  const call = (read = event, rec = rest, at = now) => right(rec, read, at);
  const result = wrong(note, call, event, now);
  const { action } = result;
  if (action) note.last = { kind: action.kind, key: action.key, body: action.body };
  return { ...result, record: { ...result.record, note } };
};
/** It waits a minute where these rows have a longer pause. */
const hasty = (...rows) =>
  noting((note, right, event, now) => {
    const due = event.type === 'tick' && now === note.at;
    const result = due ? right(event, undefined, note.until) : right();
    const waits = !result.action && result.next > now + MIN && rows.includes(String(result.row));
    Object.assign(note, waits ? { at: now + MIN, until: result.next } : { at: 0 });
    return waits ? { ...result, next: note.at } : result;
  });
const answers = (note, event, kind) =>
  event.type === 'answer' && note.last?.kind === kind && note.last.key === event.key;
/** Nothing starts the three tries of finish again, until the next launch. */
const noMoreTries = noting((note, right, event, now) => {
  let result = right();
  if (result.action?.kind === 'launch') note.tries = 0;
  let time = now;
  for (let i = 0; i < 8 && (note.tries ?? 0) >= 3; i++) {
    if (result.action && result.action.kind !== 'finish') break;
    if (!result.action && !(result.next > time)) break;
    if (!result.action) result = right({ type: 'tick' }, result.record, (time = result.next));
    else {
      const answer = { type: 'answer', key: result.action.key, result: 'unclear' };
      result = right(answer, result.record, time);
    }
  }
  if (result.action?.kind === 'finish') note.tries = (note.tries ?? 0) + 1;
  return result;
});
const says = (fact) => (result) => {
  const { reason } = result.action?.body ?? {};
  return !!reason?.startsWith(factTexts(box()).get(fact));
};
/** The same call without the words about this fact. */
const strip = (fact) => (result) => {
  const { reason } = result.action.body;
  const own = reason.slice(factTexts(box()).get(fact).length).replace(/^[\s\p{P}]+/u, '');
  return { ...result, action: { ...result.action, body: { ...result.action.body, reason: own } } };
};
/** These reports carry only what the worker waits for. */
const bare =
  (...kinds) =>
  (record, event, now, right) => {
    const result = right(record, event, now);
    const fact = ['kept', 'lost', 'stuck', 'unread'].find((one) => says(one)(result));
    return fact && isKind(...kinds)(result) ? strip(fact)(result) : result;
  };
/** It never says this fact: no tell, and nothing in a report. */
const silent = (fact) => (record, event, now, right) => {
  const skip = leaveOut((result) => isKind('tell')(result) && says(fact)(result));
  const result = skip(record, event, now, right);
  return says(fact)(result) ? strip(fact)(result) : result;
};
const DELETE = ({ key }) => ({ kind: 'delete', key, body: null });
const THREE = { type: 'want', want: 'end', by: 'docket', reason: 'Three launches used' };
const inRow = (row, kind) => (result) => atRow(row)(result) && isKind(kind)(result);

const QUIET = { trouble: 0, parks: 0, wakes: 0, cancels: 0 };
const ONE = { ...QUIET, trouble: 1 };
const LIFE = { ...QUIET, parks: 1, wakes: 1 };
/** Row 4a still renews the starting of a worker that was stopped (v7.11). */
const renewsStopped = noting((note, right, event, now) => {
  if (event.type === 'want') note.stopped = event.want !== 'run';
  const result = right();
  const { kind, key, body } = result.action ?? {};
  if (kind === 'report_starting') note.since ??= now;
  const old = note.since && now - note.since >= 15 * MIN;
  if (kind !== 'report_parked' || !note.stopped || !old) return result;
  const action = { kind: 'report_starting', key, body: { ...body, state: 'starting' } };
  return { ...result, row: '4a', action };
});
/** It waits for an hour before it gives the slot back. */
const slowToDelete = (record, event, now, right) => {
  const { held, ...rest } = record;
  if (held && event.type === 'tick') {
    if (now < held.until) return { record, action: null, row: '11', next: held.until };
    return { record: rest, action: held.action, row: '12', next: null };
  }
  const result = right(rest, event, now);
  if (held || result.action?.kind !== 'report_deleted') return result;
  const until = now + 60 * MIN;
  const saved = { ...result.record, held: { until, action: result.action } };
  return { record: saved, action: null, row: '11', next: until };
};
// `sound`: the script is walked by the right function, and the mistake only comes after it.
const BREAKS = [
  // One for each rule that came with v6.7 to v7.2. `by` is the finding that must notice it.
  {
    row: '1',
    name: 'the heartbeat after a restart has another row',
    by: /heartbeat after a restart is row 3/,
    wrong: (record, event, now, right) => {
      const result = right(record, event, now);
      return result.action?.kind === 'heartbeat' ? { ...result, row: '3' } : result;
    },
    bounds: ONE,
  },
  {
    row: '3a',
    name: 'a starting that took no slot is refused, and the slot is never freed (again 1)',
    by: /^STUCK/,
    wrong: noting((note, right, event, now) => {
      note.refused ||= answers(note, event, 'report_starting') && event.result === 'refused';
      let result = right();
      while (note.refused && result.action?.kind === 'report_deleted')
        result = right(
          { type: 'answer', key: result.action.key, result: 'done' },
          result.record,
          now,
        );
      return result;
    }),
    script: [
      ...[
        'launch: done',
        'the link is lost for 90 s',
        'report_starting: refused, the lease lapsed',
      ],
      'the ticket is canceled',
    ],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'an end that was sent becomes a requeue (v7.1)',
    by: /requeue that the server must refuse/,
    wrong: noting((note, right) => {
      const result = right();
      const { action } = result;
      if (action?.kind !== 'end_dispatch') return result;
      if (!note.ended) return ((note.ended = true), result);
      const body = { idempotency_key: action.key, reason: 'No room' };
      return { ...result, action: { ...action, kind: 'requeue_dispatch', body } };
    }),
    script: ['create: refused, no capacity, but a box was made', '@end_dispatch'],
    bounds: ONE,
  },
  {
    row: '4b',
    name: 'the runner parks a run that its worker has parked (review 4)',
    by: /own wait/,
    wrong: (record, event, now, right) =>
      right(record, event.by === 'worker' ? { ...event, by: 'owner' } : event, now),
    bounds: LIFE,
  },
  {
    row: '4c',
    name: 'a refused starting is repeated with its key (review 5)',
    by: /again with its old key/,
    wrong: misread('report_starting', ({ result }) =>
      result === 'refused' ? { result: 'unclear' } : {},
    ),
    script: [...DELETED, 'WAKE'],
    bounds: ONE,
  },
  {
    row: '4c',
    name: 'a refused starting does not wait for 10 minutes',
    by: /starting is sent again within 10 minutes/,
    wrong: hasty('4c'),
    script: [...DELETED, 'WAKE'],
    bounds: ONE,
  },
  {
    row: '4c',
    name: 'a restart keeps the pause of a parked report (v7.1)',
    by: /^LOST/,
    wrong: noting((note, right, event, now) => {
      if (event.type === 'restarted') note.until = now + MIN;
      const result = right();
      if (result.action?.kind !== 'report_parked' || !(now < note.until)) return result;
      const { record } = right({ type: 'answer', key: result.action.key }, result.record);
      return { record, action: null, row: '4c', next: note.until };
    }),
    script: ['launch: done', 'the link is lost for 90 s', '@report_parked'],
    bounds: ONE,
  },
  {
    row: '5',
    name: 'a box that can hold lost work is deleted, row 5 (review 12)',
    by: /can hold lost work is deleted/,
    wrong: noting((note, right, event) => {
      note.woken ||= event.want === 'run';
      const result = right();
      const stray = note.woken && inRow('10', 'list')(result.action ? result : { action: {} });
      return stray ? { ...result, action: DELETE(result.action) } : result;
    }),
    script: HIDDEN,
    given: true,
    bounds: QUIET,
  },
  {
    row: '5',
    name: 'unreadable listings are not told, row 5 (review 8)',
    by: /nobody is told that a box could not/,
    wrong: silent('unread'),
    script: ['list: unreadable from now on'],
    bounds: QUIET,
  },
  {
    row: '5',
    name: 'the pauses of row 5 are too short',
    by: /row 5: the box is listed before its pause/,
    wrong: hasty('5'),
    script: ['list: unreadable from now on'],
    bounds: QUIET,
  },
  {
    row: '6',
    name: 'an interrupted prepare is repeated (review 10)',
    by: /a box is prepared again/,
    wrong: instead(isKind('delete'), ({ key }) => ({ kind: 'prepare', key })),
    script: ['prepare: done, RESTART after 0 min'],
    bounds: QUIET,
  },
  {
    row: '7a',
    name: 'a woken worker is launched at once after a restart (review 17)',
    by: /a launch within 10 minutes/,
    wrong: hasty('4c', '5', '6', '7a'),
    script: [...DIRTY, 'WAKE'],
    bounds: ONE,
  },
  {
    row: '7b',
    name: 'launches are counted on while agents run (review 1)',
    by: /ended although nothing failed/,
    wrong: noting((note, right, event) => {
      const result = right();
      if (result.action?.kind !== 'launch') return result;
      note.launches = (note.launches ?? 0) + 1;
      if (note.launches <= 3) return result;
      const ended = right(THREE);
      return ended.action ? ended : right(event, ended.record);
    }),
    script: [
      'launch: done',
      ...times(2, 'RESTART after 0 min', ...RELAUNCH),
      'RESTART after 0 min',
    ],
    bounds: QUIET,
  },
  {
    row: '7b',
    name: 'a wake does not start the count of launches again',
    wrong: noting((note, right, event) => {
      note.failed ??= 0;
      if (answers(note, event, 'launch'))
        note.failed = event.result === 'done' ? 0 : note.failed + 1;
      const result = right();
      return result.action?.kind === 'launch' && note.failed >= 3 ? right(THREE) : result;
    }),
    script: [
      ...[...DIRTY, 'WAKE', FAILED, FAILED, 'the owner stops it'],
      ...['WAKE', FAILED, FAILED, 'launch: done'],
    ],
    bounds: QUIET,
  },
  {
    row: '8',
    name: 'an agent that is heard does not outweigh a listing (review 3)',
    by: /freed while its agent runs/,
    wrong: noting((note, right, event) => {
      if (answers(note, event, 'list')) note.missed = event.present ? 0 : (note.missed ?? 0) + 1;
      const result = right();
      if (result.action?.kind !== 'finish' || !note.missed) return result;
      const { key } = result.action;
      return { ...result, action: { kind: 'report_deleted', key, body: { idempotency_key: key } } };
    }),
    script: ['launch: done', BLIND],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '9',
    name: 'finish is repeated after a definite answer',
    by: /finish is repeated after a definite/,
    wrong: noting((note, right) => {
      const result = right();
      if (result.action?.kind === 'finish') note.body = result.action.body;
      if (result.action?.kind !== 'stop_box') return result;
      return { ...result, action: { ...result.action, kind: 'finish', body: note.body } };
    }),
    script: ['launch: done', 'the worker parks'],
    bounds: QUIET,
  },
  {
    row: '9',
    name: 'the pauses of row 9 are too short',
    by: /finish is tried before its pause/,
    wrong: hasty('9'),
    script: ['launch: done', 'the box is out of reach from now on'],
    bounds: QUIET,
  },
  {
    row: '9',
    name: 'a wake does not start the tries of finish again',
    by: /before finish had its three tries/,
    wrong: noMoreTries,
    script: ['launch: done', 'the worker parks', 'finish: not reached from now on', '@stop_box'],
    bounds: { ...QUIET, wakes: 1 },
  },
  {
    row: '9',
    name: 'the first end does not check again after a definite answer (v7.8)',
    by: /before finish had its three tries/,
    wrong: noting((note, right, event, now) => {
      if (answers(note, event, 'finish') && event.clean === false) note.old = event;
      const result = right();
      if (!note.old || result.action?.kind !== 'finish') return result;
      const again = right({ ...note.old, key: result.action.key }, result.record);
      return again.action ? again : right({ type: 'tick' }, again.record, again.next ?? now);
    }),
    script: [...DIRTY, 'tell: done'],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '4b',
    name: 'a refused park is never repeated after three calls (v7.8)',
    by: /a stopped worker keeps its run open/,
    wrong: noting((note, right, event) => {
      if (answers(note, event, 'park_run')) note.asked = (note.asked ?? 0) + 1;
      return right(note.asked === 3 ? { ...event, result: 'done' } : event);
    }),
    script: REFUSED,
    bounds: QUIET,
  },
  {
    row: '4b',
    name: 'a refused park is repeated every minute (v7.8)',
    by: /park_run is sent before its pause/,
    wrong: hasty('10', '15'),
    script: REFUSED,
    bounds: QUIET,
  },
  {
    row: '9',
    name: "the function's own end does not start the tries of finish again (full size)",
    by: /before finish had its three tries/,
    wrong: noMoreTries,
    script: ['launch: done', 'the box is out of reach from now on', '@stop_box'],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'the provider stop waits for a listing that can be read (full size)',
    by: /^STUCK/,
    wrong: noting((note, right, event) => {
      if (answers(note, event, 'list')) note.blind = event.result !== 'done';
      const result = right();
      if (!note.blind || result.action?.kind !== 'stop_box') return result;
      return right({ type: 'answer', key: result.action.key, result: 'done' }, result.record);
    }),
    script: UNSEEN,
    bounds: QUIET,
  },
  {
    row: '12',
    name: 'a starting without an answer is repeated after the end (full size)',
    by: /slot is taken for work that nobody wants/,
    wrong: noting((note, right, event) => {
      const starting = note.last?.kind === 'report_starting' && note.last;
      const result = right();
      const repeats = starting && event.want === 'end' && result.action?.kind === 'report_deleted';
      return repeats ? { ...result, action: starting } : result;
    }),
    script: [...DELETED, 'WAKE', DOWN],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '9',
    name: 'an interrupted finish counts as a try (review 17)',
    by: /before finish had its three tries/,
    wrong: noting((note, right, event) => {
      if (event.type === 'restarted' && note.last?.kind === 'finish') note.skip = true;
      const result = right();
      if (!note.skip || result.action?.kind !== 'finish') return result;
      note.skip = false;
      return right({ type: 'answer', key: result.action.key, result: 'unclear' }, result.record);
    }),
    script: [
      'launch: done',
      'the box is out of reach from now on',
      'finish: not reached, RESTART after 0 min',
    ],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'a tell gives the last reason, not the fact (review 7)',
    by: /a reason instead of the fact/,
    wrong: instead(isKind('tell'), body({ reason: WOKEN })),
    bounds: LIFE,
  },
  {
    row: '10',
    name: 'a tell is sent after the end (review 2)',
    by: /a tell after the end/,
    wrong: noting((note, right) => {
      const result = right();
      note.ended ||= result.action?.kind === 'end_dispatch';
      if (!note.ended || result.action?.kind !== 'list') return result;
      return {
        ...result,
        action: { ...result.action, kind: 'tell', body: { reason: 'Box kept' } },
      };
    }),
    script: ['launch: done', 'the worker finishes', 'finish: stopped, not clean'],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'a tell is given up after three refusals (again 9)',
    by: /^STUCK/,
    wrong: noting((note, right, event) => {
      note.failed ??= 0;
      if (answers(note, event, 'tell')) note.failed = event.result === 'done' ? 0 : note.failed + 1;
      const result = right();
      if (note.failed < 3 || result.action?.kind !== 'tell') return result;
      return right({ type: 'answer', key: result.action.key, result: 'done' }, result.record);
    }),
    script: [...DIRTY, 'tell: no answer, Docket is down from now on'],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'calls take turns in one instant while Docket is down (again 3)',
    by: /in the instant in which it failed/,
    wrong: noting((note, right, event) => {
      const result = right();
      const failed = answers(note, event, 'release_run') && event.result !== 'done';
      const turn = failed && !result.action && result.next;
      return turn ? right({ type: 'tick' }, result.record, result.next) : result;
    }),
    script: [
      ...['launch: done', '@list', 'the owner ends it', 'the worker parks although it ends'],
      ...['finish: stopped, not clean', 'tell: no answer, Docket is down from now on'],
    ],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'the provider stop is sent twice for one launch',
    by: /provider stop is sent again/,
    wrong: instead(inRow('10', 'tell'), ({ key }) => ({ kind: 'stop_box', key, body: null })),
    script: DIRTY,
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'the provider stop is sent with every listing (v7.11)',
    by: /provider stop is sent again/,
    wrong: instead(inRow('10', 'list'), ({ key }) => ({ kind: 'stop_box', key, body: null })),
    script: [...DIRTY, 'stop_box: done', 'tell: done'],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'a kept box is not stopped again after the next finish (v7.11)',
    by: /a kept box runs on at the provider/,
    wrong: noting((note, right) => {
      const result = right();
      const { kind, key } = result.action ?? {};
      if (kind === 'launch') note.stopped = false;
      if (kind !== 'stop_box') return result;
      if (!note.stopped) return ((note.stopped = true), result);
      return right({ type: 'answer', key, result: 'done' }, result.record);
    }),
    script: [...DIRTY, 'stop_box: done', 'tell: done'],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '10',
    name: 'a kept box is not stopped again after its next worker',
    by: /^STUCK/,
    wrong: noting((note, right) => {
      const result = right();
      if (result.action?.kind !== 'stop_box') return result;
      if (!note.stopped) return ((note.stopped = true), result);
      return right({ type: 'answer', key: result.action.key, result: 'done' }, result.record);
    }),
    script: [...DIRTY, 'stop_box: done', ...AGAIN],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'one wrong listing of a listed box counts as gone (again 10)',
    by: /slot is freed while the box exists/,
    wrong: noting((note, right, event, now) => {
      const missed = answers(note, event, 'list') && event.present === false;
      const result = right();
      if (!missed) return result;
      const later = right({ type: 'tick' }, result.record, now + 10 * MIN);
      if (later.action?.kind !== 'list') return result;
      const answer = { type: 'answer', key: later.action.key, result: 'done', present: false };
      return right(answer, later.record, now + 10 * MIN);
    }),
    script: ['list: present', 'tell: done'],
    world: foreign('visible'),
    bounds: ONE,
  },
  {
    row: '11',
    name: 'a box that can hold lost work is deleted, row 11 (again, contract)',
    by: /can hold lost work is deleted/,
    wrong: noting((note, right, event) => {
      note.woken ||= event.want === 'run';
      const result = right();
      const stray = note.woken && inRow('10', 'list')(result.action ? result : { action: {} });
      return stray ? { ...result, action: DELETE(result.action) } : result;
    }),
    script: [
      ...[...DIRTY, 'tell: done', BLIND, 'report_deleted: done', 'WAKE'],
      ...['@create', 'the listing is right again', 'create: unclear, the name is taken'],
    ],
    bounds: QUIET,
  },
  {
    row: '11',
    name: 'a delete that works is told as stuck (again 2)',
    by: /not deleted within an hour/,
    wrong: noting((note, right) => {
      const result = right();
      const { action } = result;
      const deleted = note.last?.kind === 'delete';
      if (action?.kind !== 'list' || !deleted) return result;
      const body = { reason: `${factTexts(box()).get('stuck')}. ${WORKER_PARK}` };
      return { ...result, action: { kind: 'tell', key: action.key, body } };
    }),
    script: [...PARKED, 'finish: stopped and clean', 'delete: done'],
    bounds: QUIET,
  },
  {
    row: '11',
    name: 'a delete that fails is not told, row 11 (review 8)',
    by: /^STUCK|nobody is told/,
    wrong: silent('stuck'),
    script: [...PARKED, 'finish: stopped and clean', 'delete: fails from now on'],
    bounds: QUIET,
  },
  {
    row: '11',
    name: 'the pauses of row 11 are too short (review 17)',
    by: /row 11: the box is (listed|deleted) before its pause/,
    wrong: hasty('11'),
    script: [...PARKED, 'finish: stopped and clean', 'delete: fails from now on'],
    bounds: QUIET,
  },
  {
    row: '11',
    name: 'a woken run is not ended while its box cannot be deleted (review 11)',
    by: /^STUCK/,
    wrong: leaveOut(isKind('release_run', 'end_dispatch')),
    script: [...DELETED, 'WAKE', 'prepare: failed'],
    bounds: ONE,
  },
  {
    row: '12',
    name: 'lost work is not told (again 7)',
    by: /does not show "lost"/,
    wrong: silent('lost'),
    script: [...DIRTY, 'tell: done'],
    bounds: ONE,
  },
  {
    row: '15',
    name: 'lost work is not told again after a tell that failed (v7.2)',
    by: /^STUCK/,
    wrong: leaveOut(inRow('15', 'tell')),
    // the trouble is one tell without an answer
    script: [...DIRTY, 'tell: done', 'the box vanishes', '@tell'],
    bounds: ONE,
  },
  {
    row: '12',
    name: 'lost work is told as a kept box',
    by: /"kept" replaces work lost/,
    wrong: noting((note, right) => {
      const result = right();
      if (result.action?.kind !== 'tell') return result;
      note.text ??= result.action.body.reason;
      return { ...result, action: { ...result.action, body: { reason: note.text } } };
    }),
    script: [...DIRTY, 'tell: done', 'the box vanishes', '@tell'],
    bounds: QUIET,
  },
  {
    row: '12',
    name: 'the hours end at the report, not at the listing',
    by: /box_hours is not/,
    wrong: noting((note, right, event, now) => {
      const result = right();
      const { action } = result;
      if (action?.kind === 'create') note.created = now;
      if (action?.kind !== 'report_deleted') return result;
      note.hours ??= (now - note.created) / (60 * MIN);
      return { ...result, action: { ...action, body: { ...action.body, box_hours: note.hours } } };
    }),
    script: [...DIRTY, 'tell: done', 'the box vanishes', 'tell: done, RESTART after 70 min'],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'a requeue is sent before the slot is free (review 9)',
    by: /requeue that the server must refuse/,
    wrong: instead(isKind('report_deleted'), ({ key }) => ({
      ...{ kind: 'requeue_dispatch', key, body: { idempotency_key: key, reason: 'No room' } },
    })),
    script: ['create: refused, no capacity'],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'a run that could not be released is not named (review 15)',
    by: /could not be released/,
    wrong: instead(isKind('end_dispatch'), body({ reason: 'The box could not be prepared' })),
    script: [...DELETED, 'WAKE', 'prepare: failed', 'release_run: fails from now on'],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'a run parked by its worker during the end is left behind (again 8)',
    by: /^STUCK/,
    wrong: leaveOut(isKind('release_run')),
    script: [
      ...['launch: done', '10 min pass', '@list', 'the owner ends it'],
      ...['the worker parks although it ends', 'finish: stopped, not clean'],
    ],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'every run that is over counts as finished (v6.11)',
    by: /did not finish ends as a success/,
    wrong: (record, event, now, right) =>
      right(record, event.type === 'run_over' ? { ...event, finished: true } : event, now),
    script: [
      ...['launch: done', 'the owner stops it', 'report_parked: answer lost, it happened'],
      'the open run lapses',
    ],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'a finished run counts as interrupted (v6.11)',
    by: /finished worker ends as a failure/,
    wrong: (record, event, now, right) =>
      right(record, event.finished ? { ...event, finished: false } : event, now),
    script: ['launch: done'],
    bounds: QUIET,
  },
  ...[
    ['a cancel', 'ticket', { cancels: 1 }],
    ['an owner stop', 'owner', { parks: 1 }],
  ].map(([what, by, more]) => ({
    row: '14',
    name: `${what} does not replace the function's own end (v6.9, again 5)`,
    by: /stopped ticket goes back to the queue/,
    wrong: miss((event) => event.type === 'want' && event.by === by),
    script: ['create: refused, no capacity'],
    bounds: { ...QUIET, ...more },
  })),
  // The rules of v7.4 to v7.7.
  {
    row: '4a',
    name: 'a report of a long start hides the notice (third review 1)',
    by: /report_parked hides the notice "unread"/,
    wrong: bare('report_parked'),
    script: ['list: unreadable from now on', 'tell: done'],
    bounds: QUIET,
  },
  {
    row: '4b',
    name: 'the reason of an owner stop hides the notice (third review 1)',
    by: /report_parked hides the notice "kept"/,
    wrong: bare('report_parked'),
    script: [...DIRTY, 'tell: done'],
    bounds: { ...QUIET, parks: 1 },
  },
  {
    row: '10',
    name: 'a notice that a report replaced is not told again',
    by: /Docket does not show "kept"/,
    wrong: noting((note, right, event) => {
      // It forgets that the owner must still be told, once a park gets another reason.
      note.stopped ||= event.by === 'owner';
      const result = right();
      if (!note.stopped || !says('kept')(result)) return result;
      if (result.action.kind === 'report_parked') return strip('kept')(result);
      return right({ type: 'answer', key: result.action.key, result: 'done' }, result.record);
    }),
    script: [...DIRTY, 'tell: done'],
    bounds: { ...QUIET, parks: 1 },
  },
  {
    row: '15',
    name: 'a lost box is told again at the next wait (third review 2)',
    by: /a lost box is told again|a loss is told that never happened/,
    wrong: noting((note, right, event) => {
      const result = right();
      if (inRow('12', 'tell')(result.action ? result : { action: {} }))
        note.told = result.action.body;
      note.woken ||= event.want === 'run';
      if (!note.woken || result.action?.kind !== 'report_deleted' || note.again) return result;
      note.again = true;
      return { ...result, action: { ...result.action, kind: 'tell', body: note.told } };
    }),
    script: [...LOST, 'WAKE', 'launch: done', 'the worker parks', 'finish: stopped and clean'],
    bounds: QUIET,
  },
  {
    row: '16',
    name: 'a wake forgets a loss that nobody could be told',
    by: /hides the notice "lost"|does not show "lost"/,
    wrong: noting((note, right, event) => {
      note.woken ||= event.want === 'run';
      const result = right();
      return note.woken && says('lost')(result) ? strip('lost')(result) : result;
    }),
    script: [...DIRTY, 'tell: done', 'the box vanishes', 'tell: fails from now on'],
    bounds: { ...QUIET, wakes: 1 },
  },
  {
    row: '10',
    name: 'a wake whose box cannot be launched on goes on for ever (third review 3)',
    by: /^STUCK/,
    wrong: leaveOut(isKind('release_run', 'end_dispatch')),
    script: [...LOST, 'WAKE', 'create: done, RESTART after 0 min'],
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'a box is told as kept before any listing showed it (third review 3)',
    by: /nobody launched on or listed/,
    wrong: instead(inRow('10', 'list'), ({ key }) => ({
      ...{ kind: 'tell', key, body: { reason: `${factTexts(box()).get('kept')}. ${WOKEN}` } },
    })),
    sound: true,
    script: [...LOST, 'WAKE', 'create: done, RESTART after 0 min'],
    bounds: QUIET,
  },
  {
    row: '11',
    name: 'a box of a given-up create is kept after a cancel (third review 4)',
    by: /^STUCK/,
    wrong: noting((note, right) => {
      const result = right();
      if (result.action?.kind !== 'delete') return result;
      const { key } = result.action;
      const body = { reason: `${factTexts(box()).get('kept')}. ${CANCELED}` };
      const action = note.kept ? { kind: 'list', key } : { kind: 'tell', key, body };
      note.kept = true;
      return { ...result, action, row: '10' };
    }),
    sound: true,
    script: ['list: present', 'delete: answer lost, it did not happen', 'the ticket is canceled'],
    given: true,
    world: { box: true, stray: true },
    bounds: QUIET,
  },
  ...[
    ['during the first launch', ['@launch']],
    ['after a restart in it', ['launch: done, RESTART after 0 min']],
    ['after a launch that nobody answered', [...UNSURE, 'create: done']],
  ].map(([when, script]) => ({
    row: '4b',
    name: `an owner stop ${when} ends the ticket (third review 5)`,
    by: /a stopped ticket is ended although/,
    wrong: (record, event, now, right) =>
      right(record, event.want === 'park' ? { ...event, want: 'end' } : event, now),
    sound: true,
    script,
    bounds: { ...QUIET, parks: 1 },
  })),
  {
    row: '4b',
    name: 'a run is not parked when finish has no try left (third review 5)',
    by: /a stopped worker keeps its run open/,
    wrong: leaveOut(isKind('park_run')),
    script: ['launch: done', 'the owner stops it', 'finish: not reached from now on'],
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'a run whose park had no answer is not released (third review 6)',
    by: /ended while its run stays parked/,
    wrong: leaveOut(isKind('release_run')),
    script: [
      ...['launch: done', 'the link is lost for 90 s', 'the owner stops it'],
      ...['finish: stopped, not clean', 'park_run: answer lost, it happened'],
    ],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '4b',
    name: 'a park without an answer counts as parked (v7.5)',
    by: /a stopped worker keeps its run open/,
    wrong: misread('park_run', ({ result }) => (result === 'unclear' ? { result: 'done' } : {})),
    script: [
      ...['launch: done', 'the link is lost for 90 s', 'the owner stops it'],
      ...['finish: stopped, not clean', 'park_run: answer lost, it did not happen'],
    ],
    bounds: QUIET,
  },
  {
    row: '4b',
    name: 'the answer that there is no run is not read (v7.5)',
    by: /^STUCK/,
    wrong: misread('park_run', () => ({ run: undefined })),
    script: ['@launch', 'the owner stops it', FAILED, ...OUT],
    bounds: QUIET,
  },
  {
    row: '12',
    name: 'a refused create has hours (third review 7)',
    by: /box_hours is not/,
    wrong: instead(isKind('report_deleted'), body({ box_hours: 0.2 })),
    script: [...DELETED, 'WAKE', 'create: refused, no capacity'],
    bounds: QUIET,
  },
  {
    row: '6',
    name: 'prepares that a restart cut off are not counted (third review)',
    by: /a fourth prepare/,
    wrong: noting((note, right, event) => {
      const cut = event.type === 'restarted' && note.last?.kind === 'prepare';
      const result = right();
      if (cut) note.cuts = (note.cuts ?? 0) + 1;
      if (note.cuts !== 3 || result.action?.kind !== 'end_dispatch') return result;
      // The last steps of a function that would go on with one more box.
      return { ...result, action: { ...result.action, kind: 'prepare', body: null } };
    }),
    script: [CUT, CUT, CUT],
    bounds: QUIET,
  },
  {
    row: '8',
    name: 'a listing from before a launch counts after it (third review)',
    by: /slot is freed while its agent runs/,
    wrong: noting((note, right, event) => {
      if (answers(note, event, 'list') && event.present === false)
        note.missed = (note.missed ?? 0) + 1;
      note.ended ||= event.want === 'end';
      const result = right();
      if (!note.ended || result.action?.kind !== 'finish' || note.missed < 2) return result;
      const { key } = result.action;
      return { ...result, action: { kind: 'report_deleted', key, body: { idempotency_key: key } } };
    }),
    script: [
      ...['launch: done', '10 min pass', BLIND, 'RESTART after 0 min'],
      ...['the listing is right again', ...RELAUNCH, '10 min pass', BLIND],
    ],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '12',
    name: 'work lost delays the report "deleted" (third review)',
    by: /something delays the report/,
    wrong: noting((note, right, event) => {
      if (answers(note, event, 'tell')) note.failed = event.result !== 'done';
      const result = right();
      const { action } = result;
      if (!note.failed || action?.kind !== 'report_deleted')
        return note.failed && !action ? { ...result, row: '12' } : result;
      const refused = { type: 'answer', key: action.key, result: 'refused' };
      return { ...right(refused, result.record), row: '12' };
    }),
    script: [...DIRTY, 'tell: done', 'the box vanishes', '@tell'],
    bounds: ONE,
  },
  {
    row: '14',
    name: 'a ticket whose agent may have opened a run goes back to the queue (v7.6)',
    by: /requeue although an agent may/,
    wrong: instead(isKind('end_dispatch'), ({ key }) => ({
      ...{ kind: 'requeue_dispatch', key, body: { idempotency_key: key, reason: 'No room' } },
    })),
    script: [...UNSURE, 'create: unclear, it did not happen'],
    bounds: QUIET,
  },
  {
    row: '7a',
    name: 'a launch after one without an answer starts a new run (v7.6)',
    by: /after an unanswered one can start a second run/,
    wrong: instead(isKind('launch'), body({ continue_run: false })),
    script: UNSURE,
    bounds: QUIET,
  },
  {
    row: '4d',
    name: 'a record that contradicts itself hides an owner stop (v7.7)',
    by: /^STUCK/,
    wrong: leaveOut(inRow('4b', 'report_parked')),
    sound: true,
    script: [...DELETED, 'WAKE', 'create: refused, no capacity, but a box was made'],
    bounds: { ...QUIET, parks: 1 },
  },
  {
    row: '0',
    name: 'an ended record closes although its box is kept (round 5, 2)',
    wrong: (record, event, now, right) => {
      if (record.shut) return { record, action: null, row: '0', next: null };
      const result = right(record, event, now);
      const done = record.sentEnd && String(result.row) === '10' && result.action?.kind === 'list';
      if (done) return { record: { ...record, shut: true }, action: null, row: '0', next: null };
      const sentEnd = record.sentEnd || result.action?.kind === 'end_dispatch';
      return { ...result, record: { ...result.record, ...(sentEnd && { sentEnd }) } };
    },
    bounds: QUIET,
  },
  {
    row: '1',
    name: 'a second call starts while one is under way',
    wrong: (record, event, now, right) => {
      const result = right(record, event, now);
      const again = event.type === 'tick' && String(result.row) === '1';
      return again ? { ...result, action: { kind: 'list', key: 'again' } } : result;
    },
    bounds: QUIET,
  },
  {
    row: '1',
    name: 'an old answer is taken for the one under way (round 3, 8)',
    wrong: (record, event, now, right) => {
      const { pendingKind, ...rest } = record;
      const read =
        event.type === 'answer' && pendingKind ? { ...event, key: pendingKind.key } : event;
      return remember(right(rest, read, now), pendingKind, read);
    },
    bounds: QUIET,
  },
  {
    row: '1',
    name: 'a restart is not noticed',
    wrong: miss((event) => event.type === 'restarted'),
    bounds: ONE,
  },
  {
    row: '4d',
    name: 'a box that contradicts the record is deleted (round 5, 9)',
    wrong: instead(atRow('4d'), (action) => ({ kind: 'delete', key: action.key, body: null })),
    bounds: QUIET,
    world: foreign('hidden'),
  },
  {
    row: '3',
    name: 'a claim without an answer counts as refused (design 1, 1)',
    wrong: misread('claim', ({ result }) => ({ result: result === 'done' ? result : 'refused' })),
    script: ['claim: answer lost, it happened'],
    bounds: QUIET,
  },
  {
    row: '3a',
    name: 'a deletion report without an answer counts as accepted (round 1, 5)',
    wrong: misread('report_deleted', () => ({ result: 'done' })),
    script: [...PARKED, 'report_deleted: answer lost, it did not happen'],
    bounds: QUIET,
  },
  {
    row: '4a',
    name: 'a starting is renewed after the stop, and takes a slot (v7.12)',
    by: /a slot is taken for work that nobody wants/,
    wrong: renewsStopped,
    script: [...ASKING, 'the owner stops it', ...times(14, `report_parked: ${SILENT}`)],
    bounds: QUIET,
  },
  {
    row: '4a',
    name: 'a starting that was old at the stop is renewed (v7.12)',
    by: /a starting is sent for work that nobody wants/,
    wrong: renewsStopped,
    script: askedLong('happened'),
    bounds: { ...QUIET, parks: 1 },
  },
  {
    row: '4a',
    name: 'a start is not refreshed after an outage of 15 minutes (v7.15)',
    by: /LOST while its work is still wanted/,
    wrong: leaveOut(atRow('4a')),
    script: OUTAGE(15),
    bounds: QUIET,
  },
  {
    row: '4a',
    name: 'the 15 minutes count from the repeat of a starting (v7.13)',
    by: /LOST before its own end/,
    wrong: leaveOut(atRow('4a')),
    script: REPEATED,
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '4a',
    name: 'a canceled start without a create waits for an hour without a report (v7.13)',
    by: /LOST before its own end/,
    wrong: slowToDelete,
    script: ['claim: done', 'the ticket is canceled'],
    bounds: QUIET,
  },
  {
    row: '4a',
    name: 'a long start is not refreshed (design 2, 10)',
    wrong: leaveOut(atRow('4a')),
    script: ['create: unclear, it did not happen'],
    bounds: QUIET,
  },
  {
    row: '4b',
    name: 'a park is not reported before finish (design 2, 3)',
    wrong: leaveOut((result) => atRow('4b')(result) && isKind('report_parked')(result)),
    bounds: LIFE,
  },
  {
    row: '4b',
    name: 'a stopped worker keeps its run open',
    wrong: leaveOut(isKind('park_run')),
    script: ['launch: done', 'the owner stops it', 'finish: stopped and clean'],
    bounds: LIFE,
  },
  {
    row: '4b',
    name: 'the reason of an owner stop is lost (round 2, 8)',
    wrong: instead(isKind('report_parked'), body({ reason: 'Parked' })),
    bounds: LIFE,
  },
  {
    row: '4c',
    name: 'a lost link is not reported (design 2, 1)',
    wrong: leaveOut(atRow('4c')),
    script: ['launch: done', 'the link is lost for 90 s'],
    bounds: ONE,
  },
  {
    row: '4c',
    name: 'a wake creates a box without a slot (design 2, 2)',
    wrong: leaveOut(isKind('report_starting')),
    bounds: LIFE,
  },
  {
    row: '4c',
    name: 'the reports of one generation share a key (v6.1)',
    wrong: (record, event, now, right) => {
      const { real: keys = {}, ...rest } = record;
      const read =
        event.type === 'answer' ? { ...event, key: keys[event.key] ?? event.key } : event;
      const result = right(rest, read, now);
      const { action } = result;
      if (!/^report_(starting|parked)$/.test(action?.kind)) return result;
      const key = `${action.kind}:fixed`;
      return {
        ...result,
        record: { ...result.record, real: { [key]: action.key } },
        action: { ...action, key, body: { ...action.body, idempotency_key: key } },
      };
    },
    script: ['launch: done', 'the worker parks', 'report_parked: done'],
    bounds: { ...LIFE, parks: 1 },
  },
  {
    row: '5',
    name: 'an unknown box is deleted (round 2, 2)',
    wrong: instead(isKind('tell'), (action) => ({ kind: 'delete', key: action.key, body: null })),
    bounds: QUIET,
    world: foreign('visible'),
  },
  {
    row: '5',
    name: 'a name that was not looked up is used (round 3, 2)',
    wrong: misread('create', ({ result }) => (result === 'refused' ? { result: 'done' } : {})),
    bounds: QUIET,
    world: foreign('hidden'),
  },
  {
    row: '6',
    name: 'a failed prepare counts as done (round 3, 9)',
    wrong: misread('prepare', () => ({ result: 'done' })),
    bounds: ONE,
  },
  {
    row: '7a',
    name: 'the next agent starts without proof that the last one stopped (round 5, 1)',
    wrong: misread('finish', ({ result }, call) =>
      result === 'unclear'
        ? { ...call.body, result: 'done', stopped: true, clean: false, run: 'open' }
        : {},
    ),
    script: ['launch: unclear, it happened'],
    bounds: ONE,
  },
  {
    row: '7a',
    name: 'a wake starts a second run (design 1, 2)',
    wrong: instead(isKind('launch'), body({ continue_run: false })),
    bounds: LIFE,
  },
  {
    row: '7b',
    name: 'launches are not counted (design 2, 6)',
    wrong: (record, event, now, right) => {
      const { pendingKind, ...rest } = record;
      let result;
      if (
        pendingKind?.kind === 'launch' &&
        event.key === pendingKind.key &&
        event.result === 'unclear'
      ) {
        // It believes that the agent ran for a moment, which starts the count again.
        const ran = right(rest, { ...event, result: 'done', run: 'open' }, now).record;
        result = right(ran, { type: 'agent', state: 'link_lost' }, now);
      } else result = right(rest, event, now);
      return remember(result, pendingKind, event);
    },
    script: ['launch: fails from now on'],
    bounds: QUIET,
  },
  {
    row: '8',
    name: 'an unreadable listing ends a healthy worker (round 5, 4)',
    wrong: (record, event, now, right) => {
      const { pendingKind, ...rest } = record;
      const ended = pendingKind?.kind === 'list' && event.result === 'unclear';
      const first = right(rest, event, now);
      const result =
        ended && !first.action
          ? right(first.record, { type: 'agent', state: 'ended' }, now)
          : first;
      return remember(result, pendingKind, event);
    },
    script: ['launch: done'],
    bounds: ONE,
  },
  {
    row: '9',
    name: 'unpushed work counts as pushed (round 2, 1)',
    wrong: misread('finish', () => ({ clean: true })),
    bounds: LIFE,
  },
  {
    row: '9',
    name: 'a missed check counts as stopped and clean (round 5, 10)',
    wrong: misread('finish', (_, call) => ({
      ...{ ...call.body, result: 'done', stopped: true, clean: true, run: 'open' },
    })),
    script: ['launch: unclear, it happened'],
    bounds: ONE,
  },
  {
    row: '9',
    name: 'finish is left out',
    wrong: leaveOut(isKind('finish'), ({ action }) => ({
      ...{ launch_id: action.body.launch_id, stopped: true, clean: false, run: 'open' },
    })),
    bounds: LIFE,
  },
  {
    row: '10',
    name: 'nobody is told about a kept box (round 1, 3)',
    wrong: leaveOut(isKind('tell')),
    bounds: QUIET,
  },
  {
    row: '10',
    name: 'the ticket ends before the watchdog has stopped the agent (design 1, 6)',
    wrong: (record, event, now, right) => {
      const result = right(record, event, now);
      const waits = String(result.row) === '10' && !result.action && result.next > now;
      return waits ? right(result.record, { type: 'tick' }, result.next) : result;
    },
    script: ['launch: unclear, it happened', 'finish: not reached', 'finish: not reached'],
    bounds: { ...ONE, cancels: 1 },
  },
  {
    row: '11',
    name: 'a box counts as gone without a listing (round 3, 5)',
    wrong: leaveOut(
      (result) => atRow('11')(result) && isKind('list')(result),
      () => ({
        present: false,
      }),
    ),
    bounds: ONE,
  },
  {
    row: '11',
    name: 'a box that may still appear is given up after a minute (round 3, 6)',
    wrong: misread('create', ({ result }) =>
      result === 'unclear' ? { result: 'refused', capacity: true } : {},
    ),
    script: ['create: unclear, the box appears later'],
    bounds: QUIET,
  },
  {
    row: '12',
    name: 'box hours are always 0 (round 5, 8)',
    wrong: instead(isKind('report_deleted'), body({ box_hours: 0 })),
    bounds: LIFE,
  },
  {
    row: '12',
    name: 'a slot without a box gets the hours of the last box',
    wrong: oldHours,
    script: twoSlots(),
    bounds: QUIET,
  },
  {
    row: '12',
    name: 'a slot without a box gets the hours of the last box, after a lost answer',
    wrong: oldHours,
    script: twoSlots(', RESTART after 70 min'),
    bounds: QUIET,
  },
  {
    row: '12',
    name: 'a repeated report has a new time (round 2, 6)',
    wrong: instead(isKind('report_deleted'), (action, now) => ({
      body: { ...action.body, observed_at: new Date(now).toISOString() },
    })),
    bounds: ONE,
  },
  {
    row: '13',
    name: 'lost custody is ignored (round 4, 5)',
    wrong: miss((event) => event.type === 'custody_lost'),
    bounds: ONE,
  },
  {
    row: '14',
    name: 'a create without room ends the ticket (round 4, 8)',
    wrong: instead(isKind('requeue_dispatch'), (action) => ({
      kind: 'end_dispatch',
      body: { ...action.body, outcome: 'failed' },
    })),
    bounds: ONE,
  },
  {
    row: '14',
    name: 'an end without an answer counts as accepted (design 2, 7)',
    wrong: misread('end_dispatch', () => ({ result: 'done' })),
    script: ['create: done', 'the ticket is canceled'],
    bounds: ONE,
  },
  {
    row: '14',
    name: 'a finished worker ends as failed',
    wrong: instead(isKind('end_dispatch'), body({ outcome: 'failed' })),
    bounds: QUIET,
  },
  {
    row: '14',
    name: 'an end by the owner or the ticket counts as a failed start (guarantee 31)',
    wrong: instead(
      ({ action }) => action.kind === 'end_dispatch' && action.body.outcome === 'interrupted',
      body({ outcome: 'failed' }),
    ),
    script: ['create: done'],
    bounds: { ...QUIET, cancels: 1 },
  },
  {
    row: '15',
    name: 'a park without a run waits for ever (design 1, 8)',
    wrong: (record, event, now, right) =>
      right(record, event.want === 'park' ? { ...event, by: 'worker' } : event, now),
    script: ['create: done'],
    bounds: { ...QUIET, parks: 1 },
  },
  {
    row: '15',
    name: 'a wake during a call is lost (round 3, 1)',
    wrong: (record, event, now, right) => {
      const busy = String(right(record, { type: 'tick' }, now).row) === '1';
      return right(record, busy && event.want === 'run' ? { type: 'tick' } : event, now);
    },
    bounds: LIFE,
  },
  {
    row: '16',
    name: 'a wake after the deletion uses the old generation (round 4, 7)',
    wrong: (record, event, now, right) => {
      const { woken = event.want === 'run', ...rest } = record;
      const call = woken ? leaveOut(isKind('create', 'prepare')) : (...all) => right(...all);
      const result = call(rest, event, now, right);
      return { ...result, record: { ...result.record, ...(woken && { woken }) } };
    },
    script: [...DELETED, 'WAKE'],
    bounds: QUIET,
  },
  {
    row: '-',
    name: 'the first call after a restart is not a heartbeat (design 2, 8)',
    wrong: leaveOut(isKind('heartbeat')),
    bounds: ONE,
  },
  {
    row: '-',
    name: 'a refused call is repeated at once (round 5, minor)',
    wrong: (record, event, now, right) => {
      const result = right(record, event, now);
      const pause = event.type === 'answer' && !result.action && result.next > now;
      return pause ? right(result.record, { type: 'tick' }, result.next) : result;
    },
    bounds: ONE,
  },
];

test('each deliberate break of a row makes the search fail', (t) => {
  const decide = box();
  const texts = factTexts(decide); // a broken function must not change what its words mean
  const missed = [];
  for (const { row, name, by, wrong, bounds, script = [], world, given, sound } of BREAKS) {
    const broken = wrap(decide, wrong);
    let caught;
    let instead = 'nothing';
    try {
      const identity = given ? claimedAgain(decide) : {};
      const walker = sound ? decide : broken;
      const { state, found, trace } = play(walker, script, { world, identity, texts });
      const { trouble, parks, wakes, cancels } = bounds;
      state.w = { ...state.w, trouble, parks, wakes, cancels };
      const result = search(broken, {
        from: [state],
        bounds: { max: 30_000 },
        stopAtFirst: by ?? true,
        texts,
      });
      const all = [
        ...found.map((one) => ({ name: one, path: trace.join(' > ') })),
        ...result.problems,
      ];
      const right = (name) => (by ? by.test(name) : !/^decideBox failed|^more than/.test(name));
      caught = all.find((one) => right(one.name));
      if (all.length) instead = list(all);
    } catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error;
      instead = error.message.split('\n')[0]; // the walk itself could not go on
      if (!by) caught = { name: instead };
    }
    if (caught) t.diagnostic(`row ${row}, ${name}: ${caught.name}`);
    else missed.push(`row ${row}: ${name}; found: ${instead}`);
  }
  assert.deepEqual(missed, [], 'breaks that the search does not notice');
  // An unknown value reaches row 2; nothing that anybody foresaw reaches row 17.
  const remove = instead(atRow('2'), ({ key }) => ({ kind: 'delete', key, body: null }));
  assert.notDeepEqual(unknownValues(wrap(decide, remove)), [], 'row 2 deletes');
  const broken = new Set(['2', '17', ...BREAKS.map(({ row }) => row)]);
  assert.deepEqual(
    ROWS.filter((row) => !broken.has(row)),
    [],
    'rows without a break',
  );
});

/** The same for the fixed sequences: [start of the name, the mistake]. */
const PROBE_BREAKS = [
  [
    'review 13: "over"',
    noting((note, right, event) => right(event.over ? { type: 'custody_lost' } : event)),
  ],
  ['review 13: "over"', noting((note, right, event) => right({ ...event, finished: false }))],
  ['review 13: a lapsed', misread('report_parked', () => ({ over: true }))],
  ['review 14', instead(atRow('4d', '10'), DELETE)],
  [
    'a box that lived',
    instead(isKind('report_deleted'), (action) => ({
      body: { ...action.body, box_hours: action.body.box_hours + 1 },
    })),
  ],
  [
    'a blank or long',
    noting((note, right, event) => {
      if (event.type === 'want') note.reason = event.reason;
      const result = right();
      if (!/parked|end_/.test(result.action?.kind) || note.reason === undefined) return result;
      const body = { ...result.action.body, reason: note.reason };
      return { ...result, action: { ...result.action, body } };
    }),
  ],
  [
    'each stay',
    noting((note, right) => {
      const result = right();
      if (result.action?.kind !== 'park_run') return result;
      note.parks = (note.parks ?? 0) + 1;
      if (note.parks <= 3) return result;
      return right({ type: 'answer', key: result.action.key, result: 'done' }, result.record);
    }),
  ],
  ['review 7', instead(isKind('tell'), body({ reason: 'The box is kept' }))],
  ['v7.4: a long', instead(isKind('report_parked'), body({ reason: 'x'.repeat(300) }))],
];
test('each deliberate break of a fixed sequence is noticed', () => {
  const decide = box();
  const all = Object.keys(PROBES);
  const used = PROBE_BREAKS.map(([part, wrong]) => {
    const name = all.find((one) => one.startsWith(part));
    assert.throws(() => PROBES[name](wrap(decide, wrong)), { code: 'ERR_ASSERTION' }, `${name}`);
    return name;
  });
  assert.deepEqual([...new Set(used)].sort(), all.sort(), 'every fixed sequence has a break');
});
