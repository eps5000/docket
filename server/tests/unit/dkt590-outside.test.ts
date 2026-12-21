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
  return { upload, outside, combined };
}

it('stores only anonymous counts and keeps the largest snapshot across retries and lost state', ({
  onTestFinished,
}) => {
  const { upload, outside } = setup(onTestFinished);
  for (const n of [1, 3, 3, 1]) upload([], [total(first, n)]);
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
