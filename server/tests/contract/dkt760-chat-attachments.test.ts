import { afterEach, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';
import { readContext } from '../../src/domain/contracts.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';

let server: TestServer;
const KEY = 'host_test_capability_1234567890123456';
afterEach(async () => {
  if (server) await server.cleanup();
});

async function upload(name: string, bytes: Uint8Array, type: string) {
  const form = new FormData();
  form.append('file', new File([bytes], name, { type }));
  const response = await server.request('/api/chats/ch_a_TST/attachments', {
    method: 'POST',
    body: form,
  });
  return {
    status: response.status,
    data: (await response.json()) as {
      attachment?: { id: string; name: string };
      error?: { code: string; message: string };
    },
  };
}

async function host(path: string, method = 'GET', body?: object, lease?: string) {
  const response = await server.request(path, {
    method,
    headers: {
      'x-docket-host-capability': KEY,
      ...(lease ? { 'x-docket-turn-lease': lease } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
  return response;
}

it('stores an attached picture, sends a files-only message, and limits host reads to its turn lease', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'TST');
  await host('/agent/chats/runner-heartbeat', 'POST', {
    version: 'test',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const stored = await upload('picture.png', png, 'image/png');
  expect(stored.status).toBe(200);
  const id = stored.data.attachment!.id;
  const sentResponse = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: '',
      attachment_ids: [id],
      agent: 'codex',
      expected_version: 0,
      idempotency_key: 'files-only',
    }),
  });
  expect(sentResponse.status).toBe(200);
  const sent = (await sentResponse.json()) as {
    message: { id: string; attachments: { id: string }[] };
    turn: { id: string };
  };
  expect(sent.message.attachments).toMatchObject([{ id }]);
  const owner = await server.request(`/api/chats/ch_a_TST/attachments/${id}/content`);
  expect(owner.status).toBe(200);
  expect(new Uint8Array(await owner.arrayBuffer())).toEqual(png);
  expect((await host(`/agent/chats/turns/${sent.turn.id}/attachments/${id}/content`)).status).toBe(
    403,
  );
  const claimedResponse = await host(`/agent/chats/turns/${sent.turn.id}/claim`, 'POST', {
    idempotency_key: 'claim-1',
  });
  expect(claimedResponse.status).toBe(200);
  const claimed = (await claimedResponse.json()) as {
    lease_token: string;
    owner_messages: { attachments: { id: string; available: boolean }[] }[];
  };
  expect(claimed.owner_messages[0]!.attachments).toMatchObject([{ id, available: true }]);
  expect(
    (
      await host(
        `/agent/chats/turns/${sent.turn.id}/attachments/${id}/content`,
        'GET',
        undefined,
        'b'.repeat(64),
      )
    ).status,
  ).toBe(403);
  const bytes = await host(
    `/agent/chats/turns/${sent.turn.id}/attachments/${id}/content`,
    'GET',
    undefined,
    claimed.lease_token,
  );
  expect(bytes.status).toBe(200);
  expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(png);
  expect(
    (
      await host(
        `/agent/chats/turns/${sent.turn.id}/finish`,
        'POST',
        { outcome: 'interrupted', idempotency_key: 'finish-1' },
        claimed.lease_token,
      )
    ).status,
  ).toBe(200);
  const version = (
    server.runtime.db.sqlite.prepare("SELECT version FROM chats WHERE id='ch_a_TST'").get() as {
      version: number;
    }
  ).version;
  const retryResponse = await server.request(`/api/chats/ch_a_TST/turns/${sent.turn.id}/retry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_version: version, idempotency_key: 'retry-1' }),
  });
  expect(retryResponse.status).toBe(200);
  const retry = (await retryResponse.json()) as { turn: { id: string } };
  const replay = await host(`/agent/chats/turns/${retry.turn.id}/claim`, 'POST', {
    idempotency_key: 'claim-retry',
  });
  expect(replay.status).toBe(200);
  const replayClaim = (await replay.json()) as {
    lease_token: string;
    owner_messages: { attachments: { id: string; available: boolean }[] }[];
  };
  expect(replayClaim.owner_messages[0]!.attachments).toMatchObject([{ id, available: true }]);
  expect(
    (
      await host(
        `/agent/chats/turns/${retry.turn.id}/attachments/${id}/content`,
        'GET',
        undefined,
        replayClaim.lease_token,
      )
    ).status,
  ).toBe(200);
});

it('returns a queued message’s files to the composer when undone', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'TST');
  await host('/agent/chats/runner-heartbeat', 'POST', {
    version: 'test',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  const stored = await upload('notes.txt', new TextEncoder().encode('hello'), 'text/plain');
  const id = stored.data.attachment!.id;
  const sent = (await (
    await server.request('/api/chats/ch_a_TST/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        body: 'Read it',
        attachment_ids: [id],
        agent: 'codex',
        expected_version: 0,
        idempotency_key: 'send-1',
      }),
    })
  ).json()) as { message: { id: string }; chat: { version: number } };
  const removed = await server.request(`/api/chats/ch_a_TST/messages/${sent.message.id}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_version: sent.chat.version, idempotency_key: 'undo-1' }),
  });
  expect(removed.status).toBe(200);
  expect(await removed.json()).toMatchObject({ attachments: [{ id, name: 'notes.txt' }] });
});

it('rejects an unsupported chat attachment by name and type', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'TST');
  const form = new FormData();
  form.append('file', new File(['movie'], 'journey.webm', { type: 'video/webm' }));
  const result = await server.request('/api/chats/ch_a_TST/attachments', {
    method: 'POST',
    body: form,
  });
  expect(result.status).toBe(400);
  expect(await result.json()).toMatchObject({
    error: {
      code: 'validation',
      message: 'journey.webm was not added. Attach pictures, PDFs or text files.',
    },
  });
});

it('enforces the file size, count and secret-file refusals on the server', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'TST');
  const secret = await upload('.env', new TextEncoder().encode('KEY=value'), 'text/plain');
  expect(secret.status).toBe(400);
  expect(secret.data.error?.message).toBe(
    '.env was not added because it can hold passwords or keys.',
  );
  for (const name of [
    'private.key.txt',
    'credentials.json',
    'id_rsa.txt',
    'service-account.json',
    '.npmrc.txt',
  ]) {
    const disguised = await upload(name, new TextEncoder().encode('KEY=value'), 'text/plain');
    expect(disguised.status).toBe(400);
    expect(disguised.data.error?.message).toBe(
      `${name} was not added because it can hold passwords or keys.`,
    );
  }
  const oversized = await upload('large.txt', new Uint8Array(10 * 1024 * 1024 + 1), 'text/plain');
  expect(oversized.status).toBe(400);
  expect(oversized.data.error?.message).toBe(
    'large.txt was not added. It is 10 MB and the limit is 10 MB.',
  );
  for (let i = 0; i < 10; i++)
    expect(
      (await upload(`note-${i}.txt`, new TextEncoder().encode('note'), 'text/plain')).status,
    ).toBe(200);
  // Ten abandoned uploads cannot prevent the owner from choosing a fresh batch.
  const eleventh = await upload('extra.txt', new TextEncoder().encode('note'), 'text/plain');
  expect(eleventh.status).toBe(200);
});

it('refuses files that would put one queued turn over the 100 MB prompt budget', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'TST');
  await host('/agent/chats/runner-heartbeat', 'POST', {
    version: 'test',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  const ids: string[] = [];
  for (let index = 0; index < 11; index++) {
    const uploaded = await upload(
      `note-${index}.txt`,
      new TextEncoder().encode('note'),
      'text/plain',
    );
    expect(uploaded.status).toBe(200);
    ids.push(uploaded.data.attachment!.id);
  }
  for (const id of ids.slice(0, 10))
    server.runtime.db.sqlite
      .prepare('UPDATE chat_attachments SET size=? WHERE id=?')
      .run(10 * 1024 * 1024, id);
  const firstResponse = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'First',
      attachment_ids: ids.slice(0, 10),
      agent: 'codex',
      expected_version: 0,
      idempotency_key: 'first-batch',
    }),
  });
  expect(firstResponse.status, await firstResponse.text()).toBe(200);
  const version = (
    server.runtime.db.sqlite.prepare('SELECT version FROM chats WHERE id=?').get('ch_a_TST') as {
      version: number;
    }
  ).version;
  const secondResponse = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'Second',
      attachment_ids: [ids[10]],
      expected_version: version,
      idempotency_key: 'second-batch',
    }),
  });
  expect(secondResponse.status).toBe(400);
  expect(await secondResponse.json()).toMatchObject({
    error: { code: 'validation', message: expect.stringContaining('100 MB') },
  });
});

it('counts the original files when a new message joins a retry turn', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'TST');
  await host('/agent/chats/runner-heartbeat', 'POST', {
    version: 'test',
    agents: [{ name: 'codex', state: 'configured' }],
  });
  const ids: string[] = [];
  for (let index = 0; index < 11; index++) {
    const uploaded = await upload(
      `retry-${index}.txt`,
      new TextEncoder().encode('note'),
      'text/plain',
    );
    expect(uploaded.status).toBe(200);
    ids.push(uploaded.data.attachment!.id);
  }
  for (const id of ids.slice(0, 10))
    server.runtime.db.sqlite
      .prepare('UPDATE chat_attachments SET size=? WHERE id=?')
      .run(10 * 1024 * 1024, id);
  const first = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'First',
      attachment_ids: ids.slice(0, 10),
      agent: 'codex',
      expected_version: 0,
      idempotency_key: 'retry-budget-first',
    }),
  });
  expect(first.status, await first.clone().text()).toBe(200);
  const original = (await first.json()) as { turn: { id: string } };
  const claim = await host(`/agent/chats/turns/${original.turn.id}/claim`, 'POST', {
    idempotency_key: 'retry-budget-claim',
  });
  expect(claim.status).toBe(200);
  const { lease_token } = (await claim.json()) as { lease_token: string };
  const finish = await host(
    `/agent/chats/turns/${original.turn.id}/finish`,
    'POST',
    { outcome: 'interrupted', idempotency_key: 'retry-budget-finish' },
    lease_token,
  );
  expect(finish.status).toBe(200);
  const version = () =>
    (
      server.runtime.db.sqlite.prepare("SELECT version FROM chats WHERE id='ch_a_TST'").get() as {
        version: number;
      }
    ).version;
  const retry = await server.request(`/api/chats/ch_a_TST/turns/${original.turn.id}/retry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_version: version(), idempotency_key: 'retry-budget-retry' }),
  });
  expect(retry.status).toBe(200);
  const next = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'Second',
      attachment_ids: [ids[10]],
      expected_version: version(),
      idempotency_key: 'retry-budget-second',
    }),
  });
  expect(next.status).toBe(400);
  expect(await next.json()).toMatchObject({
    error: { code: 'validation', message: expect.stringContaining('100 MB') },
  });
});

it('stops staging a chat file as soon as its streamed bytes exceed 10 MB', async () => {
  server = createTestServer();
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(1024 * 1024));
      if (pulled === 15) controller.close();
    },
  });
  await expect(
    server.runtime.services.documents.stage(
      readContext(server.runtime.db, SYSTEM_ACTOR, new Date()),
      { name: 'oversize.txt', type: 'text/plain', size: -1, stream: () => stream },
      { maxBytes: 10 * 1024 * 1024 },
    ),
  ).rejects.toMatchObject({ code: 'validation' });
  expect(pulled).toBeLessThanOrEqual(12);
});

it('removes an expired unsent file from the backed-up data volume', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'TST');
  const uploaded = await upload('forgotten.txt', new TextEncoder().encode('notes'), 'text/plain');
  expect(uploaded.status).toBe(200);
  const id = uploaded.data.attachment!.id;
  const row = server.runtime.db.sqlite
    .prepare('SELECT path FROM chat_attachments WHERE id=?')
    .get(id) as { path: string };
  const file = resolve(server.runtime.config.paths.docs, row.path);
  expect(existsSync(file)).toBe(true);
  server.runtime.db.sqlite
    .prepare('UPDATE chat_attachments SET created_at=? WHERE id=?')
    .run('2020-01-01T00:00:00Z', id);
  const swept = server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-attachment-sweep', args: {} },
    (w) => server.runtime.services.chatAttachments.sweep(w),
  ).result;
  expect(swept).toBe(1);
  expect(existsSync(file)).toBe(false);
  expect(
    server.runtime.db.sqlite.prepare('SELECT id FROM chat_attachments WHERE id=?').get(id),
  ).toBeUndefined();
});
