/**
 * DKT-738: the owner's Start, through the owner's route, the runner's calls and the dispatcher's
 * pass. Each row of docs/decisions/DKT-738.md. Docket's timer runs no pass here (DKT-725).
 */
import { keepRunsBoxes } from '../../src/domain/provider-health.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { ownerStopped } from '../../src/domain/owner-stop.js';
import { sweepOnce } from '../../src/jobs/sweeper.js';
import { resumeIfParked } from '../../src/mcp/register.js';
import {
  OWNER_ACTOR,
  SYSTEM_ACTOR,
  type Actor,
  type WriteContext,
} from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ORIGIN, ownerReady, type TestServer } from '../integration/harness.js';

const KEY = 'host_test_capability_1234567890123456';
const MINUTE = 60_000;
const SLOT = 'Waiting for a free slot';
const WAITS =
  "Stopped by the owner: Docket doesn't start it again until you start it, or move it to Planning and back to Ready";
let s: TestServer;
let n = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const as = <T>(actor: Actor, fn: (w: WriteContext) => T): T =>
  s.runtime.write.run({ actor, operation: `test.${++n}`, args: {} }, fn).result;
const system = <T>(fn: (w: WriteContext) => T): T => as(SYSTEM_ACTOR, fn);
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const agent = (session: string): Actor => ({
  kind: 'agent',
  client: 'codex',
  label: 'rcp-2-implementer',
  session_id: session,
});
const row = (id: string) =>
  sql().prepare('SELECT * FROM dispatches WHERE id = ?').get(id) as Record<string, unknown>;
const rows = () =>
  sql().prepare("SELECT * FROM dispatches WHERE item_id = 'RCP-2' ORDER BY rowid").all() as Record<
    string,
    unknown
  >[];
const queued = () => rows().filter((d) => d.state === 'queued');
const run = (id: string) =>
  sql().prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, unknown>;
const waiting = () =>
  readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP').waiting.filter(
    (w) => w.item_id === 'RCP-2',
  );
const settings = (set: string) =>
  sql().prepare(`UPDATE worker_settings SET ${set} WHERE project_key = 'RCP'`).run();

/** An answer of the owner's route, or its refusal. */
type Answer = Record<string, unknown> & {
  message: string;
  details?: { over_cap?: boolean };
  dispatch_id: string;
  mutation_id: string;
};
async function owner(path: string, body: object = {}, key = true) {
  const response = await s.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await csrf()) },
    body: JSON.stringify(key ? { idempotency_key: `owner-${++n}`, ...body } : body),
  });
  const json = (await response.json()) as Answer & { error?: Answer };
  // A refusal's message and details, or the answer.
  return { status: response.status, body: json.error ?? json };
}
const start = (body: object = {}, id = 'RCP-2') => owner(`/api/items/${id}/workers`, body);
const stop = (id: string) => owner(`/api/dispatches/${id}/stop`);

function project() {
  insertProject(s.runtime.db, 'RCP');
  settings(`started_by = 'docket', role_agents_json = '{"implementer":"codex"}'`);
  const machine = sql().prepare(
    "INSERT INTO worker_machines (id,name,kind,state,slots,sort,config_json) VALUES (?,?,?,'ready',?,?,?)",
  );
  machine.run('wm_local', 'This PC', 'local', null, 0, '{}');
  machine.run('wm_ssh', 'Home server', 'ssh', 2, 1, '{"target":"me@home","work_dir":"/w"}');
  sql().prepare("UPDATE worker_machines SET state = 'not_working' WHERE id = 'wm_ssh'").run();
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress', title: 'Shopping' });
  insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready', title: 'Print a list' });
  insertItem(s.runtime.db, { id: 'RCP-3', status: 'progress', title: 'Sort the list' });
  sql()
    .prepare("UPDATE items SET type = 'Epic', producer = 'rcp-producer' WHERE id = 'RCP-1'")
    .run();
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_producer','RCP-1','codex','rcp-producer',1,'open',?,'report',?,?)`,
    )
    .run(now(), now(), now());
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id IN ('RCP-2','RCP-3')").run();
  as(OWNER_ACTOR, (w) => {
    s.runtime.services.items.update(w, {
      id: 'RCP-2',
      outcome_md: 'The list prints.',
      acceptance: ['One line per item'],
    } as never);
    s.runtime.services.sharedChanges.declare(w, { id: 'RCP-2', none: true } as never);
  });
}
/** Another worker already runs: on RCP-3 (this epic) unless told otherwise. */
function busy(machine = 'wm_local', item = 'RCP-3', project = 'RCP') {
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
       VALUES (?,?,?,'implementer',?,'codex','working','Agent started','docket',?)`,
    )
    .run(`dp_busy${++n}`, project, item, machine, now());
}
function part(item: string, key: string) {
  sql()
    .prepare(
      `INSERT INTO item_shared_changes (id,item_id,part_key,change,declared_by,declared_at,created_at,updated_at)
       VALUES (?,?,?,'change','test',?,?,?)`,
    )
    .run(`isc_${++n}`, item, key, now(), now(), now());
}
/** A worker that Docket lost, with its run and branch (restarts as given). */
function lost(restarts: number) {
  const workspace = JSON.stringify({ path: 'C:/w/rcp-2', branch: 'eps5000/rcp-2' });
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,end_reason,workspace,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_lost','RCP-2','codex','rcp-2-implementer',1,'interrupted','lease_expired',?,?,'report',?,?)`,
    )
    .run(workspace, now(), now(), now());
  sql()
    .prepare(
      `INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,restarts,created_at,ended_at)
       VALUES ('dp_lost','RCP','RCP-2','implementer','run_lost','wm_local','codex','lost','Lost','docket',?,?,?)`,
    )
    .run(restarts, now(), now());
  s.clock.advance(MINUTE);
}
/** The runner claims RCP-2's queued worker; its agent claims the ticket and works. */
function working(id = queued()[0]!.id as string) {
  const { lease_token: token } = system((w) =>
    dispatchesService.claim(w, id, 'runner', `claim-${id}`, KEY, 'aaaaaaaa', {
      bindsRuns: true,
      runsBoxes: true,
    }),
  ) as { lease_token: string };
  const { run_id } = as(agent('mcp-worker'), (w) =>
    s.runtime.services.runs.claim(w, {
      id: 'RCP-2',
      agent_label: 'rcp-2-implementer',
      workspace: { path: 'C:/work/rcp-2', branch: 'eps5000/rcp-2', base_ref: 'origin/main' },
      orchestrator: { name: 'docket', dispatch_id: id, session_id: 'mcp-worker' },
    } as never),
  ) as { run_id: string };
  system((w) =>
    dispatchesService.session(w, id, token, { agent: 'codex', acp_session_id: 'acp-1', run_id }),
  );
  system((w) => dispatchesService.state(w, id, token, 'working', 'Agent started'));
  return { id, token, run_id };
}
const heartbeat = (id: string, token: string, process_state: string) =>
  system((w) =>
    dispatchesService.heartbeat(w, {
      runner_id: 'runner',
      machines: [],
      workers: [{ dispatch_id: id, lease_token: token, process_state, turn_state: 'idle' }],
    }),
  );

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY }, dispatcher: false });
  project();
});
afterEach(async () => s.cleanup());

describe('DKT-738 the owner starts a Ready ticket', () => {
  it('within the caps: a Docket worker queued now, "Started by the owner"', async () => {
    const started = await start();
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      item_id: 'RCP-2',
      role: 'implementer',
      machine_id: 'wm_local',
      agent: 'codex',
      reason: 'Started by the owner',
      over_cap: false,
    });
    expect(queued()).toMatchObject([
      { id: started.body.dispatch_id, requested_by: 'docket', reason: 'Started by the owner' },
    ]);
    const event = sql()
      .prepare(
        "SELECT summary,mutation_id FROM events WHERE type = 'worker.updated' ORDER BY seq DESC",
      )
      .get() as { summary: string; mutation_id: string };
    expect(event).toEqual({
      summary: 'The owner started a worker on RCP-2',
      mutation_id: started.body.mutation_id,
    });
    expect((await start()).body.message).toBe(
      'RCP-2 already has a worker. Send it a message instead.',
    );
  });

  const caps: [string, () => void | Promise<void>][] = [
    ["the project's worker total", () => void (settings('total_workers = 1'), busy())],
    [
      "This PC's slots, which follow the total",
      () => {
        insertProject(s.runtime.db, 'OTH');
        insertItem(s.runtime.db, { id: 'OTH-1', status: 'progress' });
        settings('total_workers = 1');
        busy('wm_local', 'OTH-1', 'OTH');
      },
    ],
    [
      'the epic run cap',
      async () => {
        await s.cleanup();
        s = createTestServer({
          env: { DOCKET_HOST_RECEIPT_KEY: KEY, DOCKET_EPIC_RUN_CAP: '1' },
          dispatcher: false,
        });
        project();
        settings('total_workers = 5');
        busy();
      },
    ],
  ];
  it.each(caps)('past %s only with over_cap, which Settings allow', async (_, setUp) => {
    await setUp();
    const asked = await start();
    expect(asked).toMatchObject({
      status: 409,
      body: { message: SLOT, details: { over_cap: true } },
    });
    expect(queued()).toEqual([]);
    const started = await start({ over_cap: true });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({
      over_cap: true,
      reason: 'Started by the owner past the limits',
    });
    expect(queued()).toHaveLength(1);
  });

  it.each(caps)('with "within_caps", %s refuses it with or without over_cap', async (_, setUp) => {
    await setUp();
    settings("own_starts = 'within_caps'");
    for (const body of [{}, { over_cap: true }]) {
      const refused = await start(body);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toBe(
        'Waiting for a free slot. Your Settings keep your own starts within the limits; change that in Settings, Workers.',
      );
      expect(refused.body.details?.over_cap).toBeUndefined();
    }
    expect(queued()).toEqual([]);
  });

  const always: [string, () => void, string][] = [
    [
      "a machine's own slots",
      () => {
        sql().prepare("UPDATE worker_machines SET slots = 1 WHERE id = 'wm_local'").run();
        settings('total_workers = 5');
        busy();
      },
      SLOT,
    ],
    ['a project hold', () => settings('held = 1'), 'Project held'],
    [
      'an epic hold',
      () =>
        sql()
          .prepare(
            "INSERT INTO worker_epic_holds (item_id,held,created_at,updated_at) VALUES ('RCP-1',1,'t','t')",
          )
          .run(),
      'Epic held',
    ],
    [
      "GitHub's limit",
      () =>
        sql()
          .prepare(
            `INSERT INTO capacity_facts (id,kind,key,value_json,reset_at,observed_at,created_at,updated_at)
             VALUES ('cf_1','github','github','{"remaining":100}','2099-01-01T15:17:00Z',?,?,?)`,
          )
          .run(now(), now(), now()),
      "Starts wait for GitHub's limit until 15:17 UTC",
    ],
    [
      'shared files',
      () => {
        part('RCP-2', 'file:list.ts');
        part('RCP-3', 'file:list.ts');
        busy('wm_ssh');
      },
      'Waits for RCP-3 (same files)',
    ],
    ['two restarts', () => lost(2), 'Restarted twice; waits for its producer'],
    [
      'three failed starts',
      () => {
        for (let i = 0; i < 3; i++)
          sql()
            .prepare(
              `INSERT INTO dispatches (id,project_key,item_id,role,agent,state,reason,end_outcome,requested_by,created_at,ended_at)
               VALUES (?,'RCP','RCP-2','implementer','codex','ended','Agent could not start','failed','docket',?,?)`,
            )
            .run(`dp_failed${i}`, now(), now());
      },
      'Three tries failed; waits for its producer',
    ],
  ];
  it.each(always)('%s still refuses it with the same plain reason', async (_, setUp, reason) => {
    setUp();
    for (const body of [{}, { over_cap: true }]) {
      const refused = await start(body);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toBe(reason);
      expect(refused.body.details?.over_cap).toBeUndefined();
    }
    expect(queued()).toEqual([]);
  });

  it('a ticket that is not Ready, or held by its own worker, says why', async () => {
    sql().prepare("UPDATE items SET status = 'planning' WHERE id = 'RCP-2'").run();
    expect((await start()).body.message).toBe(
      "RCP-2 can't start: only a Ready ticket, or one whose run your Stop parked, starts from here.",
    );
    expect((await start({}, 'RCP-3')).body.message).toBe(
      'RCP-3 is in progress with its own worker; only a run your Stop parked starts again from here.',
    );
  });
});

describe('DKT-738 Start after the owner stopped a worker', () => {
  it('before its claim: Start lifts the wait, and the old stop holds nothing after it', async () => {
    pass();
    const first = queued()[0]!.id as string;
    expect((await stop(first)).status).toBe(200);
    pass();
    expect(waiting()).toMatchObject([{ reason: WAITS }]);
    expect((await start()).status).toBe(200);
    const again = queued()[0]!.id as string;
    expect(row(first).stopped_by_owner_at).not.toBeNull();
    // Its start fails; Docket starts it again by itself: the old stop is history.
    const { lease_token } = system((w) =>
      dispatchesService.claim(w, again, 'runner', `claim-${again}`, KEY, 'aaaaaaaa', {
        bindsRuns: true,
        runsBoxes: true,
      }),
    ) as { lease_token: string };
    system((w) =>
      dispatchesService.end(w, again, lease_token, {
        outcome: 'failed',
        reason: 'Worker could not start',
      }),
    );
    pass();
    expect(queued()).toHaveLength(1);
  });

  it('a takeover keeps its branch and restart count', async () => {
    lost(0);
    pass();
    const takeover = queued()[0]!;
    expect(takeover).toMatchObject({ restarts: 1 });
    await stop(takeover.id as string);
    pass();
    expect(queued()).toEqual([]);
    expect((await start()).status).toBe(200);
    expect(queued()).toMatchObject([
      { restarts: 1, reason: 'Takeover on eps5000/rcp-2: Started by the owner' },
    ]);
    expect(queued()[0]!.brief_document_version_id).toBeTruthy();
  });

  it('a move to Planning and back to Ready starts fresh, with no Start', async () => {
    pass();
    await stop(queued()[0]!.id as string);
    s.clock.advance(MINUTE);
    as(OWNER_ACTOR, (w) =>
      s.runtime.services.items.setStatus(w, { id: 'RCP-2', status: 'planning' } as never),
    );
    ownerReady(s.runtime, 'RCP-2');
    s.clock.advance(MINUTE);
    pass();
    expect(queued()).toMatchObject([{ restarts: 0, reason: 'Ready, free slot' }]);
  });

  it("after the owner released a stopped worker's claim, Start lifts the wait", async () => {
    pass();
    const { id, token } = working();
    await stop(id);
    expect((await owner('/api/items/RCP-2/release', {}, false)).status).toBe(200);
    system((w) =>
      dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'Run interrupted' }),
    );
    pass();
    expect(waiting()).toMatchObject([{ reason: WAITS }]);
    expect((await start()).status).toBe(200);
    expect(queued()).toMatchObject([{ restarts: 0, run_id: null }]);
  });

  it.each(['released', 'parked'])(
    'DKT-853: a silent stopped worker ends and Start queues a new dispatch (lead %s)',
    async (lead) => {
      pass();
      const { id, token, run_id } = working();
      heartbeat(id, token, 'alive');
      // The idle heartbeat already queued Docket's prompt. Start must add nothing.
      const messages = () => sql().prepare('SELECT * FROM worker_messages').all();
      const before = messages();
      expect((await stop(id)).status).toBe(200);
      if (lead === 'released')
        expect((await owner('/api/items/RCP-2/release', {}, false)).status).toBe(200);

      s.clock.advance(2 * MINUTE - 1);
      sweepOnce(s.runtime);
      expect(row(id).state).toBe('working');
      expect((await start()).status).toBe(409);
      expect(messages()).toEqual(before);
      expect((await stop(id)).status).toBe(200);

      s.clock.advance(1);
      sweepOnce(s.runtime);
      expect(row(id)).toMatchObject({
        state: 'ended',
        end_outcome: 'interrupted',
        end_reason: 'Stopped by the owner',
        ended_at: now(),
        lease_until: now(),
      });
      const ended = row(id);
      sweepOnce(s.runtime);
      pass();
      expect(row(id)).toEqual(ended);
      expect(queued()).toEqual([]);
      expect((await start()).status).toBe(200);
      expect(queued()).toMatchObject([{ run_id: lead === 'released' ? null : run_id }]);
      expect(queued()[0]!.id).not.toBe(id);
      expect(() => system((w) => dispatchesService.state(w, id, token, 'working'))).toThrow(
        'This dispatch has no current claim.',
      );
    },
  );

  it('DKT-853: a reporting runner keeps time to finish the stop itself', async () => {
    pass();
    const { id, token } = working();
    await stop(id);
    s.clock.advance(MINUTE);
    heartbeat(id, token, 'alive');
    s.clock.advance(MINUTE);
    sweepOnce(s.runtime);
    expect(row(id).state).toBe('working');
    system((w) => dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'Stopped' }));
    const ended = row(id);
    expect(ended).toMatchObject({ state: 'ended', end_outcome: 'interrupted' });
    s.clock.advance(2 * MINUTE);
    sweepOnce(s.runtime);
    expect(row(id)).toEqual(ended);
  });

  // DKT-853 replaces the one-minute promise. The conflict and no-message rule still apply.
  it('a stopped worker its runner has not parked yet: Start says to try again, no message', async () => {
    pass();
    const { id } = working();
    await stop(id);
    expect(await start()).toMatchObject({
      status: 409,
      body: {
        message:
          "RCP-2's worker is still stopping. If the runner stops reporting, Docket will finish the stop automatically. Try Start again once the stop finishes.",
      },
    });
    expect(sql().prepare('SELECT 1 FROM worker_messages').all()).toEqual([]);
  });

  it('a stopped worker whose dispatch is open wakes on a message from the owner', async () => {
    pass();
    const { id, token, run_id } = working();
    await stop(id);
    // The runner carries the stop out: the agent is gone and the dispatch reports parked.
    system((w) => dispatchesService.state(w, id, token, 'parked', 'Stopped by the owner'));
    heartbeat(id, token, 'exited');
    s.clock.advance(MINUTE);
    const started = await start();
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ dispatch_id: id, reason: 'Wakes with your message' });
    expect(
      sql().prepare('SELECT `from`,body,state FROM worker_messages WHERE dispatch_id = ?').all(id),
    ).toEqual([
      {
        from: 'owner',
        body: 'The owner started you again; carry on with your ticket.',
        state: 'queued',
      },
    ]);
    // The stop is lifted only by the wake that carries it, in the heartbeat's own write.
    expect(row(id).stopped_by_owner_at).not.toBeNull();
    const { instructions } = heartbeat(id, token, 'exited');
    expect(instructions).toEqual([
      { action: 'wake', dispatch_id: id, reason: 'Queued message for parked worker' },
    ]);
    expect(row(id).stopped_by_owner_at).toBeNull();
    expect(ownerStopped(s.runtime.db, run_id)).toBe(false);
  });
});

describe('DKT-738 a claimed run the stop parked, with no open dispatch', () => {
  async function stranded() {
    pass();
    const worker = working();
    await stop(worker.id);
    // An older runner (or a box that can't go on) ends the dispatch; the run stays parked.
    system((w) =>
      dispatchesService.end(w, worker.id, worker.token, {
        outcome: 'interrupted',
        reason: 'Stopped',
      }),
    );
    expect(row(worker.id).state).toBe('ended');
    expect(run(worker.run_id)).toMatchObject({ state: 'parked' });
    s.clock.advance(MINUTE);
    return worker;
  }

  it.each(['finish_run', 'release_lead'])(
    'wakes on the same run and branch, and its %s then succeeds',
    async (end) => {
      const { id, run_id } = await stranded();
      const started = await start();
      expect(started.status).toBe(200);
      const next = row(started.body.dispatch_id);
      expect(next).toMatchObject({
        state: 'queued',
        run_id,
        machine_id: 'wm_local',
        restarts: 0,
        requested_by: 'docket',
        reason: 'Started by the owner',
      });
      // The stop record is cleared on every dispatch of the run in the Start's own write.
      expect(row(id).stopped_by_owner_at).toBeNull();
      expect(ownerStopped(s.runtime.db, run_id)).toBe(false);
      pass();
      expect(row(next.id as string).state).toBe('queued');
      const brief = sql()
        .prepare('SELECT document_id FROM document_versions WHERE id = ?')
        .pluck()
        .get(next.brief_document_version_id);
      expect(brief).toBeTruthy();
      // The runner is offered it although its ticket is In progress, and starts it; Docket binds
      // the run to the new worker's session.
      const offer = dispatchesService.wait(readContext(s.runtime.db, SYSTEM_ACTOR, now()), {
        bindsRuns: true,
        runsBoxes: true,
      });
      expect(offer.dispatch?.id).toBe(next.id);
      const { lease_token, workspace } = system((w) =>
        dispatchesService.claim(w, next.id as string, 'runner', 'claim-next', KEY, 'aaaaaaaa', {
          bindsRuns: true,
          runsBoxes: true,
        }),
      ) as { lease_token: string; workspace: { branch_hint: string } };
      expect(workspace.branch_hint).toBe('eps5000/rcp-2');
      system((w) =>
        dispatchesService.session(w, next.id as string, lease_token, {
          agent: 'codex',
          acp_session_id: 'acp-2',
          mcp_session_id: 'mcp-new',
          run_id,
        }),
      );
      expect(run(run_id)).toMatchObject({ session_id: 'mcp-new' });
      expect(JSON.parse(run(run_id).orchestrator as string)).toMatchObject({
        dispatch_id: next.id,
      });
      const me = agent('mcp-new');
      // Its first call (heartbeat) resumes the run, as any agent call on a parked run does.
      resumeIfParked(s.runtime, me, run_id);
      expect(run(run_id).state).toBe('open');
      if (end === 'finish_run')
        as(me, (w) =>
          s.runtime.services.runs.finish(w, {
            run_id,
            result: 'finished',
            summary: 'Done',
            exit: { outcome: 'complete' },
          } as never),
        );
      else as(me, (w) => s.runtime.services.runs.release(w, { id: 'RCP-2', run_id } as never));
      expect(run(run_id).state).not.toMatch(/open|parked/);
    },
  );

  it('a resumed start that fails leaves the run to a new Start, not to another park', async () => {
    const { run_id } = await stranded();
    const first = (await start()).body.dispatch_id as string;
    const { lease_token } = system((w) =>
      dispatchesService.claim(w, first, 'runner', 'claim-first', KEY, 'aaaaaaaa', {
        bindsRuns: true,
        runsBoxes: true,
      }),
    ) as { lease_token: string };
    system((w) =>
      dispatchesService.end(w, first, lease_token, {
        outcome: 'failed',
        reason: 'Worker could not start',
      }),
    );
    expect(run(run_id)).toMatchObject({ state: 'parked' });
    s.clock.advance(MINUTE);
    expect((await start()).body).toMatchObject({ reason: 'Started by the owner' });
    // A run parked for another reason is its worker's own: Start doesn't reach it.
    sql().prepare("UPDATE runs SET parked_reason = 'Waits for RCP-9' WHERE id = ?").run(run_id);
    sql().prepare("UPDATE dispatches SET state = 'ended' WHERE item_id = 'RCP-2'").run();
    expect((await start()).body.message).toBe(
      'RCP-2 is in progress with its own worker; only a run your Stop parked starts again from here.',
    );
  });

  it.each([
    [
      'is not working',
      "UPDATE worker_machines SET state = 'not_working' WHERE id = 'wm_local'",
      "This PC isn't working, and RCP-2's run is on it. Start it again once This PC works.",
    ],
    [
      'has no free slot',
      "UPDATE worker_machines SET slots = 1 WHERE id = 'wm_local'",
      "This PC has no free slot, and RCP-2's run is on it. Start it again when a slot is free.",
    ],
    [
      'is gone',
      "DELETE FROM worker_machines WHERE id = 'wm_local'",
      "The machine RCP-2's run was on is gone. Release RCP-2's lead claim, then start it from Waiting to start.",
    ],
  ])('its machine %s: refused, and the stop record stays', async (_, change, reason) => {
    const { id } = await stranded();
    busy();
    sql().prepare(change).run();
    const refused = await start({ over_cap: true });
    expect(refused).toMatchObject({ status: 409, body: { message: reason } });
    expect(row(id).stopped_by_owner_at).not.toBeNull();
    expect(rows().filter((d) => d.state !== 'ended')).toEqual([]);
  });

  it('three failed resumes in a row: the fourth Start says to release the claim', async () => {
    const { run_id } = await stranded();
    for (const at of [1, 2, 3]) {
      const id = (await start()).body.dispatch_id as string;
      const { lease_token } = system((w) =>
        dispatchesService.claim(w, id, 'runner', `claim-${at}`, KEY, 'aaaaaaaa', {
          bindsRuns: true,
          runsBoxes: true,
        }),
      ) as { lease_token: string };
      system((w) =>
        dispatchesService.end(w, id, lease_token, { outcome: 'failed', reason: 'No agent' }),
      );
      s.clock.advance(MINUTE);
    }
    expect(await start({ over_cap: true })).toMatchObject({
      status: 409,
      body: {
        message:
          "Three tries to start RCP-2's run failed. Release RCP-2's lead claim; its producer is then told.",
      },
    });
    expect(run(run_id)).toMatchObject({ state: 'parked' });
  });

  it.each([
    ['moves to Done', "UPDATE items SET status = 'done' WHERE id = 'RCP-2'"],
    ['is canceled', "UPDATE items SET status = 'canceled' WHERE id = 'RCP-2'"],
    [
      'stays In progress while its run ends',
      "UPDATE runs SET state = 'interrupted' WHERE item_id = 'RCP-2'",
    ],
    ["loses its run to the owner's release", ''],
  ])('a queued resume whose ticket %s ends as stale, holding no slot', async (_, change) => {
    await stranded();
    const id = (await start()).body.dispatch_id as string;
    if (change) sql().prepare(change).run();
    else expect((await owner('/api/items/RCP-2/release', {}, false)).status).toBe(200);
    pass();
    expect(row(id)).toMatchObject({ state: 'ended', reason: 'Ticket no longer Ready to start' });
  });

  it('a queued resume whose run the owner released is offered to no runner before the pass', async () => {
    await stranded();
    const id = (await start()).body.dispatch_id as string;
    expect((await owner('/api/items/RCP-2/release', {}, false)).status).toBe(200);
    const can = { bindsRuns: true, runsBoxes: true };
    const offer = dispatchesService.wait(readContext(s.runtime.db, SYSTEM_ACTOR, now()), can);
    expect(offer.dispatch?.id).not.toBe(id);
    expect(() =>
      system((w) => dispatchesService.claim(w, id, 'runner', 'claim-stale', KEY, 'aaaaaaaa', can)),
    ).toThrow('This ticket is no longer ready to start.');
  });

  it("a run parked with the stop's words that Docket never started: refused plainly", async () => {
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = 'RCP-2'").run();
    sql()
      .prepare(
        `INSERT INTO runs (id,item_id,client,label,is_lead,state,parked_reason,last_signal_at,last_signal_kind,created_at,updated_at)
         VALUES ('run_own','RCP-2','codex','rcp-2-implementer',1,'parked','Stopped by the owner',?,'report',?,?)`,
      )
      .run(now(), now(), now());
    expect(await start()).toMatchObject({
      status: 409,
      body: {
        message:
          "Docket didn't start RCP-2's run, so it can't start it again. Release RCP-2's lead claim, then start it from Waiting to start.",
      },
    });
  });
});

async function csrf() {
  const page = await s.request('/api/needs-you', { headers: { origin: ORIGIN } });
  const cookie = page.headers.get('set-cookie') ?? '';
  return { origin: ORIGIN, cookie, 'x-docket-csrf': /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '' };
}

describe("DKT-453 the owner's Start of a worker starting again is the owner's", () => {
  const startedBy = (id: string) =>
    readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP')
      .groups.flatMap((g) => g.rows)
      .find((r) => r.dispatch_id === id)?.started_by;

  it('after a lost worker: restarts 1, started_by owner', async () => {
    lost(0);
    const started = await start();
    expect(started.status).toBe(200);
    expect(row(started.body.dispatch_id)).toMatchObject({ restarts: 1, requested_by: 'docket' });
    expect(startedBy(started.body.dispatch_id)).toBe('owner');
  });

  it('a stopped worker that was itself a restart, woken by Start: started_by owner', async () => {
    lost(0);
    pass();
    const worker = working();
    expect(row(worker.id).restarts).toBe(1);
    await stop(worker.id);
    system((w) =>
      dispatchesService.end(w, worker.id, worker.token, {
        outcome: 'interrupted',
        reason: 'Stopped',
      }),
    );
    s.clock.advance(MINUTE);
    const started = await start();
    expect(started.status).toBe(200);
    expect(row(started.body.dispatch_id)).toMatchObject({ restarts: 1, run_id: worker.run_id });
    expect(startedBy(started.body.dispatch_id)).toBe('owner');
  });
});

describe('DKT-769 Daytona project settings', () => {
  const account = {
    account_limits: { vcpu: 96, ram_gib: 192, disk_gib: 120 },
    rates: {
      vcpu_hour: 0.05,
      ram_gib_hour: 0.02,
      disk_gib_hour: 0.001,
      free_disk_gib: 5,
      as_of: '2026-12-01',
      set_by_owner: true,
    },
    region: 'us',
    time_limits: { create_min: 8, setup_min: 15, snapshot_min: 30 },
    provider_lifecycle: { auto_stop_min: 45, auto_archive_min: 1440 },
  };
  const sandbox = {
    size: { vcpu: 4, ram_gib: 8, disk_gib: 10 },
    auto_delete_min: 60,
    setup: 'pnpm install',
  };
  const machineBody = (box_settings: unknown) => ({
    name: 'Daytona',
    kind: 'box',
    config: {
      provider: 'daytona',
      create: ['create'],
      reach: ['reach'],
      list: ['list'],
      delete: ['delete'],
      box_settings,
    },
    slots: 4,
    sort: 0,
    weekly_cap_usd: 100,
  });
  const create = (settings: unknown) => owner('/api/worker-machines', machineBody(settings));
  async function save(id: string, key: string, settings: unknown, expected_version = 0) {
    const response = await s.request(`/api/projects/${key}/worker-machines/${id}/sandbox`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(await csrf()) },
      body: JSON.stringify({ settings, expected_version, idempotency_key: 'save-' + ++n }),
    });
    return { status: response.status, body: await response.json() };
  }
  it('names the invalid account field and never supplies a time limit', async () => {
    for (const group of ['time_limits', 'provider_lifecycle'] as const)
      for (const field of Object.keys(account[group]))
        for (const bad of [undefined, 'x', 0, -1, 1.5]) {
          const result = await create({ ...account, [group]: { ...account[group], [field]: bad } });
          expect(result.status).toBe(400);
          expect(JSON.stringify(result.body)).toContain(field);
        }
    expect(
      JSON.stringify((await create({ ...account, region: 'sk-' + 'x'.repeat(24) })).body),
    ).toContain('region');
  });
  it('waits without a row and reserves only the claiming project price, even after edits', async () => {
    sql().prepare("UPDATE worker_machines SET state='not_working'").run();
    system((w) => keepRunsBoxes(w, true));
    const result = await create(account);
    expect(result.body).toMatchObject({ machine: { config: { box_settings: account } } });
    const { id } = result.body.machine as { id: string };
    insertProject(s.runtime.db, 'ALT');
    expect(
      (
        await save(id, 'ALT', {
          size: { vcpu: 8, ram_gib: 16, disk_gib: 10 },
          auto_delete_min: 'never',
          dockerfile: 'tools/Dockerfile',
        })
      ).status,
    ).toBe(200);
    pass();
    expect(waiting()).toMatchObject([
      {
        reason:
          "Set this project's Daytona sandbox size, auto-delete and tools in Settings > Workers.",
      },
    ]);
    for (const field of ['size', 'setup', 'auto_delete_min']) {
      const invalid = await save(id, 'RCP', { ...sandbox, [field]: undefined });
      expect(invalid.status).toBe(400);
      expect(JSON.stringify(invalid.body)).toContain(field);
    }
    expect((await save(id, 'RCP', sandbox)).status).toBe(200);
    expect((await save(id, 'RCP', sandbox)).status).toBe(409);
    const saved = await s.request(`/api/projects/RCP/worker-machines/${id}/sandbox`);
    expect(await saved.json()).toMatchObject({ settings: sandbox, version: 1 });
    pass();
    const dispatch = queued()[0]!.id as string;
    const claim = () =>
      system((w) =>
        dispatchesService.claim(w, dispatch, 'runner', 'claim-daytona', KEY, 'aaaaaaaa', {
          bindsRuns: true,
          runsBoxes: true,
        }),
      );
    expect(claim()).toMatchObject({
      machine: {
        config: {
          box_settings: {
            ...account,
            ...sandbox,
            create_flags: [
              '--region',
              'us',
              '--auto-stop',
              '45',
              '--auto-archive',
              '1440',
              '--cpu',
              '4',
              '--memory',
              '8',
              '--disk',
              '10',
              '--auto-delete',
              '60',
            ],
          },
        },
      },
    });
    expect(
      sql().prepare('SELECT hourly_price_usd FROM worker_machines WHERE id=?').pluck().get(id),
    ).toBeCloseTo(0.725);
    expect(
      (await save(id, 'RCP', { ...sandbox, size: { ...sandbox.size, vcpu: 7 } }, 1)).status,
    ).toBe(200);
    expect(
      sql()
        .prepare('SELECT hourly_price_usd FROM worker_boxes WHERE dispatch_id=?')
        .pluck()
        .get(dispatch),
    ).toBeCloseTo(0.365);
    insertItem(s.runtime.db, { id: 'ALT-1', project: 'ALT', status: 'progress' });
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='ALT'").run();
    sql()
      .prepare(
        `INSERT INTO dispatches(id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at)
    VALUES('dp_alt','ALT','ALT-1','reviewer',?,'codex','queued','Review','docket',?)`,
      )
      .run(id, now());
    const alt = system((w) =>
      dispatchesService.claim(w, 'dp_alt', 'runner', 'claim-alt', KEY, 'aaaaaaaa', {
        bindsRuns: true,
        runsBoxes: true,
      }),
    );
    expect(alt).toMatchObject({
      machine: {
        config: {
          box_settings: {
            ...account,
            size: { vcpu: 8, ram_gib: 16, disk_gib: 10 },
            auto_delete_min: 'never',
            dockerfile: 'tools/Dockerfile',
          },
        },
      },
    });
    expect(
      sql()
        .prepare("SELECT hourly_price_usd FROM worker_boxes WHERE dispatch_id='dp_alt'")
        .pluck()
        .get(),
    ).toBeCloseTo(0.725);
    const updated = { ...account, region: 'eu', rates: { ...account.rates, vcpu_hour: 0.1 } };
    const machines = await s.request('/api/worker-machines?project=RCP');
    const listing = (await machines.json()) as { machines: { id: string; version: number }[] };
    const current = listing.machines.find((m) => m.id === id)!;
    expect(current).toMatchObject({ config: { box_settings: account } });
    const changed = await s.request('/api/worker-machines/' + id, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(await csrf()) },
      body: JSON.stringify({
        ...machineBody(updated),
        expected_version: current.version,
        idempotency_key: 'change-rates',
      }),
    });
    expect(changed.status).toBe(200);
    expect(
      sql().prepare('SELECT hourly_price_usd FROM worker_machines WHERE id=?').pluck().get(id),
    ).toBeCloseTo(1.125);
    expect(claim()).toMatchObject({
      machine: {
        hourly_price_usd: expect.closeTo(0.365),
        config: { box_settings: { ...account, ...sandbox } },
      },
    });
    expect(
      sql()
        .prepare("SELECT hourly_price_usd FROM worker_boxes WHERE dispatch_id='dp_alt'")
        .pluck()
        .get(),
    ).toBeCloseTo(0.725);
  });
});
