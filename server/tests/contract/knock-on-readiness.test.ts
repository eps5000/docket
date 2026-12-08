import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_KEY, AGENT_PATH } from '../fixtures/knock-on-files.js';
import { insertProject } from '../helpers.js';
import { ownerReady } from '../integration/harness.js';
import { BlockIndex } from '../../src/domain/model.js';
import { evaluateKnockOns } from '../../src/domain/knock-on-rules.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

const BUDGET = 'budget:skill:docket-worker--shared-parts';
let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function create(type: 'Epic' | 'Task', epic?: string) {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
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

async function declare(id: string, complete = false, register = false) {
  expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes: [
        { part: AGENT_KEY, change: 'change' },
        ...(complete ? [{ part: BUDGET, change: 'change' }] : []),
      ],
      ...(register
        ? {
            new_parts: complete
              ? [{ key: BUDGET, paths: ['skills/docket-worker/SKILL.md'] }]
              : [{ key: AGENT_KEY, paths: [AGENT_PATH] }],
          }
        : {}),
    }),
  );
}

describe('DKT-310 computed readiness', () => {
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
          text: 'Both corrected.',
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
        changes: [{ part: budget, change: 'change' }],
        new_parts: [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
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
          changes: [{ part: budget, change: 'change' }],
          new_parts: [{ key: budget, paths: ['server/tests/contract/token-budget.test.ts'] }],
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
