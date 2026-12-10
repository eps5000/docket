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

async function ownerHeaders() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  return {
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
    'x-docket-csrf': cookies.docket_csrf!.value,
    'content-type': 'application/json',
  };
}

async function ownerPatch(id: string, body: object) {
  const headers = await ownerHeaders();
  const version = (
    db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
  ).version;
  return h.server.app.request(`${ORIGIN}/api/items/${id}`, {
    method: 'PATCH',
    headers,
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
    expect(owner.status).toBe(409);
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
    const blank = await ownerPatch(epic, { status: 'done', override_reason: '   ' });
    expect(blank.status).toBe(400);
    expect(status(epic)).toBe('progress');
    const owner = await ownerPatch(epic, {
      status: 'done',
      override_reason: 'Owner accepts release without production smoke.',
    });
    expect(owner.status, await owner.text()).toBe(200);
    expect(status(epic)).toBe('done');
    const event = db()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      override_reason: 'Owner accepts release without production smoke.',
    });
  });

  it('keeps engine-owned release open until Production smoke passes', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const { epic, ticket, run_id } = await fixture();
    expect(status(epic)).toBe('progress');
    const agent = await h.call('set_status', { id: epic, status: 'done', run_id });
    expect(agent.structuredContent).toMatchObject({ code: 'release_gates' });
    expect(agent.content.find((part) => part.type === 'text')?.text).toContain('Production smoke');
    expect(agent.content.find((part) => part.type === 'text')?.text).toContain('deployed version');
    expect(status(epic)).toBe('progress');
    const at = h.server.runtime.clock().toISOString();
    const head = 'a'.repeat(40);
    db()
      .prepare(
        `INSERT INTO github_prs (id, repo, number, title, head_branch, state, head_sha, merged_sha,
          ci, opened_at, remote_updated_at, merged_at, created_at, updated_at)
         VALUES ('dkt360/release#1', 'dkt360/release', 1, 'Build release', 'feature/build', 'merged', ?, ?,
          'passed', ?, ?, ?, ?, ?)`,
      )
      .run(head, 'b'.repeat(40), at, at, at, at, at);
    db()
      .prepare(
        `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
         VALUES ('dkt360/release#1|ticket', 'dkt360/release#1', ?, 'primary', ?, ?)`,
      )
      .run(ticket, at, at);
    expectOk(
      await h.call('set_checks', {
        id: epic,
        run_id,
        checks: [
          {
            text: 'Production smoke on the deployed release',
            state: 'pass',
            evidence: `Commit ${head}; deployed version 0.4.1; smoke passed`,
          },
        ],
      }),
    );
    expect(state(epic).pending_steps).toEqual([]);
    expect(status(epic)).toBe('done');
  });

  it('allows a recorded owner exception with release engine writes enabled', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const { epic } = await fixture();
    const owner = await ownerPatch(epic, {
      status: 'done',
      override_reason: 'Owner accepts an exception to the production smoke step.',
    });
    const receipt = (await owner.json()) as { mutation_id: string };
    expect(owner.status, JSON.stringify(receipt)).toBe(200);
    expect(status(epic)).toBe('done');
    const event = db()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(JSON.parse(event.data)).toMatchObject({
      override_reason: 'Owner accepts an exception to the production smoke step.',
    });
    const undo = await h.server.app.request(`${ORIGIN}/api/mutations/${receipt.mutation_id}/undo`, {
      method: 'POST',
      headers: await ownerHeaders(),
      body: '{}',
    });
    expect(undo.status, await undo.text()).toBe(200);
    expect(status(epic)).toBe('progress');
  });
});
