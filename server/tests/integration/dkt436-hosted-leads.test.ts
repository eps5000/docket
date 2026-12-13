import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { loadSampleSeed } from '../../src/db/seed/loader.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { queueTurn } from '../../src/domain/chat-turns.js';
import { mcpClientScript } from '../../src/domain/mcp-client-script.js';
import { tempDir } from '../helpers.js';
import { ORIGIN, createTestServer, parseSetCookies, type TestServer } from './harness.js';

let s: TestServer;
let sequence = 0;
const HOST_KEY = 'dkt436_host_capability_1234567890123456';
const require = createRequire(import.meta.url);
beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: HOST_KEY } });
  loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
  sequence = 0;
});
afterEach(() => s.cleanup());

const sql = () => s.runtime.db.sqlite;
const freePort = () =>
  new Promise<number>((resolve) => {
    const socket = createServer().listen(0, '127.0.0.1', () => {
      const port = (socket.address() as AddressInfo).port;
      socket.close(() => resolve(port));
    });
  });
function epic(): string {
  return s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.create', args: {} }, (w) =>
    s.runtime.services.items.create(w, {
      project: 'RCP',
      type: 'Epic',
      title: 'Hosted planning',
      priority: 2,
      status: 'inbox',
    }),
  ).result.id;
}
function version(id: string): number {
  return (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number })
    .version;
}
function chatVersion(id: string): number {
  return (
    (
      sql().prepare('SELECT version FROM chats WHERE id = ?').get(`ch_e_${id}`) as
        { version: number } | undefined
    )?.version ?? 0
  );
}
function enableChats() {
  sql()
    .prepare(
      'INSERT INTO chat_settings (project_key, agent, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
    .run('RCP', 'codex', s.clock.now().toISOString(), s.clock.now().toISOString());
}
async function owner(method: string, path: string, body?: unknown) {
  const bootstrap = await s.request('/api/bootstrap');
  const csrf = parseSetCookies(bootstrap).docket_csrf!.value;
  const response = await s.request(path, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      cookie: `docket_csrf=${csrf}`,
      'x-docket-csrf': csrf,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
async function host(path: string, body: object, lease?: string) {
  const response = await s.request(path, {
    method: 'POST',
    headers: {
      'x-docket-host-capability': HOST_KEY,
      ...(lease ? { 'x-docket-turn-lease': lease } : {}),
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
async function hostWait() {
  const response = await s.request('/agent/chats/turns/wait', {
    headers: { 'x-docket-host-capability': HOST_KEY },
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
const startPlanning = (id: string) =>
  owner('POST', `/api/items/${id}/planning-request`, { expected_version: version(id) });
const readChat = (id: string) => owner('GET', `/api/items/${id}/chat`);
const send = (id: string) =>
  owner('POST', `/api/chats/ch_e_${id}/messages`, {
    body: `hello ${++sequence}`,
    expected_version: chatVersion(id),
    idempotency_key: `dkt436-${sequence}`,
  });

describe('DKT-436 hosted epic leads', () => {
  it('undo of Start planning cancels its queued turn and returns the epic to Inbox', async () => {
    enableChats();
    const id = epic();
    const requested = await startPlanning(id);
    expect(requested.status).toBe(200);
    const undone = await owner('POST', `/api/mutations/${requested.body.mutation_id}/undo`, {});
    expect(undone.status).toBe(200);
    expect(
      (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status,
    ).toBe('inbox');
    expect(
      (
        sql()
          .prepare("SELECT count(*) AS n FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
          .get(`ch_e_${id}`) as { n: number }
      ).n,
    ).toBe(0);
  });

  it('keeps Start planning undoable when a reopened epic needs a chat role change', async () => {
    enableChats();
    const id = epic();
    expect((await send(id)).status).toBe(200);
    sql().prepare("UPDATE chat_turns SET state = 'done' WHERE chat_id = ?").run(`ch_e_${id}`);
    sql().prepare("UPDATE chats SET status = 'idle' WHERE id = ?").run(`ch_e_${id}`);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
    expect((await send(id)).status).toBe(200);
    sql().prepare("UPDATE chat_turns SET state = 'done' WHERE chat_id = ?").run(`ch_e_${id}`);
    sql().prepare("UPDATE chats SET status = 'idle' WHERE id = ?").run(`ch_e_${id}`);
    sql().prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(id);
    const requested = await startPlanning(id);
    expect(requested.status).toBe(200);
    expect(
      (await owner('POST', `/api/mutations/${requested.body.mutation_id}/undo`, {})).status,
    ).toBe(200);
    expect(
      (
        sql()
          .prepare("SELECT count(*) AS n FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
          .get(`ch_e_${id}`) as { n: number }
      ).n,
    ).toBe(0);
  });

  it('withdrawal cancels the queued planner turn and Undo of withdrawal restores it', async () => {
    enableChats();
    const id = epic();
    expect((await startPlanning(id)).status).toBe(200);
    const withdrawn = await owner('DELETE', `/api/items/${id}/planning-request`, {
      expected_version: version(id),
    });
    expect(withdrawn.status).toBe(200);
    expect(
      (
        sql()
          .prepare("SELECT count(*) AS n FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
          .get(`ch_e_${id}`) as { n: number }
      ).n,
    ).toBe(0);
    expect(
      (await owner('POST', `/api/mutations/${withdrawn.body.mutation_id}/undo`, {})).status,
    ).toBe(200);
    expect(
      (
        sql()
          .prepare("SELECT count(*) AS n FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
          .get(`ch_e_${id}`) as { n: number }
      ).n,
    ).toBe(1);
  });

  it('queues exactly one planning_request turn on Start planning when chats are enabled, even with no runner', async () => {
    enableChats();
    const id = epic();
    expect((await startPlanning(id)).status).toBe(200);
    const turns = sql()
      .prepare('SELECT trigger_json FROM chat_turns WHERE chat_id = ?')
      .all(`ch_e_${id}`) as { trigger_json: string }[];
    expect(turns).toHaveLength(1);
    expect(JSON.parse(turns[0]!.trigger_json)).toEqual([
      { type: 'planning_request', chat_role: 'planner' },
    ]);
    expect((await readChat(id)).body.chat.role).toBe('planner');
    expect((await startPlanning(id)).status).toBe(409);
    expect(
      (
        sql()
          .prepare('SELECT count(*) AS n FROM chat_turns WHERE chat_id = ?')
          .get(`ch_e_${id}`) as { n: number }
      ).n,
    ).toBe(1);
  });

  it('keeps the existing planning request flow when chats are off', async () => {
    const id = epic();
    expect((await startPlanning(id)).status).toBe(200);
    expect(
      (
        sql()
          .prepare('SELECT count(*) AS n FROM chat_turns WHERE chat_id = ?')
          .get(`ch_e_${id}`) as { n: number }
      ).n,
    ).toBe(0);
    expect(
      (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status,
    ).toBe('planning');
  });

  it('uses the current role if an old queued turn is claimed after the epic reaches Ready', async () => {
    enableChats();
    const id = epic();
    expect((await startPlanning(id)).status).toBe(200);
    const turn = sql().prepare('SELECT id FROM chat_turns WHERE chat_id = ?').get(`ch_e_${id}`) as {
      id: string;
    };
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
    const claim = await host(`/agent/chats/turns/${turn.id}/claim`, {
      idempotency_key: 'dkt436-late-claim',
    });
    expect(claim.status).toBe(200);
    expect(claim.body.role).toBe('producer');
    expect((await readChat(id)).body.messages.map((m: { body: string }) => m.body)).toContain(
      'The producer is now leading this chat.',
    );
  });

  it('does not offer or claim a queued turn while the epic is terminal, then resumes after reopening', async () => {
    enableChats();
    const id = epic();
    expect((await startPlanning(id)).status).toBe(200);
    const turn = sql().prepare('SELECT id FROM chat_turns WHERE chat_id = ?').get(`ch_e_${id}`) as {
      id: string;
    };
    for (const terminal of ['done', 'canceled']) {
      sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(terminal, id);
      expect((await hostWait()).body.turn).toBeNull();
      expect(
        (
          await host(`/agent/chats/turns/${turn.id}/claim`, {
            idempotency_key: `terminal-${terminal}`,
          })
        ).status,
      ).toBe(409);
    }
    sql().prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(id);
    expect((await hostWait()).body.turn.id).toBe(turn.id);
    expect(
      (await host(`/agent/chats/turns/${turn.id}/claim`, { idempotency_key: 'reopened' })).status,
    ).toBe(200);
  });

  it('returns the phase-derived role from agent selection and read-marker mutations', async () => {
    const id = epic();
    expect((await send(id)).status).toBe(200);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
    expect(
      (
        await host('/agent/chats/runner-heartbeat', {
          version: 'test',
          agents: [{ name: 'codex', state: 'configured' }],
        })
      ).status,
    ).toBe(200);
    const selected = await owner('PUT', `/api/chats/ch_e_${id}/agent`, {
      agent: 'codex',
      expected_version: chatVersion(id),
      idempotency_key: 'select-after-ready',
    });
    expect(selected.status).toBe(200);
    expect(selected.body.chat.role).toBe('producer');
    sql()
      .prepare(
        "INSERT INTO chat_messages (id, chat_id, author, turn_id, kind, body, created_at) VALUES ('cm_DKT436REPLY', ?, 'agent', NULL, 'text', 'reply', ?)",
      )
      .run(`ch_e_${id}`, s.clock.now().toISOString());
    const read = await owner('POST', `/api/chats/ch_e_${id}/read`, {
      message_id: 'cm_DKT436REPLY',
      expected_version: chatVersion(id),
      idempotency_key: 'read-after-ready',
    });
    expect(read.status).toBe(200);
    expect(read.body.chat.role).toBe('producer');
  });

  it('derives the role from phase, refuses terminal epic messages, restores on reopen and shows a role-change line on the next turn', async () => {
    const id = epic();
    expect((await send(id)).status).toBe(200);
    expect((await readChat(id)).body.chat.role).toBe('planner');
    sql().prepare('UPDATE items SET status = ? WHERE id = ?').run('ready', id);
    expect((await readChat(id)).body.chat.role).toBe('producer');
    expect((await send(id)).status).toBe(200);
    const lines = (await readChat(id)).body.messages.filter(
      (m: { kind: string }) => m.kind === 'line',
    );
    expect(lines.map((m: { body: string }) => m.body)).toContain(
      'The producer is now leading this chat.',
    );
    for (const terminal of ['done', 'canceled']) {
      sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(terminal, id);
      const refused = await send(id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain(
        `This epic is ${terminal}; its chat is read-only.`,
      );
      expect((await readChat(id)).body.chat.role).toBe('producer');
      sql().prepare('UPDATE items SET status = ? WHERE id = ?').run('planning', id);
      expect((await send(id)).status).toBe(200);
    }
    expect((await readChat(id)).body.chat.role).toBe('planner');
  });

  it('binds planner and producer runs to the registered chat bridge session', async () => {
    const port = await freePort();
    await s.cleanup();
    s = createTestServer({
      env: {
        DOCKET_HOST_RECEIPT_KEY: HOST_KEY,
        DOCKET_ALLOWED_HOSTS: `127.0.0.1:7420,127.0.0.1:${port}`,
      },
    });
    loadSampleSeed(s.runtime.db, { now: s.clock.now(), docsDir: s.runtime.config.paths.docs });
    const listener = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const server = serve({ fetch: s.app.fetch, hostname: '127.0.0.1', port }, () =>
        resolve(server),
      );
    });
    const tmp = tempDir('dkt436-real-bridge-');
    const script = join(tmp.dir, 'docket-mcp.cjs');
    writeFileSync(script, mcpClientScript());
    type Bridge = {
      call(
        name: string,
        args?: Record<string, unknown>,
      ): Promise<{ isError?: boolean; structuredContent?: { run_id: string; session_id: string } }>;
      close(): Promise<void>;
    };
    const bridgeFactory = require(script) as (options: Record<string, unknown>) => Bridge;
    const bridgeOptions = {
      url: `http://127.0.0.1:${port}`,
      token: s.runtime.secrets.agentToken(),
      clientName: 'codex',
      store: join(tmp.dir, 'private'),
    };
    const plannerBridge = bridgeFactory(bridgeOptions);
    let producerBridge: Bridge | undefined;
    try {
      enableChats();
      const id = epic();
      expect((await startPlanning(id)).status).toBe(200);
      // Seed the turn explicitly here so the run bridge is checked independently
      // of Start planning's queue insertion above.
      const turn = s.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'test.turn', args: {} },
        (w) => queueTurn(w, `ch_e_${id}`, { type: 'planning_request' }),
      ).result;
      // The fake runner registers the fake ACP agent's bridge session.
      const session = (await plannerBridge.call('whoami')).structuredContent!.session_id as string;
      const plannerClaim = await host(`/agent/chats/turns/${turn.id}/claim`, {
        idempotency_key: 'dkt436-planner-claim',
      });
      expect(plannerClaim.status).toBe(200);
      const plannerLease = plannerClaim.body.lease_token as string;
      expect(
        (
          await host(
            `/agent/chats/turns/${turn.id}/session`,
            {
              mcp_session_id: session,
              agent_session_id: 'acp-planner',
              agent: 'codex',
            },
            plannerLease,
          )
        ).status,
      ).toBe(200);
      const leadResult = await plannerBridge.call('claim_lead', {
        id,
        agent_label: 'hosted-planner',
      });
      expect(leadResult.isError).not.toBe(true);
      const lead = leadResult.structuredContent!;
      const childResult = await plannerBridge.call('start_run', {
        id,
        parent_run_id: lead.run_id,
        agent_label: 'hosted-planner',
      });
      expect(childResult.isError).not.toBe(true);
      const child = childResult.structuredContent!;
      expect(
        sql()
          .prepare('SELECT parent_run_id, session_id FROM runs WHERE id = ?')
          .get(child.run_id) as object,
      ).toMatchObject({ parent_run_id: lead.run_id, session_id: session });
      const tagged = sql()
        .prepare(
          "SELECT data FROM events WHERE type = 'claim.granted' AND item_id = ? ORDER BY seq DESC LIMIT 1",
        )
        .get(id) as { data: string };
      expect(JSON.parse(tagged.data).chat_turn).toBe(turn.id);
      expect(
        (
          await host(
            `/agent/chats/turns/${turn.id}/finish`,
            {
              outcome: 'ok',
              idempotency_key: 'dkt436-planner-finish',
            },
            plannerLease,
          )
        ).status,
      ).toBe(200);
      sql()
        .prepare("UPDATE runs SET state = 'finished' WHERE id IN (?, ?)")
        .run(lead.run_id, child.run_id);
      sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
      s.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.producer-turn', args: {} }, (w) =>
        queueTurn(w, `ch_e_${id}`, { type: 'owner_message', message_id: 'cm_test' }),
      );
      const producerTurn = sql()
        .prepare("SELECT id FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
        .get(`ch_e_${id}`) as { id: string };
      await plannerBridge.close();
      producerBridge = bridgeFactory({
        ...bridgeOptions,
        store: join(tmp.dir, 'producer-private'),
      });
      const producerSession = (await producerBridge.call('whoami')).structuredContent!
        .session_id as string;
      const producerClaim = await host(`/agent/chats/turns/${producerTurn.id}/claim`, {
        idempotency_key: 'dkt436-producer-claim',
      });
      expect(producerClaim.status).toBe(200);
      expect(
        (
          await host(
            `/agent/chats/turns/${producerTurn.id}/session`,
            {
              mcp_session_id: producerSession,
              agent_session_id: 'acp-producer',
              agent: 'codex',
            },
            producerClaim.body.lease_token as string,
          )
        ).status,
      ).toBe(200);
      const producerResult = await producerBridge.call('claim_lead', {
        id,
        agent_label: 'hosted-producer',
      });
      expect(producerResult.isError).not.toBe(true);
      const producer = producerResult.structuredContent!;
      expect(
        sql()
          .prepare('SELECT is_lead, session_id FROM runs WHERE id = ?')
          .get(producer.run_id) as object,
      ).toMatchObject({ is_lead: 1, session_id: producerSession });
      expect((await readChat(id)).body.messages.map((m: { body: string }) => m.body)).toContain(
        'The producer is now leading this chat.',
      );
    } finally {
      await producerBridge?.close();
      await plannerBridge.close();
      (listener as typeof listener & { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
      tmp.cleanup();
    }
  });
});
