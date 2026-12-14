/**
 * DKT-578: exhaustive search over the real box decision function (design v6.11, "How it is checked").
 *
 * box-search-world.mjs simulates the provider, the remote agent and Docket. Every state that the
 * function and that world can reach within the bounds is visited once, and the rules are judged by
 * what happened in the world.
 *
 * CI runs the small bounds. DOCKET_BOX_SEARCH=full runs all of them: about two million states,
 * three minutes and 1.4 GB.
 *
 * The state store (atomic writes, a record that can't be read), the proof that work is on origin
 * and setup on a real box are DKT-563's. Here "finish" only says what it found.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  CANCELED,
  CI_BOUNDS,
  IDENTITY,
  MIN,
  OWNER_STOP,
  START,
  WOKEN,
} from './box-search-world.mjs';
import { firstState, play, search } from './box-search-world.mjs';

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
  ...['0', '1', '2', '3', '3a', '4a', '4b', '4c', '5', '6', '7a', '7b'],
  ...['8', '9', '10', '11', '12', '13', '14', '15', '16', '17'],
];
/**
 * Trouble is one lost, late or refused answer, one call that fails from now on, one runner restart
 * (0, 15 or 70 minutes), one dead agent, lost link, vanished box or lost ticket. Parks, wakes and
 * cancels come on top. Two starts have a box that this record never created: the first listing
 * shows it (visible), or misses it (hidden). In the third, "given up", the ticket is claimed again
 * after an unclear create, and that create's box can show up at any time.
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
      { trouble: 1, parks: 0, wakes: 0, cancels: 0, start: 'given up' },
      { trouble: 0, parks: 2, wakes: 2, cancels: 0, start: 'given up' },
    ]
  : [
      { trouble: 0, parks: 1, wakes: 1, cancels: 1 },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0 },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0, start: 'visible' },
      { trouble: 1, parks: 0, wakes: 0, cancels: 0, start: 'hidden' },
      { trouble: 0, parks: 1, wakes: 0, cancels: 0, start: 'given up' },
    ];
const DEEP = FULL ? 1 : 0; // trouble added to the cases that the CI search covers almost as well
const MAX_STATES = FULL ? 4_000_000 : CI_BOUNDS.max;

const foreign = (how) => ({ box: true, foreign: how, work: 'yes' });
const list = (problems) =>
  problems
    .slice(0, 12)
    .map(({ name, count, path }) => `\n- ${name} (${count} times)\n    ${path}`)
    .join('') + (problems.length > 12 ? `\n  and ${problems.length - 12} more` : '');
const clean = (result, label) =>
  assert.equal(result.problems.length, 0, `${label}:${list(result.problems)}`);

// ---- the search itself ----

const bodies = new Map(); // one example of each shape the function sent, by kind
const keep = (kind, body) => {
  const shape = `${kind} ${JSON.stringify(body)?.replace(/\d+/g, '0')}`;
  if (bodies.size < 5_000 && !bodies.has(shape)) bodies.set(shape, { kind, body });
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
    const world = again ? { late: 'after' } : start === 'queue' ? {} : foreign(start);
    const first = firstState(decide, bounds, again ? claimedAgain(decide) : {}, world);
    const result = search(decide, {
      from: [first],
      bounds: { ...bounds, max: MAX_STATES },
      shapes: keep,
      oldAnswers: FULL ? 1 : 8,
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
        (kind === 'report_deleted' && w.box && !w.stray) ||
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
    ROWS.filter((row) => !reached.get(row) && row !== '17'), // 17 is for facts nobody foresaw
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
  const schemas = new Function('z', ts.transpile(code))(z);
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

const WORKING = ['launch: done'];
const PARKED = [...WORKING, 'the worker parks', 'report_parked: done'];
const DIRTY = [...PARKED, 'finish: stopped, not clean'];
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
const NO_SUCCESS = ['failed', 'interrupted'];
const RELAUNCH = ['finish: stopped, not clean', 'launch: done'];
const AGAIN = ['WAKE', 'launch: done', 'the worker parks', 'finish: stopped, not clean'];
const BLIND = 'list: misses the box from now on';
/** A worker's box under a given-up name is kept; wrong listings hide it, and it is woken. */
const HIDDEN = [
  ...[...DIRTY, 'tell: done', BLIND, 'report_deleted: done', 'WAKE'],
  'the listing is right again',
];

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
    { then: endsAs(NO_SUCCESS, OWNER_STOP) },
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
      ...['launch: unclear, it happened', 'finish: not reached, but it happened'],
      ...['finish: not reached', '@finish', 'RESTART after 0 min', 'finish: stopped, not clean'],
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
    { then: endsAs(NO_SUCCESS, CANCELED) },
  ],
  // found while the design went from v6.7 to v6.11
  [
    'v6.9: a cancel replaces the end after a refused create',
    ['list: absent', 'create: refused, no capacity', 'the ticket is canceled', '@end_dispatch'],
    { then: endsAs(NO_SUCCESS, CANCELED) },
  ],
  [
    'v6.9: an owner stop replaces the end after a refused create',
    ['list: absent', 'create: refused, no capacity', 'the owner stops it', '@end_dispatch'],
    { then: endsAs(NO_SUCCESS, OWNER_STOP) },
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
  [
    'an end without an answer is never replaced by a requeue',
    [
      ...['create: refused, no capacity, but a box was made', 'list: present'],
      ...['end_dispatch: answer lost, it happened', 'the owner removes the kept box'],
      'report_deleted: done',
    ],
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

for (const [name, script, { world, given, more = 0, then } = {}] of CASES)
  test(name, () => {
    const decide = box();
    const identity = given ? claimedAgain(decide) : {};
    const walked = play(decide, script, { world, identity, shapes: keep });
    assert.deepEqual(walked.found, [], walked.trace.join(' > '));
    then?.({ ...walked, decide });
    const { state } = walked;
    state.w = { ...state.w, trouble: more, parks: 0, wakes: 1, cancels: 0 };
    clean(search(decide, { from: [state] }), walked.trace.join(' > '));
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
  return made;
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
    for (const reason of ['', '   ', 'x'.repeat(5_000)])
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
        for (const { kind, body } of sent) fits(kind, body);
      }
  },
  'review 7: each tell states its fact': (decide) => {
    const parked = [...PARKED, 'finish: stopped and clean'];
    const FACTS = {
      kept: [/kept|keep/i, [...DIRTY, '@tell']],
      lost: [/lost|gone|vanish/i, [...DIRTY, 'tell: done', 'the box vanishes', '@tell']],
      'not deleted': [/delet/i, [...parked, 'delete: fails from now on', '@tell']],
      'not readable': [/read|list/i, ['list: unreadable from now on', '@tell']],
    };
    const texts = Object.entries(FACTS).map(([fact, [words, script]]) => {
      const { reason } = play(decide, script).state.step.body;
      assert.match(reason, words, `the fact "${fact}" is told as "${reason}"`);
      return reason;
    });
    assert.equal(new Set(texts).size, texts.length, `two facts have one text: ${texts}`);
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

const QUIET = { trouble: 0, parks: 0, wakes: 0, cancels: 0 };
const ONE = { ...QUIET, trouble: 1 };
const LIFE = { ...QUIET, parks: 1, wakes: 1 };
const BREAKS = [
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
    row: '2',
    name: 'a box that contradicts the record is deleted (round 5, 9)',
    wrong: instead(atRow('2'), (action) => ({ kind: 'delete', key: action.key, body: null })),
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
    row: '15',
    name: 'a park without a run waits for ever (design 1, 8)',
    wrong: misread('finish', ({ run }) => (run === 'none' ? { run: 'parked' } : {})),
    script: ['launch: unclear, it did not happen', 'the owner stops it'],
    bounds: QUIET,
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
  const missed = [];
  for (const { row, name, wrong, bounds, script = [], world } of BREAKS) {
    const broken = wrap(decide, wrong);
    let caught;
    try {
      const { state, found, trace } = play(broken, script, { world });
      const { trouble, parks, wakes, cancels } = bounds;
      state.w = { ...state.w, trouble, parks, wakes, cancels };
      const result = search(broken, { from: [state], bounds: { max: 30_000 }, stopAtFirst: true });
      const all = [
        ...found.map((one) => ({ name: one, path: trace.join(' > ') })),
        ...result.problems,
      ];
      caught = all.find((one) => !/^decideBox failed|^more than/.test(one.name));
    } catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error;
      caught = { name: error.message.split('\n')[0] }; // the walk itself could not go on
    }
    if (caught) t.diagnostic(`row ${row}, ${name}: ${caught.name}`);
    else missed.push(`row ${row}: ${name}`);
  }
  assert.deepEqual(missed, [], 'breaks that the search does not notice');
  // An unknown value reaches row 2; nothing that anybody foresaw reaches row 17.
  const remove = instead(atRow('2'), ({ key }) => ({ kind: 'delete', key, body: null }));
  assert.notDeepEqual(unknownValues(wrap(decide, remove)), [], 'row 2 deletes');
  const broken = new Set(['17', ...BREAKS.map(({ row }) => row)]);
  assert.deepEqual(
    ROWS.filter((row) => !broken.has(row)),
    [],
    'rows without a break',
  );
});
