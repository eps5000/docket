import { afterEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup() {
  h = await startHarness({ seed: false });
  const db = h.server.runtime.db;
  insertProject(db, 'RCP');
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  db.sqlite
    .prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'")
    .run();
  db.sqlite
    .prepare(
      `UPDATE worker_settings SET started_by = 'docket',
       role_agents_json = '{"verifier":"codex","reviewer":"codex","planner":"codex","investigator":"codex"}'
       WHERE project_key = 'RCP'`,
    )
    .run();
  db.sqlite
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,sort,slots,state) VALUES ('wm_test','This PC','local',0,4,'working')",
    )
    .run();
  const parent = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
    .structured.run_id as string;
  return { db, parent };
}

const rows = (db: Awaited<ReturnType<typeof setup>>['db']) =>
  db.sqlite
    .prepare(
      'SELECT role,run_id,machine_id,agent,state,brief_document_version_id FROM dispatches ORDER BY rowid',
    )
    .all() as {
    role: string;
    run_id: string;
    machine_id: string;
    agent: string;
    state: string;
    brief_document_version_id: string;
  }[];

describe('DKT-446 producer requested workers', () => {
  it('atomically creates a reviewer child and queued dispatch with an exact-head brief', async () => {
    const { db, parent } = await setup();
    const sha = 'a'.repeat(40);
    const child = expectOk(
      await h!.call('start_run', {
        id: 'RCP-1',
        parent_run_id: parent,
        agent_label: 'reviewer',
        dispatch: 'reviewer',
        head_sha: sha,
      }),
    ).structured.run_id as string;
    expect(rows(db)).toMatchObject([
      {
        role: 'reviewer',
        run_id: child,
        machine_id: 'wm_test',
        agent: 'codex',
        state: 'queued',
        brief_document_version_id: expect.stringMatching(/^dv_/),
      },
    ]);
    const brief = expectOk(
      await h!.call('get_item', { id: 'RCP-1', document_name: `brief-${child}.md` }),
    ).structured.document_text as { content: string };
    expect(brief.content).toContain(sha);
    expect(brief.content).toContain('Exact-head reviewer');
  });

  it('refuses a reviewer without a head, unknown role, or an item the caller does not lead', async () => {
    const { db, parent } = await setup();
    for (const args of [
      { id: 'RCP-1', parent_run_id: parent, dispatch: 'reviewer' },
      { id: 'RCP-1', parent_run_id: parent, dispatch: 'surveyor' },
      { id: 'RCP-2', parent_run_id: parent, dispatch: 'verifier' },
    ]) {
      if (args.id === 'RCP-2') insertItem(db, { id: 'RCP-2', status: 'progress' });
      const result = await h!.call('start_run', args);
      expect(result.isError).toBe(true);
    }
    const otherSession = await h!.call(
      'start_run',
      { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' },
      h!.b,
    );
    expect(otherSession.isError).toBe(true);
    expect(rows(db)).toHaveLength(0);
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM runs WHERE is_lead = 0').get()).toEqual({
      n: 0,
    });
  });

  it.each(['verifier', 'planner', 'investigator'] as const)(
    'queues a %s with its role brief',
    async (role) => {
      const { db, parent } = await setup();
      const child = expectOk(
        await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: role }),
      ).structured.run_id as string;
      expect(rows(db)).toMatchObject([{ role, run_id: child, state: 'queued' }]);
      const brief = expectOk(
        await h!.call('get_item', { id: 'RCP-1', document_name: `brief-${child}.md` }),
      ).structured.document_text as { content: string };
      expect(brief.content.toLowerCase()).toContain(
        role === 'verifier' ? 'readiness verifier' : role,
      );
    },
  );

  it('respects project hold and machine slots without writing a child run', async () => {
    const { db, parent } = await setup();
    db.sqlite.prepare("UPDATE worker_settings SET held = 1 WHERE project_key = 'RCP'").run();
    expect(
      (await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }))
        .isError,
    ).toBe(true);
    db.sqlite.prepare("UPDATE worker_settings SET held = 0 WHERE project_key = 'RCP'").run();
    db.sqlite.prepare("INSERT INTO worker_epic_holds (item_id,held) VALUES ('RCP-1',1)").run();
    expect(
      (await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }))
        .isError,
    ).toBe(true);
    db.sqlite.prepare("UPDATE worker_epic_holds SET held = 0 WHERE item_id = 'RCP-1'").run();
    db.sqlite.prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_test'").run();
    insertItem(db, { id: 'RCP-2', status: 'progress' });
    db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_busy','RCP','RCP-2','implementer','wm_test','codex','working','Busy','docket',?)",
      )
      .run(h!.server.clock.now().toISOString());
    db.sqlite
      .prepare("UPDATE worker_settings SET total_workers = 1 WHERE project_key = 'RCP'")
      .run();
    expect(
      (await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }))
        .isError,
    ).toBe(true);
    db.sqlite
      .prepare("UPDATE worker_settings SET total_workers = NULL WHERE project_key = 'RCP'")
      .run();
    expect(
      (await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }))
        .isError,
    ).toBe(true);
    expect(rows(db)).toHaveLength(1);
    expect(db.sqlite.prepare('SELECT count(*) AS n FROM runs WHERE is_lead = 0').get()).toEqual({
      n: 0,
    });
  });
});
