import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
type Reply = { dispatch?: Record<string, unknown> | null; lease_token?: string; messages?: { id: string; body: string }[]; [key: string]: unknown };
let server: TestServer;
let request = 0;

beforeEach(() => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'ready' });
  server.runtime.db.sqlite
    .prepare("INSERT INTO worker_machines (id, name, kind, slots, sort) VALUES ('wm_test','This PC','local',2,0)")
    .run();
  server.runtime.db.sqlite
    .prepare("INSERT INTO dispatches (id, project_key, item_id, role, machine_id, agent, state, reason, requested_by, created_at) VALUES ('dp_test','RCP','RCP-1','implementer','wm_test','codex','queued','Ready','docket',?)")
    .run(server.clock.now().toISOString());
});
afterEach(async () => server.cleanup());

async function call(method: string, path: string, body?: object, lease?: string, key = capability) {
  const response = await server.request(path, {
    method,
    headers: {
      ...(key ? { 'x-docket-host-capability': key } : {}),
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify({ idempotency_key: `dispatch-${++request}`, ...body }),
  });
  const text = await response.text();
  let data: Reply = {};
  try { data = JSON.parse(text) as Reply; } catch { data = { text }; }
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
      id: 'dp_test', item_id: 'RCP-1', machine_id: 'wm_test', agent: 'codex',
    });
    const lease = await claim();
    expect((await call('POST', '/agent/dispatches/dp_test/claim', { runner_id: 'other' })).status).toBe(409);
    expect((await call('GET', '/agent/dispatches/wait')).data.dispatch).toBeNull();
    expect((await call('POST', '/agent/dispatches/dp_test/state', { state: 'working', reason: 'Agent started' }, lease)).status).toBe(200);
    expect((await call('POST', '/agent/dispatches/dp_test/output', { sequence: 1, text: 'ready', observed_at: server.clock.now().toISOString() }, lease)).status).toBe(200);
    expect((await call('POST', '/agent/dispatches/dp_test/session', { agent: 'codex', model: 'test', acp_session_id: 'acp-1', run_id: null }, lease)).status).toBe(200);
    expect((await call('POST', '/agent/dispatches/dp_test/end', { outcome: 'ended', reason: 'Run finished', observed_at: server.clock.now().toISOString() }, lease)).status).toBe(200);
    expect(server.runtime.db.sqlite.prepare("SELECT state, end_reason, last_output FROM dispatches WHERE id = 'dp_test'").get()).toMatchObject({ state: 'ended', end_reason: 'Run finished', last_output: 'ready' });
    expect(server.runtime.db.sqlite.prepare("SELECT count(*) AS n FROM worker_sessions WHERE dispatch_id = 'dp_test'").get()).toEqual({ n: 1 });
    expect(server.runtime.db.sqlite.prepare("SELECT count(*) AS n FROM events WHERE type = 'worker.updated'").get()).toEqual({ n: 5 });
  });

  it('refuses every host route without the capability, requires the claim lease, and masks and caps output', async () => {
    const paths: [string, string, object?][] = [
      ['GET', '/agent/dispatches/wait'],
      ['POST', '/agent/dispatches/dp_test/claim', { runner_id: 'primary' }],
      ['POST', '/agent/dispatches/dp_test/state', {}],
      ['POST', '/agent/dispatches/dp_test/output', {}],
      ['POST', '/agent/dispatches/dp_test/session', {}],
      ['POST', '/agent/dispatches/dp_test/end', {}],
      ['POST', '/agent/workers/heartbeat', {}],
      ['GET', '/agent/dispatches/dp_test/messages'],
      ['POST', '/agent/boxes/events', {}],
    ];
    for (const [method, path, body] of paths) {
      expect((await call(method, path, body, undefined, '')).status, path).toBe(403);
      expect((await call(method, path, body, undefined, 'wrong')).status, path).toBe(403);
    }
    const lease = await claim();
    expect((await call('POST', '/agent/dispatches/dp_test/state', { state: 'working' })).status).toBe(403);
    expect((await call('POST', '/agent/dispatches/dp_test/state', { state: 'working' }, 'wrong')).status).toBe(403);
    const output = await call('POST', '/agent/dispatches/dp_test/output', {
      sequence: 1,
      text: 'api_key=sk-abcdefghijklmnopqrstuvwxyz1234567890\n' + 'x'.repeat(40000),
      observed_at: server.clock.now().toISOString(),
    }, lease);
    expect(output.status).toBe(200);
    const stored = server.runtime.db.sqlite.prepare("SELECT last_output FROM dispatches WHERE id = 'dp_test'").get() as { last_output: string };
    expect(stored.last_output).toContain('[redacted]');
    expect(stored.last_output).toContain('[cut to 32 KB]');
    expect(stored.last_output).not.toContain('abcdefghijklmnopqrstuvwxyz1234567890');
    expect(Buffer.byteLength(stored.last_output)).toBeLessThanOrEqual(32768);
    expect((await call('POST', '/agent/dispatches/dp_test/output', { sequence: 1, text: 'different' }, lease)).status).toBe(409);
  });

  it('records machine and worker heartbeat facts and acknowledges messages exactly once', async () => {
    const lease = await claim();
    const beat = await call('POST', '/agent/workers/heartbeat', {
      runner_id: 'primary',
      machines: [{ id: 'wm_test', state: 'ready', facts: { free_memory_mb: 4096, load: 0.2, version: '22.12' } }],
      workers: [{ dispatch_id: 'dp_test', lease_token: lease, process_state: 'alive', turn_state: 'running', last_output: 'Working', last_output_at: server.clock.now().toISOString() }],
    });
    expect(beat.status).toBe(200);
    expect(server.runtime.db.sqlite.prepare("SELECT state, facts_json FROM worker_machines WHERE id = 'wm_test'").get()).toMatchObject({ state: 'ready', facts_json: expect.stringContaining('4096') });
    expect(server.runtime.db.sqlite.prepare("SELECT last_output FROM dispatches WHERE id = 'dp_test'").get()).toEqual({ last_output: 'Working' });
    server.runtime.db.sqlite.prepare("INSERT INTO worker_messages (id, dispatch_id, `from`, body, state, created_at) VALUES ('msg_one','dp_test','producer','Please check','queued',?)").run(server.clock.now().toISOString());
    expect((await call('GET', '/agent/dispatches/dp_test/messages', undefined, lease)).data.messages).toMatchObject([{ id: 'msg_one', body: 'Please check' }]);
    expect((await call('GET', '/agent/dispatches/dp_test/messages?ack=msg_one', undefined, lease)).data.messages).toEqual([]);
    expect((await call('GET', '/agent/dispatches/dp_test/messages', undefined, lease)).data.messages).toEqual([]);
    expect(server.runtime.db.sqlite.prepare("SELECT state FROM worker_messages WHERE id = 'msg_one'").get()).toEqual({ state: 'delivered' });
  });
});
