import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requireItem } from '../../src/domain/model.js';
import { evaluate } from '../../src/domain/workflow/engine.js';
import { reconcileWorkflowBatch } from '../../src/jobs/workflow-reconcile.js';
import { expectOk, startHarness, type ContractHarness } from '../contract/harness.js';

describe('DKT-621 grandfathered epic reconciliation', () => {
  let h: ContractHarness;
  let id: string;
  const sql = () => h.server.runtime.db.sqlite;
  const status = () => requireItem(h.server.runtime.db, id).status;
  const events = () => sql().prepare('SELECT count(*) AS total FROM events').get();
  const scan = () => {
    // Isolate this epic from unrelated disagreements in the sample data.
    const { after } = sql()
      .prepare("SELECT coalesce(max(id), '') AS after FROM items WHERE id < ?")
      .get(id) as { after: string };
    return reconcileWorkflowBatch(h.server.runtime, { after, limit: 1 });
  };
  const state = () => {
    const { db, clock, config } = h.server.runtime;
    return evaluate(db, id, clock().toISOString(), { config });
  };

  beforeEach(async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
    id = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Legacy epic',
        }),
      ).structured.item as { id: string }
    ).id;
    sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(id);
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
  });
  afterEach(() => h.close());

  it('catches the same missed Build move as a workflow event', async () => {
    const child = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Implementation',
          title: 'Build work',
        }),
      ).structured.item as { id: string }
    ).id;
    sql().prepare("UPDATE items SET epic_id = ?, status = 'ready' WHERE id = ?").run(id, child);
    expectOk(await h.call('claim_lead', { id: child, agent_label: 'builder' }));
    expect(status()).toBe('progress');

    // Restore the stale parent status without replaying the claim.
    sql().prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(id);
    expect(state()).toMatchObject({
      status: 'progress',
      flags: { grandfathered: true, disagrees: true },
    });
    expect(scan().moved).toContainEqual({ id, from: 'ready', to: 'progress' });
    expect(status()).toBe('progress');
  });

  it('writes no events on two quiet passes', () => {
    expect(state().flags).toMatchObject({ grandfathered: true, disagrees: false });
    const before = events();
    for (let pass = 0; pass < 2; pass++) {
      expect(scan()).toMatchObject({ scanned: 1, moved: [] });
      expect(events()).toEqual(before);
    }
  });

  it('keeps Ready despite a historical Planning computation at cutover', () => {
    sql()
      .prepare(
        "INSERT INTO workflow_cutover_disagreements (item_id, stored_status, computed_status) VALUES (?, 'ready', 'planning')",
      )
      .run(id);
    sql()
      .prepare(
        "INSERT OR REPLACE INTO workflow_meta (key, value) VALUES ('cutover_disagreements_captured', ?)",
      )
      .run(h.server.runtime.clock().toISOString());
    expect(state().status).toBe('ready');
    const before = events();
    expect(scan().moved).toEqual([]);
    expect(status()).toBe('ready');
    expect(events()).toEqual(before);
  });
});
