import { afterEach, describe, expect, it } from 'vitest';
import { insertItem, insertProject } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { readWorkers } from '../../src/domain/dispatcher.js';
import { dispatchesService } from '../../src/domain/dispatches.js';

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
  it('admits a verifier on a Planning epic and a planner on an unled child ticket', async () => {
    const { db, parent } = await setup();
    db.sqlite.prepare("UPDATE items SET status = 'planning' WHERE id = 'RCP-1'").run();
    const verifier = expectOk(
      await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }),
    ).structured.run_id as string;
    expect(verifier).toMatch(/^run_/);
    insertItem(db, { id: 'RCP-2', status: 'planning' });
    db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    const planner = expectOk(
      await h!.call('start_run', { id: 'RCP-2', parent_run_id: parent, dispatch: 'planner' }),
    ).structured.run_id as string;
    expect(rows(db)).toMatchObject([{ role: 'verifier' }, { role: 'planner', run_id: planner }]);
  });

  it('refuses a producer asking for a ticket outside its epic', async () => {
    const { db, parent } = await setup();
    insertItem(db, { id: 'RCP-2', status: 'planning' });
    insertItem(db, { id: 'RCP-3', status: 'planning' });
    db.sqlite.prepare("UPDATE items SET type = 'Epic' WHERE id = 'RCP-3'").run();
    db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-3' WHERE id = 'RCP-2'").run();
    const result = await h!.call('start_run', {
      id: 'RCP-2',
      parent_run_id: parent,
      dispatch: 'planner',
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/lead|epic|own/i) });
  });

  it('allows an item lead to request a worker on its own ticket', async () => {
    const { db } = await setup();
    insertItem(db, { id: 'RCP-2', status: 'ready' });
    db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    const lead = expectOk(
      await h!.call('claim_lead', { id: 'RCP-2', agent_label: 'implementer' }, h!.b),
    ).structured.run_id as string;
    const child = expectOk(
      await h!.call(
        'start_run',
        {
          id: 'RCP-2',
          parent_run_id: lead,
          dispatch: 'verifier',
        },
        h!.b,
      ),
    ).structured.run_id as string;
    expect(rows(db)).toContainEqual(expect.objectContaining({ role: 'verifier', run_id: child }));
  });

  it('ends queued requested dispatches when their child or parent run ends', async () => {
    const { db, parent } = await setup();
    const child = expectOk(
      await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }),
    ).structured.run_id as string;
    expectOk(
      await h!.call('finish_run', { run_id: child, result: 'finished', summary: 'Checked.' }),
    );
    expect(rows(db)[0]?.state).toBe('ended');
    const second = expectOk(
      await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'planner' }),
    ).structured.run_id as string;
    expect(second).toMatch(/^run_/);
    expectOk(await h!.call('finish_run', { run_id: parent, result: 'finished', summary: 'Done.' }));
    expect(rows(db)[1]?.state).toBe('ended');
  });

  it('does not offer producer-requested dispatches to a runner before run adoption exists', async () => {
    const { db, parent } = await setup();
    expectOk(
      await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }),
    );
    const read = {
      db,
      actor: { kind: 'owner' as const, client: null, label: null },
      now: h!.server.clock.now().toISOString(),
    };
    expect(dispatchesService.wait(read).dispatch).toBeNull();
    expect(readWorkers(db, h!.server.runtime.config, read.now, 'RCP').waiting).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-1', reason: expect.stringMatching(/DKT-531/) }),
    );
    const dispatchId = db.sqlite
      .prepare("SELECT id FROM dispatches WHERE item_id = 'RCP-1'")
      .get() as { id: string };
    expect(() =>
      h!.server.runtime.write.run(
        { actor: read.actor, operation: 'test.claim-requested-dispatch', args: {} },
        (w) => dispatchesService.claim(w, dispatchId.id, 'runner', 'request', 'host-secret'),
      ),
    ).toThrow(/DKT-531/);
  });

  it('groups an epic worker under its epic and applies the epic cap and hold', async () => {
    const { db, parent } = await setup();
    const first = expectOk(
      await h!.call('start_run', {
        id: 'RCP-1',
        parent_run_id: parent,
        dispatch: 'verifier',
      }),
    ).structured.run_id as string;
    const now = h!.server.clock.now().toISOString();
    const view = readWorkers(db, h!.server.runtime.config, now, 'RCP');
    expect(view.groups.find((g) => g.epic_id === 'RCP-1')?.rows).toContainEqual(
      expect.objectContaining({ role: 'verifier', run_id: first }),
    );
    h!.server.runtime.config.epicRunCap = 1;
    const epicCap = await h!.call('start_run', {
      id: 'RCP-1',
      parent_run_id: parent,
      dispatch: 'planner',
    });
    expect(epicCap.content[0]).toMatchObject({ text: expect.stringMatching(/free slot/i) });
    h!.server.runtime.config.epicRunCap = 4;
    db.sqlite
      .prepare("UPDATE worker_settings SET total_workers = 1 WHERE project_key = 'RCP'")
      .run();
    const cap = await h!.call('start_run', {
      id: 'RCP-1',
      parent_run_id: parent,
      dispatch: 'planner',
    });
    expect(cap.isError).toBe(true);
    expect(cap.content[0]).toMatchObject({ text: expect.stringMatching(/free slot/i) });
    db.sqlite
      .prepare("UPDATE worker_settings SET total_workers = NULL WHERE project_key = 'RCP'")
      .run();
    db.sqlite.prepare("INSERT INTO worker_epic_holds (item_id,held) VALUES ('RCP-1',1)").run();
    const read = { db, actor: { kind: 'owner' as const, client: null, label: null }, now };
    expect(dispatchesService.wait(read).dispatch).toBeNull();
  });

  it('names an already open requested dispatch instead of a slot shortage', async () => {
    const { parent } = await setup();
    expectOk(
      await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent, dispatch: 'verifier' }),
    );
    const duplicate = await h!.call('start_run', {
      id: 'RCP-1',
      parent_run_id: parent,
      dispatch: 'verifier',
    });
    expect(duplicate.isError).toBe(true);
    expect(duplicate.content[0]).toMatchObject({
      text: expect.stringMatching(/verifier.*already|already.*verifier/i),
    });
  });

  it('binds reviewer brief to the item PR and implementer dispatch', async () => {
    const { db, parent } = await setup();
    db.sqlite
      .prepare(
        "INSERT INTO artifacts (id,item_id,kind,label,url,state,run_id,created_at,updated_at) VALUES ('art_pr','RCP-1','pr','PR #17','https://github.com/example/repo/pull/17','open',?,?,?)",
      )
      .run(parent, h!.server.clock.now().toISOString(), h!.server.clock.now().toISOString());
    db.sqlite
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_impl','RCP','RCP-1','implementer','wm_test','codex','working','Busy','docket',?)",
      )
      .run(h!.server.clock.now().toISOString());
    const child = expectOk(
      await h!.call('start_run', {
        id: 'RCP-1',
        parent_run_id: parent,
        dispatch: 'reviewer',
        head_sha: 'a'.repeat(40),
      }),
    ).structured.run_id as string;
    const text = (
      expectOk(
        await h!.call('get_item', {
          id: 'RCP-1',
          document_name: `brief-${child}.md`,
        }),
      ).structured.document_text as { content: string }
    ).content;
    expect(text).toContain('https://github.com/example/repo/pull/17');
    expect(text).toContain('dp_impl');
  });

  it('fills a planner brief with unshaped tickets and planning document names', async () => {
    const { db, parent } = await setup();
    insertItem(db, { id: 'RCP-2', status: 'planning' });
    db.sqlite.prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
    db.sqlite
      .prepare(
        "INSERT INTO documents (id,project_key,item_id,name,kind,created_at,updated_at) VALUES ('doc_plan','RCP','RCP-1','plan.md','planning',?,?)",
      )
      .run(h!.server.clock.now().toISOString(), h!.server.clock.now().toISOString());
    const child = expectOk(
      await h!.call('start_run', {
        id: 'RCP-1',
        parent_run_id: parent,
        dispatch: 'planner',
      }),
    ).structured.run_id as string;
    const text = (
      expectOk(
        await h!.call('get_item', {
          id: 'RCP-1',
          document_name: `brief-${child}.md`,
        }),
      ).structured.document_text as { content: string }
    ).content;
    expect(text).toContain('Tickets to shape: RCP-2');
    expect(text).toContain('Planning documents to read: plan.md');
  });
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
