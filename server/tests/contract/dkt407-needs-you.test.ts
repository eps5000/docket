import { ownerNeedsYouCount, type NeedsYouResponse } from '@docket/shared';
import { afterEach, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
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

  const runlessEpic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Runless child question epic',
        status: 'planning',
        outcome_md: 'Choose the child ticket scope.',
        acceptance: ['The scope is decided.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const runlessChild = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Child asking before a run',
        epic: runlessEpic,
        status: 'planning',
        outcome_md: 'Implement the selected scope.',
        acceptance: ['The selected scope works.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const standalone = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Bug',
        title: 'Standalone asking before a run',
        status: 'planning',
        outcome_md: 'Fix the selected behavior.',
        acceptance: ['The behavior is fixed.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const runlessQuestions: string[] = [];
  for (const id of [runlessChild, standalone]) {
    runlessQuestions.push(
      String(
        expectOk(await h.call('ask_owner', { id, ...askForm(`Which path should ${id} use?`) }))
          .structured.question_id,
      ),
    );
  }
  const gatedTicket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Bug',
        title: 'Runless resource choice awaiting evidence',
        status: 'planning',
        outcome_md: 'Resolve the resource choice safely.',
        acceptance: ['The recorded evidence is current.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const gatedQuestionId = String(
    expectOk(
      await h.call('ask_owner', {
        id: gatedTicket,
        ...askForm('May the recorded resource be removed?'),
        details: JSON.stringify({
          kind: 'resource_triage',
          run_id: 'run_without_current_evidence',
          problem_id: 'dispatch_resources:run_without_current_evidence',
          observed_at: h.server.clock.now().toISOString(),
          triage_note_seq: 42,
        }),
      }),
    ).structured.question_id,
  );
  for (const id of [...runlessQuestions, gatedQuestionId]) {
    const question = sql.prepare('SELECT run_id FROM questions WHERE id = ?').get(id) as {
      run_id: string | null;
    };
    expect(question.run_id).toBeNull();
  }

  const response = await h.server.request('/api/needs-you?scope=all');
  expect(response.status).toBe(200);
  const page = (await response.json()) as NeedsYouResponse;
  const actions = page.owner_actions ?? [];
  const handled = page.handled_by_others ?? [];
  expect(page.for_you_now).toContainEqual(
    expect.objectContaining({ kind: 'question', question_id, older: true }),
  );
  expect(actions.some((row) => row.sources.includes(question_id))).toBe(true);
  for (const id of runlessQuestions) {
    expect(page.for_you_now).toContainEqual(
      expect.objectContaining({ kind: 'question', question_id: id }),
    );
    expect.soft(actions.some((row) => row.sources.includes(id))).toBe(true);
  }
  expect(actions.some((row) => row.sources.includes(gatedQuestionId))).toBe(false);
  expect.soft(handled.find((row) => row.item_id === gatedTicket)).toEqual(
    expect.objectContaining({
      item_id: gatedTicket,
      kind: 'resource_triage',
      resolver: 'coordinator',
      reason: expect.stringContaining('recorded triage or diagnosis'),
      next_step: expect.any(String),
    }),
  );

  const projectPage = (await (
    await h.server.request('/api/needs-you?scope=RCP')
  ).json()) as NeedsYouResponse;
  const digest = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as {
    owner: { total: number };
  };
  expect(ownerNeedsYouCount(projectPage)).toBe(projectPage.owner_actions?.length);
  expect(digest.owner.total).toBe(projectPage.owner_actions?.length);

  const openQuestions = sql
    .prepare(
      `SELECT q.id, q.item_id FROM questions q
    JOIN items i ON i.id = q.item_id JOIN projects p ON p.key = i.project_key
    WHERE q.answered_at IS NULL AND q.withdrawn_at IS NULL AND p.deleted_at IS NULL`,
    )
    .all() as { id: string; item_id: string }[];
  const actionSources = new Set(actions.flatMap((row) => row.sources));
  for (const question of openQuestions) {
    if (actionSources.has(question.id)) continue;
    const source = page.for_you_now.find(
      (row) => row.kind === 'question' && row.question_id === question.id,
    );
    expect(source, `Open question ${question.id} is absent from Needs you`).toBeDefined();
    if (!source || source.kind !== 'question') continue;
    const documentedGate =
      question.id === gatedQuestionId
        ? {
            kind: 'resource_triage',
            resolver: 'coordinator',
            reason: /recorded triage or diagnosis/,
          }
        : source.settled_by
          ? { kind: 'question', resolver: 'docket', reason: /covered by recorded/ }
          : !source.form || source.form.options.length === 0
            ? { kind: 'question', resolver: 'producer', reason: /current form/ }
            : null;
    expect(
      documentedGate,
      `Valid open question ${question.id} on ${question.item_id} must reach owner_actions`,
    ).not.toBeNull();
    expect(handled).toContainEqual(
      expect.objectContaining({
        item_id: question.item_id,
        kind: documentedGate?.kind,
        resolver: documentedGate?.resolver,
        reason: expect.stringMatching(documentedGate?.reason ?? /$^/),
        next_step: expect.any(String),
      }),
    );
  }

  const now = h.server.clock.now().toISOString();
  sql.prepare('UPDATE questions SET answered_at = ? WHERE id = ?').run(now, question_id);
  const answered = (await (
    await h.server.request('/api/needs-you?scope=all')
  ).json()) as typeof page;
  expect(answered.owner_actions?.some((row) => row.sources.includes(question_id))).toBe(false);
  expect(
    answered.for_you_now.some((row) => row.kind === 'question' && row.question_id === question_id),
  ).toBe(false);
  sql
    .prepare('UPDATE questions SET answered_at = NULL, withdrawn_at = ? WHERE id = ?')
    .run(now, question_id);
  const withdrawn = (await (
    await h.server.request('/api/needs-you?scope=all')
  ).json()) as typeof page;
  expect(withdrawn.owner_actions?.some((row) => row.sources.includes(question_id))).toBe(false);
  expect(
    withdrawn.for_you_now.some((row) => row.kind === 'question' && row.question_id === question_id),
  ).toBe(false);
});
