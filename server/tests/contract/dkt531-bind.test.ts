/** DKT-531: a requested dispatch is offered, bound once to its worker, and ended, over the host API. */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { runResumeDigest } from '../../src/run-resume.js';
import { insertItem, insertProject } from '../helpers.js';
import { ORIGIN } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

const CAPABILITY = 'test_host_capability_1234567890123456';
const HEAD = 'b'.repeat(40);
const CREDENTIAL = 'c'.repeat(43);
let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function setup(kind = 'local') {
  h = await startHarness({ seed: false, env: { DOCKET_HOST_RECEIPT_KEY: CAPABILITY } });
  const db = h.server.runtime.db;
  insertProject(db, 'RCP');
  insertItem(db, { id: 'RCP-1', status: 'progress' });
  insertItem(db, { id: 'RCP-2', status: 'planning' });
  const sql = db.sqlite;
  sql.prepare("UPDATE items SET type='Epic', producer='producer' WHERE id='RCP-1'").run();
  sql.prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-2'").run();
  sql
    .prepare(
      `UPDATE worker_settings SET started_by='docket', role_agents_json='{"verifier":"codex","reviewer":"codex","planner":"codex","investigator":"codex"}'`,
    )
    .run();
  sql
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,sort,slots,state,config_json) VALUES ('wm_test','This PC',?,0,4,'working','{\"provider\":\"cloud\"}')",
    )
    .run(kind);
  const parent = expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' }))
    .structured.run_id as string;
  const request = async (id = 'RCP-2', role = 'verifier') => {
    const out = await h!.call('start_run', {
      id,
      parent_run_id: parent,
      dispatch: role,
      ...(role === 'reviewer' ? { head_sha: HEAD } : {}),
    });
    const run = expectOk(out).structured.run_id as string;
    return {
      run,
      id: sql.prepare('SELECT id FROM dispatches WHERE run_id=?').pluck().get(run) as string,
    };
  };
  return { sql, parent, request };
}

let keys = 0;
async function host(
  path: string,
  body?: Record<string, unknown>,
  { lease, capability = CAPABILITY, can = true }: Record<string, string | boolean> = {},
) {
  const response = await h!.server.app.request(`${ORIGIN}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      'x-docket-host-capability': String(capability),
      ...(lease ? { 'x-docket-dispatch-lease': String(lease) } : {}),
      ...(can ? { 'x-docket-runner-can': 'requested-workers' } : {}),
      'x-docket-runner-boxes': 'yes',
    },
    ...(body ? { body: JSON.stringify({ idempotency_key: `key-${++keys}`, ...body }) } : {}),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, body: (await response.json()) as any };
}
const claim = async (id: string, runner = 'runner') =>
  (
    await host(`/agent/dispatches/${id}/claim`, {
      runner_id: runner,
      idempotency_key: `${runner}:${id}`,
    })
  ).body.lease_token as string;

/** A worker's own MCP session, as the bridge opens it. */
async function workerSession() {
  const client = await h!.connect({ name: 'docket-worker', version: '1' });
  const session = expectOk(await h!.call('whoami', {}, client)).structured.session_id as string;
  return { client, session };
}
const bindBody = (run: string, session: string, acp = 'acp_1') => ({
  agent: 'codex',
  acp_session_id: acp,
  mcp_session_id: session,
  run_id: run,
  agent_label: 'rcp-2-verifier',
  workspace: { path: '/workers/dp' },
  resume_token_digest: runResumeDigest(run, CREDENTIAL),
});
const runRow = (sql: Awaited<ReturnType<typeof setup>>['sql'], run: string) =>
  sql.prepare('SELECT * FROM runs WHERE id=?').get(run) as Record<string, string | null>;

describe('DKT-531 binding a requested run', () => {
  it('binds the run once to its worker, and answers the same bind the same way', async () => {
    const { sql, parent, request } = await setup();
    const { run, id } = await request();
    const lease = await claim(id);
    const { session } = await workerSession();
    const placeholder = runRow(sql, run).brief_document_version_id;
    const composed = await host(
      `/agent/dispatches/${id}/brief?workspace_path=/workers/dp`,
      undefined,
      {
        lease,
      },
    );
    expect(composed.body.brief).toContain(`Run: ${run}`);
    expect(composed.body.brief).toContain('/workers/dp');
    expect(composed.body.brief).not.toMatch(/assigned by runner|claim label|chat/i);

    const body = bindBody(run, session);
    const bound = await host(`/agent/dispatches/${id}/session`, body, { lease });
    expect(bound.status).toBe(200);
    const row = runRow(sql, run);
    expect(row).toMatchObject({
      session_id: session,
      client: 'docket-worker',
      label: 'rcp-2-verifier',
      parent_run_id: parent,
      resume_token_digest: body.resume_token_digest,
    });
    expect(JSON.parse(row.orchestrator!)).toMatchObject({ name: 'docket', dispatch_id: id });
    expect(JSON.parse(row.workspace!)).toMatchObject({
      path: '/workers/dp',
      base_ref: 'origin/main',
    });
    expect(row.workspace).not.toContain('pushed_sha');
    expect(row.brief_document_version_id).not.toBe(placeholder);
    const stored = await host(
      `/agent/dispatches/${id}/brief?workspace_path=/elsewhere`,
      undefined,
      {
        lease,
      },
    );
    expect(stored.body.brief).toBe(composed.body.brief);
    const shown = expectOk(
      await h!.call('get_item', { id: 'RCP-2', document_name: `brief-${run}.md` }),
    ).structured.document_text as { content: string };
    expect(shown.content).toBe(composed.body.brief);

    const version = runRow(sql, run).version;
    const again = await host(`/agent/dispatches/${id}/session`, body, { lease });
    expect(again).toEqual({ status: 200, body: { session: bound.body.session } });
    expect(runRow(sql, run).version).toBe(version);
    expect(sql.prepare('SELECT count(*) FROM worker_sessions').pluck().get()).toBe(1);
  });

  it('refuses a second bind, another runner, a missing capability and an ended run', async () => {
    const { sql, request } = await setup();
    const { run, id } = await request();
    const lease = await claim(id);
    const { session } = await workerSession();
    const other = await workerSession();
    const path = `/agent/dispatches/${id}/session`;
    expect((await host(path, bindBody(run, session), { lease, capability: 'x' })).status).toBe(403);
    expect((await host(path, bindBody(run, session), { lease: 'd'.repeat(64) })).status).toBe(403);
    // It needs a live session of the worker, its folder and a credential to come back with.
    expect((await host(path, bindBody(run, 'no-such-session'), { lease })).status).toBe(409);
    expect(
      (await host(path, { ...bindBody(run, session), resume_token_digest: undefined }, { lease }))
        .status,
    ).toBe(409);
    expect(
      (await host(path, { ...bindBody(run, session), resume_token_digest: CREDENTIAL }, { lease }))
        .status,
    ).toBe(400);
    expect(runRow(sql, run).orchestrator).toBeNull();

    expect((await host(path, bindBody(run, session), { lease })).status).toBe(200);
    expect((await host(path, bindBody(run, other.session, 'acp_2'), { lease })).status).toBe(409);
    expect(runRow(sql, run).session_id).toBe(session);

    const second = await request('RCP-2', 'planner');
    const secondLease = await claim(second.id);
    expectOk(
      await h!.call('finish_run', {
        run_id: second.run,
        result: 'finished',
        summary: 'Not needed',
      }),
    );
    const late = await host(
      `/agent/dispatches/${second.id}/session`,
      bindBody(second.run, other.session),
      { lease: secondLease },
    );
    expect(late.status).toBe(409);
    expect(late.body.error?.message ?? late.body.message).toMatch(/has ended/);
  });

  it('refuses to take a run that another live session holds', async () => {
    const { sql, request } = await setup();
    const { run, id } = await request();
    const lease = await claim(id);
    const holder = await workerSession();
    const { session } = await workerSession();
    sql.prepare('UPDATE runs SET session_id=? WHERE id=?').run(holder.session, run);
    const refused = await host(`/agent/dispatches/${id}/session`, bindBody(run, session), {
      lease,
    });
    expect(refused.status).toBe(409);
    expect(runRow(sql, run).session_id).toBe(holder.session);
  });

  it('tells a bridge to retry while the bound worker is still connected', async () => {
    const { request } = await setup();
    const { run, id } = await request();
    const lease = await claim(id);
    const { session } = await workerSession();
    await host(`/agent/dispatches/${id}/session`, bindBody(run, session), { lease });
    const other = await workerSession();
    const refused = await h!.call(
      'recover_run_session',
      {
        target_run_id: run,
        role: 'implementer',
        agent_label: 'rcp-2-verifier',
        resume_token: CREDENTIAL,
        next_resume_token: 'e'.repeat(43),
      },
      other.client,
    );
    // "forbidden" would make the bridge forget its only way back.
    expect(refused.structuredContent).toMatchObject({ code: 'conflict' });
  });
});

describe('DKT-531 offering requested workers', () => {
  it('offers one only to a runner that can bind it, under the holds of a Ready ticket', async () => {
    const { sql, request } = await setup();
    const { id } = await request('RCP-1');
    const wait = (can = true) => host('/agent/dispatches/wait', undefined, { can });
    expect((await wait()).body.dispatch).toMatchObject({ id, requested_by: 'producer' });
    expect((await wait(false)).body.dispatch).toBeNull();
    expect(
      (await host(`/agent/dispatches/${id}/claim`, { runner_id: 'old' }, { can: false })).status,
    ).toBe(409);
    sql.prepare("INSERT INTO worker_epic_holds (item_id,held) VALUES ('RCP-1',1)").run();
    expect((await wait()).body.dispatch).toBeNull();
    expect((await host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' })).status).toBe(409);
    sql.prepare('UPDATE worker_epic_holds SET held=0').run();
    sql.prepare('UPDATE worker_settings SET held=1').run();
    expect((await wait()).body.dispatch).toBeNull();
    sql.prepare('UPDATE worker_settings SET held=0').run();
    expect((await host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' })).status).toBe(200);
  });

  it.each(['local', 'ssh', 'box'])('counts and claims it on a %s machine', async (kind) => {
    const { sql, parent, request } = await setup(kind);
    await host('/agent/workers/heartbeat', { runner_id: 'runner', machines: [], workers: [] });
    const { id } = await request('RCP-2', 'reviewer');
    const { config } = h!.server.runtime;
    const now = h!.server.clock.now().toISOString();
    sql.prepare("INSERT INTO chat_runners VALUES ('r','1','[]',?,?,?)").run(now, now, now);
    const view = readWorkers(h!.server.runtime.db, config, now, 'RCP');
    expect(view.machines.find((m) => m.id === 'wm_test')?.used_slots).toBe(1);
    expect(view.waiting).toContainEqual(
      expect.objectContaining({ item_id: 'RCP-2', reason: 'Queued for This PC' }),
    );
    sql.prepare('UPDATE worker_settings SET total_workers=1').run();
    const full = await h!.call('start_run', {
      id: 'RCP-2',
      parent_run_id: parent,
      dispatch: 'planner',
    });
    expect(full.isError).toBe(true);
    const claimed = await host(`/agent/dispatches/${id}/claim`, { runner_id: 'runner' });
    expect(claimed).toMatchObject({
      status: 200,
      body: { machine: { kind }, workspace: { base_ref: 'origin/main', commit: HEAD } },
    });
  });

  it('moves a queued one to the next free machine like any other', async () => {
    const { sql, request } = await setup();
    const { id } = await request();
    sql
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,sort,slots,state) VALUES ('wm_next','Next','ssh',1,4,'working')",
      )
      .run();
    sql.prepare("UPDATE worker_machines SET state='not_working' WHERE id='wm_test'").run();
    runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
    expect(sql.prepare('SELECT machine_id,state FROM dispatches WHERE id=?').get(id)).toEqual({
      machine_id: 'wm_next',
      state: 'queued',
    });
  });
});

describe('DKT-531 a run ID counts as claimed only once the session was opened', () => {
  const open = async (opened: boolean) => {
    const world = await setup();
    const asked = await world.request();
    const lease = await claim(asked.id);
    if (opened) {
      const { session } = await workerSession();
      const bound = await host(
        `/agent/dispatches/${asked.id}/session`,
        bindBody(asked.run, session),
        { lease },
      );
      expect(bound.status).toBe(200);
    }
    return { ...world, ...asked, lease };
  };
  const beat = (id: string, lease: string, process_state: string) =>
    host('/agent/workers/heartbeat', {
      runner_id: 'runner',
      machines: [],
      workers: [{ dispatch_id: id, lease_token: lease, process_state, turn_state: 'idle' }],
    });

  it.each([
    [false, 200, 'queued'],
    [true, 409, 'starting'],
  ])('requeue: opened %s answers %i', async (opened, status, state) => {
    const { sql, run, id, lease } = await open(opened);
    const back = await host(`/agent/dispatches/${id}/requeue`, { reason: 'No box' }, { lease });
    expect(back.status).toBe(status);
    expect(sql.prepare('SELECT state,run_id FROM dispatches').get()).toEqual({
      state,
      run_id: run,
    });
    expect(runRow(sql, run).state).toBe('open');
  });

  it.each([false, true])('messages and the idle prompt: opened %s', async (opened) => {
    const { sql, parent, id, lease } = await open(opened);
    const note = { id: 'RCP-2', text: 'Look at the tests', to: 'worker', run_id: parent };
    expect(JSON.stringify(await h!.call('add_note', note))).toContain(
      opened ? 'Noted on RCP-2' : 'no claimed run yet',
    );
    await beat(id, lease, 'alive');
    expect(
      sql.prepare('SELECT count(*) FROM worker_messages WHERE "from"=\'docket\'').pluck().get(),
    ).toBe(opened ? 1 : 0);
  });

  it.each([
    [false, 'ended', 'interrupted'],
    [true, 'ending', 'open'],
  ])('end: opened %s leaves %s', async (opened, state, runState) => {
    const { sql, run, id, lease } = await open(opened);
    await host(
      `/agent/dispatches/${id}/end`,
      { outcome: 'failed', reason: 'No folder' },
      { lease },
    );
    expect(sql.prepare('SELECT state FROM dispatches').pluck().get()).toBe(state);
    expect(runRow(sql, run).state).toBe(runState);
    if (!opened) expect(runRow(sql, run).summary).toContain('No folder');
  });

  it('supervision: a worker that ended and then parked its run ends that run too', async () => {
    const { sql, parent, request } = await setup();
    const { run, id } = await request();
    const lease = await claim(id);
    const { client, session } = await workerSession();
    await host(`/agent/dispatches/${id}/session`, bindBody(run, session), { lease });
    await host(`/agent/dispatches/${id}/end`, { outcome: 'ended', reason: 'Closed' }, { lease });
    const waiting_on = { orchestrator: true };
    expectOk(await h!.call('park_run', { run_id: run, reason: 'Too late', waiting_on }, client));
    runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
    expect(sql.prepare('SELECT state FROM dispatches').pluck().get()).toBe('ended');
    expect(runRow(sql, run)).toMatchObject({ state: 'interrupted', summary: 'Ended: Closed' });
    expect(runRow(sql, parent).state).toBe('open');
  });

  it.each([false, true])(
    'supervision: opened %s ends the run with the evidence',
    async (opened) => {
      const { sql, parent, run, id, lease } = await open(opened);
      h!.server.clock.advance(1000);
      await beat(id, lease, 'exited');
      h!.server.clock.advance(3 * 60_000);
      runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
      runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
      expect(sql.prepare('SELECT state FROM dispatches').pluck().get()).toBe('lost');
      expect(runRow(sql, run)).toMatchObject({ state: 'interrupted', end_reason: 'released' });
      expect(runRow(sql, run).summary).toContain('exited reported at');
      expect(runRow(sql, parent).state).toBe('open');
      expect(
        sql
          .prepare(
            "SELECT count(*) FROM events WHERE type='run.ended' AND json_extract(data,'$.run_id')=?",
          )
          .pluck()
          .get(run),
      ).toBe(1);
    },
  );
});

describe('DKT-531 the answer of the producer', () => {
  /** Requested workers that did their work up to the question, and a working implementer. */
  async function ticket(item = 'RCP-2') {
    const world = await setup();
    const { sql, parent } = world;
    const now = () => h!.server.clock.now().toISOString();
    sql
      .prepare(
        `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
         VALUES ('run_builder','RCP-2','codex','rcp-2-implementer',1,'open',?,'report',?,?)`,
      )
      .run(now(), now(), now());
    sql
      .prepare(
        `INSERT INTO dispatches (id,project_key,item_id,role,run_id,state,reason,requested_by,created_at)
         VALUES ('dp_builder','RCP','RCP-2','implementer','run_builder','working','Ready','docket',?)`,
      )
      .run(now());
    const worker = async (role: string, waiting_on?: object) => {
      const { run, id } = await world.request(item, role);
      const lease = await claim(id);
      const { client, session } = await workerSession();
      const body = { ...bindBody(run, session, `acp_${id}`), agent_label: `its-${role}` };
      expect((await host(`/agent/dispatches/${id}/session`, body, { lease })).status).toBe(200);
      await host(`/agent/dispatches/${id}/state`, { state: 'working' }, { lease });
      if (waiting_on) {
        const park = { run_id: run, reason: 'Which of the two?', waiting_on };
        expectOk(await h!.call('park_run', park, client));
        await host(`/agent/dispatches/${id}/state`, { state: 'parked' }, { lease });
      }
      h!.server.clock.advance(1000);
      const wakes = async () => {
        const workers = [
          { dispatch_id: id, lease_token: lease, process_state: 'exited', turn_state: 'parked' },
        ];
        const beat = { runner_id: 'runner', machines: [], workers };
        return (await host('/agent/workers/heartbeat', beat)).body.instructions.length as number;
      };
      return { id, run, wakes };
    };
    const answer = async (text: string) => {
      const note = { id: item, text, to: 'worker', run_id: parent };
      const { content } = await h!.call('add_note', note);
      return content.map((part) => (part as { text: string }).text).join('\n');
    };
    const got = (id: string) =>
      sql
        .prepare('SELECT body FROM worker_messages WHERE dispatch_id=? ORDER BY created_at,id')
        .pluck()
        .all(id);
    return { ...world, worker, answer, got };
  }
  const FOR_PRODUCER = { orchestrator: true };

  it('goes to the workers that wait for it, the longest first, then to the implementer', async () => {
    const { sql, worker, answer, got } = await ticket();
    const reviewer = await worker('reviewer', FOR_PRODUCER);
    const verifier = await worker('verifier', FOR_PRODUCER);
    const until = new Date(h!.server.clock.now().getTime() + 3_600_000).toISOString();
    const planner = await worker('planner', { until });

    expect(await answer('First')).toMatch(/^Noted on RCP-2 .* sent to reviewer its-reviewer$/m);
    expect(await answer('Second')).toContain('sent to verifier its-verifier');
    expect(await answer('Third')).toContain('sent to implementer rcp-2-implementer');
    expect([reviewer, verifier, planner].map(({ id }) => got(id))).toEqual([
      ['First'],
      ['Second'],
      [],
    ]);
    expect(got('dp_builder')).toEqual(['Third']);
    expect([await reviewer.wakes(), await verifier.wakes(), await planner.wakes()]).toEqual([
      1, 1, 0,
    ]);
    // The note on the ticket stays what the producer wrote.
    expect(
      sql.prepare("SELECT summary FROM events WHERE type='note.added' ORDER BY seq").pluck().all(),
    ).toEqual(['First', 'Second', 'Third']);
  });

  it('goes to the implementer when that one waits, or when no one does', async () => {
    const { sql, worker, answer, got } = await ticket();
    const reviewer = await worker('reviewer');
    expect(await answer('Nobody waits')).toContain('sent to implementer');
    sql
      .prepare(
        `UPDATE runs SET state='parked', parked_at='2020-01-01T00:00:00.000Z', waiting_on='{"orchestrator":true}' WHERE id='run_builder'`,
      )
      .run();
    sql.prepare("UPDATE worker_messages SET created_at='2019-01-01T00:00:00.000Z'").run();
    await worker('verifier', FOR_PRODUCER);
    expect(await answer('It waits longest')).toContain('sent to implementer');
    expect(got(reviewer.id)).toEqual([]);
  });

  it('reaches a worker on the epic itself, and wakes it once the hold is gone', async () => {
    const { sql, worker, answer } = await ticket('RCP-1');
    const planner = await worker('planner', FOR_PRODUCER);
    expect(await answer('Split it')).toContain('sent to planner its-planner');
    sql.prepare("INSERT INTO worker_epic_holds (item_id,held) VALUES ('RCP-1',1)").run();
    expect(await planner.wakes()).toBe(0);
    sql.prepare('UPDATE worker_epic_holds SET held=0').run();
    expect(await planner.wakes()).toBe(1);
  });

  it('a reviewer starts with its commit counted as pushed', async () => {
    const { sql, worker } = await ticket();
    const { run } = await worker('reviewer');
    expect(JSON.parse(runRow(sql, run).workspace!)).toMatchObject({ pushed_sha: HEAD });
  });
});

it('wakes the producer once when a worker requested on the epic itself ends', async () => {
  const { sql, parent, request } = await setup();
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
  const { id } = await request('RCP-1');
  const lease = await claim(id);
  await host(`/agent/dispatches/${id}/end`, { outcome: 'failed', reason: 'No folder' }, { lease });
  expect(sql.prepare('SELECT event_type FROM chat_wakes').pluck().all()).toEqual(['run.ended']);
});

it('keeps the two resume digests the same', () => {
  expect(
    createHash('sha256').update(`docket/run-resume/v1\0run_x\0${CREDENTIAL}`).digest('hex'),
  ).toBe(runResumeDigest('run_x', CREDENTIAL));
});
