import { afterEach, beforeEach, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
});
afterEach(() => h.close());

async function gf538() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'GF-538 production wait',
        status: 'planning',
        outcome_md: 'Release the completed build.',
        acceptance: ['Production smoke is recorded.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Completed work',
        epic,
        status: 'planning',
        outcome_md: 'Build.',
        acceptance: ['Done.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const run_id = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'gf-producer' }))
    .structured.run_id as string;
  h.server.runtime.db.sqlite
    .prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)')
    .run(epic);
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  expectOk(await h.call('release_lead', { id: epic, run_id, reason: 'Build complete.' }));
  return epic;
}

const ownerNotes = (mode: 'owner' | 'agents') => {
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test_notes', args: {} }, (w) =>
    saveWorkflowEdit(w, {
      project: 'RCP',
      content_md: `# Workflow\n\n## Switches\n- Production updates: ${mode}\n`,
      note: null,
      author: 'owner',
      how: 'You saved',
    }),
  );
};

it('GF-538 raises one owner ask and epic waiting line on the very next read only in owner mode', async () => {
  const epic = await gf538();
  const read = async () => {
    const response = await h.server.request('/api/needs-you?scope=RCP');
    expect(response.status).toBe(200);
    return (await response.json()) as { owner_actions: { kind: string; action_text: string }[] };
  };
  ownerNotes('agents');
  expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
  ownerNotes('owner');
  expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toHaveLength(1);
  expect(
    evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString()).owner_step?.text,
  ).toBe('update production');
});

it('owner defer records the revision and clears the ask; agent credentials are refused', async () => {
  const epic = await gf538();
  ownerNotes('owner');
  const path = '/api/projects/RCP/production-defer';
  const body = JSON.stringify({ revision: 'abc1234', reason: 'Wait for the release window.' });
  const agent = await h.server.app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
    },
    body,
  });
  expect(agent.status).toBe(401);
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const owner = await h.server.app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
    },
    body,
  });
  expect(owner.status).toBe(200);
  const decision = h.server.runtime.db.sqlite
    .prepare(
      "SELECT decision_md FROM decision_records WHERE project_key = 'RCP' AND authority = 'owner' ORDER BY created_at DESC LIMIT 1",
    )
    .get() as { decision_md: string };
  expect(decision.decision_md).toContain('abc1234');
  const response = await h.server.request('/api/needs-you?scope=RCP');
  const page = (await response.json()) as { owner_actions: { kind: string }[] };
  expect(page.owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
  expect(epic).toBeTruthy();
});
