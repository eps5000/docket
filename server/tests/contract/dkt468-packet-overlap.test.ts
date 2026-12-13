import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownerReady } from '../integration/harness.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(async () => {
  await h.close();
});

const sql = () => h.server.runtime.db.sqlite;
const create = async (type: 'Epic' | 'Implementation', title: string, epic?: string) =>
  (
    expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type,
        title,
        status: 'planning',
        outcome_md: title,
        acceptance: ['The behavior is verified.'],
        ...(epic ? { epic } : {}),
        ...(type === 'Implementation' ? { shared: 'none' } : {}),
      }),
    ).structured.item as { id: string }
  ).id;
const overlap = (a: string, b: string) =>
  sql()
    .prepare(
      "SELECT state, link_id FROM part_overlaps WHERE ((item_a = ? AND item_b = ?) OR (item_a = ? AND item_b = ?)) AND state <> 'resolved'",
    )
    .get(a, b, b, a);
const blockers = (id: string) =>
  sql().prepare("SELECT from_id FROM links WHERE to_id = ? AND type = 'blocks'").all(id) as {
    from_id: string;
  }[];
const ready = (id: string) => ownerReady(h.server.runtime, id);

describe('DKT-468 historical files do not hold pending work', () => {
  it('keeps an epic packet as evidence without creating active changes or overlap links', async () => {
    const epic = await create('Epic', 'Completed release');
    const child = await create('Implementation', 'Merged build', epic);
    const epicRun = expectOk(await h.call('claim_lead', { id: epic })).structured.run_id as string;
    // A completed build graph is the release precondition; no child is changing these files now.
    sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
    sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(child);

    const first = await create('Implementation', 'Working on one shared model');
    expectOk(
      await h.call('declare_shared_changes', {
        id: first,
        changes: [{ part: 'model:PacketHistoryA', change: 'change' }],
        new_parts: [
          { key: 'model:PacketHistoryA', paths: ['src/packet-history-a.ts'] },
          { key: 'model:PacketHistoryB', paths: ['src/packet-history-b.ts'] },
        ],
      }),
    );
    ready(first);
    expectOk(await h.call('claim_lead', { id: first }));
    expectOk(
      await h.call('declare_human_review', {
        id: epic,
        run_id: epicRun,
        items: ['Judge the completed release.'],
      }),
    );
    const packet = expectOk(
      await h.call('submit_packet', {
        id: epic,
        run_id: epicRun,
        built_from_commit: 'a'.repeat(40),
        estimate: '5 min',
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version fixture.'],
        checked: [],
        changed_files: ['src/packet-history-a.ts', 'src/packet-history-b.ts'],
      }),
    ).structured;
    expect(packet).not.toHaveProperty('held_undeclared');
    expect(sql().prepare('SELECT changed_files FROM packets WHERE item_id = ?').get(epic)).toEqual({
      changed_files: JSON.stringify(['src/packet-history-a.ts', 'src/packet-history-b.ts']),
    });
    expect(
      sql().prepare('SELECT part_key FROM item_shared_changes WHERE item_id = ?').all(epic),
    ).toEqual([]);
    expect(overlap(epic, first)).toBeUndefined();
    expect(blockers(first)).toEqual([]);

    const later = await create('Implementation', 'Working on another shared model');
    expectOk(
      await h.call('declare_shared_changes', {
        id: later,
        changes: [{ part: 'model:PacketHistoryB', change: 'change' }],
      }),
    );
    ready(later);
    expectOk(await h.call('claim_lead', { id: later }));
    expect(overlap(epic, later)).toBeUndefined();
    expect(blockers(later)).toEqual([]);
  });

  it('still sequences two claimed tickets with pending edits to the same model', async () => {
    const first = await create('Implementation', 'First pending editor');
    expectOk(
      await h.call('declare_shared_changes', {
        id: first,
        changes: [{ part: 'model:PendingEditor', change: 'change' }],
        new_parts: [{ key: 'model:PendingEditor', paths: ['src/pending-editor.ts'] }],
      }),
    );
    ready(first);
    expectOk(await h.call('claim_lead', { id: first }));
    const second = await create('Implementation', 'Second pending editor');
    expectOk(
      await h.call('declare_shared_changes', {
        id: second,
        changes: [{ part: 'model:PendingEditor', change: 'change' }],
      }),
    );
    ready(second);
    expectToolError(await h.call('claim_lead', { id: second }, h.b), 'seam_conflict');
    expect(overlap(first, second)).toMatchObject({
      state: 'sequenced',
      link_id: expect.any(String),
    });
    expect(blockers(second)).toEqual([{ from_id: first }]);
  });
});
