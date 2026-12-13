import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toStreamMessage } from '../../src/api/stream.js';
import { chatMessagesCursorSql, chatsService, sanitizeAgentText } from '../../src/domain/chats.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { findSecret } from '@docket/shared';
import { startHarness, type ContractHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const start = async () => {
  h = await startHarness();
  return h.server;
};
let requestNo = 0;
type ChatTestBody = {
  chat: { id: string; scope: string; status: string; version: number };
  message: { id: string };
  turn: { id: string; state: string };
  messages: { id: string; body: string }[];
  next_before: string | null;
};
const request = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const chatId = /^\/api\/chats\/(ch_[^/]+)\/(?:messages|stop)/.exec(path)?.[1];
  const automatic =
    !!chatId &&
    method !== 'GET' &&
    body !== undefined &&
    typeof body === 'object' &&
    body !== null &&
    !('expected_version' in body);
  const version = () =>
    (
      h!.server.runtime.db.sqlite.prepare('SELECT version FROM chats WHERE id = ?').get(chatId) as
        { version: number } | undefined
    )?.version ?? 0;
  const payload = automatic
    ? { ...(body as object), expected_version: version(), idempotency_key: `test-${++requestNo}` }
    : body;
  const send = async (value: unknown) => {
    const r = await h!.server.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...(value === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: value === undefined ? undefined : JSON.stringify(value),
    });
    return {
      status: r.status,
      data: r.headers.get('content-type')?.includes('application/json')
        ? ((await r.json()) as ChatTestBody)
        : ({} as ChatTestBody),
    };
  };
  const first = await send(payload);
  if (automatic && first.status === 409)
    return send({ ...(payload as object), expected_version: version() });
  return first;
};
const advisorId = async () => {
  const result = await request('GET', '/api/projects/RCP/chats/advisor');
  expect(result.status).toBe(200);
  return result.data.chat.id as string;
};

describe('DKT-424 chat store and owner API', () => {
  it('carries the turn trigger on agent messages in initial and paged reads', async () => {
    await start();
    const id = await advisorId();
    const sent = await request('POST', `/api/chats/${id}/messages`, { body: 'Please help' });
    expect(sent.status).toBe(200);
    const db = h!.server.runtime.db.sqlite;
    db.prepare(
      "INSERT INTO chat_messages (id,chat_id,author,turn_id,kind,body,created_at) VALUES ('cm_reply',?,'agent',?,'text','Reply',?)",
    ).run(id, sent.data.turn.id, '2026-12-12T01:00:01Z');
    for (const path of [`/api/projects/RCP/chats/advisor`, `/api/chats/${id}/messages`]) {
      const read = await request('GET', path);
      expect(read.status).toBe(200);
      const reply = read.data.messages.find((message) => message.id === 'cm_reply') as
        ({ turn_trigger_json?: string } & ChatTestBody['messages'][number]) | undefined;
      expect(JSON.parse(reply?.turn_trigger_json ?? 'null')).toEqual([
        { type: 'owner_message', message_id: sent.data.message.id },
      ]);
    }
    const event = db
      .prepare(
        "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,mutation_id) VALUES (?,'system','RCP','RCP-1','run.ended','Run finished','wake-test')",
      )
      .run('2026-12-12T01:00:02Z');
    db.prepare('UPDATE chat_turns SET trigger_json = ? WHERE id = ?').run(
      JSON.stringify([
        {
          type: 'wake',
          events: [
            {
              type: 'run.ended',
              event_cursor: Number(event.lastInsertRowid),
              reason: 'Run finished',
            },
          ],
        },
      ]),
      sent.data.turn.id,
    );
    const wake = await request('GET', `/api/chats/${id}/messages`);
    const reply = wake.data.messages.find((message) => message.id === 'cm_reply') as
      ({ turn_trigger_json?: string } & ChatTestBody['messages'][number]) | undefined;
    expect(JSON.parse(reply?.turn_trigger_json ?? 'null')[0].events[0]).toMatchObject({
      type: 'run.ended',
      item_id: 'RCP-1',
    });
  });

  it('adds empty tables to populated databases and removes chat data on project deletion', async () => {
    const s = await start();
    const db = s.runtime.db.sqlite;
    const before = (
      db.prepare('SELECT count(*) AS n FROM items WHERE project_key = ?').get('RCP') as {
        n: number;
      }
    ).n;
    for (const table of ['chats', 'chat_messages', 'chat_turns']) {
      expect((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
    expect(
      (
        db.prepare('SELECT count(*) AS n FROM items WHERE project_key = ?').get('RCP') as {
          n: number;
        }
      ).n,
    ).toBe(before);
    const chat = (await request('GET', '/api/projects/RCP/chats/advisor')).data.chat;
    expect(
      (await request('POST', `/api/chats/${chat.id}/messages`, { body: 'hello' })).status,
    ).toBe(200);
    expect((await request('DELETE', '/api/projects/RCP', { confirm_key: 'RCP' })).status).toBe(200);
    for (const table of ['chats', 'chat_messages', 'chat_turns']) {
      expect((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
  });

  it('reads advisor and epic chats, queues ordered sends, pages, deletes queued text and stops', async () => {
    await start();
    const advisor = await request('GET', '/api/projects/RCP/chats/advisor');
    const epic = await request('GET', '/api/items/RCP-1/chat');
    expect(advisor.status).toBe(200);
    expect(epic.status).toBe(200);
    expect(advisor.data.chat.scope).toBe('advisor');
    expect(epic.data.chat.scope).toBe('epic');
    const id = advisor.data.chat.id as string;
    const browserGet = await h!.server.app.request(`${ORIGIN}/api/projects/RCP/chats/advisor`, {
      headers: { origin: ORIGIN },
    });
    const cookie = browserGet.headers.get('set-cookie') ?? '';
    const csrf = /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '';
    const tabHeaders = { origin: ORIGIN, cookie, 'x-docket-csrf': csrf };
    const [first, second] = await Promise.all([
      request('POST', `/api/chats/${id}/messages`, { body: 'first' }, tabHeaders),
      request('POST', `/api/chats/${id}/messages`, { body: 'second' }, tabHeaders),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.data.turn.id).toBe(second.data.turn.id);
    expect(second.data.message.id).not.toBe(first.data.message.id);
    const messages = (await request('GET', `/api/chats/${id}/messages`)).data.messages;
    expect(messages.map((m) => m.body).sort()).toEqual(['first', 'second']);
    const storedTurn = h!.server.runtime.db.sqlite
      .prepare('SELECT trigger_json FROM chat_turns WHERE id = ?')
      .get(first.data.turn.id) as { trigger_json: string };
    expect(
      (JSON.parse(storedTurn.trigger_json) as { message_id: string }[]).map((t) => t.message_id),
    ).toEqual(messages.map((m) => m.id).reverse());
    expect(
      (await request('DELETE', `/api/chats/${id}/messages/${second.data.message.id}`, {})).status,
    ).toBe(200);
    const stopped = await request('POST', `/api/chats/${id}/stop`, {});
    expect(stopped.status).toBe(200);
    expect(stopped.data.turn.state).toBe('interrupted');
    const changes = h!.server.runtime.db.sqlite
      .prepare("SELECT data FROM events WHERE type = 'chat.updated' ORDER BY seq")
      .all() as { data: string }[];
    expect(changes).toHaveLength(4);
    expect(JSON.parse(changes[2]!.data).message).toMatchObject({
      old: { id: second.data.message.id },
      new: null,
    });
    expect(JSON.parse(changes[3]!.data).turn).toMatchObject({
      old: { state: 'queued' },
      new: { state: 'interrupted' },
    });
  });

  it('queues the next turn when the current turn is running', async () => {
    await start();
    const id = await advisorId();
    const first = await request('POST', `/api/chats/${id}/messages`, { body: 'first' });
    const sql = h!.server.runtime.db.sqlite;
    sql.prepare("UPDATE chat_turns SET state = 'running' WHERE id = ?").run(first.data.turn.id);
    const second = await request('POST', `/api/chats/${id}/messages`, { body: 'second' });
    expect(second.data.turn.id).not.toBe(first.data.turn.id);
    const third = await request('POST', `/api/chats/${id}/messages`, { body: 'third' });
    expect(third.data.turn.id).toBe(second.data.turn.id);
    expect(
      (await request('DELETE', `/api/chats/${id}/messages/${first.data.message.id}`, {})).status,
    ).toBe(409);
    expect(
      (
        sql
          .prepare("SELECT count(*) AS n FROM chat_turns WHERE chat_id = ? AND state = 'queued'")
          .get(id) as { n: number }
      ).n,
    ).toBe(1);
    const stop = await request('POST', `/api/chats/${id}/stop`, {});
    expect(stop.data.turn.id).toBe(first.data.turn.id);
    expect(
      (
        sql.prepare('SELECT state FROM chat_turns WHERE id = ?').get(second.data.turn.id) as {
          state: string;
        }
      ).state,
    ).toBe('queued');
    expect((await request('GET', '/api/projects/RCP/chats/advisor')).data.chat.status).toBe(
      'queued',
    );
  });

  it('requires a current version and replays keyed owner mutations once', async () => {
    await start();
    const id = await advisorId();
    const body = { body: 'once', expected_version: 0, idempotency_key: 'send-once' };
    const first = await request('POST', `/api/chats/${id}/messages`, body);
    expect(first.status).toBe(200);
    expect(first.data.chat.version).toBe(1);
    const replay = await request('POST', `/api/chats/${id}/messages`, body);
    expect(replay.data.message.id).toBe(first.data.message.id);
    expect((await request('GET', `/api/chats/${id}/messages`)).data.messages).toHaveLength(1);
    const stale = await request('POST', `/api/chats/${id}/messages`, {
      body: 'stale',
      expected_version: 0,
      idempotency_key: 'stale-send',
    });
    expect(stale.status).toBe(409);
    expect(
      (stale.data as unknown as { error: { current: { version: number } } }).error.current.version,
    ).toBe(1);
    const stopBody = { expected_version: 1, idempotency_key: 'stop-once' };
    const stopped = await request('POST', `/api/chats/${id}/stop`, stopBody);
    expect(stopped.status).toBe(200);
    expect((await request('POST', `/api/chats/${id}/stop`, stopBody)).data.turn.id).toBe(
      stopped.data.turn.id,
    );
  });

  it('keeps a running chat running when its last queued message is deleted', async () => {
    await start();
    const id = await advisorId();
    const first = await request('POST', `/api/chats/${id}/messages`, { body: 'running' });
    h!.server.runtime.db.sqlite
      .prepare("UPDATE chat_turns SET state = 'running' WHERE id = ?")
      .run(first.data.turn.id);
    const queued = await request('POST', `/api/chats/${id}/messages`, { body: 'queued' });
    expect(
      (await request('DELETE', `/api/chats/${id}/messages/${queued.data.message.id}`, {})).status,
    ).toBe(200);
    expect((await request('GET', '/api/projects/RCP/chats/advisor')).data.chat.status).toBe(
      'running',
    );
  });

  it('requires browser CSRF and records browser or script provenance', async () => {
    await start();
    const id = await advisorId();
    const blocked = await request(
      'POST',
      `/api/chats/${id}/messages`,
      { body: 'from browser' },
      { origin: ORIGIN },
    );
    expect(blocked.status).toBe(403);
    const browserGet = await h!.server.app.request(`${ORIGIN}/api/projects/RCP/chats/advisor`, {
      headers: { origin: ORIGIN },
    });
    const cookie = browserGet.headers.get('set-cookie') ?? '';
    const csrf = /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '';
    const ok = await request(
      'POST',
      `/api/chats/${id}/messages`,
      { body: 'from browser' },
      { origin: ORIGIN, cookie, 'x-docket-csrf': csrf },
    );
    expect(ok.status).toBe(200);
    expect(
      (await request('POST', `/api/chats/${id}/messages`, { body: 'from script' })).status,
    ).toBe(200);
    const events = h!.server.runtime.db.sqlite
      .prepare("SELECT data FROM events WHERE type = 'chat.updated' ORDER BY seq")
      .all() as { data: string }[];
    expect(events.map((e) => JSON.parse(e.data).via)).toEqual(['browser', 'script']);
  });

  it('loads the latest 50 and pages earlier messages with before', async () => {
    await start();
    const id = await advisorId();
    for (let i = 0; i < 52; i++)
      expect(
        (await request('POST', `/api/chats/${id}/messages`, { body: `message ${i}` })).status,
      ).toBe(200);
    const latest = (await request('GET', '/api/projects/RCP/chats/advisor')).data;
    expect(latest.messages).toHaveLength(50);
    expect(latest.messages[0]!.body).toBe('message 51');
    const old = (await request('GET', `/api/chats/${id}/messages?before=${latest.next_before}`))
      .data;
    expect(old.messages.map((m: { body: string }) => m.body)).toEqual(['message 1', 'message 0']);
  });

  it('seeks the message index for a deep before page', async () => {
    await start();
    const plan = h!.server.runtime.db.sqlite
      .prepare(`EXPLAIN QUERY PLAN ${chatMessagesCursorSql}`)
      .all('ch_a_RCP', '2026-12-11T00:00:00.000Z', 'cm_old', 51) as { detail: string }[];
    expect(plan.some(({ detail }) => /chat_messages_page.*\(created_at,id\)</.test(detail))).toBe(
      true,
    );
  });

  it('refuses owner secrets and masks and cuts agent output before storage', async () => {
    await start();
    const id = await advisorId();
    const secret = 'sk-' + 'a'.repeat(25);
    const refused = await request('POST', `/api/chats/${id}/messages`, { body: secret });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.data)).not.toContain(secret);
    const sanitized = sanitizeAgentText(`reply ${secret} ${'x'.repeat(33_000)}`);
    expect(sanitized).not.toContain(secret);
    expect(sanitized).toContain('[masked');
    expect(sanitized).toContain('[cut');
    expect(Buffer.byteLength(sanitized)).toBeLessThanOrEqual(32 * 1024);
    const sent = await request('POST', `/api/chats/${id}/messages`, { body: 'hello' });
    h!.server.runtime.db.sqlite
      .prepare("UPDATE chat_turns SET state = 'running' WHERE id = ?")
      .run(sent.data.turn.id);
    const stored = h!.server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test_agent_reply', args: {} },
      (w) =>
        chatsService.appendAgentText(
          w,
          id,
          sent.data.turn.id,
          `reply ${secret} ${'x'.repeat(33_000)}`,
        ),
    ).result;
    expect(stored.body).toBe(sanitized);
    expect((await request('GET', '/api/projects/RCP/chats/advisor')).data.chat.version).toBe(2);
    expect(
      (
        h!.server.runtime.db.sqlite
          .prepare('SELECT body FROM chat_messages WHERE id = ?')
          .get(stored.id) as { body: string }
      ).body,
    ).toBe(sanitized);
  });

  it('refuses and masks unpatterned service secrets by value', async () => {
    await start();
    const id = await advisorId();
    const known = h!.server.runtime.secrets
      .known()
      .find((value) => value.length >= 16 && !findSecret(value));
    expect(known).toBeDefined();
    const refused = await request('POST', `/api/chats/${id}/messages`, { body: `please ${known}` });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.data)).not.toContain(known);
    const sent = await request('POST', `/api/chats/${id}/messages`, { body: 'ordinary text' });
    h!.server.runtime.db.sqlite
      .prepare("UPDATE chat_turns SET state = 'running' WHERE id = ?")
      .run(sent.data.turn.id);
    const stored = h!.server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test_known_secret_reply', args: {} },
      (w) => chatsService.appendAgentText(w, id, sent.data.turn.id, `reply ${known}`),
    ).result;
    expect(stored.body.includes('[masked secret]')).toBe(true);
    expect(stored.body.includes(known!)).toBe(false);
  });

  it('emits one chat.updated event naming only its chat', async () => {
    await start();
    const id = await advisorId();
    expect((await request('POST', `/api/chats/${id}/messages`, { body: 'one' })).status).toBe(200);
    const rows = h!.server.runtime.db.sqlite
      .prepare(
        "SELECT seq, type, item_id, project_key, data FROM events WHERE type = 'chat.updated'",
      )
      .all() as {
      seq: number;
      type: string;
      item_id: string | null;
      project_key: string | null;
      data: string | null;
    }[];
    expect(rows).toHaveLength(1);
    expect(toStreamMessage(rows[0]!).objects).toEqual([{ kind: 'chat', id }]);
    const change = JSON.parse(rows[0]!.data!) as {
      chat: { old: unknown; new: unknown };
      message: { old: unknown; new: unknown };
      turn: { old: unknown; new: unknown };
    };
    expect(change.chat).toMatchObject({
      old: { status: 'empty', version: 0 },
      new: { status: 'queued', version: 1 },
    });
    expect(change.message).toMatchObject({ old: null, new: { id: expect.stringMatching(/^cm_/) } });
    expect(change.turn).toMatchObject({
      old: null,
      new: { id: expect.stringMatching(/^ct_/), state: 'queued' },
    });
    expect(rows[0]!.data).not.toContain('one');
  });

  it('keeps child-process imports out of server/src', () => {
    const root = resolve(import.meta.dirname, '../../src');
    const scan = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = resolve(dir, entry.name);
        if (entry.isDirectory()) return scan(path);
        if (!/\.ts$/.test(entry.name)) return [];
        return /(?:from\s*['"](?:node:)?child_process|import\s*\(\s*['"](?:node:)?child_process|require\s*\(\s*['"](?:node:)?child_process)/.test(
          readFileSync(path, 'utf8'),
        )
          ? [path]
          : [];
      });
    expect(scan(root)).toEqual([]);
  });
});
