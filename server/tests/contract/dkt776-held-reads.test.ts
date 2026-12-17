/** DKT-776: held answers do not change any agent decision read or decision print. */
import { afterEach, expect, it } from 'vitest';
import { askForm, readVersion } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
afterEach(() => h?.close());

it('keeps list, item and every context budget stable in text and structured reads until the rule answer is given', async () => {
  h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const run_id = String(
    expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'dkt776-contract' }))
      .structured.run_id,
  );
  const created = await h.server.request('/api/decisions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project: 'RCP',
      scope: { kind: 'project' },
      title: 'Recipes show amounts per 100 g',
      decision: 'Every recipe shows amounts per 100 g.',
    }),
  });
  expect(created.status).toBe(200);
  const named = String(((await created.json()) as { decision: { id: string } }).decision.id);
  const asked = expectOk(
    await h.call('ask_owner', {
      id: 'RCP-17',
      ...askForm('Which amount do recipes show?'),
      reach: 'project',
      rule: { text: 'Recipes show amounts per serving.', replaces: named },
      run_id,
    }),
  );
  const question = String(asked.structured.question_id);
  type Reply = { text: string; structured: Record<string, unknown> };
  const read = async (tool: string, args: Record<string, unknown>): Promise<Reply> => {
    const result = expectOk(await h.call(tool, args, h.b));
    return { text: result.text, structured: result.structured };
  };
  const cases: { tool: string; args: Record<string, unknown>; key: string }[] = [
    { tool: 'list_decisions', args: { project: 'RCP', in_scope_of: 'RCP-17' }, key: 'items' },
    ...(['summary', 'standard', 'full'] as const).map((view) => ({
      tool: 'get_item',
      args: { id: 'RCP-17', view },
      key: 'item',
    })),
    ...(['small', 'medium', 'large'] as const).map((budget) => ({
      tool: 'get_context',
      args: { id: 'RCP-17', budget },
      key: 'context',
    })),
  ];
  const before = await Promise.all(cases.map(({ tool, args }) => read(tool, args)));
  const saved = await h.server.request('/api/items/RCP-17/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id: question,
      ...readVersion(h.server.runtime.db.sqlite, question),
      option: 'Per serving',
    }),
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  const after = await Promise.all(cases.map(({ tool, args }) => read(tool, args)));
  const print = (reply: Reply) => /\.d([0-9a-f]{8})$/.exec(String(reply.structured.token))?.[1];
  for (const [i, { tool, key }] of cases.entries()) {
    const a = before[i]!;
    const b = after[i]!;
    if (tool === 'list_decisions') {
      expect(b, tool).toEqual(a);
      continue;
    }
    expect(print(b), `${tool} ${String(cases[i]!.args.view ?? cases[i]!.args.budget)}`).toBe(
      print(a),
    );
    const decisions = (reply: Reply) => {
      const part = reply.structured[key] as Record<string, unknown>;
      return part?.decisions;
    };
    expect(decisions(b), `${tool} decisions`).toEqual(decisions(a));
    expect(b.text.includes(`v2 ${named}`), `${tool} text`).toBe(false);
  }
  const ownerList = await h.server.request('/api/decisions?project=RCP&include_inactive=true');
  expect(ownerList.status).toBe(200);
  const ownerRows = (await ownerList.json()) as { items: { id: string; version: number }[] };
  expect(ownerRows.items.find((row) => row.id === named)?.version).toBe(2);
  const staleOwnerWrite = await h.server.request(`/api/decisions/${named}/build`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected_version: 1, building_ticket_id: 'RCP-17' }),
  });
  expect(staleOwnerWrite.status).toBe(409);
  await h.call('get_context', { id: 'RCP-17', run_id }, h.a); // Give the answer.
  const given = await read('list_decisions', { project: 'RCP', include_inactive: true });
  expect(given.text).toContain(named);
  expect(given.structured.items).not.toEqual(before[0]!.structured.items);
  const namedGiven = (
    given.structured.items as { id: string; status: string; version: number }[]
  ).find((row) => row.id === named);
  expect(namedGiven).toMatchObject({ status: 'superseded', version: 2 });
  const newId = h.server.runtime.db.sqlite
    .prepare('SELECT decision_id FROM questions WHERE id = ?')
    .get(question) as { decision_id: string };
  const newDecision = (given.structured.items as { id: string; version: number }[]).find(
    (row) => row.id === newId.decision_id,
  );
  expect(newDecision?.version).toBe(1);
});

it('advances an earlier given decision when a changed plain answer is delivered', async () => {
  h = await startHarness({ env: { DOCKET_SEVERAL_QUESTIONS: 'on' } });
  const run_id = String(
    expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'dkt776-change' })).structured
      .run_id,
  );
  const asked = expectOk(
    await h.call('ask_owner', {
      id: 'RCP-17',
      ...askForm('Which amount does the card show?'),
      reach: 'ticket',
      run_id,
    }),
  );
  const question = String(asked.structured.question_id);
  const answer = async (option: string, change = false) => {
    const saved = await h.server.request(
      change ? `/api/questions/${question}/answer` : '/api/items/RCP-17/answer',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(!change ? { question_id: question } : {}),
          ...readVersion(h.server.runtime.db.sqlite, question),
          option,
        }),
      },
    );
    expect(saved.status, await saved.clone().text()).toBe(200);
  };
  await answer('Per serving');
  await h.call('get_context', { id: 'RCP-17', run_id }, h.a);
  const first = h.server.runtime.db.sqlite
    .prepare('SELECT decision_id FROM questions WHERE id = ?')
    .get(question) as { decision_id: string };
  await answer('Per 100 g', true);
  const read = async () => {
    const result = expectOk(
      await h.call('list_decisions', { project: 'RCP', include_inactive: true }, h.b),
    );
    return (result.structured.items as { id: string; status: string; version: number }[]).find(
      (row) => row.id === first.decision_id,
    );
  };
  expect(await read()).toMatchObject({ status: 'active', version: 1 });
  await h.call('get_context', { id: 'RCP-17', run_id }, h.a);
  expect(await read()).toMatchObject({ status: 'superseded', version: 2 });
});
