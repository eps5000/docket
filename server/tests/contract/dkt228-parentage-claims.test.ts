import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function create(type: string, epic?: string) {
  const result = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: `${type} parentage claim case`,
      status: 'planning',
      outcome_md: 'Plan this work under its own claim.',
      acceptance: ['Planning has a separate readiness check.'],
      shared: 'none',
      ...(epic ? { epic } : {}),
    }),
  ).structured;
  return (result.item as { id: string }).id;
}

describe('DKT-228 claimability follows parentage', () => {
  it('claims a standalone Planning ticket for child planning, then requires a separate readiness pass', async () => {
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      saveWorkflowEdit(w, {
        project: 'RCP',
        content_md:
          '# Workflow\n\n## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n',
        note: null,
        author: 'owner',
        how: 'You saved',
      }),
    );
    const ticket = await create('Design');
    // GF-474 is a standalone reconciliation Design ticket in Planning.
    sql()
      .prepare('UPDATE items SET type_info = ? WHERE id = ?')
      .run('{"kind":"reconciliation"}', ticket);

    const lead = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'gf-474-owner' }))
      .structured.run_id as string;
    expect(status(ticket)).toBe('planning');
    const planner = expectOk(
      await h.call('start_run', { id: ticket, parent_run_id: lead, agent_label: 'gf-474-planner' }),
    ).structured.run_id as string;
    expectOk(
      await h.call('put_document', {
        item_id: ticket,
        name: 'reconciliation.md',
        kind: 'planning',
        content_text: '# Reconciliation\n\nProposed changes.',
        run_id: planner,
      }),
    );
    expect(
      sql()
        .prepare("SELECT count(*) AS n FROM documents WHERE item_id = ? AND kind = 'planning'")
        .get(ticket),
    ).toEqual({ n: 1 });
    expectToolError(
      await h.call('set_status', { id: ticket, status: 'ready', run_id: lead }),
      'readiness_unchecked',
    );
    const verifier = expectOk(
      await h.call(
        'start_run',
        { id: ticket, parent_run_id: lead, agent_label: 'gf-474-verifier' },
        h.b,
      ),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        { id: ticket, run_id: verifier, text: 'Reconciliation is ready.', readiness: 'pass' },
        h.b,
      ),
    );
    expectOk(await h.call('set_status', { id: ticket, status: 'ready', run_id: lead }));
    expect(status(ticket)).toBe('ready');
  });

  it('refuses a child until the Ready parent has a live claim, naming that parent', async () => {
    const epic = await create('Epic');
    const ticket = await create('Implementation', epic);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?)").run(epic, ticket);
    const refused = expectToolError(
      await h.call('claim_lead', { id: ticket, agent_label: 'child-worker' }),
      'validation',
    );
    expect(refused.message).toContain(epic);
    expect(refused.details).toMatchObject({ epic, parent_claim_required: true });
    expect(status(ticket)).toBe('ready');

    expectOk(await h.call('claim_lead', { id: epic, agent_label: 'epic-producer' }));
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'child-worker' }));
    expect(status(ticket)).toBe('progress');
  });

  it('keeps the existing epic readiness refusal before checking its claim', async () => {
    const epic = await create('Epic');
    const ticket = await create('Design', epic);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    const refused = expectToolError(
      await h.call('claim_lead', { id: ticket, agent_label: 'child-worker' }),
      'epic_not_ready',
    );
    expect(refused.details).toMatchObject({ epic, epic_status: 'planning' });
  });
});
