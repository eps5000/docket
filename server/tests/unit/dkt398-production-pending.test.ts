import { afterEach, beforeEach, expect, it } from 'vitest';
import { productionPending } from '../../src/domain/production-pending.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'DKT');
});
afterEach(() => d.cleanup());

it('lists only Done Docket work merged after the running PR and fails closed on unknown revision', () => {
  const sql = d.sql;
  sql
    .prepare(
      "INSERT OR REPLACE INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('DKT', 'eps5000/docket', 'warn', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  for (const [id, merged_at, item] of [
    ['aaaaaaa', '2026-12-01T10:00:00Z', 'DKT-1'],
    ['bbbbbbb', '2026-12-01T09:00:00Z', 'DKT-2'],
    ['ccccccc', '2026-12-02T10:00:00Z', 'DKT-3'],
  ] as const) {
    sql
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, merged_sha, base_branch, default_branch, merged_at, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/docket', ?, ?, 'main', 'merged', 0, ?, 'main', 'main', ?, 'passed', ?, ?, ?, ?)",
      )
      .run(
        id,
        id === 'aaaaaaa' ? 1 : id === 'bbbbbbb' ? 2 : 3,
        id,
        id.repeat(6).slice(0, 40),
        merged_at,
        merged_at,
        merged_at,
        merged_at,
        merged_at,
      );
    if (id !== 'aaaaaaa') {
      sql
        .prepare(
          "INSERT INTO items (id, project_key, type, title, status, priority, version, created_at, updated_at) VALUES (?, 'DKT', 'Implementation', ?, 'done', 2, 1, ?, ?)",
        )
        .run(item, item, merged_at, merged_at);
      sql
        .prepare(
          "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
        )
        .run(`link-${id}`, id, item, merged_at, merged_at);
    }
  }
  expect(
    productionPending(d.server.runtime.db, 'all', '1.2.3+gaaaaaaa').waiting.map((x) => x.id),
  ).toEqual(['DKT-3']);
  expect(productionPending(d.server.runtime.db, 'all', '1.2.3+gccccccc').waiting).toEqual([]);
  expect(productionPending(d.server.runtime.db, 'all', '1.2.3').waiting).toEqual([]);
  expect(productionPending(d.server.runtime.db, 'all', '1.2.3').unknown_reason).toMatch(
    /revision/i,
  );
  expect(productionPending(d.server.runtime.db, 'all', '1.2.3+gddddddd').waiting).toEqual([]);
  expect(productionPending(d.server.runtime.db, 'all', '1.2.3+gddddddd').unknown_reason).toMatch(
    /uniquely/,
  );
});
