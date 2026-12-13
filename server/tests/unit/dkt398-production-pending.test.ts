import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { productionPending, runningDocketRevision } from '../../src/domain/production-pending.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { readAppCommit } from '../../src/version.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'DKT');
});

it('keeps the common Production smoke read to a fixed query count as finished epics grow', () => {
  const addFinishedEpic = (n: number) => {
    const id = `DKT-${n * 2 + 10}`;
    const child = `DKT-${n * 2 + 11}`;
    d.sql
      .prepare(
        "INSERT INTO items (id, project_key, type, title, status, priority, version, created_at, updated_at) VALUES (?, 'DKT', 'Epic', ?, 'progress', 2, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run(id, `Production epic ${n}`);
    d.sql
      .prepare(
        "INSERT INTO items (id, project_key, epic_id, type, title, status, priority, version, created_at, updated_at) VALUES (?, 'DKT', ?, 'Implementation', ?, 'done', 2, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
      )
      .run(child, id, `Finished ticket ${n}`);
    return id;
  };
  const firstId = addFinishedEpic(0);
  const state = evaluate(d.server.runtime.db, firstId, '2026-12-02T00:00:00Z');
  expect(state.substatus).toBe('release_checks');
  expect(state.pending_steps?.some((step) => step.kind === 'production_smoke')).toBe(true);
  const count = () => {
    const spy = vi.spyOn(d.sql, 'prepare');
    try {
      const result = productionPending(d.server.runtime.db, 'DKT', '0.0.0');
      return { reads: spy.mock.calls.length, waiting: result.waiting.length };
    } finally {
      spy.mockRestore();
    }
  };
  const one = count();
  d.sql.transaction(() => {
    for (let n = 1; n < 100; n++) addFinishedEpic(n);
  })();
  const hundred = count();
  expect(one.waiting).toBe(1);
  expect(hundred.waiting).toBe(100);
  expect(hundred.reads).toBeLessThanOrEqual(one.reads + 1);
});
afterEach(() => d.cleanup());

it('does not invent Production smoke for a Review epic with no packet', () => {
  d.sql
    .prepare(
      "INSERT INTO items (id, project_key, type, title, status, priority, version, created_at, updated_at) VALUES ('DKT-200', 'DKT', 'Epic', 'Review without packet', 'review', 2, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  d.sql
    .prepare(
      "INSERT INTO items (id, project_key, epic_id, type, title, status, priority, version, created_at, updated_at) VALUES ('DKT-201', 'DKT', 'DKT-200', 'Implementation', 'Finished ticket', 'done', 2, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run();
  expect(d.sql.prepare("SELECT status FROM items WHERE id = 'DKT-200'").get()).toEqual({
    status: 'review',
  });
  expect(d.sql.prepare("SELECT 1 FROM packets WHERE item_id = 'DKT-200'").get()).toBeUndefined();
  expect(productionPending(d.server.runtime.db, 'DKT', '0.0.0').waiting).toEqual([]);
});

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
    productionPending(d.server.runtime.db, 'all', '1.2.3+gaaaaaaa', undefined, null).waiting.map(
      (x) => x.id,
    ),
  ).toEqual(['DKT-3']);
  expect(
    productionPending(d.server.runtime.db, 'all', '1.2.3+gccccccc', undefined, null).waiting,
  ).toEqual([]);
  const dir = mkdtempSync(join(tmpdir(), 'dkt529-release-'));
  try {
    const manifest = join(dir, 'release.json');
    const commit = 'aaaaaaa'.repeat(6).slice(0, 40);
    writeFileSync(manifest, JSON.stringify({ version: '0.5.0', commit }));
    const releaseCommit = readAppCommit(pathToFileURL(manifest));
    sql
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, merged_sha, base_branch, default_branch, merged_at, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES ('same-prefix', 'eps5000/docket', 4, 'Same short prefix', 'main', 'merged', 0, ?, 'main', 'main', '2026-12-01T11:00:00Z', 'passed', '2026-12-01T11:00:00Z', '2026-12-01T11:00:00Z', '2026-12-01T11:00:00Z', '2026-12-01T11:00:00Z')",
      )
      .run(`aaaaaaa${'e'.repeat(33)}`);
    sql
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, merged_sha, base_branch, default_branch, merged_at, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES ('same-commit', 'eps5000/docket', 5, 'Same merge commit', 'main', 'merged', 0, ?, 'main', 'main', '2026-12-01T10:30:00Z', 'passed', '2026-12-01T10:30:00Z', '2026-12-01T10:30:00Z', '2026-12-01T10:30:00Z', '2026-12-01T10:30:00Z')",
      )
      .run(commit);
    expect(runningDocketRevision(d.server.runtime.db, '0.5.0', releaseCommit)).toMatchObject({
      revision: commit,
      merged_at: '2026-12-01T10:30:00Z',
      reason: null,
    });
    expect(
      productionPending(
        d.server.runtime.db,
        'DKT',
        '0.5.0',
        '2026-12-03T00:00:00Z',
        releaseCommit,
      ).waiting.map((x) => x.id),
    ).toEqual(['DKT-3']);
    const latestCommit = 'ccccccc'.repeat(6).slice(0, 40);
    writeFileSync(manifest, JSON.stringify({ version: '0.5.1', commit: latestCommit }));
    const updated = productionPending(
      d.server.runtime.db,
      'DKT',
      '0.5.1',
      '2026-12-03T00:00:00Z',
      readAppCommit(pathToFileURL(manifest)),
    );
    expect(updated.waiting).toEqual([]);
    expect(updated.unknown_reason).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(productionPending(d.server.runtime.db, 'all', '1.2.3', undefined, null).waiting).toEqual(
    [],
  );
  expect(
    productionPending(d.server.runtime.db, 'all', '1.2.3', undefined, null).unknown_reason,
  ).toMatch(/no \+g SHA.*release manifest commit/i);
  expect(runningDocketRevision(d.server.runtime.db, '0.5.0', 'd'.repeat(40)).reason).toMatch(
    /cannot determine.*ancestry/i,
  );
  expect(
    productionPending(d.server.runtime.db, 'all', '1.2.3+gddddddd', undefined, null).waiting,
  ).toEqual([]);
  expect(
    productionPending(d.server.runtime.db, 'all', '1.2.3+gddddddd', undefined, null).unknown_reason,
  ).toMatch(/uniquely/);
});
