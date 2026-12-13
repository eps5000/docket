import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';

const capability = 'host_test_capability_1234567890123456';
let server: TestServer;

beforeEach(() => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: capability } });
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'ready', title: 'Build the thing' });
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id, name, kind, slots, sort) VALUES ('wm_local','This PC','local',2,0)",
    )
    .run();
  server.runtime.db.sqlite
    .prepare(
      "INSERT INTO dispatches (id, project_key, item_id, role, machine_id, agent, state, reason, requested_by, created_at) VALUES ('dp_brief','RCP','RCP-1','implementer','wm_local','codex','queued','Ready','docket',?)",
    )
    .run(server.clock.now().toISOString());
});
afterEach(async () => server.cleanup());

async function request(path: string, lease?: string, host = capability) {
  const response = await server.request(path, {
    headers: {
      ...(host ? { 'x-docket-host-capability': host } : {}),
      ...(lease ? { 'x-docket-dispatch-lease': lease } : {}),
    },
  });
  const text = await response.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { text };
  }
  return { status: response.status, body };
}

async function claim() {
  const response = await server.request('/agent/dispatches/dp_brief/claim', {
    method: 'POST',
    headers: { 'x-docket-host-capability': capability, 'content-type': 'application/json' },
    body: JSON.stringify({ runner_id: 'runner-one', idempotency_key: 'claim-one' }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { lease_token: string }).lease_token;
}

describe('DKT-444 host brief route', () => {
  it('gives the claiming runner a Docket-composed brief for its workspace', async () => {
    const lease = await claim();
    const result = await request(
      '/agent/dispatches/dp_brief/brief?workspace_path=%2Fwork%2FRCP-1&branch=eps5000%2Frcp-1-build',
      lease,
    );
    expect(result.status).toBe(200);
    expect(result.body.brief).toContain('Implementer brief for RCP-1');
    expect(result.body.brief).toContain('Workspace: /work/RCP-1');
    expect(result.body.brief).toContain('Read its current get_context');
    expect(JSON.stringify(result.body)).not.toContain(capability);
    expect(JSON.stringify(result.body)).not.toContain(lease);
  });

  it('refuses another runner, no host capability, and an ended dispatch', async () => {
    const lease = await claim();
    const path =
      '/agent/dispatches/dp_brief/brief?workspace_path=%2Fwork%2FRCP-1&branch=eps5000%2Frcp-1-build';
    expect((await request(path, 'a'.repeat(64))).status).toBe(403);
    expect((await request(path, lease, '')).status).toBe(403);
    server.runtime.db.sqlite
      .prepare("UPDATE dispatches SET state = 'ended' WHERE id = 'dp_brief'")
      .run();
    expect((await request(path, lease)).status).toBe(409);
  });
});
