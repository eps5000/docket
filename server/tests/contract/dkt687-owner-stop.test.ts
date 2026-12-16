/**
 * DKT-687: the owner stops a worker. Each row of docs/decisions/DKT-687.md, through the owner's
 * route, the runner's own calls and the dispatcher's pass. Docket's timer runs no pass here
 * (DKT-725): `step` runs one after every step instead, as the timer may.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { resumeIfParked } from '../../src/mcp/register.js';
import { waitCheckOnce } from '../../src/jobs/sweeper.js';
import {
  OWNER_ACTOR,
  SYSTEM_ACTOR,
  type Actor,
  type WriteContext,
} from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { beat, h, host, open, runRow } from './requested-worker.js';
import { createTestServer, ORIGIN, ownerReady, type TestServer } from '../integration/harness.js';

const KEY = 'host_test_capability_1234567890123456';
const STOPPED = 'Stopped by the owner';
/** The waiting ticket says who acts: the owner, with Start (or Planning and back to Ready). */
const WAITS =
  "Stopped by the owner: Docket doesn't start it again until you start it, or move it to Planning and back to Ready";
const MINUTE = 60_000;
let s: TestServer;
let n = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const as = <T>(actor: Actor, fn: (w: WriteContext) => T): T =>
  s.runtime.write.run({ actor, operation: `test.${++n}`, args: {} }, fn).result;
const system = <T>(fn: (w: WriteContext) => T): T => as(SYSTEM_ACTOR, fn);
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const worker: Actor = {
  kind: 'agent',
  client: 'codex',
  label: 'rcp-2-implementer',
  session_id: 'mcp-worker',
};
const dispatch = (id: string) =>
  sql().prepare('SELECT * FROM dispatches WHERE id = ?').get(id) as Record<string, string | null>;
const lead = () =>
  sql()
    .prepare("SELECT * FROM runs WHERE item_id = 'RCP-2' AND is_lead = 1 ORDER BY rowid DESC")
    .get() as Record<string, string | null> | undefined;
const status = () => sql().prepare("SELECT status FROM items WHERE id = 'RCP-2'").pluck().get();
const waiting = () =>
  readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP').waiting.filter(
    (w) => w.item_id === 'RCP-2',
  );
const queuedAgain = () =>
  sql()
    .prepare("SELECT count(*) FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'")
    .pluck()
    .get();

async function owner(path: string, server = s, body: object = { idempotency_key: `owner-${++n}` }) {
  const response = await server.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await csrf(server)) },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const stop = (id: string) => owner(`/api/dispatches/${id}/stop`);
const heartbeat = (id: string, token: string, process_state: string, turn_state = 'idle') =>
  system((w) =>
    dispatchesService.heartbeat(w, {
      runner_id: 'runner',
      machines: [],
      workers: [{ dispatch_id: id, lease_token: token, process_state, turn_state }],
    }),
  );
const STOP = (id: string) => ({ action: 'stop', dispatch_id: id, reason: STOPPED });
const message = (id: string, from: 'owner' | 'producer', text: string) =>
  sql()
    .prepare(
      "INSERT INTO worker_messages (id,dispatch_id,`from`,body,state,created_at) VALUES (?,?,?,?,'queued',?)",
    )
    .run(`msg_${++n}`, id, from, text, now());
const wakes = (id: string, token: string, process = 'exited') =>
  heartbeat(id, token, process, 'parked').instructions.filter((one) => one.action === 'wake');
/** The coordinator changes the parked run's reason and wait (update_status). */
const coordinatorParks = (reason: string, waiting_on: object) =>
  as(worker, (w) =>
    s.runtime.services.runs.updateStatus(w, {
      id: 'RCP-2',
      coordinator: 'docket',
      park_reason: reason,
      waiting_on,
    } as never),
  );
const stopsFor = (id: string, token: string, process = 'alive') =>
  heartbeat(id, token, process).instructions.filter(
    (one) => (one as { action: string }).action === 'stop' && one.dispatch_id === id,
  );

const KINDS = {
  'This PC': ['local', '{}'],
  'an SSH machine': ['ssh', '{"target":"me@home","work_dir":"/w"}'],
  'a box': ['box', '{"provider":"fake","create":["c"],"reach":["r"],"list":["l"],"delete":["d"]}'],
} as const;
type Kind = keyof typeof KINDS;

function project() {
  insertProject(s.runtime.db, 'RCP');
  sql()
    .prepare(
      `UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{"implementer":"codex"}' WHERE project_key = 'RCP'`,
    )
    .run();
  for (const [kind, config] of Object.values(KINDS))
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,state,slots,sort,config_json) VALUES (?,?,?,'ready',2,?,?)",
      )
      .run(`wm_${kind}`, kind, kind, kind === 'local' ? 0 : 1, config);
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress', title: 'Shopping' });
  insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready', title: 'Print a list' });
  sql()
    .prepare("UPDATE items SET type = 'Epic', producer = 'rcp-producer' WHERE id = 'RCP-1'")
    .run();
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  as(OWNER_ACTOR, (w) => {
    s.runtime.services.items.update(w, {
      id: 'RCP-2',
      outcome_md: 'The list prints.',
      acceptance: ['One line per item'],
    } as never);
    s.runtime.services.sharedChanges.declare(w, { id: 'RCP-2', none: true } as never);
  });
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_producer','RCP-1','codex','rcp-producer',1,'open',?,'report',?,?)`,
    )
    .run(now(), now(), now());
}

type Stage = 'queued' | 'starting' | 'claimed' | 'working' | 'parked' | 'waking' | 'ending';
/** RCP-2's worker at a stage, as the runner and its agent bring it there. */
function at(stage: Stage, kind: Kind = 'This PC') {
  pass();
  const id = sql()
    .prepare("SELECT id FROM dispatches WHERE item_id = 'RCP-2' AND state = 'queued'")
    .pluck()
    .get() as string;
  sql()
    .prepare('UPDATE dispatches SET machine_id = ? WHERE id = ?')
    .run(`wm_${KINDS[kind][0]}`, id);
  if (stage === 'queued') return { id, token: '' };
  if (KINDS[kind][0] === 'box') heartbeatBoxes();
  const { lease_token: token } = system((w) =>
    dispatchesService.claim(
      w,
      id,
      'runner',
      `claim-${id}`,
      KEY,
      {
        bindsRuns: true,
        runsBoxes: true,
      },
      undefined,
      s.runtime.secrets.instanceId(),
    ),
  ) as { lease_token: string };
  if (stage === 'starting') return { id, token };
  const { run_id } = as(worker, (w) =>
    s.runtime.services.runs.claim(w, {
      id: 'RCP-2',
      agent_label: 'rcp-2-implementer',
      workspace: { path: 'C:/work/rcp-2', branch: 'eps5000/rcp-2', base_ref: 'origin/main' },
      orchestrator: { name: 'docket', dispatch_id: id, session_id: 'mcp-worker' },
    } as never),
  ) as { run_id: string };
  if (stage === 'claimed') return { id, token, run_id };
  system((w) =>
    dispatchesService.session(w, id, token, { agent: 'codex', acp_session_id: 'acp-1', run_id }),
  );
  system((w) => dispatchesService.state(w, id, token, 'working', 'Agent started'));
  if (stage === 'working') return { id, token, run_id };
  if (stage === 'ending') {
    system((w) => dispatchesService.end(w, id, token, { outcome: 'ended', reason: 'Turn over' }));
    return { id, token, run_id };
  }
  as(worker, (w) =>
    s.runtime.services.runs.park(w, {
      run_id,
      reason: 'Waits for RCP-9',
      waiting_on: { until: '2099-01-01T00:00:00Z' },
    } as never),
  );
  system((w) => dispatchesService.state(w, id, token, 'parked', 'Run parked'));
  if (stage === 'waking') {
    // As the runner does: a message's wake, then heartbeats of the starting process, no /state.
    message(id, 'owner', 'Please carry on');
    expect(wakes(id, token)).toHaveLength(1);
    heartbeat(id, token, 'alive', 'parked');
  }
  return { id, token, run_id };
}
const heartbeatBoxes = () =>
  system((w) =>
    dispatchesService.heartbeat(
      w,
      { runner_id: 'runner', machines: [], workers: [] },
      { bindsRuns: true, runsBoxes: true },
    ),
  );

/** Nothing is lost, failed or stuck: no Problem about RCP-2 at all. */
async function noProblems() {
  const body = (await (await s.request('/api/needs-you?scope=RCP')).json()) as {
    problems: { item_id: string; kind: string }[];
    agent_problems?: { item_id: string; kind: string }[];
  };
  const about = [...body.problems, ...(body.agent_problems ?? [])].filter(
    (p) => p.item_id === 'RCP-2',
  );
  expect(about.map((p) => p.kind)).toEqual([]);
}

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY }, dispatcher: false });
  project();
});
afterEach(async () => s.cleanup());

describe('DKT-687 a claimed worker', () => {
  it.each(
    (Object.keys(KINDS) as Kind[]).flatMap((kind) =>
      (['claimed', 'working', 'waking', 'ending'] as const).map((stage) => [stage, kind] as const),
    ),
  )(
    'stopped while %s on %s keeps its claim with its run parked, and is never lost or restarted',
    async (stage, kind) => {
      const { id, token } = at(stage, kind);
      const run = lead()!;
      const stopped = await stop(id);
      expect(stopped.status).toBe(200);
      expect(stopped.body).toMatchObject({ dispatch_id: id, run_id: run.id, run_state: 'parked' });
      // One transaction: the stop record, the park and its event carry the stop's mutation.
      const parked = sql()
        .prepare("SELECT mutation_id FROM events WHERE type = 'run.parked' ORDER BY seq DESC")
        .get() as { mutation_id: string };
      expect(parked.mutation_id).toBe(stopped.body.mutation_id);
      expect(lead()).toMatchObject({
        id: run.id,
        state: 'parked',
        parked_reason: STOPPED,
        waiting_on: '{}',
      });
      expect(dispatch(id)).toMatchObject({
        run_id: run.id,
        reason: STOPPED,
        stopped_by_owner_at: now(),
      });
      expect(status()).toBe('progress');
      // Its own agent can't give the ticket up either (a box's finish tries to).
      expect(() =>
        as(worker, (w) =>
          s.runtime.services.runs.release(w, { id: 'RCP-2', run_id: run.id } as never),
        ),
      ).toThrow(/stopped/i);
      expect(lead()).toMatchObject({ id: run.id, state: 'parked' });
      // The runner hears it while its process lives, and its report of the end changes nothing.
      expect(stopsFor(id, token)).toEqual([STOP(id)]);
      if (KINDS[kind][0] === 'box' && stage !== 'ending')
        system((w) =>
          dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'Box work stopped' }),
        );
      else if (stage !== 'ending')
        system((w) => dispatchesService.state(w, id, token, 'parked', 'Run parked'));
      // Its process gone, the runner still hears it while the dispatch is open (a saved wake ends).
      expect(stopsFor(id, token, 'exited')).toEqual(dispatch(id)!.end_outcome ? [] : [STOP(id)]);
      for (let minute = 0; minute < 45; minute++) {
        s.clock.advance(MINUTE);
        pass();
      }
      expect(dispatch(id)!.state).not.toBe('lost');
      expect(lead()).toMatchObject({ id: run.id, state: 'parked' });
      expect(status()).toBe('progress');
      expect(queuedAgain()).toBe(0);
      if (dispatch(id)!.end_outcome)
        expect(dispatch(id)!.end_outcome).toBe(stage === 'ending' ? 'ended' : 'interrupted');
      await noProblems();
    },
  );

  it('a second stop answers the same and changes nothing', async () => {
    const { id } = at('working');
    const first = await stop(id);
    const events = sql().prepare('SELECT count(*) FROM events').pluck().get();
    const again = await stop(id);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      dispatch_id: id,
      run_state: 'parked',
      stopped_by_owner_at: first.body.stopped_by_owner_at,
    });
    expect(sql().prepare('SELECT count(*) FROM events').pluck().get()).toBe(events);
  });

  it('an ended worker has nothing to stop', async () => {
    const { id, token } = at('starting');
    system((w) => dispatchesService.end(w, id, token, { outcome: 'ended', reason: 'Done' }));
    const refused = await stop(id);
    expect(refused.status).toBe(409);
    expect(dispatch(id)!.stopped_by_owner_at).toBeNull();
  });

  it("after the stop the runner's other reports change nothing; its parked report keeps the stop's words", async () => {
    const { id, token } = at('working');
    await stop(id);
    system((w) => dispatchesService.state(w, id, token, 'stalled', 'Turn ended'));
    expect(dispatch(id)).toMatchObject({ state: 'working', reason: STOPPED });
    system((w) => dispatchesService.state(w, id, token, 'parked', 'Run parked'));
    expect(dispatch(id)).toMatchObject({ state: 'parked', reason: STOPPED });
  });

  it('a stopped worker whose runner says nothing for an hour is never stalled', async () => {
    const { id, token } = at('working');
    await stop(id);
    for (let minute = 0; minute < 60; minute++) {
      s.clock.advance(MINUTE);
      heartbeat(id, token, 'alive', 'running');
      pass();
    }
    expect(dispatch(id)!.state).toBe('working');
  });

  it("the stopped agent's finish_run is refused and the run stays parked with its claim", async () => {
    const { id, run_id } = at('working');
    await stop(id);
    expect(() =>
      as(worker, (w) =>
        s.runtime.services.runs.finish(w, {
          run_id,
          result: 'finished',
          summary: 'Done anyway',
          exit: { outcome: 'complete' },
        } as never),
      ),
    ).toThrow(
      "Stopped by the owner: the run stays parked until the owner's Start or a message wakes it.",
    );
    expect(lead()).toMatchObject({ id: run_id, state: 'parked', parked_reason: STOPPED });
    expect(status()).toBe('progress');
  });

  it('a call of the stopped agent records its work but leaves the run parked', async () => {
    const { id } = at('working');
    await stop(id);
    resumeIfParked(s.runtime, worker, lead()!.id as string);
    expect(lead()!.state).toBe('parked');
  });

  it('wakes on a message from the owner or the producer sent after the stop, not on one before it', async () => {
    const { id, token } = at('working');
    message(id, 'owner', 'Before the stop');
    s.clock.advance(1_000);
    await stop(id);
    system((w) => dispatchesService.state(w, id, token, 'parked', 'Run parked'));
    s.clock.advance(1_000);
    expect(wakes(id, token)).toEqual([]);
    message(id, 'producer', 'Carry on');
    // The wake lifts the stop, so this answer doesn't also say stop.
    const answer = heartbeat(id, token, 'exited', 'parked').instructions;
    expect(answer).toEqual([expect.objectContaining({ action: 'wake', dispatch_id: id })]);
    expect(dispatch(id)!.stopped_by_owner_at).toBeNull();
    resumeIfParked(s.runtime, worker, lead()!.id as string);
    expect(lead()!.state).toBe('open');
  });

  it("a coordinator's resume neither lifts the stop nor starts an agent", async () => {
    const { id, token } = at('working');
    await stop(id);
    system((w) => dispatchesService.state(w, id, token, 'parked', 'Run parked'));
    system((w) => s.runtime.services.runs.resume(w, { run_id: lead()!.id as string }));
    expect(dispatch(id)!.stopped_by_owner_at).not.toBeNull();
    expect(heartbeat(id, token, 'exited', 'parked').instructions).toEqual([STOP(id)]);
  });

  it('a message sent while its stopped wake is still running waits until the process is gone', async () => {
    const { id, token } = at('waking');
    await stop(id);
    s.clock.advance(1_000);
    message(id, 'owner', 'One more thing');
    // While the process lives: only the stop, which stays, and the message stays queued.
    expect(heartbeat(id, token, 'alive', 'parked').instructions).toEqual([STOP(id)]);
    expect(dispatch(id)!.stopped_by_owner_at).not.toBeNull();
    system((w) => dispatchesService.state(w, id, token, 'parked', STOPPED));
    expect(wakes(id, token)).toEqual([
      expect.objectContaining({ action: 'wake', dispatch_id: id }),
    ]);
    expect(dispatch(id)!.stopped_by_owner_at).toBeNull();
  });

  it("the stopped agent's own park keeps the stop's reason and empty wait, so its wait never wakes it", async () => {
    const { id, token, run_id } = at('working');
    await stop(id);
    system((w) => dispatchesService.state(w, id, token, 'parked', STOPPED));
    const soon = new Date(s.clock.now().getTime() + MINUTE).toISOString();
    as(worker, (w) =>
      s.runtime.services.runs.park(w, {
        run_id,
        reason: 'Waits a minute',
        waiting_on: { until: soon },
      } as never),
    );
    expect(lead()).toMatchObject({ state: 'parked', parked_reason: STOPPED, waiting_on: '{}' });
    s.clock.advance(2 * MINUTE);
    waitCheckOnce(s.runtime);
    pass();
    expect(heartbeat(id, token, 'exited', 'parked').instructions).toEqual([STOP(id)]);
    expect(dispatch(id)!.stopped_by_owner_at).not.toBeNull();
  });

  it("a coordinator's wait on the stopped run never wakes it either", async () => {
    const { id, token } = at('working');
    await stop(id);
    system((w) => dispatchesService.state(w, id, token, 'parked', STOPPED));
    const soon = new Date(s.clock.now().getTime() + MINUTE).toISOString();
    coordinatorParks('Waits a minute', { until: soon });
    s.clock.advance(2 * MINUTE);
    waitCheckOnce(s.runtime);
    pass();
    expect(heartbeat(id, token, 'exited', 'parked').instructions).toEqual([STOP(id)]);
    expect(dispatch(id)!.stopped_by_owner_at).not.toBeNull();
  });

  it('parked again for another reason after its dispatch ended, it is reminded as usual', async () => {
    const { id, token } = at('working', 'a box');
    await stop(id);
    system((w) =>
      dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'Box work stopped' }),
    );
    coordinatorParks('Waits for CI', {
      orchestrator: true,
      wake: { actor: 'rcp-producer', event: 'CI ends', due_at: '2099-01-01T00:00:00Z' },
    });
    s.clock.advance(30 * 24 * 60 * MINUTE);
    pass();
    const body = (await (await s.request('/api/needs-you?scope=RCP')).json()) as {
      problems: { item_id: string; kind: string }[];
      agent_problems?: { item_id: string; kind: string }[];
    };
    expect(
      [...body.problems, ...(body.agent_problems ?? [])]
        .filter((p) => p.item_id === 'RCP-2')
        .map((p) => p.kind),
    ).toContain('parked_too_long');
  });

  it('stopped while parked, its own wait no longer wakes it and it is never parked too long', async () => {
    const { id } = at('parked');
    expect((await stop(id)).status).toBe(200);
    expect(lead()).toMatchObject({ state: 'parked', parked_reason: STOPPED, waiting_on: '{}' });
    s.clock.advance(30 * 24 * 60 * MINUTE);
    pass();
    await noProblems();
  });

  it('after the owner releases its claim, the ticket waits for the owner instead of starting again', async () => {
    const { id, token } = at('working');
    await stop(id);
    expect((await owner('/api/items/RCP-2/release', s, {})).status).toBe(200);
    expect(status()).toBe('ready');
    // The runner finds the run over and ends its dispatch.
    system((w) =>
      dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'Run interrupted' }),
    );
    pass();
    expect(queuedAgain()).toBe(0);
    expect(waiting()).toMatchObject([{ reason: WAITS }]);
  });

  it('is read from the stop record by a restarted Docket', async () => {
    const { id, token } = at('working');
    await stop(id);
    const first = s;
    s = createTestServer({
      env: { DOCKET_HOST_RECEIPT_KEY: KEY },
      dispatcher: false,
      dataDir: first.dataDir,
    });
    try {
      expect(stopsFor(id, token)).toHaveLength(1);
    } finally {
      await s.cleanup();
      s = first;
    }
  });

  it('GET /api/workers gives stopped_by_owner_at and the reason "Stopped by the owner"', async () => {
    const { id, token } = at('working');
    const { body } = await stop(id);
    const row = async () => {
      const page = (await (await s.request('/api/workers?project=RCP')).json()) as {
        groups: { rows: Record<string, unknown>[] }[];
      };
      return page.groups.flatMap((g) => g.rows).find((r) => r.dispatch_id === id);
    };
    expect(await row()).toMatchObject({
      reason: STOPPED,
      stopped_by_owner_at: body.stopped_by_owner_at,
    });
    // Parked, it says the stop in Docket's words, with nothing behind Details.
    system((w) => dispatchesService.state(w, id, token, 'parked', 'Run parked'));
    expect(await row()).toMatchObject({ state: 'parked', reason: STOPPED });
    expect(await row()).not.toHaveProperty('failure');
  });
});

describe('DKT-687 a worker that has not claimed its ticket', () => {
  it.each(
    (Object.keys(KINDS) as Kind[]).flatMap((kind) =>
      (['queued', 'starting'] as const).flatMap((stage) =>
        (['ends it', 'reports exited first'] as const).map((how) => [stage, kind, how] as const),
      ),
    ),
  )(
    'stopped while %s on %s, when the runner %s: no failed start, no restart, no Problem',
    async (stage, kind, how) => {
      // Two failed starts before: a third would stop the ticket with start_stopped (DKT-711).
      // On This PC: a failed box start keeps its box until the runner deletes it.
      for (let i = 0; i < 2; i++) {
        const { id, token } = at('starting');
        system((w) =>
          dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'agent not found' }),
        );
      }
      const { id, token } = at(stage, kind);
      expect((await stop(id)).status).toBe(200);
      expect(dispatch(id)!.stopped_by_owner_at).not.toBeNull();
      if (stage === 'starting') {
        expect(stopsFor(id, token)).toHaveLength(1);
        if (how === 'ends it')
          system((w) =>
            dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'Start canceled' }),
          );
        else heartbeat(id, token, 'exited', 'parked');
      }
      for (let minute = 0; minute < 45; minute++) {
        s.clock.advance(MINUTE);
        pass();
      }
      expect(dispatch(id)).toMatchObject({
        state: 'ended',
        end_outcome: 'interrupted',
        end_reason: STOPPED,
      });
      expect(status()).toBe('ready');
      expect(queuedAgain()).toBe(0);
      expect(waiting()).toMatchObject([{ reason: WAITS }]);
      await noProblems();
      // Planning and back to Ready starts fresh, as today.
      as(OWNER_ACTOR, (w) =>
        s.runtime.services.items.setStatus(w, { id: 'RCP-2', status: 'planning' } as never),
      );
      ownerReady(s.runtime, 'RCP-2');
      pass();
      expect(queuedAgain()).toBe(1);
    },
  );

  it('a claim that reaches Docket after the stop is refused, and the start ends interrupted', async () => {
    const { id, token } = at('starting');
    await stop(id);
    expect(() =>
      as(worker, (w) =>
        s.runtime.services.runs.claim(w, {
          id: 'RCP-2',
          agent_label: 'rcp-2-implementer',
          workspace: { path: 'C:/work/rcp-2', branch: 'eps5000/rcp-2', base_ref: 'origin/main' },
          orchestrator: { name: 'docket', dispatch_id: id, session_id: 'mcp-worker' },
        } as never),
      ),
    ).toThrow(/Stopped by the owner/);
    expect(lead()).toBeUndefined();
    system((w) =>
      dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'claim refused' }),
    );
    expect(dispatch(id)).toMatchObject({ end_outcome: 'interrupted', end_reason: STOPPED });
    expect(status()).toBe('ready');
  });

  it('a late end after supervision ended it keeps the first end', async () => {
    const { id, token } = at('starting');
    await stop(id);
    heartbeat(id, token, 'exited', 'parked');
    s.clock.advance(3 * MINUTE);
    pass();
    try {
      system((w) => dispatchesService.end(w, id, token, { outcome: 'failed', reason: 'late' }));
    } catch {
      // Refused: the dispatch has ended.
    }
    expect(dispatch(id)).toMatchObject({ end_outcome: 'interrupted', end_reason: STOPPED });
  });
});

describe('DKT-687 a requested worker', () => {
  it.each([
    ['queued', 'local'],
    ['before its session opened', 'local'],
    ['before its session opened', 'box'],
  ] as const)(
    'stopped %s on %s ends its child run once, tells the producer once and never restarts',
    async (when, kind) => {
      const world = await open(false, { kind });
      if (when === 'queued')
        world.sql
          .prepare("UPDATE dispatches SET state = 'queued', runner_id = NULL WHERE id = ?")
          .run(world.id);
      const run = world.run;
      expect((await owner(`/api/dispatches/${world.id}/stop`, h!.server)).status).toBe(200);
      expect(runRow(world.sql, run)).toMatchObject({ state: 'interrupted' });
      const ended = () =>
        world.sql
          .prepare(
            "SELECT count(*) FROM events WHERE type = 'run.ended' AND json_extract(data,'$.run_id') = ?",
          )
          .pluck()
          .get(run);
      expect(ended()).toBe(1);
      if (when !== 'queued') {
        // The bind loses the race; its failed end is the stop's.
        await host(
          `/agent/dispatches/${world.id}/end`,
          { outcome: 'failed', reason: 'bind refused' },
          { lease: world.lease },
        );
        await beat(world.id, world.lease, 'exited');
      }
      for (let minute = 0; minute < 45; minute++) {
        h!.server.clock.advance(MINUTE);
        runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
      }
      expect(
        world.sql.prepare('SELECT state, end_outcome FROM dispatches WHERE id = ?').get(world.id),
      ).toMatchObject({
        state: 'ended',
        end_outcome: 'interrupted',
      });
      expect(ended()).toBe(1);
      expect(
        world.sql.prepare("SELECT count(*) FROM dispatches WHERE role = 'verifier'").pluck().get(),
      ).toBe(1);
      expect(
        world.sql
          .prepare('SELECT count(*) FROM runs WHERE parent_run_id = ?')
          .pluck()
          .get(world.parent),
      ).toBe(1);
    },
  );

  it('stopped after its session opened is parked like any other', async () => {
    const world = await open(true);
    expect((await owner(`/api/dispatches/${world.id}/stop`, h!.server)).status).toBe(200);
    expect(runRow(world.sql, world.run)).toMatchObject({ state: 'parked', parked_reason: STOPPED });
    await beat(world.id, world.lease, 'exited');
    for (let minute = 0; minute < 5; minute++) {
      h!.server.clock.advance(MINUTE);
      runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
    }
    expect(runRow(world.sql, world.run)).toMatchObject({ state: 'parked' });
    expect(
      world.sql.prepare('SELECT state FROM dispatches WHERE id = ?').pluck().get(world.id),
    ).not.toBe('lost');
  });

  it('stopped after its session opened, a box that ends its dispatch keeps the child run parked', async () => {
    const world = await open(true, { kind: 'box' });
    await owner(`/api/dispatches/${world.id}/stop`, h!.server);
    await host(
      `/agent/dispatches/${world.id}/end`,
      { outcome: 'failed', reason: 'Box work stopped' },
      { lease: world.lease },
    );
    expect(
      world.sql.prepare('SELECT state,end_outcome FROM dispatches WHERE id = ?').get(world.id),
    ).toMatchObject({ state: 'ended', end_outcome: 'interrupted' });
    expect(runRow(world.sql, world.run)).toMatchObject({ state: 'parked', parked_reason: STOPPED });
  });

  it('stopped while its end waits for the run, the requested run stays parked', async () => {
    const world = await open(true);
    await host(
      `/agent/dispatches/${world.id}/end`,
      { outcome: 'ended', reason: 'Turn over' },
      { lease: world.lease },
    );
    await owner(`/api/dispatches/${world.id}/stop`, h!.server);
    h!.server.clock.advance(MINUTE);
    runDispatcherPass(h!.server.runtime.write, h!.server.runtime.config);
    expect(
      world.sql.prepare('SELECT state FROM dispatches WHERE id = ?').pluck().get(world.id),
    ).toBe('ended');
    expect(runRow(world.sql, world.run)).toMatchObject({ state: 'parked', parked_reason: STOPPED });
  });
});

async function csrf(server: TestServer) {
  const page = await server.request('/api/needs-you', { headers: { origin: ORIGIN } });
  const cookie = page.headers.get('set-cookie') ?? '';
  return { origin: ORIGIN, cookie, 'x-docket-csrf': /docket_csrf=([^;]+)/.exec(cookie)?.[1] ?? '' };
}
