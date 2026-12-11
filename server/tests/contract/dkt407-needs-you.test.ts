import { afterEach, expect, it } from 'vitest';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('keeps every seeded open owner question in owner_actions, including an older release-phase epic', async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
  const sql = h.server.runtime.db.sqlite;
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'GF-538 release question shape',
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
  const run_id = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'gf-producer' }))
    .structured.run_id as string;
  const question_id = expectOk(
    await h.call('ask_owner', {
      id: epic,
      run_id,
      question: 'Which release path should GF-538 use?',
      context: 'The build is complete and a release choice remains.',
      why_it_matters: 'The release plan depends on the choice.',
      options: [
        {
          label: 'Stage',
          description: 'Stage the build.',
          consequences: 'Review on dev.',
          recommended: true,
        },
        { label: 'Wait', description: 'Wait for evidence.', consequences: 'Release waits.' },
      ],
      recommendation_reason: 'Staging permits review.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Stage',
        boundary: 'Owner',
      },
    }),
  ).structured.question_id as string;
  expectOk(await h.call('release_lead', { id: epic, run_id, reason: 'Build handoff.' }));
  sql.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  sql.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  expect(
    evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    }).substatus,
  ).toBe('release_checks');

  const response = await h.server.request('/api/needs-you?scope=all');
  expect(response.status).toBe(200);
  const page = (await response.json()) as {
    for_you_now: { kind: string; question_id?: string; older?: boolean }[];
    owner_actions: { sources: string[] }[];
  };
  expect(page.for_you_now).toContainEqual(
    expect.objectContaining({ kind: 'question', question_id, older: true }),
  );
  expect(page.owner_actions.some((row) => row.sources.includes(question_id))).toBe(true);

  const openQuestions = sql
    .prepare(
      `SELECT q.id FROM questions q
    JOIN items i ON i.id = q.item_id JOIN projects p ON p.key = i.project_key
    WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL AND p.deleted_at IS NULL`,
    )
    .all() as { id: string }[];
  const actionSources = new Set(page.owner_actions.flatMap((row) => row.sources));
  expect(openQuestions.map((q) => q.id).filter((id) => !actionSources.has(id))).toEqual([]);
});
