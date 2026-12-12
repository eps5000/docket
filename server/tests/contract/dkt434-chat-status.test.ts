import { afterEach, describe, expect, it } from 'vitest';
import { startHarness, type ContractHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';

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
      .prepare("SELECT summary FROM events WHERE type = 'chat.updated' ORDER BY seq DESC LIMIT 1")
      .get() as { summary: string };
    expect(audit.summary).toMatch(/agent/i);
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
});
