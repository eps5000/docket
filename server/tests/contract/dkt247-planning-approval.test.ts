import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { computeFacts, factEvidence } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { epicPlanningOf, planningStepsOf } from '../../src/domain/epic-planning.js';
import type { ItemRow } from '../../src/domain/model.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { personWaitNextStep } from '../../src/domain/person-wait.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function epic(): Promise<string> {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Planning approval fixture',
        status: 'planning',
        outcome_md: 'Ship the approved outcome.',
        acceptance: ['The plan is approved.'],
      }),
    ).structured.item as { id: string }
  ).id;
}

function facts(id: string) {
  return computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
}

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
        ...(method === 'GET' ? {} : { 'x-docket-csrf': cookies.docket_csrf!.value }),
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

async function lead(id: string): Promise<string> {
  return expectOk(await h.call('claim_lead', { id, agent_label: 'planner' })).structured
    .run_id as string;
}

async function ask(id: string, run_id: string, form: Record<string, unknown>, yes: string) {
  const result = await h.call('ask_owner', {
    id,
    run_id,
    question: 'Do you approve this planning record?',
    context: 'The planner has prepared the next planning record.',
    why_it_matters: 'The work must follow your chosen outcome and approved plan.',
    options: options(yes),
    recommendation_reason: 'The record follows the questions you already answered.',
    gap: {
      kind: 'non_action',
      category: 'work_scope',
      choice: 'Approve the planning record.',
      boundary: 'Only the owner decides.',
    },
    form,
  });
  return expectOk(result).structured.question_id as string;
}

async function preparedPlanningEpic() {
  const id = await epic();
  const runId = await lead(id);
  const owner = await ownerApi();
  const outcomesQuestion = await ask(
    id,
    runId,
    { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
    'Confirm outcomes',
  );
  expect(
    (
      await owner(
        'POST',
        `/api/items/${id}/answer`,
        asRead(h.server.runtime.db.sqlite, {
          question_id: outcomesQuestion,
          option: 'Confirm outcomes',
        }),
      )
    ).status,
  ).toBe(200);
  expectOk(await h.call('get_item', { id, run_id: runId }));
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
    const result = expectOk(
      await h.call('put_document', {
        item_id: id,
        name,
        kind: 'planning',
        content_text: `# ${name}\nOriginal line`,
        run_id: runId,
      }),
    );
    documents.push({ name, document_version_id: result.structured.document_version_id as string });
  }
  const setQuestion = await ask(
    id,
    runId,
    { kind: 'approve_planning_set', documents },
    'Approve planning set',
  );
  return { id, runId, owner, documents, setQuestion };
}

async function approvedPlanningEpic() {
  const prepared = await preparedPlanningEpic();
  const { id, owner, setQuestion } = prepared;
  const approval = await owner(
    'POST',
    `/api/items/${id}/answer`,
    asRead(h.server.runtime.db.sqlite, {
      question_id: setQuestion,
      option: 'Approve planning set',
    }),
  );
  expect(approval.status).toBe(200);
  return {
    ...prepared,
    approvalMutation: approval.body.mutation_id as string,
  };
}

describe('DKT-290 approved design and mutable work plan', () => {
  it('keeps workplan.md outside the approval set and accepts work-plan revisions', async () => {
    const { id, runId, owner, setQuestion } = await preparedPlanningEpic();
    const first = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'workplan.md',
        kind: 'planning',
        content_text: '# Ticket map\nWave 1',
        run_id: runId,
      }),
    ).structured.document_version_id;
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: setQuestion,
            option: 'Approve planning set',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).approval_current).toBe(true);
    const second = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'workplan.md',
        kind: 'planning',
        content_text: '# Ticket map\nWave 1 corrected',
        run_id: runId,
      }),
    ).structured.document_version_id;
    expect(second).not.toBe(first);
    expect(facts(id).approval_current).toBe(true);
    const ticket = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        epic: id,
        type: 'Implementation',
        title: 'Corrected Build slice',
        status: 'planning',
        outcome_md: 'Deliver the approved outcome.',
        acceptance: ['The approved outcome is covered.'],
        shared: 'none',
      }),
    ).structured.item as { id: string; version: number };
    expectOk(
      await h.call('update_item', {
        id: ticket.id,
        expected_version: ticket.version,
        outcome_md: 'Deliver the approved outcome in a smaller slice.',
      }),
    );
    expect(facts(id).approval_current).toBe(true);
    const approved = h.server.runtime.db.sqlite
      .prepare(
        "SELECT documents_json, invalidated_at FROM planning_approvals WHERE epic_id = ? AND kind = 'set'",
      )
      .get(id) as { documents_json: string; invalidated_at: string | null };
    expect(approved.documents_json).not.toContain('workplan.md');
    expect(approved.invalidated_at).toBeNull();
  });

  it('refuses an approved design edit without changing the document or approval', async () => {
    const { id, runId } = await approvedPlanningEpic();
    const before = h.server.runtime.db.sqlite
      .prepare(
        "SELECT count(*) AS n FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.item_id = ? AND d.name = 'spec.md'",
      )
      .get(id);
    const error = expectToolError(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Changed spec',
        run_id: runId,
      }),
      'approved_document_protected',
    );
    expect(error.message).toContain('workplan.md');
    expect(error.message).toContain('reopen_approval');
    expect(
      h.server.runtime.db.sqlite
        .prepare(
          "SELECT count(*) AS n FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.item_id = ? AND d.name = 'spec.md'",
        )
        .get(id),
    ).toEqual(before);
    expect(facts(id).approval_current).toBe(true);
  });

  it.each(['prototype-mobile.html', 'Prototype-mobile.html'])(
    'protects a new %s after approval and accepts a reasoned reopen',
    async (name) => {
      const { id, runId } = await approvedPlanningEpic();
      const input = {
        item_id: id,
        name,
        kind: 'planning',
        content_text: '<h1>Mobile design</h1>',
        run_id: runId,
      };
      expectToolError(await h.call('put_document', input), 'approved_document_protected');
      expect(
        h.server.runtime.db.sqlite
          .prepare('SELECT count(*) AS n FROM documents WHERE item_id = ? AND name = ?')
          .get(id, name),
      ).toEqual({ n: 0 });
      expect(facts(id).approval_current).toBe(true);
      expectOk(
        await h.call('put_document', {
          ...input,
          reopen_approval: true,
          reason: 'Add a new owner-visible mobile prototype.',
        }),
      );
      expect(facts(id).approval_current).toBe(false);
    },
  );

  it('requires a reason to reopen approval and shows it in the next request', async () => {
    const { id, runId, owner, documents } = await approvedPlanningEpic();
    expectToolError(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Revised design',
        reopen_approval: true,
        run_id: runId,
      }),
      'validation',
    );
    const changed = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Revised design',
        reopen_approval: true,
        reason: 'The owner changed the required outcome.',
        run_id: runId,
      }),
    ).structured.document_version_id as string;
    expect(facts(id).approval_current).toBe(false);
    expectOk(await h.call('get_item', { id, run_id: runId }));
    await ask(
      id,
      runId,
      {
        kind: 'approve_planning_set',
        documents: documents.map((doc) =>
          doc.name === 'spec.md' ? { ...doc, document_version_id: changed } : doc,
        ),
      },
      'Approve planning set',
    );
    const item = (await owner('GET', `/api/items/${id}`)).body;
    const form = item.question_form as { form: { diff: string } };
    expect(form.form.diff).toContain('The owner changed the required outcome.');
  });
});

async function verifiedPlanningEpic(
  approveBeforePass = true,
  beforePass?: (id: string, runId: string) => Promise<void>,
) {
  const prepared = approveBeforePass ? await approvedPlanningEpic() : await preparedPlanningEpic();
  const { id, runId } = prepared;
  const tickets: string[] = [];
  for (const type of ['Implementation', 'Bug']) {
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic: id,
          type,
          title: `${type} planning child`,
          status: 'planning',
          outcome_md: 'Deliver a bounded result.',
          acceptance:
            type === 'Bug'
              ? ['The result is proven.', 'Regression test: planning-bug.test.ts']
              : ['The result is proven.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    tickets.push(ticket);
    if (type === 'Bug')
      expectOk(
        await h.call('set_checks', {
          id: ticket,
          checks: [{ text: 'Regression test: planning-bug.test.ts' }],
        }),
      );
  }
  await beforePass?.(id, runId);
  const verifier = expectOk(
    await h.call('start_run', { id, parent_run_id: runId, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  expectOk(
    await h.call(
      'add_note',
      {
        id,
        run_id: verifier,
        text: 'Current plan and Build tickets checked.',
        readiness: 'pass',
        tickets,
      },
      h.b,
    ),
  );
  return { ...prepared, tickets };
}

describe('DKT-626 ordinary questions after planning', () => {
  beforeEach(async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build' } });
  });

  const status = (id: string) =>
    (
      h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(id) as {
        status: string;
      }
    ).status;
  const steps = (id: string) =>
    planningStepsOf(
      h.server.runtime.db,
      h.server.runtime.db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow,
      undefined,
      undefined,
      true,
    );
  async function ordinaryQuestion(id: string, run_id: string) {
    expectOk(await h.call('get_item', { id, run_id }));
    return expectOk(
      await h.call('ask_owner', {
        id,
        run_id,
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
  }
  function reconcile() {
    let after = '';
    for (let n = 0; n < 20; n++) {
      const result = reconcileWorkflowBatch(h.server.runtime, { after, limit: 25 });
      if (result.complete) return;
      after = result.after;
    }
    throw new Error('Reconciliation did not finish');
  }

  it('keeps Ready, the current pass and a ticket claim through ask, answer and withdraw', async () => {
    const { id, runId, owner, tickets } = await verifiedPlanningEpic();
    expect(status(id)).toBe('ready');
    for (const ticket of tickets) expect(status(ticket)).toBe('ready');
    const question = await ordinaryQuestion(id, runId);
    reconcile();
    expect(status(id)).toBe('ready');
    for (const ticket of tickets) expect(status(ticket)).toBe('ready');
    expect(steps(id).find((step) => step.key === 'clarified_spec')).toMatchObject({
      state: 'done',
      reason: null,
    });
    expect(steps(id).find((step) => step.key === 'verification')).toMatchObject({
      state: 'done',
      reason: null,
    });
    expect(facts(id).verifier_pass_current).toBe(true);
    expectOk(await h.call('claim_lead', { id: tickets[0], agent_label: 'builder' }, h.b));
    const afterClaim = [id, ...tickets].map(status);
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Use plain wording',
          }),
        )
      ).status,
    ).toBe(200);
    reconcile();
    expect([id, ...tickets].map(status)).toEqual(afterClaim);
    const withdrawn = await ordinaryQuestion(id, runId);
    expectOk(
      await h.call('withdraw_decision', {
        question_id: withdrawn,
        run_id: runId,
        reason: 'Wording settled.',
      }),
    );
    reconcile();
    expect([id, ...tickets].map(status)).toEqual(afterClaim);
    expect(facts(id).verifier_pass_current).toBe(true);
  });

  it('holds an open question in Planning, and holds a plan change while that question is open', async () => {
    let question = '';
    const planning = await verifiedPlanningEpic(true, async (id, runId) => {
      question = await ordinaryQuestion(id, runId);
    });
    reconcile();
    expect(status(planning.id)).toBe('planning');
    expect(steps(planning.id).find((step) => step.key === 'clarified_spec')).toMatchObject({
      state: 'blocked',
      reason: 'Resolve 1 open owner question before continuing.',
    });
    expect(steps(planning.id).find((step) => step.key === 'verification')).toMatchObject({
      state: 'todo',
      reason: 'Resolve 1 open owner question before verification.',
    });
    expect(
      (
        await planning.owner(
          'POST',
          `/api/items/${planning.id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Use plain wording',
          }),
        )
      ).status,
    ).toBe(200);
    reconcile();
    expect(status(planning.id)).toBe('ready');
    const laterQuestion = await ordinaryQuestion(planning.id, planning.runId);
    expect(status(planning.id)).toBe('ready');
    expectOk(
      await h.call('put_document', {
        item_id: planning.id,
        name: 'workplan.md',
        kind: 'planning',
        content_text: '# Revised work plan',
        run_id: planning.runId,
      }),
    );
    reconcile();
    expect(status(planning.id)).toBe('planning');
    expect(steps(planning.id).find((step) => step.key === 'clarified_spec')).toMatchObject({
      state: 'blocked',
      reason: 'Resolve 1 open owner question before continuing.',
    });
    expect(laterQuestion).toBeTruthy();
  });

  it('keeps an owner-returned epic in Planning through its document approval reset', async () => {
    const { id, runId, owner } = await verifiedPlanningEpic();
    expect(status(id)).toBe('ready');
    const question = await ordinaryQuestion(id, runId);
    expect(status(id)).toBe('ready');
    const version = (
      h.server.runtime.db.sqlite.prepare('SELECT version FROM items WHERE id = ?').get(id) as {
        version: number;
      }
    ).version;
    expect(
      (await owner('PATCH', `/api/items/${id}`, { expected_version: version, status: 'planning' }))
        .status,
    ).toBe(200);
    reconcile();
    expect(status(id)).toBe('planning');
    expect(steps(id).find((step) => step.key === 'clarified_spec')).toMatchObject({
      state: 'blocked',
      reason: 'Resolve 1 open owner question before continuing.',
    });
    expect(steps(id).find((step) => step.key === 'verification')).toMatchObject({
      state: 'todo',
      reason: 'Resolve 1 open owner question before verification.',
    });
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Use plain wording',
          }),
        )
      ).status,
    ).toBe(200);
    reconcile();
    expect(status(id)).toBe('planning');
    expect(
      h.server.runtime.db.sqlite.prepare('SELECT status_pin FROM items WHERE id = ?').get(id),
    ).toEqual({ status_pin: null });
    expect(steps(id).find((step) => step.key === 'clarified_spec')).toMatchObject({
      state: 'done',
      reason: null,
    });
  });
});

describe('DKT-289 planning verification exit', () => {
  beforeEach(async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
  });

  it('readies an approved epic and all Planning Build tickets atomically, then permits claims', async () => {
    const { id, tickets } = await verifiedPlanningEpic();
    const ids = [id, ...tickets];
    expect(facts(id).approval_current).toBe(true);
    expect(facts(id).verifier_pass_current).toBe(true);
    expect(
      epicPlanningOf(
        h.server.runtime.db,
        h.server.runtime.db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow,
      )?.steps[3],
    ).toMatchObject({ state: 'done' });
    const context = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as { planning_steps: { state: string; reason: string | null }[] };
    expect(context.planning_steps[3]).toMatchObject({ state: 'done', reason: null });
    expect(
      personWaitNextStep(
        h.server.runtime.db,
        { id, type: 'Epic', status: 'planning', epic_id: null },
        undefined,
      ),
    ).not.toContain('Move these shaped tickets');
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('approved');
    const reader = new Database(h.server.runtime.db.path, { readonly: true });
    const statuses = () =>
      reader
        .prepare(
          'SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
        )
        .all(JSON.stringify(ids)) as { id: string; status: string }[];
    try {
      h.server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'verified planning exit', args: {} },
        (w) => {
          const seq = w.event({
            type: 'note.added',
            summary: 'Reconcile approved planning',
            item_id: id,
            project_key: 'RCP',
          });
          expect(
            applyTransitions(w, ids, { event_seq: seq }, w.now, {
              ...h.server.runtime.config,
              engineWrites: ['planning'],
            }).moved,
          ).toHaveLength(ids.length);
          expect(statuses()).toEqual(
            ids
              .slice()
              .sort()
              .map((item) => ({ id: item, status: 'planning' })),
          );
        },
      );
      expect(statuses()).toEqual(
        ids
          .slice()
          .sort()
          .map((item) => ({ id: item, status: 'ready' })),
      );
    } finally {
      reader.close();
    }
    for (const ticket of tickets)
      expectOk(await h.call('claim_lead', { id: ticket, agent_label: `builder-${ticket}` }, h.b));
  });

  it('accepts a verifier pass recorded before the owner approves the planning set', async () => {
    const { id, owner, setQuestion, tickets } = await verifiedPlanningEpic(false);
    expect(facts(id).approval_current).toBe(false);
    expect(facts(id).verifier_pass_current).toBe(false);
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: setQuestion,
            option: 'Approve planning set',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).approval_current).toBe(true);
    expect(facts(id).verifier_pass_current).toBe(true);
    const ids = [id, ...tickets];
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'approve after verification', args: {} },
      (w) => {
        const seq = w.event({
          type: 'note.added',
          summary: 'Reconcile approved planning',
          item_id: id,
          project_key: 'RCP',
        });
        expect(
          applyTransitions(w, ids, { event_seq: seq }, w.now, {
            ...h.server.runtime.config,
            engineWrites: ['planning'],
          }).moved,
        ).toHaveLength(ids.length);
      },
    );
    expect(
      h.server.runtime.db.sqlite
        .prepare(
          'SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
        )
        .all(JSON.stringify(ids)),
    ).toEqual(
      ids
        .slice()
        .sort()
        .map((item) => ({ id: item, status: 'ready' })),
    );
  });

  it('keeps the current pass after a later confirm-outcomes answer', async () => {
    let question = '';
    const { id, owner } = await verifiedPlanningEpic(true, async (epicId, runId) => {
      expectOk(await h.call('get_item', { id: epicId, run_id: runId }));
      question = await ask(
        epicId,
        runId,
        { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
        'Confirm outcomes',
      );
    });
    expect(facts(id).verifier_pass_current).toBe(false);
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Confirm outcomes',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).verifier_pass_current).toBe(true);
  });

  it('keeps the pass for an ordinary owner question after approval', async () => {
    const { id, runId, owner } = await verifiedPlanningEpic();
    expect(facts(id).verifier_pass_current).toBe(true);
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const question = expectOk(
      await h.call('ask_owner', {
        id,
        run_id: runId,
        question: 'Which rollout order?',
        context: 'Choose the rollout order.',
        why_it_matters: 'The plan should reflect the choice.',
        options: options('Use approved order'),
        recommendation_reason: 'It matches the current plan.',
        gap: {
          kind: 'non_action',
          category: 'work_scope',
          choice: 'Use approved order.',
          boundary: 'Owner decides.',
        },
      }),
    ).structured.question_id as string;
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Use approved order',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).verifier_pass_current).toBe(true);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('approved');
  });

  it('keeps a pass stale when a covered ticket changes', async () => {
    const { id, tickets } = await verifiedPlanningEpic();
    expect(facts(id).verifier_pass_current).toBe(true);
    const version = (
      h.server.runtime.db.sqlite
        .prepare('SELECT version FROM items WHERE id = ?')
        .get(tickets[0]) as { version: number }
    ).version;
    expectOk(
      await h.call('update_item', {
        id: tickets[0],
        expected_version: version,
        outcome_md: 'Changed after the pass.',
      }),
    );
    expect(facts(id).verifier_pass_current).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('verify');
    expect(
      epicPlanningOf(
        h.server.runtime.db,
        h.server.runtime.db.sqlite.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow,
      )?.steps[3],
    ).toMatchObject({ state: 'blocked', reason: expect.stringContaining('stale') });
  });

  it('keeps a pass stale when a Build ticket is added after verification', async () => {
    const { id } = await verifiedPlanningEpic();
    expect(facts(id).verifier_pass_current).toBe(true);
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        epic: id,
        type: 'Implementation',
        title: 'Added after the pass',
        status: 'planning',
        outcome_md: 'Another bounded result.',
        acceptance: ['The additional result is proven.'],
        shared: 'none',
      }),
    );
    expect(facts(id).verifier_pass_current).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('verify');
  });

  it('returns to awaiting approval when an approved planning document changes', async () => {
    const { id, runId } = await verifiedPlanningEpic();
    expect(facts(id).verifier_pass_current).toBe(true);
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Changed approved spec',
        reopen_approval: true,
        reason: 'The approved outcome changed.',
        run_id: runId,
      }),
    );
    expect(facts(id).approval_current).toBe(false);
    expect(facts(id).verifier_pass_current).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('awaiting_approval');
  });
});

describe('DKT-304 legacy planning verification exit', () => {
  it('does not ready a legacy-marked epic without an owner approval record', async () => {
    const id = await epic();
    const db = h.server.runtime.db.sqlite;
    db.prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
    const runId = await lead(id);
    const documents: { name: string; document_version_id: string }[] = [];
    for (const name of ['spec.md', 'plan.md']) {
      const result = expectOk(
        await h.call('put_document', {
          item_id: id,
          name,
          kind: 'planning',
          content_text: `# Legacy ${name}`,
          run_id: runId,
        }),
      );
      documents.push({
        name,
        document_version_id: result.structured.document_version_id as string,
      });
    }
    const tickets: string[] = [];
    for (const type of ['Implementation', 'Bug']) {
      const ticket = (
        expectOk(
          await h.call('create_item', {
            project: 'RCP',
            epic: id,
            type,
            title: `Legacy ${type} child`,
            status: 'planning',
            outcome_md: 'Deliver the approved scope.',
            acceptance:
              type === 'Bug'
                ? ['The result is proven.', 'Regression test: legacy-bug.test.ts']
                : ['The result is proven.'],
            shared: 'none',
          }),
        ).structured.item as { id: string }
      ).id;
      tickets.push(ticket);
      if (type === 'Bug')
        expectOk(
          await h.call('set_checks', {
            id: ticket,
            checks: [{ text: 'Regression test: legacy-bug.test.ts' }],
          }),
        );
    }
    expect(
      db.prepare('SELECT count(*) AS n FROM planning_approvals WHERE epic_id = ?').get(id),
    ).toEqual({ n: 0 });
    const before = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as { planning_steps: { reason: string | null }[] };
    expect(before.planning_steps[3]?.reason).not.toContain('Move these shaped tickets');
    const page = (await (await h.server.request(`/api/items/${id}`)).json()) as {
      epic_planning: { steps: { reason: string | null }[] };
    };
    expect(page.epic_planning.steps[3]?.reason).not.toContain('Move these shaped tickets');
    expect(
      personWaitNextStep(
        h.server.runtime.db,
        { id, type: 'Epic', status: 'planning', epic_id: null },
        undefined,
        h.server.runtime.config,
      ),
    ).not.toContain('Move these shaped tickets');
    const verifier = expectOk(
      await h.call('start_run', { id, parent_run_id: runId, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id: verifier,
          text: 'Legacy plan and both Build tickets checked.',
          readiness: 'pass',
          tickets,
        },
        h.b,
      ),
    );
    const statuses = () =>
      db
        .prepare(
          'SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
        )
        .all(JSON.stringify([id, ...tickets]));
    expect(statuses()).toEqual(
      [id, ...tickets].sort().map((ticket) => ({ id: ticket, status: 'planning' })),
    );
    expect(
      db.prepare('SELECT count(*) AS n FROM planning_approvals WHERE epic_id = ?').get(id),
    ).toEqual({ n: 0 });
    const state = evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect(state.substatus).toBe('clarify');
    expect(state.next_action).toContain('Confirm outcomes');
    const afterPass = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as { planning_steps: { reason: string | null }[] };
    expect(afterPass.planning_steps[0]?.reason).toContain('confirm the outcomes');
    expect(afterPass.planning_steps[3]?.reason).not.toContain('Move these shaped tickets');
    const owner = await ownerApi();
    const outcomesQuestion = await ask(
      id,
      runId,
      { kind: 'confirm_outcomes', outcomes: 'Deliver the approved scope.' },
      'Confirm outcomes',
    );
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }).next_owner,
    ).toBe('owner');
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: outcomesQuestion,
            option: 'Confirm outcomes',
          }),
        )
      ).status,
    ).toBe(200);
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const setQuestion = await ask(
      id,
      runId,
      { kind: 'approve_planning_set', documents },
      'Approve planning set',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: setQuestion,
            option: 'Approve planning set',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).approval_current).toBe(true);
    expect(statuses()).toEqual(
      [id, ...tickets].sort().map((ticket) => ({ id: ticket, status: 'planning' })),
    );
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id: verifier,
          text: 'Rechecked current approved plan and both Build tickets.',
          readiness: 'pass',
          tickets,
        },
        h.b,
      ),
    );
    expect(statuses()).toEqual(
      [id, ...tickets].sort().map((ticket) => ({ id: ticket, status: 'ready' })),
    );
  });

  it('readies a legacy-marked epic with current engine approval rows from one verifier pass', async () => {
    const { id, tickets } = await verifiedPlanningEpic(true, async (epicId) => {
      h.server.runtime.db.sqlite
        .prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)')
        .run(epicId);
    });
    expect(facts(id).approval_current).toBe(true);
    expect(
      h.server.runtime.db.sqlite
        .prepare(
          'SELECT id, status FROM items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
        )
        .all(JSON.stringify([id, ...tickets])),
    ).toEqual([id, ...tickets].sort().map((ticket) => ({ id: ticket, status: 'ready' })));
  });
});

describe('DKT-258 planning approval records', () => {
  it('confirms the maximum-length outcomes and keeps the full text in the owner question', async () => {
    const id = await epic();
    const runId = await lead(id);
    const owner = await ownerApi();
    const outcomes = 'O'.repeat(4000);
    const questionId = await ask(
      id,
      runId,
      { kind: 'confirm_outcomes', outcomes },
      'Confirm outcomes',
    );
    const answer = await owner(
      'POST',
      `/api/items/${id}/answer`,
      asRead(h.server.runtime.db.sqlite, {
        question_id: questionId,
        option: 'Confirm outcomes',
      }),
    );
    expect(answer.status).toBe(200);
    const row = h.server.runtime.db.sqlite
      .prepare(
        `SELECT d.decision_md, q.form
         FROM planning_approvals p
         JOIN decision_records d ON d.id = p.decision_id
         JOIN questions q ON q.id = p.question_id
         WHERE p.epic_id = ? AND p.kind = 'outcomes'`,
      )
      .get(id) as { decision_md: string; form: string };
    expect(row.decision_md.length).toBeLessThanOrEqual(4000);
    expect(row.decision_md).toContain(questionId);
    expect(row.decision_md).toContain('O'.repeat(100));
    expect(row.decision_md).toMatch(/… Full text in the question\.$/);
    expect(JSON.parse(row.form).form.outcomes).toBe(outcomes);
  });

  it('approves 50 planning documents with full version pins and a bounded decision', async () => {
    const id = await epic();
    const runId = await lead(id);
    const owner = await ownerApi();
    const outcomesQuestion = await ask(
      id,
      runId,
      { kind: 'confirm_outcomes', outcomes: 'Ship the plan.' },
      'Confirm outcomes',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: outcomesQuestion,
            option: 'Confirm outcomes',
          }),
        )
      ).status,
    ).toBe(200);
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const names = [
      'spec.md',
      'plan.md',
      ...Array.from(
        { length: 48 },
        (_, i) => `prototype-${String(i).padStart(2, '0')}-${'x'.repeat(98)}.html`,
      ),
    ];
    const documents = [] as { name: string; document_version_id: string }[];
    for (const name of names) {
      const result = expectOk(
        await h.call('put_document', {
          item_id: id,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: runId,
        }),
      );
      documents.push({
        name,
        document_version_id: result.structured.document_version_id as string,
      });
    }
    const questionId = await ask(
      id,
      runId,
      { kind: 'approve_planning_set', documents },
      'Approve planning set',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: questionId,
            option: 'Approve planning set',
          }),
        )
      ).status,
    ).toBe(200);
    const row = h.server.runtime.db.sqlite
      .prepare(
        `SELECT d.decision_md, p.documents_json
         FROM planning_approvals p
         JOIN decision_records d ON d.id = p.decision_id
         WHERE p.epic_id = ? AND p.kind = 'set'`,
      )
      .get(id) as { decision_md: string; documents_json: string };
    expect(row.decision_md.length).toBeLessThanOrEqual(4000);
    expect(row.decision_md).toContain(questionId);
    expect(row.decision_md).toContain('plan.md');
    expect(row.decision_md).toMatch(/\+\d+ more \(full list in question\)\.$/);
    expect(JSON.parse(row.documents_json)).toEqual(
      [...documents].sort((a, b) => a.name.localeCompare(b.name)),
    );
  });

  it('rejects outcomes beyond the form limit when asked, before creating an owner question', async () => {
    const id = await epic();
    const runId = await lead(id);
    const result = await h.call('ask_owner', {
      id,
      run_id: runId,
      question: 'Do you confirm these outcomes?',
      context: 'The planner has written the outcomes.',
      why_it_matters: 'The work must follow your confirmed outcomes.',
      options: options('Confirm outcomes'),
      recommendation_reason: 'The outcomes match the plan.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Confirm outcomes.',
        boundary: 'Only the owner decides.',
      },
      form: { kind: 'confirm_outcomes', outcomes: 'O'.repeat(4001) },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('4000');
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT count(*) AS n FROM questions WHERE item_id = ?')
        .get(id),
    ).toEqual({ n: 0 });
  });

  it('uses exact approved version pins without treating an older cohort marker as approval', async () => {
    const older = await epic();
    const planned = await epic();
    const db = h.server.runtime.db.sqlite;
    db.prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(older);
    const before = facts(older);
    expect(before.owner_outcomes_confirmed).toBe(false);
    expect(before.legacy_planning_cohort).toBe(true);
    expect(before.planning_set_submitted).toBe(false);

    for (const decision of ['dec_outcomes', 'dec_set']) {
      db.prepare(
        `INSERT INTO decision_records
          (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, created_at, updated_at)
         VALUES (?, 'RCP', 'epic', ?, 'Planning approval', 'Approved by the owner', 'owner', 'owner', ?, ?)`,
      ).run(decision, planned, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');
    }
    db.prepare(
      `INSERT INTO questions (id, item_id, text, asked_by, answer, answered_at, created_at, updated_at)
      VALUES (?, ?, 'Planning approval?', 'planner', 'Yes', ?, ?, ?)`,
    ).run(
      'q_planning_outcomes',
      planned,
      '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
    );
    db.prepare(
      `INSERT INTO questions (id, item_id, text, asked_by, answer, answered_at, created_at, updated_at)
      VALUES (?, ?, 'Planning approval?', 'planner', 'Yes', ?, ?, ?)`,
    ).run(
      'q_planning_set',
      planned,
      '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
    );

    db.prepare(
      `INSERT INTO planning_approvals
        (id, epic_id, kind, question_id, documents_json, decision_id, approved_at, created_at, updated_at)
       VALUES (?, ?, 'outcomes', 'q_planning_outcomes', '[]', ?, ?, ?, ?),
              (?, ?, 'set', 'q_planning_set', ?, ?, ?, ?, ?)`,
    ).run(
      'pap_outcomes',
      planned,
      'dec_outcomes',
      '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z',
      'pap_set',
      planned,
      JSON.stringify([
        { name: 'spec.md', document_version_id: 'dv_spec_v1' },
        { name: 'plan.md', document_version_id: 'dv_plan_v2' },
        { name: 'prototype.html', document_version_id: 'dv_proto_v3' },
      ]),
      'dec_set',
      '2026-12-04T00:01:00.000Z',
      '2026-12-04T00:01:00.000Z',
      '2026-12-04T00:01:00.000Z',
    );

    const approved = facts(planned);
    expect(approved.owner_outcomes_confirmed).toBe(true);
    expect(approved.planning_set_submitted).toBe(true);
    expect(approved.planning_set_approved).toBe(true);
    expect(approved.approval_current).toBe(false);
    expect(factEvidence(h.server.runtime.db, planned, 'planning_set_approved')).toContain(
      'dv_plan_v2',
    );
    expect(facts(older).owner_outcomes_confirmed).toBe(before.owner_outcomes_confirmed);
  });

  it('keeps newly planned epics in clarify until the owner confirms outcomes', async () => {
    const id = await epic();
    await lead(id);
    expect(facts(id).owner_outcomes_confirmed).toBe(false);
    expect(facts(id).planning_set_submitted).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('clarify');
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT value FROM workflow_meta WHERE key = ?')
        .get('planning_approval_cutover_seq'),
    ).toBeDefined();
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT 1 FROM planning_approval_legacy_epics WHERE epic_id = ?')
        .get(id),
    ).toBeUndefined();
  });

  it('refuses planning-set submission until the owner has confirmed outcomes', async () => {
    const id = await epic();
    const runId = await lead(id);
    const docs = [
      { name: 'spec.md', document_version_id: 'dv_fakeSpec' },
      { name: 'plan.md', document_version_id: 'dv_fakePlan' },
    ];
    const result = await h.call('ask_owner', {
      id,
      run_id: runId,
      question: 'Do you approve this planning set?',
      context: 'The planner has prepared a spec and plan.',
      why_it_matters: 'Build must follow your approved versions.',
      options: options('Approve planning set'),
      recommendation_reason: 'The documents match the expected outcome.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve planning.',
        boundary: 'Owner decision.',
      },
      form: { kind: 'approve_planning_set', documents: docs },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('clarify_incomplete');
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT count(*) AS n FROM planning_approvals WHERE epic_id = ?')
        .get(id),
    ).toEqual({ n: 0 });
  });

  it('does not deduplicate an open question with different outcomes', async () => {
    const id = await epic();
    const runId = await lead(id);
    const first = await ask(
      id,
      runId,
      { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
      'Confirm outcomes',
    );
    const changed = await h.call('ask_owner', {
      id,
      run_id: runId,
      question: 'Do you approve this planning record?',
      context: 'The planner has prepared the next planning record.',
      why_it_matters: 'The work must follow your chosen outcome and approved plan.',
      options: options('Confirm outcomes'),
      recommendation_reason: 'The record follows the questions you already answered.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve the planning record.',
        boundary: 'Only the owner decides.',
      },
      form: { kind: 'confirm_outcomes', outcomes: 'Ship a different board.' },
    });
    expect(changed.isError).toBe(true);
    expect(JSON.stringify(changed)).toContain('already has an open question');
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT question_id FROM planning_approvals WHERE epic_id = ?')
        .get(id),
    ).toEqual({ question_id: first });
  });

  it('records owner-confirmed outcomes and a decision pinning spec, plan and prototype versions', async () => {
    const { id, documents } = await approvedPlanningEpic();
    expect(facts(id).owner_outcomes_confirmed).toBe(true);
    expect(facts(id).planning_set_submitted).toBe(true);
    const row = h.server.runtime.db.sqlite
      .prepare(
        "SELECT documents_json, decision_id FROM planning_approvals WHERE epic_id = ? AND kind = 'set'",
      )
      .get(id) as { documents_json: string; decision_id: string };
    expect(JSON.parse(row.documents_json)).toEqual(
      [...documents].sort((a, b) => a.name.localeCompare(b.name)),
    );
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT authority, scope_kind, scope_id FROM decision_records WHERE id = ?')
        .get(row.decision_id),
    ).toEqual({ authority: 'owner', scope_kind: 'epic', scope_id: id });
    expect(facts(id).approval_current).toBe(true);
    const plan = h.server.runtime.db.sqlite
      .prepare(
        `EXPLAIN QUERY PLAN SELECT p.id FROM planning_approvals p INDEXED BY planning_approvals_latest_kind
       WHERE p.epic_id = ? AND p.kind = 'set' ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
      )
      .all(id) as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('planning_approvals_latest_kind'))).toBe(true);
    expect(plan.some((row) => /SCAN (?:p|events)/.test(row.detail))).toBe(false);
    h.server.runtime.db.sqlite
      .prepare('UPDATE decision_records SET scope_id = ? WHERE id = ?')
      .run('RCP-999', row.decision_id);
    expect(facts(id).planning_set_approved).toBe(false);
  });

  it('reads only the latest approval per kind after many older rounds', async () => {
    const { id } = await approvedPlanningEpic();
    const db = h.server.runtime.db.sqlite;
    const insert = db.prepare(
      `INSERT INTO planning_approvals
       (id, epic_id, kind, documents_json, created_at, updated_at)
       VALUES (?, ?, ?, '[]', '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z')`,
    );
    db.transaction(() => {
      for (let n = 0; n < 500; n++) {
        insert.run(`pap_old_outcome_${n}`, id, 'outcomes');
        insert.run(`pap_old_set_${n}`, id, 'set');
      }
    })();
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM planning_approvals INDEXED BY planning_approvals_latest_kind
       WHERE epic_id = ? AND kind = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .all(id, 'set') as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('planning_approvals_latest_kind'))).toBe(true);
    const approvedPlan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM planning_approvals INDEXED BY planning_approvals_latest_approved_set
       WHERE epic_id = ? AND kind = 'set' AND approved_at IS NOT NULL
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .all(id) as { detail: string }[];
    expect(
      approvedPlan.some((row) => row.detail.includes('planning_approvals_latest_approved_set')),
    ).toBe(true);
    const original = db.prepare.bind(db);
    let latestGets = 0;
    const spy = vi.spyOn(db, 'prepare').mockImplementation((query: string) => {
      const statement = original(query);
      if (!query.includes('FROM planning_approvals p')) return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (property === 'all')
            return () => {
              throw new Error('Approval fact read loaded history');
            };
          if (property === 'get')
            return (...args: unknown[]) => {
              latestGets++;
              return Reflect.apply(target.get, target, args);
            };
          return Reflect.get(target, property);
        },
      }) as typeof statement;
    });
    try {
      expect(facts(id).approval_current).toBe(true);
      expect(latestGets).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('uses approval records in the old four-step planning display', async () => {
    const id = await epic();
    const runId = await lead(id);
    const owner = await ownerApi();
    const outcomesQuestion = await ask(
      id,
      runId,
      { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
      'Confirm outcomes',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: outcomesQuestion,
            option: 'Confirm outcomes',
          }),
        )
      ).status,
    ).toBe(200);
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const documents = [] as { name: string; document_version_id: string }[];
    for (const name of ['spec.md', 'plan.md']) {
      const result = expectOk(
        await h.call('put_document', {
          item_id: id,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: runId,
        }),
      );
      documents.push({
        name,
        document_version_id: result.structured.document_version_id as string,
      });
    }
    const steps = () => planningStepsOf(h.server.runtime.db, { id });
    expect(steps().find((step) => step.key === 'technical_plan')?.state).not.toBe('done');
    const setQuestion = await ask(
      id,
      runId,
      { kind: 'approve_planning_set', documents },
      'Approve planning set',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: setQuestion,
            option: 'Approve planning set',
          }),
        )
      ).status,
    ).toBe(200);
    expect(steps().find((step) => step.key === 'technical_plan')?.state).toBe('done');
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Revised spec',
        reopen_approval: true,
        reason: 'The approved plan needs a design revision.',
        run_id: runId,
      }),
    );
    expect(steps().find((step) => step.key === 'technical_plan')?.state).not.toBe('done');
  });

  it('invalidates an approved spec and puts a capped changed-lines diff in the next owner form', async () => {
    const { id, runId, owner, documents } = await approvedPlanningEpic();
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const changed = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: `# spec.md\n${'Changed line\n'.repeat(800)}`,
        reopen_approval: true,
        reason: 'The approved spec needs a design revision.',
        run_id: runId,
      }),
    ).structured.document_version_id as string;
    expect(facts(id).planning_set_approved).toBe(true);
    expect(facts(id).approval_current).toBe(false);
    const invalidated = h.server.runtime.db.sqlite
      .prepare("SELECT invalidated_at FROM planning_approvals WHERE epic_id = ? AND kind = 'set'")
      .get(id) as { invalidated_at: string | null };
    expect(invalidated.invalidated_at).not.toBeNull();
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('awaiting_approval');
    const next = documents.map((doc) =>
      doc.name === 'spec.md' ? { ...doc, document_version_id: changed } : doc,
    );
    const question = await ask(
      id,
      runId,
      { kind: 'approve_planning_set', documents: next },
      'Approve planning set',
    );
    const item = (await owner('GET', `/api/items/${id}`)).body;
    const form = item.question_form as { form: { diff: string; full_versions: { url: string }[] } };
    expect(form.form.diff).toContain('Changed line');
    expect(form.form.diff.length).toBeLessThanOrEqual(4000);
    expect(
      form.form.full_versions.some((link) => link.url.includes(documents[0]!.document_version_id)),
    ).toBe(true);
    expect(question).toMatch(/^q_/);
  });

  it('keeps a Build epic building and shows one owner wait after its approved plan changes', async () => {
    const { id, runId } = await approvedPlanningEpic();
    const db = h.server.runtime.db.sqlite;
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    db.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    const before = evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
    expect(before.substatus).toBe('building');
    expect(before.flags.owner_waits).toBe(0);
    expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'plan.md',
        kind: 'planning',
        content_text: '# Revised plan',
        reopen_approval: true,
        reason: 'The approved plan needs a design revision.',
        run_id: runId,
      }),
    );
    const after = evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
    expect(after.substatus).toBe('building');
    expect(after.flags.owner_waits).toBe(1);
  });

  it('re-approval of current versions clears the owner wait and restores current approval', async () => {
    const { id, runId, owner, documents } = await approvedPlanningEpic();
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const version = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'prototype.html',
        kind: 'planning',
        content_text: '<h1>New prototype</h1>',
        reopen_approval: true,
        reason: 'The approved prototype needs a design revision.',
        run_id: runId,
      }),
    ).structured.document_version_id as string;
    expect(facts(id).approval_current).toBe(false);
    const next = documents.map((doc) =>
      doc.name === 'prototype.html' ? { ...doc, document_version_id: version } : doc,
    );
    const question = await ask(
      id,
      runId,
      { kind: 'approve_planning_set', documents: next },
      'Approve planning set',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Approve planning set',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).approval_current).toBe(true);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).flags.owner_waits,
    ).toBe(0);
  });

  it('an owner undo removes the approval decision and makes its set unapproved', async () => {
    const { id, owner, approvalMutation } = await approvedPlanningEpic();
    expect(facts(id).approval_current).toBe(true);
    const undone = await owner('POST', `/api/mutations/${approvalMutation}/undo`);
    expect(undone.status).toBe(200);
    expect(facts(id).planning_set_approved).toBe(false);
    expect(facts(id).approval_current).toBe(false);
  });

  it('keeps approval reads pure across item, context, search and digest', async () => {
    const { id } = await approvedPlanningEpic();
    const sql = h.server.runtime.db.sqlite;
    const changes = () => (sql.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = changes();
    for (const [tool, args] of [
      ['get_item', { id }],
      ['get_context', { id, budget: 'small' }],
      ['search_items', { project: 'RCP', limit: 50 }],
      ['get_digest', { project: 'RCP' }],
    ] as const)
      expectOk(await h.call(tool, args));
    expect(changes()).toBe(before);
    expect(facts(id).approval_current).toBe(true);
  });

  it('does not inherit approvals from an import and removes approvals on project delete', async () => {
    const { id, owner } = await approvedPlanningEpic();
    const sql = h.server.runtime.db.sqlite;
    sql.prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
    // An imported row with no linked, answered owner question cannot approve an epic.
    sql.prepare('UPDATE planning_approvals SET question_id = NULL WHERE epic_id = ?').run(id);
    expect(facts(id).owner_outcomes_confirmed).toBe(false);
    expect(facts(id).planning_set_approved).toBe(false);
    const deleted = await owner('DELETE', '/api/projects/RCP', { confirm_key: 'RCP' });
    expect(deleted.status).toBe(200);
    expect(
      sql.prepare('SELECT count(*) AS n FROM planning_approvals WHERE epic_id = ?').get(id),
    ).toEqual({ n: 0 });
    expect(
      sql
        .prepare('SELECT count(*) AS n FROM planning_approval_legacy_epics WHERE epic_id = ?')
        .get(id),
    ).toEqual({ n: 0 });
  });

  it('an agent API request cannot answer its own approval question', async () => {
    const id = await epic();
    const runId = await lead(id);
    const question = await ask(
      id,
      runId,
      { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
      'Confirm outcomes',
    );
    const response = await h.server.app.request(`${ORIGIN}/api/items/${id}/answer`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(
        asRead(h.server.runtime.db.sqlite, { question_id: question, option: 'Confirm outcomes' }),
      ),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(facts(id).owner_outcomes_confirmed).toBe(false);
  });

  it('a changes-requested answer returns the planning loop to shaping', async () => {
    const { id, runId, owner, documents } = await approvedPlanningEpic();
    expectOk(await h.call('get_item', { id, run_id: runId }));
    const changed = expectOk(
      await h.call('put_document', {
        item_id: id,
        name: 'spec.md',
        kind: 'planning',
        content_text: '# Different scope',
        reopen_approval: true,
        reason: 'The approved scope changed.',
        run_id: runId,
      }),
    ).structured.document_version_id as string;
    const next = documents.map((doc) =>
      doc.name === 'spec.md' ? { ...doc, document_version_id: changed } : doc,
    );
    const question = await ask(
      id,
      runId,
      { kind: 'approve_planning_set', documents: next },
      'Approve planning set',
    );
    expect(
      (
        await owner(
          'POST',
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: question,
            option: 'Request changes',
          }),
        )
      ).status,
    ).toBe(200);
    expect(facts(id).planning_set_submitted).toBe(false);
    expect(
      evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('shaping');
  });

  it('cannot confirm outcomes without an answered owner question on the epic', async () => {
    const { id } = await approvedPlanningEpic();
    h.server.runtime.db.sqlite.prepare('DELETE FROM questions WHERE item_id = ?').run(id);
    expect(facts(id).owner_outcomes_confirmed).toBe(false);
  });
});
