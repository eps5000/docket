import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EpicRollup, EpicRollupRow } from '@docket/shared';
import { readHeadlineFacts } from '../../src/domain/epic-headline-facts.js';
import { RULE_GROUPS } from '../../src/domain/epic-headline.js';
import { epicHeadlines } from '../../src/domain/epic-headline-read.js';
import { epicHeadlineWords, type EpicHeadlineValues } from '../../src/domain/headline-words.js';
import { addProject, declareNone, forceStatus, startDomain, type Domain } from '../us1-helpers.js';

let d: Domain;
beforeEach(() => {
  d = startDomain({ seed: false });
  addProject(d, 'AC');
});
afterEach(() => d.cleanup());

function epic(title: string, project = 'AC'): string {
  const id = d.write(d.agent('codex', { label: 'fixture-producer' }), (w, s) =>
    s.items.create(w, {
      project,
      type: 'Epic',
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['Built'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function ticket(parent: string): string {
  const id = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
    s.items.create(w, {
      project: parent.split('-')[0]!,
      type: 'Task',
      title: 'A task',
      priority: 2,
      status: 'planning',
      epic: parent,
      acceptance: ['Built'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

function looseTicket(title: string): string {
  const id = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
    s.items.create(w, {
      project: 'AC',
      type: 'Task',
      title,
      priority: 2,
      status: 'planning',
      acceptance: ['Built'],
    }),
  ).id;
  declareNone(d, id);
  forceStatus(d, id, 'ready');
  return id;
}

const epicWork = (scope: string, one?: string) =>
  d.services.views.work(d.read(), {
    scope,
    layout: 'board',
    level: 'epics',
    filter_target: 'epics',
    quick: 'active',
    ...(one ? { epic: one } : {}),
  });

const headline = (id: string) => d.services.views.itemDetail(d.read(), { id }).headline!;

function link(from: string, to: string, suffix: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
    VALUES (?,?,?,'blocks','fixture',?,?)`,
    )
    .run(`lnk_${suffix}`, from, to, now, now);
}

function packet(item: string, suffix: string): void {
  const now = d.clock.now().toISOString();
  d.sql
    .prepare(
      "INSERT INTO packets (id,item_id,round,content_hash,created_by,state,created_at,updated_at) VALUES (?,?,1,'fixture','fixture','open',?,?)",
    )
    .run(`pkt_${suffix}`, item, now, now);
  d.sql
    .prepare(
      "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES (?,?,0,'Try the feature','ready','owner',?,?)",
    )
    .run(`hr_${suffix}`, item, now, now);
}

function approvedReview(item: string, suffix: string): string {
  packet(item, suffix);
  const now = d.clock.now().toISOString();
  const decision = `rd_${suffix}`;
  d.sql.prepare('UPDATE packets SET state = ? WHERE id = ?').run('decided', `pkt_${suffix}`);
  d.sql
    .prepare('UPDATE hr_items SET state = ?, last_decision = ? WHERE id = ?')
    .run('approved', JSON.stringify({ kind: 'approve', round: 1, at: now }), `hr_${suffix}`);
  d.sql
    .prepare(
      "INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,decided_at,created_at,updated_at) VALUES (?,?,?,'approve',?,?,?)",
    )
    .run(decision, `pkt_${suffix}`, `hr_${suffix}`, now, now, now);
  return decision;
}

function releaseQuestion(item: string, suffix: string, other?: string): string {
  const now = d.clock.now().toISOString();
  const id = `q_${suffix}`;
  d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
    JSON.stringify([
      {
        kind: 'release_review',
        target: 'production',
        text: 'Release it.',
        source: 'declared',
      },
    ]),
    item,
  );
  d.sql
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,form,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run(
      id,
      item,
      `Release ${item}${other ? ` and ${other}` : ''} now?`,
      'fixture',
      JSON.stringify({
        options: [
          { label: 'Release now', recommended: true },
          { label: 'Not yet', recommended: false },
        ],
      }),
      now,
      now,
    );
  return id;
}

function approvePlanningSet(id: string, suffix: string): void {
  const now = d.clock.now().toISOString();
  const documents = ['spec.md', 'plan.md'].map((name, index) => {
    const doc = `doc_${suffix}_${index}`;
    const version = `dv_${suffix}_${index}`;
    d.sql
      .prepare(
        "INSERT INTO documents (id, project_key, item_id, name, kind, created_at, updated_at) VALUES (?, 'AC', ?, ?, 'planning', ?, ?)",
      )
      .run(doc, id, name, now, now);
    d.sql
      .prepare(
        'INSERT INTO document_versions (id, document_id, version_no, mime, size, sha256, path, created_by, created_at, updated_at) VALUES (?,?,1,?,?,?,?,?,?,?)',
      )
      .run(
        version,
        doc,
        'text/markdown',
        1,
        'a'.repeat(64),
        `${doc}/v1/${name}`,
        'fixture',
        now,
        now,
      );
    return { name, document_version_id: version };
  });
  const question = `q_${suffix}`;
  const decision = `dec_${suffix}`;
  d.sql
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,answer,answered_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(question, id, 'Approve planning?', 'fixture', 'Yes', now, now, now);
  d.sql
    .prepare(
      "INSERT INTO decision_records (id,project_key,scope_kind,scope_id,title,decision_md,authority,author,status,created_at,updated_at) VALUES (?,'AC','epic',?,'Planning approved','Use this set','owner','owner','active',?,?)",
    )
    .run(decision, id, now, now);
  d.sql
    .prepare(
      "INSERT INTO planning_approvals (id,epic_id,kind,question_id,documents_json,decision_id,approved_at,created_at,updated_at) VALUES (?,?,'set',?,?,?,?,?,?)",
    )
    .run(`pa_${suffix}`, id, question, JSON.stringify(documents), decision, now, now, now);
}

describe('DKT-538 record-specific headline values', () => {
  it.each([
    ['Cedar', 'ticket-to-epic'],
    ['Juniper', 'epic-to-ticket'],
    ['Maple', 'ticket-to-epic'],
    ['Willow', 'epic-to-ticket'],
  ] as const)('follows %s mixed %s blockers and counts the dependent', (name, kind) => {
    const source = epic(`${name} source`);
    const dependent = epic(`${name} dependent`);
    const sourceTicket = ticket(source);
    const dependentTicket = ticket(dependent);
    link(
      kind === 'ticket-to-epic' ? sourceTicket : source,
      kind === 'ticket-to-epic' ? dependent : dependentTicket,
      `mixed_${name}`,
    );
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run(`q_mixed_${name}`, source, 'Which route?', 'fixture', now, now);
    expect(headline(dependent)).toMatchObject({
      state: 'gf215',
      at_epic: source,
      text: `Can't start: ${source} needs you first.`,
    });
    expect(headline(source).counts.waiting_epics).toBe(1);
    d.sql.prepare('DELETE FROM questions WHERE id = ?').run(`q_mixed_${name}`);
    expect(headline(dependent)).toMatchObject({ state: 'waits', at_epic: source });
    forceStatus(d, source, 'canceled');
    expect(headline(dependent)).toMatchObject({ state: 'cancelled', at_epic: source });
  });

  it.each([
    ['Oak', 'ticket-to-epic'],
    ['Fir', 'epic-to-ticket'],
    ['Larch', 'ticket-to-epic'],
    ['Palm', 'epic-to-ticket'],
  ] as const)('%s %s mixed links clear and cycles reach the holder', (name, kind) => {
    const source = epic(`${name} source`);
    const dependent = epic(`${name} dependent`);
    const sourceTicket = ticket(source);
    const dependentTicket = ticket(dependent);
    link(
      kind === 'ticket-to-epic' ? sourceTicket : source,
      kind === 'ticket-to-epic' ? dependent : dependentTicket,
      `mixed_cycle_${name}`,
    );
    forceStatus(d, source, 'progress');
    expect(headline(dependent)).toMatchObject({ state: 'nobody', at_epic: source });
    link(dependent, source, `mixed_back_${name}`);
    expect(headline(dependent)).toMatchObject({ state: 'loop', at_epic: source });
    d.sql.prepare('DELETE FROM links WHERE id = ?').run(`lnk_mixed_back_${name}`);
    forceStatus(d, kind === 'ticket-to-epic' ? sourceTicket : source, 'done');
    expect(headline(dependent).state).not.toMatch(/^(nobody|loop|waits|gf215|cancelled)$/);
  });

  it.each(['Spruce', 'Yew'] as const)('%s waits for a loose ticket by its ticket ID', (name) => {
    const dependent = epic(`${name} dependent`);
    ticket(dependent);
    forceStatus(d, dependent, 'progress');
    const loose = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
      s.items.create(w, {
        project: 'AC',
        type: 'Task',
        title: `${name} loose`,
        priority: 2,
        status: 'planning',
        acceptance: ['Built'],
      }),
    ).id;
    declareNone(d, loose);
    forceStatus(d, loose, 'ready');
    link(loose, dependent, `mixed_loose_${name}`);
    expect(headline(dependent)).toMatchObject({
      state: 'nobody',
      text: `Can't start: it needs ${loose}, and no agent is working on that.`,
    });
    expect(headline(dependent).text).not.toContain('No agent is working on this');
  });
  it.each(['Hazel', 'Beech'] as const)(
    '%s own ticket cannot make its epic wait on itself',
    (name) => {
      const parent = epic(`${name} parent`);
      const child = ticket(parent);
      link(child, parent, `mixed_self_${name}`);
      expect(headline(parent).state).toBe('ready');
      expect(headline(parent).counts.waiting_epics).toBe(0);
    },
  );
  it.each(['Cherry', 'Sequoia'] as const)(
    '%s mixed wait reaches each read without changing Work graph links',
    (name) => {
      addProject(d, 'BX');
      const upstream = epic(`${name} upstream`, 'BX');
      const waiting = epic(`${name} waiting`);
      const blocker = ticket(upstream);
      ticket(waiting);
      link(blocker, waiting, `mixed_views_${name}`);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run(`q_mixed_views_${name}`, upstream, 'Choose the route?', 'fixture', now, now);
      const own = headline(waiting);
      expect(own).toMatchObject({ state: 'gf215', at_epic: upstream });
      const readWork = (scope: string, one?: string) =>
        d.services.views.work(d.read(), {
          scope,
          layout: 'board',
          level: 'epics',
          filter_target: 'epics',
          quick: 'active',
          ...(one ? { epic: one } : {}),
        });
      for (const result of [readWork('all'), readWork('AC'), readWork('AC', waiting)]) {
        expect(result.epics.find((row) => row.id === waiting)?.headline?.text).toBe(own.text);
        expect(result.epic_links).toEqual([]);
      }
      const roadmap = d.services.views.roadmap(d.read(), {
        project: 'AC',
        limit: 20,
        candidate_limit: 20,
      });
      expect(roadmap.ranked.rows.find((row) => row.id === waiting)?.headline?.text).toBe(own.text);
    },
  );

  it.each(['Ash', 'Birch'] as const)('%s open points count only in Planning', (name) => {
    const parent = epic(`${name} open points`);
    const child = ticket(parent);
    d.sql
      .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
      .run(
        JSON.stringify({ gaps: [{ gap: `${name} decision`, settled: null }], approved: null }),
        child,
      );
    forceStatus(d, child, 'planning');
    expect(headline(parent)).toMatchObject({
      state: 'gaps',
      owner_rows: [expect.objectContaining({ target: child })],
    });
    for (const status of ['ready', 'progress', 'review', 'done'] as const) {
      forceStatus(d, child, status);
      const result = headline(parent);
      expect(result.owner_rows.some((row) => row.target === child)).toBe(false);
      expect(result.state).not.toMatch(/^(gaps|tq)$/);
    }
  });

  it.each(['Elm', 'Pine'] as const)('%s says just now for a fresh plan request', (name) => {
    const id = epic(`${name} request`);
    forceStatus(d, id, 'planning');
    d.sql.prepare('UPDATE items SET type_info = ? WHERE id = ?').run(
      JSON.stringify({
        planning_request: {
          by: 'owner',
          at: d.clock.now().toISOString(),
          picked_up_by: null,
          picked_up_at: null,
        },
      }),
      id,
    );
    expect(headline(id)).toMatchObject({ state: 'asked', detail: 'Asked just now.' });
  });
  it.each(['Elm', 'Pine'] as const)(
    '%s first-minute elapsed sentences use whole natural wording',
    () => {
      const now = d.clock.now().toISOString();
      const values = {
        now,
        target: 'AC-92',
        targetTitle: null,
        targetProject: null,
        targetSentence: null,
        quietAt: now,
        noticeAt: now,
        askedAt: now,
        stuckOther: false,
        waitingEpics: 0,
      } as EpicHeadlineValues;
      expect(epicHeadlineWords('asked', values).detail).toBe('Asked just now.');
      expect(epicHeadlineWords('lastcheck', values).detail).toBe(
        'The coordinator was told just now.',
      );
      expect(epicHeadlineWords('alone', values).detail).toBe('The coordinator was told just now.');
      expect(epicHeadlineWords('nobody', values).detail).toBe('The coordinator was told just now.');
      expect(epicHeadlineWords('quiet', values).text).toBe(
        'The agent on this stopped responding just now.',
      );
    },
  );
  it('keeps production Update out of finished epic headlines, independent of repo case', () => {
    const now = d.clock.now().toISOString();
    for (const repo of ['EPS5000/DOCKET', 'eps5000/docket']) {
      d.sql
        .prepare(
          'INSERT OR REPLACE INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES (?,?,?,?,?)',
        )
        .run('AC', repo, 'warn', now, now);
      const id = epic('Own release');
      forceStatus(d, ticket(id), 'done');
      forceStatus(d, id, 'done');
      expect(headline(id)).toMatchObject({
        state: 'done',
        text: 'Done.',
      });
      expect(headline(id).action).toBeUndefined();
    }
  });

  it('names each other project and has no Update action or Docket production date', () => {
    addProject(d, 'BX');
    d.sql.prepare("UPDATE projects SET name = 'Orchid' WHERE key = 'AC'").run();
    d.sql.prepare("UPDATE projects SET name = 'Cobalt' WHERE key = 'BX'").run();
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES (?,?,?,?,?)',
      )
      .run('AC', 'example/orchid', 'warn', now, now);
    for (const project of ['AC', 'BX'] as const) {
      const id = epic('Release', project);
      forceStatus(d, ticket(id), 'done');
      forceStatus(d, id, 'done');
      expect(headline(id)).toMatchObject({
        state: 'done',
        text: 'Done.',
        detail: '1 ticket finished.',
      });
      expect(headline(id).action).toBeUndefined();
      if (project === 'AC') {
        approvedReview(id, 'accepted_other');
        expect(
          readHeadlineFacts(d.read(), [id], { config: d.server.runtime.config }).facts.get(id)
            ?.acceptedInReview,
        ).toBe(true);
      }
    }
  });

  it('shows a fresh unclaimed planning request before the no-agent warning', () => {
    const id = epic('Plan requested');
    forceStatus(d, id, 'planning');
    d.sql.prepare('UPDATE items SET type_info = ? WHERE id = ?').run(
      JSON.stringify({
        planning_request: {
          by: 'owner',
          at: d.clock.now().toISOString(),
          picked_up_by: null,
          picked_up_at: null,
        },
      }),
      id,
    );
    expect(headline(id)).toMatchObject({
      state: 'asked',
      text: 'You asked for a plan. No agent has picked it up yet.',
    });
    const old = new Date(d.clock.now().getTime() - 4 * 60 * 60_000).toISOString();
    d.sql.prepare('UPDATE items SET type_info = ? WHERE id = ?').run(
      JSON.stringify({
        planning_request: { by: 'owner', at: old, picked_up_by: null, picked_up_at: null },
      }),
      id,
    );
    expect(headline(id)).toMatchObject({ state: 'alone', text: 'No agent is working on this.' });
    d.sql.prepare('UPDATE items SET type_info = ? WHERE id = ?').run(
      JSON.stringify({
        planning_request: {
          by: 'owner',
          at: d.clock.now().toISOString(),
          picked_up_by: 'planner',
          picked_up_at: d.clock.now().toISOString(),
        },
      }),
      id,
    );
    expect(headline(id)).toMatchObject({ state: 'alone', text: 'No agent is working on this.' });
  });

  it('shows approved planning as ticket shaping, and incomplete tickets as almost ready', () => {
    const id = epic('Approved planning');
    forceStatus(d, id, 'planning');
    d.write(d.agent('codex', { label: 'fixture-planner' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-planner' }),
    );
    expect(headline(id)).toMatchObject({
      state: 'planning',
      text: 'An agent is working out the plan.',
    });
    approvePlanningSet(id, 'approved_planning');
    expect(headline(id)).toMatchObject({
      state: 'tickets',
      text: 'You approved the plan. Agents are turning it into tickets.',
    });
    const child = ticket(id);
    forceStatus(d, child, 'planning');
    expect(headline(id).state).toBe('unshaped');
    d.sql
      .prepare("UPDATE planning_approvals SET invalidated_at = ? WHERE id = 'pa_approved_planning'")
      .run(d.clock.now().toISOString());
    expect(headline(id)).toMatchObject({
      state: 'planning',
      text: 'An agent is working out the plan.',
    });
  });

  it('keeps a held Ready epic with an incomplete ticket almost ready', () => {
    const id = epic('Ready but incomplete');
    const child = ticket(id);
    forceStatus(d, child, 'planning');
    d.write(d.agent('codex', { label: 'fixture-planner' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-planner' }),
    );
    expect(headline(id).state).toBe('unshaped');
  });

  it('stops saying tickets are being made when the epic enters Build', () => {
    const id = epic('Planning ended');
    forceStatus(d, id, 'planning');
    d.write(d.agent('codex', { label: 'fixture-planner' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-planner' }),
    );
    approvePlanningSet(id, 'build_started');
    expect(headline(id).state).toBe('tickets');
    forceStatus(d, id, 'progress');
    expect(headline(id).state).not.toBe('tickets');
  });

  it('keeps the finished headline after a detached deploy starts or fails', () => {
    for (const promotion of ['running', 'failed'] as const) {
      const id = epic(`${promotion} production`);
      forceStatus(d, ticket(id), 'done');
      d.write(d.agent('codex', { label: `fixture-${promotion}` }), (w, s) =>
        s.runs.claim(w, { id, agent_label: `fixture-${promotion}` }),
      );
      forceStatus(d, id, 'done');
      const decision = approvedReview(id, promotion);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          'INSERT INTO release_promotions (id,epic_id,project_key,accept_decision_id,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
        )
        .run(`pro_${promotion}`, id, 'AC', decision, promotion, now, now);
      expect(headline(id).state).toBe('done');
      expect(headline(id).verdict).toBe('done');
    }
  });

  it('names an open Bug on a stored Done epic without reopening the epic', () => {
    const id = epic('Accepted release with a finding');
    const child = ticket(id);
    d.sql.prepare("UPDATE items SET type = 'Bug' WHERE id = ?").run(child);
    forceStatus(d, child, 'progress');
    forceStatus(d, id, 'done');
    expect(headline(id)).toMatchObject({ state: 'bugs', verdict: 'stuck' });
    expect(headline(id).text).toContain('bug');
    expect(headline(id).text).toContain('No agent is fixing');
    expect(d.sql.prepare('SELECT status FROM items WHERE id = ?').get(id)).toEqual({
      status: 'done',
    });
  });

  it('names an open Implementation ticket on a stored Done epic', () => {
    const id = epic('Finished release with later work');
    const child = ticket(id);
    forceStatus(d, child, 'progress');
    forceStatus(d, id, 'done');
    expect(headline(id).text).toContain(child);
    expect(headline(id).text).toContain('No agent is working');
    expect(headline(id).verdict).toBe('stuck');
    expect(d.sql.prepare('SELECT status FROM items WHERE id = ?').get(id)).toEqual({
      status: 'done',
    });
  });

  it('never sends an owner Update for a project whose agents update production', () => {
    const id = epic('Agent production');
    forceStatus(d, ticket(id), 'done');
    forceStatus(d, id, 'progress');
    approvedReview(id, 'agent_update');
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO project_workflows (id,project_key,version_no,content_md,author,created_at,updated_at) VALUES (?,?,1,?,?,?,?)',
      )
      .run(
        'wf_agent_update',
        'AC',
        '# Workflow\n\n## Switches\n- Production updates: agents\n',
        'owner',
        now,
        now,
      );
    expect(headline(id)).toMatchObject({
      state: 'accepted',
      text: 'You accepted it. The work is finished.',
      verdict: 'done',
    });
    expect(headline(id).action).toBeUndefined();
  });

  it('does not treat a mixed review round as accepted', () => {
    const id = epic('Mixed review');
    approvedReview(id, 'mixed');
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES ('hr_mixed_changes',?,1,'Try again','ready','owner',?,?)",
      )
      .run(id, now, now);
    d.sql
      .prepare(
        "INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,note,decided_at,created_at,updated_at) VALUES ('rd_mixed_changes','pkt_mixed','hr_mixed_changes','changes','Fix it',?,?,?)",
      )
      .run(now, now, now);
    expect(
      readHeadlineFacts(d.read(), [id], { config: d.server.runtime.config }).facts.get(id)
        ?.acceptedInReview,
    ).toBe(false);
    d.sql
      .prepare(
        "UPDATE review_decisions SET kind = 'defer', note = NULL WHERE id = 'rd_mixed_changes'",
      )
      .run();
    expect(
      readHeadlineFacts(d.read(), [id], { config: d.server.runtime.config }).facts.get(id)
        ?.acceptedInReview,
    ).toBe(false);
  });
  it('keeps an open epic review inside its own batch member and waiting chain', () => {
    const reviewed = epic('Review holder');
    const unrelated = epic('Unrelated');
    const waiting = epic('Waiting');
    packet(reviewed, 'epic_batch');
    forceStatus(d, reviewed, 'review');
    link(reviewed, waiting, 'review_batch');
    const batch = epicHeadlines(d.read(), [reviewed, unrelated, waiting], {
      config: d.server.runtime.config,
    });
    expect(batch.get(reviewed)?.state).toBe('review');
    expect(batch.get(unrelated)?.state).not.toBe('review');
    expect(batch.get(waiting)).toMatchObject({ state: 'gf215', at_epic: reviewed });
  });

  it('opens the ticket review that owns the packet', () => {
    const id = epic('Ticket review');
    const child = ticket(id);
    packet(child, 'ticket_review');
    expect(headline(id)).toMatchObject({ state: 'review', action: { href: `/review/${child}` } });
  });

  it('does not call an intentionally canceled Release ticket a failed promotion', () => {
    const id = epic('Self release');
    const release = 'AC-9900';
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        "INSERT INTO items (id,project_key,type,title,description_md,outcome_md,status,priority,imported,version,epic_id,created_at,updated_at) VALUES (?,'AC','Release','Old release ticket','','','canceled',2,0,1,?,?,?)",
      )
      .run(release, id, now, now);
    expect(headline(id).state).not.toBe('failed');
  });

  it('counts a legacy Release ticket in the sentence while excluding it from state selection', () => {
    const id = epic('Release count');
    ticket(id);
    const release = 'AC-9900';
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        "INSERT INTO items (id,project_key,type,title,description_md,outcome_md,status,priority,imported,version,epic_id,created_at,updated_at) VALUES (?,'AC','Release','Old release ticket','','','ready',2,0,1,?,?,?)",
      )
      .run(release, id, now, now);
    d.write(d.agent('codex', { label: 'fixture-lead' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-lead' }),
    );
    forceStatus(d, id, 'progress');
    expect(headline(id)).toMatchObject({
      state: 'building',
      text: 'Being built: 0 of 2 tickets are done.',
    });
    forceStatus(d, release, 'done');
    expect(headline(id)).toMatchObject({
      state: 'building',
      text: 'Being built: 1 of 2 tickets are done.',
    });
  });

  it('does not create an Update action while a legacy release question stays goahead', () => {
    const id = epic('Owner update');
    forceStatus(d, ticket(id), 'done');
    forceStatus(d, id, 'progress');
    const run = d.write(d.agent('codex', { label: 'fixture-lead' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-lead' }),
    ).run_id;
    d.sql.prepare("UPDATE runs SET state = 'parked' WHERE id = ?").run(run);
    expect(headline(id).action?.label).not.toBe('Open Update');
    releaseQuestion(id, 'owner_update');
    expect(headline(id).state).toBe('goahead');
  });

  it('does not turn canceled bugs and a quiet lead into an Update ask', () => {
    const id = epic('Owner Update with canceled findings');
    forceStatus(d, ticket(id), 'done');
    const now = d.clock.now().toISOString();
    for (let n = 0; n < 3; n++)
      d.sql
        .prepare(
          "INSERT INTO items (id,project_key,type,title,description_md,outcome_md,status,priority,imported,version,epic_id,created_at,updated_at) VALUES (?,'AC','Bug','Canceled finding','','','canceled',2,0,1,?,?,?)",
        )
        .run(`AC-99${n}`, id, now, now);
    forceStatus(d, id, 'progress');
    const run = d.write(d.agent('codex', { label: 'fixture-lead' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-lead' }),
    ).run_id;
    const stale = new Date(d.clock.now().getTime() - 60 * 60_000).toISOString();
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE id = ?')
      .run(stale, stale, run);
    expect(headline(id).verdict).not.toBe('needs_you');
    expect(headline(id).action?.label).not.toBe('Open Update');
  });

  it.each([
    ['Release now', true, true],
    ['Not yet', true, false],
    ['A different answer', false, false],
    ['Release now', false, false],
  ] as const)(
    'does not claim a release from answer %s with all holders=%s',
    (answer, choice, held) => {
      const source = epic('Release source');
      const other = epic('Other release source');
      const waiting = epic('Release waiter');
      forceStatus(d, ticket(source), 'done');
      forceStatus(d, ticket(other), 'done');
      ticket(waiting);
      forceStatus(d, source, 'progress');
      forceStatus(d, other, 'progress');
      link(source, waiting, 'answer_release');
      link(other, waiting, 'answer_other');
      releaseQuestion(other, 'release_answer_other');
      d.sql.prepare("DELETE FROM questions WHERE id = 'q_release_answer_other'").run();
      const qid = releaseQuestion(source, 'release_answer', other);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
        .run(
          answer,
          choice
            ? JSON.stringify({ option: answer, recommended: answer === 'Release now', note: null })
            : null,
          now,
          qid,
        );
      if (held)
        for (const id of [source, other])
          d.write(d.agent('codex', { label: `fixture-release-${id}` }), (w, s) =>
            s.runs.claim(w, { id, agent_label: `fixture-release-${id}` }),
          );
      expect(headline(waiting).state).toBe(held ? 'gf215b' : 'nobody');
    },
  );

  it.each([
    ['Release now', true, true, 'golive', 'waits'],
    ['Release now', true, false, 'lastcheck', 'nobody'],
    ['Not yet', true, true, 'checks', 'waits'],
    ['Not yet', true, false, 'lastcheck', 'nobody'],
    ['A different answer', false, true, 'checks', 'waits'],
  ] as const)(
    'settles release answer %s selected=%s held=%s for both covered epics',
    (answer, selected, held, releaseState, waitState) => {
      const source = epic('First release');
      const covered = epic('Second release');
      const waiting = epic('Single waiter');
      for (const id of [source, covered]) {
        forceStatus(d, ticket(id), 'done');
        forceStatus(d, id, 'progress');
      }
      ticket(waiting);
      link(source, waiting, 'single_release_wait');
      releaseQuestion(covered, 'covered_step');
      d.sql.prepare("DELETE FROM questions WHERE id = 'q_covered_step'").run();
      const qid = releaseQuestion(source, 'release_both', covered);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
        .run(
          answer,
          selected
            ? JSON.stringify({ option: answer, recommended: answer === 'Release now', note: null })
            : null,
          now,
          qid,
        );
      if (held)
        for (const id of [source, covered])
          d.write(d.agent('codex', { label: `release-${id}` }), (w, s) =>
            s.runs.claim(w, { id, agent_label: `release-${id}` }),
          );
      for (const id of [source, covered]) {
        expect(headline(id).state).toBe(releaseState);
        if (releaseState === 'golive') expect(headline(id).detail).toBe('');
      }
      expect(headline(waiting)).toMatchObject({ state: waitState, detail: headline(source).text });
    },
  );

  it('routes a later question after a declined release to the waiting epic', () => {
    const source = epic('Release with follow-up');
    const covered = epic('Other release');
    const waiting = epic('Needs the answer');
    for (const id of [source, covered]) {
      forceStatus(d, ticket(id), 'done');
      forceStatus(d, id, 'progress');
      link(id, waiting, `later_${id}`);
    }
    ticket(waiting);
    releaseQuestion(covered, 'later_covered');
    d.sql.prepare("DELETE FROM questions WHERE id = 'q_later_covered'").run();
    const prior = releaseQuestion(source, 'later_release', covered);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
      .run(
        'Not yet',
        JSON.stringify({ option: 'Not yet', recommended: false, note: null }),
        now,
        prior,
      );
    expect(headline(waiting).state).toBe('nobody');
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run(
        'q_new_release_followup',
        source,
        `Should ${source} and ${covered} wait for a final walkthrough?`,
        'fixture',
        new Date(d.clock.now().getTime() + 1000).toISOString(),
        now,
      );
    expect(headline(waiting)).toMatchObject({
      state: 'gf215',
      text: `Can't start: ${source} needs you first.`,
      detail: headline(source).text,
    });
  });

  it.each(['live', 'expired'] as const)(
    'calls a silent release agent quiet with a %s claim',
    (claim) => {
      const id = epic('Silent release agent');
      forceStatus(d, ticket(id), 'done');
      forceStatus(d, id, 'progress');
      const question = releaseQuestion(id, `silent_release_${claim}`);
      const now = d.clock.now();
      d.sql
        .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
        .run(
          'Release now',
          JSON.stringify({ option: 'Release now', recommended: true, note: null }),
          now.toISOString(),
          question,
        );
      const run = d.write(d.agent('codex', { label: 'fixture-release' }), (w, s) =>
        s.runs.claim(w, { id, agent_label: 'fixture-release' }),
      ).run_id;
      const lastSignal = new Date(now.getTime() - 3 * 60 * 60_000).toISOString();
      const lease = new Date(
        now.getTime() + (claim === 'live' ? 1 : -2) * 60 * 60_000,
      ).toISOString();
      d.sql
        .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE id = ?')
        .run(lastSignal, lease, run);
      expect(headline(id)).toMatchObject({
        state: 'quiet',
        text: 'The agent on this stopped responding 3 hours ago.',
        action: { label: 'Hand over' },
      });
    },
  );

  it('does not turn three answer options into more planning questions', () => {
    const id = epic('Choose a plan');
    forceStatus(d, id, 'planning');
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,form,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run(
        'q_plan_options',
        id,
        'Which plan?',
        'fixture',
        JSON.stringify({ options: [{ label: 'One' }, { label: 'Two' }, { label: 'Three' }] }),
        now,
        now,
      );
    expect(headline(id)).toMatchObject({ state: 'planq', detail: '“Which plan?”' });
  });

  it('omits the ticket-question second line until another ticket has a holder', () => {
    const id = epic('Question with idle siblings');
    const asked = ticket(id);
    const other = ticket(id);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_ticket_line', asked, 'Which path?', 'fixture', now, now);
    expect(headline(id)).toMatchObject({ state: 'tq', detail: '' });
    d.write(d.agent('codex', { label: 'fixture-other' }), (w, s) =>
      s.runs.claim(w, { id: other, agent_label: 'fixture-other' }),
    );
    expect(headline(id).detail).toBe('Other tickets carry on meanwhile.');
  });

  it('promises a later human review only while one remains declared', () => {
    const id = epic('Checks without review');
    forceStatus(d, ticket(id), 'done');
    forceStatus(d, id, 'progress');
    d.write(d.agent('codex', { label: 'fixture-checker' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-checker' }),
    );
    forceStatus(d, id, 'review');
    expect(headline(id)).toMatchObject({ state: 'checks', detail: '' });
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES ('hr_future',?,0,'Try it','declared','owner',?,?)",
      )
      .run(id, now, now);
    expect(headline(id).detail).toBe("You'll be asked to try it next.");
    d.sql.prepare("UPDATE hr_items SET state = 'deferred' WHERE id = 'hr_future'").run();
    expect(headline(id).detail).toBe('');
  });

  it('dates quiet from the latest stale run', () => {
    const id = epic('Two silent runs');
    const first = ticket(id);
    const second = ticket(id);
    forceStatus(d, id, 'progress');
    const one = d.write(d.agent('codex', { label: 'fixture-one' }), (w, s) =>
      s.runs.claim(w, { id: first, agent_label: 'fixture-one' }),
    ).run_id;
    const two = d.write(d.agent('codex', { label: 'fixture-two' }), (w, s) =>
      s.runs.claim(w, { id: second, agent_label: 'fixture-two' }),
    ).run_id;
    const old = new Date(d.clock.now().getTime() - 5 * 24 * 60 * 60_000).toISOString();
    const recent = new Date(d.clock.now().getTime() - 2 * 60 * 60_000).toISOString();
    d.sql
      .prepare(
        "UPDATE runs SET state='interrupted', last_signal_at=?, lease_expires_at=? WHERE id=?",
      )
      .run(old, old, one);
    d.sql
      .prepare(
        "UPDATE runs SET state='interrupted', last_signal_at=?, lease_expires_at=? WHERE id=?",
      )
      .run(recent, recent, two);
    d.sql.prepare("UPDATE runs SET state='finished' WHERE item_id=?").run(id);
    expect(headline(id)).toMatchObject({
      state: 'quiet',
      text: 'The agent on this stopped responding 2 hours ago.',
    });
  });

  it('names the other epic at either side of a loop, and treats a dependent as outside it', () => {
    const a = epic('Loop alpha');
    const b = epic('Loop beta');
    const c = epic('Outside the loop');
    link(a, b, 'loop_ab');
    link(b, a, 'loop_ba');
    link(a, c, 'loop_c');
    const batch = epicHeadlines(d.read(), [a, b, c], { config: d.server.runtime.config });
    expect(batch.get(a)?.text).toBe(`Can't start: ${b} and this epic each wait for the other.`);
    expect(batch.get(b)?.text).toBe(`Can't start: ${a} and this epic each wait for the other.`);
    expect(batch.get(c)).toMatchObject({
      text: `Can't start: it needs ${a}.`,
      detail: batch.get(a)?.text,
    });
  });

  it('attributes a cancellation reason only to an owner event', () => {
    const agentCanceled = epic('Agent cancellation');
    const ownerCanceled = epic('Owner cancellation');
    for (const [id, actor] of [
      [agentCanceled, 'agent'],
      [ownerCanceled, 'owner'],
    ] as const) {
      forceStatus(d, id, 'canceled');
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          "INSERT INTO events (at,actor_kind,project_key,item_id,type,summary,data,mutation_id) VALUES (?,?, 'AC',?,'item.status_changed','canceled',?,?)",
        )
        .run(
          now,
          actor,
          id,
          JSON.stringify({ status: { new: 'canceled' }, reason: 'A recorded reason' }),
          `mut_${id}`,
        );
    }
    expect(headline(agentCanceled).detail).toBe('');
    expect(headline(ownerCanceled).detail).toBe('Your reason: “A recorded reason”');
  });

  it('does not claim zero tickets finished on an empty Done epic', () => {
    const id = epic('Empty finished epic');
    forceStatus(d, id, 'done');
    expect(headline(id)).toMatchObject({ state: 'done', detail: '' });
  });
  it.each([
    'all tickets done',
    'canceled ticket',
    'paused project',
    'open ticket',
    'open ticket in paused project',
    'open Bug',
  ] as const)('keeps the stored Done headline honest with %s', (variant) => {
    const id = epic(`Done with ${variant}`);
    const first = ticket(id);
    const second = ticket(id);
    forceStatus(
      d,
      first,
      variant === 'open ticket' || variant === 'open ticket in paused project'
        ? 'progress'
        : 'done',
    );
    forceStatus(d, second, 'done');
    if (variant === 'canceled ticket') forceStatus(d, ticket(id), 'canceled');
    if (variant === 'open Bug') {
      const bug = ticket(id);
      d.sql.prepare("UPDATE items SET type='Bug' WHERE id=?").run(bug);
      forceStatus(d, bug, 'progress');
    }
    forceStatus(d, id, 'done');
    const now = d.clock.now().toISOString();
    d.sql.prepare('UPDATE items SET closed_at=? WHERE id=?').run(now, id);
    if (variant === 'paused project' || variant === 'open ticket in paused project')
      d.sql
        .prepare(
          "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_done_pause','AC','project','Pause','Wait','owner','owner','active',1,?,?)",
        )
        .run(now, now);
    const result = headline(id);
    if (variant === 'open ticket in paused project') {
      expect(result.state).toBe('projpause');
      expect(result.text).toContain('You paused');
    } else if (variant === 'open ticket') {
      expect(result.state).not.toBe('done');
      expect(result.text).toContain(first);
    } else if (variant === 'open Bug') {
      expect(result.state).toBe('bugs');
      expect(result.text).toContain('bug');
    } else {
      expect(result).toMatchObject({
        state: 'done',
        text: 'Done since Nov 6.',
        detail: 'All 2 tickets finished.',
      });
    }
  });
  it('takes a release sentence from the end of a three-epic chain', () => {
    const last = epic('Production gate');
    const middle = epic('Middle dependency');
    const first = epic('First dependency');
    forceStatus(d, ticket(last), 'done');
    ticket(middle);
    ticket(first);
    forceStatus(d, last, 'progress');
    link(last, middle, 'end');
    link(middle, first, 'middle');
    d.sql
      .prepare('UPDATE items SET owner_steps = ? WHERE id = ?')
      .run(
        JSON.stringify([
          { kind: 'release_review', target: 'production', text: 'Release it.', source: 'declared' },
        ]),
        last,
      );
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_chain', last, `Release ${last} to production?`, 'fixture', now, now);
    expect(headline(first)).toMatchObject({
      state: 'gf215',
      at_epic: last,
      text: `Can't start until you release ${last}.`,
      detail: `${last} is built and needs your go-ahead for production.`,
    });
  });

  it('keeps the title and project on a cross-project dependency', () => {
    addProject(d, 'BX');
    const holder = d.write(d.agent('codex', { label: 'fixture-producer' }), (w, s) =>
      s.items.create(w, {
        project: 'BX',
        type: 'Epic',
        title: 'Foreign foundation',
        priority: 2,
        status: 'planning',
        acceptance: ['Built'],
      }),
    ).id;
    declareNone(d, holder);
    forceStatus(d, holder, 'ready');
    const waiting = epic('Local feature');
    ticket(waiting);
    link(holder, waiting, 'foreign');
    expect(headline(waiting).text).toContain(`${holder} Foreign foundation (BX)`);
  });

  it('does not ask the owner to pick a successor for a run-bound answer', () => {
    const id = epic('Answer routing');
    forceStatus(d, id, 'progress');
    const run = d.write(d.agent('codex', { label: 'fixture-asker' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-asker' }),
    ).run_id;
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,run_id,created_at,updated_at,answer,answered_at) VALUES (?,?,?,?,?,?,?,?,?)',
      )
      .run('q_run_bound', id, 'Which route?', 'fixture-asker', run, now, now, 'The first', now);
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(run);
    const successor = ticket(id);
    d.write(d.agent('codex', { label: 'fixture-successor' }), (w, s) =>
      s.runs.claim(w, { id: successor, agent_label: 'fixture-successor' }),
    );
    expect(headline(id).state).not.toBe('pick');
  });

  it('does not call completed build tickets being built, or a started epic unshaped', () => {
    const id = epic('Almost finished');
    const done = ticket(id);
    forceStatus(d, done, 'done');
    forceStatus(d, id, 'progress');
    d.write(d.agent('codex', { label: 'fixture-lead' }), (w, s) =>
      s.runs.claim(w, { id, agent_label: 'fixture-lead' }),
    );
    expect(headline(id).state).not.toBe('building');
    const newTicket = ticket(id);
    forceStatus(d, newTicket, 'planning');
    expect(headline(id).state).not.toBe('unshaped');
  });

  it('does not invent a planning request or treat postmortem as acceptance', () => {
    const id = epic('No request');
    forceStatus(d, id, 'planning');
    expect(headline(id).state).not.toBe('asked');
    forceStatus(d, id, 'done');
    expect(headline(id).state).not.toBe('accepted');
  });

  it('keeps a Ready stalled epic and an expired quiet claim out of Ready and alone', () => {
    const blocked = epic('Stalled work');
    const child = ticket(blocked);
    forceStatus(d, child, 'progress');
    expect(headline(blocked).state).toBe('alone');
    const quiet = epic('Silent agent');
    const quietChild = ticket(quiet);
    forceStatus(d, quiet, 'progress');
    d.write(d.agent('codex', { label: 'fixture-silent' }), (w, s) =>
      s.runs.claim(w, { id: quietChild, agent_label: 'fixture-silent' }),
    );
    const old = new Date(d.clock.now().getTime() - 60 * 60_000).toISOString();
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE item_id IN (?, ?)')
      .run(old, old, quiet, quietChild);
    expect(headline(quiet).state).toBe('quiet');
    expect(headline(quiet).action).toMatchObject({
      label: 'Hand over',
      href: `/items/${quiet}?tab=activity`,
    });
  });

  it('counts grouped owner steps and gives a due step a button', () => {
    const id = epic('Owner steps');
    const first = ticket(id);
    const second = ticket(id);
    const rows = [first, second].map((item_id): EpicRollupRow => ({
      kind: 'owner_step',
      item_id,
      item_title: 'A task',
      text: 'Choose the route.',
      action_label: 'View ticket',
      action_href: `/items/${item_id}`,
      when: 'now',
    }));
    const rollup: EpicRollup = {
      rows,
      counts: {
        question: 0,
        packet: 0,
        owner_step: 2,
        known_gap: 0,
        problem: 0,
        outside_blocker: 0,
        partial_exit: 0,
      },
    };
    const result = epicHeadlines(d.read(), [id], {
      config: d.server.runtime.config,
      existing: new Map([[id, { rollup }]]),
    }).get(id)!;
    expect(result.owner_rows).toHaveLength(1);
    expect(result.owner_rows[0]?.tickets).toBe(2);
    expect(result.verdict).toBe('needs_you');
    expect(result.text).toBe('1 thing needs you.');
    expect(result.action?.href).toBe(result.owner_rows[0]?.action.href);
  });

  it('explains the first owner row only when it holds up work', () => {
    const id = epic('Urgent owner choice');
    const first = ticket(id);
    const second = ticket(id);
    const dependent = ticket(epic('Dependent work'));
    const rows = [first, second].map((item_id, index): EpicRollupRow => ({
      kind: 'owner_step',
      item_id,
      item_title: 'A task',
      text: `Choose route ${index}.`,
      action_label: 'View ticket',
      action_href: `/items/${item_id}`,
      when: 'now',
    }));
    const rollup: EpicRollup = {
      rows,
      counts: {
        question: 0,
        packet: 0,
        owner_step: 2,
        known_gap: 0,
        problem: 0,
        outside_blocker: 0,
        partial_exit: 0,
      },
    };
    const read = () =>
      epicHeadlines(d.read(), [id], {
        config: d.server.runtime.config,
        existing: new Map([[id, { rollup }]]),
      }).get(id)!;
    expect(read().detail).toBe('');
    link(first, dependent, 'owner_urgency');
    expect(read().detail).toBe('The first one holds up the most work.');
  });

  it('sends action destinations for an idea and a paused project', () => {
    const id = epic('Planning idea');
    forceStatus(d, id, 'inbox');
    expect(headline(id).action).toMatchObject({ label: 'Start planning', href: `/items/${id}` });
  });

  it.each([
    ['Alpha', 2],
    ['Beta', 5],
  ] as const)('counts %s tickets without prototype values', (name, count) => {
    const id = epic(name);
    for (let i = 0; i < count; i++) ticket(id);
    const result = headline(id);
    expect(result.state).toBe('ready');
    expect(result.detail).toContain(`${count} tickets are planned`);
    expect(`${result.text} ${result.detail}`).not.toMatch(
      /GF-538|GF-539|Dec 11|Dec 3|18 epics|4 hours|7 tickets/,
    );
  });

  it.each([
    ['North', 2],
    ['South', 4],
  ] as const)('shows %s as finished without a production date', (name, count) => {
    const id = epic(name);
    for (let i = 0; i < count; i++) forceStatus(d, ticket(id), 'done');
    forceStatus(d, id, 'done');
    const result = headline(id);
    expect(result.state).toBe('done');
    expect(result.text).not.toContain('Dec 11');
    expect(result.text).toBe('Done.');
    expect(result.detail).toBe(`All ${count} tickets finished.`);
  });

  it('does not call unfinished work built when an upstream epic needs an answer', () => {
    const upstream = epic('Upstream');
    const waiter = epic('Waiter');
    ticket(upstream);
    ticket(waiter);
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        `INSERT INTO links (id,from_id,to_id,type,created_by,created_at,updated_at)
      VALUES ('lnk_values',?,?,'blocks','fixture',?,?)`,
      )
      .run(upstream, waiter, now, now);
    d.sql
      .prepare(
        'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      )
      .run('q_values', upstream, 'Which plan works?', 'fixture', now, now);
    const result = headline(waiter);
    expect(result.verdict).toBe('needs_you');
    expect(result.text).toContain(`${upstream} needs you first`);
    expect(result.detail).not.toMatch(/built|production/);
  });

  it('keeps inbox with loose tickets as an idea and marks a pinned Ready epic', () => {
    const idea = epic('Loose work');
    ticket(idea);
    forceStatus(d, idea, 'inbox');
    expect(headline(idea).state).toBe('idea');

    const pinned = epic('Pinned work');
    ticket(pinned);
    d.sql.prepare("UPDATE items SET status_pin = 'ready' WHERE id = ?").run(pinned);
    expect(headline(pinned).state).toBe('hand');
  });

  it('shows finished work without an Update action', () => {
    const now = d.clock.now().toISOString();
    d.sql
      .prepare(
        'INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES (?,?,?,?,?)',
      )
      .run('AC', 'eps5000/docket', 'warn', now, now);
    const id = epic('Release check');
    const child = ticket(id);
    d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
      s.runs.claim(w, { id: child, agent_label: 'fixture-builder' }),
    );
    forceStatus(d, child, 'done');
    forceStatus(d, id, 'done');
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(id);
    const result = headline(id);
    expect(result.state).toBe('done');
    expect(result.text).toBe('Done.');
    expect(result.action).toBeUndefined();
  });

  it('shows a quiet holder from its actual last signal', () => {
    const id = epic('Quiet work');
    const child = ticket(id);
    forceStatus(d, id, 'progress');
    const run = d.write(d.agent('codex', { label: 'fixture-builder' }), (w, s) =>
      s.runs.claim(w, { id: child, agent_label: 'fixture-builder' }),
    ).run_id;
    d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(id);
    const old = new Date(d.clock.now().getTime() - 2 * 60 * 60_000).toISOString();
    const future = new Date(d.clock.now().getTime() + 60 * 60_000).toISOString();
    d.sql
      .prepare('UPDATE runs SET last_signal_at = ?, lease_expires_at = ? WHERE id = ?')
      .run(old, future, run);
    const result = headline(id);
    expect(result.state).toBe('quiet');
    expect(result.text).toContain('2 hours ago');
  });

  it('gives a reason from a linked ticket in another epic', () => {
    const upstream = epic('Data model');
    const downstream = epic('Reader');
    const sourceTicket = ticket(upstream);
    const waitingTicket = ticket(downstream);
    link(sourceTicket, waitingTicket, 'ticket_values');
    const detail = d.services.views.itemDetail(d.read(), { id: downstream });
    expect(detail.epic_waits?.find((wait) => wait.epic === upstream)?.reason).toBe(
      headline(upstream).text,
    );
    expect(detail.epic_waits?.every((wait) => !!wait.reason)).toBe(true);
  });
});

// This table exercises the reader's record paths, never classifyEpic's signal input.
// The three exceptions are deliberate: a new rule group member without a record case fails.
const recordExceptions = {
  failed:
    'A failed detached production update is reported separately and cannot reopen the finished epic.',
  pick: 'Only the epic page can decide it because only the successor check sees live sessions.',
  probs: 'The server keeps the sentence building and shows problems in header counts.',
  later: 'The server keeps the sentence building and shows later steps in header counts.',
} as const;

function holdEpic(id: string, suffix: string): string {
  return d.write(d.agent('codex', { label: `fixture-${suffix}` }), (w, s) =>
    s.runs.claim(w, { id, agent_label: `fixture-${suffix}` }),
  ).run_id;
}

function askEpic(id: string, suffix: string, text = 'Which route?', form?: object): string {
  const now = d.clock.now().toISOString();
  const question = `q_table_${suffix}`;
  d.sql
    .prepare(
      'INSERT INTO questions (id,item_id,text,asked_by,form,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run(question, id, text, 'fixture', form ? JSON.stringify(form) : null, now, now);
  return question;
}

function recordScenario(state: (typeof RULE_GROUPS)[number][number]): string {
  const id = epic(`Record case ${state}`);
  const now = d.clock.now().toISOString();
  switch (state) {
    case 'done':
    case 'canceled':
      forceStatus(d, id, state);
      return id;
    case 'projpause':
      d.sql
        .prepare(
          "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES ('dec_table_pause','AC','project','Pause','Wait','owner','owner','active',1,?,?)",
        )
        .run(now, now);
      return id;
    case 'many':
      packet(ticket(id), 'table_many');
      askEpic(id, 'many');
      return id;
    case 'approve':
      askEpic(id, 'approve', 'Approve this plan?', { form: { kind: 'approve_planning_set' } });
      return id;
    case 'planq':
      askEpic(id, 'planq');
      return id;
    case 'gaps': {
      const child = ticket(id);
      forceStatus(d, child, 'planning');
      d.sql
        .prepare('UPDATE items SET known_gaps = ? WHERE id = ?')
        .run(
          JSON.stringify({ gaps: [{ gap: 'Choose a source', settled: null }], approved: null }),
          child,
        );
      return id;
    }
    case 'tq':
      askEpic(ticket(id), 'tq');
      return id;
    case 'review':
      packet(id, 'table_review');
      return id;
    case 'stale':
      packet(id, 'table_stale');
      d.sql
        .prepare('UPDATE packets SET criteria_changed_at = ? WHERE id = ?')
        .run(now, 'pkt_table_stale');
      return id;
    case 'accepted':
      {
        const child = ticket(id);
        forceStatus(d, child, 'done');
        d.sql
          .prepare('UPDATE items SET closed_at=? WHERE id=?')
          .run('2026-11-05T11:00:00.000Z', child);
      }
      forceStatus(d, id, 'progress');
      approvedReview(id, 'table_accepted');
      return id;
    case 'goahead':
      forceStatus(d, ticket(id), 'done');
      releaseQuestion(id, 'table_goahead');
      return id;
    case 'gf215': {
      const upstream = epic('Record blocker with question');
      askEpic(upstream, 'gf215');
      link(upstream, id, 'table_gf215');
      return id;
    }
    case 'golive': {
      forceStatus(d, ticket(id), 'done');
      holdEpic(id, state);
      forceStatus(d, id, 'progress');
      const question = releaseQuestion(id, `table_${state}`);
      d.sql
        .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
        .run(
          'Release now',
          JSON.stringify({ option: 'Release now', recommended: true, note: null }),
          now,
          question,
        );
      return id;
    }
    case 'cancelled': {
      const upstream = epic('Record canceled blocker');
      forceStatus(d, upstream, 'canceled');
      link(upstream, id, 'table_cancelled');
      return id;
    }
    case 'loop': {
      const upstream = epic('Record loop blocker');
      link(upstream, id, 'table_loop_one');
      link(id, upstream, 'table_loop_two');
      return id;
    }
    case 'nobody': {
      const upstream = epic('Record abandoned blocker');
      forceStatus(d, ticket(upstream), 'progress');
      forceStatus(d, upstream, 'progress');
      link(upstream, id, 'table_nobody');
      return id;
    }
    case 'quiet': {
      const child = ticket(id);
      forceStatus(d, id, 'progress');
      const run = d.write(d.agent('codex', { label: 'fixture-quiet' }), (w, s) =>
        s.runs.claim(w, { id: child, agent_label: 'fixture-quiet' }),
      ).run_id;
      const old = new Date(d.clock.now().getTime() - 2 * 60 * 60_000).toISOString();
      d.sql
        .prepare(
          "UPDATE runs SET state = 'interrupted', last_signal_at = ?, lease_expires_at = ? WHERE id = ?",
        )
        .run(old, old, run);
      d.sql.prepare("UPDATE runs SET state = 'finished' WHERE item_id = ?").run(id);
      return id;
    }
    case 'lastcheck':
      forceStatus(d, ticket(id), 'done');
      forceStatus(d, id, 'progress');
      d.sql.prepare('UPDATE items SET owner_steps = ? WHERE id = ?').run(
        JSON.stringify([
          {
            kind: 'release_review',
            target: 'production',
            text: 'Release it.',
            source: 'declared',
          },
        ]),
        id,
      );
      return id;
    case 'alone':
      forceStatus(d, ticket(id), 'progress');
      forceStatus(d, id, 'progress');
      return id;
    case 'gf215b': {
      const first = epic('First approved release');
      const second = epic('Second approved release');
      for (const upstream of [first, second]) {
        forceStatus(d, ticket(upstream), 'done');
        forceStatus(d, upstream, 'progress');
        holdEpic(upstream, upstream);
        link(upstream, id, `table_${upstream}`);
      }
      releaseQuestion(second, 'table_second');
      d.sql.prepare("DELETE FROM questions WHERE id = 'q_table_second'").run();
      const question = releaseQuestion(first, 'table_both', second);
      d.sql
        .prepare('UPDATE questions SET answer = ?, answer_choice = ?, answered_at = ? WHERE id = ?')
        .run(
          'Release now',
          JSON.stringify({ option: 'Release now', recommended: true, note: null }),
          now,
          question,
        );
      return id;
    }
    case 'waits': {
      const upstream = epic('Record ordinary blocker');
      ticket(upstream);
      link(upstream, id, 'table_waits');
      return id;
    }
    case 'asked':
      forceStatus(d, id, 'planning');
      d.sql.prepare('UPDATE items SET type_info = ? WHERE id = ?').run(
        JSON.stringify({
          planning_request: { by: 'owner', at: now, picked_up_by: null, picked_up_at: null },
        }),
        id,
      );
      return id;
    case 'paused': {
      const run = holdEpic(id, 'parked');
      d.sql
        .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
        .run(JSON.stringify({ items: ['AC-9999'] }), run);
      return id;
    }
    case 'planning':
      forceStatus(d, id, 'planning');
      holdEpic(id, 'planning');
      return id;
    case 'tickets':
      forceStatus(d, id, 'planning');
      holdEpic(id, 'tickets');
      approvePlanningSet(id, 'table_tickets');
      return id;
    case 'fixing': {
      forceStatus(d, ticket(id), 'done');
      holdEpic(id, 'fixing');
      forceStatus(d, id, 'progress');
      approvedReview(id, 'table_fixing');
      const bug = ticket(id);
      d.sql.prepare("UPDATE items SET type = 'Bug', status = 'planning' WHERE id = ?").run(bug);
      d.sql
        .prepare(
          "INSERT INTO hr_items (id,item_id,position,text,state,added_by,created_at,updated_at) VALUES ('hr_table_fixing_changes',?,1,'Fix it','ready','owner',?,?)",
        )
        .run(id, now, now);
      d.sql
        .prepare(
          "INSERT INTO review_decisions (id,packet_id,hr_item_id,kind,note,\"into\",result_ref,decided_at,created_at,updated_at) VALUES ('rd_table_fixing_changes','pkt_table_fixing','hr_table_fixing_changes','changes','Fix it','bug',?,?,?,?)",
        )
        .run(bug, now, now, now);
      return id;
    }
    case 'checks':
      forceStatus(d, ticket(id), 'done');
      holdEpic(id, 'checks');
      forceStatus(d, id, 'review');
      return id;
    case 'bugs': {
      forceStatus(d, ticket(id), 'done');
      const bug = ticket(id);
      d.sql.prepare("UPDATE items SET type = 'Bug', status = 'progress' WHERE id = ?").run(bug);
      holdEpic(id, 'bugs');
      forceStatus(d, id, 'progress');
      return id;
    }
    case 'unshaped':
      forceStatus(d, ticket(id), 'planning');
      holdEpic(id, 'unshaped');
      return id;
    case 'building':
      ticket(id);
      holdEpic(id, 'building');
      forceStatus(d, id, 'progress');
      return id;
    case 'ready':
      return id;
    case 'hand':
      d.sql.prepare("UPDATE items SET status_pin = 'ready' WHERE id = ?").run(id);
      return id;
    case 'idea':
      forceStatus(d, id, 'inbox');
      return id;
    default:
      throw new Error(`No record case for ${state}`);
  }
}

describe('DKT-583 record reachability of every headline rule', () => {
  it('keeps only the three documented non-record states', () => {
    expect(Object.keys(recordExceptions).sort()).toEqual(['failed', 'later', 'pick', 'probs']);
  });

  it.each(RULE_GROUPS.flat())('%s comes from records or has a fixed exception', (state) => {
    const reason = recordExceptions[state as keyof typeof recordExceptions];
    if (reason) {
      expect(reason.length).toBeGreaterThan(30);
      const id = epic(`Exception ${state}`);
      expect(headline(id).state).not.toBe(state);
      return;
    }
    const id = recordScenario(state);
    const actual = headline(id).state;
    expect(actual).not.toBe('pick');
    expect(actual).not.toBe('probs');
    expect(actual).not.toBe('later');
    expect(actual).toBe(state);
  });
});

describe('DKT-671 review regressions', () => {
  it.each(['Cypress', 'Sycamore'] as const)(
    '%s keeps both No epic Map lines with and without a mixed link',
    (name) => {
      const first = epic(`${name} first`);
      const second = epic(`${name} second`);
      const firstTicket = ticket(first);
      const secondTicket = ticket(second);
      const looseBlocker = looseTicket(`${name} loose blocker`);
      const looseWaiter = looseTicket(`${name} loose waiter`);
      link(looseBlocker, firstTicket, `${name}_map_in`);
      link(secondTicket, looseWaiter, `${name}_map_out`);
      const baseline = epicWork('all').epic_links!;
      expect(baseline).toHaveLength(2);
      expect(baseline.map((edge) => [edge.from, edge.to])).toEqual(
        [
          [`no-epic:AC`, first],
          [second, `no-epic:AC`],
        ].sort((a, b) => a[0]!.localeCompare(b[0]!) || a[1]!.localeCompare(b[1]!)),
      );
      link(firstTicket, second, `${name}_extra_mixed`);
      expect(epicWork('all').epic_links).toEqual(baseline);
      expect(epicWork('AC').epic_links).toEqual(baseline);
    },
  );

  it.each(['Alder', 'Redwood'] as const)(
    '%s never counts a loose dependent as an epic in any reader',
    (name) => {
      const source = epic(`${name} source`);
      ticket(source);
      const loose = looseTicket(`${name} loose dependent`);
      link(source, loose, `${name}_dependent`);
      forceStatus(d, source, 'progress');
      const page = headline(source);
      expect(page.text).toBe('No agent is working on this.');
      expect(page.counts.waiting_epics).toBe(0);
      expect(page.entries?.waiting_epics).toEqual([]);
      for (const result of [epicWork('all'), epicWork('AC'), epicWork('AC', source)]) {
        expect(result.epics.find((row) => row.id === source)?.headline?.text).toBe(page.text);
      }
      const roadmap = d.services.views.roadmap(d.read(), {
        project: 'AC',
        limit: 20,
        candidate_limit: 20,
      });
      expect(roadmap.ranked.rows.find((row) => row.id === source)?.headline?.text).toBe(page.text);
    },
  );

  it.each(['Hemlock', 'Magnolia'] as const)(
    '%s counts one dependent epic once across three kinds of links',
    (name) => {
      const source = epic(`${name} source`);
      const dependent = epic(`${name} dependent`);
      const sourceTicket = ticket(source);
      const dependentTicket = ticket(dependent);
      link(sourceTicket, dependent, `${name}_mixed`);
      link(sourceTicket, dependentTicket, `${name}_derived`);
      link(source, dependent, `${name}_direct`);
      forceStatus(d, source, 'progress');
      const page = headline(source);
      expect(page.text).toBe('No agent is working on this, and 1 epic waits for it.');
      expect(page.counts.waiting_epics).toBe(1);
      expect(page.entries?.waiting_epics).toEqual([
        { target: dependent, title: `${name} dependent` },
      ]);
      expect(epicWork('all').epics.find((row) => row.id === source)?.headline?.text).toBe(
        page.text,
      );
    },
  );

  it.each(['Poplar', 'Dogwood'] as const)(
    '%s names the owner question, cancellation, idle and active loose blocker',
    (name) => {
      const dependent = epic(`${name} dependent`);
      ticket(dependent);
      forceStatus(d, dependent, 'progress');
      const loose = looseTicket(`${name} loose blocker`);
      link(loose, dependent, `${name}_loose`);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run(`q_${name}_loose`, loose, 'Choose the route?', 'fixture', now, now);
      expect(headline(dependent)).toMatchObject({
        state: 'gf215',
        text: `Can't start: ${loose} needs you first.`,
        action: { href: `/items/${loose}` },
      });
      for (const result of [epicWork('all'), epicWork('AC'), epicWork('AC', dependent)]) {
        expect(result.epics.find((row) => row.id === dependent)?.headline?.text).toBe(
          `Can't start: ${loose} needs you first.`,
        );
      }
      d.sql.prepare('DELETE FROM questions WHERE id = ?').run(`q_${name}_loose`);
      packet(loose, `${name}_loose_review`);
      expect(headline(dependent)).toMatchObject({
        state: 'gf215',
        text: `Can't start: ${loose} needs you first.`,
        action: { href: `/items/${loose}` },
      });
      d.sql
        .prepare("UPDATE packets SET state = 'decided' WHERE id = ?")
        .run(`pkt_${name}_loose_review`);
      forceStatus(d, loose, 'canceled');
      expect(headline(dependent)).toMatchObject({
        state: 'cancelled',
        text: `Can't start: it waits for ${loose}, which was canceled.`,
      });
      for (const result of [epicWork('all'), epicWork('AC'), epicWork('AC', dependent)]) {
        expect(result.epics.find((row) => row.id === dependent)?.headline?.text).toBe(
          `Can't start: it waits for ${loose}, which was canceled.`,
        );
      }
      forceStatus(d, loose, 'progress');
      expect(headline(dependent)).toMatchObject({
        state: 'nobody',
        text: `Can't start: it needs ${loose}, and no agent is working on that.`,
      });
      d.write(d.agent('codex', { label: `fixture-${name}` }), (w, s) =>
        s.runs.claim(w, { id: loose, agent_label: `fixture-${name}` }),
      );
      expect(headline(dependent)).toMatchObject({ state: 'waits', text: `Starts after ${loose}.` });
    },
  );
});

describe('DKT-672 parked epic waits', () => {
  const parkOn = (id: string, targets: string[], suffix: string) => {
    const run = holdEpic(id, suffix);
    d.sql
      .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
      .run(JSON.stringify({ items: targets }), run);
    forceStatus(d, id, 'progress');
    return run;
  };
  const holdTicket = (id: string, suffix: string) => {
    const now = d.clock.now().toISOString();
    const run = `run_${suffix}`;
    d.sql
      .prepare(
        `INSERT INTO runs (id,item_id,client,label,is_lead,state,last_signal_at,last_signal_kind,
        lease_expires_at,created_at,updated_at) VALUES (?,?,'codex',?,1,'open',?,'report',?,?,?)`,
      )
      .run(
        run,
        id,
        `fixture-${suffix}`,
        now,
        new Date(Date.parse(now) + 60 * 60_000).toISOString(),
        now,
        now,
      );
    return run;
  };
  const workText = (scope: string, id: string, one?: string) =>
    epicWork(scope, one).epics.find((row) => row.id === id)?.headline?.text;

  it.each([
    ['Aspen', 'never'],
    ['Banyan', 'never'],
    ['Cedar', 'partial'],
    ['Douglas', 'partial'],
  ] as const)('%s names an unheld ticket after %s claim history', (name, history) => {
    const parent = epic(`${name} paused build`);
    const target = ticket(parent);
    if (history === 'partial') {
      const run = holdTicket(target, `${name}_partial`);
      d.sql.prepare("UPDATE runs SET state = 'finished', exit_report = ? WHERE id = ?").run(
        JSON.stringify({
          outcome: 'partial',
          left: [{ text: 'Ticket unfinished', why: 'Agent stopped', needs: 'New agent' }],
        }),
        run,
      );
      forceStatus(d, target, 'progress');
    }
    parkOn(parent, [target], `${name}_parent`);
    const page = headline(parent);
    expect(page).toMatchObject({
      state: 'alone',
      verdict: 'stuck',
      text: `Building has stopped: no agent is working on ${target}.`,
    });
    for (const text of [
      workText('all', parent),
      workText('AC', parent),
      workText('AC', parent, parent),
    ])
      expect(text).toBe(page.text);
    const roadmap = d.services.views.roadmap(d.read(), {
      project: 'AC',
      limit: 20,
      candidate_limit: 20,
    });
    expect(roadmap.ranked.rows.find((row) => row.id === parent)?.headline?.text).toBe(page.text);
  });

  it.each(['Elm', 'Fir'] as const)(
    '%s waits for a held ticket outside its epic and project',
    (name) => {
      addProject(d, 'BX');
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} outside`, 'BX');
      const target = ticket(outside);
      holdTicket(target, `${name}_outside`);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        verdict: 'waiting',
        text: `Building is paused until ${target} is done.`,
        detail: 'The same agent carries on after that.',
      });
      for (const text of [
        workText('all', parent),
        workText('AC', parent),
        workText('AC', parent, parent),
      ])
        expect(text).toBe(headline(parent).text);
      const roadmap = d.services.views.roadmap(d.read(), {
        project: 'AC',
        limit: 20,
        candidate_limit: 20,
      });
      expect(roadmap.ranked.rows.find((row) => row.id === parent)?.headline?.text).toBe(
        headline(parent).text,
      );
    },
  );

  it.each(['Ginkgo', 'Hickory'] as const)('%s says checked for a held Review ticket', (name) => {
    const parent = epic(`${name} waiting`);
    ticket(parent);
    const outside = epic(`${name} review holder`);
    const target = ticket(outside);
    holdTicket(target, `${name}_review`);
    forceStatus(d, target, 'review');
    parkOn(parent, [target], `${name}_parent`);
    expect(headline(parent)).toMatchObject({
      state: 'paused',
      text: `Building is paused until ${target} is checked.`,
    });
  });

  it.each(['Irving', 'Jade'] as const)('%s follows a held loose ticket', (name) => {
    const parent = epic(`${name} waiting`);
    ticket(parent);
    const target = looseTicket(`${name} loose`);
    holdTicket(target, `${name}_loose`);
    parkOn(parent, [target], `${name}_parent`);
    expect(headline(parent)).toMatchObject({
      state: 'paused',
      text: `Building is paused until ${target} is done.`,
    });
  });

  it.each(['Keystone', 'Linden'] as const)(
    '%s counts a live parked run on the waited ticket as its holder',
    (name) => {
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} parked holder`);
      const target = ticket(outside);
      const holder = holdTicket(target, `${name}_holder`);
      d.sql
        .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
        .run(JSON.stringify({ items: ['AC-9999'] }), holder);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        text: `Building is paused until ${target} is done.`,
      });
    },
  );

  it.each(['Myrtle', 'Nettle'] as const)(
    '%s does not count an expired ticket lease as a holder',
    (name) => {
      const parent = epic(`${name} waiting`);
      const target = ticket(parent);
      const holder = holdTicket(target, `${name}_expired`);
      d.sql
        .prepare('UPDATE runs SET lease_expires_at = ? WHERE id = ?')
        .run('2000-01-01T00:00:00.000Z', holder);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        text: `Building has stopped: no agent is working on ${target}.`,
      });
    },
  );

  it.each(['Ilex', 'Juniper'] as const)(
    '%s stops pausing when all waited tickets finish',
    (name) => {
      const parent = epic(`${name} waiting`);
      const target = ticket(parent);
      parkOn(parent, [target], `${name}_parent`);
      forceStatus(d, target, 'done');
      expect(headline(parent).state).not.toBe('paused');
      expect(headline(parent).text).not.toContain('Building is paused');
    },
  );

  it.each(['Koa', 'Larch'] as const)('%s does not call a blocked ticket abandoned', (name) => {
    const parent = epic(`${name} waiting`);
    const target = ticket(parent);
    const blocker = ticket(parent);
    link(blocker, target, `${name}_target_block`);
    parkOn(parent, [target], `${name}_parent`);
    expect(headline(parent)).toMatchObject({ state: 'paused', verdict: 'waiting' });
  });

  it.each(['Maple', 'Nolan'] as const)(
    '%s judges every waited ticket and counts idle tickets',
    (name) => {
      const parent = epic(`${name} waiting`);
      const outside = epic(`${name} held work`);
      const held = ticket(outside);
      const idle = ticket(parent);
      const anotherIdle = ticket(parent);
      holdTicket(held, `${name}_held`);
      parkOn(parent, [held, anotherIdle, idle], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        verdict: 'stuck',
        text: `Building has stopped: no agent is working on ${idle} and 1 more.`,
      });
    },
  );

  it.each(['Oak', 'Pine'] as const)(
    '%s keeps Building while a worker builds the producer waited-for ticket',
    (name) => {
      const parent = epic(`${name} active work`);
      const target = ticket(parent);
      ticket(parent);
      holdTicket(target, `${name}_building`);
      forceStatus(d, target, 'progress');
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'building',
        text: 'Being built: 1 ticket in progress.',
      });
    },
  );

  it.each(['Quartz', 'Redwood'] as const)(
    '%s keeps Building when one ticket is active and another waits its turn',
    (name) => {
      const parent = epic(`${name} active work`);
      const activeTicket = ticket(parent);
      const nextTicket = ticket(parent);
      holdTicket(activeTicket, `${name}_building`);
      forceStatus(d, activeTicket, 'progress');
      parkOn(parent, [activeTicket, nextTicket], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'building',
        text: 'Being built: 1 ticket in progress.',
      });
    },
  );

  it.each(['Sequoia', 'Teak'] as const)(
    '%s follows a parked ticket worker to its unheld waited-for ticket',
    (name) => {
      const parent = epic(`${name} parked workers`);
      const target = ticket(parent);
      const outside = epic(`${name} outside wait`);
      const finalWait = ticket(outside);
      const worker = holdTicket(target, `${name}_worker`);
      d.sql
        .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
        .run(JSON.stringify({ items: [finalWait] }), worker);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        text: `Building has stopped: no agent is working on ${finalWait}.`,
      });
    },
  );

  it.each(['Umber', 'Vine'] as const)(
    '%s keeps the existing headline when a ticket worker parks on the coordinator',
    (name) => {
      const parent = epic(`${name} coordinator wait`);
      const target = ticket(parent);
      forceStatus(d, target, 'progress');
      const worker = holdTicket(target, `${name}_worker`);
      d.sql
        .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
        .run(JSON.stringify({ orchestrator: true }), worker);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'building',
        text: 'Being built: 1 ticket in progress.',
      });
    },
  );

  it.each(['Willow', 'Yew'] as const)(
    '%s counts a waited-for epic as held by a live child run',
    (name) => {
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} outside epic`);
      const workerTicket = ticket(outside);
      holdTicket(workerTicket, `${name}_worker`);
      forceStatus(d, outside, 'progress');
      parkOn(parent, [outside], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        text: `Building is paused until ${outside} is done.`,
      });
    },
  );

  it.each(['Alder', 'Birch'] as const)(
    '%s waits for an outside ticket review and becomes Stuck after its decision',
    (name) => {
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} review epic`);
      const target = ticket(outside);
      forceStatus(d, target, 'review');
      packet(target, `${name}_wait_review`);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        text: `Building is paused until ${target} is checked.`,
      });
      expect(workText('all', parent)).toBe(headline(parent).text);
      d.sql.prepare('UPDATE packets SET state = ? WHERE item_id = ?').run('decided', target);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        text: `Building has stopped: no agent is working on ${target}.`,
      });
    },
  );

  it.each(['Cypress', 'Dogwood'] as const)(
    '%s waits for an outside ticket question and becomes Stuck after the answer',
    (name) => {
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} question epic`);
      const target = ticket(outside);
      const now = d.clock.now().toISOString();
      const question = `q_${name}_wait_question`;
      d.sql
        .prepare(
          'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run(question, target, 'Choose the route?', 'fixture', now, now);
      parkOn(parent, [target], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        text: `Building is paused until ${target} is done.`,
      });
      expect(workText('all', parent)).toBe(headline(parent).text);
      d.sql
        .prepare('UPDATE questions SET answer = ?, answered_at = ? WHERE id = ?')
        .run('A', now, question);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        text: `Building has stopped: no agent is working on ${target}.`,
      });
    },
  );

  it.each(['Elmwood', 'Firwood'] as const)(
    '%s waits for an outside epic owner action and becomes Stuck after it settles',
    (name) => {
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} owner epic`);
      const now = d.clock.now().toISOString();
      const question = `q_${name}_epic_wait`;
      d.sql
        .prepare(
          'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run(question, outside, 'Choose the route?', 'fixture', now, now);
      parkOn(parent, [outside], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        text: `Building is paused until ${outside} is done.`,
      });
      d.sql
        .prepare('UPDATE questions SET answer = ?, answered_at = ? WHERE id = ?')
        .run('A', now, question);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        text: `Building has stopped: no agent is working on ${outside}.`,
      });
    },
  );

  it.each(['Grove', 'Hawthorn'] as const)(
    '%s waits for an outside epic review and becomes Stuck after its decision',
    (name) => {
      const parent = epic(`${name} waiting`);
      ticket(parent);
      const outside = epic(`${name} review epic`);
      forceStatus(d, outside, 'review');
      packet(outside, `${name}_epic_wait_review`);
      parkOn(parent, [outside], `${name}_parent`);
      expect(headline(parent)).toMatchObject({
        state: 'paused',
        text: `Building is paused until ${outside} is checked.`,
      });
      d.sql.prepare('UPDATE packets SET state = ? WHERE item_id = ?').run('decided', outside);
      expect(headline(parent)).toMatchObject({
        state: 'alone',
        text: `Building has stopped: no agent is working on ${outside}.`,
      });
    },
  );

  it.each(['Olive', 'Pecan'] as const)(
    '%s keeps a coordinator-only park outside this ticket rule',
    (name) => {
      const parent = epic(`${name} coordinator park`);
      ticket(parent);
      const run = holdEpic(parent, `${name}_coordinator`);
      d.sql
        .prepare("UPDATE runs SET state = 'parked', waiting_on = ? WHERE id = ?")
        .run(JSON.stringify({ orchestrator: true }), run);
      expect(headline(parent).state).not.toBe('alone');
      expect(headline(parent).text).not.toContain('Building has stopped');
    },
  );

  it.each(['Quince', 'Rowan'] as const)(
    '%s leaves an upstream epic wait ahead of the idle-ticket rule',
    (name) => {
      const parent = epic(`${name} waiting`);
      const target = ticket(parent);
      parkOn(parent, [target], `${name}_parent`);
      const upstream = epic(`${name} upstream`);
      ticket(upstream);
      link(upstream, parent, `${name}_upstream`);
      expect(headline(parent).state).not.toBe('alone');
      expect(headline(parent).text).not.toContain('Building has stopped');
    },
  );

  it.each(['Spruce', 'Tamarack'] as const)(
    '%s leaves its owner question ahead of the idle-ticket rule',
    (name) => {
      const parent = epic(`${name} waiting`);
      const target = ticket(parent);
      parkOn(parent, [target], `${name}_parent`);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          'INSERT INTO questions (id,item_id,text,asked_by,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run(`q_${name}_owner`, parent, 'Choose the route?', 'fixture', now, now);
      expect(headline(parent).verdict).toBe('needs_you');
      expect(headline(parent).text).not.toContain('Building has stopped');
    },
  );

  it.each(['Umbrella', 'Violet'] as const)(
    '%s leaves a project pause ahead of the idle-ticket rule',
    (name) => {
      const parent = epic(`${name} waiting`);
      const target = ticket(parent);
      parkOn(parent, [target], `${name}_parent`);
      const now = d.clock.now().toISOString();
      d.sql
        .prepare(
          "INSERT INTO decision_records (id,project_key,scope_kind,title,decision_md,authority,author,status,pauses_project,created_at,updated_at) VALUES (?, 'AC','project','Pause','Wait','owner','owner','active',1,?,?)",
        )
        .run(`dec_${name}_pause`, now, now);
      expect(headline(parent).state).toBe('projpause');
    },
  );
});
