import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { githubSyncTrouble, publishGithubSyncHealth } from '../../src/domain/sync.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { stateToken } from '../../src/domain/workflow/token.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { seedFreshGithubSource } from './fresh-github-source.js';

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
  expect(
    (
      (
        expectOk(await h.call('get_item', { id: ticket })).structured.item as {
          workflow_state: { pr_fact_source?: string };
        }
      ).workflow_state as {
        pr_fact_source?: string;
      }
    ).pr_fact_source,
  ).toBe('reported');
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
      records: run.ok
        ? [
            {
              key: 'repo:eps5000/docket',
              kind: 'repo' as const,
              repo: 'eps5000/docket',
              ok: true,
              error: null,
              at: now,
            },
          ]
        : [],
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
  expect(
    sql
      .prepare("SELECT summary FROM events WHERE type = 'github.sync_health_changed' ORDER BY seq")
      .all(),
  ).toEqual([
    expect.objectContaining({ summary: expect.stringMatching(/gh auth login/) }),
    expect.objectContaining({ summary: expect.stringMatching(/cleared/) }),
  ]);
});

it('changes the known token when a silent source crosses the PR fact freshness boundary', async () => {
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Freshness boundary',
        status: 'planning',
        outcome_md: 'Deliver a change.',
        acceptance: ['The change is merged.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  const fourMinutesAgo = new Date(Date.parse(now) - 4 * 60_000).toISOString();
  const sixteenMinutesLater = new Date(Date.parse(now) + 12 * 60_000).toISOString();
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
      fourMinutesAgo,
      fourMinutesAgo,
      JSON.stringify({ repos: { 'eps5000/docket': { last_sync_at: fourMinutesAgo } } }),
      now,
      now,
    );
  sql
    .prepare(
      "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/docket', 346, 'PR', 'branch', 'open', 'pending', ?, ?, ?, ?)",
    )
    .run('eps5000/docket#346', now, now, now, now);
  sql
    .prepare(
      "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
    )
    .run(`eps5000/docket#346|${ticket}`, 'eps5000/docket#346', ticket, now, now);
  expect(githubSyncTrouble(h.server.runtime.db, now, () => true)).toBeNull();
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(false);
  expect(computeFacts(h.server.runtime.db, ticket, now).pr_open).toBe(true);
  expect(
    (
      expectOk(await h.call('get_item', { id: ticket })).structured.item as {
        workflow_state: { pr_fact_source?: string };
      }
    ).workflow_state.pr_fact_source,
  ).toBe('sync');
  const before = stateToken(h.server.runtime.db, ticket);
  expect(githubSyncTrouble(h.server.runtime.db, sixteenMinutesLater, () => true)).not.toBeNull();
  expect(publishGithubSyncHealth(h.server.runtime.write, sixteenMinutesLater)).toBe(true);
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(before);
  expect(computeFacts(h.server.runtime.db, ticket, sixteenMinutesLater).pr_open).toBe(false);
  vi.spyOn(h.server.runtime, 'clock').mockReturnValue(new Date(sixteenMinutesLater));
  expect(
    (
      expectOk(await h.call('get_item', { id: ticket, known: before })).structured
        .workflow_state as { pr_fact_source?: string }
    ).pr_fact_source,
  ).toBe('unknown');
  sql
    .prepare(
      "UPDATE sync_sources SET last_report_at = ?, last_success_at = ?, detail = ? WHERE name = 'github'",
    )
    .run(
      sixteenMinutesLater,
      sixteenMinutesLater,
      JSON.stringify({ repos: { 'eps5000/docket': { last_sync_at: sixteenMinutesLater } } }),
    );
  expect(publishGithubSyncHealth(h.server.runtime.write, sixteenMinutesLater)).toBe(true);
  expect(
    sql
      .prepare(
        "SELECT json_extract(data, '$.failed') AS failed FROM events WHERE type = 'github.sync_health_changed' ORDER BY seq",
      )
      .all(),
  ).toEqual([{ failed: 1 }, { failed: 0 }]);
  const recoveredToken = stateToken(h.server.runtime.db, ticket);
  sql.prepare("UPDATE sync_sources SET detail = ? WHERE name = 'github'").run(
    JSON.stringify({
      repos: { 'eps5000/docket': { last_sync_at: sixteenMinutesLater, error: 'network' } },
    }),
  );
  expect(githubSyncTrouble(h.server.runtime.db, sixteenMinutesLater, () => true)).not.toBeNull();
  expect(publishGithubSyncHealth(h.server.runtime.write, sixteenMinutesLater)).toBe(true);
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(recoveredToken);
  expect(computeFacts(h.server.runtime.db, ticket, sixteenMinutesLater).pr_open).toBe(false);
});

it('raises a Problem and feed event for an errored repository under a fresh source', () => {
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
  sql
    .prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, records_total, detail, created_at, updated_at) VALUES ('github', 60000, ?, ?, 1, ?, ?, ?)",
    )
    .run(
      now,
      now,
      JSON.stringify({ repos: { 'eps5000/docket': { last_sync_at: now, error: 'network' } } }),
      now,
      now,
    );
  const problem = () =>
    h.server.runtime.services.views
      .needsYou(readContext(h.server.runtime.db, OWNER_ACTOR, h.server.runtime.clock()), {
        scope: 'RCP',
      })
      .problems.find((row) => row.kind === 'github_sync');
  const id = problem()?.id;
  expect(id).toBeDefined();
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(true);
  sql
    .prepare("UPDATE sync_sources SET last_report_at = ? WHERE name = 'github'")
    .run(new Date(Date.parse(now) + 60_000).toISOString());
  expect(problem()?.id).toBe(id);
  sql
    .prepare(
      "UPDATE sync_sources SET last_success_at = NULL, last_error = 'network' WHERE name = 'github'",
    )
    .run();
  const neverSucceededId = problem()?.id;
  sql
    .prepare("UPDATE sync_sources SET last_report_at = ? WHERE name = 'github'")
    .run(new Date(Date.parse(now) + 2 * 60_000).toISOString());
  expect(problem()?.id).toBe(neverSucceededId);
});

it('signals each repository fact-source transition while another repository remains failed', async () => {
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  sql
    .prepare(
      "INSERT INTO projects (id, key, name, short_name, color, next_seq, default_satisfied_when, version, created_at, updated_at) VALUES ('prj_GF', 'GF', 'Gameflow', 'GF', '#3b5bdb', 1, 'done', 1, ?, ?)",
    )
    .run(now, now);
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'GF',
        type: 'Implementation',
        title: 'Second repository PR',
        status: 'planning',
        outcome_md: 'Deliver a change.',
        acceptance: ['The PR is merged.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const later = new Date(Date.parse(now) + 16 * 60_000).toISOString();
  const repos = (at: string) => ({
    'example/a': { last_sync_at: at, error: 'network' },
    'example/b': { last_sync_at: at, error: null },
  });
  sql
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now, now);
  for (const [project, repo] of [
    ['RCP', 'example/a'],
    ['GF', 'example/b'],
  ])
    sql
      .prepare(
        'INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(project, repo, 'off', now, now);
  sql
    .prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, records_total, detail, created_at, updated_at) VALUES ('github', 60000, ?, ?, 1, ?, ?, ?)",
    )
    .run(now, now, JSON.stringify({ repos: repos(now) }), now, now);
  sql
    .prepare(
      "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES ('example/b#346', 'example/b', 346, 'PR', 'branch', 'open', 'pending', ?, ?, ?, ?)",
    )
    .run(now, now, now, now);
  sql
    .prepare(
      "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, 'example/b#346', ?, 'primary', ?, ?)",
    )
    .run(`example/b#346|${ticket}`, ticket, now, now);
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(true);
  expect(computeFacts(h.server.runtime.db, ticket, now).pr_open).toBe(true);
  const aFailed = stateToken(h.server.runtime.db, ticket);
  expect(publishGithubSyncHealth(h.server.runtime.write, later)).toBe(true);
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(aFailed);
  expect(computeFacts(h.server.runtime.db, ticket, later).pr_open).toBe(false);
  sql
    .prepare(
      "UPDATE sync_sources SET last_report_at = ?, last_success_at = ?, detail = ? WHERE name = 'github'",
    )
    .run(later, later, JSON.stringify({ repos: repos(later) }));
  const sourceFailed = stateToken(h.server.runtime.db, ticket);
  expect(publishGithubSyncHealth(h.server.runtime.write, later)).toBe(true);
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(sourceFailed);
  expect(computeFacts(h.server.runtime.db, ticket, later).pr_open).toBe(true);
  const onlyAFailed = stateToken(h.server.runtime.db, ticket);
  sql.prepare("UPDATE sync_sources SET detail = ? WHERE name = 'github'").run(
    JSON.stringify({
      repos: {
        'example/a': { last_sync_at: later, error: 'network' },
        'example/b': { last_sync_at: later, error: 'network' },
      },
    }),
  );
  expect(publishGithubSyncHealth(h.server.runtime.write, later)).toBe(true);
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(onlyAFailed);
  expect(computeFacts(h.server.runtime.db, ticket, later).pr_open).toBe(false);
  expect(
    sql
      .prepare(
        "SELECT json_extract(data, '$.signature') AS signature FROM events WHERE type = 'github.sync_health_changed' ORDER BY seq",
      )
      .all(),
  ).toHaveLength(4);
});

it('advances a primary-linked ticket token when GitHub settings change', async () => {
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Connection change',
        status: 'planning',
        outcome_md: 'Deliver a change.',
        acceptance: ['The PR is merged.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  sql
    .prepare(
      "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES ('example/repo#346', 'example/repo', 346, 'PR', 'branch', 'open', 'pending', ?, ?, ?, ?)",
    )
    .run(now, now, now, now);
  sql
    .prepare(
      "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, 'example/repo#346', ?, 'primary', ?, ?)",
    )
    .run(`example/repo#346|${ticket}`, ticket, now, now);
  seedFreshGithubSource(h.server.runtime.db, now);
  expect(computeFacts(h.server.runtime.db, ticket, now).pr_open).toBe(true);
  const before = stateToken(h.server.runtime.db, ticket);
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'turn GitHub off', args: {} }, (w) =>
    h.server.runtime.services.sync.setGithub(w, { enabled: false }),
  );
  expect(stateToken(h.server.runtime.db, ticket)).not.toBe(before);
  expect(computeFacts(h.server.runtime.db, ticket, now).pr_open).toBe(false);
});

it('clears a failed feed signal when GitHub turns off and reopens it when the dead helper turns on', () => {
  const sql = h.server.runtime.db.sqlite;
  const now = h.server.runtime.clock().toISOString();
  sql
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now, now);
  sql
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', 'example/repo', 'off', ?, ?)",
    )
    .run(now, now);
  sql
    .prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, last_error, records_total, detail, created_at, updated_at) VALUES ('github', 60000, ?, ?, 'network', 1, ?, ?, ?)",
    )
    .run(
      now,
      now,
      JSON.stringify({ repos: { 'example/repo': { last_sync_at: now, error: null } } }),
      now,
      now,
    );
  const toggle = (enabled: boolean) =>
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'toggle GitHub', args: { enabled } },
      (w) => h.server.runtime.services.sync.setGithub(w, { enabled }),
    );
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(true);
  toggle(false);
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(true);
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(false);
  toggle(true);
  expect(publishGithubSyncHealth(h.server.runtime.write, now)).toBe(true);
  expect(
    sql
      .prepare(
        "SELECT json_extract(data, '$.failed') AS failed FROM events WHERE type = 'github.sync_health_changed' ORDER BY seq",
      )
      .all(),
  ).toEqual([{ failed: 1 }, { failed: 0 }, { failed: 1 }]);
});
