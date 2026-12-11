import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { FACT_NAMES, type FactName } from '@docket/shared';
import { evaluateFacts } from '../../src/domain/workflow/engine.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import * as workflowEngine from '../../src/domain/workflow/engine.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { seedFreshGithubSource } from './fresh-github-source.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;
const reportCode = (ticket: string) => {
  const at = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      "INSERT INTO commits (id,item_id,sha,pushed,reported_by,reported_at,created_at,updated_at) VALUES (?,?,?,1,'agent',?,?,?)",
    )
    .run(`commit_${ticket}`, ticket, 'a'.repeat(40), at, at, at);
};

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (method: string, path: string, body?: unknown) => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

async function readyBuild() {
  seedFreshGithubSource(h.server.runtime.db, h.server.runtime.clock().toISOString());
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Build transition epic',
        status: 'planning',
        outcome_md: 'Deliver two tickets.',
        acceptance: ['Both tickets are delivered.'],
      }),
    ).structured.item as { id: string }
  ).id;
  expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
  sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Build transition ticket',
        status: 'planning',
        epic,
        outcome_md: 'Ship the build behavior.',
        acceptance: ['Claim is recorded.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
  return { epic, ticket };
}

describe('DKT-266 Build writer', () => {
  it('routes a Progress ticket computing Ready through Build-only engine writes', async () => {
    const { ticket } = await readyBuild();
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(ticket);
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
    });
    const original = workflowEngine.evaluate;
    // Simulate a later definition/fact result. Today's working fact follows
    // stored Progress, so a synthetic Ready isolates the engine writer group.
    vi.spyOn(workflowEngine, 'evaluate').mockImplementation((db, id, now, opts) => {
      const state = original(db, id, now, opts);
      return id === ticket
        ? { ...state, status: 'ready', flags: { ...state.flags, disagrees: true } }
        : state;
    });
    const moved = h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test.reconcile', args: {} },
      (w) =>
        applyTransitions(
          w,
          [ticket],
          { reconcile_reason: 'periodic' },
          w.now,
          h.server.runtime.config,
        ),
    ).result.moved;
    expect(moved).toEqual([{ id: ticket, from: 'progress', to: 'ready' }]);
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
    });
  });
  it('keeps an epic in Build when its producer releases the epic claim', async () => {
    const { epic, ticket } = await readyBuild();
    const producerRun = (
      sql()
        .prepare(
          "SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open', 'needs_input', 'parked')",
        )
        .get(epic) as { id: string }
    ).id;
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
      status: 'progress',
    });
    expectOk(
      await h.call('release_lead', { id: epic, run_id: producerRun, reason: 'Producer handoff.' }),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
      status: 'progress',
    });
  });
  it('keeps failed standalone work in progress for owner recovery, and releases a lead to Ready', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const makeReady = async (title: string) => {
      const item = expectOk(
        await h.call('create_item', {
          project: 'DOC',
          type: 'Task',
          title,
          status: 'planning',
          outcome_md: 'Search the index.',
          acceptance: ['Results are complete.'],
        }),
      );
      return item;
    };
    const failed = await makeReady('Failed index search');
    const failedId = (failed.structured.item as { id: string }).id;
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(failedId);
    const failedRun = expectOk(await h.call('claim_lead', { id: failedId })).structured.run_id;
    expectOk(
      await h.call('finish_run', {
        run_id: failedRun,
        result: 'failed',
        summary: 'Index test failed.',
        error: 'Expected three results.',
      }),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(failedId)).toMatchObject({
      status: 'progress',
    });

    const released = await makeReady('Released index search');
    const releasedId = (released.structured.item as { id: string }).id;
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(releasedId);
    const releasedRun = expectOk(await h.call('claim_lead', { id: releasedId })).structured.run_id;
    expectOk(
      await h.call('release_lead', { id: releasedId, run_id: releasedRun, reason: 'Hand back.' }),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(releasedId)).toMatchObject({
      status: 'ready',
    });
  });
  it('keeps a Ready claim without an engine transition when the flag is empty', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const { epic, ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'legacy-builder' }, h.b));
    const events = sql()
      .prepare(
        "SELECT data FROM events WHERE type = 'item.status_changed' AND item_id IN (?, ?) ORDER BY seq",
      )
      .all(epic, ticket) as { data: string }[];
    expect(events).toHaveLength(0);
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toMatchObject({
      status: 'ready',
    });
  });

  it('uses one engine transition for the first ticket claim and its epic', async () => {
    const { epic, ticket } = await readyBuild();
    const claim = expectOk(
      await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b),
    ).structured;
    expect(claim.run_id).toEqual(expect.any(String));
    const rows = sql()
      .prepare('SELECT id, status FROM items WHERE id IN (?, ?) ORDER BY id')
      .all(epic, ticket) as { id: string; status: string }[];
    expect(rows).toEqual([epic, ticket].sort().map((id) => ({ id, status: 'progress' })));
    const events = sql()
      .prepare(
        "SELECT item_id, data FROM events WHERE type = 'item.status_changed' AND item_id IN (?, ?) ORDER BY seq",
      )
      .all(epic, ticket) as { item_id: string; data: string }[];
    expect(events.map((e) => e.item_id)).toEqual([epic, ticket]);
    expect(events.map((e) => JSON.parse(e.data).engine)).toEqual([true, true]);
  });

  it('refuses an agent status move that belongs to the Build group', async () => {
    const { ticket } = await readyBuild();
    const result = await h.call('set_status', { id: ticket, status: 'progress' }, h.b);
    expect(result.structuredContent).toMatchObject({ code: 'engine_owned' });
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    const done = await h.call('set_status', { id: ticket, status: 'done' }, h.b);
    expect(done.structuredContent).toMatchObject({ code: 'engine_owned' });
  });

  it('requires evidenced checks and decided human review before the delivered step', async () => {
    const facts = Object.fromEntries(FACT_NAMES.map((name) => [name, false])) as Record<
      FactName,
      boolean
    >;
    facts.epic_build_open = true;
    facts.lead_active = true;
    facts.reached_review_env = true;
    // These are the two approved T1 contract amendments. The old definition
    // incorrectly selects delivered with either one missing.
    const guarded = facts as Record<string, boolean>;
    guarded.agent_checks_evidenced = false;
    guarded.no_undecided_human_review = true;
    expect(
      evaluateFacts('RCP-31', 'Implementation', 'progress', facts, { epic: true }).status,
    ).toBe('progress');
    guarded.agent_checks_evidenced = true;
    guarded.no_undecided_human_review = false;
    expect(
      evaluateFacts('RCP-31', 'Implementation', 'progress', facts, { epic: true }).status,
    ).toBe('progress');
    guarded.no_undecided_human_review = true;
    expect(
      evaluateFacts('RCP-31', 'Implementation', 'progress', facts, { epic: true }).status,
    ).toBe('done');
  });

  it('computes evidenced agent checks and no undecided human review from item rows', async () => {
    const { ticket } = await readyBuild();
    const check = (
      expectOk(await h.call('set_checks', { id: ticket, checks: [{ text: 'Build proof' }] }, h.b))
        .structured.checks as { id: string }[]
    )[0]!;
    const fact = () =>
      computeFacts(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString());
    expect((fact() as Record<string, boolean>).agent_checks_evidenced).toBe(false);
    expect((fact() as Record<string, boolean>).no_undecided_human_review).toBe(true);
    expectOk(
      await h.call(
        'update_check',
        { id: ticket, check_id: check.id, state: 'pass', evidence: 'Focused test passed' },
        h.b,
      ),
    );
    expect((fact() as Record<string, boolean>).agent_checks_evidenced).toBe(true);
    sql()
      .prepare(
        "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES ('hr_build',?,0,'Owner checkpoint','declared','owner',?,?)",
      )
      .run(ticket, h.server.runtime.clock().toISOString(), h.server.runtime.clock().toISOString());
    expect((fact() as Record<string, boolean>).no_undecided_human_review).toBe(false);
    sql().prepare("UPDATE hr_items SET state = 'approved' WHERE id = 'hr_build'").run();
    expect((fact() as Record<string, boolean>).no_undecided_human_review).toBe(true);
  });

  it.each([
    { name: 'zero checks', checks: [], evidenced: false },
    { name: 'a todo check', checks: [{ state: 'todo', evidence: null }], evidenced: false },
    {
      name: 'only a reasoned skipped check',
      checks: [{ state: 'skipped', evidence: 'Not applicable to this build' }],
      evidenced: false,
    },
    {
      name: 'a pass and a reasoned skip',
      checks: [
        { state: 'pass', evidence: 'Exact merged head verified' },
        { state: 'skipped', evidence: 'Not applicable to this build' },
      ],
      evidenced: true,
    },
    {
      name: 'a pass and an unreasoned skip',
      checks: [
        { state: 'pass', evidence: 'Exact merged head verified' },
        { state: 'skipped', evidence: null },
      ],
      evidenced: false,
    },
  ])('requires acceptance evidence with $name before Done', async ({ checks, evidenced }) => {
    const { ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    const at = h.server.runtime.clock().toISOString();
    for (const [position, check] of checks.entries())
      sql()
        .prepare(
          `INSERT INTO agent_checks
        (id,item_id,position,text,state,evidence,added_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'builder',?,?)`,
        )
        .run(
          `chk_build_${position}`,
          ticket,
          position,
          `Check ${position}`,
          check.state,
          check.evidence,
          at,
          at,
        );
    sql()
      .prepare(
        `INSERT INTO github_prs
      (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
      VALUES ('example/repo#275','example/repo',275,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink275','example/repo#275',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    const db = h.server.runtime.db;
    expect(computeFacts(db, ticket, at).agent_checks_evidenced).toBe(evidenced);
    expect(pageTicketFacts(db, [ticket]).get(ticket)?.facts.agent_checks_evidenced).toBe(evidenced);
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'merged check gate', args: {} },
      (w) => {
        const seq = w.event({
          type: 'item.updated',
          summary: 'Merge arrived',
          item_id: ticket,
          project_key: 'RCP',
        });
        applyTransitions(w, [ticket], { event_seq: seq }, w.now, h.server.runtime.config);
      },
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: evidenced ? 'done' : 'progress',
    });
  });

  it('moves to Done in the check write after observed merge and evidenced checks', async () => {
    const { ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    const check = (
      expectOk(
        await h.call('set_checks', { id: ticket, checks: [{ text: 'Merge and verify' }] }, h.b),
      ).structured.checks as { id: string }[]
    )[0]!;
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO github_prs
         (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
         VALUES ('example/repo#266','example/repo',266,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink266','example/repo#266',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    expectOk(await h.call('update_check', { id: ticket, check_id: check.id, state: 'pass' }, h.b));
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
    });
    expectOk(
      await h.call(
        'update_check',
        { id: ticket, check_id: check.id, state: 'pass', evidence: 'Exact merged head verified' },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
    });
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(ticket) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      engine: true,
      status: { old: 'progress', new: 'done' },
    });
    const closure = sql()
      .prepare('SELECT closed_at, closed_by FROM items WHERE id = ?')
      .get(ticket) as { closed_at: string | null; closed_by: string | null };
    const doneAt = sql()
      .prepare(
        "SELECT at FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(ticket) as { at: string };
    expect(closure).toEqual({ closed_at: doneAt.at, closed_by: 'agent' });
  });

  it('delivers a ticket from its run-reported merged PR without GitHub sync', async () => {
    const { ticket } = await readyBuild();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Merged build', state: 'pass', evidence: 'Build verified' }],
          run_id: runId,
        },
        h.b,
      ),
    );
    expectOk(
      await h.call(
        'link_artifact',
        { id: ticket, kind: 'pr', label: 'Reported PR', state: 'merged', run_id: runId },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
    });
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('delivered');
    expect(
      sql().prepare('SELECT count(*) AS n FROM github_pr_links WHERE item_id = ?').get(ticket),
    ).toEqual({ n: 0 });
  });

  it('moves to Done in the GitHub merge ingest when checks already have evidence', async () => {
    const { ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Build proof', state: 'pass', evidence: 'Exact head tested' }],
        },
        h.b,
      ),
    );
    const services = h.server.runtime.services;
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'connect test GitHub', args: {} },
      (w) => {
        services.sync.setGithub(w, { enabled: true });
        services.sync.setGithubProject(w, {
          key: 'RCP',
          github_repo: 'example/repo',
          branch_rule: 'off',
          branch_exempt: [],
        });
      },
    );
    const at = h.server.runtime.clock().toISOString();
    services.sync.ingest(h.server.runtime.write, 'github', {
      records: [
        {
          key: 'example/repo#266',
          kind: 'pr',
          repo: 'example/repo',
          number: 266,
          title: 'Build ticket',
          head_branch: `feature/${ticket.toLowerCase()}-build`,
          state: 'merged',
          draft: false,
          head_sha: 'a'.repeat(40),
          merged_at: at,
          ci: 'passed',
          opened_at: at,
          remote_updated_at: at,
          related_keys: [],
        },
      ],
      run: { ok: true, interval_ms: 300_000 },
    });
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
    });
  });

  it('reconciles Done when the lead run finishes after its merge and check evidence', async () => {
    const { ticket } = await readyBuild();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    expectOk(
      await h.call(
        'set_checks',
        { id: ticket, checks: [{ text: 'Merged proof', state: 'pass', evidence: 'Verified' }] },
        h.b,
      ),
    );
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO github_prs
         (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
         VALUES ('example/repo#267','example/repo',267,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink267','example/repo#267',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    expectOk(
      await h.call(
        'finish_run',
        {
          run_id: runId,
          result: 'finished',
          summary: 'Verified merged build',
          exit: { outcome: 'complete' },
        },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
    });
  });

  it('closes the ticket shared-part lease in the same engine Done write', async () => {
    const { ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    const check = (
      expectOk(await h.call('set_checks', { id: ticket, checks: [{ text: 'Merged build' }] }, h.b))
        .structured.checks as { id: string }[]
    )[0]!;
    const at = h.server.runtime.clock().toISOString();
    const future = new Date(Date.parse(at) + 3_600_000).toISOString();
    sql()
      .prepare(
        "INSERT INTO part_leases (id,project_key,part_key,item_id,taken_at,expires_at,created_at,updated_at) VALUES ('lease_build','RCP','file:build',?,?,?,?,?)",
      )
      .run(ticket, at, future, at, at);
    sql()
      .prepare(
        `INSERT INTO github_prs
         (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
         VALUES ('example/repo#268','example/repo',268,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink268','example/repo#268',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    expectOk(
      await h.call(
        'update_check',
        { id: ticket, check_id: check.id, state: 'pass', evidence: 'Merged head verified' },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
    });
    expect(
      sql().prepare("SELECT end_reason FROM part_leases WHERE id = 'lease_build'").get(),
    ).toEqual({
      end_reason: 'done',
    });
  });

  it('holds an owner Build pin across a later check event and reapplies on clear', async () => {
    const { ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    const owner = await ownerApi();
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    expect(
      (
        await owner('PATCH', `/api/items/${ticket}`, {
          expected_version: version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO github_prs
         (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
         VALUES ('example/repo#270','example/repo',270,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink270','example/repo#270',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Later evidence', state: 'pass', evidence: 'Exact merged build' }],
        },
        h.b,
      ),
    );
    expect(
      sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket),
    ).toMatchObject({ status: 'planning', status_pin: 'planning' });
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).flags,
    ).toMatchObject({ pinned: true, disagrees: true });
    expect((await owner('DELETE', `/api/items/${ticket}/status-pin`)).status).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
      status_pin: null,
    });
  });

  it('leaves an owner release unpinned when the definition makes it claimable', async () => {
    const { ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    const owner = await ownerApi();
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    expect(
      (await owner('POST', `/api/items/${ticket}/release`, { expected_version: version })).status,
    ).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
      status_pin: null,
    });
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'next-builder' }, h.b));
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
      status_pin: null,
    });
  });

  it('pins an owner return before expiring the lead can complete the ticket', async () => {
    const { ticket } = await readyBuild();
    reportCode(ticket);
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', runId);
    expectOk(
      await h.call(
        'set_checks',
        { id: ticket, checks: [{ text: 'Merged proof', state: 'pass', evidence: 'Verified' }] },
        h.b,
      ),
    );
    sql()
      .prepare(
        `INSERT INTO github_prs
      (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
      VALUES ('example/repo#272','example/repo',272,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink272','example/repo#272',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    const owner = await ownerApi();
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    expect(
      (await owner('POST', `/api/items/${ticket}/return-to-ready`, { expected_version: version }))
        .status,
    ).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
      status_pin: 'ready',
    });
  });

  it('holds a conflicting owner pin across a real claim, note and merged PR link', async () => {
    const { ticket } = await readyBuild();
    const owner = await ownerApi();
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    expect(
      (
        await owner('PATCH', `/api/items/${ticket}`, {
          expected_version: version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
    const runId = expectOk(
      await h.call('claim_lead', { id: ticket, agent_label: 'pinned-builder' }, h.b),
    ).structured.run_id as string;
    expectOk(await h.call('add_note', { id: ticket, text: 'Still building', run_id: runId }, h.b));
    expectOk(
      await h.call(
        'link_artifact',
        { id: ticket, kind: 'pr', label: 'Merged while pinned', state: 'merged', run_id: runId },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).flags,
    ).toMatchObject({ pinned: true, disagrees: true });
    const clear = await owner('DELETE', `/api/items/${ticket}/status-pin`);
    expect(clear.status).toBe(200);
    expect(sql().prepare('SELECT status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status_pin: null,
    });
    expect(
      (await owner('POST', `/api/mutations/${String(clear.body.mutation_id)}/undo`)).status,
    ).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
  });

  it('leaves an agreeing owner return unpinned and restores the prior state on Undo', async () => {
    const { ticket } = await readyBuild();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    sql().prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(runId);
    const owner = await ownerApi();
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    const returned = await owner('POST', `/api/items/${ticket}/return-to-ready`, {
      expected_version: version,
    });
    expect(returned.status).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
      status_pin: null,
    });
    const undone = await owner('POST', `/api/mutations/${String(returned.body.mutation_id)}/undo`);
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
      status_pin: null,
    });
  });

  it('pins the owner choice when settling an idle Build ticket', async () => {
    const { ticket } = await readyBuild();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    sql().prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(runId);
    const owner = await ownerApi();
    expect((await owner('POST', `/api/items/${ticket}/idle`, { action: 'planning' })).status).toBe(
      200,
    );
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'planning',
      status_pin: 'planning',
    });
  });

  it('leaves a shared-change sendback unpinned when the definition allows progress', async () => {
    const { ticket } = await readyBuild();
    sql().prepare("UPDATE items SET status = 'review' WHERE id = ?").run(ticket);
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO undeclared_holds
      (id,item_id,packet_id,via,parts,files,state,created_at,updated_at)
      VALUES ('udh_build',?,NULL,'set_status','["file:build"]','[]','open',?,?)`,
      )
      .run(ticket, at, at);
    const owner = await ownerApi();
    expect(
      (
        await owner('POST', '/api/undeclared-holds/udh_build/decide', {
          decision: 'send_back',
          note: 'Declare the shared change first.',
        })
      ).status,
    ).toBe(200);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
      status_pin: null,
    });
  });

  it('leaves Release tickets for the Release writer when only Build is enabled', async () => {
    const { ticket } = await readyBuild();
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Merged proof', state: 'pass', evidence: 'Verified' }],
        },
        h.b,
      ),
    );
    sql()
      .prepare("UPDATE items SET type = 'Release', status = 'progress' WHERE id = ?")
      .run(ticket);
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO github_prs
      (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
      VALUES ('example/repo#273','example/repo',273,'Release PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink273','example/repo#273',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'release guard', args: {} },
      (w) => {
        const seq = w.event({
          type: 'item.updated',
          summary: 'Fact arrived',
          item_id: ticket,
          project_key: 'RCP',
        });
        applyTransitions(w, [ticket], { event_seq: seq }, w.now, h.server.runtime.config);
      },
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
    });
  });

  it('moves into checkpoint review when declared and to Done when the undecided review is removed', async () => {
    const { ticket } = await readyBuild();
    reportCode(ticket);
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Merged proof', state: 'pass', evidence: 'Verified' }],
          run_id: runId,
        },
        h.b,
      ),
    );
    const at = h.server.runtime.clock().toISOString();
    sql()
      .prepare(
        `INSERT INTO github_prs
         (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
         VALUES ('example/repo#271','example/repo',271,'Build PR','dkt-266','merged','passed',?,?,?,?)`,
      )
      .run(at, at, at, at);
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink271','example/repo#271',?,'primary',?,?)",
      )
      .run(ticket, at, at);
    const review = expectOk(
      await h.call(
        'declare_human_review',
        {
          id: ticket,
          items: ['Inspect the planned checkpoint'],
          run_id: runId,
        },
        h.b,
      ),
    ).structured.human_review as { id: string; version: number }[];
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'review',
    });
    expectOk(
      await h.call(
        'update_human_review',
        {
          id: ticket,
          hr_item_id: review[0]!.id,
          expected_version: review[0]!.version,
          remove: true,
          run_id: runId,
        },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
    });
  });

  it('returns an expired producer hold through the Build writer', async () => {
    const { ticket } = await readyBuild();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    sql()
      .prepare(
        "UPDATE runs SET state = 'finished', producer = 'producer', producer_hold_until = ? WHERE id = ?",
      )
      .run(h.server.runtime.clock().toISOString(), runId);
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'expire producer hold', args: {} },
      (w) => h.server.runtime.services.runs.expireProducerHolds(w),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
    });
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(ticket) as { data: string };
    expect(JSON.parse(event.data).engine).toBe(true);
  });
});
