/**
 * Decision records (BUILD_SPEC §5.14; MCP_SPEC §5.8; FR-041–FR-043;
 * tasks.md T111): scope inheritance from project to epic to label to item,
 * authority (agents forbidden on owner records), supersede and withdraw
 * states, the owner's confirm, events, undo, and the item-reference check.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { undoMutation } from '../../src/domain/undo.js';
import { decisionBuildState } from '../../src/domain/decision-retirement.js';
import { decisionById, inScopeOf } from '../../src/domain/decisions.js';
import { buildLinkVersionBumps } from '../../src/domain/decision-provenance.js';
import { ownerDecisionProvenance } from '../../src/domain/decision-source-index.js';
import { OWNER_ACTOR, type Actor } from '../../src/domain/write.js';
import { addProject, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
let claude: Actor;
let codex: Actor;

beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'TST');
  addProject(d, 'OTH');
  claude = d.agent('claude');
  codex = d.agent('codex');
});
afterEach(() => d.cleanup());

type Scope = { kind: 'project' | 'epic' | 'label' | 'item'; id?: string };

function create(
  title: string,
  opts: { epic?: string; labels?: string[]; type?: 'Epic' | 'Story'; project?: string } = {},
) {
  return d.write(claude, (w, s) =>
    s.items.create(w, {
      project: opts.project ?? 'TST',
      type: opts.type ?? 'Story',
      title,
      priority: 2,
      status: 'planning',
      ...(opts.epic ? { epic: opts.epic } : {}),
      ...(opts.labels ? { labels: opts.labels } : {}),
    }),
  ).id;
}

function publish(
  actor: Actor,
  scope: Scope,
  title: string,
  extra: { supersedes?: string; project?: string } = {},
) {
  d.clock.advance(1_000);
  return d.write(actor, (w, s) =>
    s.decisions.publish(w, {
      project: extra.project ?? 'TST',
      scope,
      title,
      decision: `${title}.`,
      ...(extra.supersedes ? { supersedes: extra.supersedes } : {}),
    }),
  );
}

const titles = (records: { title: string }[]) => records.map((r) => r.title);

describe('building ticket retirement', () => {
  const currentBuild = 'b'.repeat(40);
  const olderMerge = 'a'.repeat(40);

  it('finds the running build by the indexed merge SHA', () => {
    d.sql.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<535)
      INSERT INTO github_prs
      (id,repo,number,title,head_branch,state,draft,head_sha,merged_sha,ci,opened_at,remote_updated_at,created_at,updated_at)
      SELECT 'owner/repo#'||x,'owner/repo',x,'Change','branch','merged',0,
        printf('%040x',x),printf('%040x',x),'passed',
        '2026-01-01','2026-01-01','2026-01-01','2026-01-01' FROM n`);
    d.sql.exec('ANALYZE github_prs');
    const plan = d.sql
      .prepare(
        `EXPLAIN QUERY PLAN SELECT repo, merged_at, merged_sha, base_branch, default_branch
         FROM github_prs WHERE lower(merged_sha) = ? AND state = 'merged'
           AND merged_at IS NOT NULL AND base_branch IS NOT NULL
           AND base_branch = default_branch`,
      )
      .all(currentBuild) as { detail: string }[];
    expect(
      plan.some((step) => step.detail.includes('USING INDEX github_prs_merged_sha_lower')),
    ).toBe(true);
    expect(plan.some((step) => step.detail.includes('SCAN github_prs'))).toBe(false);
  });

  function mergedPr(
    id: string,
    number: number,
    sha: string,
    at: string,
    itemId?: string,
    baseBranch = 'main',
  ) {
    d.sql
      .prepare(
        `INSERT INTO github_prs
      (id,repo,number,title,head_branch,state,draft,head_sha,merged_sha,base_branch,default_branch,merged_at,ci,opened_at,remote_updated_at,created_at,updated_at)
      VALUES (?, 'owner/repo', ?, 'Change', 'branch', 'merged', 0, ?, ?, ?, 'main', ?, 'passed', ?, ?, ?, ?)`,
      )
      .run(id, number, sha, sha, baseBranch, at, at, at, at, at);
    if (itemId)
      d.sql
        .prepare(
          `INSERT INTO github_pr_links
      (id,pr_id,item_id,kind,run_id,created_at,updated_at)
      VALUES (?, ?, ?, 'primary', NULL, ?, ?)`,
        )
        .run(`${id}|${itemId}`, id, itemId, at, at);
  }

  it('waits for Done and a linked merge included in the running build', () => {
    const ticket = create('Build this');
    const decision = d.write(claude, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Interim',
        decision: 'Build it.',
        building_ticket_id: ticket,
      }),
    );
    expect(decision.building_ticket_id).toBe(ticket);
    expect(decision.build_state).toBe('waiting_for_ticket');
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', currentBuild).state).toBe(
      'waiting_for_ticket',
    );
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', currentBuild).state).toBe(
      'waiting_for_deploy',
    );
    mergedPr('owner/repo#1', 1, olderMerge, '2026-01-01T00:00:00Z', ticket);
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', currentBuild).state).toBe(
      'waiting_for_deploy',
    );
    mergedPr('owner/repo#2', 2, currentBuild, '2026-01-02T00:00:00Z');
    expect(
      decisionBuildState(d.server.runtime.db, ticket, 'code', currentBuild, 'test-build'),
    ).toEqual({
      state: 'retired',
      retired_by: `running build test-build (${currentBuild})`,
    });
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', null).state).toBe(
      'waiting_for_deploy',
    );
  });

  it('does not retire an older merge from a non-default branch', () => {
    const ticket = create('Branch-only change');
    d.write(claude, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Branch-only rule',
        decision: 'Wait for main.',
        building_ticket_id: ticket,
      }),
    );
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    mergedPr('owner/repo#branch', 10, olderMerge, '2026-01-01T00:00:00Z', ticket, 'release');
    mergedPr('owner/repo#main', 11, currentBuild, '2026-01-02T00:00:00Z');
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', currentBuild).state).toBe(
      'waiting_for_deploy',
    );
  });

  it('does not infer main position from equal merge timestamps', () => {
    const ticket = create('Ambiguous ordering');
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    mergedPr('owner/repo#ticket', 12, olderMerge, '2026-01-01T00:00:00Z', ticket);
    mergedPr('owner/repo#build', 13, currentBuild, '2026-01-01T00:00:00Z');
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', currentBuild).state).toBe(
      'waiting_for_deploy',
    );
    expect(decisionBuildState(d.server.runtime.db, ticket, 'code', olderMerge).state).toBe(
      'retired',
    );
  });

  it('requires an approved proposal from the building ticket, and does not let agents retire owner decisions', () => {
    const ticket = create('Agent-file change');
    const ownerDecision = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Owner interim',
        decision: 'Wait for file.',
      }),
    );
    expect(ownerDecision.source_event_seq).toBeTypeOf('number');
    d.fails(
      claude,
      (w, s) =>
        s.decisions.setBuild(w, {
          decision_id: ownerDecision.id,
          building_ticket_id: ticket,
          build_kind: 'agent_file',
        }),
      'forbidden',
    );
    const linked = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.setBuild(w, {
        decision_id: ownerDecision.id,
        building_ticket_id: ticket,
        build_kind: 'agent_file',
        expected_version: ownerDecision.version,
      }),
    );
    expect(linked.build_state).toBe('waiting_for_ticket');
    expect(linked.source_event_seq).toBe(ownerDecision.source_event_seq);
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    expect(decisionBuildState(d.server.runtime.db, ticket, 'agent_file').state).toBe(
      'waiting_for_approval',
    );
    const run = d.sql.prepare('SELECT id FROM runs WHERE item_id = ? LIMIT 1').get(ticket) as
      { id: string } | undefined;
    if (!run)
      d.sql
        .prepare(
          `INSERT INTO runs (id,item_id,client,state,is_lead,last_signal_at,last_signal_kind,created_at,updated_at)
      VALUES ('run_test', ?, 'claude', 'finished', 1, '2026-01-01', 'report', '2026-01-01', '2026-01-01')`,
        )
        .run(ticket);
    d.sql
      .prepare(
        `INSERT INTO agent_file_proposals
      (id,project_key,file_key,content,reason,based_on_version_id,run_id,proposed_by,state,decided_at,created_at,updated_at)
      VALUES ('afp_test','TST','skill:docket-worker','x','x',NULL,?,'claude','approved','2026-01-01','2026-01-01','2026-01-01')`,
      )
      .run(run?.id ?? 'run_test');
    expect(decisionBuildState(d.server.runtime.db, ticket, 'agent_file').state).toBe('retired');
    expect(
      d.services.decisions
        .list(d.read(claude), { project: 'TST', include_inactive: false, limit: 100 })
        .items.some((x) => x.id === linked.id),
    ).toBe(false);
    expect(
      d.services.decisions
        .list(d.read(claude), { project: 'TST', include_inactive: true, limit: 100 })
        .items.find((x) => x.id === linked.id)?.status,
    ).toBe('retired');
  });

  it('keeps decision reads bounded with production-sized PR and event history', () => {
    const ticket = create('Delivered work');
    d.sql.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    const owner = publish(OWNER_ACTOR, { kind: 'project' }, 'Owner rule');
    const ownerDecisions = [owner];
    // GF has 23 owner decisions, the largest live project scope; DKT has
    // 16 linked decisions and the shared event log has about 69,000 rows.
    for (let i = 1; i < 23; i++)
      ownerDecisions.push(publish(OWNER_ACTOR, { kind: 'project' }, `Owner rule ${i}`));
    for (let i = 0; i < 16; i++) {
      d.write(claude, (w, s) =>
        s.decisions.publish(w, {
          project: 'TST',
          scope: { kind: 'project' },
          title: `Temporary rule ${i}`,
          decision: 'Build this rule.',
          building_ticket_id: ticket,
        }),
      );
    }
    for (const decision of ownerDecisions.slice(0, 8)) {
      d.write(OWNER_ACTOR, (w, s) =>
        s.decisions.setBuild(w, {
          decision_id: decision.id,
          building_ticket_id: ticket,
          build_kind: 'code',
          expected_version: decision.version,
        }),
      );
    }
    d.sql.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<535)
      INSERT INTO github_prs
      (id,repo,number,title,head_branch,state,draft,head_sha,merged_sha,ci,opened_at,remote_updated_at,created_at,updated_at)
      SELECT 'owner/repo#'||x,'owner/repo',x,'Change','branch','merged',0,
        printf('%040x',x),printf('%040x',x),'passed',
        '2026-01-01','2026-01-01','2026-01-01','2026-01-01' FROM n`);
    d.sql.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<68890)
      INSERT INTO events (at,actor_kind,project_key,type,summary,data,mutation_id)
      SELECT '2026-01-01','agent','TST','note.added','History','{}','history-'||x FROM n`);

    const prepare = vi.spyOn(d.sql, 'prepare');
    const start = performance.now();
    for (let i = 0; i < 8; i++) {
      const records =
        i % 2 === 0
          ? d.services.decisions.list(d.read(claude), {
              project: 'TST',
              include_inactive: true,
              limit: 50,
            }).items
          : inScopeOf(d.server.runtime.db, {
              id: ticket,
              project_key: 'TST',
              type: 'Story',
              epic_id: null,
              labels: [],
            });
      expect(records).toHaveLength(39);
      expect(records.find((r) => r.id === owner.id)?.source_event_seq).toBe(owner.source_event_seq);
    }
    const elapsed = performance.now() - start;
    const fullScans = prepare.mock.calls.filter(
      ([sql]) => typeof sql === 'string' && sql.includes('FROM events link'),
    ).length;
    const ownerScans = prepare.mock.calls.filter(
      ([sql]) =>
        typeof sql === 'string' &&
        (sql.includes('WITH undone AS MATERIALIZED') || sql.includes('FROM events ack')),
    ).length;
    prepare.mockRestore();
    expect(elapsed).toBeLessThan(1500);
    expect(fullScans).toBe(0);
    expect(ownerScans).toBe(0);
  });

  it('counts linked owner decisions and their Undo without rescanning prior events', () => {
    const ticket = create('Owner build');
    const owner = publish(OWNER_ACTOR, { kind: 'project' }, 'Owner interim');
    const linked = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.setBuild(w, {
        decision_id: owner.id,
        building_ticket_id: ticket,
        build_kind: 'code',
        expected_version: owner.version,
      }),
    );
    const db = d.server.runtime.db;
    expect(linked.source_event_seq).toBe(owner.source_event_seq);
    expect(buildLinkVersionBumps(db, owner.id)).toBe(1);
    const mutation = d.row<{ mutation_id: string }>(
      "SELECT mutation_id FROM events WHERE type = 'decision.build_linked' ORDER BY seq DESC LIMIT 1",
    ).mutation_id;
    undoMutation(d.server.runtime.write, mutation);
    expect(buildLinkVersionBumps(db, owner.id)).toBe(2);
    expect(decisionById(db, owner.id)?.source_event_seq).toBe(owner.source_event_seq);
    expect(() =>
      d.sql.transaction(() => {
        d.sql
          .prepare(
            `INSERT INTO events (at,actor_kind,project_key,type,summary,data,mutation_id)
             VALUES ('2026-01-01','owner','TST','decision.build_linked','Rolled back',?, 'rollback-link')`,
          )
          .run(JSON.stringify({ decision_id: owner.id }));
        expect(buildLinkVersionBumps(db, owner.id)).toBe(3);
        throw new Error('rollback');
      })(),
    ).toThrow('rollback');
    expect(buildLinkVersionBumps(db, owner.id)).toBe(2);
  });

  it('counts an event appended between the max-sequence read and range fetch once', () => {
    const db = d.server.runtime.db;
    const decisionId = 'dec_race';
    const insert = `INSERT INTO events (at,actor_kind,project_key,type,summary,data,mutation_id)
      VALUES ('2026-01-01','owner','TST','decision.build_linked','Interleaved',?,?)`;
    expect(buildLinkVersionBumps(db, decisionId)).toBe(0);
    d.sql.prepare(insert).run(JSON.stringify({ decision_id: decisionId }), 'race-first');

    const originalPrepare = d.sql.prepare.bind(d.sql);
    let interleaved = false;
    const prepare = vi.spyOn(d.sql, 'prepare').mockImplementation((sql) => {
      if (!interleaved && sql.includes('SELECT seq, data, mutation_id FROM events')) {
        interleaved = true;
        originalPrepare(insert).run(JSON.stringify({ decision_id: decisionId }), 'race-second');
      }
      return originalPrepare(sql);
    });
    try {
      expect(buildLinkVersionBumps(db, decisionId)).toBe(1);
    } finally {
      prepare.mockRestore();
    }
    expect(interleaved).toBe(true);
    expect(buildLinkVersionBumps(db, decisionId)).toBe(2);
    expect(buildLinkVersionBumps(db, decisionId)).toBe(2);
  });

  it('indexes owner sources, acknowledgments and Undo across an interleaved append', () => {
    const db = d.server.runtime.db;
    const decision = {
      id: 'dec_source_race',
      project_key: 'TST',
      authority: 'owner',
      status: 'active',
      created_at: '2026-01-01',
      confirmed_at: '2026-01-02',
    };
    const insert = `INSERT INTO events (at,actor_kind,project_key,type,summary,data,mutation_id)
      VALUES (?, 'owner', 'TST', ?, 'Provenance', ?, ?)`;
    const ack = JSON.stringify({ decision_id: decision.id });
    d.sql.prepare(insert).run('2026-01-01', 'decision.acknowledged', ack, 'ack-one');
    const sourceData = JSON.stringify({ decision_id: decision.id, authority: { new: 'owner' } });
    const source = d.sql
      .prepare(insert)
      .run(decision.confirmed_at, 'decision.confirmed', sourceData, 'source-mutation');
    const sourceSeq = Number(source.lastInsertRowid);
    expect(ownerDecisionProvenance(db, decision)).toEqual({
      sourceEventSeq: sourceSeq,
      acknowledgments: 1,
    });
    d.sql.prepare(insert).run('2026-01-01', 'decision.acknowledged', ack, 'ack-two');
    const originalPrepare = d.sql.prepare.bind(d.sql);
    let interleaved = false;
    let secondSourceSeq = 0;
    const prepare = vi.spyOn(d.sql, 'prepare').mockImplementation((sql) => {
      if (!interleaved && sql.includes('SELECT seq, at, actor_kind, project_key')) {
        interleaved = true;
        secondSourceSeq = Number(
          originalPrepare(insert).run(
            decision.confirmed_at,
            'decision.confirmed',
            sourceData,
            'source-two',
          ).lastInsertRowid,
        );
      }
      return originalPrepare(sql);
    });
    try {
      expect(ownerDecisionProvenance(db, decision)).toEqual({
        sourceEventSeq: sourceSeq,
        acknowledgments: 1,
      });
    } finally {
      prepare.mockRestore();
    }
    expect(interleaved).toBe(true);
    expect(ownerDecisionProvenance(db, decision)).toEqual({
      sourceEventSeq: secondSourceSeq,
      acknowledgments: 2,
    });
    d.sql
      .prepare(insert)
      .run('2026-01-03', 'note.added', JSON.stringify({ undo_of: 'ack-one' }), 'undo-ack');
    expect(ownerDecisionProvenance(db, decision).acknowledgments).toBe(1);
    d.sql
      .prepare(insert)
      .run(
        '2026-01-03',
        'note.added',
        JSON.stringify({ undo_of: 'source-two' }),
        'undo-source-two',
      );
    expect(ownerDecisionProvenance(db, decision)).toEqual({
      sourceEventSeq: sourceSeq,
      acknowledgments: 0,
    });
    d.sql
      .prepare(insert)
      .run(
        '2026-01-03',
        'note.added',
        JSON.stringify({ undo_of: 'source-mutation' }),
        'undo-source',
      );
    expect(ownerDecisionProvenance(db, decision).sourceEventSeq).toBeNull();
  });
});

/** Project, two epics, two labels and items in each place. */
function world() {
  const epic = create('Epic A', { type: 'Epic' });
  const other = create('Epic B', { type: 'Epic' });
  const item = create('Item in A', { epic, labels: ['ui'] });
  const sibling = create('Sibling in A', { epic });
  const elsewhere = create('Item in B', { epic: other, labels: ['api'] });
  return { epic, other, item, sibling, elsewhere };
}

describe('scope inheritance: project → epic → label → item', () => {
  it('an item sees its project, its epic, its labels and itself; nothing else', () => {
    const w = world();
    publish(claude, { kind: 'project' }, 'P');
    publish(claude, { kind: 'epic', id: w.epic }, 'E-A');
    publish(claude, { kind: 'epic', id: w.other }, 'E-B');
    publish(claude, { kind: 'label', id: 'ui' }, 'L-ui');
    publish(claude, { kind: 'label', id: 'api' }, 'L-api');
    publish(claude, { kind: 'item', id: w.item }, 'I-item');
    publish(claude, { kind: 'item', id: w.sibling }, 'I-sibling');
    publish(claude, { kind: 'project' }, 'Other project', { project: 'OTH' });

    const inScope = (id: string) =>
      titles(
        d.services.decisions.list(d.read(claude), {
          project: 'TST',
          in_scope_of: id,
          include_inactive: false,
          limit: 50,
        }).items,
      );
    // Newest first (all agent records).
    expect(inScope(w.item)).toEqual(['I-item', 'L-ui', 'E-A', 'P']);
    expect(inScope(w.sibling)).toEqual(['I-sibling', 'E-A', 'P']);
    expect(inScope(w.elsewhere)).toEqual(['L-api', 'E-B', 'P']);
    // An epic sees its own records and the project's.
    expect(inScope(w.epic)).toEqual(['E-A', 'P']);
    // get_context and get_item read the same rule.
    expect(
      titles(
        d.services.context.getContext(d.read(claude), { id: w.item, budget: 'medium' }).decisions,
      ),
    ).toEqual(['I-item', 'L-ui', 'E-A', 'P']);
  });

  it('a decision published on an epic reaches every ticket in it, including ones created later', () => {
    const w = world();
    publish(codex, { kind: 'epic', id: w.epic }, 'Units are metric');
    const later = create('Created later', { epic: w.epic });
    for (const id of [w.item, w.sibling, later]) {
      const ctx = d.services.context.getContext(d.read(claude), { id, budget: 'medium' });
      expect(titles(ctx.decisions)).toContain('Units are metric');
    }
    expect(
      titles(
        d.services.context.getContext(d.read(claude), { id: w.elsewhere, budget: 'medium' })
          .decisions,
      ),
    ).not.toContain('Units are metric');
  });

  it('owner records come first, then newest', () => {
    const w = world();
    publish(claude, { kind: 'item', id: w.item }, 'agent old');
    publish(OWNER_ACTOR, { kind: 'project' }, 'owner old');
    publish(claude, { kind: 'label', id: 'ui' }, 'agent new');
    publish(OWNER_ACTOR, { kind: 'epic', id: w.epic }, 'owner new');
    const list = d.services.decisions.list(d.read(claude), {
      project: 'TST',
      in_scope_of: w.item,
      include_inactive: false,
      limit: 50,
    });
    expect(titles(list.items)).toEqual(['owner new', 'owner old', 'agent new', 'agent old']);
  });

  it('lists one scope, the whole project, pages with a cursor, and checks in_scope_of', () => {
    const w = world();
    publish(claude, { kind: 'label', id: 'ui' }, 'L1');
    publish(claude, { kind: 'label', id: 'ui' }, 'L2');
    publish(claude, { kind: 'project' }, 'P');
    const list = (input: Record<string, unknown>) =>
      d.services.decisions.list(d.read(claude), {
        project: 'TST',
        include_inactive: false,
        limit: 25,
        ...input,
      } as never);
    expect(titles(list({ scope: { kind: 'label', id: 'ui' } }).items)).toEqual(['L2', 'L1']);
    expect(titles(list({ scope: { kind: 'project' } }).items)).toEqual(['P']);
    expect(titles(list({}).items)).toEqual(['P', 'L2', 'L1']);
    const page1 = list({ limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.next_cursor).not.toBeNull();
    const page2 = list({ limit: 2, cursor: page1.next_cursor });
    expect(titles(page2.items)).toEqual(['L1']);
    expect(page2.next_cursor).toBeNull();
    expect(() => list({ cursor: 'nope' })).toThrow(/cursor is not valid/);
    expect(() => list({ in_scope_of: 'TST-99' })).toThrow(/No item TST-99/);
    const oth = create('Other', { project: 'OTH' });
    expect(() => list({ in_scope_of: oth })).toThrow(/is in OTH, not TST/);
    expect(() =>
      d.services.decisions.list(d.read(claude), {
        project: 'NOPE',
        include_inactive: false,
        limit: 5,
      }),
    ).toThrow(/No project NOPE/);
    void w;
  });
});

describe('publish: scope checks and limits', () => {
  it('rejects a scope that does not exist or is in another project (validation)', () => {
    const w = world();
    const oth = create('Other', { project: 'OTH' });
    d.fails(
      claude,
      (wc, s) =>
        s.decisions.publish(wc, {
          project: 'TST',
          scope: { kind: 'item', id: 'TST-99' },
          title: 't',
          decision: 'd',
        }),
      'validation',
    );
    d.fails(
      claude,
      (wc, s) =>
        s.decisions.publish(wc, {
          project: 'TST',
          scope: { kind: 'item', id: oth },
          title: 't',
          decision: 'd',
        }),
      'validation',
    );
    d.fails(
      claude,
      (wc, s) =>
        s.decisions.publish(wc, {
          project: 'TST',
          scope: { kind: 'label', id: 'nope' },
          title: 't',
          decision: 'd',
        }),
      'validation',
    );
    d.fails(
      claude,
      (wc, s) =>
        s.decisions.publish(wc, {
          project: 'TST',
          scope: { kind: 'epic', id: w.item },
          title: 't',
          decision: 'd',
        }),
      'validation',
    );
    d.fails(
      claude,
      (wc, s) =>
        s.decisions.publish(wc, {
          project: 'NOPE',
          scope: { kind: 'project' },
          title: 't',
          decision: 'd',
        }),
      'not_found',
    );
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM decision_records').n).toBe(0);
  });

  it('records the author and authority from the actor, and an event on the scope', () => {
    const w = world();
    const agentRec = publish(claude, { kind: 'epic', id: w.epic }, 'Agent says');
    expect(agentRec).toMatchObject({
      authority: 'agent',
      author: 'claude',
      status: 'active',
      scope: { kind: 'epic', id: w.epic },
      version: 1,
    });
    const ownerRec = publish(OWNER_ACTOR, { kind: 'label', id: 'ui' }, 'Owner says');
    expect(ownerRec).toMatchObject({
      authority: 'owner',
      author: 'owner',
      scope: { kind: 'label', id: 'ui' },
    });
    const events = d.rows<{
      type: string;
      item_id: string | null;
      project_key: string;
      summary: string;
    }>(
      "SELECT type, item_id, project_key, summary FROM events WHERE type LIKE 'decision.%' ORDER BY seq",
    );
    expect(events).toEqual([
      {
        type: 'decision.published',
        item_id: w.epic,
        project_key: 'TST',
        summary: 'claude recorded a decision: Agent says',
      },
      {
        type: 'decision.published',
        item_id: null,
        project_key: 'TST',
        summary: 'Owner recorded a decision: Owner says',
      },
    ]);
  });

  it('never raises a Needs-you item', () => {
    const w = world();
    publish(claude, { kind: 'item', id: w.item }, 'Quiet');
    const needs = d.services.views.needsYou(d.read(OWNER_ACTOR), { scope: 'all' } as never);
    expect(JSON.stringify(needs)).not.toContain('Quiet');
  });
});

describe('authority (Principle III): owner records are authoritative', () => {
  it('agents get forbidden superseding or withdrawing an owner record, with a pointer to ask_owner', () => {
    const owner = publish(OWNER_ACTOR, { kind: 'project' }, 'Nutrition is per serving');
    const sup = d.fails(
      claude,
      (w, s) =>
        s.decisions.publish(w, {
          project: 'TST',
          scope: { kind: 'project' },
          title: 'x',
          decision: 'y',
          supersedes: owner.id,
        }),
      'forbidden',
    );
    expect(sup.message).toMatch(/ask_owner/);
    const wd = d.fails(
      claude,
      (w, s) => s.decisions.withdraw(w, { decision_id: owner.id, reason: 'no' }),
      'forbidden',
    );
    expect(wd.message).toMatch(/ask_owner/);
    expect(
      d.row<{ status: string }>('SELECT status FROM decision_records WHERE id = ?', owner.id)
        .status,
    ).toBe('active');
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM decision_records').n).toBe(1);
  });

  it('agents can supersede and withdraw agent records, including another agent’s', () => {
    const a = publish(codex, { kind: 'project' }, 'A');
    const b = publish(claude, { kind: 'project' }, 'B', { supersedes: a.id });
    expect(b.supersedes_id).toBe(a.id);
    const c = publish(claude, { kind: 'project' }, 'C');
    const withdrawn = d.write(codex, (w, s) =>
      s.decisions.withdraw(w, { decision_id: c.id, reason: 'Obsolete' }),
    );
    expect(withdrawn.status).toBe('withdrawn');
  });

  it('only the owner confirms; confirming makes an agent record an owner record', () => {
    const rec = publish(claude, { kind: 'project' }, 'Use v2 tokens');
    d.fails(codex, (w, s) => s.decisions.confirm(w, { decision_id: rec.id }), 'forbidden');
    d.clock.advance(5_000);
    const confirmed = d.write(OWNER_ACTOR, (w, s) =>
      s.decisions.confirm(w, { decision_id: rec.id, expected_version: 1 }),
    );
    expect(confirmed).toMatchObject({
      authority: 'owner',
      author: 'claude',
      confirmed_at: d.clock.now().toISOString(),
      version: 2,
    });
    // Now authoritative: agents can't touch it.
    d.fails(
      claude,
      (w, s) => s.decisions.withdraw(w, { decision_id: rec.id, reason: 'mine' }),
      'forbidden',
    );
    // Confirming twice, or with a stale version, is a conflict.
    d.fails(OWNER_ACTOR, (w, s) => s.decisions.confirm(w, { decision_id: rec.id }), 'conflict');
    const other = publish(claude, { kind: 'project' }, 'Other');
    d.fails(
      OWNER_ACTOR,
      (w, s) => s.decisions.confirm(w, { decision_id: other.id, expected_version: 7 }),
      'conflict',
    );
    expect(
      d.row<{ type: string; summary: string }>(
        "SELECT type, summary FROM events WHERE type = 'decision.confirmed'",
      ),
    ).toEqual({
      type: 'decision.confirmed',
      summary: 'Owner confirmed a decision: Use v2 tokens',
    });
  });

  it('the owner may supersede and withdraw anything', () => {
    const agent = publish(claude, { kind: 'project' }, 'Agent');
    const owner = publish(OWNER_ACTOR, { kind: 'project' }, 'Owner');
    const replacement = publish(OWNER_ACTOR, { kind: 'project' }, 'Owner v2', {
      supersedes: owner.id,
    });
    expect(replacement.authority).toBe('owner');
    const w = d.write(OWNER_ACTOR, (wc, s) =>
      s.decisions.withdraw(wc, { decision_id: agent.id, reason: 'Not any more' }),
    );
    expect(w.status).toBe('withdrawn');
  });
});

describe('supersede and withdraw: states and history', () => {
  it('superseding marks the old record superseded, links both ways, and both stay readable', () => {
    const old = publish(claude, { kind: 'project' }, 'Old');
    const neu = publish(codex, { kind: 'project' }, 'New', { supersedes: old.id });
    const all = d.services.decisions.list(d.read(claude), {
      project: 'TST',
      include_inactive: true,
      limit: 50,
    }).items;
    const oldNow = all.find((r) => r.id === old.id)!;
    expect(oldNow).toMatchObject({ status: 'superseded', superseded_by_id: neu.id, version: 2 });
    expect(neu).toMatchObject({ status: 'active', supersedes_id: old.id, superseded_by_id: null });
    // Active-only lists leave it out.
    expect(
      titles(
        d.services.decisions.list(d.read(claude), {
          project: 'TST',
          include_inactive: false,
          limit: 50,
        }).items,
      ),
    ).toEqual(['New']);
    expect(
      d
        .rows<{ type: string }>("SELECT type FROM events WHERE type LIKE 'decision.%' ORDER BY seq")
        .map((e) => e.type),
    ).toEqual(['decision.published', 'decision.superseded', 'decision.published']);
  });

  it('withdrawn records drop out of context bundles but stay in history', () => {
    const item = create('Item');
    const rec = publish(claude, { kind: 'item', id: item }, 'Temporary');
    d.write(claude, (w, s) =>
      s.decisions.withdraw(w, { decision_id: rec.id, reason: 'Done with it' }),
    );
    expect(
      d.services.context.getContext(d.read(claude), { id: item, budget: 'medium' }).decisions,
    ).toEqual([]);
    const all = d.services.decisions.list(d.read(claude), {
      project: 'TST',
      in_scope_of: item,
      include_inactive: true,
      limit: 50,
    }).items;
    expect(all).toMatchObject([{ id: rec.id, status: 'withdrawn' }]);
    const ev = d.row<{ type: string; item_id: string; summary: string; data: string }>(
      "SELECT type, item_id, summary, data FROM events WHERE type = 'decision.withdrawn'",
    );
    expect(ev).toMatchObject({
      item_id: item,
      summary: 'claude withdrew a decision: Temporary (Done with it)',
    });
    expect(JSON.parse(ev.data)).toMatchObject({
      reason: 'Done with it',
      status: { old: 'active', new: 'withdrawn' },
    });
  });

  it('an inactive record cannot be withdrawn, confirmed or superseded again (conflict)', () => {
    const a = publish(claude, { kind: 'project' }, 'A');
    d.write(claude, (w, s) => s.decisions.withdraw(w, { decision_id: a.id, reason: 'x' }));
    d.fails(
      claude,
      (w, s) => s.decisions.withdraw(w, { decision_id: a.id, reason: 'again' }),
      'conflict',
    );
    d.fails(OWNER_ACTOR, (w, s) => s.decisions.confirm(w, { decision_id: a.id }), 'conflict');
    d.fails(
      claude,
      (w, s) =>
        s.decisions.publish(w, {
          project: 'TST',
          scope: { kind: 'project' },
          title: 't',
          decision: 'd',
          supersedes: a.id,
        }),
      'conflict',
    );
    d.fails(
      claude,
      (w, s) => s.decisions.withdraw(w, { decision_id: 'dec_nope', reason: 'x' }),
      'not_found',
    );
    d.fails(
      claude,
      (w, s) =>
        s.decisions.publish(w, {
          project: 'TST',
          scope: { kind: 'project' },
          title: 't',
          decision: 'd',
          supersedes: 'dec_nope',
        }),
      'not_found',
    );
  });
});

describe('owner actions are undoable', () => {
  const undo = (mutationId: string) => undoMutation(d.server.runtime.write, mutationId);
  const ownerWrite = <T>(fn: Parameters<typeof d.write<T>>[1]) =>
    d.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
      fn(w, d.services),
    );

  it('undo of record, confirm, withdraw and supersede restores the previous state', () => {
    const rec = ownerWrite((w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Mine',
        decision: 'Mine.',
      }),
    );
    undo(rec.mutation_id);
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM decision_records').n).toBe(0);

    const agent = publish(claude, { kind: 'project' }, 'Theirs');
    const confirmed = ownerWrite((w, s) => s.decisions.confirm(w, { decision_id: agent.id }));
    undo(confirmed.mutation_id);
    expect(
      d.row('SELECT authority, confirmed_at FROM decision_records WHERE id = ?', agent.id),
    ).toEqual({ authority: 'agent', confirmed_at: null });

    const withdrawn = ownerWrite((w, s) =>
      s.decisions.withdraw(w, { decision_id: agent.id, reason: 'x' }),
    );
    undo(withdrawn.mutation_id);
    expect(
      d.row<{ status: string }>('SELECT status FROM decision_records WHERE id = ?', agent.id)
        .status,
    ).toBe('active');

    const sup = ownerWrite((w, s) =>
      s.decisions.publish(w, {
        project: 'TST',
        scope: { kind: 'project' },
        title: 'Replacement',
        decision: 'R.',
        supersedes: agent.id,
      }),
    );
    undo(sup.mutation_id);
    expect(
      d.row<{ status: string }>('SELECT status FROM decision_records WHERE id = ?', agent.id)
        .status,
    ).toBe('active');
    expect(d.row<{ n: number }>('SELECT count(*) AS n FROM decision_records').n).toBe(1);
    // Undo is recorded as an event of the same type.
    expect(
      d.row<{ n: number }>("SELECT count(*) AS n FROM events WHERE summary LIKE 'Undid: %'").n,
    ).toBe(5);
  });
});

describe('the write checks apply to decision text', () => {
  it('warns on item IDs that do not exist, and rejects secrets', () => {
    const item = create('Real');
    const result = d.server.runtime.write.run(
      {
        actor: claude,
        operation: 'publish_decision',
        args: { project: 'TST', title: 'See TST-99', decision: `Like ${item} and TST-98.` },
      },
      (w) =>
        d.services.decisions.publish(w, {
          project: 'TST',
          scope: { kind: 'project' },
          title: 'See TST-99',
          decision: `Like ${item} and TST-98.`,
        }),
    );
    expect(result.warnings).toEqual(["TST-99 doesn't exist", "TST-98 doesn't exist"]);
    const secret = {
      project: 'TST',
      scope: { kind: 'project' as const },
      title: 'Token',
      decision: 'Use ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    };
    let caught: unknown;
    try {
      d.server.runtime.write.run(
        { actor: claude, operation: 'publish_decision', args: secret },
        (w) => d.services.decisions.publish(w, secret),
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: 'validation' });
    expect(
      d.row<{ n: number }>("SELECT count(*) AS n FROM decision_records WHERE title = 'Token'").n,
    ).toBe(0);
  });
});
