/** DKT-184 / DKT-151 SC-002: one epic from the owner's planning request to close. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.workflow', args: {} }, (w) =>
    saveWorkflowEdit(w, {
      project: 'RCP',
      content_md:
        '# Workflow\n\n## Switches\n- Ready authority: producer\n- Solo mode: off\n- Epic run cap: 4\n',
      note: null,
      author: 'owner',
      how: 'You saved',
    }),
  );
});
afterEach(() => h.close());

const db = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (db().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const version = (id: string) =>
  (db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;
const runs = () => (db().prepare('SELECT count(*) AS n FROM runs').get() as { n: number }).n;
const children = (epic: string) =>
  db().prepare('SELECT id, type FROM items WHERE epic_id = ? ORDER BY id').all(epic) as {
    id: string;
    type: string;
  }[];
const ownerStatus = (id: string, to: 'ready' | 'progress') =>
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test.status', args: {} }, (w) =>
    h.server.runtime.services.items.setStatus(w, { id, status: to }),
  );
const planningOptions = (yes: string) => [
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
async function approvePlanningForm(
  epic: string,
  run_id: string,
  form: Record<string, unknown>,
  option: string,
) {
  const question = expectOk(
    await h.call('ask_owner', {
      id: epic,
      run_id,
      question: 'Does this planning record match your intent?',
      context: 'The planner prepared the next planning record.',
      why_it_matters: 'Build must follow the owner-approved plan.',
      options: planningOptions(option),
      recommendation_reason: 'The record matches the stated outcome.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve planning.',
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
  const answer = await h.server.app.request(`${ORIGIN}/api/items/${epic}/answer`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
    },
    body: JSON.stringify({ question_id: question, option }),
  });
  expect(answer.status).toBe(200);
  expectOk(await h.call('get_item', { id: epic, run_id }));
}

function expectOnlyPlannerTickets(epic: string, ticketIds: string[]) {
  const found = children(epic);
  expect(found.map((ticket) => ticket.id)).toEqual([...ticketIds].sort());
  expect(found.map((ticket) => ticket.type)).toEqual(ticketIds.map(() => 'Implementation'));
  expect(found.filter((ticket) => ticket.type === 'Release')).toEqual([]);
  expect(found.filter((ticket) => ['Design', 'Exploration'].includes(ticket.type))).toEqual([]);
}

describe('DKT-151 SC-002 epic journey', () => {
  it('plans on the epic and closes it without a planning or Release ticket or a pre-Ready start', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Synthetic end-to-end epic',
          status: 'inbox',
          outcome_md: 'Deliver the synthetic result.',
          acceptance: ['The synthetic result is delivered.'],
        }),
      ).structured.item as { id: string }
    ).id;

    // Start planning is an owner request, not an agent run or a planning ticket.
    const beforeRequestRuns = runs();
    const boot = await h.server.request('/api/bootstrap');
    const csrf = parseSetCookies(boot).docket_csrf!.value;
    const request = await h.server.request(`/api/items/${epic}/planning-request`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'sec-fetch-site': 'same-origin',
        cookie: `docket_csrf=${csrf}`,
        'x-docket-csrf': csrf,
      },
      body: JSON.stringify({ expected_version: version(epic), note: 'Plan this epic.' }),
    });
    expect(request.status).toBe(200);
    expect(status(epic)).toBe('planning');
    expect(runs()).toBe(beforeRequestRuns);
    expectOnlyPlannerTickets(epic, []); // checkpoint 1: after the request

    const producer = expectOk(
      await h.call('claim_lead', { id: epic, agent_label: 'journey-producer' }),
    ).structured.run_id as string;
    const picked = expectOk(await h.call('get_context', { id: epic, budget: 'small' })).structured
      .context as { planning_request: { picked_up_by: string } };
    expect(picked.planning_request.picked_up_by).toBe('journey-producer');

    // The planner and a separate verifier work beneath the epic run.
    const planner = expectOk(
      await h.call('start_run', {
        id: epic,
        parent_run_id: producer,
        agent_label: 'journey-planner',
      }),
    ).structured.run_id as string;
    await approvePlanningForm(
      epic,
      planner,
      { kind: 'confirm_outcomes', outcomes: 'Deliver the synthetic result.' },
      'Confirm outcomes',
    );
    const documents: { name: string; document_version_id: string }[] = [];
    for (const name of ['spec.md', 'plan.md']) {
      const result = expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}\n\nSynthetic plan.`,
          run_id: planner,
        }),
      );
      documents.push({
        name,
        document_version_id: result.structured.document_version_id as string,
      });
    }
    await approvePlanningForm(
      epic,
      planner,
      { kind: 'approve_planning_set', documents },
      'Approve planning set',
    );
    const ticketIds: string[] = [];
    for (const title of ['Build the first slice', 'Build the second slice']) {
      const ticket = expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title,
          epic,
          status: 'planning',
          outcome_md: 'Deliver the slice.',
          acceptance: ['The slice works.'],
          shared: 'none',
          run_id: planner,
        }),
      ).structured.item as { id: string; status: string };
      expect(ticket.status).toBe('planning');
      ticketIds.push(ticket.id);
    }
    expectOk(
      await h.call('finish_run', { run_id: planner, result: 'finished', summary: 'Planned.' }),
    );
    const verifier = expectOk(
      await h.call(
        'start_run',
        { id: epic, parent_run_id: producer, agent_label: 'journey-verifier' },
        h.b,
      ),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: verifier,
          text: 'Both slices are ready.',
          readiness: 'pass',
          tickets: ticketIds,
        },
        h.b,
      ),
    );
    expectOk(
      await h.call('finish_run', { run_id: verifier, result: 'finished', summary: 'Ready.' }, h.b),
    );
    for (const id of ticketIds) {
      expectOk(await h.call('set_status', { id, status: 'ready', run_id: producer }));
      expect(status(id)).toBe('ready');
    }
    // DKT-188: the epic verifier certifies the final ticket versions.
    const finalVerifier = expectOk(
      await h.call(
        'start_run',
        {
          id: epic,
          parent_run_id: producer,
          agent_label: 'journey-verifier-final',
        },
        h.b,
      ),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          run_id: finalVerifier,
          text: 'Final Ready versions checked.',
          readiness: 'pass',
          tickets: ticketIds,
        },
        h.b,
      ),
    );

    // The separate epic start gate is retired; the owner completes this
    // historical manual journey before dispatching Build workers.
    expect(status(ticketIds[0]!)).toBe('ready');
    expect(status(epic)).toBe('planning');

    ownerStatus(epic, 'ready');
    expect(status(epic)).toBe('ready');
    expectOnlyPlannerTickets(epic, ticketIds); // checkpoint 2: after the owner's Ready
    const firstRun = expectOk(
      await h.call('claim_lead', { id: ticketIds[0], agent_label: 'first-worker' }),
    ).structured.run_id as string;
    expectOk(
      await h.call('set_status', { id: ticketIds[0], status: 'progress', run_id: firstRun }),
    );
    ownerStatus(epic, 'progress');
    expect(status(ticketIds[0]!)).toBe('progress');
    expect(status(epic)).toBe('progress'); // first ticket starts the epic
    const secondRun = expectOk(
      await h.call('claim_lead', { id: ticketIds[1], agent_label: 'second-worker' }),
    ).structured.run_id as string;
    expectOk(
      await h.call('set_status', { id: ticketIds[1], status: 'progress', run_id: secondRun }),
    );
    for (const [id, run_id] of [
      [ticketIds[0], firstRun],
      [ticketIds[1], secondRun],
    ]) {
      expectOk(await h.call('set_status', { id, status: 'done', run_id }));
      expect(status(id!)).toBe('done');
    }

    expectOk(
      await h.call('update_item', {
        id: epic,
        expected_version: version(epic),
        postmortem: {},
        run_id: producer,
      }),
    );
    const pendingSmoke = await h.call('set_status', { id: epic, status: 'done', run_id: producer });
    expect(pendingSmoke.structuredContent).toMatchObject({ code: 'release_gates' });
    expect(pendingSmoke.content.find((part) => part.type === 'text')?.text).toContain(
      'Production smoke',
    );
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test.release_override', args: {} },
      (w) =>
        h.server.runtime.services.items.setStatus(w, {
          id: epic,
          status: 'done',
          override_reason: 'Owner accepts the synthetic journey without production smoke.',
        }),
    );
    expect(status(epic)).toBe('done');
    expect(
      (
        db().prepare('SELECT closed_at FROM items WHERE id = ?').get(epic) as {
          closed_at: string | null;
        }
      ).closed_at,
    ).not.toBeNull();
    expectOnlyPlannerTickets(epic, ticketIds); // checkpoint 3: after close
  });
});
