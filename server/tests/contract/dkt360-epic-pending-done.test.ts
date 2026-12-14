import { afterEach, beforeEach, expect, it } from 'vitest';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build' } });
});
afterEach(async () => h.close());

async function fixture() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Reviewed release',
        status: 'planning',
        outcome_md: 'Complete the release on Dev.',
        acceptance: ['Dev journey passes.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Build for review',
        epic,
        status: 'planning',
        outcome_md: 'Complete the build.',
        acceptance: ['Build works.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const run_id = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  const sql = h.server.runtime.db.sqlite;
  sql.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  sql.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id,
      checks: [
        { text: 'Integrated journey on Dev', state: 'pass', evidence: 'Dev journey passed.' },
        { text: 'Production smoke', state: 'todo' },
      ],
    }),
  );
  return { epic, run_id };
}

it('an open historical Production smoke check creates no pending step and does not hold manual Done', async () => {
  const { epic, run_id } = await fixture();
  const state = evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });
  expect(state.pending_steps ?? []).toEqual([]);
  expectOk(await h.call('set_status', { id: epic, status: 'done', run_id }));
  expect(
    h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic),
  ).toEqual({ status: 'done' });
  expect(
    h.server.runtime.db.sqlite
      .prepare(
        "SELECT state, evidence FROM agent_checks WHERE item_id = ? AND text = 'Production smoke'",
      )
      .get(epic),
  ).toEqual({ state: 'todo', evidence: null });
});

it('an ordinary unfinished review check still holds the epic', async () => {
  const { epic, run_id } = await fixture();
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id,
      checks: [
        { text: 'Integrated journey on Dev', state: 'pass', evidence: 'Dev journey passed.' },
        { text: 'Production smoke', state: 'todo' },
        { text: 'Review environment accessibility check', state: 'todo' },
      ],
    }),
  );
  const refused = await h.call('set_status', { id: epic, status: 'done', run_id });
  expect(refused.structuredContent).toMatchObject({ code: 'release_gates' });
  expect(refused.content.find((part) => part.type === 'text')?.text).toContain(
    'Review environment accessibility check',
  );
});

it('keeps the DKT-360 owner exception and its status-only Undo for a real review check', async () => {
  const { epic, run_id } = await fixture();
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id,
      checks: [{ text: 'Review environment accessibility check', state: 'todo' }],
    }),
  );
  const version = (
    h.server.runtime.db.sqlite.prepare('SELECT version FROM items WHERE id = ?').get(epic) as {
      version: number;
    }
  ).version;
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const headers = {
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
    'x-docket-csrf': cookies.docket_csrf!.value,
    'content-type': 'application/json',
  };
  const agent = await h.call('set_status', {
    id: epic,
    status: 'done',
    run_id,
    override_reason: 'Agent bypass',
  });
  expect(agent.structuredContent).toMatchObject({ code: 'forbidden' });
  const accepted = await h.server.app.request(`${ORIGIN}/api/items/${epic}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      expected_version: version,
      status: 'done',
      override_reason: 'Owner accepts a review-check exception.',
    }),
  });
  expect(accepted.status, await accepted.clone().text()).toBe(200);
  const mutation = ((await accepted.json()) as { mutation_id: string }).mutation_id;
  expect(
    h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic),
  ).toEqual({ status: 'done' });
  const undo = await h.server.app.request(`${ORIGIN}/api/mutations/${mutation}/undo`, {
    method: 'POST',
    headers,
    body: '{}',
  });
  expect(undo.status).toBe(200);
  expect(
    h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic),
  ).toEqual({ status: 'progress' });
});
