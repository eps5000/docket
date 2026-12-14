import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';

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
      await owner('POST', `/api/items/${epic}/answer`, {
        question_id: outcomes,
        option: 'Confirm outcomes',
      })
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
      await owner('POST', `/api/items/${epic}/answer`, {
        question_id: approval,
        option: 'Approve planning set',
      })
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
  return { epic, ticket, runId, owner };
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

describe('DKT-669 epic Ready after a hand Planning move', () => {
  it('reaches Ready with its checked Planning ticket after the independent pass', async () => {
    const { epic, ticket, runId } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    expect(row(epic)).toMatchObject({ status: 'ready', status_pin: null });
    expect(row(ticket).status).toBe('ready');
  });

  it('lets the owner move a verified epic and its checked Planning ticket together', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    const response = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
    });
    expect(response.status).toBe(200);
    expect(row(epic)).toMatchObject({ status: 'ready', status_pin: null });
    expect(row(ticket).status).toBe('ready');
  });

  it('moves checked Planning tickets with an epic when its old routine pin is cleared', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    expect((await owner('DELETE', `/api/items/${epic}/status-pin`)).status).toBe(200);
    expect(row(epic).status).toBe('ready');
    expect(row(ticket).status).toBe('ready');
  });
});
