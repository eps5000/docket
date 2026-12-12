import { afterEach, describe, expect, it } from 'vitest';
import { startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, PROTECTED_MODE, parseSetCookies } from '../integration/harness.js';

const HOST_KEY = 'dkt434_test_host_capability_1234567890';
type TestData = {
  chat: { id: string; agent: string | null; version: number };
  unread_count: number;
  error?: { code: string };
};
let harness: ContractHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function start() {
  harness = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: HOST_KEY } });
  return harness.server;
}

async function request(method: string, path: string, body?: object, host = false) {
  const response = await harness!.server.app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(host ? { 'x-docket-host-capability': HOST_KEY } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    data: (response.headers.get('content-type')?.includes('application/json')
      ? JSON.parse(text)
      : {}) as TestData,
  };
}

const chatId = 'ch_e_RCP-1';

describe('DKT-434 chat status and owner signals', () => {
  it('selects a working agent on an existing chat with version and idempotency guards', async () => {
    const server = await start();
    expect(
      (
        await request(
          'POST',
          '/agent/chats/runner-heartbeat',
          {
            version: 'test',
            agents: [{ name: 'codex', state: 'configured' }],
          },
          true,
        )
      ).status,
    ).toBe(200);
    const send = await request('POST', `/api/chats/${chatId}/messages`, {
      body: 'First',
      expected_version: 0,
      idempotency_key: 'first',
    });
    expect(send.status).toBe(200);
    const select = {
      agent: 'codex',
      expected_version: send.data.chat.version,
      idempotency_key: 'select-codex',
    };
    const first = await request('PUT', `/api/chats/${chatId}/agent`, select);
    expect(first.status).toBe(200);
    expect(first.data.chat.agent).toBe('codex');
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT agent FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
        .get(chatId),
    ).toEqual({ agent: 'codex' });
    expect((await request('PUT', `/api/chats/${chatId}/agent`, select)).data.chat.version).toBe(
      first.data.chat.version,
    );
    expect(
      (
        await request('PUT', `/api/chats/${chatId}/agent`, {
          agent: 'codex',
          expected_version: 0,
          idempotency_key: 'stale',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request('PUT', `/api/chats/${chatId}/agent`, {
          agent: 'missing',
          expected_version: first.data.chat.version,
          idempotency_key: 'missing',
        })
      ).status,
    ).toBe(400);
    const audit = server.runtime.db.sqlite
      .prepare(
        "SELECT summary, data FROM events WHERE type = 'chat.updated' ORDER BY seq DESC LIMIT 1",
      )
      .get() as { summary: string; data: string };
    expect(audit.summary).toMatch(/agent/i);
    expect(JSON.parse(audit.data)).toMatchObject({
      chat: { old: { agent: null }, new: { agent: 'codex' } },
    });
  });

  it('changes an already selected agent on its queued turn', async () => {
    const server = await start();
    await request(
      'POST',
      '/agent/chats/runner-heartbeat',
      {
        version: 'test',
        agents: [
          { name: 'codex', state: 'ready' },
          { name: 'claude', state: 'ready' },
        ],
      },
      true,
    );
    const send = await request('POST', `/api/chats/${chatId}/messages`, {
      body: 'First',
      agent: 'claude',
      expected_version: 0,
      idempotency_key: 'first-claude',
    });
    expect(send.status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT agent FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
        .get(chatId),
    ).toEqual({ agent: 'claude' });
    const selected = await request('PUT', `/api/chats/${chatId}/agent`, {
      agent: 'codex',
      expected_version: send.data.chat.version,
      idempotency_key: 'select-after-queued',
    });
    expect(selected.status).toBe(200);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT agent FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
        .get(chatId),
    ).toEqual({ agent: 'codex' });
  });

  it('counts only later agent replies and clears only messages actually opened', async () => {
    const server = await start();
    const send = await request('POST', `/api/chats/${chatId}/messages`, {
      body: 'Question',
      expected_version: 0,
      idempotency_key: 'question',
    });
    expect(send.status).toBe(200);
    const db = server.runtime.db.sqlite;
    const insert = db.prepare(
      "INSERT INTO chat_messages (id, chat_id, author, turn_id, kind, body, created_at) VALUES (?, ?, ?, NULL, 'text', ?, ?)",
    );
    insert.run('cm_reply1', chatId, 'agent', 'First reply', '2026-12-12T10:00:00Z');
    const before = await request('GET', `/api/chats/${chatId}/status`);
    expect(before.status).toBe(200);
    expect(before.data.unread_count).toBe(1);
    const read = await request('POST', `/api/chats/${chatId}/read`, {
      message_id: 'cm_reply1',
      expected_version: before.data.chat.version,
      idempotency_key: 'read-first',
    });
    expect(read.status).toBe(200);
    const audit = db
      .prepare("SELECT data FROM events WHERE type = 'chat.updated' ORDER BY seq DESC LIMIT 1")
      .get() as { data: string };
    expect(JSON.parse(audit.data)).toMatchObject({
      chat: { old: { last_read_message_id: null }, new: { last_read_message_id: 'cm_reply1' } },
    });
    expect((await request('GET', `/api/chats/${chatId}/status`)).data.unread_count).toBe(0);
    insert.run('cm_reply2', chatId, 'agent', 'Second reply', '2026-12-12T10:01:00Z');
    expect((await request('GET', `/api/chats/${chatId}/status`)).data.unread_count).toBe(1);
    expect(
      (
        await request('POST', `/api/chats/${chatId}/read`, {
          message_id: 'cm_reply1',
          expected_version: read.data.chat.version,
          idempotency_key: 'read-old',
        })
      ).status,
    ).toBe(200);
    expect((await request('GET', `/api/chats/${chatId}/status`)).data.unread_count).toBe(1);
    expect(
      (
        await request('POST', `/api/chats/${chatId}/read`, {
          message_id: 'cm_other',
          expected_version: read.data.chat.version,
          idempotency_key: 'read-foreign',
        })
      ).status,
    ).toBe(400);
  });

  it('resolves concurrent owner reads by version and keeps the reply read', async () => {
    const server = await start();
    const send = await request('POST', `/api/chats/${chatId}/messages`, {
      body: 'Question',
      expected_version: 0,
      idempotency_key: 'concurrent-question',
    });
    expect(send.status).toBe(200);
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO chat_messages (id, chat_id, author, turn_id, kind, body, created_at) VALUES (?, ?, 'agent', NULL, 'text', ?, ?)",
      )
      .run('cm_concurrent', chatId, 'Reply', '2026-12-12T10:00:00Z');
    const body = { message_id: 'cm_concurrent', expected_version: send.data.chat.version };
    const results = await Promise.all([
      request('POST', `/api/chats/${chatId}/read`, { ...body, idempotency_key: 'tab-one' }),
      request('POST', `/api/chats/${chatId}/read`, { ...body, idempotency_key: 'tab-two' }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect((await request('GET', `/api/chats/${chatId}/status`)).data.unread_count).toBe(0);
  });

  it('requires an owner session for status, agent selection and mark read', async () => {
    harness = await startHarness({ env: { ...PROTECTED_MODE, DOCKET_HOST_RECEIPT_KEY: HOST_KEY } });
    const server = harness.server;
    for (const [method, path, body] of [
      ['GET', `/api/chats/${chatId}/status`, undefined],
      [
        'PUT',
        `/api/chats/${chatId}/agent`,
        { agent: 'codex', expected_version: 0, idempotency_key: 'no-owner-agent' },
      ],
      [
        'POST',
        `/api/chats/${chatId}/read`,
        { message_id: 'cm_reply', expected_version: 0, idempotency_key: 'no-owner-read' },
      ],
    ] as const) {
      const response = await server.request(path, {
        method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${server.runtime.secrets.agentToken()}`,
        },
        body: body && JSON.stringify(body),
      });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    const unlock = await server.request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: server.runtime.secrets.ownerKey() }),
    });
    expect(unlock.status).toBe(200);
    const cookies = parseSetCookies(unlock);
    const owner = await server.request(`/api/chats/${chatId}/status`, {
      headers: {
        cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      },
    });
    expect(owner.status).toBe(200);
  });
});
