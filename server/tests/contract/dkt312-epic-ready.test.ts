import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeFacts } from '../../src/domain/workflow/facts.js';
import { evaluate, evaluateFacts } from '../../src/domain/workflow/engine.js';
import * as workflowEngine from '../../src/domain/workflow/engine.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';
import { legacyRelease } from '../release-helpers.js';
import { ORIGIN, parseSetCookies } from '../integration/harness.js';
import {
  reconcileWorkflowBatch,
  startWorkflowReconciler,
} from '../../src/jobs/workflow-reconcile.js';
import { asRead } from '../integration/harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await h.close();
});

async function item(type: 'Epic' | 'Implementation', epic?: string) {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        epic,
        title: `${type} for DKT-312`,
        status: 'planning',
        outcome_md: 'Deliver the approved work.',
        acceptance: ['The result is verified.'],
        ...(type === 'Epic' ? {} : { shared: 'none' }),
      }),
    ).structured.item as { id: string }
  ).id;
}

function historicalClaim(ticket: string) {
  const now = h.server.runtime.clock().toISOString();
  h.server.runtime.db.sqlite
    .prepare(
      `INSERT INTO runs
       (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at)
       VALUES (?, ?, 'codex', 1, 'finished', ?, 'report', ?, ?)`,
    )
    .run(`run_prior_${ticket}`, ticket, now, now, now);
}

function epicState(epic: string) {
  const db = h.server.runtime.db;
  const status = (
    db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic) as {
      status: 'planning' | 'ready' | 'progress';
    }
  ).status;
  const facts = computeFacts(db, epic, h.server.runtime.clock().toISOString());
  // The confirming verifier pass and owner approval are the only planning
  // facts supplied here; the claim fact comes from real run rows.
  return evaluateFacts(epic, 'Epic', status, {
    ...facts,
    approval_current: true,
    verifier_pass_current: true,
  });
}

async function ownerApi() {
  const unlock = await h.server.app.request(`${ORIGIN}/api/session/unlock`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: h.server.runtime.secrets.ownerKey() }),
  });
  const cookies = parseSetCookies(unlock);
  const cookie = `docket_owner=${cookies.docket_owner!.value}; docket_csrf=${cookies.docket_csrf!.value}`;
  return async (path: string, body: unknown) => {
    const response = await h.server.app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        cookie,
        'x-docket-csrf': cookies.docket_csrf!.value,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
  };
}

async function confirm(
  epic: string,
  run_id: string,
  form: Record<string, unknown>,
  option: string,
) {
  const question = expectOk(
    await h.call('ask_owner', {
      id: epic,
      run_id,
      question: 'Do you approve this planning record?',
      context: 'The producer has prepared the planning record.',
      why_it_matters: 'The Build tickets need an approved plan.',
      options: [
        {
          label: option,
          description: 'Confirm this planning record.',
          consequences: 'Planning can continue.',
          recommended: true,
        },
        {
          label: 'Request changes',
          description: 'Send the planning record back.',
          consequences: 'Planning stays open.',
        },
      ],
      recommendation_reason: 'The record follows the confirmed outcome.',
      gap: {
        kind: 'non_action',
        category: 'work_scope',
        choice: 'Approve the planning record.',
        boundary: 'Only the owner decides.',
      },
      form,
    }),
  ).structured.question_id as string;
  await (
    await ownerApi()
  )(
    `/api/items/${epic}/answer`,
    asRead(h.server.runtime.db.sqlite, {
      question_id: question,
      option,
    }),
  );
  expectOk(await h.call('get_item', { id: epic, run_id }));
}

async function confirmedPlanning(caseName: string) {
  await h.close();
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
  const epic = await item('Epic');
  const run_id = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
    .structured.run_id as string;
  await confirm(
    epic,
    run_id,
    { kind: 'confirm_outcomes', outcomes: 'Ship the board.' },
    'Confirm outcomes',
  );
  const documents: { name: string; document_version_id: string }[] = [];
  for (const name of ['spec.md', 'plan.md', 'prototype.html']) {
    const result = expectOk(
      await h.call('put_document', {
        item_id: epic,
        name,
        kind: 'planning',
        content_text: `# ${name}\nApproved line`,
        run_id,
      }),
    );
    documents.push({ name, document_version_id: result.structured.document_version_id as string });
  }
  await confirm(epic, run_id, { kind: 'approve_planning_set', documents }, 'Approve planning set');
  const ticket = await item('Implementation', epic);
  historicalClaim(ticket);
  const covered = [ticket];
  if (caseName.startsWith('legacy')) {
    const release = legacyRelease(h.server.runtime.write, epic, { status: 'ready' });
    covered.push(release);
    h.server.runtime.db.sqlite
      .prepare(
        "UPDATE items SET outcome_md = 'Ship the legacy release.', shared_none_at = ? WHERE id = ?",
      )
      .run(h.server.runtime.clock().toISOString(), release);
    h.server.runtime.db.sqlite
      .prepare(
        "INSERT INTO acceptance_criteria (id, item_id, position, text, created_at, updated_at) VALUES (?, ?, 0, 'Release verified.', ?, ?)",
      )
      .run(
        `acc_${release}`,
        release,
        h.server.runtime.clock().toISOString(),
        h.server.runtime.clock().toISOString(),
      );
  } else {
    expectOk(
      await h.call('link_artifact', {
        id: ticket,
        kind: 'pr',
        label: 'PR #925: open Build work',
        url: 'https://github.com/example/repo/pull/925',
        state: 'open',
      }),
    );
    h.server.runtime.db.sqlite
      .prepare("UPDATE artifacts SET run_id = ? WHERE item_id = ? AND kind = 'pr'")
      .run(`run_prior_${ticket}`, ticket);
    expect(
      evaluate(h.server.runtime.db, ticket, h.server.runtime.clock().toISOString()).substatus,
    ).toBe('in_merge');
  }
  expect(
    (
      h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic) as {
        status: string;
      }
    ).status,
  ).toBe('planning');
  const verifier = expectOk(
    await h.call('start_run', { id: epic, parent_run_id: run_id, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  expectOk(
    await h.call(
      'add_note',
      {
        id: epic,
        run_id: verifier,
        text: 'Current plan and Build ticket checked.',
        readiness: 'pass',
        tickets: covered,
      },
      h.b,
    ),
  );
  return { epic, ticket };
}

function putHistoricalClaimBeforeApproval(epic: string, ticket: string) {
  const db = h.server.runtime.db.sqlite;
  const approval = db
    .prepare(
      "SELECT approved_at FROM planning_approvals WHERE epic_id = ? AND kind = 'set' ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .get(epic) as { approved_at: string };
  const claimAt = new Date(Date.parse(approval.approved_at) - 1000).toISOString();
  db.prepare("UPDATE runs SET state = 'interrupted', created_at = ? WHERE id = ?").run(
    claimAt,
    `run_prior_${ticket}`,
  );
}

function reconcileCycle() {
  let after = '';
  const moved: { id: string; from: string; to: string }[] = [];
  for (let batch = 0; batch < 20; batch++) {
    const result = reconcileWorkflowBatch(h.server.runtime, { after, limit: 25 });
    moved.push(...result.moved);
    if (result.complete) return moved;
    after = result.after;
  }
  throw new Error('Reconciliation did not finish within bounded test batches');
}

describe('DKT-312 epic Ready boundary', () => {
  it.each(['legacy Release already Ready (GF-230)', 'open child PRs (GF-483)'])(
    'DKT-291 reconciles stored Progress to computed Ready without an item event for %s',
    async (caseName) => {
      const { epic, ticket } = await confirmedPlanning(caseName);
      const db = h.server.runtime.db.sqlite;
      putHistoricalClaimBeforeApproval(epic, ticket);
      db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
      expect(
        evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
          config: h.server.runtime.config,
        }),
      ).toMatchObject({ status: 'ready', flags: { disagrees: true } });
      const before = (
        db.prepare('SELECT max(seq) AS seq FROM events WHERE item_id = ?').get(epic) as {
          seq: number;
        }
      ).seq;

      expect(reconcileCycle()).toContainEqual({ id: epic, from: 'progress', to: 'ready' });
      expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
        status: 'ready',
      });
      const event = db
        .prepare('SELECT type, data FROM events WHERE item_id = ? AND seq > ? ORDER BY seq')
        .all(epic, before) as { type: string; data: string }[];
      expect(event).toHaveLength(1);
      expect(event[0]!.type).toBe('item.status_changed');
      expect(JSON.parse(event[0]!.data)).toMatchObject({
        engine: true,
        reconcile_reason: 'periodic',
      });
      expect(reconcileCycle().filter((move) => move.id === epic)).toEqual([]);
    },
  );

  it('DKT-291 preserves owner pins, grandfathered Progress, Planning and dormant cutover rows', async () => {
    const { epic, ticket } = await confirmedPlanning('legacy Release already Ready (GF-230)');
    const db = h.server.runtime.db.sqlite;
    putHistoricalClaimBeforeApproval(epic, ticket);
    db.prepare("UPDATE items SET status = 'progress', status_pin = 'progress' WHERE id = ?").run(
      epic,
    );
    reconcileCycle();
    expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'progress',
    });
    db.prepare('UPDATE items SET status_pin = NULL WHERE id = ?').run(epic);
    db.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
    db.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    db.prepare("UPDATE runs SET state = 'open', created_at = ? WHERE id = ?").run(
      new Date(h.server.runtime.clock().getTime() + 1000).toISOString(),
      `run_prior_${ticket}`,
    );
    expect(
      evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }),
    ).toMatchObject({ flags: { grandfathered: true, disagrees: true } });
    reconcileCycle();
    // DKT-621 replaces the old Ready expectation because the sweep now catches the missed claim on grandfathered epics.
    expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'progress',
    });
    db.prepare('DELETE FROM workflow_grandfathered WHERE epic_id = ?').run(epic);
    putHistoricalClaimBeforeApproval(epic, ticket);
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    db.prepare(
      "INSERT INTO workflow_cutover_disagreements (item_id, stored_status, computed_status) VALUES (?, 'progress', 'ready')",
    ).run(epic);
    reconcileCycle();
    expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'progress',
    });

    const planning = await item('Epic');
    expect(
      evaluate(h.server.runtime.db, planning, h.server.runtime.clock().toISOString(), {
        config: h.server.runtime.config,
      }),
    ).toMatchObject({ status: 'inbox', flags: { disagrees: true } });
    reconcileCycle();
    expect(db.prepare('SELECT status FROM items WHERE id = ?').get(planning)).toEqual({
      status: 'planning',
    });
  });

  it('DKT-291 uses an indexed, bounded keyset batch', async () => {
    const db = h.server.runtime.db.sqlite;
    const plan = db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id FROM items WHERE id > ? AND status NOT IN ('done', 'canceled') AND status_pin IS NULL ORDER BY id LIMIT ?",
      )
      .all('', 1) as { detail: string }[];
    expect(plan.some((row) => row.detail.includes('items') && row.detail.includes('id>?'))).toBe(
      true,
    );
    const first = reconcileWorkflowBatch(h.server.runtime, { after: '', limit: 1 });
    expect(first.scanned).toBe(1);
    expect(first.after).not.toBe('');
    const second = reconcileWorkflowBatch(h.server.runtime, { after: first.after, limit: 1 });
    expect(second.scanned).toBeLessThanOrEqual(1);
    expect(second.after).not.toBe(first.after);
  });

  it('DKT-291 advances past a poisoned item and still evaluates the next one', () => {
    const runtime = h.server.runtime;
    const rows = runtime.db.sqlite
      .prepare(
        "SELECT id FROM items WHERE status NOT IN ('done', 'canceled') AND status_pin IS NULL ORDER BY id LIMIT 2",
      )
      .all() as { id: string }[];
    expect(rows).toHaveLength(2);
    const original = workflowEngine.evaluate;
    const seen: string[] = [];
    vi.spyOn(workflowEngine, 'evaluate').mockImplementation((db, id, now, opts) => {
      seen.push(id);
      if (id === rows[0]!.id) throw new Error('poisoned item');
      return original(db, id, now, opts);
    });
    const logs: string[] = [];
    runtime.log = (line) => logs.push(line);
    const result = reconcileWorkflowBatch(runtime, { after: '', limit: 2 });
    expect(result).toMatchObject({ after: rows[1]!.id, scanned: 2 });
    expect(seen).toEqual(rows.map((row) => row.id));
    expect(logs).toContain(`Workflow reconciliation skipped ${rows[0]!.id}: unexpected_error.`);
  });

  it('DKT-291 preserves the frozen sample seed while its server runs', async () => {
    const { epic, ticket } = await confirmedPlanning('legacy Release already Ready (GF-230)');
    putHistoricalClaimBeforeApproval(epic, ticket);
    const db = h.server.runtime.db.sqlite;
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    const runtime = {
      ...h.server.runtime,
      config: { ...h.server.runtime.config, seed: 'sample' as const },
    };
    vi.useFakeTimers();
    const worker = startWorkflowReconciler(runtime, { batchSize: 25, tickMs: 1000 });
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
        status: 'progress',
      });
    } finally {
      worker.stop();
    }
  });

  it('DKT-291 starts a bounded cycle, advances its cursor, then rescans after five minutes', async () => {
    const { epic, ticket } = await confirmedPlanning('legacy Release already Ready (GF-230)');
    putHistoricalClaimBeforeApproval(epic, ticket);
    const db = h.server.runtime.db.sqlite;
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    const count = (
      db
        .prepare(
          "SELECT count(*) AS n FROM items WHERE status NOT IN ('done', 'canceled') AND status_pin IS NULL",
        )
        .get() as { n: number }
    ).n;
    const rank = (
      db
        .prepare(
          "SELECT count(*) AS n FROM items WHERE id <= ? AND status NOT IN ('done', 'canceled') AND status_pin IS NULL",
        )
        .get(epic) as { n: number }
    ).n;
    vi.useFakeTimers();
    const worker = startWorkflowReconciler(h.server.runtime, {
      batchSize: 1,
      tickMs: 1000,
      rescanMs: 300_000,
    });
    try {
      await vi.advanceTimersByTimeAsync(rank * 1000);
      expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
        status: 'ready',
      });
      const startupEvent = db
        .prepare(
          "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
        )
        .get(epic) as { data: string };
      expect(JSON.parse(startupEvent.data)).toMatchObject({ reconcile_reason: 'startup' });
      await vi.advanceTimersByTimeAsync((count + 1) * 1000);
      db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
      await vi.advanceTimersByTimeAsync(1000);
      expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
        status: 'progress',
      });
      vi.setSystemTime(new Date(Date.now() + 300_000));
      await vi.advanceTimersByTimeAsync((rank + 2) * 1000);
      expect(db.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
        status: 'ready',
      });
      const periodicEvent = db
        .prepare(
          "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
        )
        .get(epic) as { data: string };
      expect(JSON.parse(periodicEvent.data)).toMatchObject({ reconcile_reason: 'periodic' });
    } finally {
      worker.stop();
    }
  });
  it.each(['legacy Release already Ready (GF-230)', 'open child PRs (GF-483)'])(
    'returns a re-planned epic to Ready when %s has only pre-approval claims',
    async (caseName) => {
      const { epic, ticket } = await confirmedPlanning(caseName);
      const db = h.server.runtime.db.sqlite;
      const claimAt = (
        db.prepare('SELECT created_at FROM runs WHERE id = ?').get(`run_prior_${ticket}`) as {
          created_at: string;
        }
      ).created_at;
      const reapprovedAt = new Date(Date.parse(claimAt) + 1000).toISOString();
      db.prepare(
        `INSERT INTO planning_approvals
         (id, epic_id, kind, documents_json, decision_id, approved_at, created_at, updated_at)
         SELECT ?, epic_id, kind, documents_json, decision_id, ?, ?, ?
         FROM planning_approvals WHERE epic_id = ? AND kind = 'set'
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      ).run(`pa_replan_${epic}`, reapprovedAt, reapprovedAt, reapprovedAt, epic);
      db.prepare("UPDATE runs SET state = 'interrupted' WHERE id = ?").run(`run_prior_${ticket}`);
      db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);

      expect(computeFacts(h.server.runtime.db, epic, reapprovedAt).any_build_ticket_claimed).toBe(
        false,
      );
      expect(epicState(epic)).toMatchObject({ status: 'ready', substatus: 'approved' });
      db.prepare("UPDATE runs SET state = 'open' WHERE id = ?").run(`run_prior_${ticket}`);
      expect(computeFacts(h.server.runtime.db, epic, reapprovedAt).any_build_ticket_claimed).toBe(
        false,
      );
      db.prepare("UPDATE runs SET state = 'interrupted' WHERE id = ?").run(`run_prior_${ticket}`);

      const newClaimAt = new Date(Date.parse(reapprovedAt) + 1000).toISOString();
      db.prepare(
        `INSERT INTO runs
         (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at)
         VALUES (?, ?, 'codex', 1, 'open', ?, 'report', ?, ?)`,
      ).run(`run_after_${ticket}`, ticket, newClaimAt, newClaimAt, newClaimAt);
      expect(computeFacts(h.server.runtime.db, epic, newClaimAt).any_build_ticket_claimed).toBe(
        true,
      );
      expect(epicState(epic)).toMatchObject({ status: 'progress', substatus: 'building' });
      db.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(`run_after_${ticket}`);
      expect(computeFacts(h.server.runtime.db, epic, newClaimAt).any_build_ticket_claimed).toBe(
        true,
      );
    },
  );

  it.each(['legacy Release already Ready (GF-230)', 'open child PRs (GF-483)'])(
    'stores Ready after a confirming pass with %s',
    async (caseName) => {
      const { epic } = await confirmedPlanning(caseName);
      expect(
        h.server.runtime.db.sqlite.prepare('SELECT status FROM items WHERE id = ?').get(epic),
      ).toEqual({ status: 'ready' });
    },
  );

  it('starts a Ready epic when an in-progress child with an open PR is claimed', async () => {
    const { epic, ticket } = await confirmedPlanning('open child PRs (GF-483)');
    const sql = h.server.runtime.db.sqlite;
    expect(sql.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'ready',
    });
    expect(sql.prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
    });
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    expect(sql.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'progress',
    });
  });

  it('starts a Ready epic when a Planning child is claimed through its Build phase', async () => {
    const { epic, ticket } = await confirmedPlanning('legacy Release already Ready (GF-230)');
    const sql = h.server.runtime.db.sqlite;
    sql.prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(ticket);
    expect(sql.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'ready',
    });
    expectOk(await h.call('claim_lead', { id: ticket, agent_label: 'builder' }, h.b));
    expect(sql.prepare('SELECT status FROM items WHERE id = ?').get(epic)).toEqual({
      status: 'progress',
    });
    expect(sql.prepare('SELECT status FROM items WHERE id = ?').get(ticket)).toEqual({
      status: 'progress',
    });
  });

  it('retains claim history for a canceled epic', async () => {
    const epic = await item('Epic');
    const ticket = await item('Implementation', epic);
    historicalClaim(ticket);
    h.server.runtime.db.sqlite
      .prepare("UPDATE items SET status = 'canceled' WHERE id = ?")
      .run(epic);
    expect(
      computeFacts(h.server.runtime.db, epic, h.server.runtime.clock().toISOString())
        .any_build_ticket_claimed,
    ).toBe(true);
  });

  it.each(['legacy Release already Ready (GF-230)', 'open child PRs (GF-483)'])(
    'lands on Ready after confirmation with %s',
    async (caseName) => {
      const epic = await item('Epic');
      const ticket = await item('Implementation', epic);
      historicalClaim(ticket);
      if (caseName.startsWith('legacy')) {
        legacyRelease(h.server.runtime.write, epic, { status: 'ready' });
      } else {
        expectOk(
          await h.call('link_artifact', {
            id: ticket,
            kind: 'pr',
            label: 'PR #925: open Build work',
            url: 'https://github.com/example/repo/pull/925',
            state: 'open',
          }),
        );
      }
      expect(epicState(epic)).toMatchObject({ status: 'ready', substatus: 'approved' });

      // Once the Ready transition is stored, a later read must not treat the
      // old child run as a fresh Build start.
      h.server.runtime.db.sqlite
        .prepare("UPDATE items SET status = 'ready' WHERE id = ?")
        .run(epic);
      expect(epicState(epic)).toMatchObject({ status: 'ready', substatus: 'approved' });
    },
  );

  it('starts Build on a new child claim and keeps it started after that run ends', async () => {
    const epic = await item('Epic');
    const ticket = await item('Implementation', epic);
    const db = h.server.runtime.db.sqlite;
    db.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    historicalClaim(ticket);
    expect(epicState(epic).status).toBe('ready');
    const now = h.server.runtime.clock().toISOString();
    db.prepare(
      `INSERT INTO runs
       (id, item_id, client, is_lead, state, last_signal_at, last_signal_kind, created_at, updated_at)
       VALUES (?, ?, 'codex', 1, 'open', ?, 'report', ?, ?)`,
    ).run(`run_current_${ticket}`, ticket, now, now, now);
    expect(epicState(epic).status).toBe('progress');
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    db.prepare("UPDATE runs SET state = 'finished' WHERE id = ?").run(`run_current_${ticket}`);
    expect(epicState(epic).status).toBe('progress');
  });
});
