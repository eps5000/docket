import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_DISPATCH_ROUTES } from '@docket/shared';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { readWorkers } from '../../src/domain/dispatcher.js';

const capability = 'host_test_capability_dkt447_1234567890';
const at = (minutes: number) =>
  new Date(Date.parse('2026-11-14T12:00:00Z') + minutes * 60_000).toISOString();
let s: TestServer;
let request = 0;
let lease: string;

async function call(path: string, body?: object, withLease: string | null = lease, key?: string) {
  const response = await s.request(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-docket-host-capability': capability,
      ...(withLease ? { 'x-docket-dispatch-lease': withLease } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify({ idempotency_key: key ?? `dkt447-${++request}`, ...body }),
  });
  return { status: response.status, data: (await response.json()) as Record<string, unknown> };
}
const limit = (body: object, key?: string, withLease?: string | null) =>
  call('/agent/dispatches/dp_test/limit', body, withLease === undefined ? lease : withLease, key);
const facts = () =>
  s.runtime.db.sqlite
    .prepare("SELECT key, reset_at, observed_at FROM capacity_facts WHERE kind = 'agent_limit'")
    .all();
const row = () =>
  readWorkers(s.runtime.db, s.runtime.config, s.clock.now().toISOString(), 'RCP')
    .groups.flatMap((group) => group.rows)
    .find((one) => one.dispatch_id === 'dp_test');

beforeEach(async () => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability, DOCKET_RUN_ADMISSION: '4' } });
  const sql = s.runtime.db.sqlite;
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'ready' });
  sql.prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'").run();
  sql
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',?,?)",
    )
    .run(at(0), at(0), at(0));
  insertItem(s.runtime.db, { id: 'RCP-3', status: 'ready' });
  sql
    .prepare(
      "UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{\"implementer\":\"claude\"}' WHERE project_key = 'RCP'",
    )
    .run();
  sql
    .prepare(
      "INSERT INTO chat_settings (project_key,fallback_json,created_at,updated_at) VALUES ('RCP','[\"codex\"]',?,?)",
    )
    .run(at(0), at(0));
  sql
    .prepare(
      "INSERT INTO worker_machines (id, name, kind, slots, sort) VALUES ('wm_test','This PC','local',4,0)",
    )
    .run();
  sql
    .prepare(
      "INSERT INTO dispatches (id, project_key, item_id, role, machine_id, agent, state, reason, requested_by, created_at) VALUES ('dp_test','RCP','RCP-3','implementer','wm_test','claude','queued','Ready','docket',?)",
    )
    .run(at(0));
  const claimed = await call('/agent/dispatches/dp_test/claim', { runner_id: 'primary' }, null);
  expect(claimed.data).toMatchObject({ lease_token: expect.any(String) });
  lease = claimed.data.lease_token as string;
});
afterEach(async () => s.cleanup());

describe('DKT-447 usage-limit fact route', () => {
  it('is a host dispatch route that needs the dispatch lease', async () => {
    expect(HOST_DISPATCH_ROUTES).toContainEqual({
      method: 'POST',
      path: '/agent/dispatches/:id/limit',
    });
    expect((await limit({ agent: 'claude', reset_at: at(60) }, undefined, null)).status).toBe(403);
    expect(
      (await limit({ agent: 'claude', reset_at: at(60) }, undefined, 'f'.repeat(64))).status,
    ).toBe(403);
    expect(facts()).toEqual([]);
  });

  it('records agent_limit {agent, reset_at}; the same key replays and a later reset replaces it', async () => {
    const first = await limit({ agent: 'claude', reset_at: at(60), observed_at: at(0) }, 'k1');
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ fact: { agent: 'claude', reset_at: at(60) } });
    const again = await limit({ agent: 'claude', reset_at: at(60), observed_at: at(0) }, 'k1');
    expect(again.data).toEqual(first.data);
    expect(facts()).toEqual([{ key: 'claude', reset_at: at(60), observed_at: at(0) }]);
    const events = () =>
      s.runtime.db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type = 'worker.updated' AND summary LIKE '%usage limit%'",
        )
        .get();
    expect(events()).toEqual({ n: 1 });
    s.clock.advance(60_000);
    await limit({ agent: 'claude', reset_at: at(90), observed_at: at(1) });
    expect(facts()).toEqual([{ key: 'claude', reset_at: at(90), observed_at: at(1) }]);
    // An older observation, delivered late, never brings back an older reset.
    const late = await limit({ agent: 'claude', reset_at: at(30), observed_at: at(0) });
    expect(late.status).toBe(200);
    expect(facts()).toEqual([{ key: 'claude', reset_at: at(90), observed_at: at(1) }]);
    // A runner clock ahead of Docket's counts as now, so it can't pin a fact against later reports.
    s.clock.advance(60_000);
    await limit({ agent: 'claude', reset_at: at(100), observed_at: at(50) });
    expect(facts()).toEqual([{ key: 'claude', reset_at: at(100), observed_at: at(2) }]);
  });

  it('refuses a reset further than eight days ahead and an unknown field', async () => {
    expect((await limit({ agent: 'claude', reset_at: at(8 * 24 * 60 + 1) })).status).toBe(400);
    expect((await limit({ agent: 'claude', reset_at: at(60), extra: 1 })).status).toBe(400);
    expect(facts()).toEqual([]);
  });

  it('starts a dispatcher pass that avoids the limited agent and names the earliest reset', async () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'planning' });
    // The passes after Docket's start and the claim have run before RCP-2 is Ready.
    await new Promise((done) => setTimeout(done, 2_500));
    s.runtime.db.sqlite
      .prepare("UPDATE items SET epic_id = 'RCP-1', status = 'ready' WHERE id = 'RCP-2'")
      .run();
    await new Promise((done) => setTimeout(done, 500));
    const queued = () =>
      s.runtime.db.sqlite
        .prepare("SELECT agent FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'")
        .all();
    // Written without an event, RCP-2 waits for the 60-second scan: the fact's write brings a pass.
    expect(queued()).toEqual([]);
    await limit({ agent: 'claude', reset_at: at(60) });
    await vi.waitFor(() => expect(queued()).toEqual([{ agent: 'codex' }]), {
      timeout: 4_000,
      interval: 50,
    });
  });

  it('a wait for every limited agent carries the earliest reset', async () => {
    await limit({ agent: 'claude', reset_at: at(120) });
    await limit({ agent: 'codex', reset_at: at(59) });
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    const workers = readWorkers(s.runtime.db, s.runtime.config, s.clock.now().toISOString(), 'RCP');
    expect(workers.waiting).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: 'No working agent for implementers until 12:59 UTC',
        until: at(59),
      }),
    );
  });
});

describe('DKT-447 the Workers row and the end report', () => {
  const session = (agent: string, acp: string) =>
    call('/agent/dispatches/dp_test/session', { agent, acp_session_id: acp, run_id: null });

  it('says which agent a worker switched to until the limited one resets', async () => {
    await session('claude', 'acp-1');
    expect(row()?.switched ?? null).toBeNull();
    await limit({ agent: 'claude', reset_at: at(179) });
    await session('codex', 'acp-2');
    expect(row()?.switched).toEqual({ agent: 'codex', until: at(179) });
    s.clock.advance(180 * 60_000);
    expect(row()?.switched ?? null).toBeNull();
  });

  it('says nothing was switched to while the current agent is limited too, parked or ended', async () => {
    await session('claude', 'acp-1');
    await limit({ agent: 'claude', reset_at: at(60) });
    await session('codex', 'acp-2');
    expect(row()?.switched).toEqual({ agent: 'codex', until: at(60) });
    await limit({ agent: 'codex', reset_at: at(120) });
    expect(row()?.switched ?? null).toBeNull();
    s.runtime.db.sqlite.prepare("DELETE FROM capacity_facts WHERE key = 'codex'").run();
    expect(row()?.switched).toEqual({ agent: 'codex', until: at(60) });
    const parked = await call('/agent/dispatches/dp_test/state', { state: 'parked', reason: 'x' });
    expect(parked.status).toBe(200);
    expect(row()?.switched ?? null).toBeNull();
    await call('/agent/dispatches/dp_test/state', { state: 'working' });
    expect(row()?.switched).toEqual({ agent: 'codex', until: at(60) });
    await call('/agent/dispatches/dp_test/end', { outcome: 'ended', reason: 'Run finished' });
    expect(row()?.switched ?? null).toBeNull();
  });

  it('an end report with usage null reads as tokens not reported', async () => {
    await session('codex', 'acp-1');
    const end = await call('/agent/dispatches/dp_test/end', {
      outcome: 'ended',
      reason: 'Run finished',
      usage: null,
    });
    expect(end.status).toBe(200);
    expect(row()).toMatchObject({ agent_tokens: null, agent_cost_usd: null });
  });
});
