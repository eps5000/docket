import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { dispatchState, readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { workerMachinesService } from '../../src/domain/worker-machines.js';
import { chatTurnsService } from '../../src/domain/chat-turns.js';

let s: TestServer;
beforeEach(() => {
  s = createTestServer({ env: { DOCKET_RUN_ADMISSION: '2' } });
  insertProject(s.runtime.db, 'RCP');
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'ready' });
  s.runtime.db.sqlite
    .prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'")
    .run();
  s.runtime.db.sqlite
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open','2026-01-01T00:00:00Z','session','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
    )
    .run();
  s.runtime.db.sqlite
    .prepare(
      "UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{\"implementer\":\"codex\"}' WHERE project_key = 'RCP'",
    )
    .run();
});
afterEach(async () => s.cleanup());

const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const machineRows = () =>
  s.runtime.db.sqlite
    .prepare(
      "SELECT id, name, slots, version FROM worker_machines WHERE kind = 'local' ORDER BY id",
    )
    .all();

describe('DKT-442 pass and Workers read', () => {
  it('shows a repair reason for malformed capacity facts without throwing', () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO capacity_facts (id,kind,key,value_json,observed_at) VALUES ('cf_bad','github','github','{',?)",
      )
      .run(s.clock.now().toISOString());
    expect(runDispatcherPass(s.runtime.write, s.runtime.config).waits).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: expect.stringMatching(/capacity.*repair/i),
      }),
    );
  });
  it('counts a manual ticket lead alongside a reviewer dispatch', () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'progress' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_manual','RCP-2','codex','implementer',1,'open','2026-01-01T00:00:00Z','session','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
      )
      .run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,agent,state,reason,requested_by,created_at) VALUES ('dp_review','RCP','RCP-2','reviewer','codex','queued','Queued','producer',?)",
      )
      .run(s.clock.now().toISOString());
    const active = dispatchState(
      s.runtime.db,
      s.runtime.config,
      s.clock.now().toISOString(),
    ).active;
    expect(
      active
        .filter((r) => r.item_id === 'RCP-2')
        .map((r) => r.role)
        .sort(),
    ).toEqual(['implementer', 'reviewer']);
  });

  it('keeps malformed fallback and machine facts readable and gives a repair wait reason', () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,sort,state,facts_json) VALUES ('wm_bad','This PC','local',0,'working','{')",
      )
      .run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO chat_settings (project_key,fallback_json,created_at,updated_at) VALUES ('RCP','{',?,?)",
      )
      .run(s.clock.now().toISOString(), s.clock.now().toISOString());
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM chat_settings WHERE project_key = 'RCP'")
        .get(),
    ).toEqual({ n: 1 });
    expect(() => runDispatcherPass(s.runtime.write, s.runtime.config)).not.toThrow();
    const now = s.clock.now().toISOString();
    expect(readWorkers(s.runtime.db, s.runtime.config, now, 'RCP').waiting).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-2', reason: expect.stringMatching(/repair/i) }),
    );
    const read = {
      db: s.runtime.db,
      actor: { kind: 'owner' as const, client: null, label: null },
      now,
    };
    expect(() => chatTurnsService.settings(read, 'RCP')).not.toThrow();
    const chatVersion = chatTurnsService.settings(read, 'RCP').settings.version;
    expect(
      s.runtime.write.run(
        { actor: read.actor, operation: 'test.repair-chat-settings', args: {} },
        (w) =>
          chatTurnsService.saveSettings(
            w,
            'RCP',
            {
              agent: null,
              model: null,
              fallback: [],
              custom_agents: [],
              on_usage_limit: 'next',
              access: 'full',
              wakes_per_hour: 6,
            },
            chatVersion,
          ),
      ).result.settings.fallback,
    ).toEqual([]);
    expect(() => workerMachinesService.settings(read, 'RCP')).not.toThrow();
    expect(() => workerMachinesService.machines(read, 'RCP')).not.toThrow();
    s.runtime.db.sqlite
      .prepare(
        "UPDATE worker_settings SET role_agents_json = '{', remote_sign_in_json = '{' WHERE project_key = 'RCP'",
      )
      .run();
    const current = workerMachinesService.settings(read, 'RCP').settings;
    expect(current.role_agents).toEqual({});
    const repaired = s.runtime.write.run(
      { actor: read.actor, operation: 'test.repair-worker-settings', args: {} },
      (w) =>
        workerMachinesService.saveSettings(w, 'RCP', {
          started_by: 'docket',
          total_workers: null,
          role_agents: { implementer: 'codex' },
          own_starts: 'within_caps',
          remote_sign_in: {},
          memory_threshold_mb: null,
          held: false,
          expected_version: current.version,
          idempotency_key: 'repair-settings',
        }),
    ).result;
    expect(repaired.settings.role_agents).toEqual({ implementer: 'codex' });
  });
  it('isolates malformed settings and resumes after capacity repair without a failed pass', () => {
    insertProject(s.runtime.db, 'DKT');
    insertItem(s.runtime.db, { id: 'DKT-1', status: 'ready' });
    insertItem(s.runtime.db, { id: 'DKT-2', status: 'ready' });
    s.runtime.db.sqlite
      .prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'DKT-1'")
      .run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_dkt_epic','DKT-1','codex','producer',1,'open','2026-01-01T00:00:00Z','session','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
      )
      .run();
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'DKT-1' WHERE id = 'DKT-2'").run();
    s.runtime.db.sqlite
      .prepare(
        "UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{\"implementer\":\"codex\"}' WHERE project_key = 'DKT'",
      )
      .run();
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO capacity_facts (id,kind,key,value_json,observed_at) VALUES ('cf_bad','github','github','{',?)",
      )
      .run(s.clock.now().toISOString());
    s.runtime.db.sqlite
      .prepare("UPDATE worker_settings SET role_agents_json = '{' WHERE project_key = 'RCP'")
      .run();
    expect(pass().waits).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-2', reason: 'Worker settings need repair' }),
    );
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2'")
        .get(),
    ).toEqual({ n: 0 });
    expect(pass().waits).toContainEqual(
      expect.objectContaining({ item_id: 'DKT-2', reason: 'Capacity facts need repair' }),
    );
    s.runtime.db.sqlite.prepare("DELETE FROM capacity_facts WHERE id = 'cf_bad'").run();
    expect(pass().starts).toContainEqual(expect.objectContaining({ item_id: 'DKT-2' }));
    s.runtime.db.sqlite
      .prepare(
        'UPDATE worker_settings SET role_agents_json = \'{"implementer":"codex"}\' WHERE project_key = \'RCP\'',
      )
      .run();
    expect(() => pass()).not.toThrow();
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2'")
        .get(),
    ).toEqual({ n: 1 });
  });
  it('queues a newly Ready ticket within one pass and repeats without a duplicate', () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    pass();
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT item_id, role, state FROM dispatches WHERE item_id = 'RCP-2'")
        .all(),
    ).toEqual([{ item_id: 'RCP-2', role: 'implementer', state: 'queued' }]);
    pass();
    expect(
      s.runtime.db.sqlite
        .prepare("SELECT count(*) AS n FROM dispatches WHERE item_id = 'RCP-2'")
        .get(),
    ).toEqual({ n: 1 });
  });

  it('creates exactly one default This PC record and keeps an owner-edited local record', () => {
    expect(machineRows()).toHaveLength(0);
    pass();
    expect(machineRows()).toMatchObject([{ name: 'This PC', slots: null }]);
    const id = (machineRows()[0] as { id: string }).id;
    s.runtime.db.sqlite
      .prepare(
        "UPDATE worker_machines SET name = 'My PC', slots = 3, version = version + 1 WHERE id = ?",
      )
      .run(id);
    pass();
    expect(machineRows()).toEqual([{ id, name: 'My PC', slots: 3, version: 2 }]);
    expect(
      s.runtime.db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type = 'worker.updated' AND summary = 'Docket added This PC'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('keeps a parked dispatch open without blocking an unrelated Ready ticket', async () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    insertItem(s.runtime.db, { id: 'RCP-3', status: 'ready' });
    s.runtime.db.sqlite
      .prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id IN ('RCP-2','RCP-3')")
      .run();
    s.runtime.db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,state,reason,requested_by,created_at) VALUES ('dp_parked','RCP','RCP-2','implementer','parked','Worker parked','docket','2026-01-01T00:00:00Z')",
      )
      .run();

    expect(() => pass()).not.toThrow();
    expect(
      s.runtime.db.sqlite
        .prepare(
          "SELECT item_id,state FROM dispatches WHERE item_id IN ('RCP-2','RCP-3') ORDER BY item_id",
        )
        .all(),
    ).toEqual([
      { item_id: 'RCP-2', state: 'parked' },
      { item_id: 'RCP-3', state: 'queued' },
    ]);
    const response = await s.request('/api/workers?project=RCP');
    const body = (await response.json()) as { waiting: { item_id: string; reason: string }[] };
    expect(body.waiting).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-2', reason: 'Worker parked' }),
    );
  });

  it('keeps an open worker visible after its epic is Done', async () => {
    insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready' });
    s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    pass();
    s.runtime.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-1'").run();
    const response = await s.request('/api/workers?project=RCP');
    const body = (await response.json()) as {
      groups: { title: string; rows: { item_id: string }[] }[];
    };
    expect(body.groups.find((group) => group.title === 'No epic')?.rows).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-2' }),
    );
  });

  it('returns a producer-first epic group, hold version and a reasoned waiting queue', async () => {
    for (const id of ['RCP-2', 'RCP-3', 'RCP-4']) {
      insertItem(s.runtime.db, { id, status: 'ready' });
      s.runtime.db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = ?").run(id);
    }
    pass();
    const response = await s.request('/api/workers?project=RCP');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      groups: { epic_id: string; hold_version: number; rows: { role: string }[] }[];
      waiting: { item_id: string; reason: string }[];
      machines: unknown[];
      week_cost_usd: number;
    };
    expect(body.groups[0]).toMatchObject({ epic_id: 'RCP-1', hold_version: 1 });
    expect(body.groups[0]?.rows[0]).toMatchObject({ role: 'producer' });
    expect(body.groups[0]?.rows[1]).toMatchObject({
      role: 'implementer',
      state: 'queued',
      reason: 'Runner not connected',
    });
    expect(body).toMatchObject({
      runner: { state: 'off' },
      weekly_provider_costs: [],
      week_cost_usd: 0,
    });
    expect(body.machines[0]).toMatchObject({ used_slots: 2 });
    expect(body.waiting).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-4', reason: 'Waiting for a free slot' }),
    );
    expect(body.machines).toHaveLength(1);
    expect(body.week_cost_usd).toBe(0);
  });
});
