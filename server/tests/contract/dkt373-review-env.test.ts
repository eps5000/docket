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

  it('keeps a GF-shaped ticket in progress after red main CI and delivers it after a later deployed main commit', async () => {
    const db = h.server.runtime.db.sqlite;
    const now = h.server.runtime.clock().toISOString();
    const merge = 'a'.repeat(40);
    const deployed = 'b'.repeat(40);
    const old = '0'.repeat(40);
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
    ).run(
      now,
      now,
      JSON.stringify({ repos: { 'eps5000/gameflow-app': { last_sync_at: now } } }),
      now,
      now,
    );
    for (const [number, sha, mergedAt] of [
      [990, old, '2026-11-06T09:00:00Z'],
      [993, merge, '2026-11-06T09:33:10Z'],
      [995, deployed, '2026-11-06T09:52:32Z'],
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
    expect(
      pageTicketFacts(h.server.runtime.db, ['RCP-373']).get('RCP-373')?.facts.reached_review_env,
    ).toBe(false);
    db.prepare(
      "INSERT INTO artifacts (id, item_id, kind, label, state, provenance, created_at, updated_at) VALUES ('agent_claim', 'RCP-373', 'deploy', 'gameflow-dev', 'success', 'agent', ?, ?)",
    ).run(now, now);
    expect(computeFacts(h.server.runtime.db, 'RCP-373', now).reached_review_env).toBe(false);
    const deployment = {
      key: 'deployment:eps5000/gameflow-app#8437398511',
      kind: 'deployment',
      repo: 'eps5000/gameflow-app',
      environment: 'gameflow-dev',
      deployment_id: 8437398511,
      sha: deployed,
      status_at: '2026-11-06T10:08:26Z',
    };
    const post = async (record: typeof deployment) => {
      const response = await h.server.request('/api/sync/github', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ records: [record], run: { ok: true, interval_ms: 60_000 } }),
      });
      expect(response.status).toBe(200);
      return response.json() as Promise<{ accepted: number; changed: number }>;
    };
    expect(
      await post({
        ...deployment,
        key: 'deployment:eps5000/gameflow-app#8437000000',
        deployment_id: 8437000000,
        sha: old,
        status_at: '2026-11-06T09:15:00Z',
      }),
    ).toMatchObject({ accepted: 1, changed: 0 });
    expect(computeFacts(h.server.runtime.db, 'RCP-373', now).reached_review_env).toBe(false);
    expect(await post(deployment)).toMatchObject({ accepted: 1, changed: 1 });
    expect(await post(deployment)).toMatchObject({ accepted: 1, changed: 0 });
    const after = computeFacts(h.server.runtime.db, 'RCP-373', now);
    expect(after.reached_review_env).toBe(true);
    expect(db.prepare("SELECT status FROM items WHERE id = 'RCP-373'").get()).toEqual({
      status: 'done',
    });
    expect(evaluate(h.server.runtime.db, 'RCP-373', now).status).toBe('done');
  });
});
