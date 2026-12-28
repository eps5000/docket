import { computeFacts } from '../../src/domain/workflow/facts.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(() => h.close());

const sql = () => h.server.runtime.db.sqlite;
const row = (id: string) =>
  sql().prepare('SELECT status, status_pin, version FROM items WHERE id = ?').get(id) as {
    status: string;
    status_pin: string | null;
    version: number;
  };

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (method: string, path: string, body?: unknown) => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
}

const options = (yes: string) => [
  {
    label: yes,
    description: 'Confirm this planning record.',
    consequences: 'Planning can continue.',
    recommended: true,
  },
  {
    label: 'Request changes',
    description: 'Send the planner back.',
    consequences: 'Planning stays open.',
  },
];

async function ask(id: string, run_id: string, form: Record<string, unknown>, yes: string) {
  return expectOk(
    await h.call('ask_owner', {
      id,
      run_id,
      question: 'Do you approve this planning record?',
      context: 'The planner prepared the current planning record.',
      why_it_matters: 'The owner approves the outcome and its plan.',
      options: options(yes),
      recommendation_reason: 'The plan follows the confirmed outcome.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve the planning record.',
        boundary: 'Only the owner decides.',
      },
      form,
    }),
  ).structured.question_id as string;
}

async function plannedEpic() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Epic moved to Planning by hand',
        status: 'inbox',
        outcome_md: 'Deliver a bounded result.',
        acceptance: ['A checked ticket is built.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const owner = await ownerApi();
  const move = await owner('PATCH', `/api/items/${epic}`, {
    expected_version: row(epic).version,
    status: 'planning',
  });
  expect(move.status).toBe(200);
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  const outcomes = await ask(
    epic,
    runId,
    { kind: 'confirm_outcomes', outcomes: 'Deliver a bounded result.' },
    'Confirm outcomes',
  );
  expect(
    (
      await owner(
        'POST',
        `/api/items/${epic}/answer`,
        asRead(h.server.runtime.db.sqlite, {
          question_id: outcomes,
          option: 'Confirm outcomes',
        }),
      )
    ).status,
  ).toBe(200);
  expectOk(await h.call('get_item', { id: epic, run_id: runId }));
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
    const result = expectOk(
      await h.call('put_document', {
        item_id: epic,
        name,
        kind: 'planning',
        content_text: `# ${name}\nThe current plan.`,
        run_id: runId,
      }),
    );
    documents.push({ name, document_version_id: result.structured.document_version_id as string });
  }
  const approval = await ask(
    epic,
    runId,
    { kind: 'approve_planning_set', documents },
    'Approve planning set',
  );
  expect(
    (
      await owner(
        'POST',
        `/api/items/${epic}/answer`,
        asRead(h.server.runtime.db.sqlite, {
          question_id: approval,
          option: 'Approve planning set',
        }),
      )
    ).status,
  ).toBe(200);
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        epic,
        type: 'Implementation',
        title: 'Current checked Build slice',
        status: 'planning',
        outcome_md: 'Build the approved result.',
        acceptance: ['The result is built.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  return { epic, ticket, runId, owner, documents };
}

async function passReadiness(epic: string, ticket: string, runId: string) {
  const verifier = expectOk(
    await h.call('start_run', { id: epic, parent_run_id: runId, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  expectOk(
    await h.call(
      'add_note',
      {
        id: epic,
        run_id: verifier,
        text: 'Current plan and Build ticket checked.',
        readiness: 'pass',
        tickets: [ticket],
      },
      h.b,
    ),
  );
}

const facts = (id: string) =>
  computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
async function restart(pending = false) {
  const setup = await plannedEpic();
  const { epic, ticket, runId, owner } = setup;
  await passReadiness(epic, ticket, runId);
  const builder = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
    .structured.run_id as string;
  expect(row(epic).status).toBe('progress');
  expect(facts(epic)).toMatchObject({
    owner_outcomes_confirmed: true,
    approval_current: true,
    verifier_pass_current: true,
  });
  const question = expectOk(
    await h.call('ask_owner', {
      id: epic,
      run_id: runId,
      question: 'Which wording should this use?',
      context: 'The checked plan leaves wording open.',
      why_it_matters: 'The owner chooses the wording.',
      options: options('Use plain wording'),
      recommendation_reason: 'Plain wording is easier to read.',
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'Wording',
        boundary: 'This epic',
      },
    }),
  ).structured.question_id as string;
  const pendingId = pending
    ? await ask(
        epic,
        runId,
        { kind: 'approve_planning_set', documents: setup.documents },
        'Approve planning set',
      )
    : null;
  if (pendingId) expect(row(epic).status).toBe('progress');
  const reset = await owner('PATCH', '/api/items/' + epic, {
    expected_version: row(epic).version,
    status: 'planning',
  });
  expect(reset.status).toBe(200);
  return { ...setup, builder, question, pendingId, mutation: reset.body.mutation_id };
}
it.each([false, true])(
  'revise spec: %s — ends every approval on a started epic and requires fresh verification even with unchanged versions',
  async (revise) => {
    const setup = await restart();
    const { epic, question } = setup;
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: null });
    expect(facts(epic)).toMatchObject({
      owner_outcomes_confirmed: false,
      planning_set_approved: false,
      approval_current: false,
      verifier_pass_current: false,
    });
    expect(
      sql()
        .prepare(
          'SELECT count(*) AS n FROM planning_approvals WHERE epic_id=? AND invalidated_at IS NULL',
        )
        .get(epic),
    ).toEqual({ n: 0 });
    expect(
      sql().prepare('SELECT withdrawn_at FROM questions WHERE id=?').get(question),
    ).toMatchObject({ withdrawn_at: expect.any(String) });
    await verifyRestart(setup, revise);
  },
);
it('undo restores the started status and approved planning records', async () => {
  const { epic, owner, mutation } = await restart();
  expect((await owner('POST', '/api/mutations/' + mutation + '/undo')).status).toBe(200);
  expect(row(epic).status).toBe('progress');
  expect(facts(epic)).toMatchObject({
    owner_outcomes_confirmed: true,
    planning_set_approved: true,
    approval_current: true,
    verifier_pass_current: true,
  });
});

it('withdraws a pending request without recording a revoked approval or blocking Ready', async () => {
  const setup = await restart(true);
  const { pendingId, epic } = setup;
  expect(
    sql()
      .prepare(
        'SELECT approved_at, invalidated_at, invalidated_reason FROM planning_approvals WHERE question_id=?',
      )
      .get(pendingId),
  ).toEqual({ approved_at: null, invalidated_at: null, invalidated_reason: null });
  expect(
    sql().prepare('SELECT withdrawn_at FROM questions WHERE id=?').get(pendingId),
  ).toMatchObject({ withdrawn_at: expect.any(String) });
  expect(facts(epic)).toMatchObject({ planning_set_submitted: false, approval_current: false });
  await verifyRestart(setup, false);
});
async function verifyRestart(
  { epic, builder, ticket, owner, documents }: Awaited<ReturnType<typeof restart>>,
  revise: boolean,
) {
  let after = '';
  for (;;) {
    const batch = reconcileWorkflowBatch(h.server.runtime, { after, limit: 100 });
    if (batch.complete) break;
    expect(batch.after).not.toBe(after);
    after = batch.after;
  }
  expect(row(epic).status).toBe('planning');
  expectOk(
    await h.call(
      'release_lead',
      { id: ticket, run_id: builder, reason: 'Return for planning.' },
      h.b,
    ),
  );
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'new-producer' }))
    .structured.run_id as string;
  async function approve(form: Record<string, unknown>, option: string) {
    expectOk(await h.call('get_item', { id: epic, run_id: runId }));
    const question_id = await ask(epic, runId, form, option);
    expect(
      (
        await owner(
          'POST',
          '/api/items/' + epic + '/answer',
          asRead(sql(), { question_id, option }),
        )
      ).status,
    ).toBe(200);
  }
  await approve(
    { kind: 'confirm_outcomes', outcomes: 'Deliver a bounded result.' },
    'Confirm outcomes',
  );
  expectOk(await h.call('get_item', { id: epic, run_id: runId }));
  if (revise) {
    const revised = expectOk(
      await h.call('put_document', {
        item_id: epic,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Revised spec',
        run_id: runId,
      }),
    );
    documents[0]!.document_version_id = revised.structured.document_version_id as string;
  }
  await approve({ kind: 'approve_planning_set', documents }, 'Approve planning set');
  expect(row(epic).status).toBe('planning');
  await passReadiness(epic, ticket, runId);
  expect(row(epic)).toMatchObject({ status: 'ready', status_pin: null });
  expect(row(ticket).status).toBe('ready');
}
