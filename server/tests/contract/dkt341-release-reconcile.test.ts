import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => {
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;

async function readyTicket() {
  const epic = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'DKT-341 epic',
        status: 'planning',
        outcome_md: 'Deliver the ticket.',
        acceptance: ['The ticket is delivered.'],
      }),
    ).structured.item as { id: string }
  ).id;
  expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }));
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
  sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
  const ticket = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'DKT-341 ticket',
        status: 'planning',
        epic,
        outcome_md: 'Deliver a reviewed change.',
        acceptance: ['The reviewed change is delivered.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
  return ticket;
}

function mergedPr(ticket: string) {
  const at = h.server.runtime.clock().toISOString();
  sql()
    .prepare(
      `INSERT INTO github_prs
       (id,repo,number,title,head_branch,state,ci,opened_at,remote_updated_at,created_at,updated_at)
       VALUES ('example/repo#341','example/repo',341,'Merged PR','dkt-341','merged','passed',?,?,?,?)`,
    )
    .run(at, at, at, at);
  sql()
    .prepare(
      "INSERT INTO github_pr_links (id,pr_id,item_id,kind,created_at,updated_at) VALUES ('prlink341','example/repo#341',?,'primary',?,?)",
    )
    .run(ticket, at, at);
}

function cutover(ticket: string, stored: string, computed: string) {
  sql()
    .prepare(
      'INSERT INTO workflow_cutover_disagreements (item_id, stored_status, computed_status) VALUES (?, ?, ?)',
    )
    .run(ticket, stored, computed);
  sql()
    .prepare(
      "INSERT INTO workflow_meta (key, value) VALUES ('cutover_disagreements_captured', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(h.server.runtime.clock().toISOString());
}

async function ownerRelease(ticket: string) {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const version = (
    sql().prepare('SELECT version FROM items WHERE id = ?').get(ticket) as { version: number }
  ).version;
  const response = await h.server.app.request(`${ORIGIN}/api/items/${ticket}/release`, {
    method: 'POST',
    headers: {
      cookie: `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`,
      'x-docket-csrf': cookies.docket_csrf!.value,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ expected_version: version }),
  });
  expect(response.status).toBe(200);
}

describe('DKT-341 release and reconciliation', () => {
  it('releases an owner lead without pin and follows delivered engine status', async () => {
    const ticket = await readyTicket();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    mergedPr(ticket);
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).status,
    ).toBe('progress');

    await ownerRelease(ticket);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
      status_pin: null,
    });
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'finisher' }, h.b));
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Merged proof', state: 'pass', evidence: 'Merged head verified' }],
        },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
      status_pin: null,
    });
  });

  it('keeps an agent release unpinned when a merged PR still computes Progress', async () => {
    const ticket = await readyTicket();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    mergedPr(ticket);
    expectOk(
      await h.call(
        'release_lead',
        { id: ticket, run_id: runId, reason: 'Hand over the merged work.' },
        h.b,
      ),
    );
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
      status_pin: null,
    });
  });

  it('keeps a cutover Ready ticket Ready when its lead is released', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const ticket = await readyTicket();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    sql()
      .prepare(
        "UPDATE items SET status = 'planning' WHERE id = (SELECT epic_id FROM items WHERE id = ?)",
      )
      .run(ticket);
    cutover(ticket, 'ready', 'planning');
    h.server.clock.advance(1_000);

    await ownerRelease(ticket);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
      status_pin: null,
    });
  });

  it('releases a Bug lead even when the Bug has no regression line', async () => {
    const ticket = await readyTicket();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    sql().prepare("UPDATE items SET type = 'Bug', regression_gate = 1 WHERE id = ?").run(ticket);

    await ownerRelease(ticket);
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
      status_pin: null,
    });
  });

  it('lets an agent release a Bug without a regression line', async () => {
    const ticket = await readyTicket();
    const runId = expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b))
      .structured.run_id as string;
    sql().prepare("UPDATE items SET type = 'Bug', regression_gate = 1 WHERE id = ?").run(ticket);

    expectOk(
      await h.call('release_lead', { id: ticket, run_id: runId, reason: 'Hand over.' }, h.b),
    );
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
      status_pin: null,
    });
  });

  it('reconciles unpinned Ready to computed Done in one pass', async () => {
    const ticket = await readyTicket();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    mergedPr(ticket);
    expectOk(
      await h.call(
        'set_checks',
        {
          id: ticket,
          checks: [{ text: 'Merged proof', state: 'pass', evidence: 'Merged head verified' }],
        },
        h.b,
      ),
    );
    sql()
      .prepare("UPDATE items SET status = 'ready', closed_at = NULL, closed_by = NULL WHERE id = ?")
      .run(ticket);
    cutover(ticket, 'ready', 'progress');
    h.server.clock.advance(1_000);
    expectOk(
      await h.call('add_note', { id: ticket, text: 'Evidence changed after cutover.' }, h.b),
    );
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()),
    ).toMatchObject({
      status: 'done',
      flags: { pinned: false, disagrees: true },
    });

    const moved = reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25 }).moved;
    expect(moved).toContainEqual({ id: ticket, from: 'ready', to: 'done' });
    expect(sql().prepare('SELECT status, status_pin FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'done',
      status_pin: null,
    });
  });

  it('reconciles unpinned Ready to computed Progress in one pass', async () => {
    const ticket = await readyTicket();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    mergedPr(ticket);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    cutover(ticket, 'ready', 'progress');
    h.server.clock.advance(1_000);
    expectOk(
      await h.call('add_note', { id: ticket, text: 'Progress evidence after cutover.' }, h.b),
    );
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()),
    ).toMatchObject({
      status: 'progress',
      flags: { pinned: false, disagrees: true },
    });
    expect(reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25 }).moved).toContainEqual(
      {
        id: ticket,
        from: 'ready',
        to: 'progress',
      },
    );
  });

  it('preserves a dormant historical cutover disagreement', async () => {
    const ticket = await readyTicket();
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    mergedPr(ticket);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(ticket);
    cutover(ticket, 'ready', 'progress');
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()),
    ).toMatchObject({
      status: 'progress',
      flags: { disagrees: true, pinned: false },
    });
    expect(
      reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25 }).moved,
    ).not.toContainEqual({
      id: ticket,
      from: 'ready',
      to: 'progress',
    });
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'ready',
    });
    const plan = sql()
      .prepare(
        'EXPLAIN QUERY PLAN SELECT 1 FROM events INDEXED BY events_item_at WHERE item_id = ? AND at > ? LIMIT 1',
      )
      .all(ticket, h.server.runtime.clock().toISOString()) as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('events_item_at'))).toBe(true);
  });

  it('never moves Inbox to Planning automatically after post-cutover activity', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    const ticket = await readyTicket();
    sql()
      .prepare(
        "UPDATE items SET status = 'planning' WHERE id = (SELECT epic_id FROM items WHERE id = ?)",
      )
      .run(ticket);
    sql().prepare("UPDATE items SET status = 'inbox' WHERE id = ?").run(ticket);
    cutover(ticket, 'inbox', 'planning');
    h.server.clock.advance(1_000);
    expectOk(await h.call('add_note', { id: ticket, text: 'Later triage note.' }, h.b));
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()),
    ).toMatchObject({
      status: 'planning',
      flags: { disagrees: true, pinned: false },
    });
    expect(
      reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25 }).moved,
    ).not.toContainEqual({
      id: ticket,
      from: 'inbox',
      to: 'planning',
    });
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'inbox',
    });
  });

  it.each([
    ['planning', 'ready'],
    ['ready', 'planning'],
  ] as const)(
    'moves Ready to Planning only for a new fact regression (cutover computed %s, expected stored %s)',
    async (cutoverComputed, expectedStatus) => {
      await h.close();
      h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
      const ticket = await readyTicket();
      if (cutoverComputed === 'planning')
        sql()
          .prepare(
            "UPDATE items SET status = 'planning' WHERE id = (SELECT epic_id FROM items WHERE id = ?)",
          )
          .run(ticket);
      cutover(ticket, 'ready', cutoverComputed);
      if (cutoverComputed === 'ready')
        sql()
          .prepare(
            "UPDATE items SET status = 'planning' WHERE id = (SELECT epic_id FROM items WHERE id = ?)",
          )
          .run(ticket);
      h.server.clock.advance(1_000);
      expectOk(await h.call('add_note', { id: ticket, text: 'Post-cutover shape change.' }, h.b));
      expect(
        evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()),
      ).toMatchObject({
        status: 'planning',
        flags: { disagrees: true, pinned: false },
      });
      reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 25 });
      expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
        status: expectedStatus,
      });
    },
  );
});
