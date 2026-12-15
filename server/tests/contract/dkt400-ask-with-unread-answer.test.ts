/** DKT-400: an unread answer never prevents another question on the item. */
import { afterEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function answer(question_id: string) {
  const response = await h!.server.request('/api/items/RCP-17/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question_id, text: 'Use the compact layout.' }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

function readAt(question_id: string): string | null {
  return (
    h!.server.runtime.db.sqlite
      .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
      .get(question_id) as { read_by_agent_at: string | null }
  ).read_by_agent_at;
}

async function grantMetadataRead(): Promise<void> {
  const source = await h!.server.request('/api/items/RCP-17/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Authorize one synthetic metadata read.' }),
  });
  expect(source.status, await source.clone().text()).toBe(200);
  const sourceId = ((await source.json()) as { note: { id: string } }).note.id;
  const sourceSeq = (
    h!.server.runtime.db.sqlite
      .prepare(
        "SELECT seq FROM events WHERE type = 'owner_note.added' AND json_extract(data, '$.note_id') = ?",
      )
      .get(sourceId) as { seq: number }
  ).seq;
  const grant = await h!.server.request('/api/grants', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project: 'RCP',
      scope: { kind: 'item', id: 'RCP-17' },
      descendants: [],
      source_event_seq: sourceSeq,
      source_version: 1,
      source_ref: sourceId,
      source_kind: 'instruction',
      operation: 'read_metadata',
      target: 'host:synthetic',
      environment: 'synthetic',
      role: 'agent',
      required_outcome: 'One bounded synthetic metadata read.',
      red_lines: [],
      delegated_choices: [],
      owner_only_choices: ['delete'],
      max_uses: 1,
      expires_at: new Date(h!.server.clock.now().getTime() + 3_600_000).toISOString(),
    }),
  });
  expect(grant.status, await grant.clone().text()).toBe(200);
}

describe('ask_owner with an unread answer', () => {
  it('tells only the asking run that it can withdraw its open question', async () => {
    h = await startHarness();
    const run_id = String(
      expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'asking agent' }, h.a))
        .structured.run_id,
    );
    expectOk(
      await h.call(
        'ask_owner',
        {
          id: 'RCP-17',
          run_id,
          ...askForm('Which layout should we use?'),
        },
        h.a,
      ),
    );
    const withoutRun = expectToolError(
      await h.call('ask_owner', { id: 'RCP-17', ...askForm('Which export format?') }, h.a),
      'validation',
    );
    expect(withoutRun.message).toContain('have its coordinator withdraw it');
    const own = expectToolError(
      await h.call(
        'ask_owner',
        {
          id: 'RCP-17',
          run_id,
          ...askForm('Which export format?'),
        },
        h.a,
      ),
      'validation',
    );
    expect(own.message).toContain(
      'withdraw it with withdraw_decision (question_id, reason, run_id)',
    );
    const other_run_id = String(
      expectOk(
        await h.call(
          'start_run',
          {
            id: 'RCP-17',
            parent_run_id: run_id,
            agent_label: 'other agent',
          },
          h.b,
        ),
      ).structured.run_id,
    );
    const other = expectToolError(
      await h.call(
        'ask_owner',
        {
          id: 'RCP-17',
          run_id: other_run_id,
          ...askForm('Which export format?'),
        },
        h.b,
      ),
      'validation',
    );
    expect(other.message).toContain('have its coordinator withdraw it');
    expect(other.message).not.toContain(', or withdraw it with withdraw_decision');
  });

  it.each([false, true])(
    'keeps a run waiting and its grant held after reading Q1 with Q2 answered = %s',
    async (answerSecond) => {
      h = await startHarness();
      await grantMetadataRead();
      const run_id = String(
        expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'asking agent' }))
          .structured.run_id,
      );
      const first = String(
        expectOk(
          await h.call('ask_owner', {
            id: 'RCP-17',
            run_id,
            ...askForm('Which layout should we use?'),
          }),
        ).structured.question_id,
      );
      await answer(first);
      const second = String(
        expectOk(
          await h.call('ask_owner', {
            id: 'RCP-17',
            run_id,
            ...askForm('Which export format?'),
          }),
        ).structured.question_id,
      );
      const read = expectOk(await h.call('get_item', { id: 'RCP-17', run_id })).structured.item as {
        open_question: { id: string };
      };
      expect(read.open_question.id).toBe(first);
      if (answerSecond) await answer(second);
      expect(readAt(second)).toBeNull();
      expectToolError(
        await h.call('reserve_grant_action', {
          item_id: 'RCP-17',
          run_id,
          operation: 'read_metadata',
          target: 'host:synthetic',
          environment: 'synthetic',
          role: 'agent',
          action_key: `read-with-q2-${answerSecond ? 'answered' : 'open'}`,
        }),
        'forbidden',
      );
      const state = h.server.runtime.db.sqlite
        .prepare('SELECT state FROM runs WHERE id = ?')
        .get(run_id) as { state: string };
      expect(state.state).toBe('needs_input');
    },
  );

  it('delivers several unread answers to their agent oldest first in context and item', async () => {
    h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
    const first = String(
      expectOk(
        await h.call('ask_owner', { id: 'RCP-17', ...askForm('First choice?'), reach: 'ticket' }),
      ).structured.question_id,
    );
    const second = String(
      expectOk(
        await h.call('ask_owner', { id: 'RCP-17', ...askForm('Second choice?'), reach: 'ticket' }),
      ).structured.question_id,
    );
    await answer(first);
    await answer(second);
    const context = expectOk(await h.call('get_context', { id: 'RCP-17' })).structured.context as {
      item: { open_question: { id: string } };
    };
    expect(context.item.open_question.id).toBe(first);
    const delivered = expectOk(await h.call('get_item', { id: 'RCP-17' })).structured.item as {
      open_question: { id: string };
    };
    expect(delivered.open_question.id).toBe(first);
    expect(readAt(first)).not.toBeNull();
    expect(readAt(second)).toBeNull();
  });

  it('shows an older undelivered answer on the owner page after a newer answer was read', async () => {
    h = await startHarness();
    const first = String(
      expectOk(
        await h.call(
          'ask_owner',
          { id: 'RCP-17', ...askForm('First choice?'), reach: 'ticket' },
          h.a,
        ),
      ).structured.question_id,
    );
    await answer(first);
    const second = String(
      expectOk(
        await h.call(
          'ask_owner',
          { id: 'RCP-17', ...askForm('Second choice?'), reach: 'ticket' },
          h.b,
        ),
      ).structured.question_id,
    );
    await answer(second);
    expectOk(await h.call('get_item', { id: 'RCP-17' }, h.b));
    expect(readAt(first)).toBeNull();
    expect(readAt(second)).not.toBeNull();
    const response = await h.server.request('/api/items/RCP-17');
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      item: { open_question: { id: string } };
      answer_unread: boolean;
      latest_question_status: { question_id: string; delivered_at: string | null };
    };
    expect(page.item.open_question.id).toBe(first);
    expect(page.answer_unread).toBe(true);
    expect(page.latest_question_status).toMatchObject({
      question_id: second,
      delivered_at: expect.any(String),
    });
  });
  it('keeps the newest answered question visible to the owner when another question is open', async () => {
    h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
    const first = String(
      expectOk(
        await h.call('ask_owner', {
          id: 'RCP-17',
          ...askForm('Which layout should we use?'),
          reach: 'ticket',
        }),
      ).structured.question_id,
    );
    const second = String(
      expectOk(
        await h.call('ask_owner', {
          id: 'RCP-17',
          ...askForm('Which export format?'),
          reach: 'ticket',
        }),
      ).structured.question_id,
    );
    await answer(second);
    const response = await h.server.request('/api/items/RCP-17');
    expect(response.status).toBe(200);
    const owner = (await response.json()) as {
      item: { open_question: { id: string; answer: string | null } };
    };
    expect(owner.item.open_question).toMatchObject({
      id: second,
      answer: 'Use the compact layout.',
    });
    expect(readAt(second)).toBeNull();
    expect(first).not.toBe(second);
  });

  it('accepts a second agent on the same item and delivers the earlier answer only to its asker', async () => {
    h = await startHarness();
    const run_id = String(
      expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'first agent' }, h.a))
        .structured.run_id,
    );
    const first = String(
      expectOk(
        await h.call(
          'ask_owner',
          { id: 'RCP-17', run_id, ...askForm('Which layout should we use?') },
          h.a,
        ),
      ).structured.question_id,
    );
    await answer(first);
    const other_run_id = String(
      expectOk(
        await h.call(
          'start_run',
          { id: 'RCP-17', parent_run_id: run_id, agent_label: 'second agent' },
          h.b,
        ),
      ).structured.run_id,
    );

    const second = String(
      expectOk(
        await h.call(
          'ask_owner',
          { id: 'RCP-17', run_id: other_run_id, ...askForm('Which export format?') },
          h.b,
        ),
      ).structured.question_id,
    );
    expect(second).not.toBe(first);
    expect(readAt(first)).toBeNull();

    const other = expectOk(await h.call('get_item', { id: 'RCP-17' }, h.b)).structured.item as {
      open_question: { id: string; answer: string | null };
    };
    expect(other.open_question).toMatchObject({ id: second, answer: null });
    expect(readAt(first)).toBeNull();

    const context = expectOk(await h.call('get_context', { id: 'RCP-17', run_id }, h.a)).structured
      .context as { item: { open_question: { id: string; answer: string | null } } };
    expect(context.item.open_question).toMatchObject({
      id: first,
      answer: 'Use the compact layout.',
    });
    expect(readAt(first)).toBeNull();

    const received = expectOk(await h.call('get_item', { id: 'RCP-17', run_id }, h.a)).structured
      .item as { open_question: { id: string; answer: string | null } };
    expect(received.open_question).toMatchObject({ id: first, answer: 'Use the compact layout.' });
    expect(readAt(first)).not.toBeNull();

    const next = expectOk(await h.call('get_item', { id: 'RCP-17', run_id }, h.a)).structured
      .item as {
      open_question: { id: string; answer: string | null };
    };
    expect(next.open_question).toMatchObject({ id: second, answer: null });
  });

  it('lets the same agent ask again but keeps an existing permission held until the answer is read', async () => {
    h = await startHarness();
    const source = await h.server.request('/api/items/RCP-17/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Authorize one synthetic metadata read.' }),
    });
    expect(source.status).toBe(200);
    const sourceId = ((await source.json()) as { note: { id: string } }).note.id;
    const sourceSeq = (
      h.server.runtime.db.sqlite
        .prepare(
          "SELECT seq FROM events WHERE type = 'owner_note.added' AND json_extract(data, '$.note_id') = ?",
        )
        .get(sourceId) as { seq: number }
    ).seq;
    const grant = await h.server.request('/api/grants', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        project: 'RCP',
        scope: { kind: 'item', id: 'RCP-17' },
        descendants: [],
        source_event_seq: sourceSeq,
        source_version: 1,
        source_ref: sourceId,
        source_kind: 'instruction',
        operation: 'read_metadata',
        target: 'host:synthetic',
        environment: 'synthetic',
        role: 'agent',
        required_outcome: 'One bounded synthetic metadata read.',
        red_lines: [],
        delegated_choices: [],
        owner_only_choices: ['delete'],
        max_uses: 1,
        expires_at: new Date(h.server.clock.now().getTime() + 3_600_000).toISOString(),
      }),
    });
    expect(grant.status, await grant.clone().text()).toBe(200);

    const run_id = String(
      expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'asking agent' })).structured
        .run_id,
    );
    const first = String(
      expectOk(
        await h.call('ask_owner', {
          id: 'RCP-17',
          run_id,
          ...askForm('Which layout should we use?'),
        }),
      ).structured.question_id,
    );
    await answer(first);
    const second = String(
      expectOk(
        await h.call('ask_owner', {
          id: 'RCP-17',
          run_id,
          ...askForm('Which export format?'),
        }),
      ).structured.question_id,
    );
    expect(readAt(first)).toBeNull();
    expectOk(
      await h.call('withdraw_decision', {
        question_id: second,
        run_id,
        reason: 'We can choose this later.',
      }),
    );

    const action = {
      item_id: 'RCP-17',
      run_id,
      operation: 'read_metadata',
      target: 'host:synthetic',
      environment: 'synthetic',
      role: 'agent',
      action_key: 'first-read',
    };
    const coveredAsk = {
      id: 'RCP-17',
      run_id,
      ...askForm('May I read the metadata?'),
      gap: {
        kind: 'action',
        operation: action.operation,
        target: action.target,
        environment: action.environment,
        role: action.role,
        uncovered_field: 'exact_grant',
      },
    };
    const held = expectToolError(await h.call('ask_owner', coveredAsk), 'conflict');
    expect(held.message).toContain('unresolved');
    expectToolError(await h.call('reserve_grant_action', action), 'forbidden');
    expect(readAt(first)).toBeNull();
    expectOk(await h.call('get_item', { id: 'RCP-17', run_id }));
    expect(readAt(first)).not.toBeNull();
    expect(expectOk(await h.call('ask_owner', coveredAsk)).structured.covered).toBeTruthy();
    expectOk(await h.call('reserve_grant_action', action));
  });
});
