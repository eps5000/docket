import { afterEach, expect, it } from 'vitest';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('routes an older release-phase question and accounts for every seeded open owner question', async () => {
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
    handled_by_others: {
      kind: string;
      item_id: string | null;
      resolver: string;
      next_step: string;
    }[];
  };
  expect(page.for_you_now).toContainEqual(
    expect.objectContaining({ kind: 'question', question_id, older: true }),
  );
  expect(page.owner_actions.some((row) => row.sources.includes(question_id))).toBe(true);

  const openQuestions = sql
    .prepare(
      `SELECT q.id, q.item_id FROM questions q
    JOIN items i ON i.id = q.item_id JOIN projects p ON p.key = i.project_key
    WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL AND p.deleted_at IS NULL`,
    )
    .all() as { id: string; item_id: string }[];
  const actionSources = new Set(page.owner_actions.flatMap((row) => row.sources));
  expect(
    openQuestions.filter(
      (q) =>
        !actionSources.has(q.id) &&
        !page.handled_by_others.some(
          (row) =>
            row.item_id === q.item_id &&
            ['question', 'resource_triage', 'backup_recovery'].includes(row.kind) &&
            row.resolver &&
            row.next_step,
        ),
    ),
  ).toEqual([]);

  const now = h.server.clock.now().toISOString();
  sql.prepare('UPDATE questions SET answered_at = ? WHERE id = ?').run(now, question_id);
  const answered = (await (
    await h.server.request('/api/needs-you?scope=all')
  ).json()) as typeof page;
  expect(answered.owner_actions.some((row) => row.sources.includes(question_id))).toBe(false);
  expect(answered.for_you_now.some((row) => row.question_id === question_id)).toBe(false);
  sql
    .prepare('UPDATE questions SET answered_at = NULL, withdrawn_at = ? WHERE id = ?')
    .run(now, question_id);
  const withdrawn = (await (
    await h.server.request('/api/needs-you?scope=all')
  ).json()) as typeof page;
  expect(withdrawn.owner_actions.some((row) => row.sources.includes(question_id))).toBe(false);
  expect(withdrawn.for_you_now.some((row) => row.question_id === question_id)).toBe(false);
});
