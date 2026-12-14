import { afterEach, beforeEach, expect, it } from 'vitest';
import { askForm } from '../helpers.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';
import { ORIGIN, parseSetCookies } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.close();
});

function fixture(epicId: string, ticketId: string, name: string) {
  const db = h.server.runtime.db.sqlite;
  const at = h.server.clock.now().toISOString();
  const insert = db.prepare(
    `INSERT INTO items
       (id, project_key, type, title, description_md, outcome_md, status,
        priority, imported, version, epic_id, created_at, updated_at)
     VALUES (?, 'RCP', ?, ?, '', '', 'ready', 2, 0, 1, ?, ?, ?)`,
  );
  insert.run(epicId, 'Epic', `${name} epic`, null, at, at);
  insert.run(ticketId, 'Implementation', `${name} ticket`, epicId, at, at);
  db.prepare(
    `INSERT INTO roadmap_entries
       (epic_id, rank, promoted_inbox, committed_at, updated_at)
     VALUES (?, ?, 0, ?, ?)`,
  ).run(epicId, Number(epicId.split('-')[1]), at, at);
}

async function answer(ticketId: string, questionId: string) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const response = await h.server.app.request(`${ORIGIN}/api/items/${ticketId}/answer`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ question_id: questionId, text: 'Use the requested answer.' }),
  });
  expect(response.status).toBe(200);
}

it.each([
  ['RCP-801', 'RCP-802', 'Cedar'],
  ['RCP-811', 'RCP-812', 'Juniper'],
])(
  '%s shows a lost ticket answer on its epic and list headlines',
  async (epicId, ticketId, name) => {
    fixture(epicId, ticketId, name);
    const questionId = String(
      expectOk(await h.call('ask_owner', { id: ticketId, ...askForm(`Which ${name} route?`) }))
        .structured.question_id,
    );
    await answer(ticketId, questionId);
    const askingSession = String(
      (expectOk(await h.call('whoami')).structured as { session_id: string }).session_id,
    );
    await h.a.close();
    await h.server.app.request(`${ORIGIN}/mcp`, {
      method: 'DELETE',
      headers: {
        'mcp-session-id': askingSession,
        authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
      },
    });
    expectOk(await h.call('claim_lead', { id: epicId, agent_label: `${name} producer` }, h.b));
    const successor = await h.server.request(`/api/questions/${questionId}/successor`);
    expect(successor.status).toBe(200);
    expect(await successor.json()).toMatchObject({
      status: 'lost',
      candidates: [expect.objectContaining({ item_id: epicId })],
    });
    const needs = await h.server.request('/api/needs-you?scope=RCP');
    expect(needs.status).toBe(200);
    expect((await needs.json()).owner_actions).toContainEqual(
      expect.objectContaining({ sources: expect.arrayContaining([questionId]) }),
    );
    const page = await h.server.request(`/api/items/${epicId}`);
    expect(page.status).toBe(200);
    expect((await page.json()).headline).toMatchObject({
      state: 'pick',
      text: 'The agent that asked you is gone. Who should get your answer?',
      detail: expect.stringContaining('You answered on Nov 6.'),
    });
  },
);
