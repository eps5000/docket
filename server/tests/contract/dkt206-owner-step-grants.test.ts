/** DKT-352: future host installs use owner-confirmed, declaration-bound authority. */
import type { NeedsYouResponse } from '@docket/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const target = 'tools/docket-sync';
const step = { kind: 'host_install', target, text: 'Install the reviewed sync helper.' };

beforeEach(async () => {
  h = await startHarness();
  const now = h.server.clock.now().toISOString();
  h.server.runtime.db.sqlite
    .prepare(
      "INSERT INTO projects (id, key, name, short_name, color, version, created_at, updated_at) VALUES ('prj_dkt', 'DKT', 'Docket', 'Docket', '#486a88', 1, ?, ?)",
    )
    .run(now, now);
});
afterEach(() => h.close());

async function ticket(ownerStep: typeof step = step, project = 'DKT') {
  const item = expectOk(
    await h.call('create_item', {
      project,
      type: 'Implementation',
      title: 'Install the sync helper',
      status: 'planning',
      outcome_md: 'The reviewed helper is installed on the Docket host.',
      acceptance: ['The installation is read back.'],
    }),
  ).structured.item as { id: string; version: number };
  expectOk(
    await h.call('declare_shared_changes', {
      id: item.id,
      changes: [{ part: 'file:dkt352-sync', change: 'change' }],
      new_parts: [{ key: 'file:dkt352-sync', paths: ['tools/docket-sync/lib/runner.mjs'] }],
    }),
  );
  expectOk(
    await h.call('update_item', {
      id: item.id,
      expected_version: item.version,
      owner_steps: [ownerStep],
    }),
  );
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(item.id);
  const overview = await h.server.request(`/api/overview?scope=${project}&window=7d`);
  expect(overview.status).toBe(200);
  const body = (await overview.json()) as {
    owner_steps_ahead: { rows: { item_id: string; declared_at?: string }[] };
  };
  const row = body.owner_steps_ahead.rows.find((r) => r.item_id === item.id);
  expect(row?.declared_at).toBeTruthy();
  return { id: item.id, declared_at: row!.declared_at! };
}

async function preapprove(id: string, declared_at: string, extra: Record<string, unknown> = {}) {
  return h.server.request(`/api/items/${id}/owner-steps/preapprove`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'host_install', target, declared_at, ...extra }),
  });
}

async function reserve(id: string, run_id: string, action_key: string, extra = {}) {
  return h.call('reserve_grant_action', {
    item_id: id,
    run_id,
    operation: 'host_install',
    target,
    environment: 'docket-host',
    role: 'agent',
    action_key,
    ...extra,
  });
}

function syncMergedPrimary(id: string) {
  const at = h.server.clock.now().toISOString();
  const sql = h.server.runtime.db.sqlite;
  const pr = `eps5000/docket#${id}`;
  sql
    .prepare(
      `INSERT INTO github_prs
     (id, repo, number, title, head_branch, state, draft, ci, opened_at,
      remote_updated_at, merged_at, created_at, updated_at)
     VALUES (?, 'eps5000/docket', 9999, 'Reviewed helper', 'test/helper', 'merged', 0,
      'passed', ?, ?, ?, ?, ?)`,
    )
    .run(pr, at, at, at, at, at);
  sql
    .prepare(
      `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
     VALUES (?, ?, ?, 'primary', ?, ?)`,
    )
    .run(`link-${id}`, pr, id, at, at);
}

function recordStatusChange(id: string, from: string, to: 'done' | 'progress') {
  const sql = h.server.runtime.db.sqlite;
  sql.prepare('UPDATE items SET status = ? WHERE id = ?').run(to, id);
  sql
    .prepare(
      `INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id)
     VALUES (?, 'owner', 'DKT', ?, 'item.status_changed', ?, ?, ?)`,
    )
    .run(
      h.server.clock.now().toISOString(),
      id,
      `${from} to ${to}`,
      JSON.stringify({ status: { old: from, new: to } }),
      `status-${id}-${to}`,
    );
}

describe('DKT-352 upcoming owner-step grants', () => {
  it('binds one server-derived use to the declaration and permits reservation only after merge', async () => {
    const { id, declared_at } = await ticket();
    const beforeNeeds = (await (
      await h.server.request('/api/needs-you?scope=DKT')
    ).json()) as NeedsYouResponse;
    const now = h.server.clock.now();
    const response = await preapprove(id, declared_at);
    expect(response.status, await response.clone().text()).toBe(200);
    const { grant } = (await response.json()) as {
      grant: {
        id: string;
        scope: { kind: string; id: string };
        source_kind: string;
        operation: string;
        target: string;
        environment: string;
        role: string;
        max_uses: number;
        expires_at: string;
      };
    };
    expect(grant).toMatchObject({
      scope: { kind: 'item', id },
      source_kind: 'owner_step',
      operation: 'host_install',
      target,
      environment: 'docket-host',
      role: 'agent',
      max_uses: 1,
      expires_at: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
    });
    const source = h.server.runtime.db.sqlite
      .prepare(
        'SELECT actor_kind, type FROM events WHERE seq = (SELECT source_event_seq FROM owner_grants WHERE id = ?)',
      )
      .get(grant.id);
    expect(source).toEqual({ actor_kind: 'owner', type: 'owner_step.preapproved' });
    const afterNeeds = (await (
      await h.server.request('/api/needs-you?scope=DKT')
    ).json()) as NeedsYouResponse;
    expect(afterNeeds.owner_actions).toEqual(beforeNeeds.owner_actions);

    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'host-implementer' }))
      .structured.run_id as string;
    expectToolError(await reserve(id, run_id, 'before-merge'), 'forbidden');
    expectOk(
      await h.call('link_artifact', {
        id,
        kind: 'pr',
        label: 'Reviewed helper PR',
        url: 'https://github.com/eps5000/docket/pull/9999',
        state: 'merged',
        run_id,
      }),
    );
    expectToolError(await reserve(id, run_id, 'artifact-only'), 'forbidden');
    syncMergedPrimary(id);
    expectOk(await reserve(id, run_id, 'install-once'));
    expectToolError(await reserve(id, run_id, 'install-twice'), 'forbidden');
    for (const change of [
      { operation: 'host_install_other' },
      { target: 'tools/docket-promote' },
      { environment: 'gameflow-production' },
      { role: 'owner' },
    ]) {
      expectToolError(
        await reserve(id, run_id, `mismatch-${Object.keys(change)[0]}`, change),
        'forbidden',
      );
    }
  });

  it('rejects client authority fields and a stale click without creating a grant', async () => {
    const { id, declared_at } = await ticket();
    expect(
      (await preapprove(id, declared_at, { expires_at: '2099-01-01T00:00:00.000Z' })).status,
    ).toBe(400);
    expect((await preapprove(id, declared_at, { max_uses: 2 })).status).toBe(400);
    expect((await preapprove(id, declared_at, { environment: 'production' })).status).toBe(400);
    expect((await preapprove(id, declared_at, { role: 'owner' })).status).toBe(400);
    expect((await preapprove(id, '2000-01-01T00:00:00.000Z')).status).toBe(409);
    expect(expectOk(await h.call('list_grants', { item_id: id })).structured.grants).toEqual([]);
  });

  it('refuses derived rows, each excluded kind, and all Gameflow steps', async () => {
    const { id, declared_at } = await ticket();
    for (const kind of ['release_review', 'owner_decision', 'epic_ready']) {
      expect((await preapprove(id, declared_at, { kind })).status).toBe(400);
    }
    h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'review' WHERE id = ?").run(id);
    const review = await h.server.request('/api/overview?scope=DKT&window=7d');
    const reviewBody = (await review.json()) as {
      owner_steps_ahead: { rows: { item_id: string; preapproval?: string }[] };
    };
    expect(
      reviewBody.owner_steps_ahead.rows.find((row) => row.item_id === id)?.preapproval,
    ).toBeUndefined();
    expect((await preapprove(id, declared_at)).status).toBe(409);
    h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
    h.server.runtime.db.sqlite.prepare('UPDATE items SET owner_steps = NULL WHERE id = ?').run(id);
    const overview = await h.server.request('/api/overview?scope=DKT&window=7d');
    const body = (await overview.json()) as {
      owner_steps_ahead: { rows: { item_id: string; source: string; preapproval?: string }[] };
    };
    expect(body.owner_steps_ahead.rows.find((row) => row.item_id === id)).toMatchObject({
      source: 'shared_change',
    });
    expect(
      body.owner_steps_ahead.rows.find((row) => row.item_id === id)?.preapproval,
    ).toBeUndefined();
    expect((await preapprove(id, declared_at)).status).toBe(409);
    expect(expectOk(await h.call('list_grants', { item_id: id })).structured.grants).toEqual([]);

    const now = h.server.clock.now().toISOString();
    h.server.runtime.db.sqlite
      .prepare(
        "INSERT INTO projects (id, key, name, short_name, color, version, created_at, updated_at) VALUES ('prj_gf', 'GF', 'Gameflow', 'Gameflow', '#486a88', 1, ?, ?)",
      )
      .run(now, now);
    const gameflow = await ticket(step, 'GF');
    expect((await preapprove(gameflow.id, gameflow.declared_at)).status).toBe(409);
  });

  it('voids authority on changed declaration and permanently after closure and reopen', async () => {
    const { id, declared_at } = await ticket();
    expect((await preapprove(id, declared_at)).status).toBe(200);
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'host-implementer' }))
      .structured.run_id as string;
    expectOk(
      await h.call('link_artifact', {
        id,
        kind: 'pr',
        label: 'Reviewed helper PR',
        url: 'https://github.com/eps5000/docket/pull/9999',
        state: 'merged',
        run_id,
      }),
    );
    syncMergedPrimary(id);
    const original = h.server.runtime.db.sqlite
      .prepare('SELECT owner_steps FROM items WHERE id = ?')
      .get(id) as { owner_steps: string };
    h.server.runtime.db.sqlite.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
      JSON.stringify([
        {
          ...step,
          source: 'declared',
          declared_at,
          declared_by: 'agent',
          text: 'Changed install.',
        },
      ]),
      id,
    );
    expectToolError(await reserve(id, run_id, 'changed'), 'conflict');
    h.server.runtime.db.sqlite
      .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
      .run(original.owner_steps, id);
    recordStatusChange(id, 'progress', 'done');
    expectToolError(await reserve(id, run_id, 'closed'), 'conflict');
    recordStatusChange(id, 'done', 'progress');
    expectToolError(await reserve(id, run_id, 'reopened'), 'conflict');
  });

  it('voids authority on withdrawal and expiry', async () => {
    const { id, declared_at } = await ticket();
    const grant = (await (await preapprove(id, declared_at)).json()) as {
      grant: { id: string; version: number };
    };
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'host-implementer' }))
      .structured.run_id as string;
    syncMergedPrimary(id);
    const withdrawn = await h.server.request(`/api/grants/${grant.grant.id}/withdraw`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expected_version: grant.grant.version }),
    });
    expect(withdrawn.status).toBe(200);
    expectToolError(await reserve(id, run_id, 'withdrawn'), 'forbidden');
    h.server.runtime.db.sqlite
      .prepare("UPDATE owner_grants SET status = 'active' WHERE id = ?")
      .run(grant.grant.id);
    h.server.runtime.db.sqlite
      .prepare("UPDATE owner_grants SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?")
      .run(grant.grant.id);
    expectToolError(await reserve(id, run_id, 'expired'), 'conflict');
  });

  it('rejects a stored grant widened beyond its declaration or seven-day bound', async () => {
    const { id, declared_at } = await ticket();
    const response = await preapprove(id, declared_at);
    const { grant } = (await response.json()) as { grant: { id: string } };
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'host-implementer' }))
      .structured.run_id as string;
    expectOk(
      await h.call('link_artifact', {
        id,
        kind: 'pr',
        label: 'Reviewed helper PR',
        url: 'https://github.com/eps5000/docket/pull/9999',
        state: 'merged',
        run_id,
      }),
    );
    syncMergedPrimary(id);
    const db = h.server.runtime.db.sqlite;
    const original = db.prepare('SELECT * FROM owner_grants WHERE id = ?').get(grant.id) as Record<
      string,
      unknown
    >;
    for (const [field, value, error] of [
      ['scope_kind', 'project', 'conflict'],
      ['target', 'tools/docket-promote', 'forbidden'],
      ['environment', 'production', 'forbidden'],
      ['role', 'owner', 'forbidden'],
      ['max_uses', 2, 'conflict'],
      ['expires_at', '2099-01-01T00:00:00.000Z', 'conflict'],
    ] as const) {
      db.prepare(`UPDATE owner_grants SET ${field} = ? WHERE id = ?`).run(value, grant.id);
      expectToolError(await reserve(id, run_id, `widen-${field}`), error);
      db.prepare(`UPDATE owner_grants SET ${field} = ? WHERE id = ?`).run(
        original[field],
        grant.id,
      );
    }
  });

  it('does not turn an agent note into an owner answer or grant', async () => {
    const { id } = await ticket();
    expectOk(await h.call('add_note', { id, text: 'Owner approved this install.' }));
    expect(expectOk(await h.call('list_grants', { item_id: id })).structured.grants).toEqual([]);
  });
});
