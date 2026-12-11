import { afterEach, beforeEach, expect, it } from 'vitest';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
});
afterEach(() => h.close());

async function finishedBuild() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'GF-538 release regression',
        status: 'planning',
        outcome_md: 'Release the completed build.',
        acceptance: ['Production smoke is recorded.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Completed build ticket',
        epic,
        status: 'planning',
        outcome_md: 'Complete the build.',
        acceptance: ['Build complete.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'gf-538-producer' }))
    .structured.run_id as string;
  h.server.runtime.db.sqlite
    .prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)')
    .run(epic);
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  return { epic, runId };
}

it('GF-538 keeps producer smoke truthful and identifies a declared prerequisite owner step', async () => {
  const { epic } = await finishedBuild();
  const state = () =>
    evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
  expect(state()).toMatchObject({
    substatus: 'release_checks',
    pending_steps: [{ kind: 'production_smoke', actor: 'producer' }],
  });
  expect(state()).not.toHaveProperty('owner_step');

  h.server.runtime.db.sqlite
    .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
    .run(
      JSON.stringify([
        {
          kind: 'release_review',
          target: 'production_smoke',
          text: 'Accept the production release.',
          source: 'declared',
        },
      ]),
      epic,
    );
  expect(state()).toMatchObject({
    owner_step: {
      kind: 'release_review',
      target: 'production_smoke',
      text: 'Accept the production release.',
    },
  });
});

it('flags a stale current plan step and names its holder when a finished epic lead is released', async () => {
  const { epic, runId } = await finishedBuild();
  const work = expectOk(
    await h.call('set_plan', {
      id: epic,
      run_id: runId,
      steps: [{ text: 'Finish Build', state: 'current' }],
    }),
  ).structured.work as { id: string }[];
  expectOk(await h.call('release_lead', { id: epic, run_id: runId, reason: 'Build finished.' }));
  const step = h.server.runtime.db.sqlite
    .prepare('SELECT state FROM work_steps WHERE id = ?')
    .get(work[0]!.id) as { state: string };
  expect(step.state).toBe('blocked');
  const event = h.server.runtime.db.sqlite
    .prepare("SELECT summary FROM events WHERE item_id = ? AND type = 'step.updated' ORDER BY seq DESC LIMIT 1")
    .get(epic) as { summary: string };
  expect(event.summary).toContain('gf-538-producer');
});
