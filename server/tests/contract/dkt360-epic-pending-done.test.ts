import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';

let h: ContractHarness;
const db = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (db().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const state = (id: string) =>
  evaluate(h.server.runtime.db, id, h.server.runtime.clock().toISOString(), {
    config: h.server.runtime.config,
  });

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build' } });
});
afterEach(async () => {
  await h.close();
});

async function fixture() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Release with a pending smoke step',
        status: 'planning',
        outcome_md: 'Ship the build.',
        acceptance: ['Production smoke passes.'],
      }),
    ).structured.item as { id: string }
  ).id;
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Build for smoke',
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
  db().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  db().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
  db().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
  expectOk(
    await h.call('set_checks', {
      id: epic,
      run_id,
      checks: [{ text: 'Release checklist', state: 'pass', evidence: 'All checks passed' }],
    }),
  );
  expect(state(epic).pending_steps).toEqual([
    expect.objectContaining({
      kind: 'production_smoke',
      label: 'Production smoke',
      satisfied_by: expect.stringContaining('deployed version'),
    }),
  ]);
  return { epic, ticket, run_id };
}

async function ownerPatch(id: string, body: object) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const version = (db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number })
    .version;
  return h.server.app.request(`${ORIGIN}/api/items/${id}`, {
    method: 'PATCH',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ expected_version: version, ...body }),
  });
}

describe('DKT-360 pending release step at Epic Done', () => {
  it('refuses agent and owner direct Done while Production smoke is pending', async () => {
    const { epic, run_id } = await fixture();
    const agent = await h.call('set_status', { id: epic, status: 'done', run_id });
    expect(agent.structuredContent).toMatchObject({ code: 'release_gates' });
    expect(agent.content.find((part) => part.type === 'text')?.text).toContain('Production smoke');
    expect(agent.content.find((part) => part.type === 'text')?.text).toContain('deployed version');
    const owner = await ownerPatch(epic, { status: 'done' });
    expect(owner.status).toBe(400);
    expect(await owner.text()).toContain('Production smoke');
    expect(status(epic)).toBe('progress');
  });

  it('records a reasoned owner override, while an agent cannot use it', async () => {
    const { epic, run_id } = await fixture();
    const agent = await h.call('set_status', {
      id: epic,
      status: 'done',
      run_id,
      override_reason: 'Agent bypass',
    });
    expect(agent.structuredContent).toMatchObject({ code: 'forbidden' });
    const owner = await ownerPatch(epic, {
      status: 'done',
      override_reason: 'Owner accepts release without production smoke.',
    });
    expect(owner.status, await owner.text()).toBe(200);
    expect(status(epic)).toBe('done');
    const event = db()
      .prepare("SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1")
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      override_reason: 'Owner accepts release without production smoke.',
    });
  });
});
