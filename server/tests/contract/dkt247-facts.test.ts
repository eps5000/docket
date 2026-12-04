import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FACT_NAMES } from '@docket/shared';
import { computeFacts } from '../../src/domain/workflow/facts.js';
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

describe('DKT-247 workflow facts', () => {
  it('returns a boolean for every contract fact on an epic, Build ticket, and standalone ticket', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const standalone = await create('Implementation');
    for (const id of [epic, ticket, standalone]) {
      const facts = computeFacts(h.server.runtime.db, id, h.server.runtime.clock());
      expect(Object.keys(facts).sort()).toEqual([...FACT_NAMES].sort());
      expect(Object.values(facts).every((value) => typeof value === 'boolean')).toBe(true);
    }
  });

  it('keeps facts owned by T3, T4, T5 and T7 false until their storage exists', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const pending = [
      'owner_outcomes_confirmed', 'planning_set_submitted', 'planning_set_approved',
      'approval_current', 'scope_passed', 'scope_failed', 'owner_scope_answered',
      'promote_running', 'promote_failed', 'smoke_passed', 'grandfathered', 'owner_pin',
    ] as const;
    for (const id of [epic, ticket]) {
      for (const name of pending) expect(facts(id)[name]).toBe(false);
    }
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

  it('flips epic_ready only when the Build ticket’s epic becomes Ready', async () => {
    const epic = await create('Epic');
    const ticket = await buildTicket(epic);
    const before = facts(ticket);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    const after = facts(ticket);
    expect(after.epic_ready).toBe(true);
    expect(flips(before, after)).toEqual(['epic_ready']);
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
    sql().prepare('UPDATE items SET type_info = ? WHERE id = ?').run(
      JSON.stringify({ planning_request: { by: 'owner', at: now(), note: null, picked_up_by: null, picked_up_at: null, withdrawn_at: null } }),
      epic,
    );
    const after = facts(epic);
    expect(after.planning_requested).toBe(true);
    expect(flips(before, after)).toEqual(['planning_requested']);
  });

  it('flips owner_question_open for one current question', async () => {
    const epic = await create('Epic');
    const before = facts(epic);
    sql().prepare('INSERT INTO questions (id, item_id, text, asked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('q_fact_open', epic, 'Which result?', 'planner', now(), now());
    const after = facts(epic);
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

  it('flips lead_claimed on an epic claim and lead_active on a ticket claim', async () => {
    const epic = await create('Epic');
    const epicBefore = facts(epic);
    expectOk(await h.call('claim_lead', { id: epic, agent_label: 'fact-producer' }));
    const epicAfter = facts(epic);
    expect(epicAfter.lead_claimed).toBe(true);
    expect(flips(epicBefore, epicAfter)).toEqual(['lead_claimed', 'lead_active']);

    const ticket = await create('Implementation');
    const ticketBefore = facts(ticket);
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'fact-implementer' }));
    const ticketAfter = facts(ticket);
    expect(ticketAfter.lead_active).toBe(true);
    expect(flips(ticketBefore, ticketAfter)).toEqual(['lead_active']);
  });

  it('flips run_parked when the existing lead parks', async () => {
    const ticket = await create('Implementation');
    const run = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'fact-implementer' }))
      .structured.run_id as string;
    const before = facts(ticket);
    expectOk(await h.call('park_run', { run_id: run, reason: 'Waiting on review', waiting_on: {} }));
    const after = facts(ticket);
    expect(after.run_parked).toBe(true);
    expect(flips(before, after)).toEqual(['run_parked']);
  });
});
