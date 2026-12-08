import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
const db = () => h.server.runtime.db.sqlite;
const status = (id: string) =>
  (db().prepare('SELECT status FROM items WHERE id = ?').get(id) as { status: string }).status;
const version = (id: string) =>
  (db().prepare('SELECT version FROM items WHERE id = ?').get(id) as { version: number }).version;

beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

async function bug() {
  const id = (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Bug',
        title: 'A reproducible defect',
        status: 'planning',
        outcome_md: 'The defect no longer occurs.',
        acceptance: ['The defect stays fixed.'],
        shared: 'none',
      }),
    ).structured.item as { id: string }
  ).id;
  return id;
}

async function declareTest(id: string, name = 'server/tests/bug.test.ts') {
  expectOk(
    await h.call('update_item', {
      id,
      expected_version: version(id),
      acceptance: ['The defect stays fixed.', `Regression test: ${name}`],
    }),
  );
  expectOk(await h.call('set_checks', { id, checks: [{ text: `Regression test: ${name}` }] }));
}

async function start(id: string) {
  await ownerMove(id, 'ready');
  const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
    .run_id as string;
  return run_id;
}

function ownerMove(id: string, status: 'ready' | 'done', approve_gaps = false) {
  return h.server.runtime.write.run({ actor: OWNER_ACTOR, operation: 'test', args: {} }, (w) =>
    status === 'ready'
      ? h.server.runtime.services.items.ownerPatch(w, {
          id,
          expected_version: version(id),
          status,
          ...(approve_gaps ? { approve_gaps: true as const } : {}),
        })
      : h.server.runtime.services.items.setStatus(w, { id, status }),
  );
}

describe('DKT-328 Bug regression gate', () => {
  it('refuses Ready until a named regression check exists', async () => {
    const id = await bug();
    expect(() => ownerMove(id, 'ready')).toThrow(/Regression test/);
    expect(status(id)).toBe('planning');
    await declareTest(id);
    await ownerMove(id, 'ready');
  });

  it('refuses Ready when only the check names a test but acceptance does not', async () => {
    const id = await bug();
    expectOk(
      await h.call('set_checks', { id, checks: [{ text: 'Regression test: bug.test.ts' }] }),
    );
    expect(() => ownerMove(id, 'ready')).toThrow(/acceptance/);
    expect(status(id)).toBe('planning');
  });

  it('refuses Done until the declared test has distinct RED and GREEN commits', async () => {
    const id = await bug();
    await declareTest(id);
    const run_id = await start(id);
    const error = expectToolError(
      await h.call('set_status', { id, status: 'done', run_id }),
      'validation',
    );
    expect(error.message).toContain('RED');
    expect(status(id)).toBe('progress');
  });

  it('closes with a named test and fail-before/pass-after commits', async () => {
    const id = await bug();
    await declareTest(id);
    const run_id = await start(id);
    const check = db().prepare('SELECT id FROM agent_checks WHERE item_id = ?').get(id) as {
      id: string;
    };
    expectOk(
      await h.call('update_check', {
        id,
        check_id: check.id,
        state: 'pass',
        evidence: 'RED 1234567; GREEN 89abcde',
        run_id,
      }),
    );
    expectOk(await h.call('set_status', { id, status: 'done', run_id }));
    expect(status(id)).toBe('done');
  });

  it('rejects the same commit for RED and GREEN', async () => {
    const id = await bug();
    await declareTest(id);
    const run_id = await start(id);
    const check = db().prepare('SELECT id FROM agent_checks WHERE item_id = ?').get(id) as {
      id: string;
    };
    expectOk(
      await h.call('update_check', {
        id,
        check_id: check.id,
        state: 'pass',
        evidence: 'RED 1234567; GREEN 1234567',
        run_id,
      }),
    );
    expectToolError(await h.call('set_status', { id, status: 'done', run_id }), 'validation');
    expect(status(id)).toBe('progress');
  });

  it('accepts a typed no-automated-test gap with reason and process fix', async () => {
    const id = await bug();
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [
          {
            gap: 'no automated test: planning error; process fix: add a planning review checklist',
          },
        ],
      }),
    );
    expect(() => ownerMove(id, 'ready')).toThrow(/known gap/);
    await ownerMove(id, 'ready', true);
    expect(status(id)).toBe('ready');
    const run_id = expectOk(await h.call('claim_lead', { id, agent_label: 'bug-fixer' })).structured
      .run_id as string;
    expectOk(await h.call('set_status', { id, status: 'done', run_id }));
    expect(status(id)).toBe('done');
  });

  it('does not accept an approved gap without a process fix', async () => {
    const id = await bug();
    expectOk(
      await h.call('update_item', {
        id,
        expected_version: version(id),
        known_gaps: [{ gap: 'no automated test: planning error' }],
      }),
    );
    expect(() => ownerMove(id, 'ready', true)).toThrow(/Regression test/);
    expect(status(id)).toBe('planning');
  });

  it('does not interrupt a Bug already past Ready at rollout', async () => {
    const id = await bug();
    // Migration 0059 leaves existing post-Ready Bugs with regression_gate = 0.
    db().prepare("UPDATE items SET status = 'progress', regression_gate = 0 WHERE id = ?").run(id);
    expectOk(await h.call('set_status', { id, status: 'done' }));
    expect(status(id)).toBe('done');
  });

  it('migration gates pre-Ready Bugs and grandfathers Bugs already in progress', async () => {
    const planning = await bug();
    const progress = await bug();
    db()
      .prepare("UPDATE items SET status = 'progress', regression_gate = 0 WHERE id = ?")
      .run(progress);
    db().prepare('UPDATE items SET regression_gate = 0 WHERE id = ?').run(planning);
    const migration = readFileSync(
      new URL('../../src/db/migrations/0059_bug_regression_gate.sql', import.meta.url),
      'utf8',
    );
    db().exec(migration.split('--> statement-breakpoint')[1]!);
    const gated = (id: string) =>
      (
        db().prepare('SELECT regression_gate FROM items WHERE id = ?').get(id) as {
          regression_gate: number;
        }
      ).regression_gate;
    expect(gated(planning)).toBe(1);
    expect(gated(progress)).toBe(0);
    expect(() => ownerMove(planning, 'ready')).toThrow(/Regression test/);
    expectOk(await h.call('set_status', { id: progress, status: 'done' }));
  });
});
