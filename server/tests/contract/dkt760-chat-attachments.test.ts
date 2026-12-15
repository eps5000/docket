import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';

let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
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
