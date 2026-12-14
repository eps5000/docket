import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHarness, type ContractHarness } from './harness.js';
import { ORIGIN } from '../integration/harness.js';

const HOST = 'dkt431_host_capability_1234567890';
let h: ContractHarness | undefined;
type TestData = {
  version_no: number;
  content_md: string;
  memory_md: string;
  role_skill_key: string | null;
  brief_md: string | null;
  digest_text: string;
  memory_marks: { entry: string; item_id: string; live_status: string }[];
  messages: { body: string }[];
};
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function request(method: string, path: string, body?: object, host = false) {
  const response = await h!.server.app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(host ? { 'x-docket-host-capability': HOST } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    data: response.headers.get('content-type')?.includes('application/json')
      ? (JSON.parse(text) as TestData)
      : ({} as TestData),
  };
}

describe('DKT-431 advisor memory and fresh seed', () => {
  it.each(['advisor', 'planner', 'producer'])(
    'keeps the run-ID instruction for %s with and without a skill',
    async (role) => {
      h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: HOST } });
      const db = h.server.runtime.db.sqlite;
      expect(
        (
          await request('POST', '/api/chats/ch_a_RCP/messages', {
            body: 'start',
            expected_version: 0,
            idempotency_key: `brief-${role}`,
          })
        ).status,
      ).toBe(200);
      db.prepare("UPDATE chats SET scope = ?, role = ?, item_id = ? WHERE id = 'ch_a_RCP'").run(
        role === 'advisor' ? 'advisor' : 'epic',
        role,
        role === 'advisor' ? null : 'RCP-1',
      );
      const key = `skill:docket-${role}`;
      const prior = db
        .prepare('SELECT id, current_version_id FROM agent_files WHERE key = ? LIMIT 1')
        .get(key) as { id: string; current_version_id: string | null } | undefined;
      if (prior)
        db.prepare('UPDATE agent_files SET current_version_id = NULL WHERE id = ?').run(prior.id);
      const without = await request('GET', '/agent/chats/ch_a_RCP/seed', undefined, true);
      expect(without.status).toBe(200);
      expect(without.data.brief_md).toContain('Do not write run IDs in your replies.');
      const fileId = prior?.id ?? `af_dkt693_${role}`;
      if (!prior)
        db.prepare(
          "INSERT INTO agent_files (id, key, layer, created_at, updated_at) VALUES (?, ?, 'bundled', '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z')",
        ).run(fileId, key);
      const versionId = `afv_dkt693_${role}`;
      db.prepare(
        "INSERT INTO agent_file_versions (id, file_id, version_no, content, sha256, author, created_at, updated_at) VALUES (?, ?, 99, 'test skill', ?, 'system', '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z')",
      ).run(versionId, fileId, '0'.repeat(64));
      db.prepare('UPDATE agent_files SET current_version_id = ? WHERE id = ?').run(
        versionId,
        fileId,
      );
      const withSkill = await request('GET', '/agent/chats/ch_a_RCP/seed', undefined, true);
      expect(withSkill.status).toBe(200);
      expect(withSkill.data.role_skill_key).toBe(key);
      expect(withSkill.data.brief_md).toContain('Do not write run IDs in your replies.');
    },
  );

  it('versions owner edits, rejects stale and secret-like writes, and permits agent project entries', async () => {
    h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: HOST } });
    const path = '/api/projects/RCP/documents/advisor-memory.md';
    const first = await request('PUT', path, {
      content_md: '- RCP-1 is planning (owner note, 2026-11-01)\n',
      expected_version: 0,
      idempotency_key: 'first-memory',
    });
    expect(first.status).toBe(200);
    expect(first.data.version_no).toBe(1);
    expect((await request('GET', path)).data.content_md).toContain('RCP-1 is planning');
    expect(
      (
        await request('PUT', path, {
          content_md: '- RCP-1 is ready (owner note, 2026-11-02)\n',
          expected_version: 0,
          idempotency_key: 'stale-memory',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request('PUT', path, {
          content_md: '- token ghp_abcdefghijklmnopqrstuvwxyz1234567890 (owner note, 2026-11-02)\n',
          expected_version: 1,
          idempotency_key: 'secret-memory',
        })
      ).status,
    ).toBe(400);
    const agent = await h.call('put_document', {
      project: 'RCP',
      name: 'advisor-memory.md',
      kind: 'other',
      content_text: '- RCP-1 is ready (advisor chat, 2026-11-02)\n',
    });
    expect(agent.isError).not.toBe(true);
    expect((await request('GET', path)).data.version_no).toBe(2);
  });

  it('seeds role, memory, 30 newest messages, digest, and marks only later item-status changes', async () => {
    h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: HOST } });
    const db = h.server.runtime.db.sqlite;
    const saved = await request('PUT', '/api/projects/RCP/documents/advisor-memory.md', {
      content_md:
        '- RCP-1 is planning (owner note, 2026-01-01)\n- RCP-2 has a note (owner note, 2027-01-01)\n',
      expected_version: 0,
      idempotency_key: 'seed-memory',
    });
    expect(saved.status).toBe(200);
    // A fixture with a status transition after the dated entry.
    db.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-1'").run();
    db.prepare(
      "INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id) VALUES ('2026-02-01T00:00:00.000Z', 'owner', 'RCP', 'RCP-1', 'item.status_changed', 'status change', ?, 'mut_dkt431')",
    ).run(JSON.stringify({ status: { old: 'planning', new: 'done' } }));
    const sent = await request('POST', '/api/chats/ch_a_RCP/messages', {
      body: 'start',
      expected_version: 0,
      idempotency_key: 'seed-chat',
    });
    expect(sent.status).toBe(200);
    const addMessage = db.prepare(
      "INSERT INTO chat_messages (id, chat_id, author, kind, body, created_at) VALUES (?, 'ch_a_RCP', 'owner', 'text', ?, ?)",
    );
    for (let i = 0; i < 35; i++)
      addMessage.run(
        `cm_seed${i}`,
        `message ${i}`,
        new Date(Date.UTC(2026, 10, 6, 12, i)).toISOString(),
      );
    const seed = await request('GET', '/agent/chats/ch_a_RCP/seed', undefined, true);
    expect(seed.status).toBe(200);
    expect(seed.data.memory_md).toContain('RCP-1 is planning');
    expect(seed.data.role_skill_key === 'skill:docket-advisor' || seed.data.brief_md).toBeTruthy();
    expect(seed.data.digest_text).toBeTruthy();
    expect(seed.data.memory_marks).toEqual([
      {
        entry: '- RCP-1 is planning (owner note, 2026-01-01)',
        item_id: 'RCP-1',
        live_status: 'done',
      },
    ]);
    expect(seed.data.messages).toHaveLength(30);
    expect(seed.data.messages.at(-1)!.body).toBe('message 34');
    expect((await request('GET', '/agent/chats/ch_a_RCP/seed')).status).toBe(403);
  });

  it('marks every accepted entry and batches status lookups past 500 item references', async () => {
    h = await startHarness({ env: { DOCKET_HOST_RECEIPT_KEY: HOST } });
    const db = h.server.runtime.db.sqlite;
    const content = Array.from({ length: 250 }, (_, i) => {
      const live = i === 0 || i === 249 ? 'RCP-1; ' : '';
      return `- ${live}note ${i}; RCP-${1000 + i * 3}, RCP-${1001 + i * 3}, RCP-${1002 + i * 3} (owner note, 2026-01-01)`;
    }).join('\n');
    expect(
      (
        await request('PUT', '/api/projects/RCP/documents/advisor-memory.md', {
          content_md: `${content}\n`,
          expected_version: 0,
          idempotency_key: 'long-memory',
        })
      ).status,
    ).toBe(200);
    db.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-1'").run();
    db.prepare(
      "INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id) VALUES ('2026-02-01T00:00:00.000Z', 'owner', 'RCP', 'RCP-1', 'item.status_changed', 'status change', ?, 'mut_dkt431_many')",
    ).run(JSON.stringify({ status: { old: 'planning', new: 'done' } }));
    expect(
      (
        await request('POST', '/api/chats/ch_a_RCP/messages', {
          body: 'start',
          expected_version: 0,
          idempotency_key: 'long-memory-chat',
        })
      ).status,
    ).toBe(200);
    const prepare = vi.spyOn(db, 'prepare');
    try {
      const seed = await request('GET', '/agent/chats/ch_a_RCP/seed', undefined, true);
      expect(seed.status).toBe(200);
      expect(seed.data.memory_marks).toHaveLength(2);
      expect(seed.data.memory_marks[0]?.entry).toContain('note 0');
      expect(seed.data.memory_marks.at(-1)?.entry).toContain('note 249');
      const batchedEvents = prepare.mock.calls.filter(([sql]) =>
        String(sql).includes('MAX(at) AS latest_at FROM events'),
      );
      const batchedItems = prepare.mock.calls.filter(([sql]) =>
        String(sql).includes('SELECT id, status FROM items WHERE project_key'),
      );
      expect(batchedEvents).toHaveLength(2);
      expect(batchedItems).toHaveLength(2);
      for (const [sql] of [...batchedEvents, ...batchedItems])
        expect((String(sql).match(/\?/g) ?? []).length).toBeLessThanOrEqual(501);
    } finally {
      prepare.mockRestore();
    }
  });
});
