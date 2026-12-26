import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  WORKFLOW_FACT_NAMES as FACT_NAMES,
  type WorkflowFactName as FactName,
} from '@docket/shared';
import { evaluateFacts, evaluate } from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

function facts(...trueFacts: FactName[]) {
  return Object.fromEntries(FACT_NAMES.map((name) => [name, trueFacts.includes(name)])) as Record<
    FactName,
    boolean
  >;
}

describe('DKT-269 terminal and current-step state regressions', () => {
  let h: ContractHarness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => h.close());

  it('settles a pre-go-live Done epic without inventing a postmortem', async () => {
    const id = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'GF-1-like epic' }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    db.sqlite.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id = ?").run(id);

    const state = evaluate(db, id, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect([
      state.status,
      state.substatus,
      state.next_owner,
      state.next_action,
      state.blocking,
    ]).toEqual(['done', 'released', null, null, []]);
  });

  it('does not let a malformed legacy audit-gap payload break a read', async () => {
    const id = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Imported epic' }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    db.sqlite.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    db.sqlite
      .prepare("UPDATE items SET status = 'done', known_gaps = 'legacy' WHERE id = ?")
      .run(id);
    const state = evaluate(db, id, h.server.runtime.clock().toISOString(), {
      config: h.server.runtime.config,
    });
    expect([state.substatus, state.next_owner, state.blocking]).toEqual(['released', null, []]);
  });

  it('settles a pre-go-live Canceled epic without a blocking fact', () => {
    const state = evaluateFacts(
      'GF-2',
      'Epic',
      'canceled',
      facts('grandfathered', 'item_canceled'),
    );
    expect([state.substatus, state.next_owner, state.next_action, state.blocking]).toEqual([
      'canceled',
      null,
      null,
      [],
    ]);
  });

  it('keeps a real owner question on a terminal epic visible', () => {
    const state = evaluateFacts(
      'GF-3',
      'Epic',
      'done',
      facts('grandfathered', 'owner_question_open', 'resources_cleared'),
    );
    expect(state.next_owner).toBe('owner');
    expect(state.next_action).toMatch(/question/i);
  });

  it('keeps a canceled epic with an open owner question assigned to the owner', () => {
    const state = evaluateFacts(
      'GF-4',
      'Epic',
      'canceled',
      facts('grandfathered', 'item_canceled', 'owner_question_open'),
    );
    expect([state.substatus, state.next_owner, state.blocking]).toEqual([
      'canceled',
      'owner',
      ['owner_question_open'],
    ]);
    expect(state.next_action).toMatch(/question/i);
  });

  it('keeps explicit cleanup on a canceled epic assigned to the producer', () => {
    const state = evaluateFacts(
      'GF-5',
      'Epic',
      'canceled',
      facts('grandfathered', 'item_canceled', 'terminal_cleanup_pending'),
    );
    expect([state.substatus, state.next_owner, state.blocking]).toEqual([
      'canceled',
      'producer',
      ['terminal_cleanup_pending'],
    ]);
    expect(state.next_action).toMatch(/cleanup/i);
  });

  it('keeps explicit cleanup assigned until its resource is released', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Legacy cleanup' }),
      ).structured.item as { id: string }
    ).id;
    const ticket = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          epic,
          type: 'Implementation',
          title: 'Legacy work',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
    db.sqlite.prepare("UPDATE items SET status = 'done' WHERE id IN (?, ?)").run(epic, ticket);
    db.sqlite
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_dkt269_resource', ?, 'codex', 1, 'finished', ?, 'report', ?, ?)",
      )
      .run(ticket, now, now, now);
    db.sqlite
      .prepare(
        "INSERT INTO run_resources (id, run_id, kind, label, locator, started_at, created_at, updated_at) VALUES ('rsc_dkt269', 'run_dkt269_resource', 'temp_dir', 'fixture temp', '{}', ?, ?, ?)",
      )
      .run(now, now, now);
    const before = evaluate(db, epic, now, { config: h.server.runtime.config });
    expect([before.substatus, before.next_owner]).toEqual(['postmortem_pending', 'producer']);
    expect(before.blocking).toContain('terminal_cleanup_pending');
    db.sqlite.prepare("UPDATE run_resources SET released_at = ? WHERE id = 'rsc_dkt269'").run(now);
    const after = evaluate(db, epic, now, { config: h.server.runtime.config });
    expect([after.substatus, after.next_owner, after.next_action, after.blocking]).toEqual([
      'released',
      null,
      null,
      [],
    ]);
  });

  it('clears invented blocking on a settled Done ticket', () => {
    const state = evaluateFacts(
      'DKT-246',
      'Implementation',
      'done',
      facts('reached_review_env', 'agent_checks_evidenced', 'no_undecided_human_review'),
      {
        epic: true,
      },
    );
    expect([state.substatus, state.next_owner, state.blocking]).toEqual(['delivered', null, []]);
  });

  it('does not call a live working run parked or blocked by parking', () => {
    const state = evaluateFacts('DKT-258', 'Implementation', 'progress', facts('lead_active'), {
      epic: true,
    });
    expect(state.substatus).toBe('working');
    expect(state.blocking).toEqual(['pr_open']);
  });

  it('derives parking from the stored run state on the real read path', async () => {
    const id = (
      expectOk(await h.call('create_item', { project: 'RCP', type: 'Bug', title: 'Live worker' }))
        .structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(id);
    db.sqlite
      .prepare(
        "INSERT INTO runs (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at) VALUES ('run_dkt269_live', ?, 'codex', 1, 'open', ?, 'report', ?, ?)",
      )
      .run(id, now, now, now);
    const live = evaluate(db, id, now, { config: h.server.runtime.config });
    expect([live.substatus, live.blocking]).toEqual(['working', ['pr_open']]);
    db.sqlite.prepare("UPDATE runs SET state = 'parked' WHERE id = 'run_dkt269_live'").run();
    const parked = evaluate(db, id, now, { config: h.server.runtime.config });
    expect([parked.substatus, parked.blocking]).toEqual(['parked', ['run_parked']]);
  });

  it('shows a parked run as held by its actual park', () => {
    const state = evaluateFacts(
      'DKT-259',
      'Implementation',
      'progress',
      facts('lead_active', 'run_parked'),
      { epic: true },
    );
    expect([state.substatus, state.blocking]).toEqual(['parked', ['run_parked']]);
  });

  it('does not call an open PR parked', () => {
    const state = evaluateFacts(
      'DKT-260',
      'Implementation',
      'progress',
      facts('lead_active', 'pr_open'),
      { epic: true },
    );
    expect(state.substatus).toBe('in_merge');
    expect(state.blocking).toEqual(['pr_merged']);
  });

  it('names unfinished tickets in the Build step instead of saying there is no hold', () => {
    const state = evaluateFacts('GF-10', 'Epic', 'progress', facts('grandfathered'));
    expect(state.substatus).toBe('building');
    expect(state.blocking).toEqual(['all_build_tickets_done']);
    expect(state.next_action).toContain('Build tickets are unfinished');
    expect(state.next_action).not.toContain('all_build_tickets_done');
    expect(state.flags.planning_historical).toBe(true);
    expect(state.flags.grandfathered).toBe(true);
    expect(state.flags.planning_legacy).toBe(true);
  });

  it('treats Build epics without a submitted planning set as a legacy planning cohort', () => {
    const state = evaluateFacts(
      'RCP-1',
      'Epic',
      'progress',
      facts('epic_past_planning', 'any_build_ticket_claimed'),
    );
    expect(state.phase).toBe('build');
    expect(state.flags.grandfathered).toBe(false);
    expect(state.flags.planning_legacy).toBe(true);
  });

  it('does not call an epic canceled from Inbox historically planned', () => {
    const state = evaluateFacts('GF-12', 'Epic', 'canceled', facts('item_canceled'));
    expect(state.phase).toBe('closed');
    expect(state.flags.planning_historical).toBe(false);
    expect(state.flags.planning_legacy).toBe(false);
  });

  it('reopens the active Planning display after the owner moves a Build epic back to Planning', () => {
    const state = evaluateFacts(
      'GF-13',
      'Epic',
      'planning',
      facts('planning_requested', 'any_build_ticket_claimed'),
    );
    expect(state.phase).toBe('planning');
    expect(state.flags.disagrees).toBe(false);
    expect(state.flags.planning_historical).toBe(false);
  });

  it('marks an approved epic historical after it leaves Planning', () => {
    const state = evaluateFacts(
      'GF-11',
      'Epic',
      'ready',
      facts(
        'planning_set_submitted',
        'planning_set_approved',
        'approval_current',
        'all_tickets_shaped',
        'verifier_pass_current',
      ),
    );
    expect(state.phase).toBe('build');
    expect(state.flags.planning_historical).toBe(true);
    expect(state.flags.grandfathered).toBe(false);
    expect(state.flags.planning_legacy).toBe(false);
  });
});
