/**
 * DKT-791: the dispatcher offers a ticket only when claim_lead's own workflow gate lets it start.
 * An owner-pinned Ready ticket added mid-flight was offered on every pass and refused at every
 * claim. Docket's timer runs no pass here: `pass` runs one when the test asks.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { dispatchesService } from '../../src/domain/dispatches.js';
import { readWorkers, runDispatcherPass } from '../../src/domain/dispatcher.js';
import { ToolError } from '@docket/shared';
import {
  OWNER_ACTOR,
  SYSTEM_ACTOR,
  type Actor,
  type WriteContext,
} from '../../src/domain/write.js';
import { insertItem, insertProject } from '../helpers.js';
import { createTestServer, ownerReady, type TestServer } from '../integration/harness.js';

const KEY = 'host_test_capability_1234567890123456';
let s: TestServer;
let n = 0;
const sql = () => s.runtime.db.sqlite;
const now = () => s.clock.now().toISOString();
const as = <T>(actor: Actor, fn: (w: WriteContext) => T): T =>
  s.runtime.write.run({ actor, operation: `test.${++n}`, args: {} }, fn).result;
const pass = () => runDispatcherPass(s.runtime.write, s.runtime.config);
const agent = (label: string): Actor => ({
  kind: 'agent',
  client: 'codex',
  label,
  session_id: `mcp-${label}`,
});
const dispatches = (id: string) =>
  sql()
    .prepare('SELECT state, reason, end_outcome FROM dispatches WHERE item_id = ? ORDER BY rowid')
    .all(id) as { state: string; reason: string; end_outcome: string | null }[];
const waiting = (id: string) =>
  readWorkers(s.runtime.db, s.runtime.config, now(), 'RCP').waiting.filter((w) => w.item_id === id);

/** An epic in Build: RCP-2 was claimed first, so a ticket added after it is mid-flight. */
function epicInBuild() {
  insertProject(s.runtime.db, 'RCP');
  sql().prepare("UPDATE projects SET next_seq = 10 WHERE key = 'RCP'").run();
  sql()
    .prepare(
      `UPDATE worker_settings SET started_by = 'docket', role_agents_json = '{"implementer":"codex"}' WHERE project_key = 'RCP'`,
    )
    .run();
  sql()
    .prepare(
      "INSERT INTO worker_machines (id,name,kind,state,slots,sort,config_json) VALUES ('wm_local','This PC','local','ready',4,0,'{}')",
    )
    .run();
  insertItem(s.runtime.db, { id: 'RCP-1', status: 'progress', title: 'Shopping' });
  insertItem(s.runtime.db, { id: 'RCP-2', status: 'ready', title: 'Print a list' });
  sql()
    .prepare("UPDATE items SET type = 'Epic', producer = 'rcp-producer' WHERE id = 'RCP-1'")
    .run();
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-2'").run();
  shape('RCP-2');
  sql()
    .prepare(
      `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,created_at,updated_at)
       VALUES ('run_producer','RCP-1','codex','rcp-producer',1,'open',?,'report',?,?)`,
    )
    .run(now(), now(), now());
  as(agent('rcp-2-implementer'), (w) => s.runtime.services.runs.claim(w, { id: 'RCP-2' }));
  s.clock.advance(60_000);
}

function shape(id: string) {
  as(OWNER_ACTOR, (w) => {
    s.runtime.services.items.update(w, {
      id,
      outcome_md: 'The list prints.',
      acceptance: ['One line per item'],
    } as never);
    s.runtime.services.sharedChanges.declare(w, { id, none: true } as never);
  });
}

/** JRN-8's case: added after the epic started, then moved to Ready by the owner (a pin). */
function pinnedMidflight(): string {
  const id = as(
    OWNER_ACTOR,
    (w) =>
      s.runtime.services.items.create(w, {
        project: 'RCP',
        epic: 'RCP-1',
        type: 'Implementation',
        title: 'Print a total',
        outcome_md: 'The total prints.',
        acceptance: ['One total line'],
        estimate: { build: 1, review: 0.5, land: 0.5 },
      } as never).id,
  );
  as(OWNER_ACTOR, (w) => s.runtime.services.sharedChanges.declare(w, { id, none: true } as never));
  as(OWNER_ACTOR, (w) =>
    s.runtime.services.items.setStatus(w, { id, status: 'planning' } as never),
  );
  ownerReady(s.runtime, id);
  expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(id)).toEqual({
    status: 'ready',
    status_pin: 'ready',
  });
  return id;
}

/** What claim_lead says when a worker claims it. */
function refusal(id: string): ToolError {
  try {
    as(agent(`${id.toLowerCase()}-implementer`), (w) => s.runtime.services.runs.claim(w, { id }));
  } catch (error) {
    if (error instanceof ToolError) return error;
    throw error;
  }
  throw new Error(`${id} was claimed`);
}

beforeEach(() => {
  s = createTestServer({ env: { DOCKET_HOST_RECEIPT_KEY: KEY }, dispatcher: false });
  epicInBuild();
});
afterEach(async () => s.cleanup());

it('DKT-791 regression: an owner-pinned mid-flight Ready ticket is not offered, and says why', () => {
  const id = pinnedMidflight();
  const refused = refusal(id);
  expect(refused.code).toBe('epic_not_ready');
  pass();
  // On main the pass queued a worker that claim_lead then refused.
  expect(dispatches(id)).toEqual([]);
  const next = (refused.details as { next_action: string }).next_action;
  expect(next).toMatch(/Use Clear pin on RCP-\d+/);
  expect(waiting(id).map((w) => w.reason)).toEqual([
    `Can't start yet: added mid-flight, waiting for triage. ${next}`,
  ]);
});

it('DKT-791: the owner Start reads the same gate and refuses with the same words', () => {
  const id = pinnedMidflight();
  expect(() =>
    as(OWNER_ACTOR, (w) => s.runtime.services.workerMachines.start(w, id, true)),
  ).toThrow(waiting(id)[0]!.reason);
  expect(dispatches(id)).toEqual([]);
});

it('DKT-791: a queued worker whose ticket stops being claimable ends as stale and counts nothing', () => {
  insertItem(s.runtime.db, { id: 'RCP-3', status: 'ready', title: 'Print a header' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-3'").run();
  shape('RCP-3');
  pass();
  expect(dispatches('RCP-3').map((d) => d.state)).toEqual(['queued']);
  // The owner pins it while its epic's workflow says it is new: the gate now refuses it.
  sql()
    .prepare(
      `INSERT INTO workflow_event_summary (item_id, last_join_at, last_join_epic_id) VALUES ('RCP-3', ?, 'RCP-1')
       ON CONFLICT(item_id) DO UPDATE SET last_join_at = excluded.last_join_at, last_join_epic_id = excluded.last_join_epic_id`,
    )
    .run(now());
  sql()
    .prepare(
      "UPDATE items SET status_pin = 'ready', status_pin_at = ?, status_pin_by = 'owner' WHERE id = 'RCP-3'",
    )
    .run(now());
  expect(refusal('RCP-3').code).toBe('epic_not_ready');
  pass();
  expect(dispatches('RCP-3')).toEqual([
    { state: 'ended', reason: 'Ticket no longer Ready to start', end_outcome: 'ended' },
  ]);
  // Nothing restarts it, nothing counts as a failed start: it waits with the workflow's reason.
  pass();
  pass();
  expect(dispatches('RCP-3')).toHaveLength(1);
  expect(waiting('RCP-3').map((w) => w.reason)).toEqual([
    expect.stringMatching(/^Can't start yet: added mid-flight, waiting for triage\. Owner: /),
  ]);
  expect(sql().prepare('SELECT count(*) FROM worker_provider_health').pluck().get()).toBe(0);
});

/** A claim that the dispatcher's rules can't foresee: another run took the epic's last slot. */
const RACE =
  'RCP-1 already has 4 active runs (cap 4, from config). Keep this ticket queued; it can start when a run parks or finishes.';

/** The dispatcher queues it, the runner claims the worker, and Docket refuses the agent's claim. */
function refusedStart(id: string) {
  pass();
  const queued = sql()
    .prepare("SELECT id FROM dispatches WHERE item_id = ? AND state = 'queued'")
    .pluck()
    .get(id) as string;
  expect(queued, `the dispatcher queued a worker for ${id}`).toBeDefined();
  as(SYSTEM_ACTOR, (w) => {
    const { lease_token } = dispatchesService.claim(
      w,
      queued,
      'runner',
      `claim-${queued}`,
      KEY,
      s.runtime.secrets.instanceId(),
    ) as { lease_token: string };
    dispatchesService.end(w, queued, lease_token, {
      outcome: 'failed',
      reason: `Docket refused the claim: ${RACE}`,
      observed_at: now(),
    });
  });
}

it('DKT-791: three refused claims quote the refusal and its next step, in Workers and the Problem', async () => {
  insertItem(s.runtime.db, { id: 'RCP-3', status: 'ready', title: 'Print a header' });
  sql().prepare("UPDATE items SET epic_id = 'RCP-1' WHERE id = 'RCP-3'").run();
  shape('RCP-3');
  refusedStart('RCP-3');
  refusedStart('RCP-3');
  refusedStart('RCP-3');
  pass();
  const [line] = waiting('RCP-3');
  expect(line).toMatchObject({
    // The refusal can't say what Docket itself waits for after three tries: the step follows it.
    reason: `Three starts failed: Docket refused the claim: ${RACE} Then claim RCP-3, or move it to Planning and back to Ready so Docket tries again.`,
    failure: `Docket refused the claim: ${RACE}`,
  });
  expect(line!.reason).not.toMatch(/somebody claims it/);
  const body = (await (await s.request('/api/needs-you?scope=RCP')).json()) as Record<
    'problems' | 'agent_problems',
    { kind: string; item_id: string; explanation: { what: string; fix: string } }[] | undefined
  >;
  const [problem] = [...(body.problems ?? []), ...(body.agent_problems ?? [])].filter(
    (p) => p.item_id === 'RCP-3' && p.kind === 'start_stopped',
  );
  expect(problem!.explanation.what).toContain(
    `The last one said: Docket refused the claim: ${RACE}`,
  );
  expect(problem!.explanation.fix).toBe(
    "Do what Docket's refusal says. Then claim RCP-3, or move it to Planning and back to Ready so Docket tries again.",
  );
});

it('DKT-791: a start that failed for another reason keeps the general advice', async () => {
  const { explain } = await import('../../src/domain/problems.js');
  const route = { who: 'owner' as const, who_text: 'You' };
  expect(
    explain.start_stopped({
      item: 'RCP-3',
      what: 'Three starts failed',
      said: 'Agent could not start',
      route,
    }).fix,
  ).toMatch(/^Fix the cause, then claim RCP-3, start a takeover on its branch/);
});
