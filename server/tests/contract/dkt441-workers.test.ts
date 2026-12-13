import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ORIGIN, readUntil, type TestServer } from '../integration/harness.js';
import { runAdmission } from '../../src/domain/run-admission.js';

let s: TestServer;
beforeEach(() => {
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '2' } });
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'planning' });
  s.runtime.db.sqlite.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-1'").run();
});
afterEach(async () => s.cleanup());

let requestNo = 0;
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  s.request(path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body:
      body === undefined
        ? undefined
        : JSON.stringify(
            method === 'GET' || method === 'DELETE'
              ? body
              : { ...(body as object), idempotency_key: `worker-test-${++requestNo}` },
          ),
  });

describe('DKT-441 owner worker routes', () => {
  it('creates and edits local, SSH and box machines, rejecting secrets and recording browser/script via', async () => {
    const browser = await s.request('/api/projects/RCP/chat-settings', {
      headers: { origin: ORIGIN },
    });
    const cookie = browser.headers.get('set-cookie') ?? '';
    const csrf = /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '';
    const local = { name: 'This PC', kind: 'local', config: {}, slots: 2, sort: 0 };
    expect(
      (await call('POST', '/api/worker-machines', local, { origin: ORIGIN, cookie })).status,
    ).toBe(403);
    const made = await call('POST', '/api/worker-machines', local, {
      origin: ORIGIN,
      cookie,
      'x-docket-csrf': csrf,
    });
    expect(made.status).toBe(200);
    const localRow = (await made.json()) as { machine: { id: string } };
    expect(
      (
        await call('POST', '/api/worker-machines', {
          name: 'Server',
          kind: 'ssh',
          config: { target: 'home', work_dir: '/work' },
          slots: 3,
          sort: 1,
        })
      ).status,
    ).toBe(200);
    const box = await call('POST', '/api/worker-machines', {
      name: 'Box',
      kind: 'box',
      config: {
        provider: 'test',
        create: ['devbox', 'create'],
        reach: ['devbox', 'ssh'],
        list: ['devbox', 'list'],
        delete: ['devbox', 'delete'],
        target: '{name}.devbox.namespace',
        work_dir: '/workspaces/workers',
      },
      slots: 1,
      sort: 2,
      hourly_price_usd: 0.25,
      weekly_cap_usd: 20,
    });
    expect(box.status).toBe(200);
    expect(
      (
        await call('PUT', `/api/worker-machines/${localRow.machine.id}`, {
          name: 'Local',
          kind: 'local',
          config: {},
          slots: 4,
          sort: 0,
          expected_version: 1,
        })
      ).status,
    ).toBe(200);
    expect(
      (await call('POST', '/api/worker-machines', { ...local, secret: 'do-not-store' })).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/worker-machines', {
          name: 'Bad SSH',
          kind: 'ssh',
          config: { target: 'home', work_dir: '/work', token: 'do-not-store' },
          slots: 1,
          sort: 3,
        })
      ).status,
    ).toBe(400);
    const events = s.runtime.db.sqlite
      .prepare("SELECT data FROM events WHERE type = 'worker.updated' ORDER BY seq")
      .all() as { data: string }[];
    expect(events).toHaveLength(4);
    expect(events.map((e) => JSON.parse(e.data).via)).toEqual([
      'browser',
      'script',
      'script',
      'script',
    ]);
  });

  it('streams one worker.updated change for a machine write', async () => {
    const stream = await s.request('/api/stream');
    setTimeout(() => {
      void call('POST', '/api/worker-machines', {
        name: 'This PC',
        kind: 'local',
        config: {},
        slots: 1,
        sort: 0,
      });
    }, 0);
    const text = await readUntil(stream, (part) => part.includes('event: change'));
    expect(text).toContain('"type":"worker.updated"');
    expect(text.match(/event: change/g)).toHaveLength(1);
  });

  it('replays an owner machine create with the same idempotency key once', async () => {
    const body = {
      name: 'This PC',
      kind: 'local',
      config: {},
      slots: 1,
      sort: 0,
      idempotency_key: 'same-machine-request',
    };
    const send = () =>
      s.request('/api/worker-machines', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const first = await send();
    const again = await send();
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM events WHERE type = 'worker.updated'")
        .get(),
    ).toEqual({ n: 1 });
  });

  it('deletes stored worker descendants through the owner project tombstone route', async () => {
    const machine = await call('POST', '/api/worker-machines', {
      project_key: 'RCP',
      name: 'This PC',
      kind: 'local',
      config: {},
      slots: 1,
      sort: 0,
    });
    expect(machine.status).toBe(200);
    const machineId = ((await machine.json()) as { machine: { id: string } }).machine.id;
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id, project_key, item_id, role, machine_id, state, reason, requested_by, created_at) VALUES ('dp_test','RCP','RCP-1','implementer',?,'ended','test','owner','2026-01-01T00:00:00Z')",
      )
      .run(machineId);
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_sessions (id, dispatch_id, agent, started_at) VALUES ('ws_test','dp_test','codex','2026-01-01T00:00:00Z')",
      )
      .run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_messages (id, dispatch_id, `from`, body, state, created_at) VALUES ('msg_test','dp_test','owner','hello','queued','2026-01-01T00:00:00Z')",
      )
      .run();
    const deleted = await call('DELETE', '/api/projects/RCP', { confirm_key: 'RCP' });
    expect(deleted.status).toBe(200);
    for (const table of [
      'worker_machines',
      'worker_settings',
      'dispatches',
      'worker_sessions',
      'worker_messages',
    ])
      expect(s.runtime.db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({
        n: 0,
      });
  });

  it('refuses project deletion while a dispatch is open', async () => {
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id, project_key, item_id, role, state, reason, requested_by, created_at) VALUES ('dp_open','RCP','RCP-1','implementer','working','test','owner','2026-01-01T00:00:00Z')",
      )
      .run();
    const deleted = await call('DELETE', '/api/projects/RCP', { confirm_key: 'RCP' });
    expect(deleted.status).toBe(409);
    expect(
      s.runtime.db.sqlite.prepare("SELECT deleted_at FROM projects WHERE key = 'RCP'").get(),
    ).toEqual({
      deleted_at: null,
    });
    expect(
      s.runtime.db.sqlite.prepare("SELECT id FROM dispatches WHERE id = 'dp_open'").get(),
    ).toEqual({
      id: 'dp_open',
    });
  });

  it('saves worker settings and project and epic holds, then uses Settings admission in the digest', async () => {
    const settings = {
      started_by: 'orca',
      total_workers: 6,
      role_agents: { implementer: 'codex' },
      own_starts: 'within_caps',
      remote_sign_in: { codex: 'signed_in_on_machine' },
      memory_threshold_mb: 1024,
      held: false,
      expected_version: 1,
    };
    expect(runAdmission(s.runtime.db, s.runtime.config, 'RCP', null).global).toBe(2);
    const saved = await call('PUT', '/api/projects/RCP/worker-settings', settings);
    expect(saved.status).toBe(200);
    expect(runAdmission(s.runtime.db, s.runtime.config, 'RCP', null)).toMatchObject({
      global: 6,
      global_source: 'settings',
    });
    expect(
      s.runtime.services.digest.get(
        {
          db: s.runtime.db,
          actor: { kind: 'owner', client: null, label: null },
          now: s.clock.now().toISOString(),
        },
        { project: 'RCP' },
      ).admission,
    ).toContain('6 global (Settings)');
    expect(
      (await call('PUT', '/api/projects/RCP/hold', { held: true, expected_version: 2 })).status,
    ).toBe(200);
    expect(
      (await call('PUT', '/api/items/RCP-1/hold', { held: true, expected_version: 1 })).status,
    ).toBe(200);
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT held FROM worker_settings WHERE project_key = 'RCP'")
        .get(),
    ).toEqual({ held: 1 });
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT held FROM worker_epic_holds WHERE item_id = 'RCP-1'")
        .get(),
    ).toEqual({ held: 1 });
  });
});
