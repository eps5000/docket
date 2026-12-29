import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EPIC_CLEAR_PIN_LABEL, TICKET_CLEAR_PIN_LABEL } from '@docket/shared';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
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

async function reapprove(epic: string, owner: Awaited<ReturnType<typeof ownerApi>>) {
  const runId = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer-again' }))
    .structured.run_id as string;
  expectOk(await h.call('get_item', { id: epic, run_id: runId }));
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
        asRead(sql(), { question_id: outcomes, option: 'Confirm outcomes' }),
      )
    ).status,
  ).toBe(200);
  expectOk(await h.call('get_item', { id: epic, run_id: runId }));
  const documents = sql()
    .prepare(
      `SELECT d.name, v.id AS document_version_id FROM documents d
       JOIN document_versions v ON v.document_id = d.id
       WHERE d.item_id = ? AND d.kind = 'planning'
         AND v.version_no = (SELECT max(version_no) FROM document_versions WHERE document_id = d.id)
       ORDER BY d.name`,
    )
    .all(epic) as { name: string; document_version_id: string }[];
  const question = await ask(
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
          question_id: question,
          option: 'Approve planning set',
        }),
      )
    ).status,
  ).toBe(200);
  return runId;
}

function pin(epic: string, at: string) {
  sql()
    .prepare(
      "UPDATE items SET status_pin = 'planning', status_pin_at = ?, status_pin_by = 'owner' WHERE id = ?",
    )
    .run(at, epic);
}

function inboxMoveAt(epic: string): string {
  return (
    sql()
      .prepare(
        `SELECT at FROM events WHERE item_id = ? AND type = 'item.status_changed'
         AND json_extract(data, '$.status.old') = 'inbox'
         AND json_extract(data, '$.status.new') = 'planning' ORDER BY seq DESC LIMIT 1`,
      )
      .get(epic) as { at: string }
  ).at;
}

describe('DKT-669 epic Ready after a hand Planning move', () => {
  it('keeps a hand-moved epic with no planning request or documents in Planning through reconciliation', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Planning has not started',
          status: 'inbox',
          outcome_md: 'A future result.',
          acceptance: ['The future result works.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const owner = await ownerApi();
    expect(
      (
        await owner('PATCH', `/api/items/${epic}`, {
          expected_version: row(epic).version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: null });
    for (const reason of ['periodic', 'periodic', 'startup'] as const) {
      reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25, reason });
      expect(row(epic)).toMatchObject({ status: 'planning', status_pin: null });
    }
  });

  it('refuses an old-client Ready request with the missing planning step', async () => {
    const { epic, owner } = await plannedEpic();
    const response = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('readiness');
    expect(row(epic).status).toBe('planning');
  });

  it('reaches Ready with its checked Planning ticket after the independent pass', async () => {
    const { epic, ticket, runId } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    expect(row(epic)).toMatchObject({ status: 'ready', status_pin: null });
    expect(row(ticket).status).toBe('ready');
  });

  it('does not move a ticket added after the readiness pass', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    expect(row(epic).status).toBe('planning');
    const late = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic,
          type: 'Implementation',
          title: 'Later Build slice',
          status: 'planning',
          outcome_md: 'Build the added scope.',
          acceptance: ['The scope is built.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    const response = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain(late);
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
    expect(row(late).status).toBe('planning');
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

  it('moves checked Planning tickets with an epic when its pin is cleared', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    expect(row(epic).status).toBe('planning');
    expect((await owner('DELETE', `/api/items/${epic}/status-pin`)).status).toBe(200);
    expect(row(epic).status).toBe('ready');
    expect(row(ticket).status).toBe('ready');
  });

  it('moves checked unlabeled tickets with a labeled epic and undoes both together', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    expectOk(await h.call('upsert_label', { project: 'RCP', name: 'ready-batch' }));
    expectOk(
      await h.call('update_item', {
        id: epic,
        expected_version: row(epic).version,
        add_labels: ['ready-batch'],
        run_id: runId,
      }),
    );
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    expect(row(epic).status).toBe('planning');
    const moved = await owner('POST', '/api/labels/RCP/ready-batch/move-to-ready');
    expect(moved.status).toBe(200);
    expect(row(epic).status).toBe('ready');
    expect(row(ticket).status).toBe('ready');
    expect(
      (await owner('POST', `/api/mutations/${String(moved.body.mutation_id)}/undo`)).status,
    ).toBe(200);
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
  });

  it('refuses Ready by label before writing when an unlabeled child lacks its estimate', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    expectOk(await h.call('upsert_label', { project: 'RCP', name: 'ready-batch' }));
    expectOk(
      await h.call('update_item', {
        id: epic,
        expected_version: row(epic).version,
        add_labels: ['ready-batch'],
        run_id: runId,
      }),
    );
    sql().prepare('UPDATE items SET estimate_gate = 1, estimate = NULL WHERE id = ?').run(ticket);
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    const refused = await owner('POST', '/api/labels/RCP/ready-batch/move-to-ready');
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain(ticket);
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
  });

  it('refuses owner Ready when a checked unheld ticket lacks its estimate', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    sql().prepare('UPDATE items SET estimate_gate = 1, estimate = NULL WHERE id = ?').run(ticket);
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    const refused = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain(ticket);
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
  });

  it('refuses Clear pin while a checked ticket lacks its estimate', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    sql().prepare('UPDATE items SET estimate_gate = 1, estimate = NULL WHERE id = ?').run(ticket);
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    const refused = await owner('DELETE', `/api/items/${epic}/status-pin`);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain(ticket);
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: 'planning' });
    expect(row(ticket).status).toBe('planning');
  });

  it('applies the same child move when the owner calls setStatus directly', async () => {
    const { epic, ticket, runId } = await plannedEpic();
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h.server.runtime.services.items.setStatus(w, { id: epic, status: 'ready' }),
    );
    expect(row(epic).status).toBe('ready');
    expect(row(ticket).status).toBe('ready');
  });

  it('does not move an unheld unestimated child when an independent pass reaches the engine', async () => {
    const { epic, ticket, runId } = await plannedEpic();
    sql().prepare('UPDATE items SET estimate_gate = 1, estimate = NULL WHERE id = ?').run(ticket);
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: runId, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const result = await h.call(
      'add_note',
      {
        id: epic,
        run_id: verifier,
        text: 'Current plan and ticket checked.',
        readiness: 'pass',
        tickets: [ticket],
      },
      h.b,
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain(ticket);
    expect(JSON.stringify(result)).toContain('estimate');
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
  });

  it('refuses a readiness pass for a checked ticket with a missing knock-on and names it', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        run_id: runId,
        changes: [{ part: AGENT_KEY, change: 'change' }],
        new_parts: [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
      }),
    );
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: runId, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const refused = await h.call(
      'add_note',
      {
        id: epic,
        run_id: verifier,
        text: 'The missing knock-on blocks this check.',
        readiness: 'pass',
        tickets: [ticket],
      },
      h.b,
    );
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain(ticket);
    expect(JSON.stringify(refused)).toContain('Missing computed knock-ons');
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
    const ownerRefused = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
      override_reason: 'Owner accepted the missing knock-on.',
    });
    expect(ownerRefused.status).toBe(400);
    expect(JSON.stringify(ownerRefused.body)).toContain('readiness');
  });

  it('refuses owner override when a missing knock-on makes the prior pass stale', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    expectOk(
      await h.call('declare_shared_changes', {
        id: ticket,
        run_id: runId,
        changes: [{ part: AGENT_KEY, change: 'change' }],
        new_parts: [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
      }),
    );
    const refused = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
      override_reason: 'Owner accepted the missing knock-on.',
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('Readiness is stale');
    expect(row(epic).status).toBe('planning');
    expect(row(ticket).status).toBe('planning');
  });

  it('keeps an unchecked child moved Inbox to Planning in a Ready epic without a pin', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    expect(row(epic).status).toBe('ready');
    const child = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic,
          type: 'Implementation',
          title: 'New unchecked child',
          status: 'inbox',
          outcome_md: 'Build the new piece.',
          acceptance: ['It works.'],
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    expect(
      (
        await owner('PATCH', `/api/items/${child}`, {
          expected_version: row(child).version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    expect(row(child)).toMatchObject({ status: 'planning', status_pin: null });
    reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25, reason: 'periodic' });
    expect(row(child)).toMatchObject({ status: 'planning', status_pin: null });
  });

  it('frees an old Inbox-to-Planning pin only when its owner event matches', async () => {
    const { epic, ticket, runId } = await plannedEpic();
    pin(epic, inboxMoveAt(epic));
    await passReadiness(epic, ticket, runId);
    expect(row(epic)).toMatchObject({ status: 'ready', status_pin: null });
    expect(row(ticket).status).toBe('ready');
  });

  it('releases a proven routine pin during startup reconciliation', async () => {
    const { epic } = await plannedEpic();
    pin(epic, inboxMoveAt(epic));
    reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25, reason: 'startup' });
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: null });
  });

  it('keeps an ambiguous Planning pin and names the owner action', async () => {
    const { epic, ticket, runId } = await plannedEpic();
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: 'planning' });
    const state = evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect(state.next_action).toContain('held in Planning by the owner');
    expect(state.next_action).toContain(EPIC_CLEAR_PIN_LABEL);
    expect(state.next_action).toContain('by the owner');
  });

  it('counts exact routine and ambiguous legacy pins read-only on fixtures', async () => {
    const first = await plannedEpic();
    const second = await plannedEpic();
    pin(first.epic, inboxMoveAt(first.epic));
    pin(second.epic, '2020-01-01T00:00:00.000Z');
    const counts = sql()
      .prepare(
        `
      WITH candidates AS (
        SELECT i.id, i.status_pin_at,
          (SELECT e.seq FROM events e WHERE e.item_id = i.id
             AND e.type = 'item.status_changed' AND e.actor_kind = 'owner'
             AND e.at = i.status_pin_at
             AND json_extract(e.data, '$.status.old') = 'inbox'
             AND json_extract(e.data, '$.status.new') = 'planning'
             ORDER BY e.seq DESC LIMIT 1) AS move_seq
        FROM items i WHERE i.type = 'Epic' AND i.status = 'planning'
          AND i.status_pin = 'planning' AND i.status_pin_by = 'owner'
      ), classified AS (
        SELECT id, CASE WHEN move_seq IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM events e WHERE e.item_id = candidates.id AND e.seq > move_seq
            AND (e.type = 'item.status_changed' OR
              (e.type = 'item.updated' AND (
                json_type(e.data, '$.changed.status_pin') IS NOT NULL OR
                EXISTS (SELECT 1 FROM json_each(json_extract(e.data, '$.fields'))
                  WHERE value = 'status_pin')
              )))
        ) THEN 'routine' ELSE 'held' END AS pin_class FROM candidates
      ) SELECT pin_class, count(*) AS n FROM classified GROUP BY pin_class ORDER BY pin_class
    `,
      )
      .all() as { pin_class: string; n: number }[];
    expect(counts).toEqual([
      { pin_class: 'held', n: 1 },
      { pin_class: 'routine', n: 1 },
    ]);
  });

  it('resets a returned epic approval without a pin, then readies it after reapproval and a new pass', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    expect(row(epic).status).toBe('ready');
    expect(
      (
        await owner('PATCH', `/api/items/${epic}`, {
          expected_version: row(epic).version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: null });
    const set = sql()
      .prepare(
        "SELECT invalidated_at FROM planning_approvals WHERE epic_id = ? AND kind = 'set' ORDER BY created_at DESC, id DESC LIMIT 1",
      )
      .get(epic) as { invalidated_at: string | null };
    expect(set.invalidated_at).not.toBeNull();
    const newRun = await reapprove(epic, owner);
    await passReadiness(epic, ticket, newRun);
    expect(row(epic)).toMatchObject({ status: 'ready', status_pin: null });
  });

  // DKT-547 clears the pin even without a document approval to end.
  // DKT-669 expected status_pin to remain 'planning'.
  it('leaves a returned epic unpinned when there was no document approval to end', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Grandfathered epic without planning approval',
          status: 'planning',
          outcome_md: 'The old work is kept.',
          acceptance: ['The old work remains.'],
        }),
      ).structured.item as { id: string }
    ).id;
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    const owner = await ownerApi();
    expect(
      (
        await owner('PATCH', `/api/items/${epic}`, {
          expected_version: row(epic).version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: null });
  });

  it('names a held child instead of moving it when the epic passes readiness again', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    await passReadiness(epic, ticket, runId);
    expect(
      (
        await owner('PATCH', `/api/items/${ticket}`, {
          expected_version: row(ticket).version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    expect(row(ticket)).toMatchObject({ status: 'planning', status_pin: 'planning' });
    expect(
      (
        await owner('PATCH', `/api/items/${epic}`, {
          expected_version: row(epic).version,
          status: 'planning',
        })
      ).status,
    ).toBe(200);
    const newRun = await reapprove(epic, owner);
    await passReadiness(epic, ticket, newRun);
    expect(row(epic).status).toBe('planning');
    const state = evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect(state.next_action).toContain(ticket);
    expect(state.next_action).toContain(TICKET_CLEAR_PIN_LABEL);
    expect(state.next_action).toContain('by the owner');
    const ticketState = evaluate(
      h.server.runtime.db,
      ticket,
      h.server.runtime.clock().toISOString(),
      {
        config: h.server.runtime.config,
      },
    );
    expect(ticketState.next_action).toContain(TICKET_CLEAR_PIN_LABEL);
    expect(ticketState.next_action).toContain('by the owner');
    const refused = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain(ticket);
    expect(row(ticket).status).toBe('planning');
  });

  it('undoes an owner Ready move for the epic and its checked ticket in one action', async () => {
    const { epic, ticket, runId, owner } = await plannedEpic();
    pin(epic, '2020-01-01T00:00:00.000Z');
    await passReadiness(epic, ticket, runId);
    const moved = await owner('PATCH', `/api/items/${epic}`, {
      expected_version: row(epic).version,
      status: 'ready',
    });
    expect(moved.status).toBe(200);
    expect(row(epic).status).toBe('ready');
    expect(row(ticket).status).toBe('ready');
    expect(
      (await owner('POST', `/api/mutations/${String(moved.body.mutation_id)}/undo`)).status,
    ).toBe(200);
    expect(row(epic)).toMatchObject({ status: 'planning', status_pin: 'planning' });
    expect(row(ticket).status).toBe('planning');
  });
});
