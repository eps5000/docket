/** DKT-747: an item wait follows the answers its authenticated run can read. */
import { afterEach, expect, it } from 'vitest';
import { askForm, readVersion } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const sessionOf = (run: string) => {
  const row = h!.server.runtime.db.sqlite
    .prepare('SELECT session_id FROM runs WHERE id = ?')
    .get(run) as { session_id: string };
  return row.session_id;
};

async function wait(run: string | undefined, session: string | undefined, ref?: string) {
  const params = new URLSearchParams({ until_decision: 'RCP-17', timeout_s: '0', format: 'text' });
  if (run) params.set('run', run);
  if (ref) params.set('decision_ref', ref);
  const response = await h!.server.app.request(`${ORIGIN}/agent/changes/wait?${params}`, {
    headers: session ? { 'mcp-session-id': session } : {},
  });
  return { status: response.status, text: await response.text() };
}

it('wakes only run A for its ready answer while run B still needs the owner', async () => {
  h = await startHarness();
  const runA = String(
    expectOk(await h.call('claim_lead', { id: 'RCP-17', agent_label: 'A' }, h.a)).structured.run_id,
  );
  const runB = String(
    expectOk(
      await h.call('start_run', { id: 'RCP-17', parent_run_id: runA, agent_label: 'B' }, h.b),
    ).structured.run_id,
  );
  const questionA = String(
    expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runA, ...askForm('Choice A?') }, h.a),
    ).structured.question_id,
  );
  const questionB = String(
    expectOk(
      await h.call('ask_owner', { id: 'RCP-17', run_id: runB, ...askForm('Choice B?') }, h.b),
    ).structured.question_id,
  );
  const pending = await wait(runA, sessionOf(runA));
  expect(pending.status, pending.text).toBe(200);
  const ref = /^timeout decision_ref=(RCP-17_\d+)\n$/.exec(pending.text)?.[1];
  expect(ref, pending.text).toBeDefined();

  const answer = await h.server.app.request(`${ORIGIN}/api/items/RCP-17/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      question_id: questionA,
      ...readVersion(h.server.runtime.db.sqlite, questionA),
      text: 'A answer',
    }),
  });
  expect(answer.status, await answer.clone().text()).toBe(200);
  h.server.clock.advance(120_000);

  expect(await wait(undefined, undefined, ref)).toEqual({
    status: 200,
    text: `timeout decision_ref=${ref}\n`,
  });
  expect(await wait(runB, sessionOf(runB), ref)).toEqual({
    status: 200,
    text: `timeout decision_ref=${ref}\n`,
  });
  expect(await wait(runA, sessionOf(runA), ref)).toEqual({
    status: 200,
    text: `changed decision_ref=${ref}\n`,
  });
  const readA = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runA }, h.a)).structured
    .item as { questions?: { id: string; answer: string | null }[] };
  expect(readA.questions?.find((q) => q.id === questionA)?.answer).toBe('A answer');
  expect(
    h.server.runtime.db.sqlite
      .prepare('SELECT read_by_agent_at FROM questions WHERE id = ?')
      .get(questionA),
  ).toMatchObject({ read_by_agent_at: expect.any(String) });
  const readB = expectOk(await h.call('get_item', { id: 'RCP-17', run_id: runB }, h.b)).structured
    .item as { questions?: { id: string; answer: string | null }[] };
  expect(readB.questions?.find((q) => q.id === questionA)?.answer).toBeNull();
  expect(readB.questions?.find((q) => q.id === questionB)?.answer).toBeNull();
});
