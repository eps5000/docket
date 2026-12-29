import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKFLOW_FACT_NAMES as FACT_NAMES } from '@docket/shared';
import { computeFacts, factEvidence, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

const create = async (type: 'Epic' | 'Implementation') =>
  (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title: `DKT-247 facts ${type}`,
        status: 'planning',
        outcome_md: 'Deliver one bounded result.',
        acceptance: ['The result is demonstrated.'],
        ...(type === 'Epic' ? {} : { shared: 'none' }),
      }),
    ).structured.item as { id: string }
  ).id;

const sql = () => h.server.runtime.db.sqlite;
const now = () => h.server.runtime.clock().toISOString();
const facts = (id: string) => computeFacts(h.server.runtime.db, id, now());
const freshGithub = () => {
  sql()
    .prepare(
      "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('github_connection', ?, ?, ?)",
    )
    .run(JSON.stringify({ enabled: true }), now(), now());
  sql()
    .prepare(
      "INSERT INTO project_git (project_key, github_repo, branch_rule, created_at, updated_at) VALUES ('RCP', 'eps5000/docket', 'warn', ?, ?)",
    )
    .run(now(), now());
  sql()
    .prepare(
      "INSERT INTO sync_sources (name, interval_ms, last_report_at, last_success_at, records_total, detail, created_at, updated_at) VALUES ('github', 60000, ?, ?, 1, ?, ?, ?)",
    )
    .run(
      now(),
      now(),
      JSON.stringify({ repos: { 'eps5000/docket': { last_sync_at: now() } } }),
      now(),
      now(),
    );
};
const legacyEpic = (id: string) =>
  sql().prepare('INSERT INTO planning_approval_legacy_epics (epic_id) VALUES (?)').run(id);
const flips = (before: ReturnType<typeof facts>, after: ReturnType<typeof facts>) =>
  FACT_NAMES.filter((name) => before[name] !== after[name]);

async function buildTicket(epic: string): Promise<string> {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        epic,
        type: 'Implementation',
        title: 'Build ticket',
        status: 'planning',
        outcome_md: 'Deliver one bounded result.',
        acceptance: ['The result is demonstrated.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
}

function packet(item: string, state: 'open' | 'decided' = 'open') {
  sql()
    .prepare(
      "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES (?, ?, 1, 'fact', 'producer', ?, ?, ?)",
    )
    .run(`pkt_${item}`, item, state, now(), now());
}

function checkpoint(item: string, state: 'declared' | 'approved' = 'declared') {
  sql()
    .prepare(
      'INSERT INTO hr_items (id, item_id, position, text, state, added_by, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?)',
    )
    .run(`hr_${item}`, item, 'Check the result', state, 'owner', now(), now());
}

function decision(
  item: string,
  kind: 'approve' | 'changes',
  into: 'bug' | 'checklist' | null = null,
  resultRef: string | null = null,
) {
  sql()
    .prepare(
      'INSERT INTO review_decisions (id, packet_id, hr_item_id, kind, note, "into", result_ref, decided_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      `rd_${item}`,
      `pkt_${item}`,
      `hr_${item}`,
      kind,
      kind === 'changes' ? 'Fix this' : null,
      into,
      resultRef,
      now(),
      now(),
      now(),
    );
}

function recordEvent(item: string, type: string, at: string, data: string | null = null) {
  sql()
    .prepare(
      "INSERT INTO events (at, actor_kind, project_key, item_id, type, summary, data, mutation_id) VALUES (?, 'agent', 'RCP', ?, ?, 'Fixture event', ?, ?)",
    )
    .run(at, item, type, data, `mut_${item}_${type}_${at}`);
}

function planningDocument(epic: string, name: 'spec.md' | 'plan.md') {
  const stem = name.slice(0, -3);
  sql()
    .prepare(
      'INSERT INTO documents (id, project_key, item_id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(`doc_fact_${stem}`, 'RCP', epic, name, 'planning', now(), now());
  sql()
    .prepare(
      'INSERT INTO document_versions (id, document_id, version_no, mime, size, sha256, path, created_by, created_at, updated_at) VALUES (?, ?, 1, ?, 4, ?, ?, ?, ?, ?)',
    )
    .run(
      `dv_fact_${stem}`,
      `doc_fact_${stem}`,
      'text/markdown',
      'abcd',
      `RCP/doc_fact_${stem}/v1/${name}`,
      'planner',
      now(),
      now(),
    );
}

describe('DKT-247 workflow facts', () => {
  it('marks an epic as past Planning only from its stored phase', async () => {
    const epic = await create('Epic');
    expect(facts(epic).epic_past_planning).toBe(false);
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    expect(facts(epic).epic_past_planning).toBe(true);
  });

  it('returns a boolean for every contract fact on an epic, Build ticket, and standalone ticket', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const standalone = await create('Implementation');
    for (const id of [epic, ticket, standalone]) {
      const facts = computeFacts(h.server.runtime.db, id, now());
      expect(Object.keys(facts).sort()).toEqual([...FACT_NAMES].sort());
      expect(Object.values(facts).every((value) => typeof value === 'boolean')).toBe(true);
    }
  });

  it('does not invent approval facts from legacy planning steps', async () => {
    const epic = await create('Epic');
    legacyEpic(epic);
    expect(facts(epic).legacy_planning_cohort).toBe(true);
    expect(facts(epic).owner_outcomes_confirmed).toBe(false);
    expect(facts(epic).planning_set_submitted).toBe(false);
    expect(factEvidence(h.server.runtime.db, epic, 'owner_outcomes_confirmed')).toContain(
      'pending',
    );
  });

  it('flips ticket_inbox only when a standalone ticket is moved into Inbox', async () => {
    const ticket = await create('Implementation');
    const before = facts(ticket);
    sql().prepare("UPDATE items SET status = 'inbox' WHERE id = ?").run(ticket);
    const after = facts(ticket);
    expect(after.ticket_inbox).toBe(true);
    expect(flips(before, after)).toEqual(['ticket_inbox']);
  });

  it('flips standalone_ready only when a standalone ticket becomes Ready', async () => {
    const ticket = await create('Implementation');
    const before = facts(ticket);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    const after = facts(ticket);
    expect(after.standalone_ready).toBe(true);
    expect(flips(before, after)).toEqual(['standalone_ready']);
  });

  it('opens the Build phase when the epic becomes Ready and keeps it open in progress', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const before = facts(ticket);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    const after = facts(ticket);
    expect(after.epic_build_open).toBe(true);
    expect(flips(before, after)).toEqual(['epic_build_open']);
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    expect(facts(ticket).epic_build_open).toBe(true);
  });

  it('opens the Build phase in Review only while a review bug finding is open', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const finding = await buildTicket(epic);
    sql().prepare("UPDATE items SET status = 'review' WHERE id = ?").run(epic);
    expect(facts(ticket).epic_build_open).toBe(false);
    sql()
      .prepare("UPDATE items SET type = 'Bug', from_review = ? WHERE id = ?")
      .run(JSON.stringify({ item_id: epic }), finding);
    expect(facts(ticket).epic_build_open).toBe(true);
    expect(pageTicketFacts(h.server.runtime.db, [ticket]).get(ticket)?.facts.epic_build_open).toBe(
      true,
    );
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(finding);
    expect(facts(ticket).epic_build_open).toBe(false);
    expect(pageTicketFacts(h.server.runtime.db, [ticket]).get(ticket)?.facts.epic_build_open).toBe(
      false,
    );
  });

  it('flips item_canceled only when an otherwise idle epic is canceled', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql().prepare("UPDATE items SET status = 'canceled' WHERE id = ?").run(epic);
    const after = facts(epic);
    expect(after.item_canceled).toBe(true);
    expect(flips(before, after)).toEqual(['item_canceled']);
  });

  it('flips planning_requested from the existing epic request record', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql()
      .prepare('UPDATE items SET type_info = ? WHERE id = ?')
      .run(
        JSON.stringify({
          planning_request: {
            by: 'owner',
            at: now(),
            note: null,
            picked_up_by: null,
            picked_up_at: null,
            withdrawn_at: null,
          },
        }),
        epic,
      );
    const after = facts(epic);
    expect(after.planning_requested).toBe(true);
    expect(flips(before, after)).toEqual(['planning_requested']);
  });

  it('flips owner_question_open for one current question', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql()
      .prepare(
        'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run('q_fact_open', epic, 'Which result?', 'planner', now(), now());
    const after = facts(epic);
    expect(after.owner_question_open).toBe(true);
    expect(flips(before, after)).toEqual(['owner_question_open']);
  });

  it('flips owner_question_open for a standalone ticket question', async () => {
    const ticket = await create('Implementation');
    const before = facts(ticket);
    sql()
      .prepare(
        'INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run('q_fact_ticket', ticket, 'Which result?', 'implementer', now(), now());
    const after = facts(ticket);
    expect(after.owner_question_open).toBe(true);
    expect(flips(before, after)).toEqual(['owner_question_open']);
  });

  it('flips ticket_shaped when its missing outcome is supplied', async () => {
    const ticket = await create('Implementation');
    sql().prepare("UPDATE items SET outcome_md = '' WHERE id = ?").run(ticket);
    const before = facts(ticket);
    sql().prepare('UPDATE items SET outcome_md = ? WHERE id = ?').run('A result.', ticket);
    const after = facts(ticket);
    expect(after.ticket_shaped).toBe(true);
    expect(flips(before, after)).toEqual(['ticket_shaped']);
  });

  it('keeps lead_claimed after the epic lead run ends, and flips lead_active on a ticket claim', async () => {
    const epic = await create('Epic');
    const epicBefore = facts(epic);
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_fact_epic_claim', ?, 'codex', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(epic, now(), now(), now());
    const epicAfter = facts(epic);
    expect(epicAfter.lead_claimed).toBe(true);
    expect(flips(epicBefore, epicAfter)).toEqual(['lead_claimed']);

    const ticket = await create('Implementation');
    const ticketBefore = facts(ticket);
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'fact-implementer' }));
    const ticketAfter = facts(ticket);
    expect(ticketAfter.lead_active).toBe(true);
    expect(flips(ticketBefore, ticketAfter)).toEqual(['lead_active']);
  });

  it('flips run_parked when the existing lead parks', async () => {
    const ticket = await create('Implementation');
    const run = expectOk(
      await h.call('claim_lead', { id: ticket, agent_label: 'fact-implementer' }),
    ).structured.run_id as string;
    const before = facts(ticket);
    expectOk(
      await h.call('park_run', { run_id: run, reason: 'Waiting on review', waiting_on: {} }),
    );
    const after = facts(ticket);
    expect(after.run_parked).toBe(true);
    expect(flips(before, after)).toEqual(['run_parked']);
  });

  it('flips all_build_tickets_done when the final Build ticket closes', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const before = facts(epic);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    const after = facts(epic);
    expect(after.all_build_tickets_done).toBe(true);
    expect(flips(before, after)).toEqual(['all_build_tickets_done']);
  });

  it('flips open_bugs_none when an open Bug joins an otherwise open epic', async () => {
    const epic = await create('Epic');
    await buildTicket(epic);
    const before = facts(epic);
    expect(before.open_bugs_none).toBe(true);
    sql()
      .prepare(
        "INSERT INTO items (id, project_key, type, title, status, epic_id, created_at, updated_at) VALUES (?, 'RCP', 'Bug', 'Defect', 'ready', ?, ?, ?)",
      )
      .run('RCP-900', epic, now(), now());
    const after = facts(epic);
    expect(after.open_bugs_none).toBe(false);
    expect(flips(before, after)).toEqual(['open_bugs_none']);
  });

  it('flips legacy_release_ticket when an existing Release ticket is attached', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql()
      .prepare(
        "INSERT INTO items (id, project_key, type, title, status, epic_id, created_at, updated_at) VALUES (?, 'RCP', 'Release', 'Legacy release', 'ready', ?, ?, ?)",
      )
      .run('RCP-901', epic, now(), now());
    const after = facts(epic);
    expect(after.legacy_release_ticket).toBe(true);
    expect(flips(before, after)).toEqual(['legacy_release_ticket']);
  });

  it('flips pr_open from a synced GitHub primary link', async () => {
    freshGithub();
    const ticket = await create('Implementation');
    const before = facts(ticket);
    sql()
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/docket', 900, 'Fact PR', 'fact', 'open', 'pending', ?, ?, ?, ?)",
      )
      .run('eps5000/docket#900', now(), now(), now(), now());
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
      )
      .run(`eps5000/docket#900|${ticket}`, 'eps5000/docket#900', ticket, now(), now());
    const after = facts(ticket);
    expect(after.pr_open).toBe(true);
    expect(flips(before, after)).toEqual(['pr_open']);
  });

  it('flips pr_merged when a synced closed PR becomes merged', async () => {
    freshGithub();
    const ticket = await create('Implementation');
    sql()
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/docket', 901, 'Fact PR', 'fact', 'closed', 'passed', ?, ?, ?, ?)",
      )
      .run('eps5000/docket#901', now(), now(), now(), now());
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
      )
      .run(`eps5000/docket#901|${ticket}`, 'eps5000/docket#901', ticket, now(), now());
    const before = facts(ticket);
    sql()
      .prepare("UPDATE github_prs SET state = 'merged', merged_at = ? WHERE id = ?")
      .run(now(), 'eps5000/docket#901');
    const after = facts(ticket);
    expect(after.pr_merged).toBe(true);
    expect(after.reached_review_env).toBe(true);
    // With the interim merge review environment, the two facts are logically coupled.
    expect(flips(before, after)).toEqual(['pr_merged', 'reached_review_env']);
  });

  it.each(['open', 'merged'] as const)(
    'uses a %s PR artifact from the ticket run when GitHub has no synced PR',
    async (state) => {
      const ticket = await create('Implementation');
      sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
      const runId = expectOk(
        await h.call('claim_lead', { id: ticket, agent_label: 'fact-builder' }),
      ).structured.run_id as string;
      expectOk(
        await h.call('link_artifact', {
          id: ticket,
          kind: 'pr',
          label: `Reported ${state} PR`,
          state,
          run_id: runId,
        }),
      );
      const single = facts(ticket);
      const page = pageTicketFacts(h.server.runtime.db, [ticket]).get(ticket)!.facts;
      expect(single.pr_open).toBe(state === 'open');
      expect(single.pr_merged).toBe(state === 'merged');
      expect(page.pr_open).toBe(single.pr_open);
      expect(page.pr_merged).toBe(single.pr_merged);
      expect(page.reached_review_env).toBe(single.reached_review_env);
    },
  );

  it('ignores a PR artifact without a matching ticket run', async () => {
    const ticket = await create('Implementation');
    expectOk(
      await h.call('link_artifact', {
        id: ticket,
        kind: 'pr',
        label: 'Unattributed merged PR',
        state: 'merged',
      }),
    );
    for (const observed of [
      facts(ticket),
      pageTicketFacts(h.server.runtime.db, [ticket], true, undefined, now()).get(ticket)!.facts,
    ]) {
      expect(observed.pr_open).toBe(false);
      expect(observed.pr_merged).toBe(false);
    }
  });

  it('prefers a synced GitHub PR over a conflicting reported PR', async () => {
    freshGithub();
    const ticket = await create('Implementation');
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'fact-builder' }))
      .structured.run_id as string;
    expectOk(
      await h.call('link_artifact', {
        id: ticket,
        kind: 'pr',
        label: 'Reported merged PR',
        state: 'merged',
        run_id: runId,
      }),
    );
    sql()
      .prepare(
        "INSERT INTO github_prs (id, repo, number, title, head_branch, state, ci, opened_at, remote_updated_at, created_at, updated_at) VALUES (?, 'eps5000/docket', 902, 'Fact PR', 'fact', 'open', 'pending', ?, ?, ?, ?)",
      )
      .run('eps5000/docket#902', now(), now(), now(), now());
    sql()
      .prepare(
        "INSERT INTO github_pr_links (id, pr_id, item_id, kind, created_at, updated_at) VALUES (?, ?, ?, 'primary', ?, ?)",
      )
      .run(`eps5000/docket#902|${ticket}`, 'eps5000/docket#902', ticket, now(), now());
    for (const observed of [
      facts(ticket),
      pageTicketFacts(h.server.runtime.db, [ticket], true, undefined, now()).get(ticket)!.facts,
    ]) {
      expect(observed.pr_open).toBe(true);
      expect(observed.pr_merged).toBe(false);
    }
  });

  it('flips all_tickets_shaped when the existing planning step has a plan and shaped ticket', async () => {
    const epic = await create('Epic');
    legacyEpic(epic);
    await buildTicket(epic);
    const before = facts(epic);
    sql()
      .prepare(
        "INSERT INTO documents (id, project_key, item_id, name, kind, created_at, updated_at) VALUES ('doc_fact_plan', 'RCP', ?, 'plan.md', 'planning', ?, ?)",
      )
      .run(epic, now(), now());
    sql()
      .prepare(
        "INSERT INTO document_versions (id, document_id, version_no, mime, size, sha256, path, created_by, created_at, updated_at) VALUES ('dv_fact_plan', 'doc_fact_plan', 1, 'text/markdown', 4, 'abcd', 'RCP/doc_fact_plan/v1/plan.md', 'planner', ?, ?)",
      )
      .run(now(), now());
    const after = facts(epic);
    expect(after.all_tickets_shaped).toBe(true);
    expect(flips(before, after)).toEqual(['all_tickets_shaped']);
  });

  it('retains a historical child lead run once Build has started', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    const before = facts(epic);
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_fact_child', ?, 'codex', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(ticket, now(), now(), now());
    const after = facts(epic);
    expect(after.any_build_ticket_claimed).toBe(true);
    expect(flips(before, after)).toEqual(['any_build_ticket_claimed']);
  });

  it('flips release_packet_sent from the current packet', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_fact_epic', ?, 1, 'fact', 'producer', 'open', ?, ?)",
      )
      .run(epic, now(), now());
    const after = facts(epic);
    expect(after.release_packet_sent).toBe(true);
    expect(flips(before, after)).toEqual(['release_packet_sent']);
  });

  it('flips checkpoint_named from a declared personal checkpoint', async () => {
    const ticket = await create('Implementation');
    const before = facts(ticket);
    sql()
      .prepare(
        "INSERT INTO hr_items (id, item_id, position, text, added_by, created_at, updated_at) VALUES ('hr_fact_ticket', ?, 0, 'Check the result', 'owner', ?, ?)",
      )
      .run(ticket, now(), now());
    const after = facts(ticket);
    expect(after.checkpoint_named).toBe(true);
    expect(flips(before, after)).toEqual(['no_undecided_human_review', 'checkpoint_named']);
  });

  it('flips checkpoint_decided after the owner approves its ticket packet', async () => {
    const ticket = await create('Implementation');
    packet(ticket, 'decided');
    checkpoint(ticket);
    const before = facts(ticket);
    decision(ticket, 'approve');
    sql().prepare("UPDATE hr_items SET state = 'approved' WHERE id = ?").run(`hr_${ticket}`);
    const after = facts(ticket);
    expect(after.checkpoint_decided).toBe(true);
    expect(flips(before, after)).toEqual(['no_undecided_human_review', 'checkpoint_decided']);
  });

  it('flips owner_accepted after the owner approves the release packet', async () => {
    const epic = await create('Epic');
    const build = await buildTicket(epic);
    sql().prepare("UPDATE items SET status = 'done', closed_at = ? WHERE id = ?").run(now(), build);
    packet(epic, 'decided');
    checkpoint(epic);
    const before = facts(epic);
    decision(epic, 'approve');
    sql()
      .prepare("UPDATE hr_items SET state = 'approved', last_decision = ? WHERE id = ?")
      .run(JSON.stringify({ kind: 'approve', round: 1, at: now() }), `hr_${epic}`);
    const after = facts(epic);
    expect(after.owner_accepted).toBe(true);
    expect(flips(before, after)).toEqual([
      'owner_accepted',
      'review_resolved',
      'no_undecided_human_review',
    ]);
  });

  it('flips owner_bug_findings_open for a review Bug that still needs work', async () => {
    const epic = await create('Epic');
    sql()
      .prepare(
        "INSERT INTO items (id, project_key, type, title, status, epic_id, created_at, updated_at) VALUES (?, 'RCP', 'Bug', 'Review defect', 'ready', ?, ?, ?)",
      )
      .run('RCP-902', epic, now(), now());
    packet(epic, 'decided');
    checkpoint(epic);
    const before = facts(epic);
    decision(epic, 'changes', 'bug', 'RCP-902');
    const after = facts(epic);
    expect(after.owner_bug_findings_open).toBe(true);
    expect(flips(before, after)).toEqual(['owner_bug_findings_open']);
  });

  it('keeps an unresolved owner Bug visible when a newer packet opens', async () => {
    const epic = await create('Epic');
    sql()
      .prepare(
        "INSERT INTO items (id, project_key, type, title, status, epic_id, from_review, created_at, updated_at) VALUES ('RCP-904', 'RCP', 'Bug', 'Review defect', 'ready', ?, ?, ?, ?)",
      )
      .run(
        epic,
        JSON.stringify({ item_id: epic, round: 1, hr_item_id: `hr_${epic}` }),
        now(),
        now(),
      );
    packet(epic, 'decided');
    checkpoint(epic);
    decision(epic, 'changes', 'bug', 'RCP-904');
    expect(facts(epic).owner_bug_findings_open).toBe(true);
    sql()
      .prepare(
        "INSERT INTO packets (id, item_id, round, content_hash, created_by, state, created_at, updated_at) VALUES ('pkt_fact_new', ?, 2, 'new', 'producer', 'open', ?, ?)",
      )
      .run(epic, now(), now());
    expect(facts(epic).owner_bug_findings_open).toBe(true);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = 'RCP-904'").run();
    expect(facts(epic).owner_bug_findings_open).toBe(false);
  });

  it('flips postmortem_recorded when the epic has a complete record', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, now(), now());
    const after = facts(epic);
    expect(after.postmortem_recorded).toBe(true);
    expect(flips(before, after)).toEqual(['postmortem_recorded']);
  });

  it('flips added_mid_flight for a ticket added after Build began', async () => {
    const epic = await create('Epic');
    const first = await buildTicket(epic);
    sql().prepare("UPDATE items SET status = 'progress' WHERE id IN (?, ?)").run(epic, first);
    recordEvent(
      first,
      'item.status_changed',
      now(),
      JSON.stringify({ status: { old: 'ready', new: 'progress' } }),
    );
    const added = await buildTicket(epic);
    const before = facts(added);
    const later = new Date(Date.parse(now()) + 1000).toISOString();
    recordEvent(added, 'item.created', later);
    const after = facts(added);
    expect(after.added_mid_flight).toBe(true);
    expect(flips(before, after)).toEqual(['ticket_shaped', 'added_mid_flight']);
  });

  it('flips midflight_reasons_set when the new ticket gains its reason', async () => {
    const epic = await create('Epic');
    const first = await buildTicket(epic);
    sql().prepare("UPDATE items SET status = 'progress' WHERE id IN (?, ?)").run(epic, first);
    recordEvent(
      first,
      'item.status_changed',
      now(),
      JSON.stringify({ status: { old: 'ready', new: 'progress' } }),
    );
    const added = await buildTicket(epic);
    const later = new Date(Date.parse(now()) + 1000).toISOString();
    recordEvent(added, 'item.created', later);
    const before = facts(epic);
    expect(before.midflight_reasons_set).toBe(false);
    sql()
      .prepare(
        "UPDATE items SET midflight_reason = 'planning_miss', midflight_note = 'Needed in Build' WHERE id = ?",
      )
      .run(added);
    const after = facts(epic);
    expect(after.midflight_reasons_set).toBe(true);
    expect(flips(before, after)).toEqual(['midflight_reasons_set']);
  });

  it('flips verifier_pass_current only for the independent current pass', async () => {
    const epic = await create('Epic');
    legacyEpic(epic);
    const ticket = await buildTicket(epic);
    planningDocument(epic, 'spec.md');
    planningDocument(epic, 'plan.md');
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, client, session_id, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_fact_producer', ?, 'codex', 'session_producer', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(epic, now(), now(), now());
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, parent_run_id, client, session_id, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_fact_verifier', ?, 'run_fact_producer', 'codex', 'session_verifier', 0, 'finished', ?, 'report', ?, ?)",
      )
      .run(epic, now(), now(), now());
    const before = facts(epic);
    recordEvent(epic, 'note.added', now());
    const seq = (
      sql().prepare('SELECT max(seq) AS seq FROM events WHERE item_id = ?').get(epic) as {
        seq: number;
      }
    ).seq;
    const version = (
      sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
    ).version;
    sql()
      .prepare(
        "INSERT INTO readiness_results (id, item_id, result, label, client, run_id, item_version, note_item_id, note_event_seq, created_at, updated_at) VALUES ('rdy_fact_verifier', ?, 'pass', 'independent-verifier', 'codex', 'run_fact_verifier', ?, ?, ?, ?, ?)",
      )
      .run(ticket, version, epic, seq, now(), now());
    const after = facts(epic);
    expect(after.verifier_pass_current).toBe(true);
    expect(flips(before, after)).toEqual(['verifier_pass_current']);
    sql().prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(ticket);
    expect(facts(epic).verifier_pass_current).toBe(false);
  });

  it('flips blocker_open for an unresolved blocking link', async () => {
    const blocker = await create('Implementation');
    const ticket = await create('Implementation');
    const before = facts(ticket);
    sql()
      .prepare(
        "INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES ('link_fact_block', ?, ?, 'blocks', 'producer', ?, ?)",
      )
      .run(blocker, ticket, now(), now());
    const after = facts(ticket);
    expect(after.blocker_open).toBe(true);
    expect(flips(before, after)).toEqual(['blocker_open']);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(blocker);
    expect(facts(ticket).blocker_open).toBe(false);
  });

  it('uses the same merged and verified blocker rules in the scoped lookup', async () => {
    const blocker = await create('Implementation');
    const ticket = await create('Implementation');
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(blocker);
    sql()
      .prepare(
        "INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, created_at, updated_at) VALUES ('link_fact_modes', ?, ?, 'blocks', 'merged', 'producer', ?, ?)",
      )
      .run(blocker, ticket, now(), now());
    sql()
      .prepare(
        "INSERT INTO artifacts (id, item_id, kind, label, state, created_at, updated_at) VALUES ('art_fact_merge', ?, 'pr', 'PR #1', 'open', ?, ?)",
      )
      .run(blocker, now(), now());
    expect(facts(ticket).blocker_open).toBe(true);
    sql().prepare("UPDATE artifacts SET state = 'merged' WHERE id = 'art_fact_merge'").run();
    expect(facts(ticket).blocker_open).toBe(false);
    sql()
      .prepare("UPDATE links SET satisfied_when = 'verified' WHERE id = 'link_fact_modes'")
      .run();
    expect(facts(ticket).blocker_open).toBe(true);
    checkpoint(blocker);
    expect(facts(ticket).blocker_open).toBe(true);
    sql().prepare("UPDATE hr_items SET state = 'approved' WHERE id = ?").run(`hr_${blocker}`);
    expect(facts(ticket).blocker_open).toBe(false);
  });

  it('applies the existing automatic blocker rule to a legacy Release ticket', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    sql()
      .prepare(
        "INSERT INTO items (id, project_key, type, title, status, epic_id, created_at, updated_at) VALUES ('RCP-903', 'RCP', 'Release', 'Legacy release', 'ready', ?, ?, ?)",
      )
      .run(epic, now(), now());
    expect(facts('RCP-903').blocker_open).toBe(true);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(ticket);
    expect(facts('RCP-903').blocker_open).toBe(false);
  });

  it('keeps resources_cleared false without config and derives it from the release gate with config', async () => {
    const epic = await create('Epic');
    const without = facts(epic);
    expect(without.resources_cleared).toBe(false);
    expect(factEvidence(h.server.runtime.db, epic, 'resources_cleared')).toMatch(/config/i);
    const withConfig = computeFacts(h.server.runtime.db, epic, now(), {
      config: h.server.runtime.config,
    });
    expect(withConfig.resources_cleared).toBe(true);
    expect(flips(without, withConfig)).toEqual(['release_checklist_complete', 'resources_cleared']);
  });

  it('holds resources_cleared until the child run resource is released', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    sql()
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_fact_resource', ?, 'codex', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(ticket, now(), now(), now());
    const withConfig = () =>
      computeFacts(h.server.runtime.db, epic, now(), { config: h.server.runtime.config });
    const before = withConfig();
    expect(before.resources_cleared).toBe(true);
    sql()
      .prepare(
        "INSERT INTO run_resources (id, run_id, kind, label, locator, started_at, created_at, updated_at) VALUES ('rsc_fact', 'run_fact_resource', 'temp_dir', 'fixture temp', '{}', ?, ?, ?)",
      )
      .run(now(), now(), now());
    const held = withConfig();
    expect(held.resources_cleared).toBe(false);
    expect(flips(before, held)).toEqual(['resources_cleared']);
    sql().prepare("UPDATE run_resources SET released_at = ? WHERE id = 'rsc_fact'").run(now());
    expect(withConfig().resources_cleared).toBe(true);
  });

  it('uses indexed item and event lookups for every statement it prepares', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const standalone = await create('Implementation');
    const blocker = await create('Implementation');
    sql()
      .prepare(
        "INSERT INTO links (id, from_id, to_id, type, created_by, created_at, updated_at) VALUES ('link_fact_plan', ?, ?, 'blocks', 'producer', ?, ?)",
      )
      .run(blocker, ticket, now(), now());
    packet(epic, 'decided');
    checkpoint(epic);
    decision(epic, 'approve');
    sql()
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, now(), now());
    sql().prepare("UPDATE items SET status = 'progress' WHERE id IN (?, ?)").run(epic, ticket);
    recordEvent(
      ticket,
      'item.status_changed',
      now(),
      JSON.stringify({ status: { old: 'ready', new: 'progress' } }),
    );
    const added = await buildTicket(epic);
    recordEvent(added, 'item.created', new Date(Date.parse(now()) + 1000).toISOString());
    const db = sql();
    const original = db.prepare.bind(db);
    const plans: { query: string; detail: string }[] = [];
    const spy = vi.spyOn(db, 'prepare').mockImplementation((query: string) => {
      const statement = original(query);
      if (!/^\s*(SELECT|WITH)\b/i.test(query)) return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (property !== 'get' && property !== 'all' && property !== 'iterate') {
            return Reflect.get(target, property);
          }
          return (...args: unknown[]) => {
            const explain = original(`EXPLAIN QUERY PLAN ${query}`);
            const rows = Reflect.apply(explain.all, explain, args) as { detail: string }[];
            plans.push(...rows.map((row) => ({ query, detail: row.detail })));
            return Reflect.apply(
              Reflect.get(target, property) as (...args: unknown[]) => unknown,
              target,
              args,
            );
          };
        },
      }) as typeof statement;
    });
    try {
      for (const id of [epic, ticket, added, standalone]) facts(id);
      computeFacts(h.server.runtime.db, epic, now(), { config: h.server.runtime.config });
      if (process.env.DOCKET_FACT_PLAN_FAULT === '1') {
        db.prepare('SELECT id FROM items').all();
        db.prepare('SELECT seq FROM events').all();
      }
    } finally {
      spy.mockRestore();
    }
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.some((plan) => plan.detail.includes('events_ready_item_seq'))).toBe(true);
    if (process.env.DOCKET_FACT_PLAN === '1') {
      console.info(`computeFacts EXPLAIN QUERY PLAN: ${plans.length} plan rows`);
      for (const row of [...new Set(plans.map((p) => p.detail))]) console.info(row);
    }
    expect(plans.filter((plan) => /\bSCAN (?:items|events|i|e)\b/i.test(plan.detail))).toEqual([]);
  });
});
