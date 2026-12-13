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
  const unsafe = await server.request('/api/projects/RCP/chat-settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...body,
      expected_version: 1,
      idempotency_key: 'settings-custom-2',
      custom_agents: [{ name: 'Unsafe', command: 'agent', args: ['--token=private'] }],
    }),
  });
  expect(unsafe.status).toBe(400);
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
