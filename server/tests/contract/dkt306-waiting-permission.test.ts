/**
 * DKT-654 (plan §8): an existing permission can be relied on while only a
 * question that can wait is open. A permission question (also one that can
 * wait), a question needed now and an unread answer still hold it, whatever
 * state the run is in: the check asks the questions themselves. All content is
 * synthetic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { askForm, readVersion } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
let run_id: string;
afterEach(() => h.close());

type Json = Record<string, unknown>;
const TICKET = 'RCP-17';
/** Waits behind RCP-16, which is only Ready, so a question can wait for it. */
const LATER_TICKET = 'RCP-22';
const APPROVE = 'Yes, delete it once';
const ACTION = {
  operation: 'delete_database',
  target: 'host:recipes-old',
  environment: 'production',
  role: 'agent',
};
const ACTION_GAP = { kind: 'action', ...ACTION, uncovered_field: 'exact_grant' };
const permissionForm = () => ({
  id: TICKET,
  run_id,
  reach: 'ticket',
  question: 'May I delete the old recipe database?',
  context: 'The old database was copied, and nothing reads it now.',
  why_it_matters: 'Deleting it can not be undone.',
  options: [
    {
      label: APPROVE,
      description: 'The old database is deleted.',
      consequences: 'The copy is all that is left.',
      recommended: true,
    },
    {
      label: 'No, keep it',
      description: 'Nothing is deleted.',
      consequences: 'The old host keeps running.',
    },
  ],
  recommendation_reason: 'The copy was checked.',
});
const grant = () => ({
  project: 'RCP',
  scope: { kind: 'item', id: TICKET },
  descendants: [],
  ...ACTION,
  required_outcome: 'The old database is gone.',
  red_lines: [],
  delegated_choices: [],
  owner_only_choices: [],
  max_uses: 1,
  expires_at: new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
});

const answer = async (question_id: string, body: Json) => {
  const res = await h.server.request(`/api/items/${TICKET}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id,
      ...readVersion(h.server.runtime.db.sqlite, question_id),
      ...body,
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
};
const ask = async (fields: Json) =>
  String(
    expectOk(await h.call('ask_owner', { id: TICKET, run_id, ...fields })).structured.question_id,
  );
const plain = (text: string, more: Json = {}) =>
  ask({ ...askForm(text), reach: 'ticket', ...more });
let attempt = 0;
const act = () =>
  h.call('reserve_grant_action', {
    item_id: TICKET,
    run_id,
    ...ACTION,
    action_key: `delete-${++attempt}`,
  });
const runState = () =>
  (
    h.server.runtime.db.sqlite.prepare('SELECT state FROM runs WHERE id = ?').get(run_id) as {
      state: string;
    }
  ).state;

/** RCP-17 is claimed and the owner granted the action once, read by its agent. */
async function start(several: boolean) {
  h = await startHarness({
    env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' },
  });
  run_id = String(
    expectOk(await h.call('claim_lead', { id: TICKET, agent_label: 'cleaner' })).structured.run_id,
  );
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    h.server.runtime.services.links.link(w, { from: 'RCP-16', to: LATER_TICKET, type: 'blocks' }),
  );
  const id = String(
    expectOk(
      await h.call('ask_owner', {
        ...permissionForm(),
        gap: ACTION_GAP,
        proposed_grant: { approve_option: APPROVE, grant: grant() },
      }),
    ).structured.question_id,
  );
  await answer(id, { option: APPROVE, grant: grant() });
  expectOk(await h.call('get_item', { id: TICKET, run_id }));
}

describe('with several questions on', () => {
  it('a question needed now and its unread answer hold the permission; a waiting one does not', async () => {
    await start(true);
    const needed = await plain('Should the copy keep its old name?');
    expectToolError(await act(), 'forbidden');
    await answer(needed, { option: 'Per serving' });
    // The run goes on (FR-019), but the agent hasn't read the answer yet.
    expect(runState()).toBe('open');
    const unread = expectToolError(await act(), 'conflict');
    expect(unread.message).toContain('unread');
    expectOk(await h.call('get_item', { id: TICKET, run_id }));
    await plain('Should the share link expire?', { can_wait: LATER_TICKET });
    expectOk(await act());
  });

  it('a permission question that can wait still holds it', async () => {
    await start(true);
    await ask({
      ...permissionForm(),
      question: 'May I delete the second old database?',
      gap: { ...ACTION_GAP, target: 'host:recipes-older' },
      can_wait: LATER_TICKET,
    });
    expect(runState()).toBe('open');
    expectToolError(await act(), 'conflict');
  });
});

describe('with several questions off', () => {
  it('a run that resumes from a park with an unread answer waits for its agent to read it', async () => {
    await start(false);
    const needed = await plain('Should the copy keep its old name?');
    expectOk(await h.call('park_run', { run_id, reason: 'Waiting for the owner' }));
    await answer(needed, { option: 'Per serving' });
    expectOk(await h.call('heartbeat', { run_id, note: 'Back' }));
    expect(runState()).toBe('needs_input');
    expectToolError(await act(), 'forbidden');
    expectOk(await h.call('get_item', { id: TICKET, run_id }));
    expect(runState()).toBe('open');
    expectOk(await act());
  });

  it('every open question holds a run that resumes, also one stored as waiting for a ticket', async () => {
    await start(false);
    const asked = await plain('Should the share link expire?');
    // Stored while several questions were on: it waits for a later ticket.
    h.server.runtime.db.sqlite
      .prepare('UPDATE questions SET waits_for = ? WHERE id = ?')
      .run(LATER_TICKET, asked);
    expectOk(await h.call('park_run', { run_id, reason: 'Waiting for the owner' }));
    expectOk(await h.call('heartbeat', { run_id, note: 'Back' }));
    expect(runState()).toBe('needs_input');
    expectToolError(await act(), 'forbidden');
  });
});
