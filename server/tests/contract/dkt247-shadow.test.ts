import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FACT_NAMES, type FactName } from '@docket/shared';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { releaseGates } from '../../src/domain/release.js';
import type { ItemRow } from '../../src/domain/model.js';
import {
  compareReleaseGateFacts,
  recordShadowMismatch,
  shadowCompare,
  shadowDiagnosticCount,
  shadowProblems,
} from '../../src/domain/workflow/shadow.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

describe('DKT-247 shadow comparison', () => {
  it('records one agent-routed problem for repeated planning mismatches', async () => {
    const id = (
      expectOk(
        await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Shadow planning' }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    db.sqlite.prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(id);
    const now = h.server.runtime.clock().toISOString();
    const state = evaluate(db, id, now, { config: h.server.runtime.config });
    const mismatch = shadowCompare(
      db,
      id,
      now,
      { ...state, substatus: 'clarify' },
      { config: h.server.runtime.config },
    );
    expect(mismatch?.field).toBe('planning_substatus');
    recordShadowMismatch(db, id, 'RCP', now, mismatch);
    recordShadowMismatch(db, id, 'RCP', now, mismatch);
    expect(shadowDiagnosticCount(db)).toBe(1);
    expect(shadowProblems(db, 'RCP')).toEqual([
      expect.objectContaining({
        kind: 'workflow_shadow_mismatch',
        item_id: id,
        reached_you: null,
        explanation: expect.objectContaining({ who: 'agent' }),
      }),
    ]);
    db.sqlite.prepare('DELETE FROM items WHERE id = ?').run(id);
    expect(shadowDiagnosticCount(db)).toBe(0);
  });

  it('skips start and release comparisons for an epic grandfathered at go-live', async () => {
    const id = (
      expectOk(await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'Old release' }))
        .structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    db.sqlite.prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    db.sqlite.prepare("UPDATE items SET status = 'review' WHERE id = ?").run(id);
    const now = h.server.runtime.clock().toISOString();
    const state = evaluate(db, id, now, { config: h.server.runtime.config });
    expect(shadowCompare(db, id, now, state, { config: h.server.runtime.config })).toBeNull();
    db.sqlite.prepare("UPDATE items SET status = 'planning' WHERE id = ?").run(id);
    expect(
      shadowCompare(
        db,
        id,
        now,
        { ...state, substatus: 'clarify' },
        { config: h.server.runtime.config },
      ),
    ).toBeNull();
  });

  it('compares the legacy epic-start gate when not grandfathered', async () => {
    const epic = (
      expectOk(await h.call('create_item', { project: 'RCP', type: 'Epic', title: 'New workflow' }))
        .structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(epic);
    const state = evaluate(db, epic, now, { config: h.server.runtime.config });
    expect(
      shadowCompare(
        db,
        epic,
        now,
        { ...state, status: 'planning' },
        { config: h.server.runtime.config },
      )?.field,
    ).toBe('epic_start');
  });

  it('compares matching release gates without treating owner acceptance as a gate', () => {
    const facts = Object.fromEntries(FACT_NAMES.map((name) => [name, false])) as Record<
      FactName,
      boolean
    >;
    for (const name of [
      'all_build_tickets_done',
      'open_bugs_none',
      'midflight_reasons_set',
      'resources_cleared',
      'postmortem_recorded',
    ] as const)
      facts[name] = true;
    expect(facts.owner_accepted).toBe(false);
    expect(compareReleaseGateFacts([], facts)).toBeNull();
    expect(compareReleaseGateFacts([], facts, false)).toBeNull();
    facts.all_build_tickets_done = false;
    facts.open_bugs_none = false;
    expect(compareReleaseGateFacts([{ gate: 'open_bugs', items: ['RCP-10'] }], facts)).toBeNull();
    facts.all_build_tickets_done = true;
    facts.open_bugs_none = true;
    facts.resources_cleared = false;
    expect(compareReleaseGateFacts([], facts)).toMatchObject({
      field: 'release_gate',
      legacy: 'resources_remaining:clear',
      engine: 'resources_cleared:blocked',
    });
  });

  it('does not call a clear Review gate blocked while owner acceptance is pending', async () => {
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Review awaiting owner',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db;
    const now = h.server.runtime.clock().toISOString();
    db.sqlite.prepare("UPDATE items SET status = 'review' WHERE id = ?").run(epic);
    db.sqlite
      .prepare(
        "INSERT INTO epic_postmortems (epic_id, project_key, midflight_summary, signals, planning_miss_answers, set_by, created_at, updated_at) VALUES (?, 'RCP', '{\"counts\":{},\"planning_misses\":[]}', '{}', '[]', 'producer', ?, ?)",
      )
      .run(epic, now, now);
    const item = db.sqlite
      .prepare('SELECT id, epic_id, type FROM items WHERE id = ?')
      .get(epic) as Pick<ItemRow, 'id' | 'epic_id' | 'type'>;
    expect(releaseGates(db, h.server.runtime.config, item)).toEqual([]);
    const state = evaluate(db, epic, now, { config: h.server.runtime.config });
    expect(state.status).not.toBe('done');
    expect(shadowCompare(db, epic, now, state, { config: h.server.runtime.config })).toBeNull();
  });
});
