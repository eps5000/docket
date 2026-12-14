import { afterEach, beforeEach, expect, it } from 'vitest';
import { finishedWork } from '../../src/domain/finished-work.js';
import { runningDocketRevision } from '../../src/domain/production-pending.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
const NOW = '2026-12-14T12:00:00Z';
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'DKT');
});
afterEach(() => d.cleanup());

it('shows finished Docket work beside Update only after its merged PR is newer than the running release', () => {
  const at = '2026-12-01T00:00:00Z';
  d.sql
    .prepare(
      "INSERT OR REPLACE INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES ('DKT','eps5000/docket','warn',?,?)",
    )
    .run(at, at);
  for (const [id, sha, merged] of [
    ['DKT-1', 'a'.repeat(40), '2026-12-01T10:00:00Z'],
    ['DKT-2', 'b'.repeat(40), '2026-12-02T10:00:00Z'],
  ] as const) {
    d.sql
      .prepare(
        "INSERT INTO items (id,project_key,type,title,status,priority,version,created_at,updated_at) VALUES (?,'DKT','Implementation',?,'done',2,1,?,?)",
      )
      .run(id, id, at, at);
    d.sql
      .prepare(
        "INSERT INTO github_prs (id,repo,number,title,head_branch,state,draft,merged_sha,base_branch,default_branch,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at) VALUES (?,'eps5000/docket',?,?, 'main','merged',0,?,'main','main',?,'passed',?,?,?,?)",
      )
      .run(`pr-${id}`, Number(id.slice(4)), id, sha, merged, merged, merged, merged, merged);
    d.sql
      .prepare(
        "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,'primary',?,?)",
      )
      .run(`link-${id}`, `pr-${id}`, id, at, at);
  }
  expect(runningDocketRevision(d.server.runtime.db, `1.0.0+g${'a'.repeat(7)}`).revision).toBe(
    'a'.repeat(40),
  );
  expect(finishedWork(d.server.runtime.db, `1.0.0+g${'a'.repeat(7)}`, NOW)).toMatchObject({
    docket_revision_known: true,
    groups: [{ project: 'DKT', total: 1, items: [{ id: 'DKT-2' }] }],
  });
  expect(finishedWork(d.server.runtime.db, 'unknown', NOW)).toMatchObject({
    docket_revision_known: false,
    groups: [],
  });
});

it('resolves an exact published release commit without guessing from an ambiguous short version', () => {
  const at = '2026-12-01T00:00:00Z';
  for (const sha of ['a'.repeat(40), `${'a'.repeat(7)}${'b'.repeat(33)}`])
    d.sql
      .prepare(
        "INSERT INTO github_prs (id,repo,number,title,head_branch,state,draft,merged_sha,base_branch,default_branch,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at) VALUES (?,'eps5000/docket',?,?, 'main','merged',0,?,'main','main',?,'passed',?,?,?,?)",
      )
      .run(`pr-${sha}`, sha === 'a'.repeat(40) ? 1 : 2, sha, sha, at, at, at, at, at);
  expect(
    runningDocketRevision(d.server.runtime.db, `1.0.0+g${'a'.repeat(7)}`, null).revision,
  ).toBeNull();
  expect(runningDocketRevision(d.server.runtime.db, '1.0.0', 'a'.repeat(40)).revision).toBe(
    'a'.repeat(40),
  );
  expect(finishedWork(d.server.runtime.db, '0.5.0', NOW, 'a'.repeat(40))).toMatchObject({
    docket_revision_known: true,
    groups: [],
  });
  expect(finishedWork(d.server.runtime.db, '0.5.0', NOW, 'c'.repeat(40))).toMatchObject({
    docket_revision_known: false,
    groups: [],
  });
});

it('lists a Done Docket epic when only a child has a newer primary PR', () => {
  const at = '2026-12-01T00:00:00Z';
  d.sql
    .prepare(
      "INSERT OR REPLACE INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES ('DKT','eps5000/docket','warn',?,?)",
    )
    .run(at, at);
  const addItem = d.sql.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,version,epic_id,closed_at,created_at,updated_at) VALUES (?,'DKT',?,?,?,2,1,?,?,?,?)",
  );
  addItem.run('DKT-100', 'Epic', 'Done epic', 'done', null, NOW, at, at);
  addItem.run('DKT-101', 'Implementation', 'New child', 'done', 'DKT-100', NOW, at, at);
  d.sql.prepare('UPDATE items SET archived_at = ? WHERE id = ?').run(NOW, 'DKT-101');
  addItem.run('DKT-200', 'Epic', 'Open epic', 'progress', null, null, at, at);
  addItem.run(
    'DKT-201',
    'Implementation',
    'New child of open epic',
    'done',
    'DKT-200',
    NOW,
    at,
    at,
  );
  const addPr = d.sql.prepare(
    "INSERT INTO github_prs (id,repo,number,title,head_branch,state,draft,merged_sha,base_branch,default_branch,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at) VALUES (?,'eps5000/docket',?,?, 'main','merged',0,?,'main','main',?,'passed',?,?,?,?)",
  );
  const link = d.sql.prepare(
    "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,'primary',?,?)",
  );
  for (const [number, id, sha, merged] of [
    [1, 'DKT-101', 'a'.repeat(40), '2026-12-01T10:00:00Z'],
    [2, 'DKT-101', 'b'.repeat(40), '2026-12-02T10:00:00Z'],
    [3, 'DKT-201', 'c'.repeat(40), '2026-12-03T10:00:00Z'],
  ] as const) {
    addPr.run(`pr-${number}`, number, id, sha, merged, merged, merged, merged, merged);
    link.run(`link-${number}`, `pr-${number}`, id, at, at);
  }
  expect(finishedWork(d.server.runtime.db, '0.5.0', NOW, 'a'.repeat(40)).groups).toMatchObject([
    { project: 'DKT', total: 1, items: [{ id: 'DKT-100' }] },
  ]);
  expect(finishedWork(d.server.runtime.db, '0.5.0', NOW, 'b'.repeat(40)).groups).toEqual([]);
});

it('shows recent Done work from other projects with a bounded per-project list and no release claim', () => {
  addProject(d, 'GF');
  const at = '2026-12-01T00:00:00Z';
  d.sql
    .prepare(
      "INSERT OR REPLACE INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES ('DKT','eps5000/docket','warn',?,?)",
    )
    .run(at, at);
  const insert = d.sql.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,version,closed_at,created_at,updated_at) VALUES (?,'GF','Implementation',?,'done',2,1,?,?,?)",
  );
  for (let n = 1; n <= 7; n++) {
    const day = `2026-12-${String(n + 6).padStart(2, '0')}T00:00:00Z`;
    insert.run(`GF-${n}`, `Finished ${n}`, day, at, at);
  }
  insert.run('GF-8', 'Old work', '2026-11-29T00:00:00Z', at, at);
  expect(finishedWork(d.server.runtime.db, 'unknown', NOW)).toMatchObject({
    docket_revision_known: false,
    groups: [
      {
        project: 'GF',
        total: 7,
        items: [{ id: 'GF-7' }, { id: 'GF-6' }, { id: 'GF-5' }, { id: 'GF-4' }, { id: 'GF-3' }],
      },
    ],
  });
});

it('lists completed epics and standalone tickets, without listing their child tickets', () => {
  addProject(d, 'GF');
  const insert = d.sql.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,version,epic_id,closed_at,created_at,updated_at) VALUES (?,'GF',?,? ,?,2,1,?,?,?,?)",
  );
  for (const [id, type, status, epic] of [
    ['GF-1', 'Epic', 'done', null],
    ['GF-2', 'Implementation', 'done', 'GF-1'],
    ['GF-3', 'Epic', 'progress', null],
    ['GF-4', 'Implementation', 'done', 'GF-3'],
    ['GF-5', 'Implementation', 'done', null],
  ] as const)
    insert.run(id, type, id, status, epic, NOW, NOW, NOW);
  expect(finishedWork(d.server.runtime.db, 'unknown', NOW).groups).toMatchObject([
    { project: 'GF', total: 2, items: [{ id: 'GF-5' }, { id: 'GF-1' }] },
  ]);
});

it('bounds the finished-work response on a 5,000-item project', () => {
  addProject(d, 'GF');
  const insert = d.sql.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,version,closed_at,created_at,updated_at) VALUES (?,'GF','Implementation',?,'done',2,1,?,?,?)",
  );
  d.sql.transaction(() => {
    for (let n = 1; n <= 5_000; n++) {
      const id = `GF-${n}`;
      insert.run(id, `Finished ${n}`, NOW, NOW, NOW);
    }
  })();
  const start = performance.now();
  const result = finishedWork(d.server.runtime.db, '0.5.0', NOW);
  const elapsed = performance.now() - start;
  expect(result.groups).toMatchObject([{ project: 'GF', kind: 'recent', total: 5_000 }]);
  expect(result.groups[0]!.items).toHaveLength(5);
  expect(result.groups[0]!.items[0]!.id).toBe('GF-999');
  expect(elapsed).toBeLessThan(2_000);
  console.info(`DKT-637 finished-work query: ${elapsed.toFixed(1)} ms for 5,000 items`);
});

it('bounds Docket finished-work lookup across 5,000 epics and children with child PRs', () => {
  const at = '2026-12-01T00:00:00Z';
  d.sql
    .prepare(
      "INSERT OR REPLACE INTO project_git (project_key,github_repo,branch_rule,created_at,updated_at) VALUES ('DKT','eps5000/docket','warn',?,?)",
    )
    .run(at, at);
  const item = d.sql.prepare(
    "INSERT INTO items (id,project_key,type,title,status,priority,version,epic_id,closed_at,created_at,updated_at) VALUES (?,'DKT',?,?,?,2,1,?,?,?,?)",
  );
  const pr = d.sql.prepare(
    "INSERT INTO github_prs (id,repo,number,title,head_branch,state,draft,merged_sha,base_branch,default_branch,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at) VALUES (?,'eps5000/docket',?,?, 'main','merged',0,?,'main','main',?,'passed',?,?,?,?)",
  );
  const link = d.sql.prepare(
    "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES (?,?,?,'primary',?,?)",
  );
  const baseline = 'a'.repeat(40);
  pr.run('pr-baseline', 1, 'Baseline', baseline, at, at, at, at, at);
  d.sql.transaction(() => {
    for (let n = 0; n < 1_000; n++) {
      const epic = `DKT-${10_000 + n}`;
      item.run(epic, 'Epic', epic, 'done', null, NOW, at, at);
      for (let child = 0; child < 4; child++) {
        const id = `DKT-${20_000 + n * 4 + child}`;
        item.run(id, 'Implementation', id, 'done', epic, NOW, at, at);
        if (child === 0) {
          const prId = `pr-${n}`;
          pr.run(prId, n + 2, id, (n + 1).toString(16).padStart(40, '0'), NOW, at, at, at, at);
          link.run(`link-${n}`, prId, id, at, at);
        }
      }
    }
  })();
  const start = performance.now();
  const result = finishedWork(d.server.runtime.db, '0.5.0', NOW, baseline);
  const elapsed = performance.now() - start;
  expect(result.groups).toMatchObject([{ project: 'DKT', kind: 'docket', total: 1_000 }]);
  expect(result.groups[0]!.items).toHaveLength(5);
  expect(result.groups[0]!.items[0]!.id).toBe('DKT-10999');
  expect(elapsed).toBeLessThan(2_000);
  console.info(`DKT-637 Docket child-PR query: ${elapsed.toFixed(1)} ms for 5,000 items`);
});
