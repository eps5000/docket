import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer, ORIGIN, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';

const KEY = 'host_test_capability_1234567890123456';
let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
});
async function start() {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'RCP');
}
async function call(method: string, path: string, body?: object, key: string | null = KEY) {
  const r = await server.request(path, {
    method,
    headers: {
      ...(key ? { 'x-docket-host-capability': key } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  return {
    status: r.status,
    data: (r.headers.get('content-type')?.includes('application/json')
      ? JSON.parse(text)
      : { text }) as any,
  };
}
async function send(chat = 'ch_a_RCP', body = 'hello') {
  const row = server.runtime.db.sqlite
    .prepare('SELECT version FROM chats WHERE id = ?')
    .get(chat) as { version: number } | undefined;
  return call('POST', `/api/chats/${chat}/messages`, {
    body,
    expected_version: row?.version ?? 0,
    idempotency_key: `send-${body}`,
  });
}

describe('DKT-426 host turn queue', () => {
  it('waits, claims, appends ordered output to one agent message, registers session and finishes with usage', async () => {
    await start();
    const queued = await send();
    expect(queued.status).toBe(200);
    const id = queued.data.turn.id;
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn.id).toBe(id);
    const claim = await call('POST', `/agent/chats/turns/${id}/claim`, {});
    expect(claim.status).toBe(200);
    expect(claim.data).toMatchObject({
      id,
      chat_id: 'ch_a_RCP',
      scope: 'advisor',
      project_key: 'RCP',
    });
    expect(claim.data.lease_until).toBeTruthy();
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/session`, {
          mcp_session_id: 'mcp-1',
          agent_session_id: 'acp-1',
          agent: 'codex',
        })
      ).data.registered,
    ).toBe(true);
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/output`, {
          sequence: 1,
          text: 'Hello ',
          kind: 'text',
        })
      ).data.ack,
    ).toBe(1);
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/output`, {
          sequence: 1,
          text: 'Hello ',
          kind: 'text',
        })
      ).data.ack,
    ).toBe(1);
    server.clock.advance(500);
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/output`, {
          sequence: 2,
          text: 'world',
          kind: 'text',
        })
      ).data.ack,
    ).toBe(2);
    const messages = (await call('GET', '/api/chats/ch_a_RCP/messages')).data.messages;
    expect(messages.filter((m: any) => m.author === 'agent').map((m: any) => m.body)).toEqual([
      'Hello world',
    ]);
    const finish = await call('POST', `/agent/chats/turns/${id}/finish`, {
      outcome: 'ok',
      usage: { input_tokens: 10, output_tokens: 2 },
      cost_usd: 0.01,
    });
    expect(finish.data.state).toBe('done');
    expect(
      server.runtime.db.sqlite
        .prepare('SELECT usage_json, cost_usd, mcp_session_id FROM chat_turns WHERE id = ?')
        .get(id),
    ).toMatchObject({ cost_usd: 0.01, mcp_session_id: 'mcp-1' });
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn).toBeNull();
  });

  it('refuses absent, wrong and mixed host credentials on every host route', async () => {
    await start();
    const id = (await send()).data.turn.id;
    const routes: [string, string, object?][] = [
      ['GET', '/agent/chats/turns/wait'],
      ['POST', `/agent/chats/turns/${id}/claim`, {}],
      ['POST', `/agent/chats/turns/${id}/session`, {}],
      ['POST', `/agent/chats/turns/${id}/output`, {}],
      ['POST', `/agent/chats/turns/${id}/finish`, {}],
      ['POST', '/agent/chats/runner-heartbeat', {}],
      ['GET', '/agent/chats/ch_a_RCP/seed'],
    ];
    for (const [method, path, body] of routes) {
      expect((await call(method, path, body, null)).status, path).toBe(403);
      expect((await call(method, path, body, 'wrong')).status, path).toBe(403);
      const mixed = await server.request(path, {
        method,
        headers: { 'x-docket-host-capability': KEY, authorization: 'Bearer other' },
        body: body && JSON.stringify(body),
      });
      expect(mixed.status, path).toBe(403);
    }
  });

  it('expires a lease, limits each chat to one running turn and permits other chats concurrently', async () => {
    await start();
    const first = (await send()).data.turn.id;
    expect((await call('POST', `/agent/chats/turns/${first}/claim`, {})).status).toBe(200);
    const queued = (await send('ch_a_RCP', 'second')).data.turn.id;
    expect(queued).not.toBe(first);
    expect((await call('POST', `/agent/chats/turns/${queued}/claim`, {})).status).toBe(409);
    insertProject(server.runtime.db, 'ALT');
    const other = (await send('ch_a_ALT', 'other')).data.turn.id;
    expect((await call('POST', `/agent/chats/turns/${other}/claim`, {})).status).toBe(200);
    server.clock.advance(61_000);
    await call('GET', '/agent/chats/turns/wait');
    expect(
      server.runtime.db.sqlite.prepare('SELECT state FROM chat_turns WHERE id = ?').get(first),
    ).toEqual({ state: 'interrupted' });
    expect((await call('POST', `/agent/chats/turns/${queued}/claim`, {})).status).toBe(200);
  });

  it('keeps turns queued without a runner and retries an interrupted turn once with owner version and key', async () => {
    await start();
    const first = (await send()).data.turn.id;
    expect(
      server.runtime.db.sqlite.prepare('SELECT state FROM chat_turns WHERE id = ?').get(first),
    ).toEqual({ state: 'queued' });
    await call('POST', `/agent/chats/turns/${first}/claim`, {});
    await call('POST', `/agent/chats/turns/${first}/finish`, { outcome: 'interrupted' });
    const version = (
      server.runtime.db.sqlite.prepare("SELECT version FROM chats WHERE id = 'ch_a_RCP'").get() as {
        version: number;
      }
    ).version;
    const body = { expected_version: version, idempotency_key: 'retry-1' };
    const retry = await call('POST', `/api/chats/ch_a_RCP/turns/${first}/retry`, body);
    expect(retry.status).toBe(200);
    expect(retry.data.turn.state).toBe('queued');
    expect(
      (await call('POST', `/api/chats/ch_a_RCP/turns/${first}/retry`, body)).data.turn.id,
    ).toBe(retry.data.turn.id);
    await call('POST', `/agent/chats/turns/${first}/claim`, {});
    await call('POST', `/agent/chats/turns/${first}/finish`, { outcome: 'interrupted' });
    const nextVersion = (
      server.runtime.db.sqlite.prepare("SELECT version FROM chats WHERE id = 'ch_a_RCP'").get() as {
        version: number;
      }
    ).version;
    expect(
      (
        await call('POST', `/api/chats/ch_a_RCP/turns/${first}/retry`, {
          expected_version: nextVersion,
          idempotency_key: 'retry-2',
        })
      ).status,
    ).toBe(409);
  });

  it('stores project settings, runner agents and usage-limit wait state; project deletion cascades', async () => {
    await start();
    const settings = {
      agent: 'codex',
      model: 'default',
      fallback: ['claude'],
      access: 'full',
      wakes_per_hour: 6,
      expected_version: 0,
      idempotency_key: 'settings-1',
    };
    expect((await call('PUT', '/api/projects/RCP/chat-settings', settings)).status).toBe(200);
    const heartbeat = await call('POST', '/agent/chats/runner-heartbeat', {
      version: '1.0',
      agents: [
        { name: 'codex', state: 'configured', version: '1.0' },
        { name: 'claude', state: 'signed_out', version: '2.0' },
      ],
    });
    expect(heartbeat.status).toBe(200);
    const served = await call('GET', '/agent/chats/projects/RCP/settings');
    expect(served.data.settings).toMatchObject({
      agent: 'codex',
      model: 'default',
      fallback: ['claude'],
      access: 'full',
      wakes_per_hour: 6,
    });
    expect(served.data.runner.agents[0].name).toBe('codex');
    const id = (await send()).data.turn.id;
    await call('POST', `/agent/chats/turns/${id}/claim`, {});
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/finish`, {
          outcome: 'usage_limit',
          agent: 'codex',
          reset_at: '2026-11-15T00:00:00.000Z',
        })
      ).data.state,
    ).toBe('waiting');
    const read = await call('GET', '/api/projects/RCP/chats/advisor');
    expect(read.data.chat.status).toBe('waiting');
    expect(read.data.chat.wait_reason).toContain('codex');
    expect((await call('DELETE', '/api/projects/RCP', { confirm_key: 'RCP' })).status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM chat_settings WHERE project_key = 'RCP'")
        .get(),
    ).toEqual({ n: 0 });
  });
});
