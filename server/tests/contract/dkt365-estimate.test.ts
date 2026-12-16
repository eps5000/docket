/**
 * DKT-365 (epic DKT-359; BUILD_SPEC §5.69): a shaper's per-phase estimate,
 * the Ready gate for new Implementation and Bug tickets, the baseline kept at
 * the first Ready, and the one-line reads.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
import { allowAgentReady, readinessPass } from '../integration/harness.js';
import { lastShapeChange } from '../../src/domain/readiness.js';
import { planningStepsOf } from '../../src/domain/epic-planning.js';
import { scopeChangeSeq } from '../../src/domain/workflow/scope-currency.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { fixtureStatusWrite } from '../../src/domain/workflow/fixture-status-write.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

const BUDGET = 'budget:skill:docket-worker--shared-parts';
const DECISION = 'doc:global/docs/decisions/README.md#decision-records';
const ESTIMATE = { build: 0.75, review: 0.5, land: 0.25 };
let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const row = (id: string) =>
  sql()
    .prepare(
      'SELECT status, version, estimate, estimate_set_by, estimate_set_at, estimate_baseline, estimate_gate FROM items WHERE id = ?',
    )
    .get(id) as {
    status: string;
    version: number;
    estimate: string | null;
    estimate_set_by: string | null;
    estimate_set_at: string | null;
    estimate_baseline: string | null;
    estimate_gate: number;
  };

beforeEach(async () => {
  h = await startHarness({ autoEstimate: false });
});
afterEach(() => h.close());

async function ticket(fields: Record<string, unknown> = {}) {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Implementation',
        title: 'Estimated work',
        status: 'planning',
        outcome_md: 'A bounded result.',
        acceptance: ['The result is checked.'],
        shared: 'none',
        ...fields,
      }),
    ).structured.item as { id: string }
  ).id;
}

function ownerReady(id: string) {
  return h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    h.server.runtime.services.items.ownerPatch(w, {
      id,
      expected_version: row(id).version,
      status: 'ready',
    }),
  );
}

function ownerSetStatus(id: string) {
  return h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    h.server.runtime.services.items.setStatus(w, { id, status: 'ready' } as never),
  );
}

const missing = (ids: string[]) =>
  expect.objectContaining({
    code: 'validation',
    details: { reason: 'estimate_missing', tickets: ids },
  });

async function estimate(id: string, value: Record<string, number>) {
  return h.call('update_item', { id, expected_version: row(id).version, estimate: value });
}

describe('DKT-365 the estimate field (FR-001)', () => {
  it('create_item and update_item record the estimate with who set it and when', async () => {
    const id = await ticket({ estimate: ESTIMATE });
    expect(JSON.parse(row(id).estimate!)).toEqual(ESTIMATE);
    expect(row(id).estimate_set_at).toBeTruthy();
    expect(row(id).estimate_gate).toBe(1);
    const created = row(id).estimate_set_by;
    expect(created).toBeTruthy();
    expectOk(await estimate(id, { build: 2, review: 1, land: 0 }));
    expect(JSON.parse(row(id).estimate!)).toEqual({ build: 2, review: 1, land: 0 });
    const event = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.updated' ORDER BY seq DESC LIMIT 1",
      )
      .get(id) as { data: string };
    expect(JSON.parse(event.data).changed.estimate).toEqual({
      old: ESTIMATE,
      new: { build: 2, review: 1, land: 0 },
    });
  });

  it('refuses hours outside 0-40 or off the quarter-hour steps, naming the rule', async () => {
    for (const bad of [
      { build: 0.3, review: 0, land: 0 },
      { build: 1, review: 41, land: 0 },
      { build: 1, review: 0, land: -0.25 },
    ]) {
      const error = expectToolError(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Bad estimate',
          estimate: bad,
        }),
        'validation',
      );
      expect(error.message).toBe('Give each estimate phase 0-40 hours in 0.25 steps.');
    }
    const id = await ticket();
    expectToolError(await estimate(id, { build: 40.25, review: 0, land: 0 }), 'validation');
    expectToolError(await estimate(id, { build: 1, review: 1 }), 'validation');
    expect(row(id).estimate).toBeNull();
  });

  it('apply_batch carries the estimate on create_item and update_item', async () => {
    const batch = expectOk(
      await h.call('apply_batch', {
        operations: [
          {
            op: 'create_item',
            args: { project: 'RCP', type: 'Bug', title: 'Batched', estimate: ESTIMATE },
          },
          {
            op: 'update_item',
            args: { id: '$1', expected_version: 1, estimate: { build: 1, review: 1, land: 1 } },
          },
        ],
      }),
    ).structured as { results: { id: string; ok: boolean }[] };
    expect(batch.results.map((r) => r.ok)).toEqual([true, true]);
    const id = batch.results[0]!.id;
    expect(JSON.parse(row(id).estimate!)).toEqual({ build: 1, review: 1, land: 1 });
    expect(row(id).estimate_gate).toBe(1);
  });
});

describe('DKT-365 the Ready gate (FR-002, SC-005)', () => {
  it("refuses the owner's Ready and accepts it once estimated", async () => {
    const id = await ticket();
    expect(() => ownerReady(id)).toThrowError(missing([id]));
    expect(() => ownerSetStatus(id)).toThrowError(missing([id]));
    expect(row(id).status).toBe('planning');
    expectOk(await estimate(id, ESTIMATE));
    ownerReady(id);
    expect(row(id).status).toBe('ready');
  });

  it('refuses an agent set_status Ready with the fix, and the estimate never stales readiness', async () => {
    allowAgentReady(h.server.runtime, 'RCP');
    const id = await ticket({ type: 'Bug', acceptance: ['Regression test: estimate.test.ts'] });
    expectOk(
      await h.call('set_checks', { id, checks: [{ text: 'Regression test: estimate.test.ts' }] }),
    );
    readinessPass(h.server.runtime, id, 'estimate-verifier');
    const error = expectToolError(
      await h.call('set_status', { id, status: 'ready' }),
      'validation',
    );
    expect(error.message).toBe(
      `Set estimate {build, review, land} in hours on ${id} with update_item, then move to Ready.`,
    );
    expect(error.details).toEqual({ reason: 'estimate_missing', tickets: [id] });
    const shape = lastShapeChange(h.server.runtime.db, id);
    const scope = scopeChangeSeq(h.server.runtime.db, id, null);
    expectOk(await estimate(id, ESTIMATE));
    expect(lastShapeChange(h.server.runtime.db, id)).toBe(shape);
    expect(scopeChangeSeq(h.server.runtime.db, id, null)).toBe(scope);
    // The readiness pass recorded before the estimate still lets the move through.
    expectOk(await h.call('set_status', { id, status: 'ready' }));
    expect(row(id).status).toBe('ready');
  });

  it('exempts grandfathered tickets and types outside Implementation and Bug', async () => {
    const inFlight = await ticket();
    sql().prepare('UPDATE items SET estimate_gate = 0 WHERE id = ?').run(inFlight);
    ownerReady(inFlight);
    expect(row(inFlight).status).toBe('ready');
    const design = await ticket({ type: 'Design' });
    expect(row(design).estimate_gate).toBe(0);
  });

  it('gates a ticket retyped to Implementation before Ready', async () => {
    const id = await ticket({ type: 'Design' });
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: row(id).version,
        type: 'Implementation',
      }),
    );
    expect(row(id).estimate_gate).toBe(1);
    expect(() => ownerReady(id)).toThrowError(missing([id]));
  });
});

describe('DKT-365 baseline and reads (FR-003, FR-008)', () => {
  it('keeps the first Ready estimate as the baseline and shows a re-estimate beside it', async () => {
    const id = await ticket({ estimate: ESTIMATE });
    let read = expectOk(await h.call('get_item', { id }));
    expect(read.structured.item).toMatchObject({
      estimate: { ...ESTIMATE, baseline: null },
    });
    expect(read.text).toMatch(/\n {2}estimate: build 0\.75 h · review 0\.5 h · land 0\.25 h \(by /);
    ownerReady(id);
    expect(JSON.parse(row(id).estimate_baseline!)).toEqual(ESTIMATE);
    expectOk(await estimate(id, { build: 0.75, review: 1, land: 0.25 }));
    expect(JSON.parse(row(id).estimate_baseline!)).toEqual(ESTIMATE);
    read = expectOk(await h.call('get_item', { id }));
    expect(read.structured.item).toMatchObject({
      estimate: { build: 0.75, review: 1, land: 0.25, baseline: ESTIMATE },
    });
    expect(read.text).toMatch(
      /estimate: build 0\.75 h · review 0\.5 h · land 0\.25 h \(re-estimated by .*: review 1 h\)/,
    );
    const context = expectOk(await h.call('get_context', { id }));
    expect(context.structured.context).toMatchObject({
      item: { estimate: { review: 1, baseline: ESTIMATE } },
    });
    expect(context.text.match(/estimate: /g)).toHaveLength(1);
    expect(context.text).toContain('re-estimated by');
  });

  it('shows no estimate line before one is set', async () => {
    const id = await ticket();
    const read = expectOk(await h.call('get_item', { id }));
    expect(read.structured.item).not.toHaveProperty('estimate');
    expect(read.text).not.toContain('estimate:');
  });
});

describe("DKT-365 an epic's Ready names its unestimated tickets", () => {
  async function declare(id: string, complete: boolean) {
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [
          { part: AGENT_KEY, change: 'change' },
          ...(complete ? [{ part: BUDGET, change: 'change' }] : []),
          // DKT-362: a changed budget part needs its decision record (K4).
          ...(complete ? [{ part: DECISION, change: 'change' }] : []),
        ],
        new_parts: complete
          ? [
              { key: BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
              { key: DECISION, paths: ['docs/decisions/*.md'] },
            ]
          : [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
      }),
    );
  }

  /** An approved, verified epic whose child then loses its estimate. */
  async function approvedEpic() {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Estimated epic',
          status: 'planning',
          outcome_md: 'A bounded result.',
          acceptance: ['The result is checked.'],
        }),
      ).structured.item as { id: string }
    ).id;
    const lead = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    for (const name of ['spec.md', 'plan.md'])
      expectOk(
        await h.call('put_document', {
          item_id: epic,
          name,
          kind: 'planning',
          content_text: `# ${name}`,
          run_id: lead,
        }),
      );
    const documents = sql()
      .prepare(
        `SELECT d.name, v.id AS document_version_id FROM documents d
         JOIN document_versions v ON v.document_id = d.id WHERE d.item_id = ? AND d.kind = 'planning'`,
      )
      .all(epic);
    const at = h.server.runtime.clock().toISOString();
    for (const kind of ['outcomes', 'set']) {
      sql()
        .prepare(
          `INSERT INTO decision_records
           (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, created_at, updated_at)
           VALUES (?, 'RCP', 'epic', ?, 'Planning approval', 'Approved by owner', 'owner', 'owner', ?, ?)`,
        )
        .run(`dec_${epic}_${kind}`, epic, at, at);
      sql()
        .prepare(
          `INSERT INTO questions (id, item_id, text, asked_by, answer, answered_at, created_at, updated_at)
           VALUES (?, ?, 'Planning approval?', 'planner', 'Yes', ?, ?, ?)`,
        )
        .run(`q_${epic}_${kind}`, epic, at, at, at);
      sql()
        .prepare(
          `INSERT INTO planning_approvals
           (id, epic_id, kind, question_id, documents_json, decision_id, approved_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `pap_${epic}_${kind}`,
          epic,
          kind,
          `q_${epic}_${kind}`,
          JSON.stringify(kind === 'set' ? documents : []),
          `dec_${epic}_${kind}`,
          at,
          at,
          at,
        );
    }
    const child = await ticket({ epic, estimate: ESTIMATE, shared: undefined });
    await declare(child, false);
    await declare(child, true);
    ownerReady(child);
    const verifier = expectOk(
      await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          // DKT-661: the child changes an agent file, so the pass answers it.
          text: `Checked.\nRule for ${child}: none needed, a fixture agent-file change`,
          readiness: 'pass',
          tickets: [child],
          run_id: verifier,
        },
        h.b,
      ),
    );
    expect(
      planningStepsOf(h.server.runtime.db, { id: epic }).every((s) => s.state === 'done'),
    ).toBe(true);
    // Reopen the epic and its ticket, and drop the ticket's estimate.
    fixtureStatusWrite(sql(), epic, 'planning');
    fixtureStatusWrite(sql(), child, 'planning');
    sql()
      .prepare('UPDATE items SET estimate = NULL, estimate_baseline = NULL WHERE id = ?')
      .run(child);
    return { epic, child };
  }

  it('names a held child before the owner can move its epic to Ready', async () => {
    const { epic, child } = await approvedEpic();
    expect(() => ownerReady(epic)).toThrowError(
      `Owner: ${child} is held in Planning by the owner. Open ${child} and use Clear pin`,
    );
    expect(() => ownerReady(child)).toThrowError(missing([child]));
    expectOk(await estimate(child, ESTIMATE));
    ownerReady(child);
    ownerReady(epic);
    expect(row(epic).status).toBe('ready');
  });

  it('keeps the epic and child in Planning when the child lacks an estimate', async () => {
    const { epic, child } = await approvedEpic();
    const config = { ...h.server.runtime.config, engineWrites: ['planning'] as const };
    expect(() =>
      h.server.runtime.write.run(
        { actor: OWNER_ACTOR, operation: 'test epic engine Ready', args: {} },
        (w) => {
          const seq = w.event({
            type: 'note.added',
            summary: 'Reconcile epic',
            item_id: epic,
            project_key: 'RCP',
          });
          return applyTransitions(w, [epic], { event_seq: seq }, w.now, config);
        },
      ),
    ).not.toThrow();
    expect(row(epic).status).toBe('planning');
    expect(row(child).status).toBe('planning');
  });

  it('names the missing estimate in workflow_state when a Ready epic holds an unestimated ticket', async () => {
    const { epic, child } = await approvedEpic();
    expectOk(await estimate(child, ESTIMATE));
    ownerReady(child);
    ownerReady(epic);
    // A ticket of the started epic that loses its estimate before Ready (for example a retype).
    fixtureStatusWrite(sql(), child, 'planning');
    sql()
      .prepare('UPDATE items SET estimate = NULL, estimate_baseline = NULL WHERE id = ?')
      .run(child);
    const config = { ...h.server.runtime.config, engineWrites: ['planning', 'build'] as const };
    const now = () => h.server.runtime.clock().toISOString();
    const held = evaluate(h.server.runtime.db, child, now(), { config });
    expect(held).toMatchObject({
      status: 'planning',
      substatus: 'drafting',
      next_owner: 'planner',
      blocking: ['estimate_missing'],
    });
    expect(held.next_action).toContain('estimate in hours on ' + child);
    const context = expectOk(await h.call('get_context', { id: child }));
    expect(context.text).toContain('estimate in hours on ' + child);
    expectOk(await estimate(child, ESTIMATE));
    expect(evaluate(h.server.runtime.db, child, now(), { config }).status).toBe('ready');
  });
});
