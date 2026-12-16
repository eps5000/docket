import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { askForm } from '../helpers.js';
import { expectForbidden, expectOk, startHarness, type ContractHarness } from './harness.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('DKT-384 owner question settlement contract', () => {
  it('requires a reason to dismiss an answered no-lead question and removes the pending answer', async () => {
    h = await startHarness();
    const runId = String(
      expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'builder' })).structured
        .run_id,
    );
    const questionId = String(
      expectOk(
        await h.call('ask_owner', {
          id: 'RCP-17',
          run_id: runId,
          ...askForm('Which basis?'),
        }),
      ).structured.question_id,
    );
    const request = (path: string, body: unknown) =>
      h!.server.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect(
      (
        await request(
          '/api/items/RCP-17/answer',
          asRead(h!.server.runtime.db.sqlite, { question_id: questionId, text: 'Per serving.' }),
        )
      ).status,
    ).toBe(200);
    expectOk(await h.call('release_lead', { id: 'RCP-17', run_id: runId, reason: 'Handoff.' }));
    const route = await h.server.request(`/api/questions/${questionId}/successor`);
    expect(route.status).toBe(200);
    expect(await route.json()).toMatchObject({
      status: 'not_session_bound',
      note: 'Delivered to the next agent who claims RCP-17.',
    });
    expect((await request(`/api/questions/${questionId}/dismiss`, {})).status).toBe(400);
    const closed = await request(`/api/questions/${questionId}/dismiss`, {
      reason: 'The dependent task is done.',
    });
    expect(closed.status).toBe(200);
    const page = await h.server.request('/api/items/RCP-17');
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      answer_unread: false,
      item: { open_question: null },
    });
    const stored = h.server.runtime.db.sqlite
      .prepare('SELECT answer, withdrawn_reason, read_by_agent_at FROM questions WHERE id = ?')
      .get(questionId) as {
      answer: string;
      withdrawn_reason: string;
      read_by_agent_at: string | null;
    };
    expect(stored).toEqual({
      answer: 'Per serving.',
      withdrawn_reason: 'The dependent task is done.',
      read_by_agent_at: null,
    });
  });

  it('lets only the named coordinator settle an answered no-lead question through MCP', async () => {
    h = await startHarness();
    const runId = String(
      expectOk(
        await h.call('claim_lead', {
          id: 'RCP-17',
          agent_label: 'builder',
        }),
      ).structured.run_id,
    );
    const questionId = String(
      expectOk(
        await h.call('ask_owner', {
          id: 'RCP-17',
          run_id: runId,
          ...askForm('Which basis?'),
        }),
      ).structured.question_id,
    );
    expect(
      (
        await h.server.request('/api/items/RCP-17/answer', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            asRead(h!.server.runtime.db.sqlite, { question_id: questionId, text: 'Per serving.' }),
          ),
        })
      ).status,
    ).toBe(200);
    expectOk(await h.call('release_lead', { id: 'RCP-17', run_id: runId, reason: 'Handoff.' }));
    h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      h!.server.runtime.services.projects.setDefaultSatisfiedWhen(w, {
        key: 'RCP',
        coordinators: ['codex'],
      }),
    );
    expectForbidden(
      await h.call(
        'withdraw_decision',
        {
          question_id: questionId,
          reason: 'The dependent task is done.',
        },
        h.b,
      ),
    );
    expectOk(
      await h.call(
        'withdraw_decision',
        {
          question_id: questionId,
          reason: 'The dependent task is done.',
          coordinator: 'codex',
        },
        h.b,
      ),
    );
    const status = await h.server.request(`/api/questions/${questionId}/successor`);
    expect(await status.json()).toMatchObject({ status: 'withdrawn', candidates: [] });
  });
});
