import { overviewNoticeWords } from '@docket/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { sessionCode } from '../../src/domain/usage-ingest/session.js';
import * as ids from '../../src/domain/ids.js';
import * as reason from '../../src/domain/notices/reason.js';
import { startDomain, type Domain, minutes } from '../us1-helpers.js';
import { listNotices, runNotices } from '../../src/domain/notices/service.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { rule } from '../../src/domain/notices/rule.js';

let d: Domain;
afterEach(async () => d.cleanup());
function fixture(reverse = false) {
  d = startDomain();
  const now = d.clock.now().getTime();
  const iso = (i: number) => new Date(now - i * rule.quarter).toISOString();
  const setting = d.sql.prepare(
    'INSERT OR REPLACE INTO settings(key,value,created_at,updated_at) VALUES(?,?,?,?)',
  );
  const set = (key: string, value: unknown) =>
    setting.run(key, JSON.stringify(value), iso(0), iso(0));
  set('usage_source', { enabled: true });
  set('usage_helper_seen_at', iso(0));
  set('usage_helper_pass', {
    state: 'complete',
    coverage_start_at: iso(224),
    at: iso(0),
    backlog_files: 0,
    provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines: 1 }],
  });
  const slot = d.sql.prepare(
    "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES(?,'RCP',?,?,'codex',10,100,?,?)",
  );
  const rows = Array.from({ length: 224 }, (_, i) => i + 1).flatMap((i) =>
    (i <= 12 ? ['alpha', 'beta'] : ['alpha']).map((name) => [
      name + i,
      name,
      iso(i),
      iso(i),
      iso(i),
    ]),
  );
  for (const row of reverse ? rows.reverse() : rows) slot.run(...row);
  return set;
}
const list = () => listNotices(d.read(OWNER_ACTOR), { scope: 'all', limit: 50 }).notices;
const expected = () => ({ unexpected: false, reason: 'more_work' }) as const;

it('projects exactly the evidence the runner assembled for the same stored rows', () => {
  fixture();
  const decide = vi.spyOn(reason, 'verdictFor');
  runNotices(d.read(), decide);
  const assembled = decide.mock.calls.at(-1)![0];
  expect(assembled.history.length).toBeGreaterThanOrEqual(rule.minHours);
  decide.mockClear();
  const [notice] = list();
  expect(notice?.numbers?.amount).toBe(2);
  expect(decide.mock.calls).toStrictEqual([[assembled]]);
  decide.mockClear();
  d.services.notices.read(d.read(OWNER_ACTOR), notice!.id);
  expect(decide.mock.calls).toStrictEqual([[assembled]]);
});

it.each([
  [0, 0],
  [1, 1],
  [1, 0],
  [0, 1],
] as const)('projects a session rise with %i current and %i typical tickets', (current, usual) => {
  fixture();
  const cutoff = new Date(d.clock.now().getTime() - rule.span).toISOString();
  d.sql
    .prepare('UPDATE usage_slots SET item_id=CASE WHEN quarter_start>=? THEN ? ELSE ? END')
    .run(cutoff, current ? 'RCP-17' : null, usual ? 'RCP-17' : null);
  runNotices(d.read(), reason.verdictFor);
  const notice = list()[0]!;
  expect(notice).toMatchObject({
    state: 'busy',
    reason: 'more_work',
    numbers: { tickets: current, usual_tickets: usual, amount: 2 },
  });
  const copy = overviewNoticeWords(notice, 'RCP');
  if (current > usual)
    expect(copy.detail).toContain('because 1 ticket is being worked on instead of about 0.');
  else
    expect(copy).toEqual({
      title: 'Usage rose.',
      detail: 'More sessions were working. That explains all of the rise.',
    });
});

// Roll back both completed write envelopes. Deterministic IDs preserve all
// fields, including cross-references, warnings and service-generated text.
function effects() {
  const r = d.read(d.agent('codex'));
  const s = d.services;
  const actor = r.actor;
  let serial = 0;
  const generator = vi
    .spyOn(ids, 'newId')
    .mockImplementation((prefix) => prefix + '_' + String(++serial).padStart(26, '0'));
  const write = d.server.runtime.write;
  const rollback = new Error('rollback');
  let bytes: string | undefined;
  try {
    d.sql.transaction(() => {
      const queue = s.workerMachines.workers(r, 'RCP');
      const digest = s.digest.get(r, { project: 'RCP' });
      const needs = s.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' });
      const claimArgs = { id: 'RCP-17', agent_label: 'worker' };
      const claim = write.run({ actor, operation: 'claim_lead', args: claimArgs }, (w) =>
        s.runs.claim(w, claimArgs),
      );
      const runId = claim.result.run_id;
      const startArgs = { id: 'RCP-17', agent_label: 'helper', parent_run_id: runId };
      const start = write.run({ actor, operation: 'start_run', args: startArgs }, (w) =>
        s.runs.startRun(w, startArgs),
      );
      const budget = s.taskBudget.observe(r, runId);
      const stops = write.run({ actor: d.read().actor, operation: 'budget', args: {} }, (w) =>
        s.taskBudget.stopFromUsage(w),
      );
      expect(start.result.run_id).toBeTruthy();
      expect(budget.run_id).toBe(runId);
      bytes = JSON.stringify({ queue, digest, needs, claim, start, budget, stops });
      throw rollback;
    })();
  } catch (e) {
    if (e !== rollback) throw e;
  } finally {
    generator.mockRestore();
  }
  if (!bytes) throw Error('Missing parity observation');
  return bytes;
}
it.each(['expected', 'unexpected', 'missing'] as const)('FR-034 isolates %s notices', (kind) => {
  const set = fixture();
  expect(list()).toEqual([]);
  const before = effects();
  if (kind === 'missing')
    set('usage_helper_seen_at', new Date(d.clock.now().getTime() - minutes(20)).toISOString());
  else
    runNotices(
      d.read(),
      kind === 'expected' ? expected : () => ({ unexpected: true, reason: 'more_steps' }),
    );
  expect(list().map((n) => n.kind)).toEqual([kind]);
  expect(effects()).toStrictEqual(before);
});
it('F5 leaves the first undecided boundary walkable with byte-identical eventual state', async () => {
  fixture();
  const now = d.clock.now().getTime();
  const persisted = () =>
    JSON.stringify({
      rows: d.rows('SELECT * FROM notices ORDER BY id'),
      progress: d.rows("SELECT * FROM settings WHERE key='usage_notice_progress'"),
    });
  const cursor = () =>
    JSON.parse(
      d.row<{ value: string }>("SELECT value FROM settings WHERE key='usage_notice_progress'")
        .value,
    ).through;
  runNotices(d.read(), () => reason.UNAVAILABLE);
  expect(list()).toEqual([]);
  expect(d.rows('SELECT * FROM notices')).toEqual([]);
  expect(cursor()).toBe(now - 6 * rule.quarter);
  const calls: number[] = [];
  runNotices(d.read(), (input) => {
    calls.push(input.at);
    return expected();
  });
  expect(calls).toEqual(Array.from({ length: 6 }, (_, i) => now - (5 - i) * rule.quarter));
  expect(list()[0]?.started_at).toBe(new Date(now - 5 * rule.quarter).toISOString());
  expect(cursor()).toBe(now);
  const replayed = persisted();
  await d.cleanup();
  fixture();
  runNotices(d.read(), expected);
  expect(persisted()).toBe(replayed);
});

const post = (path: string, body: unknown) =>
  d.server.request('/api/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const upload = (partial = false, usage_lines = 1) =>
  post('sync/usage', {
    records: [],
    run: {
      ok: true,
      partial,
      coverage_complete: !partial,
      interval_ms: 300000,
      backlog_files: 0,
      provider_scan: [{ client: 'codex', logs_grew: 1, usage_lines }],
    },
  });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
afterEach(() => vi.restoreAllMocks());
it('defers evaluation past the final response and retries failures in order', async () => {
  fixture();
  const decide = vi.spyOn(reason, 'verdictFor').mockImplementation(() => {
    throw Error('unavailable');
  });
  expect((await upload(true)).status).toBe(200);
  await tick();
  expect(decide).not.toHaveBeenCalled();
  expect((await upload()).status).toBe(200);
  expect(decide).not.toHaveBeenCalled();
  await tick();
  expect(decide).toHaveBeenCalled();
  expect(list()).toEqual([]);
  decide.mockImplementation(expected);
  expect((await upload()).status).toBe(200);
  await tick();
  const now = d.clock.now().getTime();
  expect(list()).toMatchObject([
    {
      started_at: new Date(now - 5 * rule.quarter).toISOString(),
      last_seen_at: new Date(now).toISOString(),
    },
  ]);
  const before = d.rows('SELECT * FROM notices');
  await upload();
  await tick();
  expect(d.rows('SELECT * FROM notices')).toStrictEqual(before);
});
it('reports unreadable growth immediately and retains the ended gap', async () => {
  fixture();
  await upload(false, 0);
  await tick();
  expect(list()).toMatchObject([{ kind: 'missing', observed_at: d.read().now, ended_at: null }]);
  d.clock.advance(minutes(5));
  await upload();
  await tick();
  expect(list()).toMatchObject([
    { kind: 'missing', ended_at: d.read().now },
    { kind: 'expected', reason: 'more_work', ended_at: null },
  ]);
});
it('serializes the whole notice identically under reversed input and ignores open quarters', async () => {
  const result = (reverse = false) => {
    const now = d.clock.now().getTime();
    const reset = now + 7 * 86400000;
    const insert = d.sql.prepare(`INSERT INTO usage_limit_readings
    (id,provider,account_number,window_minutes,reset_at,percentage_used,source,read_at,quarter_start,created_at,updated_at)
    VALUES(?,'codex',?,10080,?,?,'log',?,?,?,?)`);
    for (const account of reverse ? [2, 1] : [1, 2]) {
      for (let i = 1; i <= 224; i++) {
        const at = new Date(now - i * rule.quarter).toISOString();
        insert.run(
          account + '-' + i,
          account,
          new Date(reset).toISOString(),
          i > 13 ? 30 : 39 - (i - 1) * 0.75,
          at,
          at,
          at,
          at,
        );
      }
    }
    runNotices(d.read());
    const findings = JSON.parse(
      d.row<{ findings_json: string }>('SELECT findings_json FROM notices').findings_json,
    );
    expect(findings.at(-1)).toMatchObject({
      sample: {
        limits: [
          ['codex:1:10080', { percent: 39, reset, rise: 9 }],
          ['codex:2:10080', { percent: 39, reset, rise: 9 }],
        ],
      },
      verdict: { reason: 'more_work', projections: [now + 73200000, now + 73200000] },
    });
    const rows = d.rows('SELECT * FROM notices');
    expect(rows).toHaveLength(1);
    return JSON.stringify([
      rows,
      d.rows("SELECT * FROM settings WHERE key='usage_notice_progress'"),
    ]);
  };
  fixture();
  const first = result();
  await d.cleanup();
  fixture(true);
  d.sql
    .prepare(
      "INSERT INTO usage_slots(id,project_key,session_id,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES('open','RCP','gamma',?,'codex',10,999999,?,?)",
    )
    .run(d.read().now, d.read().now, d.read().now);
  expect(result(true)).toBe(first);
});
it('keeps ambiguous windows unavailable', async () => {
  fixture();
  runNotices(d.read(), expected);
  expect(list()).toHaveLength(1);
  await d.cleanup();
  fixture();
  d.sql.prepare("UPDATE usage_slots SET ambiguous_output=1 WHERE session_id='beta'").run();
  runNotices(d.read(), expected);
  expect(list()).toEqual([]);
});
it('lists and reads decided notices, guards versions, records answers and undoes acknowledgement', async () => {
  fixture();
  runNotices(d.read(), expected);
  const page = await d.server.request('/api/notices?scope=all');
  expect(page.status).toBe(200);
  const { notices } = (await page.json()) as { notices: { id: string; version: number }[] };
  expect(notices).toHaveLength(1);
  const { id, version } = notices[0]!;
  const path = 'notices/' + id;
  expect(await (await d.server.request('/api/' + path)).json()).toEqual({ notice: notices[0] });
  const ack = await post(path + '/acknowledge', { expected_version: version });
  expect(ack.status).toBe(200);
  expect(await ack.json()).toMatchObject({
    notice: { acknowledged_by: 'owner', acknowledged_at: d.read().now, version: version + 1 },
  });
  expect((await post(path + '/undo', { expected_version: version })).status).toBe(409);
  expect((await post(path + '/undo', { expected_version: version + 1 })).status).toBe(200);
  expect(
    (await post(path + '/useful', { expected_version: version + 2, useful: false })).status,
  ).toBe(200);
  expect(list()).toMatchObject([{ acknowledged_by: null, acknowledged_at: null, useful: false }]);
});
it('owner activity does not move the observed time or silently replace an acknowledgement', async () => {
  fixture();
  runNotices(d.read(), expected);
  const initial = list()[0]!;
  d.clock.advance(minutes(3));
  const path = 'notices/' + initial.id + '/acknowledge';
  const ack = await post(path, { expected_version: initial.version, idempotency_key: 'ack-1' });
  expect(ack.status).toBe(200);
  const replay = await post(path, { expected_version: initial.version, idempotency_key: 'ack-1' });
  expect(await replay.json()).toEqual(await ack.json());
  expect(list()[0]).toMatchObject({
    observed_at: initial.observed_at,
    acknowledged_at: d.read().now,
  });
});
it('retains the previous finished reading when uploads complete back to back', async () => {
  fixture();
  const start = d.read().now;
  await upload(false, 0);
  d.clock.advance(minutes(5));
  await upload();
  await tick();
  expect(list()).toMatchObject([
    { kind: 'missing', started_at: start, ended_at: d.read().now },
    { kind: 'expected', reason: 'more_work', ended_at: null },
  ]);
});
it('keeps historical ticket and token baselines after source rows disappear', () => {
  fixture();
  runNotices(d.read(), expected);
  d.sql.exec('DELETE FROM usage_slots');
  const { findings_json } = d.row<{ findings_json: string }>('SELECT findings_json FROM notices');
  const findings = JSON.parse(findings_json);
  expect(findings).toHaveLength(6);
  expect(findings[0]).toMatchObject({
    sample: { unexpected: false, busy: 1200, p99: 1200, typical: 1200 },
  });
  expect(findings[0].history[0]).toMatchObject({
    sessions: 1,
    responses: 120,
    tokens: 1200,
    tickets: 0,
  });
  expect(findings[0].quarters[0].slots[0]).toMatchObject({
    confident_tokens: 100,
    ambiguous_tokens: 0,
    responses: 10,
    ambiguous_responses: 0,
    fresh_input: 100,
    cached_input: 0,
    output: 0,
    cache_write: 0,
  });
});
it('walks past a finished gap, keeps history and paginates together with the latest missing line', async () => {
  fixture();
  runNotices(d.read(), expected);
  d.clock.advance(minutes(19));
  expect(list()).toHaveLength(1);
  d.clock.advance(minutes(1));
  const query = { scope: 'all', limit: 1 } as const;
  const page = listNotices(d.read(), query);
  expect(page.notices[0]?.kind).toBe('missing');
  expect(page.next_cursor).not.toBeNull();
  expect(listNotices(d.read(), { ...query, cursor: page.next_cursor! }).notices[0]?.kind).toBe(
    'expected',
  );
  await upload();
  await tick();
  expect(list().find((n) => n.kind === 'missing')?.ended_at).toBe(d.read().now);
});

it('F2 detects a warning even when a notice leaves the claim successful', () => {
  fixture();
  const before = effects();
  runNotices(d.read(), expected);
  const claim = d.services.runs.claim;
  vi.spyOn(d.services.runs, 'claim').mockImplementation((w, input) => {
    const result = claim(w, input);
    if (list().length) w.warn('Fixture notice changed this response.');
    return result;
  });
  const after = effects();
  expect(JSON.stringify(after)).toContain('Fixture notice changed this response.');
  expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
});

it('F3 does not count twelve absent quarters as a normal spell', async () => {
  fixture();
  runNotices(d.read(), expected);
  const id = list()[0]!.id;
  vi.spyOn(reason, 'verdictFor').mockImplementation(expected);
  d.clock.advance(minutes(15 * 12));
  await upload();
  await tick();
  const state = () =>
    JSON.parse(
      d.row<{ numbers_json: string }>('SELECT numbers_json FROM notices WHERE id=?', id)
        .numbers_json,
    );
  expect(state()).toMatchObject({ closed: null, normalSince: null });
  d.clock.advance(minutes(15 * 12));
  await upload();
  await tick();
  expect(state()).toMatchObject({ closed: null, normalSince: null });
});

it('F4 snapshots complete coverage before a failed nonpartial upload', async () => {
  fixture();
  vi.spyOn(reason, 'verdictFor').mockImplementation(expected);
  const now = d.clock.now().getTime();
  expect((await upload()).status).toBe(200);
  d.clock.advance(minutes(1));
  expect(
    (
      await post('sync/usage', {
        records: [],
        run: { ok: false, partial: false, interval_ms: 300000 },
      })
    ).status,
  ).toBe(200);
  await tick();
  expect(list()).toMatchObject([{ started_at: new Date(now - 5 * rule.quarter).toISOString() }]);
});

it.each(['placed', 'outside'])(
  'F1 excludes every %s session reference from all owner endpoints',
  async (placement) => {
    fixture();
    const code = 'a'.repeat(64);
    const now = d.read().now;
    const at = new Date(Date.parse(now) - rule.quarter).toISOString();
    if (placement === 'placed')
      d.sql
        .prepare(
          "UPDATE usage_slots SET role='coordinator',fresh_input=99999 WHERE session_id='alpha' AND quarter_start=?",
        )
        .run(at);
    else
      d.sql
        .prepare(
          "INSERT INTO usage_outside(id,session_code,quarter_start,provider,responses,fresh_input,created_at,updated_at) VALUES('outside',?,?,'codex',10,99999,?,?)",
        )
        .run(code, at, now, now);
    runNotices(d.read(), () => ({
      unexpected: true,
      reason: placement === 'placed' ? 'more_steps' : 'outside_your_tickets',
    }));
    const n = list()[0]!;
    const path = 'notices/' + n.id;
    const replies = [
      await d.server.request('/api/notices?scope=all'),
      await d.server.request('/api/' + path),
      await post(path + '/acknowledge', { expected_version: n.version }),
      await post(path + '/undo', { expected_version: n.version }),
      await post(path + '/undo', { expected_version: n.version + 1 }),
      await post(path + '/useful', { expected_version: n.version + 2, useful: true }),
    ];
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200, 409, 200, 200]);
    expect(await replies[0]!.clone().json()).toMatchObject({
      health: { checked_at: expect.any(String) },
      notices: [{ numbers: { share: expect.any(Number) } }],
    });
    expect(await replies[1]!.clone().json()).toMatchObject({
      notice: { numbers: { share: expect.any(Number) } },
    });
    const raw = d
      .rows<{ session_id: string }>('SELECT DISTINCT session_id FROM usage_slots')
      .map((s) => s.session_id);
    for (const response of replies) {
      const wire = JSON.stringify(await response.json());
      for (const id of [...raw, ...raw.map(sessionCode), code])
        expect(wire.includes(id)).toBe(false);
    }
    expect(n.role).toBe(placement === 'placed' ? 'coordinator' : 'outside');
    expect(n.subject).toBe('usage:' + n.role);
    // DKT-830: the placed coordinator gets a private digest, never an owner-facing ID.
    expect(d.rows('SELECT session_code FROM notice_sessions')).toEqual(
      placement === 'placed' ? [{ session_code: sessionCode('alpha') }] : [],
    );
    const stored = JSON.stringify(d.rows('SELECT * FROM notices'));
    expect(stored).toContain(placement === 'placed' ? sessionCode('alpha') : code);
    expect(stored).not.toContain('session_id');
    expect(stored).toContain('session_code');
    for (const id of raw) expect(stored.includes(id)).toBe(false);
  },
);
