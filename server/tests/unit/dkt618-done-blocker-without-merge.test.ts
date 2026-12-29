import { afterEach, beforeEach, expect, it } from 'vitest';
import { clearedSince } from '../../src/domain/recovery-model.js';
import { BlockIndex } from '../../src/domain/model.js';
import { pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
});
afterEach(() => d.cleanup());

it.each<{
  name: string;
  states: ('open' | 'merged' | 'closed')[];
  strict: boolean;
  blocked: boolean;
  related?: boolean;
}>([
  { name: 'no PR', states: [], strict: false, blocked: false },
  { name: 'closed only', states: ['closed', 'closed'], strict: false, blocked: false },
  { name: 'open', states: ['open'], strict: false, blocked: true },
  { name: 'merged and open', states: ['merged', 'open'], strict: false, blocked: true },
  { name: 'merged related only', states: [], related: true, strict: false, blocked: true },
  { name: 'merged only', states: ['merged'], strict: false, blocked: false },
  { name: 'Docket sequence without PR', states: [], strict: true, blocked: true },
])('$name agrees across link, scoped and bulk reads', ({ states, strict, blocked, related }) => {
  const agent = d.agent('codex');
  const create = (title: string) =>
    d.write(agent, (w, s) =>
      s.items.create(w, { project: 'TST', type: 'Task', title, priority: 2, status: 'planning' }),
    ).id;
  const a = create('Blocker'),
    b = create('Dependent');
  const { link_id: linkId } = d.write(agent, (w, s) =>
    s.links.link(w, { from: a, to: b, type: 'blocks', satisfied_when: 'merged' }),
  );
  d.sql.prepare("UPDATE items SET status='ready' WHERE id=?").run(b);
  d.sql.prepare("UPDATE items SET status='progress' WHERE id=?").run(a);
  // A PR may be linked after Done. An agent cannot close with a known open artifact.
  d.write(agent, (w, s) => s.items.setStatus(w, { id: a, status: 'done' }));
  states.forEach((state, i) =>
    d.write(agent, (w, s) =>
      s.evidence.linkArtifact(w, { id: a, kind: 'pr', label: 'PR #' + (i + 1), state }),
    ),
  );
  if (related) {
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO github_prs (id, repo, number, title, head_branch, state, draft, ci, opened_at, remote_updated_at, created_at, updated_at)
      VALUES ('other', 'synthetic/repo', 1, 'Related', 'other', 'merged', 0, 'passed', ?, ?, ?, ?)`,
      )
      .run(now, now, now, now);
    d.sql
      .prepare(
        `INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at)
      VALUES ('mention','other',?,'related',?,?)`,
      )
      .run(a, now, now);
  }
  if (strict) {
    const [itemA, itemB] = [a, b].sort();
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO part_overlaps (id, project_key, item_a, item_b, claimed_first, parts,
           state, link_id, evidence, raised_at, decided_by, decided_at,
           created_at, updated_at, version)
         VALUES ('pov_merge_fallback', 'TST', ?, ?, ?, '["file:shared.ts"]', 'sequenced', ?,
           '{}', ?, 'docket', ?, ?, ?, 1)`,
      )
      .run(itemA, itemB, a, linkId, now, now, now, now);
  }
  const db = d.server.runtime.db;
  expect.soft(new BlockIndex(db, b).state(b).blocked).toBe(blocked);
  expect.soft(pageTicketFacts(db, [b]).get(b)?.facts.blocker_open).toBe(blocked);
  const link = d.services.items.get(d.read(agent), { id: b, view: 'full' }).item.links!
    .blocked_by[0];
  expect(link).toMatchObject({ cleared: !blocked, waiting_for: blocked ? 'merge' : null });
  if (states.includes('open')) {
    const name = 'PR #' + states.length;
    expect(link).toMatchObject({ merge_detail: expect.stringContaining(name) });
    const since = d.clock.now().toISOString();
    d.clock.advance(1000);
    d.write(agent, (w, s) =>
      s.evidence.linkArtifact(w, { id: a, kind: 'pr', label: name, state: 'closed' }),
    );
    expect(pageTicketFacts(db, [b]).get(b)?.facts.blocker_open).toBe(false);
    expect(clearedSince(db, { item_id: b }, { items: [a] }, since, new BlockIndex(db))).toEqual([
      a,
    ]);
  } else if (!blocked && !states.includes('merged'))
    expect(link).toMatchObject({ merge_detail: 'cleared_no_merge' });
});
