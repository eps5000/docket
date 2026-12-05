import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeFacts, factEvidence } from '../../src/domain/workflow/facts.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function epic(): Promise<string> {
  return (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Epic',
        title: 'Planning approval fixture',
        status: 'planning',
        outcome_md: 'Ship the approved outcome.',
        acceptance: ['The plan is approved.'],
      }),
    ).structured.item as { id: string }
  ).id;
}

function facts(id: string) {
  return computeFacts(h.server.runtime.db, id, h.server.runtime.clock().toISOString());
}

describe('DKT-258 planning approval records', () => {
  it('uses exact approved version pins when approval rows exist, while older epics keep their bridge', async () => {
    const older = await epic();
    const planned = await epic();
    const db = h.server.runtime.db.sqlite;
    const before = facts(older);
    expect(before.owner_outcomes_confirmed).toBe(true);
    expect(before.planning_set_submitted).toBe(false);

    for (const decision of ['dec_outcomes', 'dec_set']) {
      db.prepare(
        `INSERT INTO decision_records
          (id, project_key, scope_kind, scope_id, title, decision_md, authority, author, created_at, updated_at)
         VALUES (?, 'RCP', 'epic', ?, 'Planning approval', 'Approved by the owner', 'owner', 'owner', ?, ?)`,
      ).run(decision, planned, '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');
    }

    db.prepare(
      `INSERT INTO planning_approvals
        (id, epic_id, kind, documents_json, decision_id, approved_at, created_at, updated_at)
       VALUES (?, ?, 'outcomes', '[]', ?, ?, ?, ?),
              (?, ?, 'set', ?, ?, ?, ?, ?)`,
    ).run(
      'pap_outcomes', planned, 'dec_outcomes', '2026-12-04T00:00:00.000Z',
      '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z',
      'pap_set', planned,
      JSON.stringify([
        { name: 'spec.md', document_version_id: 'dv_spec_v1' },
        { name: 'plan.md', document_version_id: 'dv_plan_v2' },
        { name: 'prototype.html', document_version_id: 'dv_proto_v3' },
      ]),
      'dec_set', '2026-12-04T00:01:00.000Z',
      '2026-12-04T00:01:00.000Z', '2026-12-04T00:01:00.000Z',
    );

    const approved = facts(planned);
    expect(approved.owner_outcomes_confirmed).toBe(true);
    expect(approved.planning_set_submitted).toBe(true);
    expect(approved.planning_set_approved).toBe(true);
    expect(approved.approval_current).toBe(false);
    expect(factEvidence(h.server.runtime.db, planned, 'planning_set_approved')).toContain(
      'dv_plan_v2',
    );
    expect(facts(older).owner_outcomes_confirmed).toBe(before.owner_outcomes_confirmed);
  });
});
