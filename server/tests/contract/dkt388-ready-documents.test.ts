import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(() => h.close());

const db = () => h.server.runtime.db.sqlite;
const storedStatus = (id: string) =>
  (db().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
function reconcile() {
  let after = '';
  for (let batch = 0; batch < 20; batch++) {
    const result = reconcileWorkflowBatch(h.server.runtime, { after, limit: 25 });
    if (result.complete) return;
    after = result.after;
  }
  throw new Error('workflow reconciliation did not complete');
}

async function approve(
  epic: string,
  run_id: string,
  form: Record<string, unknown>,
  option: string,
) {
  const question_id = expectOk(
    await h.call('ask_owner', {
      id: epic,
      run_id,
      question: 'Approve this planning record?',
      context: 'The producer has prepared the planning record.',
      why_it_matters: 'The Build tickets need an approved plan.',
      options: [
        {
          label: option,
          description: 'Confirm this planning record.',
          consequences: 'Planning can continue.',
          recommended: true,
        },
        {
          label: 'Request changes',
          description: 'Send the planning record back.',
          consequences: 'Planning stays open.',
        },
      ],
      recommendation_reason: 'The record follows the confirmed outcome.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve the planning record.',
        boundary: 'Only the owner decides.',
      },
      form,
    }),
  ).structured.question_id as string;
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const response = await h.server.app.request(`${ORIGIN}/api/items/${epic}/answer`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify(asRead(h.server.runtime.db.sqlite, { question_id, option })),
  });
  expect(response.status).toBe(200);
  expectOk(await h.call('get_item', { id: epic, run_id }));
}

async function readyEpic() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'GF-302 planning freeze',
        status: 'planning',
        outcome_md: 'Ship the frozen plan.',
        acceptance: ['Build tickets remain claimable.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  await approve(
    epic,
    lead,
    { kind: 'confirm_outcomes', outcomes: 'Ship the frozen plan.' },
    'Confirm outcomes',
  );
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md']) {
    const version = expectOk(
      await h.call('put_document', {
        item_id: epic,
        name,
        kind: 'planning',
        content_text: `# ${name}`,
        run_id: lead,
      }),
    ).structured.document_version_id as string;
    documents.push({ name, document_version_id: version });
  }
  await approve(epic, lead, { kind: 'approve_planning_set', documents }, 'Approve planning set');
  const child = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        epic,
        title: 'Frozen Build ticket',
        status: 'planning',
        outcome_md: 'Build the frozen slice.',
        acceptance: ['The slice passes its checks.'],
        shared: 'none',
        estimate: { build: 1, review: 1, land: 1 },
      }),
    ).structured.item as { id: string }
  ).id;
  const verifier = expectOk(
    await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  expectOk(
    await h.call(
      'add_note',
      {
        id: epic,
        run_id: verifier,
        text: 'Frozen set checked.',
        readiness: 'pass',
        tickets: [child],
      },
      h.b,
    ),
  );
  expect(storedStatus(epic)).toBe('ready');
  expect(storedStatus(child)).toBe('ready');
  return { epic, child };
}

describe('DKT-388 Ready child documents', () => {
  it.each(['task-contract.md', 'freeze-proof.md', 'execution-notes.md'])(
    'keeps a GF-302 epic Ready when a child receives %s, then admits the claim',
    async (name) => {
      const { epic, child } = await readyEpic();
      const before = db()
        .prepare(
          'SELECT last_shape_change_seq AS seq FROM workflow_event_summary WHERE item_id = ?',
        )
        .get(child) as { seq: number };
      expectOk(
        await h.call('put_document', {
          item_id: child,
          name,
          kind: 'planning',
          content_text: '# Execution contract\nThe frozen outcome is unchanged.',
        }),
      );
      const event = db()
        .prepare(
          "SELECT data FROM events WHERE item_id = ? AND type = 'document.added' ORDER BY seq DESC LIMIT 1",
        )
        .get(child) as { data: string };
      expect(JSON.parse(event.data)).toMatchObject({ readiness_shape_change: false });
      expect(
        db()
          .prepare(
            'SELECT last_shape_change_seq AS seq FROM workflow_event_summary WHERE item_id = ?',
          )
          .get(child),
      ).toEqual(before);
      reconcile();
      expect(storedStatus(epic)).toBe('ready');
      expect(storedStatus(child)).toBe('ready');
      expectOk(await h.call('claim_lead', { id: child, agent_label: 'implementer' }));
    },
  );

  it.each([
    ['outcome', 'outcome_md'],
    ['acceptance', 'acceptance'],
    ['shared parts', 'shared'],
  ])('still voids readiness after a change to %s and names its time', async (label, field) => {
    const { epic, child } = await readyEpic();
    if (field === 'shared') {
      expectOk(
        await h.call('declare_shared_changes', {
          id: child,
          changes: [{ part: 'file:synthetic-readiness', change: 'change' }],
          new_parts: [{ key: 'file:synthetic-readiness', paths: ['src/readiness.ts'] }],
        }),
      );
    } else {
      const version = (
        db().prepare('SELECT version FROM items WHERE id = ?').get(child) as { version: number }
      ).version;
      expectOk(
        await h.call('update_item', {
          id: child,
          expected_version: version,
          ...(field === 'outcome_md'
            ? { outcome_md: 'A different deliverable.' }
            : { acceptance: ['The changed criterion passes.'] }),
        }),
      );
    }
    const change = db()
      .prepare('SELECT at FROM events WHERE item_id = ? ORDER BY seq DESC LIMIT 1')
      .get(child) as { at: string };
    reconcile();
    expect(storedStatus(epic)).toBe('planning');
    const error = expectToolError(
      await h.call('claim_lead', { id: child, agent_label: 'implementer' }),
      'epic_not_ready',
    );
    expect(error.message).toContain(label);
    expect(error.message).toContain(change.at);
  });
});
