/** DKT-338: an approved grant must have a role reserve_grant_action can use. */
import { afterEach, describe, expect, it } from 'vitest';
import { GRANT_ROLE_MESSAGE } from '@docket/shared';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const grant = (expires_at: string, role = 'agent') => ({
  project: 'RCP',
  scope: { kind: 'item' as const, id: 'RCP-17' },
  descendants: [],
  operation: 'apply_migration',
  target: 'shared-dev:gf-354',
  environment: 'dev',
  role,
  required_outcome: 'Apply the reviewed migration once.',
  red_lines: [],
  delegated_choices: [],
  owner_only_choices: [],
  max_uses: 1,
  expires_at,
});

describe('DKT-338 grant role gate', () => {
  it('rejects the GF-354 proposed role and reserves an owner-confirmed agent grant', async () => {
    h = await startHarness();
    const run_id = expectOk(
      await h.call('claim_lead', { id: 'RCP-17', agent_label: 'gf354-implementer' }),
    ).structured.run_id as string;
    const expires = new Date(h.server.clock.now().getTime() + 3_600_000).toISOString();
    const beforeQuestions = h.server.runtime.db.sqlite
      .prepare('SELECT count(*) AS n FROM questions')
      .get();
    const ask = (role: string) =>
      h!.call('ask_owner', {
        id: 'RCP-17',
        run_id,
        question: 'May I apply the reviewed migration to shared Dev once?',
        context: 'The reviewed migration is ready for one shared Dev apply.',
        why_it_matters: 'Shared Dev changes need your exact approval.',
        options: [
          {
            label: 'Approve one Dev apply',
            description: 'Allow one bounded migration apply.',
            consequences: 'The agent can reserve one use.',
            recommended: true,
          },
          {
            label: 'Do not apply',
            description: 'Leave Dev unchanged.',
            consequences: 'No grant is created.',
          },
        ],
        recommendation_reason: 'The migration was reviewed.',
        gap: {
          kind: 'action',
          operation: 'apply_migration',
          target: 'shared-dev:gf-354',
          environment: 'dev',
          role,
          uncovered_field: 'exact_grant',
        },
        proposed_grant: {
          approve_option: 'Approve one Dev apply',
          grant: grant(expires, role),
        },
      });

    const invalid = await ask('gf-354-operator via gardenops and gf_migrator');
    expect(expectToolError(invalid, 'validation').message).toBe(GRANT_ROLE_MESSAGE);
    expect(h.server.runtime.db.sqlite.prepare('SELECT count(*) AS n FROM questions').get()).toEqual(
      beforeQuestions,
    );

    const question_id = expectOk(await ask('agent')).structured.question_id as string;
    const response = await h.server.request('/api/items/RCP-17/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        asRead(h.server.runtime.db.sqlite, {
          question_id,
          option: 'Approve one Dev apply',
          grant: grant(expires),
        }),
      ),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expectOk(await h.call('get_item', { id: 'RCP-17', run_id }));
    expect(
      expectToolError(
        await h.call('reserve_grant_action', {
          item_id: 'RCP-17',
          run_id,
          operation: 'apply_migration',
          target: 'shared-dev:gf-354',
          environment: 'dev',
          role: 'operator',
          action_key: 'gf354-wrong-role',
        }),
        'forbidden',
      ).message,
    ).toBe(GRANT_ROLE_MESSAGE);
    const reservation = expectOk(
      await h.call('reserve_grant_action', {
        item_id: 'RCP-17',
        run_id,
        operation: 'apply_migration',
        target: 'shared-dev:gf-354',
        environment: 'dev',
        role: 'agent',
        action_key: 'gf354-dev-apply',
      }),
    ).structured;
    expect(reservation.status).toBe('reserved');
  });

  it('refuses a non-agent role at the owner grants.confirm route', async () => {
    h = await startHarness();
    const noteResponse = await h.server.request('/api/items/RCP-17/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Authorize one synthetic migration.' }),
    });
    expect(noteResponse.status).toBe(200);
    const note = (await noteResponse.json()) as { note: { id: string } };
    const source = h.server.runtime.db.sqlite
      .prepare("SELECT seq FROM events WHERE type = 'owner_note.added' ORDER BY seq DESC LIMIT 1")
      .get() as { seq: number };
    const response = await h.server.request('/api/grants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...grant(new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(), 'operator'),
        source_event_seq: source.seq,
        source_version: 1,
        source_ref: note.note.id,
        source_kind: 'instruction',
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/agent/i);
    expect(
      h.server.runtime.db.sqlite.prepare('SELECT count(*) AS n FROM owner_grants').get(),
    ).toMatchObject({ n: 0 });
  });
});
