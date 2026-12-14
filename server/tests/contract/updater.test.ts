/**
 * Updating Docket from its UI (DKT-100, DKT-109; BUILD_SPEC §5.50): the
 * owner's request and the host updater's poll and reports, in local trust.
 *
 * - `POST /api/updater/request` records an owner browser request with
 *   `update.requested`; a script's request is `forbidden`, a second is
 *   `conflict`, and a version not reported available or not newer is
 *   `validation` (FR-018, FR-024);
 * - `GET /api/updater/next` serves the pending request and the open and
 *   parked run census; a request not started in 10 minutes expires and
 *   nothing changes (FR-027, FR-028);
 * - `POST /api/updater/report` is idempotent by `attempt_id` and `seq`,
 *   records presence and releases, and a final outcome writes
 *   `update.finished` once, even when Docket's database was restored
 *   (FR-016, FR-020, SC-005);
 * - `GET /api/updater` returns the running version, newest release,
 *   presence, request and attempt; cancel and acknowledge (FR-023, FR-026).
 */
import { UPDATE_REQUEST_TTL_MS, UPDATE_STALLED_MS } from '@docket/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { APP_VERSION } from '../../src/version.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const UPDATER = { version: '0.1.0', host: 'windows' } as const;
const RELEASES = [
  { version: '98.1.0', notes_url: 'https://github.com/o/r/releases/tag/v98.1.0' },
  { version: '99.0.0', notes_url: 'https://github.com/o/r/releases/tag/v99.0.0' },
  // Not newer than any running version: never offered.
  { version: '0.0.0', notes_url: 'https://github.com/o/r/releases/tag/v0.0.0' },
];

async function browserHeaders(): Promise<Record<string, string>> {
  const res = await h!.server.request('/api/bootstrap');
  const csrf = parseSetCookies(res).docket_csrf!.value;
  return {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    cookie: `docket_csrf=${csrf}`,
    'x-docket-csrf': csrf,
  };
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'node' },
) {
  const res = await h!.server.request(path, {
    method,
    headers,
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
  return { status: res.status, body: (await res.json()) as J };
}

const get = (path: string) => call('GET', path);
const report = (body: J) => call('POST', '/api/updater/report', { updater: UPDATER, ...body });
async function ask(version: string, when: 'quiet' | 'now' = 'quiet') {
  return call('POST', '/api/updater/request', { version, when }, await browserHeaders());
}

function events(type?: string): J[] {
  const sql = h!.server.runtime.db.sqlite;
  const rows = (
    type
      ? sql.prepare('SELECT * FROM events WHERE type = ? ORDER BY seq').all(type)
      : sql.prepare('SELECT * FROM events ORDER BY seq').all()
  ) as J[];
  return rows.map((r) => ({ ...r, data: r.data ? JSON.parse(r.data as string) : null }));
}

const advance = (ms: number) => h!.server.clock.advance(ms);

async function withReleases() {
  h = await startHarness();
  const r = await report({
    available: RELEASES,
    check: { at: h.server.clock.now().toISOString(), ok: true },
  });
  expect(r.status).toBe(200);
}

describe('GET /api/updater (FR-023)', () => {
  it('starts empty: the running version, no release, no updater, request or attempt', async () => {
    h = await startHarness({ seed: false });
    const r = await get('/api/updater');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      running: { version: APP_VERSION },
      newest: null,
      available: [],
      check: null,
      updater: null,
      request: null,
      attempt: null,
      census: { open: [], open_total: 0, parked: [], parked_total: 0 },
      finished_work: [],
    });
  });

  it('a report records presence and the newer releases, newest first, with no event', async () => {
    h = await startHarness();
    const before = events().length;
    const at = h.server.clock.now().toISOString();
    const r = await report({ available: RELEASES, check: { at, ok: true } });
    expect(r.body).toEqual({ recorded: true, attempt: null });
    const s = (await get('/api/updater')).body;
    expect(s.available.map((x: J) => x.version)).toEqual(['99.0.0', '98.1.0']);
    expect(s.newest.version).toBe('99.0.0');
    expect(s.check).toEqual({ at, ok: true });
    expect(s.updater).toEqual({ connected: true, last_seen_at: at, ...UPDATER });
    expect(events().length).toBe(before);

    // A presence-only report keeps the release check; silence turns the updater disconnected.
    await report({});
    expect((await get('/api/updater')).body.available).toHaveLength(2);
    advance(4 * 60_000);
    expect((await get('/api/updater')).body.updater.connected).toBe(false);
  });

  it('keeps every attempt with requester, versions, ordered stages and outcome', async () => {
    await withReleases();
    for (let n = 0; n < 4; n++) {
      const asked = (await ask('99.0.0')).body.request;
      expect(asked).toMatchObject({ requested_by: 'owner', from_version: APP_VERSION });
      await report({
        attempt_id: asked.id,
        version: asked.version,
        seq: 2,
        stage: 'backup',
        state: 'passed',
      });
      await report({
        attempt_id: asked.id,
        version: asked.version,
        seq: 1,
        stage: 'verify',
        state: 'passed',
      });
      await report({
        attempt_id: asked.id,
        version: asked.version,
        seq: 3,
        stage: 'readback',
        state: 'passed',
        outcome: 'updated',
      });
    }
    const history = (await get('/api/updater')).body.history as J[];
    expect(history).toHaveLength(4);
    expect(new Set(history.map((a) => a.id)).size).toBe(4);
    for (const a of history) {
      expect(a).toMatchObject({
        requested_by: 'owner',
        from_version: APP_VERSION,
        version: '99.0.0',
        outcome: 'updated',
      });
      expect(a.stages.map((s: J) => s.seq)).toEqual([1, 2, 3]);
    }
  });
});

describe('POST /api/updater/request (FR-018, FR-024)', () => {
  it('records an owner browser request with update.requested', async () => {
    await withReleases();
    const r = await ask('99.0.0');
    expect(r.status).toBe(200);
    expect(r.body.mutation_id).toMatch(/^mut_/);
    expect(r.body.request).toMatchObject({ version: '99.0.0', when: 'quiet', state: 'pending' });
    expect(r.body.request.id).toMatch(/^upd_/);
    const [e] = events('update.requested');
    expect(e).toMatchObject({ actor_kind: 'owner', item_id: null });
    expect(e!.data).toMatchObject({
      request_id: r.body.request.id,
      version: '99.0.0',
      when: 'quiet',
      via: 'browser',
    });
    expect((await get('/api/updater')).body.request).toEqual(r.body.request);
  });

  it('refuses a script: forbidden, and nothing is stored', async () => {
    await withReleases();
    const r = await call('POST', '/api/updater/request', { version: '99.0.0', when: 'now' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('forbidden');
    expect((await get('/api/updater')).body.request).toBeNull();
    expect(events('update.requested')).toHaveLength(0);
  });

  it('refuses a second request while one waits: conflict', async () => {
    await withReleases();
    expect((await ask('99.0.0')).status).toBe(200);
    const r = await ask('98.1.0', 'now');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('conflict');
  });

  it('refuses a version not reported, or not newer: validation', async () => {
    await withReleases();
    const unknown = await ask('97.0.0');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('validation');
    expect(unknown.body.error.message).toMatch(/not a release the updater reported/);
    const older = await ask('0.0.0');
    expect(older.status).toBe(400);
    expect(older.body.error.message).toMatch(/not newer than the running version/);
    const malformed = await ask('latest');
    expect(malformed.status).toBe(400);
    expect(events('update.requested')).toHaveLength(0);
  });
});

describe('GET /api/updater/next (FR-027, FR-028)', () => {
  it('serves the pending request and the open and parked run census', async () => {
    await withReleases();
    const parked = expectOk(await h!.call('claim_lead', { id: 'RCP-17', agent_label: 'w-parked' }))
      .structured as { run_id: string };
    expectOk(
      await h!.call('park_run', {
        run_id: parked.run_id,
        reason: 'Waiting on the owner',
        waiting_on: {},
      }),
    );
    expect((await get('/api/updater/next')).body.request).toBeNull();
    const asked = (await ask('99.0.0', 'now')).body.request;
    const n = (await get('/api/updater/next')).body;
    expect(n.running).toEqual({ version: APP_VERSION });
    expect(n.request).toEqual(asked);
    const count = (states: string) =>
      (
        h!.server.runtime.db.sqlite
          .prepare(`SELECT count(*) AS n FROM runs WHERE state IN (${states})`)
          .get() as { n: number }
      ).n;
    expect(n.census.open_total).toBe(count(`'open', 'needs_input'`));
    expect(n.census.parked_total).toBe(count(`'parked'`));
    expect(n.census.parked_total).toBeGreaterThan(0);
    // The seed's open runs, with their tickets and labels.
    expect(n.census.open_total).toBeGreaterThan(0);
    expect(n.census.open[0]).toMatchObject({
      run_id: expect.stringMatching(/^run_/),
      item_id: expect.any(String),
      item_title: expect.any(String),
      client: expect.any(String),
    });
    expect(n.census.parked.map((r: J) => r.run_id)).toContain(parked.run_id);
  });

  it('a request not started in 10 minutes expires and changes nothing; a new one replaces it', async () => {
    await withReleases();
    const first = (await ask('99.0.0')).body.request;
    const before = events().length;
    advance(UPDATE_REQUEST_TTL_MS);
    expect((await get('/api/updater/next')).body.request).toBeNull();
    expect((await get('/api/updater')).body.request).toMatchObject({
      id: first.id,
      state: 'expired',
    });
    expect(events().length).toBe(before);
    // The updater can't start an expired request: a report for it is its own attempt record.
    const second = await ask('98.1.0');
    expect(second.status).toBe(200);
    expect(events('update.requested').at(-1)!.data.replaced_expired).toBe(first.id);
  });
});

describe('POST /api/updater/cancel and acknowledge (FR-026)', () => {
  it('cancel withdraws a waiting request with update.canceled; then there is nothing to cancel', async () => {
    await withReleases();
    const asked = (await ask('99.0.0')).body.request;
    const c = await call('POST', '/api/updater/cancel', {}, await browserHeaders());
    expect(c.status).toBe(200);
    expect(c.body.canceled).toBe(asked.id);
    expect(events('update.canceled')[0]!.data).toMatchObject({
      request_id: asked.id,
      expired: false,
    });
    expect((await get('/api/updater')).body.request).toBeNull();
    const again = await call('POST', '/api/updater/cancel', {});
    expect(again.status).toBe(409);
  });

  it('acknowledge needs a failed attempt', async () => {
    h = await startHarness();
    const r = await call('POST', '/api/updater/acknowledge', {});
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('conflict');
  });
});

describe('POST /api/updater/report (FR-016, FR-020, SC-005)', () => {
  it('stage reports start the attempt, are idempotent by seq, and record no event', async () => {
    await withReleases();
    const asked = (await ask('99.0.0')).body.request;
    const before = events().length;
    const stage = (seq: number, st: J) =>
      report({ attempt_id: asked.id, version: '99.0.0', seq, ...st });

    const r1 = await stage(1, { stage: 'wait_quiet', state: 'running' });
    expect(r1.body.recorded).toBe(true);
    expect(r1.body.attempt).toMatchObject({
      id: asked.id,
      version: '99.0.0',
      when: 'quiet',
      requested_at: asked.requested_at,
      outcome: null,
      stalled: false,
    });
    // The request became the attempt: no longer pending, can't be canceled, blocks another.
    const s = (await get('/api/updater')).body;
    expect(s.request).toBeNull();
    expect(s.attempt.stages).toHaveLength(1);
    const cancel = await call('POST', '/api/updater/cancel', {});
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.message).toMatch(/has started/);
    expect((await ask('98.1.0')).status).toBe(409);

    const dup = await stage(1, { stage: 'wait_quiet', state: 'running' });
    expect(dup.body.recorded).toBe(false);
    await stage(3, { stage: 'backup', state: 'running' });
    await stage(2, { stage: 'wait_quiet', state: 'passed' });
    const stages = (await get('/api/updater')).body.attempt.stages as J[];
    expect(stages.map((x) => [x.seq, x.stage, x.state])).toEqual([
      [1, 'wait_quiet', 'running'],
      [2, 'wait_quiet', 'passed'],
      [3, 'backup', 'running'],
    ]);
    expect(events().length).toBe(before);
  });

  it('a final outcome writes update.finished once, as the system, and stays until acknowledged', async () => {
    await withReleases();
    const asked = (await ask('99.0.0', 'now')).body.request;
    const restore = { backup: 'docket-2026-11-06T1100.db', at: '2026-11-06T11:00:30.000Z' };
    const base = { attempt_id: asked.id, version: '99.0.0' };
    await report({ ...base, seq: 1, stage: 'backup', state: 'passed', restore_point: restore });
    const final = {
      ...base,
      seq: 2,
      stage: 'readback',
      state: 'failed',
      outcome: 'rolled_back',
      detail: 'readyz not ready within 90 s',
      runs_ended: ['run_01JABCDEF'],
      parked_kept: true,
    };
    const r = await report(final);
    expect(r.status).toBe(200);
    expect(r.body.attempt).toMatchObject({
      outcome: 'rolled_back',
      detail: 'readyz not ready within 90 s',
      restore_point: restore,
      runs_ended: ['run_01JABCDEF'],
      parked_kept: true,
      acknowledged_at: null,
    });
    expect((await report(final)).body.recorded).toBe(false);
    expect((await report({ ...final, seq: 3 })).body.recorded).toBe(false);
    const finished = events('update.finished');
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ actor_kind: 'system', item_id: null });
    expect(finished[0]!.summary).toMatch(/rolled back.*at readback: readyz not ready/);
    expect(finished[0]!.data).toMatchObject({
      attempt_id: asked.id,
      version: '99.0.0',
      outcome: 'rolled_back',
      restore_point: restore,
      runs_ended: ['run_01JABCDEF'],
      parked_kept: true,
    });

    // Finished: a new request is allowed; the failure stays until the owner acknowledges it.
    const ack = await call('POST', '/api/updater/acknowledge', {}, await browserHeaders());
    expect(ack.status).toBe(200);
    expect(ack.body.attempt.acknowledged_at).toEqual(expect.any(String));
    expect((await ask('98.1.0')).status).toBe(200);
  });

  it('after a database restore, the final report for an unknown attempt is still recorded once', async () => {
    h = await startHarness();
    const base = {
      attempt_id: 'upd_01JRESTOREDATTEMPT0001',
      version: '99.0.0',
      when: 'now',
      from_version: '0.1.0',
      requested_by: 'owner',
      requested_at: '2026-11-06T10:59:00.000Z',
    };
    await report({
      ...base,
      seq: 1,
      stage: 'backup',
      state: 'passed',
      reported_at: '2026-11-06T11:00:00.000Z',
    });
    await report({
      ...base,
      seq: 2,
      stage: 'readback',
      state: 'failed',
      detail: 'migrations not as expected',
      reported_at: '2026-11-06T11:01:00.000Z',
    });
    const final = {
      ...base,
      seq: 9,
      stage: 'rollback',
      state: 'passed',
      outcome: 'rolled_back',
      detail: 'migrations not as expected',
      reported_at: '2026-11-06T11:02:00.000Z',
    };
    const r = await report(final);
    expect(r.body.recorded).toBe(true);
    expect(r.body.attempt).toMatchObject({
      id: final.attempt_id,
      version: '99.0.0',
      when: 'now',
      from_version: '0.1.0',
      requested_by: 'owner',
      requested_at: '2026-11-06T10:59:00.000Z',
      outcome: 'rolled_back',
      started_at: '2026-11-06T11:00:00.000Z',
      finished_at: '2026-11-06T11:02:00.000Z',
    });
    expect(r.body.attempt.stages.map((s: J) => [s.seq, s.stage, s.state])).toEqual([
      [1, 'backup', 'passed'],
      [2, 'readback', 'failed'],
      [9, 'rollback', 'passed'],
    ]);
    expect((await get('/api/updater')).body.history).toHaveLength(1);
    expect((await report(final)).body.recorded).toBe(false);
    expect(events('update.finished')).toHaveLength(1);
  });

  it('an attempt with no report for an hour is stalled and no longer blocks a request', async () => {
    await withReleases();
    const asked = (await ask('99.0.0')).body.request;
    await report({
      attempt_id: asked.id,
      version: '99.0.0',
      seq: 1,
      stage: 'gates',
      state: 'running',
    });
    advance(UPDATE_STALLED_MS + 1000);
    expect((await get('/api/updater')).body.attempt.stalled).toBe(true);
    expect((await ask('98.1.0')).status).toBe(200);
  });

  it('refuses attempt fields without attempt_id, a missing seq, and a secret', async () => {
    h = await startHarness();
    expect((await report({ stage: 'gates', state: 'running' })).status).toBe(400);
    expect(
      (await report({ attempt_id: 'upd_01JABCDEFGH', version: '99.0.0', stage: 'gates' })).status,
    ).toBe(400);
    const token = h.server.runtime.secrets.agentToken();
    const secret = await report({
      attempt_id: 'upd_01JABCDEFGH',
      version: '99.0.0',
      seq: 1,
      stage: 'gates',
      state: 'failed',
      detail: `token ${token}`,
    });
    expect(secret.status).toBe(400);
    expect(secret.body.error.message).toMatch(/secret/);
    expect((await get('/api/updater')).body.attempt).toBeNull();
  });
});
