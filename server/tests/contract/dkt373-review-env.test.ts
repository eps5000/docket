import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { startHarness, type ContractHarness } from './harness.js';

describe('DKT-373 named review environment', () => {
  let h: ContractHarness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => h.close());

  it('keeps a GF-shaped ticket in progress after red main CI and delivers it after a later deployed main commit', () => {
    const db = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    const merge = 'a'.repeat(40);
    const deployed = 'b'.repeat(40);
    db.prepare(
      "INSERT INTO project_workflows (id, project_key, version_no, content_md, author, created_at, updated_at) VALUES ('wf_gf_deploy', 'RCP', 1, '## Switches\n- Review environment: gameflow-dev', 'owner', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO items (id, project_key, type, title, status, outcome_md, created_at, updated_at) VALUES ('RCP-373', 'RCP', 'Implementation', 'GF-shaped ticket', 'progress', 'Deploy to shared Dev', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO agent_checks (id, item_id, position, text, state, evidence, added_by, created_at, updated_at) VALUES ('chk_gf_deploy', 'RCP-373', 0, 'Journey on shared Dev', 'pass', 'Checked journey', 'agent', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    ).run(JSON.stringify({ enabled: true }), now, now);
    db.prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', 'eps5000/gameflow-app', 'warn', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, records_total, detail, created_at, updated_at) VALUES ('github', 60000, ?, ?, 1, ?, ?, ?)",
    ).run(now, now, JSON.stringify({ repos: { 'eps5000/gameflow-app': { last_sync_at: now } } }), now, now);
    for (const [number, sha, mergedAt] of [
      [993, merge, '2026-12-10T09:33:10Z'],
      [995, deployed, '2026-12-10T09:52:32Z'],
    ] as const) {
      db.prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, merged_sha, base_branch, default_branch, merged_at, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/gameflow-app', ?, 'GF work', 'gf-work', 'merged', 'passed', ?, 'main', 'main', ?, ?, ?, ?, ?)",
      ).run(`eps5000/gameflow-app#${number}`, number, sha, mergedAt, now, now, now, now);
    }
    db.prepare(
      "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES ('gf_link', 'eps5000/gameflow-app#993', 'RCP-373', 'primary', ?, ?)",
    ).run(now, now);
    const before = computeFacts(h.server.runtime.db, 'RCP-373', now);
    expect(before.pr_merged).toBe(true);
    expect(before.reached_review_env).toBe(false);
    expect(evaluate(h.server.runtime.db, 'RCP-373', now).substatus).toBe('reaching_review_env');
    db.prepare("UPDATE sync_sources SET detail = ? WHERE name = 'github'").run(
      JSON.stringify({
        repos: { 'eps5000/gameflow-app': { last_sync_at: now } },
        deployments_by_repo_env: {
          'eps5000/gameflow-app|gameflow-dev': {
            sha: deployed,
            deployment_id: 8437398511,
            status_at: '2026-12-10T10:08:26Z',
          },
        },
      }),
    );
    const after = computeFacts(h.server.runtime.db, 'RCP-373', now);
    expect(after.reached_review_env).toBe(true);
    expect(pageTicketFacts(h.server.runtime.db, ['RCP-373']).get('RCP-373')?.facts.reached_review_env).toBe(true);
    expect(evaluate(h.server.runtime.db, 'RCP-373', now).status).toBe('done');
  });
});
