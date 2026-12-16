/** Synthetic GF-231/GF-457 acceptance replays across owner API and MCP. */
import { afterEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function ownerNote(text: string) {
  const response = await h!.server.request('/api/items/RCP-17/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  expect(response.status).toBe(200);
  const note = (await response.json()) as { note: { id: string } };
  const source = h!.server.runtime.db.sqlite
    .prepare(
      "SELECT seq FROM events WHERE type = 'owner_note.added' AND json_extract(data, '$.note_id') = ?",
    )
    .get(note.note.id) as { seq: number };
  return { ref: note.note.id, seq: source.seq };
}

async function confirmGrant(
  source: { ref: string; seq: number },
  operation: string,
  target: string,
  delegated_choices: string[] = [],
) {
  const response = await h!.server.request('/api/grants', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      source_event_seq: source.seq,
      source_version: 1,
      source_ref: source.ref,
      source_kind: 'instruction',
      operation,
      target,
      environment: 'synthetic',
      role: 'agent',
      required_outcome: 'A bounded synthetic replay',
      red_lines: [],
      delegated_choices,
      owner_only_choices: ['delete'],
      max_uses: 1,
      expires_at: new Date(h!.server.clock.now().getTime() + 3_600_000).toISOString(),
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as { grant: { id: string; version: number } };
}

const action = (operation: string, target: string, action_key: string, run_id: string) => ({
  item_id: 'RCP-17',
  run_id,
  operation,
  target,
  environment: 'synthetic',
  role: 'agent',
  action_key,
});

describe('typed owner grant acceptance replays', () => {
  it('shows the owner their recorded answer without consuming the asking agent’s one-time delivery', async () => {
    h = await startHarness();
    const run_id = expectOk(
      await h.call('claim_lead', { id: 'RCP-17', agent_label: 'answer-reader' }, h.b),
    ).structured.run_id as string;
    const question_id = expectOk(
      await h.call(
        'ask_owner',
        {
          id: 'RCP-17',
          run_id,
          ...askForm('Should the planner remember the selected week?'),
          gap: {
            kind: 'non_action',
            category: 'product_behavior',
            choice: 'Whether the planner remembers the selected week',
            boundary: 'Owner decision on planner behavior',
          },
        },
        h.b,
      ),
    ).structured.question_id as string;
    const answered = await h.server.request('/api/items/RCP-17/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        asRead(h.server.runtime.db.sqlite, { question_id, text: 'Remember it.' }),
      ),
    });
    expect(answered.status).toBe(200);

    const owner = await h.server.request('/api/items/RCP-17');
    expect(owner.status).toBe(200);
    const ownerBody = (await owner.json()) as {
      item: { open_question: { answer: string | null } | null };
      answer_unread: boolean;
    };
    expect(ownerBody.item.open_question?.answer).toBe('Remember it.');
    expect(ownerBody.answer_unread).toBe(true);
    const readAt = () =>
      (
        h!.server.runtime.db.sqlite
          .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
          .get(question_id) as { read_by_agent_at: string | null }
      ).read_by_agent_at;
    expect(readAt()).toBeNull();

    const other = expectOk(await h.call('get_item', { id: 'RCP-17', run_id }, h.a));
    expect(
      (other.structured.item as { open_question: { answer: string | null } }).open_question.answer,
    ).toBeNull();
    expect(readAt()).toBeNull();
    const askingAgent = expectOk(await h.call('get_item', { id: 'RCP-17', run_id }, h.b));
    expect(
      (askingAgent.structured.item as { open_question: { answer: string } }).open_question.answer,
    ).toBe('Remember it.');
    expect(readAt()).not.toBeNull();
    const again = expectOk(await h.call('get_item', { id: 'RCP-17', run_id }, h.b));
    expect((again.structured.item as { open_question: unknown }).open_question).toBeNull();
  });

  it('GF-231: records a delegated scratch choice and keeps a script mismatch from authorizing install', async () => {
    h = await startHarness();
    const source = await ownerNote('Authorize one synthetic private scratch preparation.');
    const scratch = await confirmGrant(source, 'prepare_scratch', 'scratch:isolated', ['layout-a']);
    const metadata = await confirmGrant(source, 'read_metadata', 'host:synthetic');
    const run_id = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'gf231-test' }))
      .structured.run_id as string;

    const reserved = expectOk(
      await h.call(
        'reserve_grant_action',
        action('prepare_scratch', 'scratch:isolated', 'gf231-scratch', run_id),
      ),
    ).structured;
    const choice = expectOk(
      await h.call('record_delegated_choice', {
        reservation_id: reserved.reservation_id,
        run_id,
        choice_index: 0,
        reason_code: 'fit',
      }),
    ).structured;
    expect(choice).toMatchObject({
      grant_id: scratch.grant.id,
      grant_version: scratch.grant.version,
    });
    expectOk(
      await h.call(
        'reserve_grant_action',
        action('read_metadata', 'host:synthetic', 'gf231-metadata', run_id),
      ),
    );
    expectToolError(
      await h.call(
        'reserve_grant_action',
        action('install_script', 'host:old-script', 'gf231-install', run_id),
      ),
      'forbidden',
    );
    const activity = h.server.runtime.db.sqlite
      .prepare("SELECT summary, data FROM events WHERE type = 'grant.choice_recorded'")
      .all() as { summary: string; data: string }[];
    expect(activity).toHaveLength(1);
    expect(JSON.stringify(activity)).not.toContain('layout-a');
    expect(metadata.grant.id).not.toBe(scratch.grant.id);
  });

  it('GF-457: separate install and CI uses cannot inherit a Ready note or an uncertain outcome', async () => {
    h = await startHarness();
    const source = await ownerNote('Authorize separate synthetic install and CI operations.');
    const install = await confirmGrant(source, 'install_script', 'script:reviewed');
    const ci = await confirmGrant(source, 'rerun_ci', 'workflow:c41');
    const run_id = expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'gf457-test' }))
      .structured.run_id as string;
    const first = expectOk(
      await h.call(
        'reserve_grant_action',
        action('install_script', 'script:reviewed', 'gf457-install', run_id),
      ),
    ).structured;
    expect(first.grant_id).toBe(install.grant.id);
    expectOk(
      await h.call('reconcile_grant_action', {
        reservation_id: first.reservation_id,
        run_id,
        status: 'uncertain',
      }),
    );
    expectToolError(
      await h.call(
        'reserve_grant_action',
        action('install_script', 'script:reviewed', 'gf457-retry', run_id),
      ),
      'forbidden',
    );
    const second = expectOk(
      await h.call('reserve_grant_action', action('rerun_ci', 'workflow:c41', 'gf457-ci', run_id)),
    ).structured;
    expect(second.grant_id).toBe(ci.grant.id);
    expectToolError(
      await h.call(
        'reserve_grant_action',
        action('rerun_ci', 'workflow:other', 'gf457-other', run_id),
      ),
      'forbidden',
    );
    const choice = await h.call('ask_owner', {
      id: 'RCP-17',
      run_id,
      ...askForm('Should this work include an extra product behavior?'),
      gap: {
        kind: 'non_action',
        category: 'product_behavior',
        choice: 'extra behavior',
        boundary: 'Owner product decision',
      },
    });
    const question_id = expectOk(choice).structured.question_id as string;
    const answer = await h.server.request('/api/items/RCP-17/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        asRead(h.server.runtime.db.sqlite, { question_id, text: 'Include it.' }),
      ),
    });
    expect(answer.status).toBe(200);
    expectOk(await h.call('get_item', { id: 'RCP-17', run_id }));
    expectToolError(
      await h.call(
        'reserve_grant_action',
        action('install_script', 'script:other', 'gf457-after-answer', run_id),
      ),
      'forbidden',
    );
    expectToolError(
      await h.call('ask_owner', {
        id: 'RCP-17',
        run_id,
        ...askForm('May the agent install another script?'),
        gap: {
          kind: 'non_action',
          category: 'protected_operation',
          choice: 'install another script',
          boundary: 'Host permission',
        },
      }),
      'validation',
    );
  });

  it('admits one of two concurrent runs at the last grant use', async () => {
    h = await startHarness();
    const source = await ownerNote('Authorize one synthetic metadata read.');
    await confirmGrant(source, 'read_metadata', 'host:synthetic');
    const lead = expectOk(
      await h.call('claim_lead', { id: 'RCP-17', agent_label: 'concurrent-lead' }, h.a),
    ).structured.run_id as string;
    const child = expectOk(
      await h.call(
        'start_run',
        { id: 'RCP-17', parent_run_id: lead, agent_label: 'concurrent-child' },
        h.b,
      ),
    ).structured.run_id as string;
    const results = await Promise.all([
      h.call(
        'reserve_grant_action',
        action('read_metadata', 'host:synthetic', 'lead-key', lead),
        h.a,
      ),
      h.call(
        'reserve_grant_action',
        action('read_metadata', 'host:synthetic', 'child-key', child),
        h.b,
      ),
    ]);
    expect(results.filter((result) => !result.isError)).toHaveLength(1);
    expect(results.filter((result) => result.isError)).toHaveLength(1);
    expectToolError(
      results.find((result) => result.isError)!,
      'forbidden',
    );
    const uses = h.server.runtime.db.sqlite
      .prepare('SELECT run_id FROM owner_grant_uses')
      .all() as { run_id: string }[];
    expect(uses).toHaveLength(1);
    expect([lead, child]).toContain(uses[0]!.run_id);
  });
});
