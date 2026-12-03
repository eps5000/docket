import { afterEach, describe, expect, it } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import { SYSTEM_ACTOR } from '../../src/domain/write.js';
import { expectOk, expectValidation, startHarness, type ContractHarness } from './harness.js';

let h: ContractHarness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function create(type: string, epic?: string): Promise<string> {
  const result = expectOk(
    await h!.call('create_item', {
      project: 'RCP',
      type,
      title: `DKT-235 ${type}`,
      status: 'planning',
      ...(epic ? { epic } : {}),
    }),
  );
  return (result.structured.item as { id: string }).id;
}

describe('DKT-235 cross-epic ticket dependency rule', () => {
  it('refuses a blocks link across epics and preserves valid boundaries', async () => {
    h = await startHarness();
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const same = await create('Task', a);
    const other = await create('Task', b);
    const standalone = await create('Task');

    const refused = expectValidation(
      await h.call('link_items', { from, to: other, type: 'blocks' }),
    );
    expect(refused.message).toContain(`${from} in epic ${a}`);
    expect(refused.message).toContain(`${other} in epic ${b}`);
    expect(refused.message).toContain(`Link ${a} to ${b} instead`);
    expect(refused.message).toContain('move the tickets into the same epic');
    expect(refused.details).toMatchObject({ from_epic: a, to_epic: b });
    const before = (
      h.server.runtime.db.sqlite.prepare('SELECT count(*) AS n FROM items').get() as { n: number }
    ).n;
    const onCreate = expectValidation(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title: 'Cross-epic blocked create',
        status: 'planning',
        epic: b,
        blocked_by: [from],
      }),
    );
    expect(onCreate.message).toContain(`in epic ${a}`);
    expect(onCreate.message).toContain(`in epic ${b}`);
    expect(
      (h.server.runtime.db.sqlite.prepare('SELECT count(*) AS n FROM items').get() as { n: number })
        .n,
    ).toBe(before);
    expectOk(await h.call('link_items', { from: a, to: b, type: 'blocks' }));
    expectOk(await h.call('link_items', { from, to: same, type: 'blocks' }));
    expectOk(await h.call('link_items', { from: standalone, to: other, type: 'blocks' }));
    expectOk(
      await h.call('link_items', {
        from: other,
        to: standalone,
        type: 'relates',
        reason: 'Related work',
      }),
    );

    // An old same-epic link also cannot be updated after its tickets move apart.
    h.server.runtime.db.sqlite.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(b, same);
    expectValidation(
      await h.call('link_items', { from, to: same, type: 'blocks', reason: 'Changed reason' }),
    );
  });

  it('lists pre-existing invalid links on both epic pages and in the digest', async () => {
    h = await startHarness();
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const moved = await create('Task', a);
    const link = expectOk(await h.call('link_items', { from, to: moved, type: 'blocks' }));
    h.server.runtime.db.sqlite.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(b, moved);

    const read = readContext(h.server.runtime.db, SYSTEM_ACTOR, new Date());
    for (const epic of [a, b]) {
      expect(
        h.server.runtime.services.views.itemDetail(read, { id: epic }).cross_epic_links,
      ).toEqual([{ link_id: link.structured.link_id, from, to: moved, from_epic: a, to_epic: b }]);
    }
    const digest = expectOk(await h.call('get_digest', { project: 'RCP' }));
    const cross = digest.structured.cross_epic_links as {
      total: number;
      rows: { from: string; to: string; from_epic: string; to_epic: string }[];
    };
    expect(cross.total).toBeGreaterThanOrEqual(1);
    expect(cross.rows).toContainEqual(
      expect.objectContaining({ from, to: moved, from_epic: a, to_epic: b }),
    );
    expect(digest.text).toContain('link the epics, or move the tickets into the same epic');

    const producer = expectOk(await h.call('claim_lead', { id: a, agent_label: 'producer' }))
      .structured.run_id as string;
    const verifier = expectOk(
      await h.call('start_run', { id: a, parent_run_id: producer, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    const blocked = expectValidation(
      await h.call(
        'add_note',
        { id: a, run_id: verifier, text: 'Readiness pass', readiness: 'pass', tickets: [from] },
        h.b,
      ),
    );
    expect(blocked.message).toContain('cross-epic ticket dependency');
    expect(blocked.message).toContain('readiness: gaps');
    expectOk(
      await h.call(
        'add_note',
        {
          id: a,
          run_id: verifier,
          text: 'Cross-epic link gap',
          readiness: 'gaps',
          tickets: [from],
        },
        h.b,
      ),
    );
  });
});
