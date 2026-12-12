import { afterEach, beforeEach, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { seedFreshGithubSource } from './fresh-github-source.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build,release' } });
});
afterEach(() => h.close());

async function gf538(options: { finish?: boolean; suffix?: string; mergedAt?: string } = {}) {
  const suffix = options.suffix ?? 'first';
  const mergedAt = options.mergedAt ?? '2026-11-05T10:00:00Z';
  seedFreshGithubSource(
    h.server.runtime.db,
    h.server.runtime.clock().toISOString(),
    'eps5000/recipes',
  );
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: `GF-538 production wait ${suffix}`,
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
        title: `Completed work ${suffix}`,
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
  h.server.runtime.db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
  const check = (
    expectOk(await h.call('set_checks', { id: ticket, checks: [{ text: 'Merged build proof' }] }))
      .structured.checks as { id: string }[]
  )[0]!;
  const ticketRun = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'gf-builder' }))
    .structured.run_id as string;
  h.server.runtime.db.sqlite
    .prepare("UPDATE items SET status = 'progress' WHERE id = ?")
    .run(ticket);
  h.server.runtime.db.sqlite
    .prepare(
      'INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, merged_sha, base_branch, default_branch, merged_at, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      `gf-regression-pr-${suffix}`,
      'eps5000/recipes',
      suffix === 'first' ? 9999 : 9998,
      `GF regression ${suffix}`,
      `gf-regression-${suffix}`,
      'merged',
      suffix === 'first' ? 'f'.repeat(40) : 'e'.repeat(40),
      'main',
      'main',
      mergedAt,
      'passed',
      '2026-11-05T09:00:00Z',
      mergedAt,
      mergedAt,
      mergedAt,
    );
  h.server.runtime.db.sqlite
    .prepare(
      'INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      `gf-regression-link-${suffix}`,
      `gf-regression-pr-${suffix}`,
      ticket,
      'primary',
      mergedAt,
      mergedAt,
    );
  expectOk(await h.call('release_lead', { id: epic, run_id, reason: 'Build complete.' }));
  const finish = async () => {
    expectOk(
      await h.call('update_check', {
        id: ticket,
        check_id: check.id,
        state: 'pass',
        evidence: 'Merged build proof verified',
        run_id: ticketRun,
      }),
    );
    expect(
      h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(ticket),
    ).toEqual({ status: 'done' });
  };
  if (options.finish !== false) await finish();
  return { epic, ticket, finish };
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
  const { epic, finish } = await gf538({ finish: false });
  const read = async () => {
    const response = await h.server.request('/api/needs-you?scope=RCP');
    expect(response.status).toBe(200);
    return (await response.json()) as { owner_actions: { kind: string; action_text: string }[] };
  };
  ownerNotes('agents');
  expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
  ownerNotes('owner');
  expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
  await finish();
  expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toHaveLength(1);
  expect(
    evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString()).owner_step?.text,
  ).toBe('update production');
  const epicRead = expectOk(await h.call('get_item', { id: epic, view: 'summary' })).structured
    .item as { workflow_state: { owner_step?: { text: string } } };
  expect(epicRead.workflow_state.owner_step?.text).toBe('update production');
});

it('clears the project ask as soon as Production smoke passes', async () => {
  const { epic } = await gf538();
  ownerNotes('owner');
  const before = await h.server.request('/api/needs-you?scope=RCP');
  expect(
    ((await before.json()) as { owner_actions: { kind: string }[] }).owner_actions.some(
      (x) => x.kind === 'production',
    ),
  ).toBe(true);
  h.server.runtime.db.sqlite
    .prepare(
      "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, provenance, added_by, version, created_at, updated_at) VALUES ('smoke-check', ?, 0, 'Production smoke', 'pass', ?, 'agent', 'gf-producer', 1, ?, ?)",
    )
    .run(
      epic,
      `main ${'f'.repeat(40)}; deployed version 1.2.3`,
      '2026-11-06T11:00:00Z',
      '2026-11-06T11:00:00Z',
    );
  const after = await h.server.request('/api/needs-you?scope=RCP');
  expect(
    ((await after.json()) as { owner_actions: { kind: string }[] }).owner_actions.filter(
      (x) => x.kind === 'production',
    ),
  ).toEqual([]);
});

it('owner defer records the revision and clears the ask; agent credentials are refused', async () => {
  const { epic } = await gf538();
  ownerNotes('owner');
  const before = await h.server.request('/api/needs-you?scope=RCP');
  const ask = (
    (await before.json()) as { owner_actions: { kind: string; sources: string[] }[] }
  ).owner_actions.find((x) => x.kind === 'production');
  expect(ask).toBeDefined();
  const revision = ask!.sources.find((x) => x.startsWith('revision:'))!.slice('revision:'.length);
  const path = '/api/projects/RCP/production-defer';
  const body = JSON.stringify({ revision, reason: 'Wait for the release window.' });
  const agent = await h.server.app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${h.server.runtime.secrets.agentToken()}`,
    },
    body,
  });
  expect(agent.status).toBe(403);
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const ownerHeaders = {
    'content-type': 'application/json',
    cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
    'x-docket-csrf': cookies.docket_csrf!.value,
  };
  const owner = await h.server.app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: ownerHeaders,
    body,
  });
  expect(owner.status).toBe(200);
  const decision = h.server.runtime.db.sqlite
    .prepare(
      "SELECT decision_md FROM decision_records WHERE project_key = 'RCP' AND authority = 'owner' ORDER BY created_at DESC LIMIT 1",
    )
    .get() as { decision_md: string };
  expect(decision.decision_md).toContain(revision);
  const response = await h.server.request('/api/needs-you?scope=RCP');
  const page = (await response.json()) as { owner_actions: { kind: string }[] };
  expect(page.owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
  await gf538({ suffix: 'second', mergedAt: '2026-11-06T10:00:00Z' });
  const next = await h.server.request('/api/needs-you?scope=RCP');
  const nextAsk = (
    (await next.json()) as { owner_actions: { kind: string; sources: string[] }[] }
  ).owner_actions.find((x) => x.kind === 'production');
  expect(nextAsk).toBeDefined();
  expect(nextAsk!.sources).toContain(epic);
  const nextRevision = nextAsk!.sources
    .find((x) => x.startsWith('revision:'))!
    .slice('revision:'.length);
  expect(nextRevision).not.toBe(revision);
  const stale = await h.server.app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ revision, reason: 'Stale page.' }),
  });
  expect(stale.status).toBe(409);
  expect(epic).toBeTruthy();
});
