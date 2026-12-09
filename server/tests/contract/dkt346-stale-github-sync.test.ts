import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { publishGithubSyncHealth } from '../../src/domain/sync.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { stateToken } from '../../src/domain/workflow/token.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

it('uses a reported merged PR when the synced GitHub source is stale', async () => {
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Stale GitHub PR fact',
        status: 'planning',
        outcome_md: 'Deliver a change.',
        acceptance: ['The change is merged.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  const staleAt = new Date(Date.parse(now) - 20 * 60_000).toISOString();
  sql
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now, now);
  sql
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', 'eps5000/docket', 'warn', ?, ?)",
    )
    .run(now, now);
  sql
    .prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, records_total, detail, created_at, updated_at) VALUES ('github', 60000, ?, ?, 1, ?, ?, ?)",
    )
    .run(
      staleAt,
      staleAt,
      JSON.stringify({ repos: { 'eps5000/docket': { last_sync_at: staleAt } } }),
      staleAt,
      staleAt,
    );
  sql.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
  const runId = expectOk(
    await h.call('claim_lead', { id: ticket, agent_label: 'stale-github-fact' }),
  ).structured.run_id as string;
  expectOk(
    await h.call('link_artifact', {
      id: ticket,
      kind: 'pr',
      label: 'Reported merged PR',
      state: 'merged',
      run_id: runId,
    }),
  );
  sql
    .prepare(
      "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/docket', 346, 'Stale PR', 'stale', 'open', 'pending', ?, ?, ?, ?)",
    )
    .run('eps5000/docket#346', now, now, now, now);
  sql
    .prepare(
      "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
    )
    .run(`eps5000/docket#346|${ticket}`, 'eps5000/docket#346', ticket, now, now);

  for (const facts of [
    computeFacts(h.server.runtime.db, ticket, now),
    pageTicketFacts(h.server.runtime.db, [ticket], true, undefined, now).get(ticket)!.facts,
  ]) {
    expect(facts.pr_open).toBe(false);
    expect(facts.pr_merged).toBe(true);
  }
  const before = stateToken(h.server.runtime.db, ticket);
  const silentProblem = h.server.runtime.services.views
    .needsYou(readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()), {
      scope: 'RCP',
    })
    .problems.find((row) => row.kind === 'github_sync');
  expect(silentProblem?.explanation?.fix).toMatch(/Restart Docket Sync/);
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(true);
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(before);
  expect(
    sql.prepare("SELECT summary FROM events WHERE type = 'github.sync_health_changed'").all(),
  ).toEqual([expect.objectContaining({ summary: expect.stringMatching(/restart Docket Sync/) })]);

  sql.prepare('DELETE FROM artifacts WHERE item_id = ?').run(ticket);
  for (const facts of [
    computeFacts(h.server.runtime.db, ticket, now),
    pageTicketFacts(h.server.runtime.db, [ticket], true, undefined, now).get(ticket)!.facts,
  ]) {
    expect(facts.pr_open).toBe(false);
    expect(facts.pr_merged).toBe(false);
  }

  const prepare = vi.spyOn(sql, 'prepare');
  pageTicketFacts(h.server.runtime.db, [ticket], true, undefined, now);
  const query = prepare.mock.calls
    .map(([statement]) => statement)
    .find((statement) => statement.includes("json_object('state', p.state"));
  prepare.mockRestore();
  expect(query).toBeDefined();
  const plan = sql.prepare(`EXPLAIN QUERY PLAN ${query}`).all(JSON.stringify([ticket])) as {
    detail: string;
  }[];
  expect(plan.some((step) => step.detail.includes('github_pr_links_item'))).toBe(true);
  expect(plan.some((step) => step.detail.includes('artifacts_reported_pr'))).toBe(true);
});

it('alerts Overview and the coordinator feed when GitHub collection fails, then clears on recovery', async () => {
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  sql
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now, now);
  sql
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', 'eps5000/docket', 'warn', ?, ?)",
    )
    .run(now, now);
  const ingest = (run: { ok: boolean; error?: string; interval_ms: number }) =>
    h.server.runtime.services.sync.ingest(h.server.runtime.write, 'github', {
      records: [],
      run,
    });
  const view = () =>
    h.server.runtime.services.views.needsYou(
      readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()),
      { scope: 'RCP' },
    );
  const problem = () => view().problems.find((row) => row.kind === 'github_sync');
  ingest({ ok: true, interval_ms: 60_000 });
  expect(problem()).toBeUndefined();
  ingest({ ok: false, error: 'gh_signed_out', interval_ms: 60_000 });
  expect(problem()?.explanation?.fix).toMatch(/gh auth login/);
  expect(problem()?.explanation?.who).toBe('agent');
  expect(view().owner_actions?.some((action) => action.id.startsWith('problem:github_sync'))).toBe(
    false,
  );
  expect(
    sql.prepare("SELECT summary FROM events WHERE type = 'github.sync_health_changed'").all(),
  ).toEqual([expect.objectContaining({ summary: expect.stringMatching(/gh auth login/) })]);
  ingest({ ok: true, interval_ms: 60_000 });
  expect(problem()).toBeUndefined();
});
