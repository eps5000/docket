/** DKT-334: the GF-354 Dev apply can be authorized in one owner answer. */
import { afterEach, describe, expect, it } from 'vitest';
import type { GrantProposalFields } from '@docket/shared';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const proposedGrant = (expires_at: string) => ({
  project: 'RCP',
  scope: { kind: 'item' as const, id: 'RCP-17' },
  descendants: [],
  operation: 'apply_migration',
  target: 'shared-dev:gf-354',
  environment: 'dev',
  role: 'agent',
  required_outcome: 'Apply the reviewed GF-354 migration once on shared Dev.',
  red_lines: [{ operation: 'drop_database' }],
  delegated_choices: [],
  owner_only_choices: ['rollback_migration'],
  max_uses: 1,
  expires_at,
});

async function ask(
  proposed: ReturnType<typeof proposedGrant>,
  gapKind: 'action' | 'non_action' = 'action',
  gapTarget = proposed.target,
  proposedGrantOverride?: unknown,
) {
  const run_id = expectOk(
    await h!.call('claim_lead', { id: 'RCP-17', agent_label: 'gf354-implementer' }),
  ).structured.run_id as string;
  const result = await h!.call('ask_owner', {
    id: 'RCP-17',
    run_id,
    question: 'May I apply the reviewed migration to shared Dev once?',
    context: 'The reviewed migration is ready for one shared Dev apply.',
    why_it_matters: 'Shared Dev changes need your exact approval.',
    options: [
      {
        label: 'Approve one Dev apply',
        description: 'Allow one bounded migration apply.',
        consequences: 'The agent can reserve one use of the confirmed grant.',
        recommended: true,
      },
      {
        label: 'Do not apply',
        description: 'Leave shared Dev as it is.',
        consequences: 'No grant is created.',
      },
    ],
    recommendation_reason: 'The migration has been reviewed.',
    gap:
      gapKind === 'action'
        ? {
            kind: 'action',
            operation: proposed.operation,
            target: gapTarget,
            environment: proposed.environment,
            role: proposed.role,
            uncovered_field: 'exact_grant',
          }
        : {
            kind: 'non_action',
            category: 'work_scope',
            choice: 'Dev timing',
            boundary: 'Planning choice only',
          },
    proposed_grant: proposedGrantOverride ?? {
      approve_option: 'Approve one Dev apply',
      grant: proposed,
    },
  });
  return { run_id, result };
}

async function answer(question_id: string, option: string, grant?: GrantProposalFields) {
  return h!.server.request('/api/items/RCP-17/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(
      asRead(h!.server.runtime.db.sqlite, { question_id, option, ...(grant ? { grant } : {}) }),
    ),
  });
}

describe('DKT-334 one-answer typed grant', () => {
  it('GF-354 regression: creates owner-sourced grant from an edited answer and admits one exact reserve', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { run_id, result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const needsYou = await h.server.request('/api/needs-you?scope=all');
    expect(needsYou.status).toBe(200);
    const needsYouBody = (await needsYou.json()) as {
      for_you_now: { question_id?: string; form?: { proposed_grant?: unknown } }[];
    };
    expect(
      needsYouBody.for_you_now.find(
        (row: { question_id?: string }) => row.question_id === question_id,
      )?.form?.proposed_grant,
    ).toMatchObject({ approve_option: 'Approve one Dev apply', grant: proposal });
    const itemPage = await h.server.request('/api/items/RCP-17');
    expect(itemPage.status).toBe(200);
    const itemPageBody = (await itemPage.json()) as {
      question_form?: { proposed_grant?: unknown };
    };
    expect(itemPageBody.question_form?.proposed_grant).toMatchObject({
      approve_option: 'Approve one Dev apply',
      grant: proposal,
    });
    const edited = { ...proposal, target: 'shared-dev:gf-354-reviewed' };
    const response = await answer(question_id, 'Approve one Dev apply', edited);
    expect(response.status, await response.clone().text()).toBe(200);

    const grants = expectOk(await h.call('list_grants', { item_id: 'RCP-17' })).structured
      .grants as { id: string; target: string; source_kind: string; source_ref: string }[];
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      target: edited.target,
      source_kind: 'answer',
      source_ref: question_id,
    });
    const source = h.server.runtime.db.sqlite
      .prepare(
        'SELECT actor_kind, type FROM events WHERE seq = (SELECT source_event_seq FROM owner_grants WHERE id = ?)',
      )
      .get(grants[0]!.id) as { actor_kind: string; type: string };
    expect(source).toEqual({ actor_kind: 'owner', type: 'question.answered' });
    expectOk(await h.call('get_item', { id: 'RCP-17', run_id }));
    const reserve = await h.call('reserve_grant_action', {
      item_id: 'RCP-17',
      run_id,
      operation: edited.operation,
      target: edited.target,
      environment: edited.environment,
      role: edited.role,
      action_key: 'gf354-dev-apply',
    });
    expectOk(reserve);
    expectToolError(
      await h.call('reserve_grant_action', {
        item_id: 'RCP-17',
        run_id,
        operation: proposal.operation,
        target: proposal.target,
        environment: proposal.environment,
        role: proposal.role,
        action_key: 'gf354-original-target',
      }),
      'forbidden',
    );
  });

  it('does not create authority when the owner chooses Do not apply', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const response = await answer(question_id, 'Do not apply');
    expect(response.status).toBe(200);
    expect(
      expectOk(await h.call('list_grants', { item_id: 'RCP-17' })).structured.grants as unknown[],
    ).toEqual([]);
  });

  it('rejects a grant attached to the refusal and leaves the question unanswered', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const response = await answer(question_id, 'Do not apply', proposal);
    expect(response.status).toBe(400);
    const row = h.server.runtime.db.sqlite
      .prepare('SELECT answered_at FROM questions WHERE id = ?')
      .get(question_id) as { answered_at: string | null };
    expect(row.answered_at).toBeNull();
    expect(
      expectOk(await h.call('list_grants', { item_id: 'RCP-17' })).structured.grants as unknown[],
    ).toEqual([]);
  });

  it('requires the typed grant with approval and refuses free-text authority', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const missingGrant = await answer(question_id, 'Approve one Dev apply');
    expect(missingGrant.status).toBe(400);
    const missingGrantBody = (await missingGrant.json()) as { error: { message: string } };
    expect(missingGrantBody.error.message).toMatch(/reload this page/i);
    expect(missingGrantBody.error.message).not.toMatch(/^Error:/);
    const freeText = await h.server.request('/api/items/RCP-17/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        asRead(h!.server.runtime.db.sqlite, { question_id, text: 'I approve.', grant: proposal }),
      ),
    });
    expect(freeText.status).toBe(400);
    const row = h.server.runtime.db.sqlite
      .prepare('SELECT answered_at FROM questions WHERE id = ?')
      .get(question_id) as { answered_at: string | null };
    expect(row.answered_at).toBeNull();
    expect(
      expectOk(await h.call('list_grants', { item_id: 'RCP-17' })).structured.grants as unknown[],
    ).toEqual([]);
  });

  it('rolls back the answer when an edited grant fails existing expiry checks', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const expired = {
      ...proposal,
      expires_at: new Date(h.server.clock.now().getTime() - 1000).toISOString(),
    };
    expect((await answer(question_id, 'Approve one Dev apply', expired)).status).toBe(400);
    const row = h.server.runtime.db.sqlite
      .prepare('SELECT answered_at FROM questions WHERE id = ?')
      .get(question_id) as { answered_at: string | null };
    expect(row.answered_at).toBeNull();
    expect(
      expectOk(await h.call('list_grants', { item_id: 'RCP-17' })).structured.grants as unknown[],
    ).toEqual([]);
    expect((await answer(question_id, 'Approve one Dev apply', proposal)).status).toBe(200);
  });

  it.each([
    [
      'project scope',
      (grant: ReturnType<typeof proposedGrant>) => ({
        ...grant,
        scope: { kind: 'project', id: null },
      }),
    ],
    [
      'descendants',
      (grant: ReturnType<typeof proposedGrant>) => ({ ...grant, descendants: ['RCP-18'] }),
    ],
    ['multiple uses', (grant: ReturnType<typeof proposedGrant>) => ({ ...grant, max_uses: 2 })],
    [
      'superseding another grant',
      (grant: ReturnType<typeof proposedGrant>) => ({ ...grant, supersedes_id: 'grant_other' }),
    ],
    [
      'long expiry',
      (grant: ReturnType<typeof proposedGrant>) => ({
        ...grant,
        expires_at: new Date(h!.server.clock.now().getTime() + 31 * 86_400_000).toISOString(),
      }),
    ],
  ])('refuses an agent proposal with %s', async (_label, widen) => {
    h = await startHarness();
    const grant = proposedGrant(new Date(h.server.clock.now().getTime() + 3_600_000).toISOString());
    const { result } = await ask(widen(grant) as ReturnType<typeof proposedGrant>);
    expectToolError(result, 'validation');
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT id FROM questions WHERE item_id = ?')
        .all('RCP-17'),
    ).toEqual([]);
  });

  it('allows the owner to widen scope, uses and expiry in the answer', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const edited = {
      ...proposal,
      scope: { kind: 'project' as const, id: null },
      max_uses: 2,
      expires_at: new Date(h.server.clock.now().getTime() + 31 * 86_400_000).toISOString(),
    };
    const response = await answer(question_id, 'Approve one Dev apply', edited);
    expect(response.status, await response.clone().text()).toBe(200);
    const grants = expectOk(await h.call('list_grants', { item_id: 'RCP-17' })).structured
      .grants as { scope: { kind: string }; max_uses: number; expires_at: string }[];
    expect(grants[0]).toMatchObject({
      scope: { kind: 'project' },
      max_uses: 2,
      expires_at: edited.expires_at,
    });
  });

  it('refuses an agent-authenticated answer and creates no grant', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const response = await h.server.app.request('http://localhost/api/items/RCP-17/answer', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(
        asRead(h!.server.runtime.db.sqlite, {
          question_id,
          option: 'Approve one Dev apply',
          grant: proposal,
        }),
      ),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(h.server.runtime.db.sqlite.prepare('SELECT id FROM owner_grants').all()).toEqual([]);
  });

  it('refuses agent-supplied source fields in a proposed grant', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal, 'action', proposal.target, {
      approve_option: 'Approve one Dev apply',
      grant: {
        ...proposal,
        source_kind: 'answer',
        source_ref: 'q_forged',
        source_event_seq: 1,
        source_version: 1,
      },
    });
    expectToolError(result, 'validation');
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT id FROM questions WHERE item_id = ?')
        .all('RCP-17'),
    ).toEqual([]);
  });

  it('invalidates a grant when the unread owner answer is undone', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { run_id, result } = await ask(proposal);
    const question_id = expectOk(result).structured.question_id as string;
    const response = await answer(question_id, 'Approve one Dev apply', proposal);
    expect(response.status).toBe(200);
    const { mutation_id } = (await response.json()) as { mutation_id: string };
    const undone = await h.server.request(`/api/mutations/${mutation_id}/undo`, { method: 'POST' });
    expect(undone.status, await undone.clone().text()).toBe(200);
    const source = h.server.runtime.db.sqlite
      .prepare("SELECT data FROM events WHERE json_extract(data, '$.undo_of') = ?")
      .get(mutation_id);
    expect(source).toBeTruthy();
    expectToolError(
      await h.call('reserve_grant_action', {
        item_id: 'RCP-17',
        run_id,
        operation: proposal.operation,
        target: proposal.target,
        environment: proposal.environment,
        role: proposal.role,
        action_key: 'after-undo',
      }),
      'forbidden',
    );
  });

  it('rejects an action proposal whose grant does not match the asked boundary', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal, 'action', 'other-target');
    expectToolError(result, 'validation');
  });

  it('rejects a proposed grant on a non-action question', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal, 'non_action');
    expectToolError(result, 'validation');
  });

  it('strictly validates a compact tools/list proposal before storing the question', async () => {
    h = await startHarness();
    const proposal = proposedGrant(
      new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
    );
    const { result } = await ask(proposal, 'action', proposal.target, {
      approve_option: 'Approve one Dev apply',
    });
    expectToolError(result, 'validation');
    const questions = h.server.runtime.db.sqlite
      .prepare('SELECT id FROM questions WHERE item_id = ?')
      .all('RCP-17');
    expect(questions).toEqual([]);
  });
});
