import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toStreamMessage } from '../../src/api/stream.js';
import { sanitizeAgentText } from '../../src/domain/chats.js';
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
const request = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const r = await h!.server.app.request(`${ORIGIN}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: r.status,
    data: r.headers.get('content-type')?.includes('application/json')
      ? ((await r.json()) as Record<string, any>)
      : {},
  };
};
const advisorId = async () => {
  const result = await request('GET', '/api/projects/RCP/chats/advisor');
  expect(result.status).toBe(200);
  return result.data.chat.id as string;
};

describe('DKT-424 chat store and owner API', () => {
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
    const first = await request('POST', `/api/chats/${id}/messages`, { body: 'first' });
    const second = await request('POST', `/api/chats/${id}/messages`, { body: 'second' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.data.turn.id).toBe(second.data.turn.id);
    expect(second.data.message.id).not.toBe(first.data.message.id);
    expect(
      (await request('GET', `/api/chats/${id}/messages`)).data.messages.map(
        (m: { body: string }) => m.body,
      ),
    ).toEqual(['second', 'first']);
    expect(
      (await request('DELETE', `/api/chats/${id}/messages/${second.data.message.id}`, {})).status,
    ).toBe(200);
    const stopped = await request('POST', `/api/chats/${id}/stop`, {});
    expect(stopped.status).toBe(200);
    expect(stopped.data.turn.state).toBe('interrupted');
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
    expect(latest.messages[0].body).toBe('message 51');
    const old = (await request('GET', `/api/chats/${id}/messages?before=${latest.next_before}`))
      .data;
    expect(old.messages.map((m: { body: string }) => m.body)).toEqual(['message 1', 'message 0']);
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
  });

  it('emits one chat.updated event naming only its chat', async () => {
    await start();
    const id = await advisorId();
    expect((await request('POST', `/api/chats/${id}/messages`, { body: 'one' })).status).toBe(200);
    const rows = h!.server.runtime.db.sqlite
      .prepare(
        "SELECT seq, type, item_id, project_key, data FROM events WHERE type = 'chat.updated'",
      )
      .all() as any[];
    expect(rows).toHaveLength(1);
    expect(toStreamMessage(rows[0]).objects).toEqual([{ kind: 'chat', id }]);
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
