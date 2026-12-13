import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ownerReady } from '../integration/harness.js';
import { classifyLegacyOverlapsOnce } from '../../src/jobs/sweeper.js';
import { expectOk, expectToolError, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness;
beforeEach(async () => {
  h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'planning,build,release' } });
});
afterEach(async () => {
  vi.restoreAllMocks();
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
  it.each(['agents_resolve', 'ask_shared_data', 'ask_every'])(
    'keeps an epic packet as evidence without creating active changes or overlap links (%s)',
    async (mode) => {
      sql().prepare('UPDATE projects SET overlap_handling = ? WHERE key = ?').run(mode, 'RCP');
      const epic = await create('Epic', 'Completed release');
      const child = await create('Implementation', 'Merged build', epic);
      const epicRun = expectOk(await h.call('claim_lead', { id: epic })).structured
        .run_id as string;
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
      expect(
        sql().prepare('SELECT changed_files FROM packets WHERE item_id = ?').get(epic),
      ).toEqual({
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
    },
  );

  it.each(['review', 'progress'] as const)(
    'clears stored Docket epic history and its links while the epic is %s',
    async (status) => {
      const epic = await create('Epic', 'Historical release packet');
      const child = await create('Implementation', 'Finished build', epic);
      const epicRun = expectOk(await h.call('claim_lead', { id: epic })).structured
        .run_id as string;
      sql().prepare('INSERT INTO workflow_grandfathered (epic_id) VALUES (?)').run(epic);
      sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(epic);
      sql().prepare("UPDATE items SET status = 'done' WHERE id = ?").run(child);
      const parts = ['A', 'B', 'C'];
      const tickets: string[] = [];
      for (const suffix of parts) {
        const ticket = await create('Implementation', `Pending ${suffix}`);
        expectOk(
          await h.call('declare_shared_changes', {
            id: ticket,
            changes: [{ part: `model:Stored${suffix}`, change: 'change' }],
            new_parts: [{ key: `model:Stored${suffix}`, paths: [`src/stored-${suffix}.ts`] }],
          }),
        );
        ready(ticket);
        expectOk(await h.call('claim_lead', { id: ticket }));
        tickets.push(ticket);
      }
      expectOk(
        await h.call('declare_human_review', {
          id: epic,
          run_id: epicRun,
          items: ['Judge the historical release.'],
        }),
      );
      expectOk(
        await h.call('submit_packet', {
          id: epic,
          run_id: epicRun,
          built_from_commit: 'a'.repeat(40),
          estimate: '5 min',
          how: ['Verify target: docket-dev http://127.0.0.1:7421 version fixture.'],
          checked: [],
          changed_files: parts.map((suffix) => `src/stored-${suffix}.ts`),
        }),
      );
      const packetId = (
        sql().prepare('SELECT id FROM packets WHERE item_id = ?').get(epic) as { id: string }
      ).id;
      // Earlier ask modes also left an owner question on the historical packet.
      sql()
        .prepare('UPDATE packets SET held_undeclared = ? WHERE id = ?')
        .run(JSON.stringify(['model:StoredA']), packetId);
      const heldAt = h.server.clock.now().toISOString();
      sql()
        .prepare(
          "INSERT INTO undeclared_holds (id, item_id, packet_id, via, parts, files, state, created_at, updated_at) VALUES ('udh_old_epic_packet', ?, ?, 'submit_packet', ?, ?, 'open', ?, ?)",
        )
        .run(
          epic,
          packetId,
          JSON.stringify(['model:StoredA']),
          JSON.stringify(['src/stored-A.ts']),
          heldAt,
          heldAt,
        );
      const [withLink, withoutLink, ownerDecided] = tickets;
      // Recreate the pre-fix database shape so repair remains exercised after
      // new packets stop writing it. One sequenced link was removed by hand.
      sql().prepare('DELETE FROM part_overlaps WHERE item_a = ? OR item_b = ?').run(epic, epic);
      sql().prepare('DELETE FROM links WHERE from_id = ? OR to_id = ?').run(epic, epic);
      sql()
        .prepare("DELETE FROM item_shared_changes WHERE item_id = ? AND declared_by = 'docket'")
        .run(epic);
      const at = h.server.clock.now().toISOString();
      for (const [n, suffix] of parts.entries()) {
        const ticket = tickets[n]!;
        sql()
          .prepare(
            "INSERT INTO item_shared_changes (id, item_id, part_key, change, declared_by, declared_at, created_at, updated_at) VALUES (?, ?, ?, 'change', 'docket', ?, ?, ?)",
          )
          .run(`isc_stored_${suffix}`, epic, `model:Stored${suffix}`, at, at, at);
        const linkId = n === 1 ? null : `lnk_stored_${suffix}`;
        if (linkId)
          sql()
            .prepare(
              "INSERT INTO links (id, from_id, to_id, type, satisfied_when, created_by, created_at, updated_at) VALUES (?, ?, ?, 'blocks', 'merged', 'docket', ?, ?)",
            )
            .run(linkId, epic, ticket, at, at);
        const [a, b] = epic < ticket ? [epic, ticket] : [ticket, epic];
        sql()
          .prepare(
            "INSERT INTO part_overlaps (id, project_key, item_a, item_b, claimed_first, parts, state, link_id, raised_at, decided_by, decided_at, outcome, reason, evidence, created_at, updated_at) VALUES (?, 'RCP', ?, ?, ?, ?, 'sequenced', ?, ?, ?, ?, 'sequence', 'bare_part', '{}', ?, ?)",
          )
          .run(
            `pov_stored_${suffix}`,
            a,
            b,
            epic,
            JSON.stringify([`model:Stored${suffix}`]),
            linkId,
            at,
            n === 2 ? 'owner' : 'docket',
            at,
            at,
            at,
          );
      }
      const linked = overlap(epic, withLink!) as { state: string; link_id: string | null };
      const handRemoved = overlap(epic, withoutLink!) as { state: string; link_id: string | null };
      expect(linked).toMatchObject({ state: 'sequenced', link_id: expect.any(String) });
      expect(handRemoved).toMatchObject({ state: 'sequenced', link_id: null });
      sql()
        .prepare(
          "INSERT INTO item_shared_changes (id, item_id, part_key, change, declared_by, declared_at, created_at, updated_at) VALUES (?, ?, ?, 'change', 'owner', ?, ?, ?)",
        )
        .run(
          'isc_explicit_epic',
          epic,
          'model:ExplicitEpic',
          h.server.clock.now().toISOString(),
          h.server.clock.now().toISOString(),
          h.server.clock.now().toISOString(),
        );
      sql().prepare('UPDATE items SET status = ? WHERE id = ?').run(status, epic);

      classifyLegacyOverlapsOnce(h.server.runtime); // the same one-time repair used at startup

      expect(
        sql()
          .prepare(
            "SELECT part_key FROM item_shared_changes WHERE item_id = ? AND declared_by = 'docket'",
          )
          .all(epic),
      ).toEqual([]);
      expect(
        sql()
          .prepare(
            "SELECT part_key FROM item_shared_changes WHERE item_id = ? AND declared_by = 'owner'",
          )
          .all(epic),
      ).toEqual([{ part_key: 'model:ExplicitEpic' }]);
      expect(overlap(epic, withLink!)).toBeUndefined();
      expect(overlap(epic, withoutLink!)).toBeUndefined();
      expect(blockers(withLink!)).toEqual([]);
      expect(overlap(epic, ownerDecided!)).toMatchObject({ state: 'sequenced' });
      expect(blockers(ownerDecided!)).toEqual([{ from_id: epic }]);
      expect(sql().prepare('SELECT id FROM undeclared_holds WHERE item_id = ?').all(epic)).toEqual(
        [],
      );
      expect(
        sql().prepare('SELECT state, held_undeclared FROM packets WHERE id = ?').get(packetId),
      ).toEqual({ state: 'open', held_undeclared: null });
      classifyLegacyOverlapsOnce(h.server.runtime);
      expect(sql().prepare('SELECT id FROM undeclared_holds WHERE item_id = ?').all(epic)).toEqual(
        [],
      );
    },
  );

  it('keeps an ordinary Review ticket pending while its PR has not merged', async () => {
    const first = await create('Implementation', 'Review editor');
    expectOk(
      await h.call('declare_shared_changes', {
        id: first,
        changes: [{ part: 'model:ReviewPending', change: 'change' }],
        new_parts: [{ key: 'model:ReviewPending', paths: ['src/review-pending.ts'] }],
      }),
    );
    ready(first);
    const runId = expectOk(await h.call('claim_lead', { id: first })).structured.run_id as string;
    expectOk(
      await h.call('declare_human_review', { id: first, run_id: runId, items: ['Review it.'] }),
    );
    expectOk(
      await h.call('submit_packet', {
        id: first,
        run_id: runId,
        built_from_commit: 'b'.repeat(40),
        estimate: '5 min',
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version fixture.'],
        checked: [],
        changed_files: ['src/review-pending.ts'],
      }),
    );
    const second = await create('Implementation', 'New editor');
    expectOk(
      await h.call('declare_shared_changes', {
        id: second,
        changes: [{ part: 'model:ReviewPending', change: 'change' }],
      }),
    );
    ready(second);
    expectToolError(await h.call('claim_lead', { id: second }, h.b), 'seam_conflict');
    expect(blockers(second)).toEqual([{ from_id: first }]);
  });

  it('still sequences an undeclared model reported by a pending ticket packet', async () => {
    const first = await create('Implementation', 'First pending packet editor');
    expectOk(
      await h.call('declare_shared_changes', {
        id: first,
        changes: [{ part: 'model:TicketPacket', change: 'change' }],
        new_parts: [{ key: 'model:TicketPacket', paths: ['src/ticket-packet.ts'] }],
      }),
    );
    ready(first);
    expectOk(await h.call('claim_lead', { id: first }));
    const second = await create('Implementation', 'Second pending packet editor');
    ready(second);
    const runId = expectOk(await h.call('claim_lead', { id: second }, h.b)).structured
      .run_id as string;
    expectOk(
      await h.call('declare_human_review', {
        id: second,
        run_id: runId,
        items: ['Review this edit.'],
      }),
    );
    expectOk(
      await h.call('submit_packet', {
        id: second,
        run_id: runId,
        built_from_commit: 'c'.repeat(40),
        estimate: '5 min',
        how: ['Verify target: docket-dev http://127.0.0.1:7421 version fixture.'],
        checked: [],
        changed_files: ['src/ticket-packet.ts'],
      }),
    );
    expect(overlap(first, second)).toMatchObject({ state: 'sequenced' });
    expect(blockers(second)).toEqual([{ from_id: first }]);
  });

  it('does not create a new overlap from files reported by a ticket as it closes Done', async () => {
    await h.close();
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: 'release' } });
    const closing = await create('Implementation', 'Already delivered');
    ready(closing);
    expectOk(await h.call('claim_lead', { id: closing }));
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(closing);
    h.server.clock.advance(1_000);
    const pending = await create('Implementation', 'Pending editor');
    expectOk(
      await h.call('declare_shared_changes', {
        id: pending,
        changes: [{ part: 'model:CloseHistory', change: 'change' }],
        new_parts: [{ key: 'model:CloseHistory', paths: ['src/close-history.ts'] }],
      }),
    );
    ready(pending);
    expectOk(await h.call('claim_lead', { id: pending }, h.b));
    sql().prepare("UPDATE items SET status = 'progress' WHERE id = ?").run(pending);

    expectOk(
      await h.call('set_status', {
        id: closing,
        status: 'done',
        changed_files: ['src/close-history.ts'],
      }),
    );
    expect(sql().prepare('SELECT status FROM items WHERE id = ?').get(closing)).toEqual({
      status: 'done',
    });
    expect(overlap(closing, pending)).toBeUndefined();
    expect(blockers(pending)).toEqual([]);
    expect(blockers(closing)).toEqual([]);
  });

  it('repairs more than one bounded batch of stored epic changes', async () => {
    const epic = await create('Epic', 'Many historical packet files');
    const at = h.server.clock.now().toISOString();
    const insert = sql().prepare(
      "INSERT INTO item_shared_changes (id, item_id, part_key, change, declared_by, declared_at, created_at, updated_at) VALUES (?, ?, ?, 'change', 'docket', ?, ?, ?)",
    );
    for (let n = 0; n < 129; n++)
      insert.run(`isc_batch_${n}`, epic, `model:Historical${n}`, at, at, at);

    const prepare = vi.spyOn(sql(), 'prepare');
    classifyLegacyOverlapsOnce(h.server.runtime);
    const batchReads = prepare.mock.calls
      .map(([query]) => String(query))
      .filter((query) => query.includes('FROM item_shared_changes c JOIN items i'));
    expect(batchReads).toHaveLength(1); // the prepared bounded query is reused for every batch
    expect(batchReads.every((query) => /ORDER BY c\.id LIMIT 128/.test(query))).toBe(true);
    expect(
      sql().prepare('SELECT count(*) AS n FROM item_shared_changes WHERE item_id = ?').get(epic),
    ).toEqual({ n: 0 });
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
