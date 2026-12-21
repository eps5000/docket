import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { open, opendir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { startDomain } from '../us1-helpers.js';

const source = await import(
  /* @vite-ignore */ new URL('../../../tools/docket-sync/sources/usage.mjs', import.meta.url).href
);
const at = '2026-11-06T10:45:00.000Z';
const reset = '2026-11-10T10:00:00.000Z';
const weekly = {
  client: 'codex',
  account: 'account 1',
  window_minutes: 10080,
  percent_used: 92,
  source: 'session_log',
  read_at: at,
  resets_at: reset,
} as const;
it('reads numeric windows even without a placed turn, without extra IO or private output', async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'limits-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const roots = { codex: join(dir, 'codex'), claude: join(dir, 'claude') };
  for (const root of Object.values(roots)) mkdirSync(root);
  const valid = { window_minutes: 10080, used_percent: 92, resets_at: Date.parse(reset) / 1000 };
  const lines = [
    { primary: { ...valid, window_minutes: 300, used_percent: 0 }, secondary: valid },
    ...[
      {},
      { ...valid, used_percent: 101 },
      { ...valid, resets_at: 1e20 },
      { ...valid, window_minutes: '300' },
      { ...valid, used_percent: null },
    ].map((primary) => ({ primary })),
  ];
  const data = lines
    .map(
      (rate_limits) =>
        JSON.stringify({
          type: 'event_msg',
          timestamp: at,
          payload: { type: 'token_count', info: null, rate_limits, private: 'fixture-secret' },
        }) + '\n',
    )
    .join('');
  writeFileSync(join(roots.codex, 'example.jsonl'), data);
  const logs: unknown[] = [];
  async function pass(extras: boolean) {
    let files = 0,
      bytes = 0;
    const result = await source.collect(
      {
        settings: {
          enabled: true,
          workspaces: ['C:/fixture/work'],
          ...(extras ? { session_check: null } : {}),
        },
        signal: new AbortController().signal,
        log: (...args: unknown[]) => logs.push(args),
      },
      {
        roots,
        now: Date.parse(at),
        io: {
          stat,
          opendir,
          open: async (path: string) => {
            files++;
            const f = await open(path, 'r');
            return {
              stat: () => f.stat(),
              close: () => f.close(),
              read: async (b: Buffer, o: number, l: number, p: number) => {
                const r = await f.read(b, o, l, p);
                bytes += r.bytesRead;
                return r;
              },
            };
          },
        },
      },
    );
    return { result, counts: { files, bytes } };
  }
  const baseline = await pass(false);
  const { result, counts } = await pass(true);
  expect(counts).toEqual({ files: 1, bytes: Buffer.byteLength(data) });
  expect(counts).toEqual(baseline.counts);
  expect(JSON.stringify([result, logs])).not.toContain('fixture-secret');
  expect(result.plan_limits).toEqual([{ ...weekly, window_minutes: 300, percent_used: 0 }, weekly]);
});
it('keeps separate weekly clocks, deduplicates jitter and retries, and starts a new cycle after reset', async ({
  onTestFinished,
}) => {
  const d = startDomain();
  onTestFinished(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const upload = (
    rows: Array<
      Omit<typeof weekly, 'read_at' | 'resets_at' | 'percent_used'> & {
        read_at: string;
        resets_at: string | null;
        percent_used: number;
      }
    >,
  ) =>
    d.services.usage.ingest(d.read(), {
      records: [],
      run: { ok: true, interval_ms: 300000 },
      plan_limits: rows,
    });
  const later = {
    ...weekly,
    read_at: '2026-11-06T10:50:00.000Z',
    resets_at: '2026-11-10T10:30:00.000Z',
    percent_used: 94,
  };
  const second = { ...weekly, resets_at: '2026-11-11T10:00:00.000Z', percent_used: 17 };
  upload([weekly, later, second, { ...weekly, resets_at: null }]);
  upload([second, weekly]);
  expect(
    d.rows(
      'SELECT account_number,percentage_used,quarter_start FROM usage_limit_readings ORDER BY account_number',
    ),
  ).toEqual([
    { account_number: 1, percentage_used: 94, quarter_start: at },
    { account_number: 2, percentage_used: 17, quarter_start: at },
  ]);
  const get = async () => {
    const r = await d.server.request('/api/usage/limits');
    expect(r.status).toBe(200);
    return r.json();
  };
  expect(await get()).toMatchObject({
    limits: [
      later,
      { ...second, account: 'account 2' },
      { client: 'claude-code', percent_used: null },
    ],
  });
  const next = {
    ...weekly,
    read_at: '2026-11-10T10:31:00.000Z',
    resets_at: '2026-11-17T10:30:00.000Z',
    percent_used: 1,
  };
  d.clock.current = new Date(next.read_at);
  upload([next]);
  expect(d.rows('SELECT * FROM usage_limit_readings')).toHaveLength(3);
  expect(await get()).toMatchObject({
    limits: [
      next,
      { ...second, account: 'account 2' },
      { client: 'claude-code', percent_used: null },
    ],
  });
});
it('reports both missing providers explicitly without a reading', async ({ onTestFinished }) => {
  const d = startDomain();
  onTestFinished(() => d.cleanup());
  const response = await d.server.request('/api/usage/limits');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    limits: [
      { client: 'codex', percent_used: null },
      { client: 'claude-code', percent_used: null },
    ],
  });
});

it('keeps a delayed pre-reset tail when a new cycle arrived first in the same quarter', async ({
  onTestFinished,
}) => {
  const d = startDomain();
  onTestFinished(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const send = (time: string, percent_used: number, resets_at = '2026-11-06T10:05:00.000Z') =>
    d.services.usage.ingest(d.read(), {
      records: [],
      run: { ok: true, interval_ms: 300000 },
      plan_limits: [
        { ...weekly, read_at: '2026-11-06T' + time + ':00.000Z', percent_used, resets_at },
      ],
    });
  send('09:55', 90);
  send('10:06', 1, '2026-11-13T10:05:00.000Z');
  send('10:04', 99);
  send('10:04', 99);
  expect(d.rows('SELECT percentage_used FROM usage_limit_readings ORDER BY read_at')).toEqual([
    { percentage_used: 90 },
    { percentage_used: 99 },
    { percentage_used: 1 },
  ]);
  const result = await d.server.request('/api/usage/limits');
  expect(await result.json()).toMatchObject({
    limits: [{ percent_used: 1 }, { client: 'claude-code', percent_used: null }],
  });
});

it('rejects malformed dates and future readings at the reader', async () => {
  const { collectLimits } = await import(
    /* @vite-ignore */ new URL(
      '../../../tools/docket-sync/sources/usage-limits.mjs',
      import.meta.url,
    ).href
  );
  const collector = collectLimits(Date.parse(at));
  for (const timestamp of ['0', '2026-02-30T10:00:00.000Z', '2099-01-01T00:00:00.000Z']) {
    collector.observe({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: {
            window_minutes: 10080,
            used_percent: 50,
            resets_at: Date.parse('2099-01-02T00:00:00.000Z') / 1000,
          },
        },
      },
    });
  }
  expect(collector.readings()).toEqual([]);
});
it('does not let a future reading hide a current reading', async ({ onTestFinished }) => {
  const d = startDomain();
  onTestFinished(() => d.cleanup());
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  d.services.usage.ingest(d.read(), {
    records: [],
    run: { ok: true, interval_ms: 300000 },
    plan_limits: [
      weekly,
      { ...weekly, read_at: '2026-11-06T11:04:00.000Z', percent_used: 100 },
      { ...weekly, read_at: '2099-01-01T00:00:00.000Z', resets_at: '2099-01-02T00:00:00.000Z' },
    ],
  });
  const result = await d.server.request('/api/usage/limits');
  expect(await result.json()).toMatchObject({
    limits: [weekly, { client: 'claude-code', percent_used: null }],
  });
});

const serverTime = '2026-11-06T11:00:00.000Z';
function clockFixture() {
  const d = startDomain({ now: new Date(serverTime) });
  d.write(OWNER_ACTOR, (w, s) => s.usage.setSettings(w, { enabled: true }));
  const upload = (read_at: string, percent_used: number) =>
    d.services.usage.ingest(d.read(), {
      records: [],
      run: { ok: true, interval_ms: 300000 },
      plan_limits: [{ ...weekly, read_at, percent_used }],
    });
  const history = () =>
    d.rows('SELECT read_at, percentage_used, reset_at FROM usage_limit_readings ORDER BY read_at');
  const current = async () => (await d.server.request('/api/usage/limits')).json();
  return { upload, history, current, cleanup: () => d.cleanup() };
}

it('keeps the original 30% in storage and on the owner route after a same-quarter 11:01 upload at 11:00', async ({
  onTestFinished,
}) => {
  const f = clockFixture();
  onTestFinished(f.cleanup);
  f.upload(serverTime, 30);
  f.upload('2026-11-06T11:01:00.000Z', 100);
  expect(f.history()).toEqual([{ read_at: serverTime, percentage_used: 30, reset_at: reset }]);
  expect(await f.current()).toMatchObject({
    limits: [
      { ...weekly, read_at: serverTime, percent_used: 30 },
      { client: 'claude-code', percent_used: null },
    ],
  });
});
it('accepts exactly three minutes of skew, persists server time and preserves the future reset', async ({
  onTestFinished,
}) => {
  const f = clockFixture();
  onTestFinished(f.cleanup);
  f.upload('2026-11-06T11:03:00.000Z', 41);
  expect(f.history()).toEqual([{ read_at: serverTime, percentage_used: 41, reset_at: reset }]);
  expect(await f.current()).toMatchObject({
    limits: [
      { ...weekly, read_at: serverTime, percent_used: 41 },
      { client: 'claude-code', percent_used: null },
    ],
  });
});
it('drops three minutes plus one millisecond before storage and continues the pass', ({
  onTestFinished,
}) => {
  const f = clockFixture();
  onTestFinished(f.cleanup);
  f.upload('2026-11-06T11:03:00.001Z', 100);
  expect(f.history()).toEqual([]);
  f.upload(serverTime, 19);
  f.upload('2026-11-06T11:03:00.001Z', 100);
  expect(f.history()).toEqual([{ read_at: serverTime, percentage_used: 19, reset_at: reset }]);
});
