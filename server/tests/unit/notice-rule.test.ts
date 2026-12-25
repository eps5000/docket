import { describe, expect, it } from 'vitest';
import { measure, compare, type Quarter, type Sample } from '../../src/domain/notices/rule.js';
import { advance, type State } from '../../src/domain/notices/lifecycle.js';

const q = 900000;
const now = Date.parse('2026-12-13T02:00Z');
const slot = { session_id: 'one', responses: 1, confident_tokens: 10, ambiguous_tokens: 0 };
const data = new Map<number, Quarter>();
for (let i = 1; i <= 212; i++) {
  data.set(now - i * q, {
    slots: [slot],
    limits: new Map([['weekly', { percent: 100 - i / 4, reset: now + q }]]),
  });
}
const read = (at: number) => measure(data, at);
const sample = (tokens: number, ids: string[] = []): Extract<Sample, { status: 'ready' }> => ({
  status: 'ready',
  tokens,
  typical: 100,
  busy: 100,
  p99: 100,
  sessions: ids,
  limits: new Map(),
  workingHours: 48,
});
describe('closed quarters', () => {
  it('needs 48 hourly active samples, compares strictly and sums projects by session', () => {
    const history = new Map(data);
    history.delete(now - 212 * q);
    expect(compare((at) => measure(history, at), now)).toMatchObject({
      status: 'learning',
      workingHours: 47,
    });
    expect(compare(read, now)).toMatchObject({
      status: 'ready',
      tokens: 120,
      busy: 120,
      p99: 120,
      sessions: [],
    });
    history.set(now - 212 * q, data.get(now - 212 * q)!);
    for (const extra of [60, 61]) {
      history.set(now - q, {
        slots: [
          slot,
          { ...slot, confident_tokens: extra },
          { ...slot, session_id: 'two', confident_tokens: 181 },
        ],
        limits: new Map(),
      });
      expect(compare((at) => measure(history, at), now)).toMatchObject({
        sessions: extra === 60 ? ['two'] : ['one', 'two'],
      });
    }
  });
  it('distinguishes explicit idle from absent or ambiguous quarters', () => {
    expect(compare(read, now).status).toBe('ready');
    for (const value of [
      undefined,
      { slots: [slot, { ...slot, ambiguous_tokens: 1 }], limits: new Map() },
    ]) {
      const history = new Map(data);
      if (value) history.set(now - q, value);
      else history.delete(now - q);
      expect(compare((at) => measure(history, at), now).status).toBe('unavailable');
    }
  });
  it('compares three-hour percentage point rises independently and rejects resets and gaps', () => {
    const history = new Map(data);
    const check = () => compare((at) => measure(history, at), now);
    history.set(now - q, {
      slots: [slot],
      limits: new Map([['weekly', { percent: 100, reset: now + q }]]),
    });
    // 3.25 points, below the threshold.
    expect(check()).toMatchObject({ limits: new Map([['weekly', { rise: 3.25, busy: 3 }]]) });
    for (let i = 1; i <= 12; i++)
      history.set(now - i * q, {
        slots: [slot],
        limits: new Map([['weekly', { percent: 100 - i / 4, reset: now + 2 * q }]]),
      });
    expect(check()).toMatchObject({ limits: new Map([['weekly', null]]) });
    history.delete(now - 5 * q);
    expect(check().status).toBe('unavailable');
  });
});
describe('one usage notice', () => {
  const run = (steps: Sample[], state: State = {}, start = now, asOf?: number) =>
    advance(
      state,
      steps.map((sample, i) => ({ at: start + i * q, sample })),
      asOf ?? start + (steps.length - 1) * q,
    );
  const quiet = sample(100);
  const high = sample(151);
  it('counts only consecutive normal quarters, joins from last abnormal through 12h', () => {
    const first = run([
      high,
      ...Array<Sample>(11).fill(quiet),
      { status: 'unavailable' },
      ...Array<Sample>(11).fill(quiet),
    ]);
    expect(first.latest?.closed).toBeNull();
    const closed = run([quiet], first, now + 24 * q);
    expect(closed.latest?.closed).toBe(now + 24 * q);
    expect(run([high], closed, now + 48 * q).latest?.opened).toBe(now);
    expect(run([high], closed, now + 49 * q).latest?.opened).toBe(now + 49 * q);
  });
  it('asks on actual growth, caps by Chicago day and retains all findings', () => {
    const state = run([sample(200), sample(299), sample(300), sample(400, ['a', 'b'])]);
    expect(state.latest?.asks).toEqual([now, now + 2 * q]);
    expect(state.latest?.sessions).toEqual(['a', 'b']);
    const next = run([sample(400, ['a', 'b', 'c'])], state, now + 16 * q);
    expect(next.latest?.asks).toEqual([now, now + 2 * q, now + 16 * q]);
    expect(run([sample(400, ['c'])], next, now + 16 * q)).toEqual(next);
  });
  it('opens and joins on a readable fast limit, only asks again on changed verdict', () => {
    const limit = { ...quiet, limits: new Map([['weekly', { rise: 13, busy: 8 }]]) };
    expect(run([limit]).latest?.limits).toEqual(['weekly']);
    const state = run([high, limit, { ...limit, unexpected: true }]);
    expect(state.latest).toMatchObject({ limits: ['weekly'], asks: [now, now + 2 * q] });
  });
  it('keeps late closed spells in history without spending asks', () => {
    const state = run([high, ...Array<Sample>(12).fill(quiet)], {}, now, now + 25 * q);
    expect(state.latest).toMatchObject({ foundLater: true, asks: [], closed: now + 12 * q });
  });
});

describe('coverage and cadence boundaries', () => {
  it('cannot judge ambiguous responses even when their token sum is zero', () => {
    const history = new Map(data);
    const unresolved = { ...slot, ambiguous_responses: 1 };
    history.set(now - q, { slots: [unresolved], limits: new Map() });
    expect(compare((at) => measure(history, at), now)).toEqual({ status: 'unavailable' });
  });
  it('keeps a fast limit open through unreadable intervals', () => {
    const spike = { ...sample(100), limits: new Map([['weekly', { rise: 13, busy: 8 }]]) };
    const state = advance(
      {},
      [
        { at: now, sample: spike },
        ...Array.from({ length: 12 }, (_, i) => ({ at: now + (i + 1) * q, sample: sample(80) })),
      ],
      now + 12 * q,
    );
    expect(state.latest?.closed).toBeNull();
  });
  it('uses Chicago midnight in daylight time', () => {
    const start = Date.parse('2026-07-02T04:15Z');
    const state = advance(
      {},
      [200, 300, 450, 675].map((tokens, i) => ({ at: start + i * q, sample: sample(tokens) })),
      start + 3 * q,
    );
    expect(state.latest?.asks).toEqual([start, start + q, start + 3 * q]);
  });
  it('never lets an old closed episode spend asks when catch-up joins a fresh spike', () => {
    const end = now + 40 * q;
    const state = advance(
      {},
      [
        { at: now, sample: sample(151, ['old']) },
        ...Array.from({ length: 12 }, (_, i) => ({ at: now + (i + 1) * q, sample: sample(80) })),
        { at: end, sample: sample(300, ['new']) },
      ],
      end,
    );
    expect(state.latest?.asks).toEqual([end]);
    expect(state.latest?.sessions).toEqual(['old', 'new']);
  });
});

describe('round one replay invariants', () => {
  const t = 1797098400000;
  const step = (i: number, tokens: number, sessions: string[] = []) => ({
    at: t + i * q,
    sample: { ...sample(tokens, sessions), typical: 90, p99: 20 },
  });
  it('retains the first high quarter when a quiet quarter arrives first', () => {
    const high = step(0, 151);
    const quiet = step(1, 10);
    const forward = advance({}, [high, quiet], t + q);
    expect(forward.latest?.asks).toEqual([t]);
    expect(advance({}, [quiet, high], t + q)).toEqual(forward);
  });
  it('produces the same state for every permutation, including stale and future input', () => {
    const initial = advance({}, [step(-1, 10)], t - q);
    const steps = [step(-1, 10), step(0, 151), step(1, 40, ['one']), step(2, 10), step(3, 200)];
    const expected = advance(initial, steps, t + 2 * q);
    function visit(prefix: typeof steps, left: typeof steps) {
      if (!left.length)
        expect(advance(initial, Object.freeze(prefix), t + 2 * q)).toEqual(expected);
      left.forEach((s, i) =>
        visit(
          [...prefix, s],
          left.filter((_, j) => j !== i),
        ),
      );
    }
    visit([], steps);
  });
  it('does not open or ask again for more tickets at flat usage', () => {
    const moreTickets = (i: number, n: number) => ({
      ...step(i, n),
      sample: { ...step(i, n).sample, tickets: 1 + i * 10 },
    });
    for (const n of [40, 151]) {
      const result = advance({}, [moreTickets(0, n), moreTickets(1, n)], t + q);
      expect(result.latest?.asks ?? []).toEqual(n === 40 ? [] : [t]);
    }
  });
  it('asks once for the same quiet-window standout as it grows from 40 to 60', () => {
    const result = advance({}, [step(0, 40, ['one']), step(1, 60, ['one'])], t + q);
    expect(result.latest?.asks).toEqual([t]);
  });
  it('asks on a distinct quiet-window standout even without aggregate growth', () => {
    for (const n of [40, 60]) {
      const result = advance({}, [step(0, 40, ['one']), step(1, n, ['two'])], t + q);
      expect(result.latest?.asks).toEqual([t, t + q]);
    }
  });
  it('keeps the actual last ask for independent high-window growth', () => {
    const result = advance(
      {},
      [step(0, 40, ['one']), step(1, 60, ['one']), step(2, 151, ['one'])],
      t + 2 * q,
    );
    expect(result.latest?.asks).toEqual([t, t + 2 * q]);
  });
});

it('treats conflicting results for one boundary as unavailable in either order', () => {
  const high = { at: now, sample: sample(200) };
  const quiet = { at: now, sample: sample(1) };
  const unknown = advance({}, [{ at: now, sample: { status: 'unavailable' } }], now);
  expect(advance({}, [high, quiet], now)).toEqual(unknown);
  expect(advance({}, [quiet, high], now)).toEqual(unknown);
  expect(advance({}, [high, structuredClone(high)], now)).toEqual(advance({}, [high], now));
});

it('serializes equivalent limit maps identically across insertion and delivery orders', () => {
  const t = 1797098400000;
  const reading = (keys: string[], at = t) => ({
    at,
    sample: {
      ...sample(40),
      typical: 90,
      p99: 20,
      limits: new Map(keys.map((key) => [key, { rise: 20, busy: 10 }])),
    },
  });
  const a = reading(['a', 'b']);
  const b = reading(['b', 'a']);
  const expected = advance({}, [a, b], t);
  expect(JSON.stringify(advance({}, [b, a], t))).toBe(JSON.stringify(expected));
  expect(expected.latest?.limits).toEqual(['a', 'b']);
  for (const steps of [[a], [b], [a, b], [b, a]]) {
    expect(JSON.stringify(advance({}, steps, t))).toBe(JSON.stringify(expected));
    const grown = advance({}, [...steps, reading(['c', 'a', '0'], t + q)], t + q);
    expect(grown.latest?.limits).toEqual(['0', 'a', 'b', 'c']);
    expect(grown.latest?.asks).toEqual([t]);
  }
});
