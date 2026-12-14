/** DKT-686: a lost requested worker starts again by itself, through the real services. */
import { describe, expect, it } from 'vitest';
import { runDispatcherPass } from '../../src/domain/dispatcher.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { restartSweep, sweepOnce } from '../../src/jobs/sweeper.js';
import { insertItem, insertProject } from '../helpers.js';
import { expectOk } from './harness.js';
import { beat, bind, claim, h, HEAD, host, open, runRow, setup } from './requested-worker.js';

type Sql = Awaited<ReturnType<typeof setup>>['sql'];
type Row = Record<string, string | number | null>;
const MINUTE = 60_000;
const runtime = () => h!.server.runtime;
const pass = () => runDispatcherPass(runtime().write, runtime().config);
const dispatches = (sql: Sql) =>
  sql.prepare('SELECT * FROM dispatches ORDER BY restarts,rowid').all() as Row[];
const wait = async () => (await host('/agent/dispatches/wait')).body.dispatch as Row | null;

/** The producer's chat runs in Docket, so it is woken; `told` is how often. */
function hostProducer(sql: Sql, parent: string) {
  const at = h!.server.clock.now().toISOString();
  sql
    .prepare(
      "INSERT INTO chats (id,project_key,scope,item_id,role,status,created_at,updated_at) VALUES ('ch_e_RCP-1','RCP','epic','RCP-1','producer','idle',?,?)",
    )
    .run(at, at);
  sql
    .prepare(
      "INSERT INTO chat_turns (id,chat_id,trigger_json,agent,state,mcp_session_id) SELECT 'ct','ch_e_RCP-1','[]','codex','done',session_id FROM runs WHERE id=?",
    )
    .run(parent);
}
const told = (sql: Sql) => sql.prepare('SELECT event_type FROM chat_wakes').pluck().all();
const ended = (sql: Sql, run: string) =>
  sql
    .prepare(
      "SELECT summary FROM events WHERE type='run.ended' AND json_extract(data,'$.run_id')=? ORDER BY seq",
    )
    .pluck()
    .all(run) as string[];

/** The runner says that the agent is gone, and Docket waits its two minutes. */
async function lose(id: string, lease: string, how = 'exited') {
  h!.server.clock.advance(1000);
  expect((await beat(id, lease, how)).body.workers[0].accepted).toBe(true);
  h!.server.clock.advance(3 * MINUTE);
  pass();
}
function pause(project: string, status = 'active') {
  const at = h!.server.clock.now().toISOString();
  runtime()
    .db.sqlite.prepare(
      "INSERT OR REPLACE INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES (?,?,'project','Pause','Wait','owner','owner',?,1,?,?)",
    )
    .run(`dec_${project}`, project, status, at, at);
}

describe('DKT-686 a lost requested worker', () => {
  it.each([
    ['reviewer', true],
    ['planner', false],
  ])('%s, opened %s: starts again twice, then its producer is told once', async (role, opened) => {
    const { sql, parent, ...first } = await open(opened, { role });
    hostProducer(sql, parent);
    const parentBefore = runRow(sql, parent);
    let { run, id, lease, worker } = first;
    for (const restarts of [1, 2]) {
      // What a worker says about its folder doesn't change what was requested.
      if (worker)
        expectOk(
          await h!.call(
            'heartbeat',
            { run_id: run, workspace: { head_sha: 'e'.repeat(40) } },
            worker,
          ),
        );
      await lose(id, lease);
      // The same report again finds nothing more to lose.
      expect((await beat(id, lease, 'exited')).body.workers[0].accepted).toBe(false);
      pass();
      const rows = dispatches(sql);
      expect(rows).toHaveLength(restarts + 1);
      expect(rows[restarts - 1]).toMatchObject({ id, state: 'lost' });
      const next = rows[restarts]!;
      expect(next).toMatchObject({
        state: 'queued',
        restarts,
        role,
        agent: 'codex',
        item_id: 'RCP-2',
        machine_id: 'wm_test',
        requested_by: 'producer',
      });
      expect(runRow(sql, run)).toMatchObject({ state: 'interrupted', end_reason: 'released' });
      expect(ended(sql, run)).toEqual([expect.stringContaining('starts again')]);
      const oldRun = run;
      run = next.run_id as string;
      id = next.id as string;
      expect(run).not.toBe(oldRun);
      expect(runRow(sql, run)).toMatchObject({ state: 'open', is_lead: 0, parent_run_id: parent });
      const brief = expectOk(
        await h!.call('get_item', { id: 'RCP-2', document_name: `brief-${run}.md` }),
      ).structured.document_text as { content: string };
      expect(brief.content).toContain(`Run: ${run}`);
      expect(brief.content).not.toContain(oldRun);
      expect(next.brief_document_version_id).toBe(runRow(sql, run).brief_document_version_id);
      if (role === 'reviewer') expect(brief.content).toContain(HEAD);
      const claimed = await host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' });
      expect(claimed.status).toBe(200);
      expect(claimed.body.workspace.commit).toBe(role === 'reviewer' ? HEAD : undefined);
      lease = claimed.body.lease_token;
      worker = opened ? await bind(id, run, lease) : undefined;
      expect(told(sql)).toEqual([]);
    }
    await lose(id, lease);
    pass();
    expect(dispatches(sql).map((row) => row.state)).toEqual(['lost', 'lost', 'lost']);
    expect(told(sql)).toEqual(['run.ended']);
    const [last, ...more] = ended(sql, run);
    expect(more).toEqual([]);
    expect(last).toContain(`Requested ${role} on RCP-2`);
    expect(last).toContain('exited reported at');
    expect(last).toContain('Request it again');
    expect(runRow(sql, parent)).toEqual(parentBefore);
  });

  const end = (outcome: string) => (id: string, lease: string) =>
    host(`/agent/dispatches/${id}/end`, { outcome, reason: 'Over' }, { lease });
  const cancel = (status: string) => async () => {
    const sql = runtime().db.sqlite;
    sql.prepare('UPDATE items SET status=? WHERE id=?').run(status, 'RCP-2');
  };
  type World = Awaited<ReturnType<typeof open>>;
  it.each<[string, string, number, (w: World) => Promise<unknown>]>([
    [
      'finished its run',
      'finished',
      1,
      ({ run, worker }) =>
        h!.call('finish_run', { run_id: run, result: 'finished', summary: 'Checked' }, worker),
    ],
    [
      'has no producer any more',
      'interrupted',
      0,
      ({ parent }) =>
        h!.call('finish_run', { run_id: parent, result: 'finished', summary: 'Over' }),
    ],
    ['was stopped by the owner', 'interrupted', 1, ({ id, lease }) => end('ended')(id, lease)],
    ['was interrupted', 'interrupted', 1, ({ id, lease }) => end('interrupted')(id, lease)],
    ['works on a Done ticket', 'interrupted', 1, cancel('done')],
    ['works on a canceled ticket', 'interrupted', 1, cancel('canceled')],
    [
      'works on an archived ticket',
      'interrupted',
      1,
      async ({ sql }) =>
        sql.prepare("UPDATE items SET archived_at='2026-01-01' WHERE id='RCP-2'").run(),
    ],
    [
      'is in a project that Orca took back',
      'interrupted',
      1,
      async ({ sql }) => sql.prepare("UPDATE worker_settings SET started_by='orca'").run(),
    ],
  ])('never starts again when it %s', async (_name, state, wakes, before) => {
    const world = await open(true);
    const { sql, parent, run, id, lease } = world;
    hostProducer(sql, parent);
    await before(world);
    h!.server.clock.advance(1000);
    await beat(id, lease, 'exited');
    h!.server.clock.advance(3 * MINUTE);
    pass();
    pass();
    expect(dispatches(sql)).toHaveLength(1);
    expect(runRow(sql, run).state).toBe(state);
    expect(ended(sql, run)).toHaveLength(1);
    expect(told(sql)).toHaveLength(wakes);
  });

  it('leaves a run alone that an older Docket ended without its claimed dispatch', async () => {
    const { sql, run, id, lease } = await open(false);
    sql.prepare("UPDATE runs SET state='interrupted',end_reason='released' WHERE id=?").run(run);
    await lose(id, lease);
    expect(dispatches(sql)).toMatchObject([{ id, state: 'lost' }]);
    expect(ended(sql, run)).toEqual([]);
  });

  it('asks for nothing when an older Docket ended the producer without this worker', async () => {
    const { sql, parent, run, id, lease } = await open(true);
    sql.prepare("UPDATE runs SET state='finished',end_reason='finished' WHERE id=?").run(parent);
    await lose(id, lease);
    expect(dispatches(sql)).toMatchObject([{ id, state: 'lost' }]);
    expect(ended(sql, run)).toHaveLength(1);
  });

  it('keeps the dispatch of a worker that finished until its runner reports the end', async () => {
    const { sql, run, id, lease, worker } = await open(true);
    const done = { run_id: run, result: 'finished', summary: 'Checked' };
    expectOk(await h!.call('finish_run', done, worker));
    expect(dispatches(sql)).toMatchObject([{ id, state: 'starting' }]);
    expect((await end('ended')(id, lease)).status).toBe(200);
    expect(dispatches(sql)).toMatchObject([{ id, state: 'ended', end_outcome: 'ended' }]);
  });

  it('loses and asks again in one write: a fault leaves nothing half done', async () => {
    const { sql, run, id, lease } = await open(true);
    sql.exec(
      "CREATE TRIGGER full BEFORE INSERT ON dispatches BEGIN SELECT RAISE(ABORT,'disk full'); END",
    );
    await expect(lose(id, lease)).rejects.toThrow('disk full');
    expect(dispatches(sql)).toMatchObject([{ id, state: 'starting' }]);
    expect(runRow(sql, run).state).toBe('open');
    sql.exec('DROP TRIGGER full');
    pass();
    expect(dispatches(sql)).toMatchObject([{ state: 'lost' }, { state: 'queued' }]);
  });

  it.each([
    { how: 'exited', state: 'ready', spare: true, goes: 'wm_test' },
    { how: 'unreachable', state: 'ready', spare: true, goes: 'wm_first' },
    { how: 'unreachable', state: 'ready', spare: false, goes: 'wm_test' },
    { how: 'exited', state: 'not_working', spare: true, goes: 'wm_first' },
  ])('$how on a $state machine, another free $spare: $goes', async (row) => {
    const { sql, id, lease } = await open(true);
    // The other one comes first in the order, so only the rule keeps a worker where it was.
    if (row.spare)
      sql
        .prepare(
          "INSERT INTO worker_machines (id,name,kind,sort,slots,state) VALUES ('wm_first','First','ssh',0,4,'ready')",
        )
        .run();
    sql.prepare("UPDATE worker_machines SET state=?,sort=1 WHERE id='wm_test'").run(row.state);
    await lose(id, lease, row.how);
    pass();
    expect(dispatches(sql)[1]).toMatchObject({ state: 'queued', machine_id: row.goes });
  });
});

describe('DKT-686 a start on a box', () => {
  const boxName = (id: string) =>
    `docket-${id.replaceAll('_', '--').replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  const box = (id: string, lease: string, event: string) =>
    host('/agent/boxes/events', {
      dispatch_id: id,
      lease_token: lease,
      event,
      box_name: boxName(id),
      provider: 'cloud',
    });

  it('goes back to the queue on the same child run until the session was opened', async () => {
    const { sql, run, id, lease } = await open(false, { kind: 'box' });
    const requeue = (token: string) =>
      host(`/agent/dispatches/${id}/requeue`, { reason: 'No capacity' }, { lease: token });
    restartSweep(runtime());
    expect((await box(id, lease, 'created')).status).toBe(200);
    expect(runRow(sql, run).restart_deadline_at).toBeNull();
    expect((await requeue(lease)).status).toBe(409);
    expect((await box(id, lease, 'deleted')).status).toBe(200);
    expect((await requeue(lease)).status).toBe(200);
    expect(dispatches(sql)).toMatchObject([{ id, state: 'queued', run_id: run, restarts: 0 }]);
    expect(sql.prepare('SELECT count(*) FROM runs WHERE is_lead=0').pluck().get()).toBe(1);
    expect(runRow(sql, run).state).toBe('open');

    sql.prepare('DELETE FROM worker_provider_health').run();
    const again = await claim(id);
    await bind(id, run, again);
    expect((await requeue(again)).status).toBe(409);
    expect(runRow(sql, run).state).toBe('open');
  });

  it('whose run ends frees the worker slot at once, and the box until it is deleted', async () => {
    const { sql, parent, run, id, lease } = await open(false, { kind: 'box' });
    sql.prepare("UPDATE worker_machines SET slots=1 WHERE id='wm_test'").run();
    sql.prepare('UPDATE worker_settings SET total_workers=1').run();
    await box(id, lease, 'created');
    h!.server.clock.advance(MINUTE);
    expectOk(await h!.call('finish_run', { run_id: run, result: 'failed', summary: 'Not needed' }));
    expect(dispatches(sql)).toMatchObject([{ id, state: 'ended', start_open: 0 }]);
    // No late call of the runner revives it.
    expect((await beat(id, lease, 'alive')).body.workers[0].accepted).toBe(false);
    const ask = () =>
      h!.call('start_run', { id: 'RCP-2', parent_run_id: parent, dispatch: 'verifier' });
    expect(JSON.stringify(await ask())).toContain('free slot');
    expect(sql.prepare('SELECT ended_at FROM worker_boxes').pluck().get()).toBeNull();
    expect((await box(id, lease, 'deleted')).status).toBe(200);
    expect(sql.prepare('SELECT ended_at FROM worker_boxes').pluck().get()).not.toBeNull();
    expectOk(await ask());
  });
});

describe('DKT-686 a Docket restart', () => {
  const deadline = (sql: Sql, run: string) => runRow(sql, run).restart_deadline_at;
  const later = (minutes: number) => {
    h!.server.clock.advance(minutes * MINUTE);
    sweepOnce(runtime());
  };

  it.each([false, true])(
    'leaves a waiting request alone, with an end from an older version: %s',
    async (older) => {
      const { sql, request } = await setup();
      const { run, id } = await request();
      if (older)
        sql.prepare("UPDATE runs SET restart_deadline_at='2020-01-01' WHERE id=?").run(run);
      restartSweep(runtime());
      expect(deadline(sql, run)).toBeNull();
      later(20);
      expect(await wait()).toMatchObject({ id, run_id: run });
      await bind(id, run, await claim(id));
      expect(dispatches(sql)).toMatchObject([{ id, run_id: run, state: 'starting' }]);
    },
  );

  it('keeps the end of a claimed one that no runner calls for, and ends both together', async () => {
    const { sql, parent, run, id, lease } = await open(false);
    hostProducer(sql, parent);
    restartSweep(runtime());
    expect(deadline(sql, run)).not.toBeNull();
    later(16);
    expect(runRow(sql, run)).toMatchObject({ state: 'interrupted', end_reason: 'service_restart' });
    expect(dispatches(sql)).toMatchObject([{ id, state: 'ended' }]);
    expect(told(sql)).toEqual(['run.ended']);
    expect((await beat(id, lease, 'alive')).body.workers[0].accepted).toBe(false);
    later(5);
    pass();
    expect(dispatches(sql)).toHaveLength(1);
    expect(told(sql)).toEqual(['run.ended']);
  });

  it.each<[string, (id: string, lease: string) => Promise<unknown>]>([
    ['heartbeat', (id, lease) => beat(id, lease, 'alive')],
    [
      'state',
      (id, lease) => host(`/agent/dispatches/${id}/state`, { state: 'starting' }, { lease }),
    ],
    ['requeue', (id, lease) => host(`/agent/dispatches/${id}/requeue`, { reason: 'x' }, { lease })],
    ['repeated claim', (id) => claim(id)],
  ])('a %s of its runner clears that end, a refused one does not', async (_name, call) => {
    const { sql, run, id, lease } = await open(false);
    restartSweep(runtime());
    const until = deadline(sql, run);
    await beat(id, 'f'.repeat(64), 'alive');
    await host(`/agent/dispatches/${id}/state`, { state: 'working' }, { lease: 'f'.repeat(64) });
    await claim(id, 'another');
    expect(deadline(sql, run)).toBe(until);
    await call(id, lease);
    expect(deadline(sql, run)).toBeNull();
    later(20);
    expect(runRow(sql, run).state).toBe('open');
  });

  it('keeps the end of every other child run until its own signal', async () => {
    const { sql, parent, run, id, lease } = await open(true);
    const plain = expectOk(await h!.call('start_run', { id: 'RCP-1', parent_run_id: parent }))
      .structured.run_id as string;
    restartSweep(runtime());
    await beat(id, lease, 'alive');
    expect(deadline(sql, run)).not.toBeNull();
    later(16);
    for (const child of [run, plain])
      expect(runRow(sql, child)).toMatchObject({ end_reason: 'service_restart' });
    pass();
    expect(dispatches(sql)).toHaveLength(1);
  });
});

describe('DKT-686 undo', () => {
  it('of a move does not say that the ended request came back', async () => {
    const { sql, request } = await setup();
    const { run, id } = await request();
    const write = runtime().write;
    const { undo, archive } = runtime().services;
    const { mutation_id } = write.run({ actor: OWNER_ACTOR, operation: 'cancel', args: {} }, (w) =>
      archive.cancel(w, { id: 'RCP-2', expected_version: 1, reason: 'No longer needed.' }),
    );
    write.run({ actor: OWNER_ACTOR, operation: 'undo', args: {} }, (w) =>
      undo.undo(w, { mutation_id }),
    );
    expect(sql.prepare("SELECT status FROM items WHERE id='RCP-2'").pluck().get()).toBe('planning');
    expect(dispatches(sql)).toMatchObject([{ id, state: 'ended' }]);
    expect(runRow(sql, run).state).toBe('interrupted');
    const undone = sql.prepare("SELECT type FROM events WHERE summary LIKE 'Undid:%'").pluck();
    expect(undone.all()).toEqual(['item.status_changed']);
  });
});

describe('DKT-686 a paused project', () => {
  it.each(['implementer', 'verifier'])('starts no queued %s until the pause ends', async (role) => {
    const { sql, request } = await setup();
    const at = h!.server.clock.now().toISOString();
    const queue = (project: string) => {
      insertItem(runtime().db, { id: `${project}-9`, project, status: 'ready' });
      sql
        .prepare(
          "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES (?,?,?,'implementer','wm_test','codex','queued','Ready','docket',?)",
        )
        .run(`dp_${project}`, project, `${project}-9`, at);
      return `dp_${project}`;
    };
    const id = role === 'implementer' ? queue('RCP') : (await request('RCP-2', role)).id;
    pause('RCP');
    expect(await wait()).toBeNull();
    const refused = await host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('paused');
    expect(dispatches(sql)).toMatchObject([{ id, state: 'queued' }]);
    // Another project's work goes on.
    insertProject(runtime().db, 'ABC');
    sql.prepare("UPDATE worker_settings SET started_by='docket'").run();
    h!.server.clock.advance(1000);
    const other = queue('ABC');
    expect((await wait())?.id).toBe(other);
    await claim(other);

    pause('RCP', 'superseded');
    expect((await wait())?.id).toBe(id);
    const lease = await claim(id);
    expect(lease).toBeTruthy();
    // A claim that is already held is answered again, also during a new pause.
    pause('RCP');
    expect(await claim(id)).toBe(lease);
  });
});
