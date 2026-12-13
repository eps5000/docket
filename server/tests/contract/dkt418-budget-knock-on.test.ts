import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requireItem } from '../../src/domain/model.js';
import { assertKnockOnsReady, knockOnsForReadiness } from '../../src/domain/readiness.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

const BUDGET = 'budget:skill:docket-coordinator';
const AGENT_FILE = 'agent_file:global/skill:docket-coordinator';
const DECISION = 'doc:global/docs/decisions/README.md#decision-records';
let h: ContractHarness;

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function ticket(note?: string, includeAgentFile = false) {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title: 'Edit coordinator skill budget',
        status: 'planning',
        outcome_md: 'A skill edit stays within the budget.',
        acceptance: ['The cap is measured.'],
      }),
    ).structured.item as { id: string }
  ).id;
  expectOk(
    await h.call('declare_shared_changes', {
      id,
      changes: [
        ...(includeAgentFile ? [{ part: AGENT_FILE, change: 'change' as const }] : []),
        { part: BUDGET, change: 'change', ...(note ? { note } : {}) },
      ],
      new_parts: [
        ...(includeAgentFile
          ? [{ key: AGENT_FILE, paths: ['skills/docket-coordinator/SKILL.md'] }]
          : []),
        { key: BUDGET, paths: ['skills/docket-coordinator/SKILL.md'] },
      ],
    }),
  );
  return id;
}

function readiness(id: string) {
  const db = h.server.runtime.db;
  const item = requireItem(db, id);
  return {
    result: knockOnsForReadiness(db, item),
    assert: () => assertKnockOnsReady(db, [item], 'readiness'),
  };
}

async function contextMissing(id: string) {
  const context = expectOk(await h.call('get_context', { id, budget: 'large' })).structured
    .context as {
    shared: { knock_on_check: { missing: { trigger: string; required: string }[] } };
  };
  return context.shared.knock_on_check.missing;
}

describe('DKT-418 skill budget decision knock-on', () => {
  it('does not require a decision record for an explicitly unchanged cap', async () => {
    // MCP notes are trimmed at input; case does not matter, and leading spaces are accepted.
    const id = await ticket('  CaP UnChAnGeD; core 3,586 -> 3,562 tokens', true);
    const check = readiness(id);
    expect(check.result.missing).not.toContainEqual(
      expect.objectContaining({ trigger: BUDGET, required: DECISION }),
    );
    expect(await contextMissing(id)).not.toContainEqual(
      expect.objectContaining({ trigger: BUDGET, required: DECISION }),
    );
    expect(check.assert).not.toThrow();
  });

  it.each([
    ['raised cap', 'cap raised from 3,600 to 3,700'],
    ['unmarked change', undefined],
    ['non-exact marker', 'cap unchangedness; no trustworthy measurement'],
  ])('requires a decision record for %s', async (_case, note) => {
    const id = await ticket(note);
    const check = readiness(id);
    expect(check.result.missing).toContainEqual(
      expect.objectContaining({ trigger: BUDGET, required: DECISION }),
    );
    expect(await contextMissing(id)).toContainEqual(
      expect.objectContaining({ trigger: BUDGET, required: DECISION }),
    );
    expect(check.assert).toThrow();
  });

  it('still requires K4 when one stored member row is unmarked', async () => {
    const id = await ticket('cap unchanged; core text trimmed');
    // Budget members are not accepted by the current public declaration schema.
    // Preserve the fail-closed rule if legacy data contains member rows.
    h.server.runtime.db.sqlite
      .prepare(
        `INSERT INTO item_shared_changes
         (id, item_id, part_key, change, note, declared_by, declared_at, member,
          design_impact, design_note, disputed, created_at, updated_at)
         SELECT ?, item_id, ?, change, NULL, declared_by, declared_at, ?,
                design_impact, design_note, disputed, created_at, updated_at
         FROM item_shared_changes WHERE item_id = ? AND part_key = ?`,
      )
      .run('isc_dkt418_mixed', `${BUDGET}.core`, 'core', id, BUDGET);
    const check = readiness(id);
    expect(check.result.missing).toContainEqual(
      expect.objectContaining({ trigger: BUDGET, required: DECISION }),
    );
    expect(check.assert).toThrow();
  });
});
