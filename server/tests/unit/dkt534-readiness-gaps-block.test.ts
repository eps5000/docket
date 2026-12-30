import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  expectOk,
  expectToolError,
  startHarness,
  type ContractHarness,
} from '../contract/harness.js';
import { computeFacts, pageTicketFacts } from '../../src/domain/workflow/facts.js';
import { evaluate } from '../../src/domain/workflow/engine.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'build' } });
});
afterEach(async () => h.close());

const sql = () => h.server.runtime.db.sqlite;

async function addedTicket(type: 'Bug' | 'Implementation') {
  const item = expectOk(
    await h.call('create_item', {
      project: 'RCP',
      type,
      title: `Mid-build ${type}`,
      epic: 'RCP-1',
      status: 'planning',
      outcome_md: 'Deliver the approved outcome.',
      acceptance:
        type === 'Bug'
          ? ['The approved outcome works.', 'Regression test: mid-build-bug.test.ts']
          : ['The approved outcome works.'],
      shared: 'none',
    }),
  ).structured.item as { id: string; version: number };
  expect(item).toMatchObject({ id: expect.any(String) });
  if (type === 'Bug')
    expectOk(
      await h.call('set_checks', {
        id: item.id,
        checks: [{ text: 'Regression test: mid-build-bug.test.ts' }],
      }),
    );
  return item.id;
}

function versionOf(id: string) {
  return (sql().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number })
    .version;
}

async function triage(id: string) {
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: versionOf(id),
      midflight_reason: 'planning_miss',
      midflight_note: 'The approved plan omitted this needed detail.',
    }),
  );
}

async function verifierRun() {
  const existing = sql()
    .prepare(
      "SELECT id FROM runs WHERE item_id = 'RCP-1' AND is_lead = 1 AND state IN ('open', 'needs_input', 'parked') LIMIT 1",
    )
    .get() as { id: string } | undefined;
  const lead =
    existing?.id ??
    (expectOk(await h.call('claim_lead', { id: 'RCP-1', agent_label: 'producer' })).structured
      .run_id as string);
  return expectOk(
    await h.call(
      'start_run',
      { id: 'RCP-1', parent_run_id: lead, agent_label: 'scope-verifier' },
      h.b,
    ),
  ).structured.run_id as string;
}

const status = (id: string) =>
  (sql().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;

describe('DKT-534 mid-flight readiness gaps', () => {
  it.each(['Implementation', 'Bug'] as const)(
    'holds %s until the verifier passes it',
    async (type) => {
      const id = await addedTicket(type);
      await triage(id);
      const run_id = await verifierRun();
      if (type === 'Implementation')
        expectOk(
          await h.call(
            'add_note',
            { id, run_id, text: 'Within scope.', scope: 'pass', scope_reasons: ['spirit'] },
            h.b,
          ),
        );
      const { db, clock } = h.server.runtime;
      function check(recorded: boolean, current: boolean, gaps: boolean) {
        const expected = {
          scope_passed: true,
          readiness_recorded: recorded,
          readiness_current: current,
          ...(recorded ? { readiness_failed: gaps } : {}),
        };
        expect(computeFacts(db, id, clock().toISOString())).toMatchObject(expected);
        expect(pageTicketFacts(db, [id]).get(id)?.facts).toMatchObject(expected);
      }
      expect(status(id)).toBe('ready');
      check(false, true, false);
      expectOk(
        await h.call(
          'add_note',
          { id, run_id, text: 'Missing edge case.', readiness: 'gaps' },
          h.b,
        ),
      );
      expect(status(id)).toBe('planning');
      check(true, false, true);
      const state = evaluate(db, id, clock().toISOString());
      expect(state).toMatchObject({
        substatus: 'readiness_check',
        next_owner: 'verifier',
        blocking: expect.arrayContaining(['readiness_failed']),
        next_action: expect.stringMatching(/Verifier:.*readiness.*gaps/),
      });
      expectToolError(
        await h.call('claim_lead', { id, agent_label: 'implementer' }),
        'epic_not_ready',
      );
      // A shape change makes the check stale but cannot resolve recorded gaps.
      expectOk(
        await h.call('update_item', {
          id,
          expected_version: versionOf(id),
          known_gaps: [
            { gap: 'Edge case', reason: 'Missing detail', settlement_plan: 'Add coverage' },
          ],
        }),
      );
      check(true, false, false);
      expectOk(
        await h.call('update_item', {
          id,
          expected_version: versionOf(id),
          known_gaps: [],
        }),
      );
      expect(status(id)).toBe('planning');
      expectOk(
        await h.call(
          'add_note',
          { id, run_id, text: 'Edge case covered.', readiness: 'pass' },
          h.b,
        ),
      );
      expect(status(id)).toBe('ready');
      check(true, true, false);
      expectOk(await h.call('claim_lead', { id, agent_label: 'implementer' }));
    },
  );
});
