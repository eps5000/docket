import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';

let server: TestServer;
const KEY = 'host_test_capability_1234567890123456';
afterEach(async () => {
  if (server) await server.cleanup();
});

it('retains a PDF text rendition with the attachment and serves it only to its leased turn', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'TST');
  const headers = { 'x-docket-host-capability': KEY };
  await server.request('/agent/chats/runner-heartbeat', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ version: 'test', agents: [{ name: 'codex', state: 'configured' }] }),
  });
  const bytes = readFileSync(resolve('tests/fixtures/dkt797-text.pdf'));
  const form = new FormData();
  form.append('file', new File([bytes], 'word.pdf', { type: 'application/pdf' }));
  const upload = await server.request('/api/chats/ch_a_TST/attachments', {
    method: 'POST',
    body: form,
  });
  expect(upload.status).toBe(200);
  const attachment = (await upload.json()) as { attachment: { id: string } };
  const stored = server.runtime.db.sqlite
    .prepare('SELECT pdf_text,pdf_reason FROM chat_attachments WHERE id=?')
    .get(attachment.attachment.id) as { pdf_text: string | null; pdf_reason: string | null };
  expect(stored).toEqual({
    pdf_text: expect.stringContaining('PDFONLYMARIGOLD'),
    pdf_reason: null,
  });
  const timedOut = vi
    .spyOn(server.runtime.services.chatAttachments, 'pdfRendition')
    .mockResolvedValue({ text: null, reason: 'reading the PDF took too long' });
  const retryForm = new FormData();
  retryForm.append('file', new File([bytes], 'retry.pdf', { type: 'application/pdf' }));
  const retryUpload = await server.request('/api/chats/ch_a_TST/attachments', {
    method: 'POST',
    body: retryForm,
  });
  timedOut.mockRestore();
  expect(retryUpload.status).toBe(200);
  const retryAttachment = (await retryUpload.json()) as { attachment: { id: string } };
  expect(
    server.runtime.db.sqlite
      .prepare('SELECT pdf_text,pdf_reason FROM chat_attachments WHERE id=?')
      .get(retryAttachment.attachment.id),
  ).toEqual({ pdf_text: null, pdf_reason: null });
  const sent = await server.request('/api/chats/ch_a_TST/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      body: 'What is the word?',
      attachment_ids: [attachment.attachment.id, retryAttachment.attachment.id],
      agent: 'codex',
      expected_version: 0,
      idempotency_key: 'pdf-send',
    }),
  });
  expect(sent.status).toBe(200);
  const turn = (await sent.json()) as { turn: { id: string } };
  const path = `/agent/chats/turns/${turn.turn.id}/attachments/${attachment.attachment.id}`;
  expect((await server.request(`${path}/text`, { headers })).status).toBe(403);
  const claim = await server.request(`/agent/chats/turns/${turn.turn.id}/claim`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ idempotency_key: 'pdf-claim' }),
  });
  expect(claim.status).toBe(200);
  const lease = (await claim.json()) as { lease_token: string };
  const leasedHeaders = { ...headers, 'x-docket-turn-lease': lease.lease_token };
  const text = await server.request(`${path}/text`, { headers: leasedHeaders });
  expect(text.status).toBe(200);
  expect(await text.json()).toEqual({ text: stored.pdf_text, reason: null });
  const retryText = await server.request(
    `/agent/chats/turns/${turn.turn.id}/attachments/${retryAttachment.attachment.id}/text`,
    { headers: leasedHeaders },
  );
  expect(retryText.status).toBe(200);
  expect(await retryText.json()).toEqual({ text: stored.pdf_text, reason: null });
  const original = await server.request(`${path}/content`, { headers: leasedHeaders });
  expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
  server.runtime.db.sqlite
    .prepare('UPDATE chat_attachments SET pdf_text=NULL,pdf_reason=NULL WHERE id=?')
    .run(attachment.attachment.id);
  const legacy = await server.request(`${path}/text`, { headers: leasedHeaders });
  expect(legacy.status, await legacy.clone().text()).toBe(200);
  expect(await legacy.json()).toEqual({ text: stored.pdf_text, reason: null });
  expect(
    server.runtime.db.sqlite
      .prepare('SELECT pdf_text FROM chat_attachments WHERE id=?')
      .get(attachment.attachment.id),
  ).toEqual({ pdf_text: stored.pdf_text });
});
