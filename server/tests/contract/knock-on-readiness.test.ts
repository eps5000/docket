import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
import { insertProject } from '../helpers.js';
import { ownerReady } from '../integration/harness.js';
import { BlockIndex } from '../../src/domain/model.js';
import { evaluateKnockOns } from '../../src/domain/knock-on-rules.js';
import { assertEpicTicketKnockOnsReady, knockOnsForReadiness } from '../../src/domain/readiness.js';
import { planningStepsOf } from '../../src/domain/epic-planning.js';
import { applyTransitions } from '../../src/domain/workflow/transitions.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { fixtureStatusWrite } from '../../src/domain/workflow/fixture-status-write.js';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { requireItem } from '../../src/domain/model.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

const BUDGET = 'budget:skill:docket-worker--shared-parts';
const DECISION = 'doc:global/docs/decisions/README.md#decision-records';
let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function create(type: 'Epic' | 'Task', epic?: string, project = 'RCP') {
  return (
    expectOk(
      await h.call('create_item', {
        project,
        type,
        title: `Knock-on ${type}`,
        status: 'planning',
        outcome_md: 'A bounded result.',
        acceptance: ['The result is checked.'],
        ...(epic ? { epic } : {}),
      }),
    ).structured.item as { id: string }
  ).id;
}

async function verifierPass(id: string) {
  const lead = expectOk(await h.call('claim_lead', { id, agent_label: 'producer' })).structured
    .run_id as string;
  const check = expectOk(
    await h.call('start_run', { id, parent_run_id: lead, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  expectOk(
    await h.call(
      'add_note',
      // DKT-661: a fixture's rule change is answered in the pass.
      {
        id,
        text: `Mapping checked.\nRule for ${id}: none needed, a fixture agent-file change`,
        readiness: 'pass',
        run_id: check,
      },
      h.b,
    ),
  );
}

/** An approved, independently verified epic; remove a declaration directly to isolate its final Ready gate. */
async function approvedEpic() {
  const epic = await create('Epic');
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
  const child = await create('Task', epic);
  await declare(child, false, true);
  await declare(child, true, true);
  ownerReady(h.server.runtime, child);
  const verifier = expectOk(
    await h.call('start_run', { id: epic, parent_run_id: lead, agent_label: 'verifier' }, h.b),
  ).structured.run_id as string;
  expectOk(
    await h.call(
      'add_note',
      {
        id: epic,
        text: `Current planning checked.\nRule for ${child}: none needed, a fixture agent-file change`,
        readiness: 'pass',
        tickets: [child],
        run_id: verifier,
      },
      h.b,
    ),
  );
  expect(planningStepsOf(h.server.runtime.db, { id: epic }).map((step) => step.state)).toEqual([
    'done',
    'done',
    'done',
    'done',
  ]);
  // Reopen the approved epic without changing its planning evidence.
  fixtureStatusWrite(sql(), epic, 'planning');
  expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
    status: 'planning',
  });
  return { epic, child };
}

function removeBudget(child: string) {
  sql()
    .prepare('DELETE FROM item_shared_changes WHERE item_id = ? AND part_key = ?')
    .run(child, BUDGET);
}

function ownerEpicReady(epic: string, override_reason?: string) {
  const version = (
    sql().prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
  ).version;
  return h.server.runtime.write.run(
    { actor: OWNER_ACTOR, operation: 'test epic Ready', args: {} },
    (w) =>
      h.server.runtime.services.items.ownerPatch(w, {
        id: epic,
        expected_version: version,
        status: 'ready',
        ...(override_reason ? { override_reason } : {}),
      }),
  );
}

async function declare(id: string, complete = false, register = false) {
  expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes: [
        { part: AGENT_KEY, change: 'change' },
        ...(complete ? [{ part: BUDGET, change: 'change' }] : []),
        ...(complete ? [{ part: DECISION, change: 'change' }] : []),
      ],
      ...(register
        ? {
            new_parts: complete
              ? [
                  { key: BUDGET, paths: ['skills/docket-worker/SKILL.md'] },
                  { key: DECISION, paths: ['docs/decisions/*.md'] },
                ]
              : [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
          }
        : {}),
    }),
  );
}

describe('DKT-310 computed readiness', () => {
  it('shows K1 through K4 in one context and one readiness refusal', async () => {
    const id = await create('Task');
    const tool = 'tool:get_context';
    const toolBudget = 'budget:tool-list';
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [{ part: tool, change: 'change' }],
        new_parts: [
          { key: tool, paths: ['server/src/mcp/tools/read.ts'] },
          { key: toolBudget, paths: ['server/tests/contract/token-budget.test.ts'] },
        ],
      }),
    );
    const context = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as {
      shared: { knock_on_check: { missing: { trigger: string; required: string }[] } };
    };
    expect(context.shared.knock_on_check.missing).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ trigger: tool, required: toolBudget }),
        expect.objectContaining({ trigger: toolBudget, required: DECISION }),
      ]),
    );
    const lead = expectOk(await h.call('claim_lead', { id, agent_label: 'producer' })).structured
      .run_id as string;
    const verifier = expectOk(
      await h.call('start_run', { id, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const refused = expectToolError(
      await h.call(
        'add_note',
        { id, text: 'Checking all knock-ons.', readiness: 'pass', run_id: verifier },
        h.b,
      ),
      'validation',
    );
    expect(refused.details?.knock_on_tickets).toEqual([
      expect.objectContaining({
        check: expect.objectContaining({
          missing: expect.arrayContaining([
            expect.objectContaining({ trigger: toolBudget, required: DECISION }),
          ]),
        }),
      }),
    ]);
  });

  it('reports a legacy migration group as unmapped without blocking verifier pass or Ready', async () => {
    insertProject(h.server.runtime.db, 'DKT');
    const id = await create('Task', undefined, 'DKT');
    const legacy = 'file:dkt-owner-grants-backend';
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [{ part: legacy, change: 'change' }],
        new_parts: [
          {
            key: legacy,
            paths: ['server/src/db/migrations/0036_owner_grants.sql', 'server/src/db/schema.ts'],
          },
        ],
      }),
    );
    const context = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as {
      shared: { knock_on_check: { state: string; unmapped: string[]; missing: unknown[] } };
    };
    expect(context.shared.knock_on_check).toMatchObject({
      state: 'mapping_needed',
      unmapped: [legacy],
      missing: [],
    });
    expect({ ...context.shared.knock_on_check, runtime: 'pending' }).toEqual(
      knockOnsForReadiness(h.server.runtime.db, requireItem(h.server.runtime.db, id)),
    );
    await verifierPass(id);
    ownerReady(h.server.runtime, id);
  });

  it('refuses a known missing counterpart while reporting an unrelated unmapped declaration', async () => {
    const id = await create('Task');
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [
          { part: AGENT_KEY, change: 'change' },
          { part: 'workflow:RCP', change: 'change' },
        ],
        new_parts: [{ key: AGENT_KEY, paths: [AGENT_PATH] }, { key: 'workflow:RCP' }],
      }),
    );
    const lead = expectOk(await h.call('claim_lead', { id, agent_label: 'producer' })).structured
      .run_id as string;
    const check = expectOk(
      await h.call('start_run', { id, parent_run_id: lead, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const refused = expectToolError(
      await h.call(
        'add_note',
        { id, text: 'Missing budget.', readiness: 'pass', run_id: check },
        h.b,
      ),
      'validation',
    );
    expect(refused.message).toContain(BUDGET);
    expect(refused.message).not.toContain('workflow:RCP');
    expect(refused.details?.knock_on_tickets).toEqual([
      expect.objectContaining({ check: expect.objectContaining({ unmapped: ['workflow:RCP'] }) }),
    ]);
  });

  it('reports non-DKT migration and Workflow mappings without a permanent Ready refusal', async () => {
    const id = await create('Task');
    const migration = 'file:server/src/db/migrations/0036_owner_grants.sql';
    expectOk(
      await h.call('declare_shared_changes', {
        id,
        changes: [
          { part: migration, change: 'change' },
          { part: 'workflow:RCP', change: 'change' },
        ],
        new_parts: [
          { key: migration, paths: ['server/src/db/migrations/0036_owner_grants.sql'] },
          { key: 'workflow:RCP' },
        ],
      }),
    );
    const context = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
      .context as {
      shared: { knock_on_check: { state: string; unmapped: string[]; missing: unknown[] } };
    };
    expect(context.shared.knock_on_check).toMatchObject({ state: 'mapping_needed', missing: [] });
    expect(context.shared.knock_on_check.unmapped).toEqual([migration, 'workflow:RCP']);
    await verifierPass(id);
    ownerReady(h.server.runtime, id);
  });

  it('leaves done, in-progress, and review children out of an epic Ready check', async () => {
    const epic = await create('Epic');
    const child = await create('Task', epic);
    await declare(child, false, true);
    for (const state of ['done', 'progress', 'review']) {
      fixtureStatusWrite(sql(), child, state);
      expect(() => assertEpicTicketKnockOnsReady(h.server.runtime.db, epic)).not.toThrow();
    }
    fixtureStatusWrite(sql(), child, 'ready');
    expect(() => assertEpicTicketKnockOnsReady(h.server.runtime.db, epic)).toThrow();
  });

  it('guards the owner epic Ready path and audits its explicit override', async () => {
    const { epic, child } = await approvedEpic();
    removeBudget(child);
    expect(() => ownerEpicReady(epic)).toThrowError(
      expect.objectContaining({ code: 'not_declared' }),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
      status: 'planning',
    });
    ownerEpicReady(epic, 'Owner accepts the missing child budget.');
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
      status: 'ready',
    });
    const audit = sql()
      .prepare(
        "SELECT data FROM events WHERE item_id = ? AND type = 'item.status_changed' ORDER BY seq DESC LIMIT 1",
      )
      .get(epic) as { data: string };
    expect(audit.data).toContain('Owner accepts the missing child budget.');
  });

  it('guards the engine epic Planning-to-Ready path in the same transaction', async () => {
    const { epic, child } = await approvedEpic();
    removeBudget(child);
    const config = { ...h.server.runtime.config, engineWrites: ['planning'] as const };
    expect(
      evaluate(h.server.runtime.db, epic, h.server.runtime.clock().toISOString(), { config })
        .status,
    ).toBe('ready');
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
    ).toThrowError(expect.objectContaining({ code: 'not_declared' }));
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(epic)).toMatchObject({
      status: 'planning',
    });
  });
  it('reserves bounded output for an unmapped key before missing rows', () => {
    const check = evaluateKnockOns({
      declared: ['workflow:DKT', 'tool:unmapped_tool'],
      registeredMigrationParts: [],
      limit: 3,
    });
    expect(check.state).toBe('mapping_needed');
    expect(check.unmapped).toEqual(['tool:unmapped_tool']);
    expect(check.missing).toHaveLength(2);
    expect(check.shown).toBe(3);
    expect(check.total_missing).toBeGreaterThan(3);
  });

  it('refuses a multi-ticket verifier pass atomically and names each missing knock-on', async () => {
    const epic = await create('Epic');
    const first = await create('Task', epic);
    const second = await create('Task', epic);
    await declare(first, false, true);
    await declare(second);
    const context = expectOk(await h.call('get_context', { id: first, budget: 'large' })).structured
      .context as { shared: { knock_on_check: { missing: { required: string }[] } } };
    expect(context.shared.knock_on_check.missing.map((row) => row.required)).toContain(BUDGET);
    const producer = expectOk(await h.call('claim_lead', { id: epic, agent_label: 'producer' }))
      .structured.run_id as string;
    const verifier = expectOk(
      await h.call(
        'start_run',
        { id: epic, parent_run_id: producer, agent_label: 'verifier' },
        h.b,
      ),
    ).structured.run_id as string;
    const refused = expectToolError(
      await h.call(
        'add_note',
        {
          id: epic,
          text: 'Both checked.',
          readiness: 'pass',
          tickets: [first, second],
          run_id: verifier,
        },
        h.b,
      ),
      'validation',
    );
    expect(refused.message).toContain(first);
    expect(refused.message).toContain(second);
    expect(refused.message).toContain(BUDGET);
    expect(
      h.server.runtime.db.sqlite
        .prepare('SELECT count(*) AS n FROM readiness_results WHERE note_item_id = ?')
        .get(epic),
    ).toEqual({ n: 0 });
    await declare(first, true, true);
    await declare(second, true);
    expectOk(
      await h.call(
        'add_note',
        {
          id: epic,
          text: `Both corrected.\nRule for ${first}: none needed, a fixture agent-file change\nRule for ${second}: none needed, a fixture agent-file change`,
          readiness: 'pass',
          tickets: [first, second],
          run_id: verifier,
        },
        h.b,
      ),
    );
  });

  it('still finds an in-flight cross-project global budget peer', async () => {
    insertProject(h.server.runtime.db, 'ALT');
    const first = await create('Task');
    const second = (
      expectOk(
        await h.call('create_item', {
          project: 'ALT',
          type: 'Task',
          title: 'Other project',
          status: 'planning',
        }),
      ).structured.item as { id: string }
    ).id;
    const budget = 'budget:tool-list';
    expectOk(
      await h.call('declare_shared_changes', {
        id: first,
        changes: [
          { part: budget, change: 'change' },
          { part: DECISION, change: 'change' },
        ],
        new_parts: [
          { key: budget, paths: ['server/tests/contract/token-budget.test.ts'] },
          { key: DECISION, paths: ['docs/decisions/*.md'] },
        ],
      }),
    );
    expectOk(await h.call('declare_shared_changes', { id: second, none: true }));
    ownerReady(h.server.runtime, first, second);
    expectOk(await h.call('claim_lead', { id: first }, h.a));
    h.server.clock.advance(1000);
    expectOk(await h.call('claim_lead', { id: second }, h.b));
    expectOk(
      await h.call(
        'declare_shared_changes',
        {
          id: second,
          changes: [
            { part: budget, change: 'change' },
            { part: DECISION, change: 'change' },
          ],
          new_parts: [
            { key: budget, paths: ['server/tests/contract/token-budget.test.ts'] },
            { key: DECISION, paths: ['docs/decisions/*.md'] },
          ],
        },
        h.b,
      ),
    );
    const shared = (
      expectOk(await h.call('get_context', { id: second, budget: 'large' })).structured.context as {
        shared: { overlapping: { id: string }[] };
      }
    ).shared;
    expect(shared.overlapping.map((peer) => peer.id)).toContain(first);
    expect(new BlockIndex(h.server.runtime.db, second).state(second).blocked_by).toContain(first);
  });
});
