import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const epic = 'RCP-1';
const reason = 'The earlier comparison used an outdated plan.';
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

async function failedCheck() {
  const db = h.server.runtime.db.sqlite;
  const { id } = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type: 'Design',
      title: 'Mid-build design',
      epic,
      status: 'planning',
      outcome_md: 'Clarify the approved outcome.',
      acceptance: ['The design covers the approved outcome.'],
      shared: 'none',
    }),
  ).structured.item as { id: string };
  const { version } = db.prepare('SELECT version FROM items WHERE id = ?').get(id) as {
    version: number;
  };
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: version,
      midflight_reason: 'planning_miss',
      midflight_note: 'The approved plan omitted this detail.',
    }),
  );
  const lead =
    (
      db
        .prepare(
          "SELECT id FROM runs WHERE item_id = ? AND is_lead = 1 AND state IN ('open','needs_input','parked')",
        )
        .get(epic) as { id: string } | undefined
    )?.id ??
    expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' })).structured.run_id;
  const run_id = expectOk(
    await h.call(
      'start_run',
      { id: epic, parent_run_id: lead, agent_label: 'scope-verifier' },
      h.b,
    ),
  ).structured.run_id;
  async function check(scope: 'fail' | 'pass') {
    expectOk(
      await h.call(
        'add_note',
        {
          id,
          run_id,
          scope,
          scope_reasons: ['letter'],
          text: scope === 'fail' ? 'Outside the approved plan.' : 'Within the revised plan.',
        },
        h.b,
      ),
    );
  }
  function question() {
    const row = db
      .prepare(
        'SELECT id, run_id, form FROM questions WHERE item_id = ? AND withdrawn_at IS NULL AND answered_at IS NULL',
      )
      .get(epic) as { id: string; run_id: string; form: string };
    expect(JSON.parse(row.form).scope_decision.ticket_id).toBe(id);
    return {
      question_id: row.id,
      run_id: row.run_id,
      reason,
      idempotency_key: 'withdraw-' + row.id,
    };
  }
  await check('fail');
  return { id, run_id, check, question, withdrawal: question() };
}

async function states(id: string) {
  const item = expectOk(await h.call('get_item', { id })).structured.item as {
    workflow_state: unknown;
  };
  const items = expectOk(await h.call('search_items', { project: 'RCP', text: id })).structured
    .items as { id: string; workflow_state: unknown }[];
  return [item.workflow_state, items.find((row) => row.id === id)?.workflow_state];
}

describe('DKT-605 withdrawn scope questions', () => {
  it('returns both item and search to the verifier until a new pass', async () => {
    const { id, check, withdrawal } = await failedCheck();
    for (const state of await states(id))
      expect(state).toMatchObject({ substatus: 'owner_scope_decision', next_owner: 'owner' });
    expectOk(await h.call('withdraw_decision', withdrawal));
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT result,owner_choice FROM scope_results WHERE item_id=?')
        .all(id),
    ).toEqual([{ result: 'fail', owner_choice: null }]);
    for (const state of await states(id))
      expect.soft(state).toMatchObject({
        substatus: 'scope_check',
        status: 'planning',
        next_owner: 'verifier',
        next_action: 'Check ' + id + ' against the approved scope',
      });
    await check('pass');
    for (const state of await states(id))
      expect(state).toMatchObject({ substatus: 'readiness_check', next_owner: 'verifier' });
  });

  it('sends one producer note per withdrawal, including after a newer failure', async () => {
    const { id, check, question, withdrawal } = await failedCheck();
    const notes = () =>
      h.server.runtime.db.sqlite
        .prepare(
          "SELECT json_extract(data,'$.text') AS text FROM events WHERE item_id=? AND type='producer_note.added'",
        )
        .all(id);
    for (let i = 0; i < 2; i++) expectOk(await h.call('withdraw_decision', withdrawal));
    await states(id);
    expect.soft(notes()).toEqual([{ text: expect.stringContaining(reason) }]);
    await check('fail');
    for (const state of await states(id))
      expect(state).toMatchObject({ substatus: 'owner_scope_decision', next_owner: 'owner' });
    const next = question();
    expect(next.question_id).not.toBe(withdrawal.question_id);
    expectOk(await h.call('withdraw_decision', next));
    expect(notes()).toHaveLength(2);
  });

  it('preserves a recorded readiness pass in both readers', async () => {
    const { id, run_id, withdrawal, check } = await failedCheck();
    const { db, clock } = h.server.runtime;
    const readiness = () => [
      computeFacts(db, id, clock().toISOString()).readiness_current,
      pageTicketFacts(db, [id]).get(id)?.facts.readiness_current,
    ];
    expect(readiness()).toEqual([false, false]);
    expectOk(
      await h.call(
        'add_note',
        { id, run_id, readiness: 'pass', text: 'The design is ready to start.' },
        h.b,
      ),
    );
    expect(readiness()).toEqual([true, true]);
    expectOk(await h.call('withdraw_decision', withdrawal));
    expect(readiness()).toEqual([true, true]);
    await check('pass');
    for (const state of await states(id)) expect(state).toMatchObject({ status: 'ready' });
  });
});

it('DKT-877 returns both readers to the verifier and notifies the producer once on owner dismissal', async () => {
  const { id, withdrawal } = await failedCheck();
  const { question_id, run_id } = withdrawal;
  expectOk(await h.call('release_lead', { id: epic, run_id, reason: 'Planning handoff.' }));
  for (const state of await states(id))
    expect(state).toMatchObject({ substatus: 'owner_scope_decision', next_owner: 'owner' });

  const dismiss = () =>
    h.server.request(`/api/questions/${question_id}/dismiss`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  expect((await dismiss()).status).toBe(200);
  for (const state of await states(id))
    expect.soft(state).toMatchObject({ substatus: 'scope_check', next_owner: 'verifier' });
  expect((await dismiss()).status).toBe(409);

  const db = h.server.runtime.db.sqlite;
  expect(
    db.prepare('SELECT result, owner_choice FROM scope_results WHERE item_id=?').all(id),
  ).toEqual([{ result: 'fail', owner_choice: null }]);
  expect(
    db
      .prepare(
        `SELECT json_extract(data,'$.text') AS text, json_extract(data,'$.to') AS recipient
       FROM events WHERE item_id=? AND type='producer_note.added'`,
      )
      .all(id),
  ).toEqual([{ text: expect.stringContaining(reason), recipient: 'producer' }]);
});
