import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer, parseSetCookies, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';
import { queueTurn } from '../../src/domain/chat-turns.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { chatHostClaimResponse } from '@docket/shared';

const KEY = 'host_test_capability_1234567890123456';
type TestData = {
  turn: { id: string; state: string; agent: string };
  chat: {
    id: string;
    status: string;
    wait_reason: string;
    retry_turn_id?: string | null;
    version: number;
  };
  messages: { author: string; kind: string; body: string }[];
  message: { id: string; body: string };
  ack: number;
  state: string;
  registered: boolean;
  renewed: boolean;
  lease_until: string;
  lease_token: string;
  output_sequence: number;
  owner_messages: { id: string; body: string }[];
  repository: string | null;
  main_branch: string;
  project_name: string;
  access: string;
  agent: string;
  settings: object;
  runner: { agents: { name: string }[] };
};
let server: TestServer;
let leases = new Map<string, string>();
afterEach(async () => {
  if (server) await server.cleanup();
});
async function start() {
  leases = new Map();
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'RCP');
  await call('POST', '/agent/chats/runner-heartbeat', {
    version: 'test',
    agents: [{ name: 'codex', state: 'configured' }],
  });
}
async function call(
  method: string,
  path: string,
  body?: object,
  key: string | null = KEY,
  leaseOverride: string | null = null,
) {
  if (body && /\/agent\/chats\/turns\/ct_[^/]+\/(claim|finish)$/.test(path))
    body = { idempotency_key: `test-${path}`, ...body };
  const turnId = /\/agent\/chats\/turns\/(ct_[^/]+)\/(session|renew|output|finish)$/.exec(
    path,
  )?.[1];
  const leaseToken = leaseOverride ?? (turnId && leases.get(turnId));
  const r = await server.request(path, {
    method,
    headers: {
      ...(key ? { 'x-docket-host-capability': key } : {}),
      ...(leaseToken ? { 'x-docket-turn-lease': leaseToken } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await r.text();
  const result = {
    status: r.status,
    data: (r.headers.get('content-type')?.includes('application/json')
      ? JSON.parse(text)
      : { text }) as TestData,
  };
  const claimedId = /\/agent\/chats\/turns\/(ct_[^/]+)\/claim$/.exec(path)?.[1];
  if (claimedId && result.status === 200 && result.data.lease_token)
    leases.set(claimedId, result.data.lease_token);
  return result;
}
async function send(chat = 'ch_a_RCP', body = 'hello') {
  const row = server.runtime.db.sqlite
    .prepare('SELECT version FROM chats WHERE id = ?')
    .get(chat) as { version: number } | undefined;
  return call('POST', `/api/chats/${chat}/messages`, {
    body,
    agent: 'codex',
    expected_version: row?.version ?? 0,
    idempotency_key: `send-${body}`,
  });
}

describe('DKT-426 host turn queue', () => {
  it('renews only a live turn held by the current host lease', async () => {
    await start();
    const id = (await send()).data.turn.id;
    const claimed = await call('POST', `/agent/chats/turns/${id}/claim`, {});
    expect(claimed.status).toBe(200);
    expect(
      (await call('POST', `/agent/chats/turns/${id}/renew`, {}, KEY, 'wrong-token')).status,
    ).toBe(403);
    const firstExpiry = claimed.data.lease_until;
    server.clock.advance(6 * 60_000);
    const renewed = await call('POST', `/agent/chats/turns/${id}/renew`, {});
    expect(renewed.status).toBe(200);
    expect(renewed.data.renewed).toBe(true);
    const nextExpiry = server.runtime.db.sqlite
      .prepare('SELECT lease_until FROM chat_turns WHERE id = ?')
      .get(id) as { lease_until: string };
    expect(nextExpiry.lease_until > firstExpiry).toBe(true);
    expect((await call('POST', `/agent/chats/turns/${id}/finish`, { outcome: 'ok' })).status).toBe(
      200,
    );
    expect((await call('POST', `/agent/chats/turns/${id}/renew`, {})).status).toBe(409);
    insertProject(server.runtime.db, 'ALT');
    const later = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.chat-turn', args: {} },
      (w) => queueTurn(w, 'ch_a_ALT', {}, { agent: 'codex' }),
    ).result.id;
    expect((await call('POST', `/agent/chats/turns/${later}/claim`, {})).status).toBe(200);
    server.clock.advance(10 * 60_000 + 1);
    expect((await call('POST', `/agent/chats/turns/${later}/renew`, {})).status).toBe(409);
  });

  it('offers the next queued chat after a busy turn cursor', async () => {
    await start();
    insertProject(server.runtime.db, 'ALT');
    const first = (await send('ch_a_RCP', 'first')).data.turn.id;
    const second = (await send('ch_a_ALT', 'second')).data.turn.id;
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn.id).toBe(first);
    expect((await call('GET', `/agent/chats/turns/wait?after=${first}`)).data.turn.id).toBe(second);
  });

  it('replays an identical session registration after a lost response without changing versions or audit', async () => {
    await start();
    const id = (await send()).data.turn.id;
    expect((await call('POST', `/agent/chats/turns/${id}/claim`, {})).status).toBe(200);
    const binding = {
      mcp_session_id: 'mcp-lost-response',
      agent_session_id: 'acp-lost-response',
      agent: 'codex',
    };
    expect((await call('POST', `/agent/chats/turns/${id}/session`, binding)).status).toBe(200);
    const before = server.runtime.db.sqlite
      .prepare('SELECT version, lease_until FROM chat_turns WHERE id = ?')
      .get(id);
    const chatBefore = server.runtime.db.sqlite
      .prepare("SELECT version, agent_session_id, session_agent FROM chats WHERE id = 'ch_a_RCP'")
      .get();
    const auditBefore = server.runtime.db.sqlite
      .prepare(
        "SELECT count(*) AS count FROM events WHERE type = 'chat.updated' AND project_key = 'RCP'",
      )
      .get();
    server.clock.advance(1000);
    expect((await call('POST', `/agent/chats/turns/${id}/session`, binding)).data.registered).toBe(
      true,
    );
    expect(
      server.runtime.db.sqlite
        .prepare('SELECT version, lease_until FROM chat_turns WHERE id = ?')
        .get(id),
    ).toEqual(before);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT version, agent_session_id, session_agent FROM chats WHERE id = 'ch_a_RCP'")
        .get(),
    ).toEqual(chatBefore);
    expect(
      server.runtime.db.sqlite
        .prepare(
          "SELECT count(*) AS count FROM events WHERE type = 'chat.updated' AND project_key = 'RCP'",
        )
        .get(),
    ).toEqual(auditBefore);
  });

  it('fences session, output and finish to the winning claim lease', async () => {
    await start();
    const id = (await send()).data.turn.id;
    const path = `/agent/chats/turns/${id}`;
    const won = await call('POST', `${path}/claim`, { idempotency_key: 'winner' });
    expect(won.data.lease_token).toMatch(/^[a-f0-9]{64}$/);
    const stored = server.runtime.db.sqlite
      .prepare('SELECT lease_token_hash FROM chat_turns WHERE id = ?')
      .get(id) as { lease_token_hash: string };
    expect(stored.lease_token_hash).not.toBe(won.data.lease_token);
    expect((await call('POST', `${path}/claim`, { idempotency_key: 'loser' })).status).toBe(409);
    expect(
      (
        await call(
          'POST',
          `${path}/session`,
          {
            mcp_session_id: 'mcp-loser',
            agent_session_id: 'acp-loser',
            agent: 'codex',
          },
          KEY,
          '0'.repeat(64),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          'POST',
          `${path}/output`,
          {
            sequence: 1,
            text: 'loser',
            kind: 'text',
          },
          KEY,
          '0'.repeat(64),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          'POST',
          `${path}/finish`,
          {
            outcome: 'failed',
            idempotency_key: 'loser-finish',
          },
          KEY,
          '0'.repeat(64),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call('POST', `${path}/output`, {
          sequence: 1,
          text: 'winner',
          kind: 'text',
        })
      ).status,
    ).toBe(200);
  });

  it('claims read_docket settings with read access and keeps tool lines separate', async () => {
    await start();
    expect(
      (
        await call('PUT', '/api/projects/RCP/chat-settings', {
          agent: 'codex',
          model: null,
          fallback: [],
          access: 'read_docket',
          wakes_per_hour: 6,
          expected_version: 0,
          idempotency_key: 'read-setting',
        })
      ).status,
    ).toBe(200);
    const id = (await send()).data.turn.id;
    const path = `/agent/chats/turns/${id}`;
    const claimed = await call('POST', `${path}/claim`, {});
    expect(claimed.data.access).toBe('read');
    expect(
      (await call('POST', `${path}/output`, { sequence: 1, text: 'hello', kind: 'text' })).status,
    ).toBe(200);
    server.clock.advance(500);
    expect(
      (
        await call('POST', `${path}/output`, {
          sequence: 2,
          text: 'used tool read_file',
          kind: 'line',
        })
      ).status,
    ).toBe(200);
    server.clock.advance(500);
    expect(
      (await call('POST', `${path}/output`, { sequence: 3, text: 'world', kind: 'text' })).status,
    ).toBe(200);
    const messages = (await call('GET', '/api/chats/ch_a_RCP/messages')).data.messages;
    expect(messages.filter((m) => m.kind === 'line').map((m) => m.body)).toEqual([
      'used tool read_file',
    ]);
    expect(
      messages
        .filter((m) => m.author === 'agent')
        .reverse()
        .map((m) => [m.kind, m.body]),
    ).toEqual([
      ['text', 'hello'],
      ['line', 'used tool read_file'],
      ['text', 'world'],
    ]);
  });
  it('replays lost claim and finish responses by key and rejects a changed replay', async () => {
    await start();
    const id = (await send()).data.turn.id;
    const path = `/agent/chats/turns/${id}`;
    const claim = await call('POST', `${path}/claim`, { idempotency_key: 'claim-lost' });
    expect(claim.status).toBe(200);
    expect(await call('POST', `${path}/claim`, { idempotency_key: 'claim-lost' })).toEqual(claim);
    const finish = await call('POST', `${path}/finish`, {
      outcome: 'ok',
      idempotency_key: 'finish-lost',
    });
    expect(finish.status).toBe(200);
    expect(
      await call('POST', `${path}/finish`, { outcome: 'ok', idempotency_key: 'finish-lost' }),
    ).toEqual(finish);
    expect(
      (
        await call(
          'POST',
          `${path}/finish`,
          { outcome: 'ok', idempotency_key: 'finish-lost' },
          KEY,
          '',
        )
      ).status,
    ).toBe(403);
    expect(
      (await call('POST', `${path}/finish`, { outcome: 'failed', idempotency_key: 'finish-lost' }))
        .status,
    ).toBe(400);
  });

  it('lets only one of two distinct simultaneous claims take the same turn', async () => {
    await start();
    const id = (await send()).data.turn.id;
    const path = `/agent/chats/turns/${id}/claim`;
    const results = await Promise.all([
      call('POST', path, { idempotency_key: 'runner-a' }),
      call('POST', path, { idempotency_key: 'runner-b' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('bounds host request bodies before JSON parsing', async () => {
    await start();
    const id = (await send()).data.turn.id;
    const huge = await server.request(`/agent/chats/turns/${id}/claim`, {
      method: 'POST',
      headers: { 'x-docket-host-capability': KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ junk: 'x'.repeat(70_000) }),
    });
    expect(huge.status).toBe(413);
    expect((await call('POST', `/agent/chats/turns/${id}/claim`, {})).status).toBe(200);
  });

  it('rejects unavailable owner-selected agents and usage limits without a reset time', async () => {
    await start();
    const unavailable = await call('POST', '/api/chats/ch_a_RCP/messages', {
      body: 'pick another',
      agent: 'missing',
      expected_version: 0,
      idempotency_key: 'missing-agent',
    });
    expect(unavailable.status).toBe(400);
    const id = (await send()).data.turn.id;
    await call('POST', `/agent/chats/turns/${id}/claim`, {});
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/finish`, {
          outcome: 'usage_limit',
          agent: 'codex',
        })
      ).status,
    ).toBe(400);
  });

  it('hides a stale wait reason after a new turn is queued and audits output message IDs', async () => {
    await start();
    const id = (await send()).data.turn.id;
    await call('POST', `/agent/chats/turns/${id}/claim`, {});
    await call('POST', `/agent/chats/turns/${id}/output`, {
      sequence: 1,
      text: 'hello',
      kind: 'text',
    });
    const event = server.runtime.db.sqlite
      .prepare("SELECT data FROM events WHERE type = 'chat.updated' ORDER BY seq DESC LIMIT 1")
      .get() as { data: string };
    const message = JSON.parse(event.data).message;
    expect(message.new.id).toMatch(/^cm_/);
    expect(message.new.turn_id).toBe(id);
    await call('POST', `/agent/chats/turns/${id}/finish`, {
      outcome: 'usage_limit',
      agent: 'codex',
      reset_at: '2026-11-15T00:00:00.000Z',
    });
    expect((await call('GET', '/api/projects/RCP/chats/advisor')).data.chat.wait_reason).toContain(
      'codex',
    );
    await send('ch_a_RCP', 'next');
    const read = await call('GET', '/api/projects/RCP/chats/advisor');
    expect(read.data.chat.status).toBe('queued');
    expect(read.data.chat.wait_reason).toBeNull();
  });

  it('separates owner and host credentials in protected mode', async () => {
    server = createTestServer({
      env: { DOCKET_PROTECTED_MODE: 'on', DOCKET_HOST_RECEIPT_KEY: KEY },
    });
    insertProject(server.runtime.db, 'RCP');
    const unlocked = await server.request('/api/session/unlock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
      body: JSON.stringify({ key: server.runtime.secrets.ownerKey() }),
    });
    expect(unlocked.status).toBe(200);
    const cookies = parseSetCookies(unlocked);
    const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
    expect((await call('GET', '/agent/chats/turns/wait', undefined, null)).status).toBe(403);
    expect((await server.request('/agent/chats/turns/wait', { headers: { cookie } })).status).toBe(
      403,
    );
    expect((await call('GET', '/agent/chats/turns/wait')).status).toBe(200);
    const owner = await server.request('/api/projects/RCP/chats/advisor', {
      headers: { 'x-docket-host-capability': KEY },
    });
    expect(owner.status).toBe(401);
    expect(
      (await server.request('/api/projects/RCP/chats/advisor', { headers: { cookie } })).status,
    ).toBe(200);
  });
  it('exports queueTurn for a new chat and joins later triggers without a second queued turn', async () => {
    await start();
    const first = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.queue', args: {} },
      (w) => queueTurn(w, 'ch_a_RCP', { type: 'wake', reason: 'first' }),
    ).result;
    const second = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.queue', args: {} },
      (w) => queueTurn(w, 'ch_a_RCP', { type: 'wake', reason: 'second' }),
    ).result;
    expect(second.id).toBe(first.id);
    expect(JSON.parse(second.trigger_json)).toEqual([
      { type: 'wake', reason: 'first', chat_role: 'advisor' },
      { type: 'wake', reason: 'second', chat_role: 'advisor' },
    ]);
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn).toBeNull();
  });
  it('returns each queued owner message body with the claimed turn', async () => {
    await start();
    server.runtime.db.sqlite
      .prepare("UPDATE projects SET main_branch = 'trunk' WHERE key = 'RCP'")
      .run();
    server.runtime.db.sqlite
      .prepare(
        "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', 'owner/recipe', 'warn', '2026-01-01', '2026-01-01')",
      )
      .run();
    const first = await send('ch_a_RCP', 'first owner words');
    const second = await send('ch_a_RCP', 'second owner words');
    expect(second.data.turn.id).toBe(first.data.turn.id);
    const claim = await call('POST', `/agent/chats/turns/${first.data.turn.id}/claim`, {});
    expect(chatHostClaimResponse.safeParse(claim.data).success).toBe(true);
    expect(claim.data.repository).toBe('owner/recipe');
    expect(claim.data.main_branch).toBe('trunk');
    expect(claim.data.project_name).toBeTruthy();
    expect(claim.data.owner_messages.map((message) => message.body)).toEqual([
      'first owner words',
      'second owner words',
    ]);
    expect(
      chatHostClaimResponse.safeParse({
        ...claim.data,
        owner_messages: Array(31).fill(claim.data.owner_messages[0]),
      }).success,
    ).toBe(false);
    expect(
      chatHostClaimResponse.safeParse({
        ...claim.data,
        owner_messages: [{ ...claim.data.owner_messages[0], body: 'x'.repeat(32769) }],
      }).success,
    ).toBe(false);
  });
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
      owner_messages: [{ body: 'hello' }],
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
          sequence: 2,
          text: 'too soon',
          kind: 'text',
        })
      ).status,
    ).toBe(409);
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
    expect(messages.filter((m) => m.author === 'agent').map((m) => m.body)).toEqual([
      'Hello world',
    ]);
    expect(
      (
        await call('POST', `/agent/chats/turns/${id}/finish`, {
          outcome: 'ok',
          usage: { private_text: 'must not be stored' },
        })
      ).status,
    ).toBe(400);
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
      ['GET', '/agent/chats/projects/RCP/settings'],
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
    server.clock.advance(10 * 60_000 + 1);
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
    expect(retry.data.turn.id).not.toBe(first);
    expect(
      (await call('POST', `/api/chats/ch_a_RCP/turns/${first}/retry`, body)).data.turn.id,
    ).toBe(retry.data.turn.id);
    expect(
      (
        await call('POST', `/agent/chats/turns/${first}/claim`, {
          idempotency_key: 'different-runner',
        })
      ).status,
    ).toBe(409);
    await call('POST', `/agent/chats/turns/${retry.data.turn.id}/claim`, {});
    await call('POST', `/agent/chats/turns/${retry.data.turn.id}/finish`, {
      outcome: 'interrupted',
    });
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
    expect(
      (
        await call('POST', `/api/chats/ch_a_RCP/turns/${retry.data.turn.id}/retry`, {
          expected_version: nextVersion,
          idempotency_key: 'retry-3',
        })
      ).status,
    ).toBe(409);
  });

  it('marks only the latest interrupted turn retryable and replays owner words stopped before claim', async () => {
    await start();
    const sent = await send('ch_a_RCP', 'words before claim');
    const first = sent.data.turn.id;
    expect(
      (
        await call('POST', '/api/chats/ch_a_RCP/stop', {
          expected_version: sent.data.chat.version,
          idempotency_key: 'stop-before-claim',
        })
      ).status,
    ).toBe(200);
    const status = await call('GET', '/api/chats/ch_a_RCP/status');
    expect(status.data.chat.retry_turn_id).toBe(first);
    const retry = await call('POST', `/api/chats/ch_a_RCP/turns/${first}/retry`, {
      expected_version: status.data.chat.version,
      idempotency_key: 'retry-before-claim',
    });
    expect(retry.status).toBe(200);
    expect((await call('GET', '/api/chats/ch_a_RCP/status')).data.chat.retry_turn_id).toBeNull();
    const claim = await call('POST', `/agent/chats/turns/${retry.data.turn.id}/claim`, {});
    expect(claim.data.owner_messages).toEqual([
      { id: sent.data.message.id, body: 'words before claim' },
    ]);
  });

  it('replays both owner messages when retrying a claimed interrupted turn', async () => {
    await start();
    const first = await send('ch_a_RCP', 'first words');
    const second = await send('ch_a_RCP', 'second words');
    expect(second.data.turn.id).toBe(first.data.turn.id);
    const claimed = await call('POST', `/agent/chats/turns/${first.data.turn.id}/claim`, {});
    expect(claimed.data.owner_messages.map((message) => message.body)).toEqual([
      'first words',
      'second words',
    ]);
    await call('POST', `/agent/chats/turns/${first.data.turn.id}/finish`, {
      outcome: 'interrupted',
    });
    const status = await call('GET', '/api/chats/ch_a_RCP/status');
    const retry = await call('POST', `/api/chats/ch_a_RCP/turns/${first.data.turn.id}/retry`, {
      expected_version: status.data.chat.version,
      idempotency_key: 'retry-owner-words',
    });
    const retriedClaim = await call('POST', `/agent/chats/turns/${retry.data.turn.id}/claim`, {});
    expect(retriedClaim.data.owner_messages).toEqual(claimed.data.owner_messages);
  });

  it('claims owner messages from the first try and a message queued onto its retry', async () => {
    await start();
    const first = await send('ch_a_RCP', 'first words');
    await call('POST', '/api/chats/ch_a_RCP/stop', {
      expected_version: first.data.chat.version,
      idempotency_key: 'stop-first-try',
    });
    const status = await call('GET', '/api/chats/ch_a_RCP/status');
    const retry = await call('POST', `/api/chats/ch_a_RCP/turns/${first.data.turn.id}/retry`, {
      expected_version: status.data.chat.version,
      idempotency_key: 'retry-with-more-words',
    });
    const later = await send('ch_a_RCP', 'words sent before retry claim');
    expect(later.data.turn.id).toBe(retry.data.turn.id);
    const claim = await call('POST', `/agent/chats/turns/${retry.data.turn.id}/claim`, {});
    expect(claim.data.owner_messages).toEqual([
      { id: first.data.message.id, body: 'first words' },
      { id: later.data.message.id, body: 'words sent before retry claim' },
    ]);
  });

  it('restores an interrupted chat and Retry after its newer queued message is undone', async () => {
    await start();
    const first = await send('ch_a_RCP', 'first words');
    await call('POST', '/api/chats/ch_a_RCP/stop', {
      expected_version: first.data.chat.version,
      idempotency_key: 'stop-before-new-message',
    });
    const newer = await send('ch_a_RCP', 'undo these words');
    expect((await call('GET', '/api/chats/ch_a_RCP/status')).data.chat.retry_turn_id).toBeNull();
    const undone = await call(
      'DELETE',
      `/api/chats/ch_a_RCP/messages/${newer.data.message.id}`,
      { expected_version: newer.data.chat.version, idempotency_key: 'undo-new-message' },
    );
    expect(undone.status).toBe(200);
    const status = await call('GET', '/api/chats/ch_a_RCP/status');
    expect(status.data.chat.status).toBe('interrupted');
    expect(status.data.chat.retry_turn_id).toBe(first.data.turn.id);
  });

  it('does not mark an older interrupted turn retryable while a newer message waits', async () => {
    await start();
    const first = await send('ch_a_RCP', 'first owner message');
    await call('POST', `/agent/chats/turns/${first.data.turn.id}/claim`, {});
    const newer = await send('ch_a_RCP', 'newer owner message');
    await call('POST', `/agent/chats/turns/${first.data.turn.id}/finish`, {
      outcome: 'interrupted',
    });
    const status = await call('GET', '/api/chats/ch_a_RCP/status');
    expect(status.data.chat.status).toBe('queued');
    expect(status.data.chat.retry_turn_id).toBeNull();
    expect(
      (await call('GET', '/api/projects/RCP/chats/advisor')).data.chat.retry_turn_id,
    ).toBeNull();
    expect(
      (
        await call('POST', `/api/chats/ch_a_RCP/turns/${first.data.turn.id}/retry`, {
          expected_version: status.data.chat.version,
          idempotency_key: 'retry-older-turn',
        })
      ).status,
    ).toBe(409);
    expect(newer.data.turn.id).not.toBe(first.data.turn.id);
  });

  it('offers a signed-out turn for retry on another working agent', async () => {
    await start();
    const first = (await send()).data.turn.id;
    await call('POST', `/agent/chats/turns/${first}/claim`, {});
    await call('POST', `/agent/chats/turns/${first}/finish`, {
      outcome: 'signed_out',
      reason: 'codex is signed out. Run codex login in PowerShell.',
    });
    const status = await call('GET', '/api/chats/ch_a_RCP/status');
    expect(status.data.chat.wait_reason).toContain('codex login');
    expect(status.data.chat.retry_turn_id).toBe(first);
    await call('POST', '/agent/chats/runner-heartbeat', {
      version: 'test',
      agents: [
        { name: 'codex', state: 'signed_out' },
        { name: 'other', state: 'ready' },
      ],
    });
    const changed = await call('PUT', '/api/chats/ch_a_RCP/agent', {
      agent: 'other',
      expected_version: status.data.chat.version,
      idempotency_key: 'other-agent',
    });
    expect(changed.status).toBe(200);
    const retry = await call('POST', `/api/chats/ch_a_RCP/turns/${first}/retry`, {
      expected_version: changed.data.chat.version,
      idempotency_key: 'signed-out-retry',
    });
    expect(retry.status).toBe(200);
    expect(retry.data.turn.agent).toBe('other');
  });

  it.each(['done', 'canceled'])('refuses a signed-out retry on a %s epic', async (epicStatus) => {
    await start();
    insertItem(server.runtime.db, { id: 'RCP-1', status: 'planning' });
    server.runtime.db.sqlite.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'").run();
    const chatId = 'ch_e_RCP-1';
    const first = (await send(chatId)).data.turn.id;
    await call('POST', `/agent/chats/turns/${first}/claim`, {});
    await call('POST', `/agent/chats/turns/${first}/finish`, {
      outcome: 'signed_out',
      reason: 'codex is signed out. Run codex login in PowerShell.',
    });
    const status = await call('GET', `/api/chats/${chatId}/status`);
    server.runtime.db.sqlite
      .prepare('UPDATE items SET status = ? WHERE id = ?')
      .run(epicStatus, 'RCP-1');
    const retry = await call('POST', `/api/chats/${chatId}/turns/${first}/retry`, {
      expected_version: status.data.chat.version,
      idempotency_key: `closed-${epicStatus}`,
    });
    expect(retry.status).toBe(409);
    expect(
      server.runtime.db.sqlite
        .prepare("SELECT count(*) AS count FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
        .get(chatId),
    ).toEqual({ count: 0 });
  });

  it('masks a tool title in line output before storing it', async () => {
    await start();
    const first = (await send()).data.turn.id;
    await call('POST', `/agent/chats/turns/${first}/claim`, {});
    const secret = 'sk-' + 'a'.repeat(25);
    expect(
      (
        await call('POST', `/agent/chats/turns/${first}/output`, {
          sequence: 1,
          kind: 'line',
          text: `used tool ${secret}`,
        })
      ).status,
    ).toBe(200);
    const messages = (await call('GET', '/api/chats/ch_a_RCP/messages')).data.messages;
    const line = messages.find((message) => message.kind === 'line')!;
    expect(line.body).not.toContain(secret);
    expect(line.body).toContain('[masked');
  });

  it('stores project settings, runner agents and usage-limit wait state; project deletion cascades', async () => {
    await start();
    const heartbeat = await call('POST', '/agent/chats/runner-heartbeat', {
      version: '1.0',
      agents: [
        {
          name: 'codex',
          state: 'ready',
          starts: true,
          signed_in: true,
          version: null,
          last_seen_at: '2026-11-14T00:00:00.000Z',
        },
        { name: 'claude', state: 'configured', version: '2.0' },
      ],
    });
    expect(heartbeat.status).toBe(200);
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
    const served = await call('GET', '/agent/chats/projects/RCP/settings');
    expect(served.data.settings).toMatchObject({
      agent: 'codex',
      model: 'default',
      fallback: ['claude'],
      access: 'full',
      wakes_per_hour: 6,
    });
    expect(served.data.runner.agents[0]?.name).toBe('codex');
    const id = (
      await call('POST', '/api/chats/ch_a_RCP/messages', {
        body: 'use project agent',
        expected_version: 0,
        idempotency_key: 'default-agent',
      })
    ).data.turn.id;
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn).toMatchObject({
      id,
      agent: 'codex',
      model: 'default',
    });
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
    expect(
      server.runtime.db.sqlite
        .prepare('SELECT agent, reset_at, outcome FROM chat_turns WHERE id = ?')
        .get(id),
    ).toEqual({ agent: 'codex', reset_at: '2026-11-15T00:00:00.000Z', outcome: 'usage_limit' });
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

  it('serves fallback order to the host and resumes the same waiting turn at reset', async () => {
    await start();
    await call('POST', '/agent/chats/runner-heartbeat', {
      version: 'test',
      agents: [
        { name: 'codex', state: 'ready' },
        { name: 'other', state: 'ready' },
      ],
    });
    expect(
      (
        await call('PUT', '/api/projects/RCP/chat-settings', {
          agent: 'codex',
          model: null,
          fallback: ['other'],
          access: 'full',
          wakes_per_hour: 6,
          expected_version: 0,
          idempotency_key: 'fallback-setting',
        })
      ).status,
    ).toBe(200);
    expect((await call('GET', '/agent/chats/projects/RCP/settings')).data.settings).toMatchObject({
      fallback: ['other'],
    });
    const id = (await send()).data.turn.id;
    const path = `/agent/chats/turns/${id}`;
    expect((await call('POST', `${path}/claim`, {})).status).toBe(200);
    expect(
      (
        await call('POST', `${path}/session`, {
          mcp_session_id: 'mcp-other',
          agent_session_id: 'acp-other',
          agent: 'other',
        })
      ).status,
    ).toBe(200);
    const versionBeforeReplay = server.runtime.db.sqlite
      .prepare('SELECT version FROM chat_turns WHERE id = ?')
      .get(id);
    expect(
      (
        await call('POST', `${path}/session`, {
          mcp_session_id: 'mcp-other',
          agent_session_id: 'acp-other',
          agent: 'other',
        })
      ).status,
    ).toBe(200);
    expect(
      server.runtime.db.sqlite.prepare('SELECT version FROM chat_turns WHERE id = ?').get(id),
    ).toEqual(versionBeforeReplay);
    expect(
      (
        await call('POST', `${path}/output`, {
          sequence: 1,
          kind: 'line',
          text: 'Waiting for usage reset',
        })
      ).status,
    ).toBe(200);
    const reset_at = '2026-11-14T12:00:02.000Z';
    expect(
      (
        await call('POST', `${path}/finish`, {
          outcome: 'usage_limit',
          agent: 'other',
          reset_at,
        })
      ).data.state,
    ).toBe('waiting');
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn).toBeNull();
    server.clock.advance(2000);
    expect((await call('GET', '/agent/chats/turns/wait')).data.turn.id).toBe(id);
    const resumed = await call('POST', `${path}/claim`, { idempotency_key: 'claim-after-reset' });
    expect(resumed.status).toBe(200);
    expect(resumed.data.agent).toBe('codex');
    expect(resumed.data.output_sequence).toBe(1);
    expect(
      (
        await call('POST', `${path}/output`, {
          sequence: 2,
          kind: 'text',
          text: 'resumed',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('POST', `${path}/finish`, {
          outcome: 'ok',
          idempotency_key: 'finish-after-reset',
        })
      ).data.state,
    ).toBe('done');
    const rows = server.runtime.db.sqlite
      .prepare(
        "SELECT data FROM events WHERE type = 'chat.updated' AND project_key = 'RCP' ORDER BY seq",
      )
      .all() as { data: string }[];
    expect(rows.some((row) => JSON.parse(row.data).turn?.new?.state === 'running')).toBe(true);
  });
});
