import { afterEach, expect, it } from 'vitest';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { insertItem, insertProject } from '../helpers.js';
import { chatTurnsService, queueTurn } from '../../src/domain/chat-turns.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';

let server: TestServer;
afterEach(async () => {
  if (server) await server.cleanup();
});

it('saves a custom ACP agent and usage-limit policy through the versioned owner route', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const body = {
    agent: null,
    model: null,
    fallback: [],
    access: 'read_docket',
    wakes_per_hour: 3,
    on_usage_limit: 'wait',
    custom_agents: [{ name: 'Mine', command: 'my-acp', args: ['--acp'] }],
    expected_version: 0,
    idempotency_key: 'settings-custom-1',
  };
  const save = await server.request('/api/projects/RCP/chat-settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(save.status).toBe(200);
  const read = await server.request('/api/projects/RCP/chat-settings');
  expect(((await read.json()) as { settings: unknown }).settings).toMatchObject({
    on_usage_limit: 'wait',
    custom_agents: body.custom_agents,
    access: 'read_docket',
    wakes_per_hour: 3,
    version: 1,
  });
  const heartbeat = server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) => chatTurnsService.heartbeat(w, 'test', []),
  ).result;
  expect(heartbeat.project_agents).toEqual([{ project_key: 'RCP', agents: body.custom_agents }]);
  for (const [index, args] of [
    ['-api-key', 'fixture-value'],
    ['-API-KEY=fixture-value'],
    ['--api-key', 'fixture-value'],
    ['--API-Key=fixture-value'],
    ['-token', 'fixture-value'],
    ['--token=fixture-value'],
  ].entries()) {
    const unsafe = await server.request('/api/projects/RCP/chat-settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...body,
        expected_version: 1,
        idempotency_key: `settings-credential-${index}`,
        custom_agents: [{ name: 'Unsafe', command: 'agent', args }],
      }),
    });
    expect(unsafe.status).toBe(400);
  }
});

it('rejects shell launchers and removed custom agents despite a stale runner heartbeat', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const save = (version: number, overrides: Record<string, unknown>) =>
    server.request('/api/projects/RCP/chat-settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        agent: null,
        model: null,
        fallback: [],
        access: 'full',
        wakes_per_hour: 6,
        custom_agents: [],
        expected_version: version,
        idempotency_key: `settings-review-${version}-${Object.keys(overrides).join('-')}`,
        ...overrides,
      }),
    });
  for (const command of ['powershell.exe', 'PwSh', 'CMD.EXE', 'bash', 'sh', 'zsh', 'wsl.exe']) {
    expect(
      (await save(0, { custom_agents: [{ name: 'Unsafe', command, args: ['-Command', 'echo'] }] }))
        .status,
    ).toBe(400);
  }
  expect(
    (
      await save(0, {
        custom_agents: [{ name: 'Unsafe', command: 'env', args: ['bash', '-c', 'echo'] }],
      })
    ).status,
  ).toBe(400);
  expect(
    (await save(0, { custom_agents: [{ name: 'Mine', command: 'my-acp', args: ['--acp'] }] }))
      .status,
  ).toBe(200);
  server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) =>
      chatTurnsService.heartbeat(w, 'test', [
        { name: 'Mine', project_key: 'RCP', state: 'ready', starts: true, signed_in: true },
      ]),
  );
  expect((await save(1, { agent: 'Mine', custom_agents: [] })).status).toBe(400);
  expect((await save(1, { fallback: ['Mine'], custom_agents: [] })).status).toBe(400);
});

it('rejects another project agent and a stopped runner on the first message', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertProject(server.runtime.db, 'ALT');
  const add = await server.request('/api/projects/ALT/chat-settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agent: null,
      model: null,
      fallback: [],
      custom_agents: [{ name: 'Other', command: 'other-acp', args: [] }],
      access: 'full',
      wakes_per_hour: 6,
      expected_version: 0,
      idempotency_key: 'alt-agent',
    }),
  });
  expect(add.status).toBe(200);
  server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) =>
      chatTurnsService.heartbeat(w, 'test', [
        { name: 'Other', project_key: 'ALT', state: 'ready' },
        { name: 'codex', state: 'ready' },
      ]),
  );
  const send = (agent: string, key: string) =>
    server.request('/api/chats/ch_a_RCP/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: 'Start', agent, expected_version: 0, idempotency_key: key }),
    });
  expect((await send('Other', 'cross-project')).status).toBe(400);
  server.clock.advance(150_001);
  expect((await send('codex', 'stopped-runner')).status).toBe(400);
});

it('allows a live auth-unknown agent to be chosen in project settings', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) =>
      chatTurnsService.heartbeat(w, 'test', [
        { name: 'codex', state: 'auth_unknown', starts: true, signed_in: null },
      ]),
  );
  const save = await server.request('/api/projects/RCP/chat-settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agent: 'codex',
      model: null,
      fallback: [],
      access: 'full',
      wakes_per_hour: 6,
      expected_version: 0,
      idempotency_key: 'unknown-codex',
    }),
  });
  expect(save.status).toBe(200);
});

it('carries an unavailable startup reason from heartbeat to project Settings', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) =>
      chatTurnsService.heartbeat(w, 'test', [
        {
          name: 'codex',
          state: 'unavailable',
          starts: false,
          signed_in: false,
          reason: 'needs a newer Node',
        },
      ]),
  );
  const response = await server.request('/api/projects/RCP/chat-settings');
  expect(response.status).toBe(200);
  expect((await response.json()) as { runner: { agents: { reason?: string }[] } }).toMatchObject({
    runner: { agents: [{ reason: 'needs a newer Node' }] },
  });
});

it('removes a custom agent from chat status and selection before the next heartbeat', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  const settings = (custom_agents: unknown[], version: number) =>
    server.request('/api/projects/RCP/chat-settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        agent: null,
        model: null,
        fallback: [],
        custom_agents,
        access: 'full',
        wakes_per_hour: 6,
        expected_version: version,
        idempotency_key: `custom-${version}`,
      }),
    });
  expect((await settings([{ name: 'Mine', command: 'my-acp', args: [] }], 0)).status).toBe(200);
  server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) =>
      chatTurnsService.heartbeat(w, 'test', [{ name: 'Mine', project_key: 'RCP', state: 'ready' }]),
  );
  const send = await server.request('/api/chats/ch_a_RCP/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'Start', expected_version: 0, idempotency_key: 'start' }),
  });
  expect(send.status).toBe(200);
  const chatVersion = ((await send.json()) as { chat: { version: number } }).chat.version;
  const status = async () => {
    const response = await server.request('/api/chats/ch_a_RCP/status');
    return (await response.json()) as { runner: { agents: { name: string }[] } | null };
  };
  expect((await status()).runner?.agents.map((agent) => agent.name)).toContain('Mine');
  expect((await settings([], 1)).status).toBe(200);
  expect((await status()).runner?.agents.map((agent) => agent.name)).not.toContain('Mine');
  const select = await server.request('/api/chats/ch_a_RCP/agent', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agent: 'Mine',
      expected_version: chatVersion,
      idempotency_key: 'select-removed',
    }),
  });
  expect(select.status).toBe(400);
});

it('accepts a working default at 150 seconds and refuses it when the heartbeat expires', async () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  server.runtime.write.run(
    { actor: SYSTEM_ACTOR, operation: 'test.chat-heartbeat', args: {} },
    (w) => chatTurnsService.heartbeat(w, 'test', [{ name: 'codex', state: 'ready' }]),
  );
  const save = (version: number) =>
    server.request('/api/projects/RCP/chat-settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        agent: 'codex',
        model: null,
        fallback: [],
        custom_agents: [],
        access: 'full',
        wakes_per_hour: 6,
        expected_version: version,
        idempotency_key: `live-${version}`,
      }),
    });
  server.clock.advance(150_000);
  expect((await save(0)).status).toBe(200);
  server.clock.advance(1);
  expect((await save(1)).status).toBe(400);
});

it('sums weekly chat costs by project and kind, without inventing an unreported price', () => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertProject(server.runtime.db, 'ALT');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
  server.runtime.db.sqlite.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'").run();
  const write = <T>(fn: Parameters<typeof server.runtime.write.run<T>>[1]) =>
    server.runtime.write.run({ actor: SYSTEM_ACTOR, operation: 'test.chat-cost', args: {} }, fn)
      .result;
  const advisor = write((w) => queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }));
  const epic = write((w) => queueTurn(w, 'ch_e_RCP-1', { type: 'wake' }));
  const other = write((w) => queueTurn(w, 'ch_a_ALT', { type: 'owner_message' }));
  const db = server.runtime.db.sqlite;
  for (const [id, cost] of [
    [advisor.id, 0.25],
    [epic.id, 0.5],
    [other.id, 9],
  ] as const)
    db.prepare(
      "UPDATE chat_turns SET state = 'done', cost_usd = ?, ended_at = '2026-12-09T12:00:00.000Z' WHERE id = ?",
    ).run(cost, id);
  const unpriced = write((w) => queueTurn(w, 'ch_a_RCP', { type: 'owner_message' }));
  db.prepare(
    "UPDATE chat_turns SET state = 'done', ended_at = '2026-12-09T13:00:00.000Z' WHERE id = ?",
  ).run(unpriced.id);
  expect(
    chatTurnsService.weeklyCost(
      { db: server.runtime.db, actor: SYSTEM_ACTOR, now: '2026-12-12T00:00:00.000Z' },
      'RCP',
    ),
  ).toMatchObject({
    weeks: [{ advisor_usd: 0.25, epic_usd: 0.5, turns: 3, estimated_usd: 0.75 }],
  });
});
