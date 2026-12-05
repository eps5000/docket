import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { FACT_NAMES, type FactName } from '@docket/shared';
import { evaluateFacts } from '../../src/domain/workflow/engine.js';
import { computeFacts } from '../../src/domain/workflow/facts.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

const sql = () => h.server.runtime.db.sqlite;

async function readyBuild() {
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
  it('keeps the legacy claim status event when the flag is empty', async () => {
    await h.close();
    h = await startHarness();
    const { epic, ticket } = await readyBuild();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'legacy-builder' }, h.b));
    const events = sql()
      .prepare(
        "SELECT data FROM events WHERE type = 'item.status_changed' AND item_id IN (?, ?) ORDER BY seq",
      )
      .all(epic, ticket) as { data: string }[];
    expect(events).toHaveLength(2);
    expect(events.map((e) => JSON.parse(e.data).engine)).toEqual([undefined, undefined]);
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
  });
});
