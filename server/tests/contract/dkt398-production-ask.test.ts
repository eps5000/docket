import { afterEach, beforeEach, expect, it } from 'vitest';
import { saveWorkflowEdit } from '../../src/domain/agent-files.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { seedFreshGithubSource } from './fresh-github-source.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { ORIGIN } from '../integration/harness.js';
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
  const reviewAt = h.server.runtime.clock().toISOString();
  h.server.runtime.db.sqlite
    .prepare(
      "INSERT INTO agent_checks (id,item_id,position,text,state,evidence,provenance,added_by,version,created_at,updated_at) VALUES (?,?,0,'Review environment check','pass','Disposable fixture checked','agent','gf-producer',1,?,?)",
    )
    .run(`review_${suffix}`, epic, reviewAt, reviewAt);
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

it.each(['owner', 'agents'] as const)(
  '%s mode keeps a Docket update out of Needs you',
  async (mode) => {
    const { epic, finish } = await gf538({ finish: false });
    ownerNotes(mode);
    const read = async () => {
      const response = await h.server.request('/api/needs-you?scope=RCP');
      expect(response.status).toBe(200);
      return (await response.json()) as { owner_actions: { kind: string; action_text: string }[] };
    };
    expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
    await finish();
    expect((await read()).owner_actions.filter((x) => x.kind === 'production')).toEqual([]);
    expect(
      evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString()),
    ).toMatchObject({
      status: 'done',
    });
  },
);

it('does not create or accept a production defer after the old ask is removed', async () => {
  await gf538();
  ownerNotes('owner');
  const response = await h.server.request('/api/needs-you?scope=RCP');
  expect(
    ((await response.json()) as { owner_actions: { kind: string }[] }).owner_actions,
  ).not.toContainEqual(expect.objectContaining({ kind: 'production' }));
  const defer = await h.server.app.request(`${ORIGIN}/api/projects/RCP/production-defer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: 'old', reason: 'No ask exists.' }),
  });
  expect(defer.status).toBe(404);
});
