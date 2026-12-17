import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';

let server: TestServer;
const KEY = 'host_test_capability_1234567890123456';
const bytes = new TextEncoder().encode('owner attachment for the next agent');

afterEach(async () => {
  if (server) await server.cleanup();
});

async function host(path: string, method = 'GET', body?: object, lease?: string) {
  return server.request(path, {
    method,
    headers: {
      'x-docket-host-capability': KEY,
      ...(lease ? { 'x-docket-turn-lease': lease } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
}

it('serves exact file bytes to a registered fallback under its turn and retry leases only', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'TST');
  await host('/agent/chats/runner-heartbeat', 'POST', {
    version: 'test',
    agents: [
      { name: 'claude', state: 'configured' },
      { name: 'codex', state: 'configured' },
    ],
  });
  const form = new FormData();
  form.append('file', new File([bytes], 'notes.txt', { type: 'text/plain' }));
  const upload = await server.request('/api/chats/ch_a_TST/attachments', {
    method: 'POST',
    body: form,
  });
  expect(upload.status).toBe(200);
  const { attachment } = (await upload.json()) as { attachment: { id: string } };
  const sentResponse = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'Read the attached file',
      attachment_ids: [attachment.id],
      agent: 'claude',
      expected_version: 0,
      idempotency_key: 'send-attachment',
    }),
  });
  expect(sentResponse.status).toBe(200);
  const sent = (await sentResponse.json()) as { turn: { id: string } };
  const claimResponse = await host(`/agent/chats/turns/${sent.turn.id}/claim`, 'POST', {
    idempotency_key: 'claim-original',
  });
  expect(claimResponse.status).toBe(200);
  const claim = (await claimResponse.json()) as {
    lease_token: string;
    owner_messages: { attachments: { id: string; available: boolean }[] }[];
  };
  expect(claim.owner_messages[0]!.attachments).toMatchObject([
    { id: attachment.id, available: true },
  ]);
  for (const agent of ['claude', 'codex']) {
    const registration = await host(
      `/agent/chats/turns/${sent.turn.id}/session`,
      'POST',
      {
        mcp_session_id: `mcp-${agent}`,
        agent_session_id: `acp-${agent}`,
        agent,
      },
      claim.lease_token,
    );
    expect(registration.status).toBe(200);
  }
  expect(
    server.runtime.db.sqlite
      .prepare('SELECT agent, reply_agent FROM chat_turns WHERE id=?')
      .get(sent.turn.id),
  ).toMatchObject({ agent: 'claude', reply_agent: 'codex' });
  expect(
    (
      server.runtime.db.sqlite
        .prepare('SELECT recipient_agent FROM chat_attachments WHERE id=?')
        .get(attachment.id) as { recipient_agent: string }
    ).recipient_agent,
  ).toBe('claude');
  expect(
    (await host(`/agent/chats/turns/${sent.turn.id}/attachments/${attachment.id}/content`)).status,
  ).toBe(403);
  const fallbackContent = await host(
    `/agent/chats/turns/${sent.turn.id}/attachments/${attachment.id}/content`,
    'GET',
    undefined,
    claim.lease_token,
  );
  expect(fallbackContent.status).toBe(200);
  expect(new Uint8Array(await fallbackContent.arrayBuffer())).toEqual(bytes);

  expect(
    (
      await host(
        `/agent/chats/turns/${sent.turn.id}/finish`,
        'POST',
        { outcome: 'interrupted', idempotency_key: 'finish-original' },
        claim.lease_token,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await host(
        `/agent/chats/turns/${sent.turn.id}/attachments/${attachment.id}/content`,
        'GET',
        undefined,
        claim.lease_token,
      )
    ).status,
  ).toBe(403);
  const version = (
    server.runtime.db.sqlite.prepare("SELECT version FROM chats WHERE id='ch_a_TST'").get() as {
      version: number;
    }
  ).version;
  const retryResponse = await server.request(`/api/chats/ch_a_TST/turns/${sent.turn.id}/retry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_version: version, idempotency_key: 'retry-attachment' }),
  });
  expect(retryResponse.status).toBe(200);
  const retry = (await retryResponse.json()) as { turn: { id: string } };
  const retryClaim = await host(`/agent/chats/turns/${retry.turn.id}/claim`, 'POST', {
    idempotency_key: 'claim-retry',
  });
  expect(retryClaim.status).toBe(200);
  const retryLease = ((await retryClaim.json()) as { lease_token: string }).lease_token;
  const retryRegistration = await host(
    `/agent/chats/turns/${retry.turn.id}/session`,
    'POST',
    { mcp_session_id: 'mcp-codex-retry', agent_session_id: 'acp-codex-retry', agent: 'codex' },
    retryLease,
  );
  expect(retryRegistration.status).toBe(200);
  const retryContent = await host(
    `/agent/chats/turns/${retry.turn.id}/attachments/${attachment.id}/content`,
    'GET',
    undefined,
    retryLease,
  );
  expect(retryContent.status).toBe(200);
  expect(new Uint8Array(await retryContent.arrayBuffer())).toEqual(bytes);
  expect(
    (
      await host(
        `/agent/chats/turns/${retry.turn.id}/finish`,
        'POST',
        { outcome: 'ok', idempotency_key: 'finish-retry' },
        retryLease,
      )
    ).status,
  ).toBe(200);
  const laterVersion = (
    server.runtime.db.sqlite.prepare("SELECT version FROM chats WHERE id='ch_a_TST'").get() as {
      version: number;
    }
  ).version;
  const laterResponse = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'A different turn',
      expected_version: laterVersion,
      idempotency_key: 'send-later',
    }),
  });
  expect(laterResponse.status).toBe(200);
  const later = (await laterResponse.json()) as { turn: { id: string } };
  const laterClaimResponse = await host(`/agent/chats/turns/${later.turn.id}/claim`, 'POST', {
    idempotency_key: 'claim-later',
  });
  expect(laterClaimResponse.status).toBe(200);
  const laterClaim = (await laterClaimResponse.json()) as { lease_token: string };
  expect(
    (
      await host(
        `/agent/chats/turns/${later.turn.id}/attachments/${attachment.id}/content`,
        'GET',
        undefined,
        laterClaim.lease_token,
      )
    ).status,
  ).toBe(403);
});
