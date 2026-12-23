import { afterEach, expect, it, vi } from 'vitest';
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

// Exercise real writes in a transaction that rolls back so random run IDs never
// enter the next observation. Compare the complete read models before writing.
function effects() {
  const r = d.read(d.agent('codex'));
  const s = d.services;
  const reads = {
    queue: s.workerMachines.workers(r, 'RCP'),
    digest: s.digest.get(r, { project: 'RCP' }),
    needs: s.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' }),
  };
  const rollback = new Error('rollback');
  let writes;
  try {
    d.write(d.agent('codex'), (w) => {
      const lead = s.runs.claim(w, { id: 'RCP-17', agent_label: 'worker' });
      const child = s.runs.startRun(w, {
        id: 'RCP-17',
        agent_label: 'helper',
        parent_run_id: lead.run_id,
      });
      const { run_id, ...budget } = s.taskBudget.observe(r, lead.run_id);
      writes = {
        claimed: !!lead.run_id,
        started: !!child.run_id,
        budget,
        matched: run_id === lead.run_id,
        stops: s.taskBudget.stopFromUsage(w),
      };
      throw rollback;
    });
  } catch (e) {
    if (e !== rollback) throw e;
  }
  expect(writes).toMatchObject({ claimed: true, started: true, matched: true });
  return { reads, writes };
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
it('leaves undecided readings walkable', () => {
  fixture();
  runNotices(d.read());
  expect(list()).toEqual([]);
  expect(d.rows('SELECT * FROM notices')).toEqual([]);
  runNotices(d.read(), expected);
  expect(list()).toHaveLength(1);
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
  expect(list()).toMatchObject([{ kind: 'missing', ended_at: d.read().now }]);
});
it('serializes the whole notice identically under reversed input and ignores open quarters', async () => {
  const result = () => {
    runNotices(d.read(), expected);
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
  expect(result()).toBe(first);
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
  expect(list()).toMatchObject([{ kind: 'missing', started_at: start, ended_at: d.read().now }]);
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
