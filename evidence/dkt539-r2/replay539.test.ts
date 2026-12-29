import { checks } from '../../src/domain/notices/index.js';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { measure, compare, type Window, type Quarter } from '../../src/domain/notices/rule.js';
import { advance, type State } from '../../src/domain/notices/lifecycle.js';

const q = 900000;
const journey = Date.parse('2026-12-12T06:00Z');
function series(file: string) {
  const rows = new Map<number, Quarter['slots'][number][]>();
  const csv = gunzipSync(
    readFileSync(
      new URL(
        file === 'notice-subject'
          ? '../fixtures/notice-replay/notice-subject.csv.gz'
          : '../fixtures/usage-replay/turns.csv.gz',
        import.meta.url,
      ),
    ),
  )
    .toString()
    .trim();
  for (const line of csv.split('\n')) {
    const [time, id, third, ...rest] = line.split(',');
    const at = Math.floor(Number(time) / q) * q;
    const slots = rows.get(at) ?? [];
    slots.push({
      session_id: id!,
      responses: file !== 'notice-subject' ? 1 : Number(third),
      confident_tokens: rest.slice(0, 4).reduce((a, b) => a + Number(b), 0),
      ambiguous_tokens: 0,
    });
    rows.set(at, slots);
  }
  if (file === 'union') {
    const known = new Set([...rows.values()].flat().map((s) => s.session_id));
    const groups = readFileSync(
      new URL('../fixtures/usage-replay/coordinator-logs.csv', import.meta.url),
      'utf8',
    )
      .trim()
      .split('\n');
    expect(groups).toHaveLength(513);
    for (const group of groups) {
      const [time, id, , workspace, count, ...counts] = group.split(',');
      expect([568, 830, 831]).toContain(Number(workspace));
      expect(known.has(id!)).toBe(false);
      const at = Date.parse(time!);
      const slots = rows.get(at) ?? [];
      slots.push({
        session_id: id!,
        responses: Number(count),
        confident_tokens: counts.slice(0, 4).reduce((a, b) => a + Number(b), 0),
        ambiguous_tokens: 0,
      });
      rows.set(at, slots);
    }
  }
  const data = new Map<number, Quarter>();
  const start = Math.min(...rows.keys()),
    end = Math.max(...rows.keys()) + q;
  // Within the exported interval an empty bucket means no recorded responses.
  for (let at = start; at < end; at += q)
    data.set(at, { slots: rows.get(at) ?? [], limits: new Map() });
  const windows = new Map<number, Window | null>();
  for (let at = start + 12 * q; at <= end; at += q) windows.set(at, measure(data, at));
  return { windows, data, start, end };
}
it('replays DB population independently of the provider subject in America/Chicago', () => {
  const db = series('turns');
  const subject = series('notice-subject');

  const replay = (source: ReturnType<typeof series>, start: number, baseline = db) => {
    let state: State = {};
    for (let at = start; at <= source.end; at += q) {
      const sample = compare(
        (t) => (t === at ? (source.windows.get(t) ?? null) : (baseline.windows.get(t) ?? null)),
        at,
      );
      state = advance(state, [{ at, sample }], at);
      if ([Date.parse("2026-12-13T02:00Z"), Date.parse("2026-12-13T07:00Z"), Date.parse("2026-12-13T11:00Z")].includes(at)) console.log(new Date(at),state.history?.length,state.latest?.opened,state.latest?.asks,state.latest?.sessions?.includes("s0806"),sample?.tokens);
    }
    const notices = [...(state.history ?? []), ...(state.latest ? [state.latest] : [])];
    const asks = notices.flatMap((n) => n.asks);
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago' });
    for (const day of new Set(asks.map((t) => fmt.format(t))))
      expect(asks.filter((t) => fmt.format(t) === day).length).toBeLessThanOrEqual(2);
    console.log("counts",notices.length,asks.map(t=>new Date(t).toISOString()),"end",new Date(source.end));
    return { notices, asks };
  };
  const global = replay(db, Date.parse('2026-11-29T06:00Z'));
  expect(global.notices).toHaveLength(5);
  expect(global.asks).toHaveLength(7);
  const provider = replay(subject, journey);
  expect(provider.notices).toHaveLength(2);
  expect(provider.asks).toHaveLength(3);
  expect(provider.notices[1]?.asks).toEqual([
    Date.parse('2026-12-13T01:15Z'),
    Date.parse('2026-12-13T07:00Z'),
  ]);
  expect(provider.notices[1]?.sessions).toContain('s0806');
  const union = series('union');
  const resultUnion = replay(union, Date.parse('2026-11-29T06:00Z'), union);
  expect(resultUnion.notices.at(-1)?.asks).toEqual([
    Date.parse('2026-12-13T01:45Z'),
    Date.parse('2026-12-13T07:00Z'),
  ]);
  expect(resultUnion.notices.at(-1)?.sessions).toContain('s0806');
  // Owner accepted the measured counts in q_01MABQN7F577CFW34TT4WVJPJS (5 notices, 8 asks, max 2/day).
  expect(resultUnion.notices.length).toBeLessThanOrEqual(5);
  expect(resultUnion.asks.length).toBeLessThanOrEqual(8);
});
it('evaluates a cold production-size history in under 250 ms', () => {
  const db = series('turns');
  const at = Date.parse('2026-12-13T02:00Z');
  const before = performance.now();
  const result = checks.usage.evaluate(db.data, at);
  const elapsed = performance.now() - before;
  expect(result).toMatchObject({ status: 'ready', busy: 501146086, tokens: 728867825 });
  expect(elapsed).toBeLessThan(250);
});
