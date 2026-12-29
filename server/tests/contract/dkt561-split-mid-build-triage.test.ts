import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { pageTicketFacts } from '../../src/domain/workflow/facts.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ autoEstimate: false });
});
afterEach(async () => h.close());

const regression = 'Regression test: empty-queue.test.ts';
async function create(args: Record<string, unknown>) {
  return expectOk(await h.call('create_item', { project: 'RCP', status: 'planning', ...args }))
    .structured.item as { id: string; version: number; status: string };
}
async function split(epic: string) {
  const source = await create({
    type: 'Implementation',
    title: 'Process queued work',
    epic,
    acceptance: ['Process jobs in order.', 'Empty queues never crash.', regression],
  });
  return create({
    type: 'Bug',
    title: 'Crash on empty queue',
    outcome_md: 'Handle empty queues safely.',
    split_from: { id: source.id, expected_version: source.version, move: [2, 3], relation: 'none' },
  });
}
async function item(id: string) {
  return expectOk(await h.call('get_item', { id })).structured.item as {
    version: number;
    status: string;
  };
}
it('routes a Build split to the producer and lets agents classify, shape and claim it', async () => {
  const { id, status } = await split('RCP-1');
  expect(status).toBe('inbox');
  const { db, clock } = h.server.runtime;
  expect(evaluate(db, id, clock().toISOString())).toMatchObject({
    substatus: 'triage',
    next_owner: 'producer',
    next_action: 'Write up and classify the mid-flight ticket ' + id,
  });
  expect(pageTicketFacts(db, [id]).get(id)?.facts.added_mid_flight).toBe(true);
  expectOk(await h.call('declare_shared_changes', { id, none: true }));
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: (await item(id)).version,
      midflight_reason: 'defect',
      midflight_note: 'Empty queues crash despite the approved requirement.',
    }),
  );
  expect((await item(id)).status).toBe('inbox');
  expectOk(await h.call('set_checks', { id, checks: [{ text: regression }] }));
  expect((await item(id)).status).toBe('planning');
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: (await item(id)).version,
      estimate: { build: 1, review: 0.5, land: 0.5 },
    }),
  );
  expect(evaluate(db, id, clock().toISOString())).toMatchObject({
    status: 'ready',
    substatus: 'claimable',
  });
  let after = '';
  for (;;) {
    const batch = reconcileWorkflowBatch(h.server.runtime, {
      after,
      limit: 25,
      reason: 'periodic',
    });
    if (batch.complete) break;
    after = batch.after;
  }
  expect((await item(id)).status).toBe('ready');
  expectOk(await h.call('claim_lead', { id, agent_label: 'queue-implementer' }, h.b));
});
it('preserves a planning split before Build', async () => {
  const epic = await create({ type: 'Epic', title: 'Queue reliability' });
  const { id, status } = await split(epic.id);
  expect(status).toBe('planning');
  expect(pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.added_mid_flight).toBe(false);
});
