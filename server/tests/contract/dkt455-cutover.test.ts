import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderResult } from '@docket/shared';
import { dispatchesService } from '../../src/domain/dispatches.js';
import {
  NON_READY_LOSS_WAKE_SQL,
  dispatchState,
  lostDispatches,
  planDispatch,
  readWorkers,
  runDispatcherPass,
} from '../../src/domain/dispatcher.js';
import { cloudMoney } from '../../src/domain/worker-cost.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, type TestServer } from '../integration/harness.js';
import { createRuntime } from '../../src/runtime.js';

let server: TestServer;
const sql = () => server.runtime.db.sqlite;
const now = () => server.clock.now().toISOString();
const pass = () => runDispatcherPass(server.runtime.write, server.runtime.config);
const read = () => ({ db: server.runtime.db, actor: SYSTEM_ACTOR, now: now() });
const rows = () =>
  sql()
    .prepare(
      "SELECT id,state,restarts,reason,run_id FROM dispatches WHERE item_id = 'RCP-2' ORDER BY rowid",
    )
    .all() as {
    id: string;
    state: string;
    restarts: number;
    reason: string;
    run_id: string | null;
  }[];
const branch = 'eps5000/rcp-2-original';
/** A runner's claim carries the host key and, since DKT-750, Docket's instance. */
const HOST = ['host-secret', 'aaaaaaaa'] as const;

beforeEach(() => {
  server = createTestServer();
  insertProject(server.runtime.db, 'RCP');
  insertItem(server.runtime.db, { id: 'RCP-1', status: 'progress' });
  sql().prepare("UPDATE items SET type = 'Epic', producer = 'producer' WHERE id = 'RCP-1'").run();
  insertItem(server.runtime.db, { id: 'RCP-2', status: 'ready' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  sql()
    .prepare(
      'UPDATE worker_settings SET role_agents_json = \'{"implementer":"codex"}\' WHERE project_key = \'RCP\'',
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,state,sort) VALUES ('wm_local','This PC','local','ready',0)",
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,created_at,updated_at) VALUES ('run_epic','RCP-1','codex','producer',1,'open',?,'session',NULL,?,?)",
    )
    .run(now(), now(), now());
});
afterEach(async () => server.cleanup());

function seedLost(restarts = 0) {
  sql()
    .prepare(
      "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,end_reason,created_at,updated_at) VALUES ('run_old','RCP-2','codex','implementer',1,'interrupted',?,'report',?,'released',?,?)",
    )
    .run(
      now(),
      JSON.stringify({ path: 'C:/work/rcp-2', branch, base_ref: 'origin/main' }),
      now(),
      now(),
    );
  sql()
    .prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,restarts,created_at,ended_at) VALUES ('dp_old','RCP','RCP-2','implementer','run_old','wm_local','codex','lost','Lost','docket',?,?,?)",
    )
    .run(restarts, now(), now());
}

const historyCases = [
  {
    name: 'finished then lost keeps the newer branch',
    steps: ['finished:A', 'lost:B'],
    branch: 'B',
    restarts: 1,
    failed: 0,
    wait: null,
  },
  {
    name: 'lost then finished closes the older loss',
    steps: ['lost:A', 'finished:B'],
    branch: null,
    restarts: 0,
    failed: 0,
    wait: null,
  },
  {
    name: 'lost then unbound failed start keeps lineage',
    steps: ['lost:A', 'failed_unbound'],
    branch: 'A',
    restarts: 1,
    failed: 1,
    wait: null,
  },
  {
    name: 'lost then orphaned claimed run keeps lineage',
    steps: ['lost:A', 'failed_orphan'],
    branch: 'A',
    restarts: 1,
    failed: 1,
    wait: null,
  },
  {
    name: 'lost then bound failed start keeps lineage',
    steps: ['lost:A', 'failed_bound:B'],
    branch: 'A',
    restarts: 1,
    failed: 1,
    wait: null,
  },
  {
    name: 'lost then unbound lost start is a failure',
    steps: ['lost:A', 'lost_unbound'],
    branch: 'A',
    restarts: 1,
    failed: 1,
    wait: null,
  },
  {
    name: 'unbound lost start then loss resets failed streak',
    steps: ['lost_unbound', 'lost:A'],
    branch: 'A',
    restarts: 1,
    failed: 0,
    wait: null,
  },
  {
    name: 'lost then stopped start keeps lineage',
    steps: ['lost:A', 'stopped'],
    branch: 'A',
    restarts: 1,
    failed: 0,
    wait: null,
  },
  {
    name: 'lost then stale queue keeps lineage',
    steps: ['lost:A', 'stale'],
    branch: 'A',
    restarts: 1,
    failed: 0,
    wait: null,
  },
  {
    name: 'failed start then stale queue keeps failed count',
    steps: ['failed_unbound', 'stale'],
    branch: null,
    restarts: 0,
    failed: 1,
    wait: null,
  },
  {
    name: 'failed start then stop keeps failed count',
    steps: ['failed_unbound', 'stopped'],
    branch: null,
    restarts: 0,
    failed: 1,
    wait: null,
  },
  {
    name: 'stale queue then failed start counts once',
    steps: ['stale', 'failed_unbound'],
    branch: null,
    restarts: 0,
    failed: 1,
    wait: null,
  },
  {
    name: 'lease expiry then failed takeover keeps branch',
    steps: ['lease:A', 'failed_unbound'],
    branch: 'A',
    restarts: 1,
    failed: 1,
    wait: null,
  },
  {
    name: 'two bound losses reach restart two',
    steps: ['lost:A', 'lease:B:1'],
    branch: 'B',
    restarts: 2,
    failed: 0,
    wait: null,
  },
  {
    name: 'third bound loss waits',
    steps: ['lost:A', 'lease:B:1', 'lost:C:2'],
    branch: 'C',
    restarts: 3,
    failed: 0,
    wait: 'Restarted twice; waits for its producer',
  },
  {
    name: 'three kinds of failed try wait',
    steps: ['failed_unbound', 'failed_orphan', 'lost_unbound'],
    branch: null,
    restarts: 0,
    failed: 3,
    wait: 'Three tries failed; waits for its producer',
  },
  {
    name: 'failed run after real work counts as a try',
    steps: ['failed_worked:A'],
    branch: null,
    restarts: 0,
    failed: 1,
    wait: null,
  },
  {
    name: 'loss then manual lead resets lineage',
    steps: ['lost:A', 'manual'],
    branch: null,
    restarts: 0,
    failed: 0,
    wait: null,
  },
  {
    name: 'manual lead then loss keeps new lineage',
    steps: ['manual', 'lost:B'],
    branch: 'B',
    restarts: 1,
    failed: 0,
    wait: null,
  },
  {
    name: 'loss then Planning and Ready resets lineage',
    steps: ['lost:A', 'planning_ready'],
    branch: null,
    restarts: 0,
    failed: 0,
    wait: null,
  },
  {
    name: 'Planning and Ready then loss keeps new lineage',
    steps: ['planning_ready', 'lost:B'],
    branch: 'B',
    restarts: 1,
    failed: 0,
    wait: null,
  },
  {
    name: 'new failure survives an older finished run',
    steps: ['finished:A', 'failed_unbound'],
    branch: null,
    restarts: 0,
    failed: 1,
    wait: null,
  },
  {
    name: 'new finished run closes older failed starts',
    steps: ['failed_unbound', 'finished:A'],
    branch: null,
    restarts: 0,
    failed: 0,
    wait: null,
  },
  {
    name: 'loss without verified branch waits',
    steps: ['lost_unverified'],
    branch: null,
    restarts: 1,
    failed: 0,
    wait: 'Producer review: lost worker has no verified workspace',
  },
  {
    name: 'loss followed by three failed tries keeps the branch and waits',
    steps: ['lost:A', 'failed_unbound', 'failed_unbound', 'failed_unbound'],
    branch: 'A',
    restarts: 1,
    failed: 3,
    wait: 'Three tries failed; waits for its producer',
  },
  {
    name: 'a new loss resets two failed tries before a later failure',
    steps: ['failed_unbound', 'failed_unbound', 'lost:A', 'failed_unbound'],
    branch: 'A',
    restarts: 1,
    failed: 1,
    wait: null,
  },
  {
    name: 'an intentional stop does not reset failed tries',
    steps: ['failed_unbound', 'stopped', 'failed_unbound', 'failed_unbound'],
    branch: null,
    restarts: 0,
    failed: 3,
    wait: 'Three tries failed; waits for its producer',
  },
  {
    name: 'newer bound loss takes the branch and second restart',
    steps: ['lost:A', 'failed_unbound', 'lost:B:1'],
    branch: 'B',
    restarts: 2,
    failed: 0,
    wait: null,
  },
] as const;

function seedHistoryStep(spec: string, index: number) {
  server.clock.advance(1_000);
  const [kind, marker, count] = spec.split(':');
  const at = now();
  const dispatchId = 'hist_dp_' + index;
  const runId = 'hist_run_' + index;
  if (kind === 'planning_ready') {
    sql().prepare("UPDATE items SET status='planning' WHERE id='RCP-2'").run();
    sql().prepare("UPDATE items SET status='ready' WHERE id='RCP-2'").run();
    sql()
      .prepare(
        "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?,'owner','RCP','RCP-2','item.status_changed','Returned to Ready',?,?)",
      )
      .run(at, JSON.stringify({ status: { old: 'planning', new: 'ready' } }), 'hist_mut_' + index);
    return;
  }
  const hasRun = [
    'manual',
    'finished',
    'lost',
    'lease',
    'failed_bound',
    'failed_orphan',
    'failed_worked',
    'lost_unverified',
  ].includes(kind ?? '');
  if (hasRun) {
    const workspace =
      marker && kind !== 'manual'
        ? JSON.stringify({
            path: 'C:/work/rcp-2',
            branch: 'eps5000/rcp-2-' + marker,
            base_ref: 'origin/main',
          })
        : null;
    const state = kind === 'finished' || kind === 'failed_worked' ? 'finished' : 'interrupted';
    const endReason =
      kind === 'lease' ? 'lease_expired' : kind === 'finished' ? 'finished' : 'released';
    const orchestrator =
      kind === 'failed_orphan' ? JSON.stringify({ dispatch_id: dispatchId }) : null;
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,end_reason,orchestrator,created_at,updated_at) VALUES (?,'RCP-2','codex','worker',1,? ,?,'report',?,?,?,?,?)",
      )
      .run(
        runId,
        state,
        at,
        workspace,
        endReason,
        orchestrator,
        new Date(Date.parse(at) + 1).toISOString(),
        at,
      );
  }
  if (kind === 'manual') return;
  const bound = hasRun && kind !== 'failed_orphan';
  const state =
    kind === 'lost' || kind === 'lost_unbound' || kind === 'lost_unverified' ? 'lost' : 'ended';
  const outcome = kind?.startsWith('failed') || kind === 'lease' ? 'failed' : 'ended';
  const reason = kind === 'stale' ? 'Ticket no longer Ready to start' : 'History ' + kind;
  sql()
    .prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,restarts,end_outcome,created_at,ended_at) VALUES (?,'RCP','RCP-2','implementer',?,'wm_local','codex',?,?,'docket',?,?,?,?)",
    )
    .run(dispatchId, bound ? runId : null, state, reason, Number(count ?? 0), outcome, at, at);
}

describe('DKT-455 cutover', () => {
  it.each(historyCases)('$name', ({ steps, branch: expectedBranch, restarts, failed, wait }) => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    steps.forEach(seedHistoryStep);
    const history = lostDispatches(server.runtime.db).get('RCP-2\0implementer');
    const workspace = history?.lineage?.workspace
      ? (JSON.parse(history.lineage.workspace) as { branch?: string })
      : null;
    expect(workspace?.branch ?? null).toBe(
      expectedBranch ? 'eps5000/rcp-2-' + expectedBranch : null,
    );
    expect(history?.lineage ? history.lineage.restarts + 1 : 0).toBe(restarts);
    expect(history?.failed_starts ?? 0).toBe(failed);
    const plan = planDispatch(dispatchState(server.runtime.db, server.runtime.config, now()));
    expect(plan.waits.find((row) => row.item_id === 'RCP-2')?.reason ?? null).toBe(wait);
    const before = rows().length;
    const result = pass();
    if (wait) {
      expect(result.waits.find((row) => row.item_id === 'RCP-2')?.reason).toBe(wait);
      expect(rows()).toHaveLength(before);
    } else {
      expect(result.starts.map((row) => row.item_id)).toContain('RCP-2');
      expect(rows()).toHaveLength(before + 1);
      const queued = rows().at(-1)!;
      expect(queued.restarts).toBe(restarts);
      expect(queued.reason.includes('eps5000/rcp-2-')).toBe(expectedBranch !== null);
    }
  });

  it('returns the lost branch through a real dispatch claim', () => {
    seedLost();
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    const queued = pass().starts.find((row) => row.item_id === 'RCP-2');
    expect(queued).toBeDefined();
    const claim = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.claim-takeover-branch', args: {} },
      (w) => dispatchesService.claim(w, rows().at(-1)!.id, 'runner', 'branch-claim', ...HOST),
    ).result;
    expect(claim.workspace.branch_hint).toBe(branch);
    expect(claim.dispatch.restarts).toBe(1);
  });

  function pendingLoss() {
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,process_state,state_observed_at,restarts,created_at) VALUES ('dp_pending_loss','RCP','RCP-2','implementer',?,'wm_local','codex','working','Working','docket','exited',?,0,?)",
      )
      .run(null, now(), now());
    server.clock.advance(121_000);
  }

  it.each([
    { name: 'Done', status: 'done', archived: false, docket: true, otherLead: false },
    { name: 'Canceled', status: 'canceled', archived: false, docket: true, otherLead: false },
    { name: 'Planning', status: 'planning', archived: false, docket: true, otherLead: false },
    { name: 'archived', status: 'review', archived: true, docket: true, otherLead: false },
    {
      name: 'a newer manual lead',
      status: 'review',
      archived: false,
      docket: true,
      otherLead: true,
    },
    {
      name: 'an open other lead',
      status: 'progress',
      archived: false,
      docket: true,
      otherLead: true,
    },
    { name: 'an Orca project', status: 'review', archived: false, docket: false, otherLead: false },
  ])('does not flag a loss for $name', ({ status, archived, docket, otherLead }) => {
    if (docket)
      sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    pendingLoss();
    sql()
      .prepare("UPDATE items SET status=?,archived_at=? WHERE id='RCP-2'")
      .run(status, archived ? now() : null);
    if (otherLead) {
      sql()
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_other_lead','RCP-2','codex','manual',1,'open',?,'report',?,?)",
        )
        .run(now(), now(), now());
    }
    pass();
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type='run.wait_flagged' AND item_id='RCP-2'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });

  it.each(['lease', 'report'] as const)('flags a %s loss with an open PR once', (path) => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    sql().prepare("UPDATE items SET status='review' WHERE id='RCP-2'").run();
    seedLost();
    if (path === 'lease') {
      sql().prepare("UPDATE runs SET end_reason='lease_expired' WHERE id='run_old'").run();
      sql().prepare("UPDATE dispatches SET state='ended' WHERE id='dp_old'").run();
    }
    const flags = () =>
      sql()
        .prepare("SELECT summary FROM events WHERE item_id='RCP-2' AND type='run.wait_flagged'")
        .all() as { summary: string }[];
    pass();
    expect(flags()).toHaveLength(1);
    expect(flags()[0]?.summary).toContain(branch);
    pass();
    expect(flags()).toHaveLength(1);
  });

  it('keeps the loss wake unique across a server restart', async () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    sql().prepare("UPDATE items SET status='review' WHERE id='RCP-2'").run();
    seedLost();
    pass();
    const restarted = createRuntime({
      dataDir: server.dataDir,
      clock: server.clock.now,
      env: { DOCKET_DRIFT_CHECK_INTERVAL: 'off' },
      log: () => {},
    });
    try {
      runDispatcherPass(restarted.write, restarted.config);
      expect(
        sql()
          .prepare(
            "SELECT count(*) AS n FROM events WHERE type='run.wait_flagged' AND item_id='RCP-2'",
          )
          .get(),
      ).toEqual({ n: 1 });
    } finally {
      await restarted.close();
    }
  });

  it('uses indexed dispatch, run and event lookups for the wake selection', () => {
    const details = (
      sql().prepare(`EXPLAIN QUERY PLAN ${NON_READY_LOSS_WAKE_SQL}`).all() as { detail: string }[]
    ).map((step) => step.detail);
    expect(
      details.some((step) =>
        /SEARCH d USING (?:COVERING )?INDEX dispatches_project_state/.test(step),
      ),
    ).toBe(true);
    expect(
      details.some((step) => /SEARCH other USING (?:COVERING )?INDEX runs_item/.test(step)),
    ).toBe(true);
    expect(
      details.some((step) => /SEARCH e USING (?:COVERING )?INDEX events_item_type_seq/.test(step)),
    ).toBe(true);
    expect(details.filter((step) => /\bSCAN (?:events|e)\b/.test(step))).toEqual([]);
  });

  it('flags a bound loss once when the ticket remains outside Ready', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    sql().prepare("UPDATE items SET status='review' WHERE id='RCP-2'").run();
    const lastSignal = new Date(Date.parse(now()) - 1_000).toISOString();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,created_at,updated_at) VALUES ('run_review_loss','RCP-2','codex','worker',1,'open',?,'report',?,?,?)",
      )
      .run(
        lastSignal,
        JSON.stringify({ path: 'C:/work/rcp-2', branch, base_ref: 'origin/main' }),
        now(),
        now(),
      );
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,process_state,state_observed_at,restarts,created_at) VALUES ('dp_review_loss','RCP','RCP-2','implementer','run_review_loss','wm_local','codex','working','Working','docket','exited',?,0,?)",
      )
      .run(now(), now());
    server.clock.advance(121_000);
    pass();
    expect(sql().prepare("SELECT state FROM dispatches WHERE id='dp_review_loss'").get()).toEqual({
      state: 'lost',
    });
    const flags = () =>
      sql()
        .prepare("SELECT summary FROM events WHERE item_id='RCP-2' AND type='run.wait_flagged'")
        .all() as { summary: string }[];
    expect(flags()).toHaveLength(1);
    expect(flags()[0]?.summary).toContain(branch);
    expect(flags()[0]?.summary).toMatch(/claim|takeover/);
    pass();
    expect(flags()).toHaveLength(1);
  });

  it('excludes queued Orca-project boxes from the weekly cloud cap', () => {
    insertProject(server.runtime.db, 'OTH');
    insertItem(server.runtime.db, { id: 'OTH-1', status: 'ready' });
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    sql()
      .prepare(
        "INSERT INTO worker_machines (id,name,kind,config_json,hourly_price_usd,weekly_cap_usd,state,sort) VALUES ('wm_box','Box','box','{\"provider\":\"namespace\"}',1,1,'ready',1)",
      )
      .run();
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,restarts,created_at) VALUES ('dp_orca_box','OTH','OTH-1','implementer','wm_box','codex','queued','Old Orca queue','docket',0,?)",
      )
      .run(now());
    server.clock.advance(1000);
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,restarts,created_at) VALUES ('dp_docket_box','RCP','RCP-2','implementer','wm_box','codex','queued','New Docket queue','docket',0,?)",
      )
      .run(now());
    const money = cloudMoney(server.runtime.db, now());
    expect(money.queued).toEqual(['dp_docket_box']);
    expect(money.denied).toEqual([]);
    expect(money.providers.find((row) => row.provider === 'namespace')?.spent).toBe(1);
  });
  function endBeforeRun(id: string, outcome: 'failed' | 'ended') {
    const claim = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.claim-before-run', args: { id } },
      (w) => dispatchesService.claim(w, id, 'runner', `start-${id}`, ...HOST),
    ).result;
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.end-before-run', args: { id, outcome } },
      (w) =>
        dispatchesService.end(w, id, claim.lease_token, {
          outcome,
          reason: 'Start did not bind a run',
        }),
    );
  }

  it.each([false, true])('limits three consecutive failed %s starts without a run', (takeover) => {
    if (takeover) seedLost();
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    for (let attempt = 1; attempt <= 3; attempt++) {
      pass();
      const current = rows().at(-1)!;
      expect(current.state).toBe('queued');
      expect(current.restarts).toBe(takeover ? 1 : 0);
      if (takeover) expect(current.reason).toContain(branch);
      endBeforeRun(current.id, 'failed');
    }
    const countBefore = rows().length;
    const stopped = pass();
    expect(rows()).toHaveLength(countBefore);
    expect(stopped.waits).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: 'Three tries failed; waits for its producer',
      }),
    );
    pass();
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type='worker.updated' AND summary='Three tries failed; waits for its producer'",
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type='run.wait_flagged' AND item_id='RCP-2'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it.each(['failed', 'ended'] as const)(
    'keeps lease-expired branch after a pre-claim %s end',
    (outcome) => {
      seedLost();
      sql().prepare("UPDATE runs SET end_reason='lease_expired' WHERE id='run_old'").run();
      sql().prepare("UPDATE dispatches SET state='ended' WHERE id='dp_old'").run();
      sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
      pass();
      const first = rows().at(-1)!;
      expect(first.restarts).toBe(1);
      endBeforeRun(first.id, outcome);
      pass();
      const retry = rows().at(-1)!;
      expect(retry.id).not.toBe(first.id);
      expect(retry.restarts).toBe(1);
      expect(retry.reason).toContain(branch);
    },
  );

  it('admits a reviewer beside an implementer lead and an implementer beside a child run', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_impl','RCP-2','codex',1,'open',?,'report',?,?)",
      )
      .run(now(), now(), now());
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_review','RCP','RCP-2','reviewer','wm_local','codex','queued','Review','docket',?)",
      )
      .run(now());
    expect(dispatchesService.wait(read()).dispatch?.id).toBe('dp_review');
    expect(
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.claim-reviewer', args: {} },
        (w) => dispatchesService.claim(w, 'dp_review', 'runner', 'review-wait', ...HOST),
      ).result.dispatch.state,
    ).toBe('starting');
    sql().prepare("UPDATE runs SET is_lead=0 WHERE id='run_impl'").run();
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES ('dp_impl','RCP','RCP-2','implementer','wm_local','codex','queued','Build','docket',?)",
      )
      .run(now());
    expect(dispatchesService.wait(read()).dispatch?.id).toBe('dp_impl');
    expect(
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.claim-beside-child', args: {} },
        (w) => dispatchesService.claim(w, 'dp_impl', 'runner', 'impl-wait', ...HOST),
      ).result.dispatch.state,
    ).toBe('starting');
  });

  it('allows an Orca claim while a Docket dispatch remains queued', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    pass();
    const queued = rows().at(-1)!;
    sql().prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key='RCP'").run();
    const claim = server.runtime.write.run(
      {
        actor: { kind: 'agent', client: 'codex', label: 'orca-worker' },
        operation: 'test.orca-claim',
        args: {},
      },
      (w) => server.runtime.services.runs.claim(w, { id: 'RCP-2', agent_label: 'orca-worker' }),
    ).result;
    expect(claim.run_id).toMatch(/^run_/);
    expect(sql().prepare('SELECT state FROM dispatches WHERE id=?').get(queued.id)).toEqual({
      state: 'queued',
    });
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    expect(dispatchesService.wait(read()).dispatch).toBeNull();
    expect(() =>
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.claim-over-orca-run', args: {} },
        (w) => dispatchesService.claim(w, queued.id, 'runner', 'stale-wait', ...HOST),
      ),
    ).toThrow('open run');
    sql().prepare("UPDATE runs SET state='finished' WHERE id=?").run(claim.run_id);
    expect(dispatchesService.wait(read()).dispatch).toBeNull();
    expect(() =>
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.claim-no-longer-ready', args: {} },
        (w) => dispatchesService.claim(w, queued.id, 'runner', 'stale-ready', ...HOST),
      ),
    ).toThrow('ready');
    pass();
    expect(sql().prepare('SELECT state FROM dispatches WHERE id=?').get(queued.id)).toEqual({
      state: 'ended',
    });
  });

  it.each([false, true])(
    'withholds a queued %s takeover after switch-back, but leaves its ticket claimable',
    (takeover) => {
      if (takeover) seedLost();
      sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
      pass();
      const queued = rows().at(-1)!;
      expect(queued.state).toBe('queued');
      const staleWait = dispatchesService.wait(read()).dispatch;
      expect(staleWait?.id).toBe(queued.id);
      sql().prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key='RCP'").run();
      expect(dispatchesService.wait(read()).dispatch).toBeNull();
      expect(() =>
        server.runtime.write.run(
          { actor: SYSTEM_ACTOR, operation: 'test.stale-claim', args: {} },
          (w) => dispatchesService.claim(w, queued.id, 'runner', 'stale-wait', ...HOST),
        ),
      ).toThrow('Orca starts workers for this project');
      expect(sql().prepare('SELECT state FROM dispatches WHERE id=?').get(queued.id)).toEqual({
        state: 'queued',
      });
      expect(
        readWorkers(server.runtime.db, server.runtime.config, now(), 'RCP').waiting,
      ).toContainEqual(
        expect.objectContaining({
          item_id: 'RCP-2',
          reason: 'Orca starts workers for this project',
        }),
      );
      expect(
        server.runtime.services.search
          .searchItems(read(), {
            project: 'RCP',
            filter: 'ready_to_start',
            include_archived: false,
            limit: 50,
          })
          .items.map((item) => item.id),
      ).toContain('RCP-2');
      expect(pass().starts).toEqual([]);
      sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
      expect(dispatchesService.wait(read()).dispatch?.id).toBe(queued.id);
      expect(
        server.runtime.write.run(
          { actor: SYSTEM_ACTOR, operation: 'test.reenabled-claim', args: {} },
          (w) => dispatchesService.claim(w, queued.id, 'runner', 'new-wait', ...HOST),
        ).result.dispatch.state,
      ).toBe('starting');
    },
  );

  it('lets a previously started or parked Docket worker continue after switch-back', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    pass();
    const id = rows().at(-1)!.id;
    const claim = server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.claim-before-switch', args: {} },
      (w) => dispatchesService.claim(w, id, 'runner', 'first', ...HOST),
    ).result;
    const token = claim.lease_token;
    sql().prepare("UPDATE worker_settings SET started_by='orca' WHERE project_key='RCP'").run();
    expect(
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.replay-after-switch', args: {} },
        (w) => dispatchesService.claim(w, id, 'runner', 'first', ...HOST),
      ).result.dispatch.state,
    ).toBe('starting');
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.work-after-switch', args: {} },
      (w) => dispatchesService.state(w, id, token, 'working'),
    );
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.park-after-switch', args: {} },
      (w) => dispatchesService.state(w, id, token, 'parked'),
    );
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.wake-after-switch', args: {} },
      (w) => dispatchesService.state(w, id, token, 'starting'),
    );
    expect(sql().prepare('SELECT state FROM dispatches WHERE id=?').get(id)).toEqual({
      state: 'starting',
    });
  });
  it('preserves an open Orca run and dispatches only unclaimed Ready work; switching back stops new starts', () => {
    insertItem(server.runtime.db, { id: 'RCP-3', status: 'ready' });
    sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-3'").run();
    sql()
      .prepare(
        "INSERT INTO documents (id,project_key,item_id,name,kind,created_at,updated_at) VALUES ('doc_orca_brief','RCP','RCP-2','brief-run_orca.md','brief',?,?)",
      )
      .run(now(), now());
    sql()
      .prepare(
        "INSERT INTO document_versions (id,document_id,version_no,mime,size,sha256,path,created_by,created_at,updated_at) VALUES ('dv_orca_brief','doc_orca_brief',1,'text/markdown',13,?,'RCP/orca-brief.md','orca',?,?)",
      )
      .run('a'.repeat(64), now(), now());
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,lease_expires_at,brief_document_version_id,workspace,created_at,updated_at) VALUES ('run_orca','RCP-2','codex','orca-worker',1,'open',?,'report',?,'dv_orca_brief','{\"path\":\"C:/work/orca\"}',?,?)",
      )
      .run(now(), new Date(Date.parse(now()) + 3_600_000).toISOString(), now(), now());
    sql()
      .prepare(
        "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,mutation_id) VALUES (?,'agent','RCP','RCP-2','run.activity','Orca worker is active','mut_orca')",
      )
      .run(now());
    const before = sql().prepare("SELECT * FROM runs WHERE id = 'run_orca'").get();
    const brief = sql().prepare("SELECT * FROM document_versions WHERE id = 'dv_orca_brief'").get();
    const event = sql().prepare("SELECT * FROM events WHERE item_id = 'RCP-2'").get();
    expect(pass().starts).toEqual([]);
    sql()
      .prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'")
      .run();
    expect(pass().starts.map((row) => row.item_id)).toEqual(['RCP-3']);
    expect(sql().prepare("SELECT * FROM runs WHERE id = 'run_orca'").get()).toEqual(before);
    expect(
      sql().prepare("SELECT * FROM document_versions WHERE id = 'dv_orca_brief'").get(),
    ).toEqual(brief);
    expect(sql().prepare("SELECT * FROM events WHERE item_id = 'RCP-2'").get()).toEqual(event);
    const docketDispatch = sql()
      .prepare("SELECT id FROM dispatches WHERE item_id = 'RCP-3'")
      .get() as { id: string };
    const token = 'a'.repeat(64);
    sql().prepare("UPDATE items SET status='progress' WHERE id='RCP-3'").run();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_docket','RCP-3','codex','worker',1,'open',?,'report',?,?)",
      )
      .run(now(), now(), now());
    sql()
      .prepare(
        "UPDATE dispatches SET state='working',run_id='run_docket',runner_id='runner',lease_token_hash=?,lease_until=? WHERE id=?",
      )
      .run(
        createHash('sha256').update(token).digest('hex'),
        new Date(Date.parse(now()) + 600_000).toISOString(),
        docketDispatch.id,
      );
    sql().prepare("UPDATE worker_settings SET started_by = 'orca' WHERE project_key = 'RCP'").run();
    insertItem(server.runtime.db, { id: 'RCP-4', status: 'ready' });
    sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-4'").run();
    expect(pass().starts).toEqual([]);
    expect(rows()).toEqual([]);
    sql().prepare("UPDATE runs SET state='finished' WHERE id='run_docket'").run();
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.finish-docket-worker', args: {} },
      (w) =>
        dispatchesService.end(w, docketDispatch.id, token, {
          outcome: 'ended',
          reason: 'Run finished',
        }),
    );
    expect(sql().prepare("SELECT state FROM dispatches WHERE item_id = 'RCP-3'").get()).toEqual({
      state: 'ended',
    });
  });

  it('keeps the same branch and restart count after a takeover ends before run binding', () => {
    seedLost(0);
    sql()
      .prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'")
      .run();
    pass();
    const first = rows().at(-1)!;
    expect(first.restarts).toBe(1);
    const token = 'a'.repeat(64);
    sql()
      .prepare(
        "UPDATE dispatches SET state='starting', runner_id='runner', lease_token_hash=?, lease_until=? WHERE id=?",
      )
      .run(
        createHash('sha256').update(token).digest('hex'),
        new Date(Date.parse(now()) + 600_000).toISOString(),
        first.id,
      );
    server.runtime.write.run(
      { actor: SYSTEM_ACTOR, operation: 'test.failed-start', args: {} },
      (w) =>
        dispatchesService.end(w, first.id, token, {
          outcome: 'failed',
          reason: 'Start failed before claim',
        }),
    );
    pass();
    const retry = rows().at(-1)!;
    expect(retry.id).not.toBe(first.id);
    expect(retry.restarts).toBe(1);
    expect(retry.reason).toContain(branch);
  });

  it('keeps the branch and reaches the two-restart limit after a lease-expired takeover run', () => {
    seedLost(0);
    sql()
      .prepare("UPDATE worker_settings SET started_by = 'docket' WHERE project_key = 'RCP'")
      .run();
    pass();
    const first = rows().at(-1)!;
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,end_reason,created_at,updated_at) VALUES ('run_takeover','RCP-2','codex','implementer',1,'interrupted',?,'report',?,'lease_expired',?,?)",
      )
      .run(
        now(),
        JSON.stringify({ path: 'C:/work/rcp-2', branch, base_ref: 'origin/main' }),
        now(),
        now(),
      );
    sql()
      .prepare(
        "UPDATE dispatches SET state='ended',run_id='run_takeover',end_outcome='failed',ended_at=? WHERE id=?",
      )
      .run(now(), first.id);
    pass();
    const second = rows().at(-1)!;
    expect(second.restarts).toBe(2);
    expect(second.reason).toContain(branch);
    sql()
      .prepare("UPDATE dispatches SET state='lost',run_id='run_takeover',ended_at=? WHERE id=?")
      .run(now(), second.id);
    expect(pass().waits).toContainEqual(
      expect.objectContaining({
        item_id: 'RCP-2',
        reason: 'Restarted twice; waits for its producer',
      }),
    );
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type='run.wait_flagged' AND item_id='RCP-2'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('does not let queued Orca work consume another project slot', () => {
    insertProject(server.runtime.db, 'OTH');
    insertItem(server.runtime.db, { id: 'OTH-1', status: 'progress' });
    sql().prepare("UPDATE items SET type='Epic',producer='producer' WHERE id='OTH-1'").run();
    insertItem(server.runtime.db, { id: 'OTH-2', status: 'ready' });
    sql().prepare("UPDATE items SET epic_id='OTH-1' WHERE id='OTH-2'").run();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at) VALUES ('run_oth_epic','OTH-1','codex','producer',1,'open',?,'session',?,?)",
      )
      .run(now(), now(), now());
    sql()
      .prepare(
        "UPDATE worker_settings SET started_by='docket',role_agents_json='{\"implementer\":\"codex\"}' WHERE project_key='OTH'",
      )
      .run();
    for (let i = 3; i < 13; i++) {
      const id = `RCP-${i}`;
      insertItem(server.runtime.db, { id, status: 'ready' });
      sql().prepare('UPDATE items SET epic_id=? WHERE id=?').run('RCP-1', id);
      sql()
        .prepare(
          "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,created_at) VALUES (?,'RCP',?,'implementer','wm_local','codex','queued','Old queue','docket',?)",
        )
        .run(`dp_${i}`, id, now());
    }
    expect(pass().starts.map((row) => row.item_id)).toContain('OTH-2');
  });

  it('counts a bound failed start and keeps its earlier lost branch', () => {
    seedLost();
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,workspace,end_reason,created_at,updated_at) VALUES ('run_failed','RCP-2','codex','implementer',1,'interrupted',?,'report',?,'released',?,?)",
      )
      .run(
        now(),
        JSON.stringify({ path: 'C:/work/rcp-2', branch, base_ref: 'origin/main' }),
        now(),
        now(),
      );
    sql()
      .prepare(
        "INSERT INTO dispatches (id,project_key,item_id,role,run_id,machine_id,agent,state,reason,requested_by,restarts,end_outcome,created_at,ended_at) VALUES ('dp_failed','RCP','RCP-2','implementer','run_failed','wm_local','codex','ended','Agent died during start','docket',1,'failed',?,?)",
      )
      .run(now(), now());
    pass();
    expect(rows().at(-1)).toMatchObject({ restarts: 1 });
    expect(rows().at(-1)?.reason).toContain(branch);
  });

  it('stops after three bound failed starts and flags only the final wait', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    for (let i = 0; i < 3; i++) {
      pass();
      const id = rows().at(-1)!.id;
      const runId = `run_failed_${i}`;
      sql()
        .prepare(
          "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,end_reason,created_at,updated_at) VALUES (?,'RCP-2','codex','worker',1,'interrupted',?,'report','released',?,?)",
        )
        .run(runId, now(), now(), now());
      sql()
        .prepare(
          "UPDATE dispatches SET state='ended',run_id=?,end_outcome='failed',ended_at=? WHERE id=?",
        )
        .run(runId, now(), id);
      if (i < 2)
        expect(
          sql()
            .prepare(
              "SELECT count(*) AS n FROM events WHERE type='run.wait_flagged' AND item_id='RCP-2'",
            )
            .get(),
        ).toEqual({ n: 0 });
    }
    expect(pass().waits.map((row) => row.reason)).toContain(
      'Three tries failed; waits for its producer',
    );
    pass();
    expect(
      sql()
        .prepare(
          "SELECT count(*) AS n FROM events WHERE type='run.wait_flagged' AND item_id='RCP-2'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it('refuses a queued claim after a new blocker while the item stays Ready', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    pass();
    const id = rows().at(-1)!.id;
    insertItem(server.runtime.db, { id: 'RCP-3', status: 'ready' });
    sql().prepare("UPDATE items SET epic_id='RCP-1' WHERE id='RCP-3'").run();
    sql()
      .prepare(
        "INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at) VALUES ('lnk_new','RCP-3','RCP-2','blocks','producer',?,?)",
      )
      .run(now(), now());
    expect(dispatchesService.wait(read()).dispatch).toBeNull();
    expect(() =>
      server.runtime.write.run(
        { actor: SYSTEM_ACTOR, operation: 'test.blocked-claim', args: {} },
        (w) => dispatchesService.claim(w, id, 'runner', 'blocked', ...HOST),
      ),
    ).toThrow('ready');
    pass();
    expect(sql().prepare('SELECT state FROM dispatches WHERE id=?').get(id)).toEqual({
      state: 'ended',
    });
  });

  it('keeps a prior loss behind a queued takeover that became unstartable', () => {
    seedLost();
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    pass();
    sql().prepare("UPDATE items SET status='progress' WHERE id='RCP-2'").run();
    pass();
    expect(rows().at(-1)?.state).toBe('ended');
    sql().prepare("UPDATE items SET status='ready' WHERE id='RCP-2'").run();
    pass();
    expect(rows().at(-1)).toMatchObject({ restarts: 1 });
    expect(rows().at(-1)?.reason).toContain(branch);
  });

  it('resets old loss after a newer manual lead run', () => {
    seedLost();
    server.clock.advance(1000);
    sql()
      .prepare(
        "INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,end_reason,created_at,updated_at) VALUES ('run_manual','RCP-2','codex','manual',1,'interrupted',?,'report','released',?,?)",
      )
      .run(now(), now(), now());
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    pass();
    expect(rows().at(-1)).toMatchObject({ restarts: 0 });
    expect(rows().at(-1)?.reason).not.toContain(branch);
  });

  it('resets failed-start wait after Planning and return to Ready', () => {
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    for (let i = 0; i < 3; i++) {
      pass();
      endBeforeRun(rows().at(-1)!.id, 'failed');
    }
    expect(pass().waits.map((row) => row.reason)).toContain(
      'Three tries failed; waits for its producer',
    );
    server.clock.advance(1000);
    sql().prepare("UPDATE items SET status='planning',updated_at=? WHERE id='RCP-2'").run(now());
    pass();
    server.clock.advance(1000);
    sql().prepare("UPDATE items SET status='ready',updated_at=? WHERE id='RCP-2'").run(now());
    sql()
      .prepare(
        "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?,'owner','RCP','RCP-2','item.status_changed','Returned to Ready',?,?)",
      )
      .run(
        now(),
        JSON.stringify({ status: { old: 'planning', new: 'ready' } }),
        'mut_return_ready',
      );
    expect(pass().starts.map((row) => row.item_id)).toContain('RCP-2');
    expect(rows().at(-1)).toMatchObject({ restarts: 0 });
  });

  it('bounds retry-history query count with thousands of ended dispatches off Ready tickets', () => {
    insertItem(server.runtime.db, { id: 'RCP-3', status: 'done' });
    const insert = sql().prepare(
      "INSERT INTO dispatches (id,project_key,item_id,role,machine_id,agent,state,reason,requested_by,restarts,created_at,ended_at) VALUES (?,'RCP','RCP-3','implementer','wm_local','codex','ended','Historical','docket',0,?,?)",
    );
    const before = vi.spyOn(sql(), 'prepare');
    dispatchState(server.runtime.db, server.runtime.config, now());
    const baseline = before.mock.calls.length;
    before.mockRestore();
    sql().transaction(() => {
      for (let i = 0; i < 5000; i++) insert.run(`dp_history_${i}`, now(), now());
    })();
    const after = vi.spyOn(sql(), 'prepare');
    try {
      dispatchState(server.runtime.db, server.runtime.config, now());
      expect(after.mock.calls.length).toBeLessThanOrEqual(baseline + 2);
    } finally {
      after.mockRestore();
    }
  });

  it('shows one starter line in the digest only for Docket-started projects', () => {
    const digest = () => server.runtime.services.digest.get(read(), { project: 'RCP' });
    expect(renderResult('get_digest', digest())).not.toContain(
      "Docket starts this project's workers",
    );
    sql().prepare("UPDATE worker_settings SET started_by='docket' WHERE project_key='RCP'").run();
    expect(
      renderResult('get_digest', digest()).split("Docket starts this project's workers"),
    ).toHaveLength(2);
  });

  it('settles a dispatch whose run parks after its end without releasing the lead', () => {
    seedLost();
    const token = 'a'.repeat(64);
    sql().prepare("UPDATE runs SET state='parked',is_lead=1 WHERE id='run_old'").run();
    sql()
      .prepare(
        "UPDATE dispatches SET state='ending',end_outcome='ended',run_id='run_old',process_state='exited',state_observed_at=?,lease_token_hash=?,lease_until=? WHERE id='dp_old'",
      )
      .run(
        now(),
        createHash('sha256').update(token).digest('hex'),
        new Date(Date.parse(now()) + 600_000).toISOString(),
      );
    server.clock.advance(121_000);
    pass();
    expect(rows()[0]?.state).toBe('ended');
    expect(sql().prepare("SELECT state,is_lead FROM runs WHERE id='run_old'").get()).toEqual({
      state: 'parked',
      is_lead: 1,
    });
  });
});
