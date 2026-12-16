import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOST_DISPATCH_ROUTES, boxName } from '@docket/shared';
import { insertItem, insertProject } from '../helpers.js';
import {
  createTestServer,
  PROTECTED_MODE,
  parseSetCookies,
  type TestServer,
} from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
type Reply = {
  dispatch?: Record<string, unknown> | null;
  lease_token?: string;
  messages?: { id: string; body: string }[];
  [key: string]: unknown;
};
let server: TestServer;
let request = 0;

beforeEach(() => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
  insertProject(server.runtime.db, 'RCP');
  server.runtime.db.sqlite
    .prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'")
    .run();
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'ready' });
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id, name, kind, slots, sort) VALUES ('wm_test','This PC','local',2,0)",
    )
    .run();
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO dispatches (id, project_key, item_id, role, machine_id, agent, state, reason, requested_by, created_at) VALUES ('dp_test','RCP','RCP-1','implementer','wm_test','codex','queued','Ready','docket',?)",
    )
    .run(server.clock.now().toISOString());
});
afterEach(async () => server.cleanup());

async function call(method: string, path: string, body?: object, lease?: string, key = capability) {
  const response = await server.request(path, {
    method,
    headers: {
      ...(key ? { 'x-docket-host-capability': key, 'x-docket-runner-boxes': 'yes' } : {}),
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify({ idempotency_key: `dispatch-${++request}`, ...body }),
  });
  const text = await response.text();
  let data: Reply = {};
  try {
    data = JSON.parse(text) as Reply;
  } catch {
    data = { text };
  }
  return { status: response.status, data };
}

async function claim() {
  const result = await call('POST', '/agent/dispatches/dp_test/claim', { runner_id: 'primary' });
  expect(result.status).toBe(200);
  return result.data.lease_token as string;
}

describe('DKT-443 host dispatch API', () => {
  it('waits, claims once, records state, output, sessions and end with worker.updated writes', async () => {
    expect((await call('GET', '/agent/dispatches/wait')).data.dispatch).toMatchObject({
      id: 'dp_test',
      item_id: 'RCP-1',
      machine_id: 'wm_test',
      agent: 'codex',
    });
    const lease = await claim();
    expect(
      (await call('POST', '/agent/dispatches/dp_test/claim', { runner_id: 'other' })).status,
    ).toBe(409);
    expect((await call('GET', '/agent/dispatches/wait')).data.dispatch).toBeNull();
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/state',
          { state: 'working', reason: 'Agent started' },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/output',
          { sequence: 1, text: 'ready', observed_at: server.clock.now().toISOString() },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/session',
          { agent: 'codex', model: 'test', acp_session_id: 'acp-1', run_id: null },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/end',
          {
            outcome: 'ended',
            reason: 'Run finished',
            observed_at: server.clock.now().toISOString(),
          },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare(
          "SELECT state, end_reason, last_output, last_write_at, state_observed_at FROM dispatches WHERE id = 'dp_test'",
        )
        .get(),
    ).toMatchObject({
      state: 'ended',
      end_reason: 'Run finished',
      last_output: 'ready',
      last_write_at: null,
      state_observed_at: server.clock.now().toISOString(),
    });
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM worker_sessions WHERE dispatch_id = 'dp_test'")
        .get(),
    ).toEqual({ n: 1 });
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM events WHERE type = 'worker.updated'")
        .get(),
    ).toEqual({ n: 5 });
  });

  it('refuses every host route without the capability, requires the claim lease, and masks and caps output', async () => {
    for (const route of HOST_DISPATCH_ROUTES) {
      const method = route.method;
      const path = route.path.replace(':id', 'dp_test');
      const body = method === 'POST' ? {} : undefined;
      expect((await call(method, path, body, undefined, '')).status, path).toBe(403);
      expect((await call(method, path, body, undefined, 'wrong')).status, path).toBe(403);
      const mixed = await server.request(path, {
        method,
        headers: { 'x-docket-host-capability': capability, authorization: 'Bearer other' },
        body: body && JSON.stringify(body),
      });
      expect(mixed.status, path).toBe(403);
    }
    const lease = await claim();
    expect(
      (await call('POST', '/agent/dispatches/dp_test/state', { state: 'working' })).status,
    ).toBe(403);
    expect(
      (await call('POST', '/agent/dispatches/dp_test/state', { state: 'working' }, 'wrong')).status,
    ).toBe(403);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/state',
          { state: 'working', idempotency_key: 'state-once' },
          lease,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/state',
          { state: 'working', idempotency_key: 'state-once' },
          '0'.repeat(64),
        )
      ).status,
    ).not.toBe(200);
    const output = await call(
      'POST',
      '/agent/dispatches/dp_test/output',
      {
        sequence: 1,
        text: 'api_key=sk-abcdefghijklmnopqrstuvwxyz1234567890\n' + 'x'.repeat(40000),
        observed_at: server.clock.now().toISOString(),
      },
      lease,
    );
    expect(output.status).toBe(200);
    const stored = server.runtime.db.sqlite
      .prepare("SELECT last_output FROM dispatches WHERE id = 'dp_test'")
      .get() as { last_output: string };
    expect(stored.last_output).toContain('[masked secret]');
    expect(stored.last_output).toContain('[cut to 32 KB]');
    expect(stored.last_output).not.toContain('abcdefghijklmnopqrstuvwxyz1234567890');
    expect(Buffer.byteLength(stored.last_output)).toBeLessThanOrEqual(32768);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/output',
          { sequence: 1, text: 'different' },
          lease,
        )
      ).status,
    ).toBe(409);
  });

  it('records machine and worker heartbeat facts and acknowledges messages exactly once', async () => {
    const lease = await claim();
    const beat = await call('POST', '/agent/workers/heartbeat', {
      runner_id: 'primary',
      machines: [
        {
          id: 'wm_test',
          state: 'ready',
          facts: { free_memory_mb: 4096, load: 0.2, version: '22.12' },
        },
      ],
      workers: [
        {
          dispatch_id: 'dp_test',
          lease_token: lease,
          process_state: 'alive',
          turn_state: 'running',
          last_output: 'Working',
          last_output_at: server.clock.now().toISOString(),
        },
      ],
    });
    expect(beat.status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT state, facts_json FROM worker_machines WHERE id = 'wm_test'")
        .get(),
    ).toMatchObject({ state: 'ready', facts_json: expect.stringContaining('4096') });
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT last_output FROM dispatches WHERE id = 'dp_test'")
        .get(),
    ).toEqual({ last_output: 'Working' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_messages (id, dispatch_id, `from`, body, state, created_at) VALUES ('msg_one','dp_test','producer','Please check','queued',?)",
      )
      .run(server.clock.now().toISOString());
    expect(
      (await call('GET', '/agent/dispatches/dp_test/messages', undefined, lease)).data.messages,
    ).toMatchObject([{ id: 'msg_one', body: 'Please check' }]);
    expect(
      (await call('GET', '/agent/dispatches/dp_test/messages?ack=msg_one', undefined, lease)).data
        .messages,
    ).toEqual([]);
    expect(
      (await call('GET', '/agent/dispatches/dp_test/messages', undefined, lease)).data.messages,
    ).toEqual([]);
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_messages (id, dispatch_id, `from`, body, state, created_at) VALUES ('wm_legacy','dp_test','producer','Earlier prompt','queued',?)",
      )
      .run(server.clock.now().toISOString());
    expect(
      (await call('GET', '/agent/dispatches/dp_test/messages?ack=wm_legacy', undefined, lease)).data
        .messages,
    ).toEqual([]);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT state FROM worker_messages WHERE id = 'msg_one'")
        .get(),
    ).toEqual({ state: 'delivered' });
  });

  it('replays only the same runner claim and tracks only its configured box through end cleanup', async () => {
    server.runtime.db.sqlite
      .prepare(
        "UPDATE worker_machines SET kind = 'box', hourly_price_usd = 1, weekly_cap_usd = 100, config_json = ? WHERE id = 'wm_test'",
      )
      .run(
        JSON.stringify({
          provider: 'fake',
          create: ['fake'],
          reach: ['fake'],
          list: ['fake'],
          delete: ['fake'],
        }),
      );
    const first = await call('POST', '/agent/dispatches/dp_test/claim', {
      runner_id: 'primary',
      idempotency_key: 'one-claim',
    });
    expect(first.status).toBe(200);
    const second = await call('POST', '/agent/dispatches/dp_test/claim', {
      runner_id: 'primary',
      idempotency_key: 'one-claim',
    });
    expect(second.data.lease_token).toBe(first.data.lease_token);
    expect(
      (
        await call('POST', '/agent/dispatches/dp_test/claim', {
          runner_id: 'primary',
          idempotency_key: 'other-claim',
        })
      ).status,
    ).toBe(409);
    const lease = first.data.lease_token as string;
    const box = {
      dispatch_id: 'dp_test',
      lease_token: lease,
      event: 'created',
      box_name: boxName('dp_test', server.runtime.secrets.instanceId()),
      provider: 'fake',
    };
    expect(
      (await call('POST', '/agent/boxes/events', { ...box, box_name: 'foreign-box' })).status,
    ).toBe(403);
    expect((await call('POST', '/agent/boxes/events', box)).status).toBe(200);
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/end',
          { outcome: 'ended', reason: 'Done' },
          lease,
        )
      ).status,
    ).toBe(200);
    expect((await call('POST', '/agent/boxes/events', { ...box, event: 'deleted' })).status).toBe(
      200,
    );
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_name, box_state FROM dispatches WHERE id = 'dp_test'")
        .get(),
    ).toEqual({
      box_name: boxName('dp_test', server.runtime.secrets.instanceId()),
      box_state: 'deleted',
    });
  });

  it('keeps a queued dispatch unclaimable while its project is held', async () => {
    server.runtime.db.sqlite
      .prepare("UPDATE worker_settings SET held = 1 WHERE project_key = 'RCP'")
      .run();
    expect((await call('GET', '/agent/dispatches/wait')).data.dispatch).toBeNull();
    expect(
      (await call('POST', '/agent/dispatches/dp_test/claim', { runner_id: 'primary' })).status,
    ).toBe(409);
  });

  it('uses only the host capability in protected mode', async () => {
    await server.cleanup();
    server = createTestServer({ env: { ...PROTECTED_MODE, DOCKET_HOST_RECEIPT_KEY: capability } });
    expect((await call('GET', '/agent/dispatches/wait')).status).toBe(200);
    expect((await call('GET', '/agent/dispatches/wait', undefined, undefined, '')).status).toBe(
      403,
    );
    const bearer = await server.request('/agent/dispatches/wait', {
      headers: { authorization: `Bearer ${server.runtime.secrets.agentToken()}` },
    });
    expect(bearer.status).toBe(403);
    const browser = await server.request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
      body: JSON.stringify({ key: server.runtime.secrets.ownerKey() }),
    });
    expect(browser.status).toBe(200);
    const cookies = parseSetCookies(browser);
    const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
    const owner = await server.request('/agent/dispatches/wait', {
      headers: { cookie },
    });
    expect(owner.status).toBe(403);
    // DKT-775: every host route reaches its capability check in protected mode, never the bearer.
    for (const route of HOST_DISPATCH_ROUTES) {
      const path = route.path.replace(':id', 'dp_test');
      const body = route.method === 'POST' ? {} : undefined;
      expect((await call(route.method, path, body)).status, path).not.toBe(401);
      expect((await call(route.method, path, body, undefined, '')).status, path).toBe(403);
    }
  });

  it('renews an expired lease by token heartbeat or exact claim replay without admitting another runner', async () => {
    const first = await call('POST', '/agent/dispatches/dp_test/claim', {
      runner_id: 'primary',
      idempotency_key: 'recover-claim',
    });
    const token = first.data.lease_token as string;
    server.clock.advance(11 * 60_000);
    expect(
      (
        await call('POST', '/agent/dispatches/dp_test/claim', {
          runner_id: 'other',
          idempotency_key: 'other-claim',
        })
      ).status,
    ).toBe(409);
    const beat = await call('POST', '/agent/workers/heartbeat', {
      runner_id: 'primary',
      machines: [],
      workers: [
        {
          dispatch_id: 'dp_test',
          lease_token: token,
          process_state: 'alive',
          turn_state: 'idle',
        },
      ],
    });
    expect(beat.status).toBe(200);
    expect(beat.data.workers).toMatchObject([{ dispatch_id: 'dp_test', accepted: true }]);
    server.clock.advance(11 * 60_000);
    const replay = await call('POST', '/agent/dispatches/dp_test/claim', {
      runner_id: 'primary',
      idempotency_key: 'recover-claim',
    });
    expect(replay.status).toBe(200);
    expect(replay.data.lease_token).toBe(token);
    expect(
      (await call('POST', '/agent/dispatches/dp_test/state', { state: 'working' }, token)).status,
    ).toBe(200);
  });

  it('accepts valid heartbeat observations when another machine or worker is stale', async () => {
    const token = await claim();
    const originalLease = (
      server.runtime.db.sqlite
        .prepare("SELECT lease_until FROM dispatches WHERE id='dp_test'")
        .get() as { lease_until: string }
    ).lease_until;
    server.clock.advance(60_000);
    insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,state,reason,requested_by,created_at,ended_at) VALUES ('dp_ended','RCP','RCP-2','implementer','ended','Done','docket',?,?)",
      )
      .run(server.clock.now().toISOString(), server.clock.now().toISOString());
    const beat = await call('POST', '/agent/workers/heartbeat', {
      runner_id: 'primary',
      machines: [
        { id: 'wm_missing', state: 'ready', facts: {} },
        { id: 'wm_test', state: 'ready', facts: { load: 0.1 } },
      ],
      workers: [
        {
          dispatch_id: 'dp_ended',
          lease_token: token,
          process_state: 'exited',
          turn_state: 'idle',
        },
        {
          dispatch_id: 'dp_test',
          lease_token: token,
          process_state: 'alive',
          turn_state: 'running',
        },
      ],
    });
    expect(beat.status).toBe(200);
    expect(beat.data.machines).toMatchObject([
      { id: 'wm_missing', accepted: false },
      { id: 'wm_test', accepted: true },
    ]);
    expect(beat.data.workers).toMatchObject([
      { dispatch_id: 'dp_ended', accepted: false },
      { dispatch_id: 'dp_test', accepted: true },
    ]);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT state FROM worker_machines WHERE id='wm_test'")
        .get(),
    ).toEqual({ state: 'ready' });
    const renewedLease = (
      server.runtime.db.sqlite
        .prepare("SELECT lease_until FROM dispatches WHERE id='dp_test'")
        .get() as { lease_until: string }
    ).lease_until;
    expect(renewedLease > originalLease).toBe(true);
  });

  it('keeps worker updates quiet for unfiltered waits while explicit waits and stream events still see them', async () => {
    const cursor = (
      server.runtime.db.sqlite.prepare('SELECT max(seq) AS seq FROM events').get() as {
        seq: number;
      }
    ).seq;
    const token = await claim();
    expect(
      (
        await call(
          'POST',
          '/agent/dispatches/dp_test/output',
          { sequence: 1, text: 'progress' },
          token,
        )
      ).status,
    ).toBe(200);
    await expect(
      server.runtime.changes.wait({ cursor, item_id: 'RCP-1', timeoutMs: 0 }),
    ).resolves.toMatchObject({ status: 'timeout' });
    await expect(
      server.runtime.changes.wait({
        cursor,
        item_id: 'RCP-1',
        types: ['worker.updated'],
        timeoutMs: 0,
      }),
    ).resolves.toMatchObject({ status: 'changed' });
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM events WHERE type='worker.updated' AND item_id='RCP-1'")
        .get(),
    ).toEqual({ n: 2 });
  });

  it('stores an end outcome even when no session was opened', async () => {
    const token = await claim();
    const ended = await call(
      'POST',
      '/agent/dispatches/dp_test/end',
      { outcome: 'failed', reason: 'Launch failed' },
      token,
    );
    expect(ended.status).toBe(200);
    expect(ended.data.dispatch).toMatchObject({ end_outcome: 'failed' });
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT end_outcome FROM dispatches WHERE id='dp_test'")
        .get(),
    ).toEqual({ end_outcome: 'failed' });
  });

  it('records a failed box creation for the dispatch-owned name', async () => {
    server.runtime.db.sqlite
      .prepare(
        "UPDATE worker_machines SET kind='box', hourly_price_usd=1, weekly_cap_usd=100, config_json=? WHERE id='wm_test'",
      )
      .run(JSON.stringify({ provider: 'fake' }));
    const token = await claim();
    const failed = await call('POST', '/agent/boxes/events', {
      dispatch_id: 'dp_test',
      lease_token: token,
      event: 'failed',
      box_name: boxName('dp_test', server.runtime.secrets.instanceId()),
      provider: 'fake',
    });
    expect(failed.status).toBe(200);
    expect(failed.data.cleanup_state).toBe('pending');
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT box_name,box_state FROM dispatches WHERE id='dp_test'")
        .get(),
    ).toEqual({
      box_name: boxName('dp_test', server.runtime.secrets.instanceId()),
      box_state: 'failed',
    });
  });
});
