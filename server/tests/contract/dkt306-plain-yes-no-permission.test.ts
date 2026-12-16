/**
 * DKT-647 (FR-002): permission comes only from an exact proposed grant that the
 * owner approves with its limits. Every other way to ask for a protected action,
 * answered yes, leaves the action refused, with several questions on and off.
 * All content is synthetic.
 */
import { readVersion } from '../helpers.js';
import { afterEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
let run_id: string;
afterEach(() => h.close());

type Json = Record<string, unknown>;
const TICKET = 'RCP-17';
const APPROVE = 'Yes, delete it once';
const ACTION = {
  operation: 'delete_database',
  target: 'host:recipes-old',
  environment: 'production',
  role: 'agent',
};
const ACTION_GAP = { kind: 'action', ...ACTION, uncovered_field: 'exact_grant' };
const PLAIN_GAP = {
  kind: 'non_action',
  category: 'work_scope',
  choice: 'Delete the old database.',
  boundary: 'Once, on the old host.',
};
const form = () => ({
  id: TICKET,
  run_id,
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
const proposal = () => ({ approve_option: APPROVE, grant: grant() });

async function start(several: boolean) {
  h = await startHarness({
    env: several ? { DOCKET_SEVERAL_QUESTIONS: 'on' } : { DOCKET_SEVERAL_QUESTIONS: 'off' },
  });
  run_id = String(
    expectOk(await h.call('claim_lead', { id: TICKET, agent_label: 'cleaner' })).structured.run_id,
  );
}
const ask = (fields: Json) => h.call('ask_owner', { ...form(), ...fields });
const asked = async (fields: Json) => String(expectOk(await ask(fields)).structured.question_id);
const answer = (question_id: string, body: Json) =>
  h.server.request(`/api/items/${TICKET}/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id,
      ...readVersion(h.server.runtime.db.sqlite, question_id),
      ...body,
    }),
  });
let attempt = 0;
const act = () =>
  h.call('reserve_grant_action', {
    item_id: TICKET,
    run_id,
    ...ACTION,
    action_key: `delete-${++attempt}`,
  });

/** The agent reads the answer; still nothing permits the action. */
async function stillRefused() {
  expectOk(await h.call('get_item', { id: TICKET, run_id }));
  expectToolError(await act(), 'forbidden');
  expect(expectOk(await h.call('list_grants', { item_id: TICKET })).structured.grants).toEqual([]);
}

describe.each([
  ['on', true],
  ['off', false],
])('with several questions %s', (_name, several) => {
  const RULE = { text: 'Agents may delete a database once it was copied.' };
  describe.each<[string, Json]>([
    ['as a plain question', { reach: 'ticket' }],
    ['as a plain question for the epic', { reach: 'epic' }],
    ['as a rule for the project', { reach: 'project', rule: RULE }],
    ['as a rule for every project', { reach: 'all', rule: RULE }],
    ['with the old plain gap', { reach: 'ticket', gap: PLAIN_GAP }],
    ['as a permission without its limits', { reach: 'ticket', gap: ACTION_GAP }],
  ])('asked %s', (_how, fields) => {
    it('a yes leaves the action refused', async () => {
      await start(several);
      const id = await asked(fields);
      const answered = await answer(id, { option: APPROVE });
      expect(answered.status, await answered.clone().text()).toBe(200);
      await stillRefused();
    });

    it('a yes that carries a grant is not accepted', async () => {
      await start(several);
      const id = await asked(fields);
      expect((await answer(id, { option: APPROVE, grant: grant() })).status).toBe(400);
      await stillRefused();
    });
  });

  it.each<[string, () => Json]>([
    ['no gap', () => ({})],
    ['the old plain gap', () => ({ gap: PLAIN_GAP })],
    ['a gap for another target', () => ({ gap: { ...ACTION_GAP, target: 'host:recipes-new' } })],
  ])('limits with %s are refused, and nothing is asked', async (_what, gap) => {
    await start(several);
    const error = expectToolError(
      await ask({ reach: 'ticket', ...gap(), proposed_grant: proposal() }),
      'validation',
    );
    expect(error.message).toContain('matching action gap');
    await stillRefused();
  });

  it.each<[string, Json]>([
    ['an action gap that misses a field', { gap: { ...ACTION_GAP, environment: undefined } }],
    ['an action gap with a wildcard', { gap: { ...ACTION_GAP, target: '*' } }],
    ['a gap without its kind', { gap: ACTION }],
    ['an action written in a plain gap', { gap: { ...PLAIN_GAP, ...ACTION } }],
    [
      'a plain gap for a protected operation',
      { gap: { ...PLAIN_GAP, category: 'protected_operation' } },
    ],
  ])('%s is refused', async (_what, fields) => {
    await start(several);
    expectToolError(await ask({ reach: 'ticket', ...fields }), 'validation');
  });

  it.each([
    ['epic', {}],
    ['project', { rule: RULE }],
    ['all', { rule: RULE }],
    ['ticket', { rule: RULE }],
  ])(
    'a permission with a reach of %s and %j is refused: it hides a rule',
    async (reach, fields) => {
      await start(several);
      const error = expectToolError(
        await ask({ reach, ...fields, gap: ACTION_GAP, proposed_grant: proposal() }),
        'validation',
      );
      expect(error.message).toContain('"ticket"');
      expect(error.message).toContain('question of its own');
    },
  );

  it.each<[string, Json]>([
    ['the other option', { option: 'No, keep it' }],
    ['a written yes', { text: 'Yes, go ahead and delete it.' }],
  ])('with its limits, %s gives no permission', async (_what, body) => {
    await start(several);
    const id = await asked({ reach: 'ticket', gap: ACTION_GAP, proposed_grant: proposal() });
    expect((await answer(id, body)).status).toBe(200);
    await stillRefused();
  });

  it('the approving option needs the reviewed limits, and then permits exactly that once', async () => {
    await start(several);
    const id = await asked({ reach: 'ticket', gap: ACTION_GAP, proposed_grant: proposal() });
    expect((await answer(id, { option: APPROVE })).status).toBe(400);
    expectToolError(await act(), 'forbidden');
    const approved = await answer(id, { option: APPROVE, grant: grant() });
    expect(approved.status, await approved.clone().text()).toBe(200);
    expectOk(await h.call('get_item', { id: TICKET, run_id }));
    expectToolError(
      await h.call('reserve_grant_action', {
        item_id: TICKET,
        run_id,
        ...ACTION,
        target: 'host:recipes-new',
        action_key: 'another-target',
      }),
      'forbidden',
    );
    expectOk(await act());
  });

  it('the plain form never counts as asking the open permission question again', async () => {
    await start(several);
    const id = await asked({ reach: 'ticket', gap: ACTION_GAP, proposed_grant: proposal() });
    const again = await ask({ reach: 'ticket' });
    if (several) expect(expectOk(again).structured.question_id).not.toBe(id);
    else expectToolError(again, 'validation');
  });
});

describe('an open question and a permission the owner gave before', () => {
  async function permitted() {
    await start(true);
    const id = await asked({ reach: 'ticket', gap: ACTION_GAP, proposed_grant: proposal() });
    expect((await answer(id, { option: APPROVE, grant: grant() })).status).toBe(200);
    expectOk(await h.call('get_item', { id: TICKET, run_id }));
    // RCP-22 can't start yet, so a question for it really waits.
    expectOk(
      await h.call('link_items', {
        from: 'RCP-29',
        to: 'RCP-22',
        type: 'blocks',
      }),
    );
  }
  /** Asking for the same action again says whether the grant covers it. */
  const covered = () => ask({ reach: 'ticket', gap: ACTION_GAP });
  const OTHER = { ...ACTION_GAP, target: 'host:recipes-other' };

  it('holds it while another permission question is open, also one that can wait', async () => {
    await permitted();
    expect(expectOk(await covered()).structured.covered).toBeDefined();
    await asked({
      question: 'May I delete the other recipe database?',
      reach: 'ticket',
      can_wait: 'RCP-22',
      gap: OTHER,
    });
    expectToolError(await covered(), 'conflict');
  });

  it('does not hold it for an ordinary question that can wait', async () => {
    await permitted();
    await asked({ question: 'Should the flag be tiny?', reach: 'ticket', can_wait: 'RCP-22' });
    expect(expectOk(await covered()).structured.covered).toBeDefined();
  });
});
