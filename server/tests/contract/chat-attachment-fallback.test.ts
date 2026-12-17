import { afterEach, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';
import { readContext } from '../../src/domain/contracts.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';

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

it('shares a sent file with the next agent on its leased turn and retry, never another turn', async () => {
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
  expect(
    (
      server.runtime.db.sqlite
        .prepare('SELECT recipient_agent FROM chat_attachments WHERE id=?')
        .get(attachment.id) as { recipient_agent: string }
    ).recipient_agent,
  ).toBe('claude');
  const read = readContext(server.runtime.db, SYSTEM_ACTOR, server.runtime.clock().toISOString());
  const fileForNextAgent = server.runtime.services.chatAttachments.forTurn(
    read,
    sent.turn.id,
    null,
  );
  expect(fileForNextAgent.values().next().value).toMatchObject([
    { id: attachment.id, available: true },
  ]);
  const file = server.runtime.services.chatAttachments.hostContent(
    read,
    sent.turn.id,
    null,
    attachment.id,
  );
  expect(readFileSync(file.path)).toEqual(Buffer.from(bytes));
  expect(
    (await host(`/agent/chats/turns/${sent.turn.id}/attachments/${attachment.id}/content`)).status,
  ).toBe(403);
  expect(
    (
      await host(
        `/agent/chats/turns/${sent.turn.id}/attachments/${attachment.id}/content`,
        'GET',
        undefined,
        claim.lease_token,
      )
    ).status,
  ).toBe(200);
  expect(() =>
    server.runtime.services.chatAttachments.hostContent(read, 'ct_other', null, attachment.id),
  ).toThrow();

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
  expect(
    server.runtime.services.chatAttachments
      .forTurn(read, retry.turn.id, sent.turn.id)
      .values()
      .next().value,
  ).toMatchObject([{ id: attachment.id, available: true }]);
  const retryClaim = await host(`/agent/chats/turns/${retry.turn.id}/claim`, 'POST', {
    idempotency_key: 'claim-retry',
  });
  expect(retryClaim.status).toBe(200);
  const retryLease = ((await retryClaim.json()) as { lease_token: string }).lease_token;
  expect(
    (
      await host(
        `/agent/chats/turns/${retry.turn.id}/attachments/${attachment.id}/content`,
        'GET',
        undefined,
        retryLease,
      )
    ).status,
  ).toBe(200);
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
