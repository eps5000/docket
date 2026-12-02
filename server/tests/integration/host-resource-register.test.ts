import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from './harness.js';
import { insertItem, insertProject } from '../helpers.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';

let server: TestServer;
afterEach(async () => {
  await server?.cleanup();
});

it.each(['off', 'on'])(
  'requires the host capability for exact receipts in protected mode %s',
  async (mode) => {
    server = createTestServer({
      env: {
        DOCKET_PROTECTED_MODE: mode,
        DOCKET_HOST_RECEIPT_KEY: 'host_test_capability_1234567890123456',
      },
    });
    const at = server.clock.now().toISOString();
    const db = server.runtime.db.sqlite;
    insertProject(server.runtime.db, 'HST');
    insertItem(server.runtime.db, { id: 'HST-1', status: 'progress' });
    db.prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_host_1','HST-1','codex','host-test',1,'open',?,'session',?,?,?)",
    ).run(at, new Date(Date.parse(at) + 3_600_000).toISOString(), at, at);
    const id = server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test intent', args: {} },
      (w) =>
        server.runtime.services.resourceRegister.intent(w, {
          request_key: 'request_host_1',
          item_id: 'HST-1',
          run_id: 'run_host_1',
          kind: 'worktree',
          host_id: 'host_1',
          receipt_boundary: 'before_use',
          lease_seconds: 3600,
        }),
    ).result.id;
    const hostIntent = await server.request('/api/resource-register/host-intents', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-docket-host-capability': 'host_test_capability_1234567890123456',
      },
      body: JSON.stringify({
        request_key: 'request_host_2',
        item_id: 'HST-1',
        run_id: 'run_host_1',
        kind: 'worktree',
        host_id: 'host_1',
        receipt_boundary: 'before_use',
        lease_seconds: 3600,
      }),
    });
    expect(hostIntent.status).toBe(200);
    expect(((await hostIntent.json()) as { created: boolean }).created).toBe(true);
    const replay = await server.request('/api/resource-register/host-intents', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-docket-host-capability': 'host_test_capability_1234567890123456',
      },
      body: JSON.stringify({
        request_key: 'request_host_2',
        item_id: 'HST-1',
        run_id: 'run_host_1',
        kind: 'worktree',
        host_id: 'host_1',
        receipt_boundary: 'before_use',
        lease_seconds: 3600,
      }),
    });
    expect(((await replay.json()) as { created: boolean }).created).toBe(false);
    const path = `/api/resource-register/${id}/host-receipt`;
    const body = JSON.stringify({
      request_key: 'request_host_1',
      observed_at: at,
      identity: {
        kind: 'worktree',
        host: 'host_1',
        instance: 'instance_1',
        repo: { repo_id: 'repo_1', root: 'approved', relative_path: 'task-lite/repo' },
        worktree: { root: 'approved', relative_path: 'task-lite/worktree' },
      },
    });
    const denied = await server.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(denied.status).toBe(403);
    const accepted = await server.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-docket-host-capability': 'host_test_capability_1234567890123456',
      },
      body,
    });
    expect(accepted.status).toBe(200);
    expect(((await accepted.json()) as { resource: { custody: string } }).resource.custody).toBe(
      'exact',
    );
    db.prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_host_2','HST-1','codex','host-test',0,'open',?,'session',?,?,?)",
    ).run(at, new Date(Date.parse(at) + 3_600_000).toISOString(), at, at);
    server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test transfer', args: {} }, (w) =>
      server.runtime.services.resourceRegister.transfer(w, id, {
        request_key: 'request_transfer_1',
        target_run_id: 'run_host_2',
        lease_seconds: 3600,
      }),
    );
    const failed = await server.request(`/api/resource-register/${id}/host-outcome`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-docket-host-capability': 'host_test_capability_1234567890123456',
      },
      body: JSON.stringify({ request_key: 'request_transfer_1', outcome: 'failed' }),
    });
    expect(failed.status).toBe(200);
    expect(
      ((await failed.json()) as { resource: { pending_transfer_key: string | null } }).resource
        .pending_transfer_key,
    ).toBeNull();
    expect(
      db
        .prepare(
          "SELECT state FROM resource_transfer_requests WHERE request_key = 'request_transfer_1'",
        )
        .get(),
    ).toEqual({ state: 'failed' });
  },
);

it('refuses exact host writes when the capability is not configured', async () => {
  server = createTestServer();
  const result = await server.request('/api/resource-register/rrg_1/host-receipt', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-docket-host-capability': 'host_test_capability_1234567890123456',
    },
    body: '{}',
  });
  expect(result.status).toBe(403);
  expect(await result.text()).not.toContain('host_test_capability_1234567890123456');
});

it.each(['off', 'on'])(
  'holds an active exact row only through the host outcome route in protected mode %s',
  async (mode) => {
    const capability = 'host_test_capability_1234567890123456';
    server = createTestServer({
      env: {
        DOCKET_PROTECTED_MODE: mode,
        DOCKET_HOST_RECEIPT_KEY: capability,
      },
    });
    const at = server.clock.now().toISOString();
    const db = server.runtime.db.sqlite;
    insertProject(server.runtime.db, 'HST');
    insertItem(server.runtime.db, { id: 'HST-1', status: 'progress' });
    db.prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,created_at,updated_at) VALUES ('run_host_1','HST-1','codex','host-test',1,'open',?,'session',?,?,?)",
    ).run(at, new Date(Date.parse(at) + 3_600_000).toISOString(), at, at);
    const id = server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'seed exact container', args: {} },
      (w) => {
        const row = server.runtime.services.resourceRegister.intent(w, {
          request_key: 'request_container_1',
          item_id: 'HST-1',
          run_id: 'run_host_1',
          kind: 'container',
          host_id: 'host_1',
          receipt_boundary: 'before_use',
          lease_seconds: 3600,
        });
        server.runtime.services.resourceRegister.hostReceipt(w, row.id, {
          request_key: 'request_container_1',
          observed_at: at,
          identity: {
            kind: 'container',
            host: 'host_1',
            engine: 'engine_1',
            container_id: 'a'.repeat(64),
            created_at: at,
          },
        });
        return row.id;
      },
    ).result;
    const body = JSON.stringify({ request_key: 'request_container_1', outcome: 'unknown' });
    const client = () =>
      server.request(`/api/resource-register/${id}/outcome`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    const host = () =>
      server.request(`/api/resource-register/${id}/host-outcome`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-docket-host-capability': capability,
        },
        body,
      });
    expect((await client()).status).toBe(mode === 'on' ? 401 : 403);
    const held = await host();
    expect(held.status).toBe(200);
    const row = (await held.json()) as {
      resource: {
        state: string;
        custody: string;
        next_action: string;
        version: number;
        released_at: string | null;
      };
    };
    expect(row.resource).toMatchObject({
      state: 'unknown',
      custody: 'held',
      next_action: 'producer_triage',
      released_at: null,
    });
    expect(((await (await host()).json()) as typeof row).resource.version).toBe(
      row.resource.version,
    );
    expect((await client()).status).toBe(mode === 'on' ? 401 : 403);
    const settlePath = `/api/resource-register/${id}/host-settle`;
    const settleBody = {
      request_key: 'request_container_1',
      observed_at: at,
      proof: {
        result: 'absent',
        identity: {
          kind: 'container',
          host: 'host_1',
          engine: 'engine_1',
          container_id: 'a'.repeat(64),
          created_at: at,
        },
      },
    };
    expect(
      (
        await server.request(settlePath, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(settleBody),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await server.request(settlePath, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-docket-host-capability': 'wrong' },
          body: JSON.stringify(settleBody),
        })
      ).status,
    ).toBe(403);
    const settled = await server.request(settlePath, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-docket-host-capability': capability },
      body: JSON.stringify(settleBody),
    });
    expect(settled.status).toBe(200);
    expect(((await settled.json()) as { resource: { state: string } }).resource.state).toBe(
      'released',
    );
  },
);

it.each([
  ['host_test_capability_1234567890123456', 'wrong_capability_12345678901234567890'],
  ['short_host_key', 'short_host_key'],
])('refuses an invalid host capability (%s)', async (configured, supplied) => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: configured } });
  const result = await server.request('/api/resource-register/coverage/host-observation', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-docket-host-capability': supplied },
    body: '{}',
  });
  expect(result.status).toBe(403);
  expect(await result.text()).not.toContain(configured);
});

it('shows unmatched coverage without inventing a ticket or resource identity', async () => {
  server = createTestServer({
    env: { DOCKET_HOST_RECEIPT_KEY: 'host_test_capability_1234567890123456' },
  });
  const path = '/api/resource-register/coverage/host-observation';
  const body = {
    kind: 'worktree',
    source: 'orca',
    observed_at: server.clock.now().toISOString(),
    complete: true,
    unmatched_count: 2,
    next_actor: 'producer',
  };
  const write = () =>
    server.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-docket-host-capability': 'host_test_capability_1234567890123456',
      },
      body: JSON.stringify(body),
    });
  expect((await write()).status).toBe(200);
  expect((await write()).status).toBe(200);
  const result = await server.request('/api/resource-register/coverage');
  expect(result.status).toBe(200);
  const rows = ((await result.json()) as { rows: Array<Record<string, unknown>> }).rows;
  expect(rows).toHaveLength(6);
  expect(rows.find((row) => row.kind === 'worktree')).toMatchObject({
    held: true,
    unmatched_count: 2,
    complete: true,
    next_actor: 'producer',
  });
  expect(rows.find((row) => row.kind === 'container')).toMatchObject({
    held: true,
    observed_at: null,
    complete: false,
  });
  expect(JSON.stringify(rows)).not.toMatch(/item_id|run_id|C:\\|command|title/);
});

it('holds a complete coverage observation after ten minutes', async () => {
  server = createTestServer({
    env: { DOCKET_HOST_RECEIPT_KEY: 'host_test_capability_1234567890123456' },
  });
  const response = await server.request('/api/resource-register/coverage/host-observation', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-docket-host-capability': 'host_test_capability_1234567890123456',
    },
    body: JSON.stringify({
      kind: 'worktree',
      source: 'orca',
      observed_at: server.clock.now().toISOString(),
      complete: true,
      unmatched_count: 0,
      next_actor: 'producer',
    }),
  });
  expect(response.status).toBe(200);
  const row = async () =>
    (
      (await (await server.request('/api/resource-register/coverage')).json()) as {
        rows: Array<{ kind: string; held: boolean }>;
      }
    ).rows.find((entry) => entry.kind === 'worktree');
  expect((await row())?.held).toBe(false);
  server.clock.advance(11 * 60_000);
  expect((await row())?.held).toBe(true);
});
