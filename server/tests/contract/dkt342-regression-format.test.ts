import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const sql = () => h.server.runtime.db.sqlite;
const testName = 'Regression test: server/tests/contract/dkt342-regression-format.test.ts';

beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(() => h.close());

async function bug() {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Bug',
        title: 'Regression evidence was recorded as prose',
        status: 'planning',
        outcome_md: 'The regression is checked.',
        acceptance: ['The defect stays fixed.', testName],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  const checks = expectOk(
    await h.call('set_checks', {
      id,
      checks: [
        { text: testName },
        { text: 'Merged build is verified', state: 'pass', evidence: 'Hosted CI passed' },
      ],
    }),
  ).structured.checks as { id: string; text: string }[];
  h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    h.server.runtime.services.items.ownerPatch(w, {
      id,
      expected_version: (
        sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }
      ).version,
      status: 'ready',
    }),
  );
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
    .run_id as string;
  return { id, run_id, check_id: checks.find((c) => c.text === testName)!.id };
}

describe('DKT-342 Bug regression evidence feedback', () => {
  it('rejects malformed passing evidence on update_check with the format, example and fix hint', async () => {
    const { id, run_id, check_id } = await bug();
    const result = expectToolError(
      await h.call('update_check', {
        id,
        check_id,
        state: 'pass',
        evidence: 'Passing with links to the failing and fixed builds',
        run_id,
      }),
      'validation',
    );
    expect(result.message).toContain('RED <sha>; GREEN <sha>');
    expect(result.message).toContain('RED 1234567; GREEN 89abcde');
    expect(result.message).toMatch(/replace|correct|use/i);
    expect(sql().prepare('SELECT state FROM agent_checks WHERE id = ?').get(check_id)).toEqual({
      state: 'todo',
    });
  });

  it.each(['existing', 'new'] as const)(
    'rejects malformed passing evidence through set_checks (%s regression check)',
    async (kind) => {
      const { id, run_id, check_id } = await bug();
      const result = expectToolError(
        await h.call('set_checks', {
          id,
          checks: [
            kind === 'existing'
              ? {
                  id: check_id,
                  state: 'pass',
                  evidence: 'Passing with links to the failing and fixed builds',
                }
              : {
                  text: testName,
                  state: 'pass',
                  evidence: 'Passing with links to the failing and fixed builds',
                },
          ],
          run_id,
        }),
        'validation',
      );
      expect(result.message).toContain('RED <sha>; GREEN <sha>');
      expect(sql().prepare('SELECT state FROM agent_checks WHERE id = ?').get(check_id)).toEqual({
        state: 'todo',
      });
    },
  );

  it('preserves the grandfathered Bug close path', async () => {
    const { id, run_id, check_id } = await bug();
    sql().prepare('UPDATE items SET regression_gate = 0 WHERE id = ?').run(id);
    expectOk(
      await h.call('update_check', {
        id,
        check_id,
        state: 'pass',
        evidence: 'Passing with links to the failing and fixed builds',
        run_id,
      }),
    );
    expectOk(
      await h.call('set_checks', {
        id,
        checks: [
          {
            id: check_id,
            state: 'pass',
            evidence: 'Passing with links to the failing and fixed builds',
          },
        ],
        run_id,
      }),
    );
    expectOk(await h.call('set_status', { id, status: 'done', run_id }));
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(id)).toEqual({
      status: 'done',
    });
  });

  it('sends an undecided owner checkpoint after a merged Bug with old prose evidence', async () => {
    const { id, run_id, check_id } = await bug();
    expectOk(
      await h.call('declare_human_review', {
        id,
        items: ['Owner confirms the fix.'],
        run_id,
      }),
    );
    sql()
      .prepare("UPDATE agent_checks SET state = 'pass', evidence = ? WHERE id = ?")
      .run('Passing with links to the failing and fixed builds', check_id);
    expectOk(
      await h.call('link_artifact', {
        id,
        kind: 'pr',
        label: 'Merged PR',
        state: 'merged',
        run_id,
      }),
    );
    const state = evaluate(h.server.runtime.db, id, h.server.clock.now().toISOString());
    expect(state.substatus).toBe('checkpoint');
    expect(state.next_owner).toBe('producer');
    expect(state.next_action).toMatch(/send a fresh review packet/);
    expectOk(
      await h.call('submit_packet', {
        id,
        run_id,
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version test.'],
        checked: [],
        estimate: '5 min',
        built_from_commit: 'a'.repeat(40),
      }),
    );
    expect(evaluate(h.server.runtime.db, id, h.server.clock.now().toISOString()).next_owner).toBe(
      'owner',
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(id)).toEqual({
      status: 'review',
    });
  });

  it('routes the GF-583 merged Bug to its regression gate, then Done after corrected evidence', async () => {
    const { id, run_id, check_id } = await bug();
    // Existing malformed evidence predates update_check validation, as in GF-583.
    sql()
      .prepare("UPDATE agent_checks SET state = 'pass', evidence = ? WHERE id = ?")
      .run('Passing with links to the failing and fixed builds', check_id);
    expectOk(
      await h.call('link_artifact', {
        id,
        kind: 'pr',
        label: 'Merged PR',
        state: 'merged',
        run_id,
      }),
    );
    const now = h.server.clock.now().toISOString();
    const state = evaluate(h.server.runtime.db, id, now);
    expect(state.next_action).toContain('RED <sha>; GREEN <sha>');
    expect(state.next_action).toContain('Regression test');
    expect(state.blocking).toContain('bug_regression_incomplete');
    expect(computeFacts(h.server.runtime.db, id, now).bug_regression_incomplete).toBe(true);
    expect(
      pageTicketFacts(h.server.runtime.db, [id]).get(id)?.facts.bug_regression_incomplete,
    ).toBe(true);

    expectOk(
      await h.call('update_check', {
        id,
        check_id,
        state: 'pass',
        evidence: 'RED 1234567; GREEN 89abcde',
        run_id,
      }),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(id)).toEqual({
      status: 'done',
    });
    expect(evaluate(h.server.runtime.db, id, now).substatus).toBe('delivered');
  });
});
