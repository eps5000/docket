import type { Db } from '../../src/db/client.js';

/** PR fixture rows count as workflow evidence only with a fresh source and repository. */
export function seedFreshGithubSource(db: Db, now: string, repo = 'example/repo'): void {
  const sql = db.sqlite;
  sql
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .run(JSON.stringify({ enabled: true }), now, now);
  sql
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', ?, 'off', ?, ?) ON CONFLICT(project_key) DO UPDATE SET github_repo = excluded.github_repo, updated_at = excluded.updated_at",
    )
    .run(repo, now, now);
  sql
    .prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, records_total, detail, created_at, updated_at) VALUES ('github', 300000, ?, ?, 1, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET last_report_at = excluded.last_report_at, last_success_at = excluded.last_success_at, last_error = NULL, detail = excluded.detail, updated_at = excluded.updated_at",
    )
    .run(
      now,
      now,
      JSON.stringify({ repos: { [repo.toLowerCase()]: { last_sync_at: now, error: null } } }),
      now,
      now,
    );
}
