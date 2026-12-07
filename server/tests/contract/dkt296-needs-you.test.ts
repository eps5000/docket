import { afterEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it('keeps GF-25 outcome approval above shaped children and in the RCP scoped digest', async () => {
  h = await startHarness();
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.clock.now().toISOString();
  sql
    .prepare(
      `INSERT INTO projects (id, key, name, short_name, color, next_seq, default_satisfied_when, version, created_at, updated_at)
     VALUES ('prj_GF', 'GF', 'Gameflow', 'GF', '#3b5bdb', 25, 'done', 1, ?, ?)`,
    )
    .run(now, now);
  const epic = expectOk(
    await h.call('create_item', {
      project: 'GF',
      type: 'Epic',
      title: 'GF-25 planning',
      status: 'planning',
      outcome_md: 'Ship the scoped result.',
      acceptance: ['The result works.'],
    }),
  ).structured.item as { id: string };
  expect(epic.id).toBe('GF-25');
  const run_id = expectOk(await h.call('claim_lead', { id: epic.id, agent_label: 'gf-producer' }))
    .structured.run_id as string;
  const question_id = expectOk(
    await h.call('ask_owner', {
      id: epic.id,
      run_id,
      question: 'Confirm the intended outcomes?',
      context: 'The planned work is ready for owner approval.',
      why_it_matters: 'Tickets follow the approved scope.',
      options: [
        {
          label: 'Confirm outcomes',
          description: 'Confirm.',
          consequences: 'Planning continues.',
          recommended: true,
        },
        { label: 'Request changes', description: 'Revise.', consequences: 'Planning waits.' },
      ],
      recommendation_reason: 'The scope is complete.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Confirm outcomes',
        boundary: 'Owner',
      },
      form: { kind: 'confirm_outcomes', outcomes: 'Ship the scoped result.' },
    }),
  ).structured.question_id as string;
  const children: string[] = [];
  for (const title of ['Build GF slice one', 'Build GF slice two']) {
    const item = expectOk(
      await h.call('create_item', {
        project: 'GF',
        type: 'Implementation',
        title,
        epic: epic.id,
        status: 'planning',
        outcome_md: 'Deliver a slice.',
        acceptance: ['The slice works.'],
        shared: 'none',
        run_id,
      }),
    ).structured.item as { id: string };
    children.push(item.id);
  }
  const response = await h.server.request('/api/needs-you?scope=RCP');
  expect(response.status).toBe(200);
  const page = (await response.json()) as {
    owner_actions: { item_id: string | null; sources: string[] }[];
    for_you_now: { question_id?: string; project: string }[];
  };
  expect(page.owner_actions.some((row) => row.sources.includes(question_id))).toBe(true);
  expect(
    page.for_you_now.some((row) => row.question_id === question_id && row.project === 'GF'),
  ).toBe(true);
  expect(
    page.owner_actions.some((row) => row.item_id !== null && children.includes(row.item_id)),
  ).toBe(false);
  const digest = expectOk(await h.call('get_digest', { project: 'RCP' })).structured as {
    owner: { total: number; rows: { item_id: string | null }[] };
  };
  expect(digest.owner.total).toBe(page.owner_actions.length);
  expect(digest.owner.rows.some((row) => row.item_id === epic.id)).toBe(true);

  const premature = await h.server.request(`/api/questions/${question_id}/dismiss`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(premature.status).toBe(403);

  // A released asker leaves the question for the owner in Older questions.
  expectOk(await h.call('release_lead', { id: epic.id, run_id, reason: 'Planning handoff.' }));
  const olderPage = (await (await h.server.request('/api/needs-you?scope=RCP')).json()) as {
    for_you_now: { question_id?: string; run_id?: string | null; older?: boolean }[];
    owner_actions: { sources: string[] }[];
  };
  expect(olderPage.for_you_now.find((row) => row.question_id === question_id)).toMatchObject({
    run_id,
    older: true,
  });
  expect(olderPage.owner_actions.some((row) => row.sources.includes(question_id))).toBe(false);
  const dismissed = await h.server.request(`/api/questions/${question_id}/dismiss`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(dismissed.status).toBe(200);
  const mutation = (await dismissed.json()) as { mutation_id: string };
  expect(
    sql.prepare('SELECT withdrawn_at, withdrawn_by FROM questions WHERE id = ?').get(question_id),
  ).toMatchObject({ withdrawn_at: expect.any(String), withdrawn_by: 'owner' });
  expect(
    (
      (await (await h.server.request('/api/needs-you?scope=RCP')).json()) as typeof olderPage
    ).for_you_now.some((row) => row.question_id === question_id),
  ).toBe(false);
  const undone = await h.server.request(`/api/mutations/${mutation.mutation_id}/undo`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(undone.status).toBe(200);
  expect(
    sql.prepare('SELECT withdrawn_at FROM questions WHERE id = ?').get(question_id),
  ).toMatchObject({ withdrawn_at: null });
});
