import { readFileSync } from 'node:fs';
import * as evidence from '../../src/domain/usage-ingest/outside.js';
import { createHash } from 'node:crypto';
import type { UsageRecord, UsageSyncBody } from '@docket/shared';
import { expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { addProject, startDomain } from '../us1-helpers.js';

const session = 'fixture-anon-01';
const code = createHash('sha256').update(session).digest('hex');
const first = '2026-11-06T10:00:00.000Z';
const second = '2026-11-06T10:15:00.000Z';
const workspace = 'c:/fixture/work';
function total(quarter_start: string, responses: number) {
  return {
    client: 'claude-code' as const,
    session_code: code,
    quarter_start,
    responses,
    fresh_input: 3 * responses,
    cached_input: 7 * responses,
    cache_write: 2 * responses,
    output: 5 * responses,
  };
}
function placed(n: number, at = first): UsageRecord {
  return {
    client: 'claude-code',
    key: 'claude-code:msg_' + n,
    session_id: session,
    workspace,
    at,
    model: null,
    fresh_input: 3,
    cached_input: 7,
    cache_write: 2,
    cache_write_1h: 0,
    output: 5,
  };
}
// Fixture identity is known only to this oracle. When both observations
// describe the same response the anonymous amount overlaps its placed turn.
function conservation(d: ReturnType<typeof startDomain>, seen: number, overlap = false) {
  const placed = d.row<Record<string, number>>(`SELECT count(*) AS responses,
    coalesce(sum(fresh_input),0) AS fresh_input,coalesce(sum(cached_input),0) AS cached_input,
    coalesce(sum(cache_write),0) AS cache_write,coalesce(sum(output),0) AS output FROM usage_turns`);
  const rows = d.rows("SELECT value FROM settings WHERE key GLOB 'usage_ambiguous:*'") as {
    value: string;
  }[];
  const pending = rows[0] ? JSON.parse(rows[0].value) : undefined;
  if (pending)
    expect(pending).toMatchObject({
      multiplicity: 'unavailable',
      responses: 1,
      fresh_input: 3,
      cached_input: 7,
      cache_write: 2,
      output: 5,
    });
  const expected = total(first, seen);
  for (const k of ['responses', 'fresh_input', 'cached_input', 'cache_write', 'output'] as const) {
    const distinct = overlap && placed.responses ? 0 : (pending?.[k] ?? 0);
    expect(placed[k]! + distinct).toBe(expected[k]);
  }
}
function setup(cleanup: (fn: () => Promise<void>) => void) {
  const d = startDomain({ seed: false });
  cleanup(() => d.cleanup());
  addProject(d, 'OV');
  d.write(OWNER_ACTOR, (w, s) =>
    s.usage.setSettings(w, {
      enabled: true,
      coordinator_folders: [{ project: 'OV', path: workspace }],
    }),
  );
  const upload = (records: UsageRecord[], outside_totals?: UsageSyncBody['outside_totals']) =>
    d.services.usage.ingest(d.read(), {
      records,
      outside_totals,
      run: { ok: true, interval_ms: 300000 },
    });
  const outside = () => d.rows('SELECT * FROM usage_outside ORDER BY quarter_start');
  const combined = () =>
    d.rows(`SELECT sum(responses) AS responses, sum(fresh_input) AS fresh, sum(cached_input) AS cached, sum(cache_write) AS writes, sum(output) AS output FROM (
    SELECT responses, fresh_input,cached_input,cache_write,output FROM usage_outside UNION ALL
    SELECT 1, fresh_input,cached_input,cache_write,output FROM usage_turns)`);
  return { d, upload, outside, combined };
}

it('stores only anonymous counts and keeps the largest snapshot across retries and lost state', ({
  onTestFinished,
}) => {
  const { upload, outside } = setup(onTestFinished);
  for (const [n, seen] of [
    [1, 1],
    [3, 3],
    [3, 3],
    [1, 3],
  ] as const) {
    upload([], [total(first, n)]);
    expect(outside()).toMatchObject([
      {
        responses: seen,
        fresh_input: 3 * seen,
        cached_input: 7 * seen,
        cache_write: 2 * seen,
        output: 5 * seen,
      },
    ]);
  }
  expect(outside()).toMatchObject([
    {
      provider: 'claude-code',
      session_code: code,
      quarter_start: first,
      responses: 3,
      fresh_input: 9,
      cached_input: 21,
      cache_write: 6,
      output: 15,
    },
  ]);
  expect(JSON.stringify(outside())).not.toContain(session);
});

it('transfers only persisted increments, including a retry within a quarter and stale outside replay', ({
  onTestFinished,
}) => {
  const { upload, outside, combined } = setup(onTestFinished);
  const snapshots = [total(first, 2), total(second, 1)];
  upload([], snapshots);
  const check = () =>
    expect(combined()).toEqual([{ responses: 3, fresh: 9, cached: 21, writes: 6, output: 15 }]);
  check();
  expect(upload([{ ...placed(1), workspace: 'c:/fixture/ignored' }]).ignored).toBe(1);
  check();
  for (const record of [placed(1), placed(1), placed(3, second), placed(2)]) {
    expect(upload([record]).accepted).toBe(1);
    check();
    upload([], snapshots);
    check();
  }
  expect(outside()).toEqual([]);
});

// The first two uploads have identical observable facts in the two histories.
// V3 #3: a numeric union can raise the historical floor. Co-arrival alone
// never identifies an anonymous response or proves its multiplicity.
for (const order of ['outside first', 'placed first']) {
  it.for([1, 2])(
    'B2 ' + order + ', interrupted batches with %i distinct response(s)',
    (n, { onTestFinished }) => {
      const { d, combined } = setup(onTestFinished);
      const send = (records: UsageRecord[], snapshots?: UsageSyncBody['outside_totals']) =>
        d.services.usage.ingest(d.read(), {
          records,
          outside_totals: snapshots,
          run: snapshots
            ? { ok: true, interval_ms: 300000, coverage_complete: true }
            : { ok: false, partial: true, interval_ms: 300000 },
        });
      const anonymous = () => send([], [total(first, 1)]);
      const placement = () => send([placed(1)]);
      const pending = () =>
        d.rows(`SELECT key,json_extract(value,'$.output') AS output
        FROM settings WHERE key GLOB 'usage_ambiguous:*'`);
      const coverage = () =>
        d.row<{ state: string }>(`SELECT json_extract(value,'$.state') AS state
        FROM settings WHERE key='usage_helper_pass'`).state;
      function conserve(seen: number) {
        conservation(d, seen, n === 1);
      }
      const prefix = order === 'outside first' ? [anonymous, placement] : [placement, anonymous];
      for (const [index, post] of prefix.entries()) {
        for (let attempt = 0; attempt < 2; attempt++) {
          post();
          expect(combined()).toMatchObject([{ responses: 1, output: 5 }]);
          conserve(index === 0 ? 1 : n);
          if (index === 0) expect(pending()).toHaveLength(order === 'outside first' ? 1 : 0);
          else {
            expect(pending()).toEqual([
              { key: 'usage_ambiguous:claude-code:' + code + ':' + first, output: 5 },
            ]);
            expect(coverage()).toBe('partial');
          }
        }
      }
      // A separate successful run cannot certify a still-unresolved slot.
      send([], []);
      conserve(n);
      expect(coverage()).toBe('partial');
      for (let attempt = 0; attempt < 2; attempt++) {
        send([placed(1)], [total(first, n)]);
        conserve(n);
        expect(combined()).toMatchObject([{ responses: n, output: 5 * n }]);
        expect(pending()).toHaveLength(1);
        expect(coverage()).toBe('partial');
      }
      // Persisted proof must also survive stale deliveries in either order.
      for (const post of prefix.reverse()) {
        post();
        conserve(n);
        expect(combined()).toMatchObject([{ responses: n, output: 5 * n }]);
        expect(pending()).toHaveLength(1);
      }
    },
  );
}

it.for(['anonymous first', 'placed first'])(
  'B2 larger unpaired snapshot cannot prove membership, %s',
  (order, { onTestFinished }) => {
    const { d, combined } = setup(onTestFinished);
    const send = (records: UsageRecord[], outside_totals: UsageSyncBody['outside_totals']) =>
      d.services.usage.ingest(d.read(), {
        records,
        outside_totals,
        run: { ok: true, interval_ms: 300000, coverage_complete: true },
      });
    const anonymous = () => send([], [total(first, 2)]);
    const placement = () => send([placed(1)], []);
    const schedule = order === 'placed first' ? [placement, anonymous] : [anonymous, placement];
    for (const [i, post] of schedule.entries()) {
      post();
      const n = i === 0 && order === 'placed first' ? 1 : 2;
      expect(combined()).toEqual([
        { responses: n, fresh: 3 * n, cached: 7 * n, writes: 2 * n, output: 5 * n },
      ]);
    }
    conservation(d, 2);
    expect(combined()).toMatchObject([{ responses: 2, output: 10 }]);
    expect(
      d.rows(
        "SELECT json_extract(value,'$.output') AS n FROM settings WHERE key GLOB 'usage_ambiguous:*'",
      ),
    ).toEqual([{ n: 5 }]);
  },
);

it.for([false, true])('B2 only B pairs in B+C, A first = %s', (aFirst, { onTestFinished }) => {
  const { d, combined } = setup(onTestFinished);
  const send = (records: UsageRecord[], outside_totals: UsageSyncBody['outside_totals']) =>
    d.services.usage.ingest(d.read(), {
      records,
      outside_totals,
      run: { ok: true, interval_ms: 300000, coverage_complete: true },
    });
  const a = () => send([placed(1)], []);
  const b = () => send([placed(2), placed(2)], [total(first, 2)]);
  const check = () => {
    expect(combined()).toEqual([{ responses: 2, fresh: 6, cached: 14, writes: 4, output: 10 }]);
    const row = d.row<{ value: string }>(
      "SELECT value FROM settings WHERE key GLOB 'usage_ambiguous:*'",
    );
    expect(row).toBeDefined();
    expect(JSON.parse(row.value)).toMatchObject({
      multiplicity: 'unavailable',
      responses: 1,
      fresh_input: 3,
      cached_input: 7,
      cache_write: 2,
      output: 5,
    });
    expect(
      d.row<{ state: string }>(
        "SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'",
      ).state,
    ).toBe('partial');
  };
  const [one, two] = aFirst ? [a, b] : [b, a];
  for (const post of [one, one, two, two, b, a].entries()) {
    post[1]();
    conservation(d, post[0] >= 2 ? 3 : aFirst ? 1 : 2);
    if (post[0] >= 2) check();
    else expect(combined()).toMatchObject([{ output: aFirst ? 5 : 10 }]);
  }
  send([placed(1), placed(2)], [total(first, 3)]);
  conservation(d, 3);
  expect(combined()).toMatchObject([{ responses: 3, output: 15 }]);
  expect(d.rows("SELECT key FROM settings WHERE key GLOB 'usage_ambiguous:*'")).toHaveLength(1);
});

it('B2 a smaller prefix cannot credit unpaired A when only B accompanies a larger union', ({
  onTestFinished,
}) => {
  const { d } = setup(onTestFinished);
  const send = (records: UsageRecord[], n: number) =>
    d.services.usage.ingest(d.read(), {
      records,
      outside_totals: [total(first, n)],
      run: { ok: true, interval_ms: 300000, coverage_complete: true },
    });
  send([], 1);
  conservation(d, 1);
  send([placed(2)], 1);
  conservation(d, 2);
  // Use an independent unpaired key after evidence for the second.
  d.services.usage.ingest(d.read(), {
    records: [placed(1)],
    run: { ok: false, partial: true, interval_ms: 300000 },
  });
  conservation(d, 3);
  send([placed(2)], 3);
  conservation(d, 3);
  expect(
    d.rows(
      "SELECT json_extract(value,'$.output') AS n FROM settings WHERE key GLOB 'usage_ambiguous:*'",
    ),
  ).toEqual([{ n: 5 }]);
});

// V3 #4: the C envelope survives every permutation and retry, even when
// independent cold snapshots have identical numeric rows.
for (const order of ['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA']) {
  it('retains C for cold A+C, B+C and stale C: ' + order, ({ onTestFinished }) => {
    const { d, upload, combined } = setup(onTestFinished);
    const posts: Record<string, () => unknown> = {
      A: () => upload([placed(1)], [total(first, 2)]),
      B: () => upload([placed(2)], [total(first, 2)]),
      C: () => upload([], [total(first, 1)]),
    };
    const injected = new Set(['C']);
    for (const key of order + order) {
      injected.add(key);
      for (let retry = 0; retry < 2; retry++) {
        posts[key]!();
        const evidence = d.row<{ value: string }>(
          "SELECT value FROM settings WHERE key GLOB 'usage_ambiguous:*'",
        );
        expect(JSON.parse(evidence.value)).toMatchObject({ multiplicity: 'unavailable' });
        conservation(d, injected.size);
      }
    }
    const row = d.row<{ value: string }>(
      "SELECT value FROM settings WHERE key GLOB 'usage_ambiguous:*'",
    );
    expect(combined()).toMatchObject([{ output: 10 }]);
    expect(JSON.parse(row.value).output + 10).toBe(15);
  });
}

it('V3 #5 unproved empty success cannot supersede a failed reader attempt', ({
  onTestFinished,
}) => {
  const { d } = setup(onTestFinished);
  const post = (ok: boolean) =>
    d.services.usage.ingest(d.read(), {
      records: [],
      outside_totals: [],
      run: { ok, coverage_complete: ok, interval_ms: 300000 },
    });
  for (const ok of [true, false, true, true]) {
    post(ok);
    expect(
      d.row<{ state: string }>(
        "SELECT json_extract(value,'$.state') AS state FROM settings WHERE key='usage_helper_pass'",
      ).state,
    ).not.toBe('complete');
  }
});

it('V3 #6–7 old anonymous 10 cannot raise current placed 5, and a smaller observation survives', ({
  onTestFinished,
}) => {
  const { d, upload, combined } = setup(onTestFinished);
  const historical = [{ responses: 2, fresh: 6, cached: 14, writes: 4, output: 10 }];
  upload([], [total(first, 2)]);
  expect(combined()).toEqual(historical);
  upload([placed(1)]);
  expect(combined()).toEqual(historical);
  expect(d.rows('SELECT output FROM usage_turns')).toEqual([{ output: 5 }]);
  upload([], [total(first, 1)]);
  expect(combined()).toEqual(historical);
  expect(combined()).toMatchObject([{ output: 10 }]);
  const row = d.row<{ value: string }>(
    "SELECT value FROM settings WHERE key GLOB 'usage_ambiguous:*'",
  );
  expect(JSON.parse(row.value)).toMatchObject({
    current: { output: 5 },
    multiplicity: 'unavailable',
    output: 5,
  });
});

it('v3 scope supersession depends only on reader authority, never arrival order', () => {
  const resolved = evidence.resolvedScope;
  const s = {
    scope: 'inventory',
    generation: 'g',
    attempt: 1,
    outcome: 'resolved' as const,
    time: 1,
  };
  const f = { ...s, attempt: 2, outcome: 'unresolved' as const, time: 2 };
  const fresh = { ...s, attempt: 3, time: 3 };
  for (const other of [
    s,
    { ...fresh, generation: 'old' },
    { ...fresh, scope: 'other' },
    { ...fresh, attempt: null },
  ]) {
    for (const facts of [
      [s, f, other],
      [other, f, s],
      [f, s, other, s],
    ]) {
      expect(resolved(facts, 'inventory', 'g')).toBe(false);
      expect(resolved([fresh, ...facts], 'inventory', 'g')).toBe(true);
    }
  }
});

it('classifies all 142 sanitized conflicting source groups identically under retries and permutation', () => {
  const classify = evidence.classifySources;
  const lines = readFileSync(
    new URL('../fixtures/dkt590-source-differences.csv', import.meta.url),
    'utf8',
  )
    .trim()
    .split(/\r?\n/)
    .slice(1);
  expect(lines).toHaveLength(142);
  const keys = new Set();
  for (const line of lines) {
    const columns = line.split(',');
    expect(columns).toHaveLength(14);
    const key = columns.slice(0, 4).join(':');
    keys.add(key);
    const row = (i: number) => ({
      key,
      source: i === 4 ? 'db' : 'provider',
      counts: columns.slice(i, i + 5).map(Number),
    });
    const a = row(4),
      b = row(9);
    const result = classify([a, b]);
    expect(result).toEqual({ kind: 'ambiguous', sources: [a, b] });
    expect(classify([b, a, b])).toEqual(result);
    expect(classify([a, { ...b, counts: a.counts }]).kind).toBe('covered');
  }
  expect(keys.size).toBe(142);
});

it('v3.1 serializes the entire outside ledger and its projections identically for PQP and QPQ', ({
  onTestFinished,
}) => {
  function replay(order: string) {
    const { d, upload, combined } = setup(onTestFinished);
    let snapshot = false,
      correction = false;
    for (const step of order) {
      if (step === 'P') upload([placed(1)], [total(first, 2), total(second, 1)]);
      else upload([{ ...placed(1), output: 15 }], []);
      snapshot ||= step === 'P';
      correction ||= step === 'Q';
      const n = snapshot ? 3 : 1;
      expect(combined()).toEqual([
        {
          responses: n,
          fresh: 3 * n,
          cached: 7 * n,
          writes: 2 * n,
          output: (correction ? 15 : 10) + (snapshot ? 5 : 0),
        },
      ]);
      expect(d.rows('SELECT output FROM usage_turns')).toEqual([{ output: correction ? 15 : 5 }]);
    }
    return JSON.stringify([
      d.rows("SELECT * FROM settings WHERE key GLOB 'usage_*' ORDER BY key"),
      d.rows('SELECT * FROM usage_outside ORDER BY id'),
      d.rows('SELECT * FROM usage_turns ORDER BY key'),
    ]);
  }
  const expected = replay('PQP');
  for (const order of ['QPQ', 'PQ', 'QP', 'PPQQ', 'QQPP']) expect(replay(order)).toBe(expected);
});
