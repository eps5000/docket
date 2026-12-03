import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { epicPlanningOf } from '../../src/domain/epic-planning.js';
import type { ItemRow } from '../../src/domain/model.js';
import {
  expectOk,
  expectToolError,
  startHarness,
  textOf,
  tokens,
  type ContractHarness,
} from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const create = async (type: string, extra: Record<string, unknown> = {}) =>
  (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title: `DKT-238 ${type}`,
        status: 'planning',
        outcome_md: 'A bounded outcome.',
        acceptance: ['The outcome is proven.'],
        ...extra,
      }),
    ).structured.item as { id: string }
  ).id;
const verifierOn = async (epic: string) => {
  const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  return expectOk(
    await h.call(
      'start_run',
      {
        id: epic,
        parent_run_id: lead,
        agent_label: 'verifier',
      },
      h.b,
    ),
  ).structured.run_id as string;
};

describe('DKT-238 declaration before readiness', () => {
  it('refuses a pass naming every undeclared ticket and accepts explicit none', async () => {
    const epic = await create('Epic', { shared: 'none' });
    const first = await create('Task', { epic });
    const second = await create('Bug', { epic });
    const run_id = await verifierOn(epic);
    const failed = expectToolError(
      await h.call(
        'add_note',
        {
          id: epic,
          text: 'Verified both tickets.',
          readiness: 'pass',
          tickets: [first, second],
          run_id,
        },
        h.b,
      ),
      'validation',
    );
    expect(failed.message).toContain(first);
    expect(failed.message).toContain(second);
    expect(failed.message).toContain('declare_shared_changes');
    expect(failed.details).toMatchObject({ undeclared_tickets: [first, second] });
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT count(*) AS n FROM readiness_results WHERE note_item_id = ?')
        .get(epic),
    ).toMatchObject({ n: 0 });

    expectOk(await h.call('declare_shared_changes', { id: first, none: true }));
    expectOk(await h.call('declare_shared_changes', { id: second, none: true }));
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          text: 'Verified declared tickets.',
          readiness: 'pass',
          tickets: [first, second],
          run_id,
        },
        h.b,
      ),
    );
  });

  it('refuses a standalone ticket pass but permits a gaps result', async () => {
    const id = await create('Task');
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'verifier' }, h.b))
      .structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        { id, text: 'Missing declaration.', readiness: 'gaps', run_id },
        h.b,
      ),
    );
    const failed = expectToolError(
      await h.call(
        'add_note',
        {
          id,
          text: 'Premature pass.',
          readiness: 'pass',
          run_id,
        },
        h.b,
      ),
      'validation',
    );
    expect(failed.details).toMatchObject({ undeclared_tickets: [id] });
  });

  it('keeps Ticket breakdown incomplete and lists the undeclared ticket in the panel evidence', async () => {
    const epic = await create('Epic', { shared: 'none' });
    for (const name of ['spec.md', 'plan.md'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
        }),
      );
    const id = await create('Task', { epic });
    const planning = () =>
      epicPlanningOf(
        h.server.runtime.db,
        h.server.runtime.db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get(epic) as ItemRow,
      )!.steps[2]!;
    expect(planning()).toMatchObject({
      state: 'current',
      evidence: expect.stringContaining(`undeclared: ${id}`),
    });
    expectOk(await h.call('declare_shared_changes', { id, none: true }));
    expect(planning()).toMatchObject({ state: 'done', evidence: '1 shaped ticket' });
  });

  it('puts the declaration call in get_context as the next shaping step within the small budget', async () => {
    const id = await create('Task');
    const result = await h.call('get_context', { id, budget: 'small' });
    const rendered = textOf(result);
    expect(rendered).toContain(`next shaping step: declare_shared_changes ${id} (or none)`);
    expect(tokens(rendered)).toBeLessThanOrEqual(1_000);
  });
});
