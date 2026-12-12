import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertProject } from '../helpers.js';
// @ts-expect-error The host runner is intentionally shipped as JavaScript.
import { createDocket } from '../../../tools/docket-chats/lib/docket.mjs';
// @ts-expect-error The host runner is intentionally shipped as JavaScript.
import { createRunner } from '../../../tools/docket-chats/lib/runner.mjs';

const KEY = 'host_test_capability_1234567890123456';
const fixture = fileURLToPath(
  new URL('../../../tools/docket-chats/tests/fake-agent.mjs', import.meta.url),
);
let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
});

it('carries read_docket from the real claim into ACP read mode and preserves tool lines', async () => {
  server = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY } });
  insertProject(server.runtime.db, 'RCP');
  const host = (path: string, body: object) =>
    server.request(path, {
      method: 'POST',
      headers: { 'x-docket-host-capability': KEY, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (
      await host('/agent/chats/runner-heartbeat', {
        version: 'test',
        agents: [{ name: 'fixture', state: 'ready' }],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await server.request('/api/projects/RCP/chat-settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          agent: 'fixture',
          model: null,
          fallback: [],
          access: 'read_docket',
          wakes_per_hour: 6,
          expected_version: 0,
          idempotency_key: 'wire-settings',
        }),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await server.request('/api/chats/ch_a_RCP/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          body: 'read it',
          expected_version: 0,
          idempotency_key: 'wire-send',
        }),
      })
    ).status,
  ).toBe(200);

  const eventsPath = join(server.dataDir, 'agent-events.jsonl');
  const docket = createDocket({
    hostCapability: KEY,
    fetchImpl: (url: string, init: RequestInit) => server.app.request(url, init),
  });
  const runner = createRunner({
    docket,
    home: server.dataDir,
    repository: server.dataDir,
    agents: [
      {
        name: 'fixture',
        command: process.execPath,
        args: [fixture],
        env: {
          FAKE_AGENT_EVENTS: eventsPath,
          FAKE_ACP_PERMISSIONS: JSON.stringify([
            { kind: 'edit', path: join(server.dataDir, 'file.txt') },
          ]),
        },
      },
    ],
    worktree: async () => server.dataDir,
    bridge: {
      async open() {
        return {
          sessionId: 'mcp-wire',
          mcpServer: { name: 'docket', command: process.execPath, args: ['fake'], env: [] },
          async close() {},
        };
      },
    },
    clock: {
      now: () => server.clock.now().getTime(),
      async sleep(ms: number) {
        server.clock.advance(ms);
      },
    },
  });
  try {
    expect(await runner.runOnce()).toBe(true);
    const events = readFileSync(eventsPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events).toContainEqual({ event: 'mode', modeId: 'read-only' });
    expect(events.find((e: { event: string }) => e.event === 'permission')?.outcome.optionId).toBe(
      'reject',
    );
    const read = await server.request('/api/chats/ch_a_RCP/messages');
    const messages = (
      (await read.json()) as { messages: { author: string; kind: string; body: string }[] }
    ).messages;
    const agentMessages = messages.filter((m) => m.author === 'agent').reverse();
    expect(agentMessages.map((m) => m.kind)).toEqual(['text', 'line', 'text']);
    expect(agentMessages[0]?.body).toContain('Hello');
    expect(agentMessages[1]?.body).toContain('used tool read_file');
    expect(agentMessages[2]?.body).toContain('world');
  } finally {
    await runner.close();
  }
});
