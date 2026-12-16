/** DKT-295: a released epic producer must not strand an owner answer. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { canDeliverAnswer, questionSuccessorCandidates } from '../../src/domain/messages.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function ownerApi() {
  const app = h.server.app;
  const unlock = await app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return async (path: string, body: unknown) => {
    const response = await app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

async function answeredEpic() {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Synthetic planning epic',
        status: 'planning',
        outcome_md: 'Ship the planned result.',
        acceptance: ['The result is approved.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const oldRun = String(
    expectOk(await h.call('claim_lead', { id, agent_label: 'old producer' })).structured.run_id,
  );
  const questionId = String(
    expectOk(
      await h.call('ask_owner', {
        id,
        run_id: oldRun,
        ...askForm('Which scope should this epic use?'),
      }),
    ).structured.question_id,
  );
  const owner = await ownerApi();
  expect(
    (
      await owner(
        `/api/items/${id}/answer`,
        asRead(h.server.runtime.db.sqlite, {
          question_id: questionId,
          text: 'Use the smaller scope.',
        }),
      )
    ).status,
  ).toBe(200);
  return { id, oldRun, questionId, owner };
}

function question(questionId: string) {
  return h.server.runtime.db.sqlite
    .prepare('SELECT run_id, answer, answered_at, read_by_agent_at FROM questions WHERE id = ?')
    .get(questionId) as {
    run_id: string;
    answer: string;
    answered_at: string;
    read_by_agent_at: string | null;
  };
}

describe('DKT-295 owner answer successor', () => {
  it('GF-234 pre-claim session: a gone asker lets the new producer read and confirm outcomes', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Synthetic session-bound planning epic',
          status: 'planning',
          outcome_md: 'Ship the planned result.',
          acceptance: ['The result is approved.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const questionId = String(
      expectOk(await h.call('ask_owner', { id, ...askForm('Which scope should this epic use?') }))
        .structured.question_id,
    );
    const owner = await ownerApi();
    expect(
      (
        await owner(
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, {
            question_id: questionId,
            text: 'Use the smaller scope.',
          }),
        )
      ).status,
    ).toBe(200);
    const binding = h.server.runtime.db.sqlite
      .prepare('SELECT run_id, asking_session_id, read_by_agent_at FROM questions WHERE id = ?')
      .get(questionId) as {
      run_id: string | null;
      asking_session_id: string;
      read_by_agent_at: string | null;
    };
    expect(binding.run_id).toBeNull();
    await h.a.close();
    await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'DELETE',
      headers: {
        'mcp-session-id': binding.asking_session_id,
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
      },
    });
    const newRun = String(
      expectOk(await h.call('claim_lead', { id, agent_label: 'new producer' }, h.b)).structured
        .run_id,
    );
    expect(
      questionSuccessorCandidates(
        h.server.runtime.db,
        questionId,
        [],
        h.server.clock.now().toISOString(),
      ),
    ).toMatchObject({ status: 'routed_to_lead', note: expect.stringContaining(newRun) });
    const read = expectOk(await h.call('get_item', { id, run_id: newRun }, h.b));
    expect(
      (read.structured.item as { open_question: { answer: string } }).open_question.answer,
    ).toBe('Use the smaller scope.');
    expect(question(questionId).read_by_agent_at).toEqual(expect.any(String));
    expectOk(
      await h.call(
        'ask_owner',
        {
          id,
          run_id: newRun,
          question: 'Do you confirm the outcomes for this epic?',
          context: 'The producer is ready to shape the planning set.',
          why_it_matters: 'The owner must confirm the outcome before planning proceeds.',
          options: [
            {
              label: 'Confirm outcomes',
              description: 'Confirm this outcome.',
              consequences: 'Planning continues.',
              recommended: true,
            },
            {
              label: 'Request changes',
              description: 'Revise this outcome.',
              consequences: 'Planning waits.',
            },
          ],
          recommendation_reason: 'The outcome follows the answer already given.',
          gap: {
            kind: 'non_action',
            category: 'work_scope',
            choice: 'Confirm the epic outcome.',
            boundary: 'Only the owner decides.',
          },
          form: { kind: 'confirm_outcomes', outcomes: 'Ship the planned result.' },
        },
        h.b,
      ),
    );
  });

  it('protects a live pre-claim asker and rejects invalid successor runs', async () => {
    const id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Private session answer',
          status: 'planning',
          outcome_md: 'Ship a private result.',
          acceptance: ['The result is approved.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const questionId = String(
      expectOk(await h.call('ask_owner', { id, ...askForm('Which private scope?') })).structured
        .question_id,
    );
    const owner = await ownerApi();
    expect(
      (
        await owner(
          `/api/items/${id}/answer`,
          asRead(h.server.runtime.db.sqlite, { question_id: questionId, text: 'Small.' }),
        )
      ).status,
    ).toBe(200);
    const bound = h.server.runtime.db.sqlite
      .prepare(
        'SELECT run_id, asked_by, asking_session_id, asking_client FROM questions WHERE id = ?',
      )
      .get(questionId) as {
      run_id: null;
      asked_by: string;
      asking_session_id: string;
      asking_client: string;
    };
    const lead = String(
      expectOk(await h.call('claim_lead', { id, agent_label: 'successor' }, h.b)).structured.run_id,
    );
    const session = String(expectOk(await h.call('whoami', {}, h.b)).structured.session_id);
    const read = () => h.call('get_item', { id, run_id: lead }, h.b);
    expect(
      (expectOk(await read()).structured.item as { open_question: { answer: string | null } })
        .open_question.answer,
    ).toBeNull();
    expect(question(questionId).read_by_agent_at).toBeNull();
    expectOk(await h.call('ask_owner', { id, run_id: lead, ...askForm('Can we continue?') }, h.b));
    expect(question(questionId).read_by_agent_at).toBeNull();

    await h.a.close();
    await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'DELETE',
      headers: {
        'mcp-session-id': bound.asking_session_id,
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
      },
    });
    const child = String(
      expectOk(await h.call('start_run', { id, parent_run_id: lead, agent_label: 'child' }, h.b))
        .structured.run_id,
    );
    const otherItem = (
      expectOk(
        await h.call(
          'create_item',
          {
            project: 'RCP',
            type: 'Epic',
            title: 'Unrelated answer',
            status: 'planning',
            outcome_md: 'Ship another result.',
            acceptance: ['Another result is approved.'],
          },
          h.b,
        ),
      ).structured.item as { id: string }
    ).id;
    const other = String(
      expectOk(await h.call('claim_lead', { id: otherItem, agent_label: 'other' }, h.b)).structured
        .run_id,
    );
    const now = h.server.clock.now().toISOString();
    for (const run_id of ['run_unknown', child, other]) {
      expect(
        canDeliverAnswer(
          h.server.runtime.db,
          { kind: 'agent', client: 'claude', label: null, session_id: session, run_id },
          { ...bound, item_id: id },
          undefined,
          now,
        ),
      ).toBe(false);
      expect(
        (
          expectOk(await h.call('get_item', { id, run_id }, h.b)).structured.item as {
            open_question: { answer: string | null };
          }
        ).open_question.answer,
      ).toBeNull();
    }
    h.server.runtime.db.sqlite.prepare("UPDATE runs SET state = 'parked' WHERE id = ?").run(lead);
    expect(
      (expectOk(await read()).structured.item as { open_question: { answer: string | null } })
        .open_question.answer,
    ).toBeNull();
    h.server.runtime.db.sqlite
      .prepare(
        "UPDATE runs SET state = 'open', lease_expires_at = '2026-11-05T00:00:00.000Z' WHERE id = ?",
      )
      .run(lead);
    expect(
      (expectOk(await read()).structured.item as { open_question: { answer: string | null } })
        .open_question.answer,
    ).toBeNull();
    expect(question(questionId).read_by_agent_at).toBeNull();
  });

  it('GF-234 path: owner releases epic producer, successor reads answer, then confirm_outcomes succeeds', async () => {
    const { id, oldRun, questionId, owner } = await answeredEpic();
    expect(
      (await owner(`/api/items/${id}/handoff-epic`, { reason: 'New producer takes over.' })).status,
    ).toBe(200);
    const newRun = String(
      expectOk(await h.call('claim_lead', { id, agent_label: 'new producer' }, h.b)).structured
        .run_id,
    );
    expect(question(questionId)).toMatchObject({
      run_id: oldRun,
      answer: 'Use the smaller scope.',
      read_by_agent_at: null,
    });
    expect(
      questionSuccessorCandidates(
        h.server.runtime.db,
        questionId,
        [],
        h.server.clock.now().toISOString(),
      ),
    ).toMatchObject({
      status: 'routed_to_lead',
      note: expect.stringContaining(newRun),
    });
    const oldRead = expectOk(await h.call('get_item', { id, run_id: oldRun }));
    expect(
      (oldRead.structured.item as { open_question: { answer: string | null } }).open_question
        .answer,
    ).toBeNull();
    const read = expectOk(await h.call('get_item', { id, run_id: newRun }, h.b));
    expect(
      (read.structured.item as { open_question: { answer: string } }).open_question.answer,
    ).toBe('Use the smaller scope.');
    expect(question(questionId)).toMatchObject({
      run_id: oldRun,
      answer: 'Use the smaller scope.',
      read_by_agent_at: expect.any(String),
    });
    expectOk(
      await h.call(
        'ask_owner',
        {
          id,
          run_id: newRun,
          question: 'Do you confirm the outcomes for this epic?',
          context: 'The producer is ready to shape the planning set.',
          why_it_matters: 'The owner must confirm the outcome before planning proceeds.',
          options: [
            {
              label: 'Confirm outcomes',
              description: 'Confirm this outcome.',
              consequences: 'Planning continues.',
              recommended: true,
            },
            {
              label: 'Request changes',
              description: 'Revise this outcome.',
              consequences: 'Planning waits.',
            },
          ],
          recommendation_reason: 'The outcome follows the answer already given.',
          gap: {
            kind: 'non_action',
            category: 'work_scope',
            choice: 'Confirm the epic outcome.',
            boundary: 'Only the owner decides.',
          },
          form: { kind: 'confirm_outcomes', outcomes: 'Ship the planned result.' },
        },
        h.b,
      ),
    );
  });

  it('refuses random, child, other-item, and expired successor runs', async () => {
    const { id, oldRun, questionId, owner } = await answeredEpic();
    expect(
      (await owner(`/api/items/${id}/handoff-epic`, { reason: 'New producer takes over.' })).status,
    ).toBe(200);
    const successor = String(
      expectOk(await h.call('claim_lead', { id, agent_label: 'successor' }, h.b)).structured.run_id,
    );
    const child = String(
      expectOk(
        await h.call('start_run', { id, parent_run_id: successor, agent_label: 'child' }, h.b),
      ).structured.run_id,
    );
    const otherItem = (
      expectOk(
        await h.call(
          'create_item',
          {
            project: 'RCP',
            type: 'Epic',
            title: 'Other synthetic epic',
            status: 'planning',
            outcome_md: 'Ship an unrelated result.',
            acceptance: ['Unrelated result is delivered.'],
          },
          h.b,
        ),
      ).structured.item as { id: string }
    ).id;
    const other = String(
      expectOk(await h.call('claim_lead', { id: otherItem, agent_label: 'other producer' }, h.b))
        .structured.run_id,
    );
    const session = String(expectOk(await h.call('whoami', {}, h.b)).structured.session_id);
    const bound = { item_id: id, run_id: oldRun, asked_by: 'claude' };
    const now = h.server.clock.now().toISOString();
    for (const run_id of ['run_unknown', child, other]) {
      expect(
        canDeliverAnswer(
          h.server.runtime.db,
          { kind: 'agent', client: 'codex', label: null, session_id: session, run_id },
          bound,
          undefined,
          now,
        ),
      ).toBe(false);
      const read = expectOk(await h.call('get_item', { id, run_id }, h.b));
      expect(
        (read.structured.item as { open_question: { answer: string | null } }).open_question.answer,
      ).toBeNull();
    }
    expect(question(questionId).read_by_agent_at).toBeNull();
    h.server.runtime.db.sqlite
      .prepare("UPDATE runs SET lease_expires_at = '2026-11-05T00:00:00.000Z' WHERE id = ?")
      .run(successor);
    expect(
      canDeliverAnswer(
        h.server.runtime.db,
        { kind: 'agent', client: 'codex', label: null, session_id: session, run_id: successor },
        bound,
        undefined,
        now,
      ),
    ).toBe(false);
    const expired = expectOk(await h.call('get_item', { id, run_id: successor }, h.b));
    expect(
      (expired.structured.item as { open_question: { answer: string | null } }).open_question
        .answer,
    ).toBeNull();
    expect(question(questionId).read_by_agent_at).toBeNull();
  });

  it.each(['agent release', 'finish', 'lease expiry'])(
    'delivers after %s without changing answer provenance',
    async (ending) => {
      const { id, oldRun, questionId } = await answeredEpic();
      if (ending === 'agent release') {
        expectOk(await h.call('release_lead', { id, run_id: oldRun, reason: 'Hand over.' }));
      } else if (ending === 'finish') {
        expectOk(
          await h.call('finish_run', {
            run_id: oldRun,
            result: 'finished',
            summary: 'Planning handoff.',
          }),
        );
      } else {
        h.server.runtime.db.sqlite
          .prepare("UPDATE runs SET lease_expires_at = '2026-11-05T00:00:00.000Z' WHERE id = ?")
          .run(oldRun);
      }
      const newRun = String(
        expectOk(await h.call('claim_lead', { id, agent_label: 'new producer' }, h.b)).structured
          .run_id,
      );
      expect(
        (
          expectOk(await h.call('get_item', { id, run_id: newRun }, h.b)).structured.item as {
            open_question: { answer: string };
          }
        ).open_question.answer,
      ).toBe('Use the smaller scope.');
      expect(question(questionId)).toMatchObject({
        run_id: oldRun,
        answer: 'Use the smaller scope.',
        read_by_agent_at: expect.any(String),
      });
      expectOk(
        await h.call(
          'ask_owner',
          { id, run_id: newRun, ...askForm('What should follow this scope?') },
          h.b,
        ),
      );
    },
  );

  it('keeps an answer bound to a live producer private while another run asks', async () => {
    const { id, oldRun, questionId } = await answeredEpic();
    const read = expectOk(await h.call('get_item', { id }, h.b));
    expect(
      (read.structured.item as { open_question: { answer: string | null } }).open_question.answer,
    ).toBeNull();
    expect(question(questionId).read_by_agent_at).toBeNull();
    const otherRun = String(
      expectOk(await h.call('start_run', { id, parent_run_id: oldRun, agent_label: 'other' }, h.b))
        .structured.run_id,
    );
    expectOk(
      await h.call(
        'ask_owner',
        { id, run_id: otherRun, ...askForm('May we ask another question?') },
        h.b,
      ),
    );
    expect(question(questionId).read_by_agent_at).toBeNull();
  });
});
