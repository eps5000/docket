import { afterEach, describe, expect, it } from 'vitest';
import { OWNER_ACTOR } from '../../src/domain/write.js';
import { expectOk, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('DKT-146 Release review is reason based', () => {
  it('creates and closes a Release with no declared human review item over MCP', async () => {
    h = await startHarness();
    const epic = (
      expectOk(
        await h.call('create_item', {
          project: 'RCP',
          type: 'Epic',
          title: 'Straightforward release',
          status: 'planning',
          outcome_md: 'Ship a routine improvement.',
          shared: 'none',
        }),
      ).structured.item as { id: string }
    ).id;
    const db = h.server.runtime.db.sqlite;
    const release = (
      db
        .prepare(
          "SELECT id FROM items WHERE epic_id = ? AND type = 'Release' AND archived_at IS NULL",
        )
        .get(epic) as { id: string }
    ).id;
    expect(db.prepare('SELECT id FROM hr_items WHERE item_id = ?').all(release)).toEqual([]);

    // Satisfy the separate epic/postmortem and shared-change gates in this fixture.
    db.prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    const version = (
      db.prepare('SELECT version FROM items WHERE id = ?').get(epic) as { version: number }
    ).version;
    h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test.postmortem', args: {} },
      (w) =>
        h!.server.runtime.services.items.ownerPatch(w, {
          id: epic,
          expected_version: version,
          postmortem: {},
        }),
    );
    db.prepare("UPDATE items SET status = 'ready' WHERE id = ?").run(release);
    expectOk(await h.call('declare_shared_changes', { id: release, none: true }));
    const run_id = expectOk(await h.call('claim_lead', { id: release })).structured
      .run_id as string;
    const closed = expectOk(
      await h.call('set_status', {
        id: release,
        status: 'done',
        run_id,
        branch: 'eps5000/dkt-146-risk-review',
        changed_files: [],
      }),
    ).structured;
    expect((closed.item as { status: string }).status).toBe('done');
    expect(db.prepare('SELECT id FROM hr_items WHERE item_id = ?').all(release)).toEqual([]);
  });
});
