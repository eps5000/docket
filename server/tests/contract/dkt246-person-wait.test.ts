import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
const create = async (type: string, extra: Record<string, unknown> = {}) =>
  (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title: `DKT-246 ${type}`,
        status: 'planning',
        outcome_md: 'A bounded outcome.',
        acceptance: ['The outcome is proven.'],
        ...(type === 'Epic' ? {} : { shared: 'none' }),
        ...extra,
      }),
    ).structured.item as { id: string }
  ).id;
const needs = () =>
  h.server.runtime.services.views.needsYou(
    readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
    { scope: 'RCP' },
  );
const park = (run_id: string) =>
  h.call('park_run', {
    run_id,
    reason: 'Waiting for the owner',
    waiting_on: { person: true },
  });

describe('DKT-246 person waits', () => {
  it('refuses an unearned owner wait, then accepts the exact Needs You planning action', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    const first = expectToolError(await park(lead), 'validation');
    expect(first.message).toContain('Needs You has no pending owner action');
    expect(first.message).toContain('Write spec.md');
    const search = expectOk(await h.call('search_items', { project: 'RCP', text: 'DKT-246 Epic' }))
      .structured as {
      items: { id: string; planning_substatus?: { stage: string; next_action: string } }[];
    };
    expect(search.items.find((row) => row.id === epic)?.planning_substatus).toMatchObject({
      stage: 'spec',
      next_action: 'Write spec.md.',
    });
    const digest = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as {
      planning_substatus?: { rows: { id: string; stage: string }[] };
    };
    expect(digest.planning_substatus?.rows).toContainEqual(
      expect.objectContaining({ id: epic, stage: 'spec' }),
    );
    expect(needs().owner_actions?.some((a) => a.item_id === epic)).toBe(false);
    expect(sql().prepare('SELECT state FROM runs WHERE id = ?').get(lead)).toMatchObject({
      state: 'open',
    });

    for (const [name, nextStage] of [
      ['spec.md', 'plan'],
      ['plan.md', 'breakdown'],
    ]) {
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
      const context = expectOk(await h.call('get_context', { id: epic, budget: 'small' }))
        .structured.context as { planning_substatus: { stage: string } };
      expect(context.planning_substatus.stage).toBe(nextStage);
    }
    const ticket = await create('Implementation', { epic });
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.items.setStatus(w, { id: ticket, status: 'ready' }),
    );
    const verifying = expectOk(await h.call('get_context', { id: epic, budget: 'small' }))
      .structured.context as { planning_substatus: { stage: string; next_owner: string } };
    expect(verifying.planning_substatus).toMatchObject({
      stage: 'verification',
      next_owner: 'verifier',
    });
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'Current planning checked.',
          readiness: 'pass',
          tickets: [ticket],
        },
        h.b,
      ),
    );
    expect(needs().owner_actions?.some((a) => a.sources.includes(`epic-planning:${epic}`))).toBe(
      true,
    );
    const completed = expectOk(await h.call('get_context', { id: epic, budget: 'large' }))
      .structured.context as { planning_substatus: { stage: string; next_owner: string } };
    expect(completed.planning_substatus).toMatchObject({
      stage: 'awaiting_owner_ready',
      next_owner: 'owner',
    });
    expectOk(await park(lead));
  });

  it('refuses stale readiness with the exact incomplete reason in park, context and epic step', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    const ticket = await create('Implementation', { epic });
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.items.setStatus(w, { id: ticket, status: 'ready' }),
    );
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'Current planning checked.',
          readiness: 'pass',
          tickets: [ticket],
        },
        h.b,
      ),
    );
    expectOk(
      await h.call('put_document', {
        item_id: epic,
        name: 'plan.md',
        kind: 'planning',
        content_text: '# changed',
        run_id: lead,
      }),
    );
    const contextResult = expectOk(await h.call('get_context', { id: epic, budget: 'large' }));
    const context = (
      contextResult.structured as {
        context: {
          planning_steps: { reason: string }[];
          planning_substatus: { stage: string; next_owner: string; next_action: string };
        };
      }
    ).context;
    expect(context.planning_steps[3]?.reason).toContain('plan.md changed');
    expect(context.planning_substatus).toMatchObject({
      stage: 'verification',
      next_owner: 'verifier',
    });
    expect(contextResult.text).toContain('Readiness is stale: plan.md changed');
    expect(needs().owner_actions?.some((a) => a.item_id === epic)).toBe(false);
    const refused = expectToolError(await park(lead), 'validation');
    const exact = context.planning_substatus.next_action;
    expect(refused.message).toContain(exact);
    expect(() =>
      h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
        h.server.runtime.services.items.setStatus(w, { id: epic, status: 'ready' }),
      ),
    ).toThrow(exact);
    const readinessRefused = expectToolError(
      await h.call('add_note', {
        id: epic,
        run_id: lead,
        text: 'Passing this myself',
        readiness: 'pass',
        tickets: [ticket],
      }),
      'validation',
    );
    expect(readinessRefused.message).toContain(exact);
  });

  it('flags a legacy unmatched person wait for producer and coordinator, without owner attention', async () => {
    const epic = await create('Epic');
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    expectOk(await h.call('park_run', { run_id: lead, reason: 'Legacy park', waiting_on: {} }));
    sql()
      .prepare('UPDATE runs SET waiting_on = ?, parked_at = ? WHERE id = ?')
      .run(JSON.stringify({ person: true }), '2026-11-01T00:00:00.000Z', lead);
    const view = needs();
    expect(view.owner_actions?.some((a) => a.item_id === epic)).toBe(false);
    const flagged = view.handled_by_others?.find(
      (row) => row.item_id === epic && row.reason.includes('parked on a person'),
    );
    expect(flagged).toMatchObject({ resolver: 'producer' });
    expect(flagged?.next_step).toContain('Producer and coordinator:');
    expect(flagged?.next_step).toContain('Write spec.md');
    expect(
      view.agent_problems?.find((p) => p.kind === 'parked_too_long' && p.item_id === epic),
    ).toMatchObject({ explanation: { who: 'agent' }, reached_you: null });
  });
});
