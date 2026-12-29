import { afterEach, beforeEach, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies, asRead } from '../integration/harness.js';

let h: ContractHarness;
const epic = 'RCP-1';
const sql = () => h.server.runtime.db.sqlite;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

async function claim() {
  return expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' })).structured
    .run_id as string;
}

async function failedTicket(run_id: string, title: string) {
  const { id, version } = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type: 'Implementation',
      title,
      epic,
      status: 'planning',
      outcome_md: 'Deliver the approved outcome.',
      acceptance: ['The approved outcome works.'],
      shared: 'none',
    }),
  ).structured.item as { id: string; version: number };
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: version,
      midflight_reason: 'planning_miss',
      midflight_note: 'The approved plan omitted this needed detail.',
    }),
  );
  expectOk(
    await h.call(
      'add_note',
      {
        id,
        run_id,
        text: 'This contradicts the approved deliverable.',
        scope: 'fail',
        scope_reasons: ['letter'],
      },
      h.b,
    ),
  );
  return id;
}

function pending() {
  return sql()
    .prepare(
      `SELECT id,run_id,json_extract(form,'$.scope_decision.ticket_id') AS ticket FROM questions WHERE item_id=? AND answered_at IS NULL AND withdrawn_at IS NULL AND json_extract(form,'$.scope_decision') IS NOT NULL`,
    )
    .all(epic) as { id: string; run_id: string; ticket: string }[];
}

async function setup(keepLead = false, third = false) {
  const lead = await claim();
  const verifier = expectOk(
    await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  const first = await failedTicket(verifier, 'First');
  const second = await failedTicket(verifier, 'Second');
  if (third) await failedTicket(verifier, 'Third');
  if (!keepLead)
    expectOk(await h.call('release_lead', { id: epic, run_id: lead, reason: 'Producer handoff.' }));
  expect(pending()).toEqual([{ id: expect.any(String), ticket: first, run_id: lead }]);
  return { first, second, lead, question_id: pending()[0]!.id };
}

async function ownerPost(path: string, body: unknown) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const response = await h.server.app.request(`${ORIGIN}/api/items/${path}`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  expect(result).not.toMatchObject({
    error: {
      code: 'conflict',
      message: expect.stringContaining('needs its producer lead to route the scope answer'),
    },
  });
  expect(response.status, JSON.stringify(result)).toBe(200);
}
const answer = (question_id: string) =>
  ownerPost(epic + '/answer', asRead(sql(), { question_id, option: 'Add' }));

it('With no lead on the epic, the owner’s scope answer is saved and applied. (FR-011)', async () => {
  const { first, question_id } = await setup();
  await answer(question_id);
  expect(
    sql()
      .prepare(
        'SELECT owner_choice,status FROM scope_results JOIN items ON items.id=scope_results.item_id WHERE item_id=?',
      )
      .get(first),
  ).toEqual({ owner_choice: 'add', status: 'ready' });
  expect(pending()).toEqual([]);
});

it('Canceling the ticket works in the same state. (FR-011)', async () => {
  const { first } = await setup();
  const { version } = sql().prepare('SELECT version FROM items WHERE id=?').get(first) as {
    version: number;
  };
  await ownerPost(first + '/cancel', {
    expected_version: version,
    reason: 'Owner dropped this ticket.',
  });
  expect(sql().prepare('SELECT status FROM items WHERE id=?').get(first)).toEqual({
    status: 'canceled',
  });
  expect(pending()).toEqual([]);
});

it('The next scope question opens when a producer claims the epic. (FR-011)', async () => {
  const { second, question_id } = await setup(false, true);
  await answer(question_id);
  expect(pending()).toEqual([]);
  const lead = await claim();
  expect(pending()).toEqual([{ id: expect.any(String), ticket: second, run_id: lead }]);
});

it('routes immediately when the producer is still leading', async () => {
  const { second, question_id, lead } = await setup(true);
  await answer(question_id);
  expect(pending()).toEqual([{ id: expect.any(String), ticket: second, run_id: lead }]);
});
