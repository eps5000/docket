import { afterEach, beforeEach, expect, it } from 'vitest';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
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
    pageTicketFacts(h.server.runtime.db, [ticket]).get(ticket)!.facts,
  ]) {
    expect(facts.pr_open).toBe(false);
    expect(facts.pr_merged).toBe(true);
  }
});
