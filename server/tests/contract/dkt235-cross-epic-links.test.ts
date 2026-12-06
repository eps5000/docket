import { afterEach, describe, expect, it } from 'vitest';
import { readContext } from '../../src/domain/contracts.js';
import {
  CROSS_EPIC_TICKET_LINKS_FOR_TICKETS_SQL,
  crossEpicTicketLinksForTickets,
} from '../../src/domain/links.js';
import { OWNER_ACTOR, SYSTEM_ACTOR } from '../../src/domain/write.js';
import { commitPlan } from '../../src/import/jira/commit.js';
import { mapSnapshot } from '../../src/import/jira/mapper.js';
import { buildReport } from '../../src/import/jira/report.js';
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

function version(id: string): number {
  return (
    h!.server.runtime.db.sqlite.prepare('SELECT version FROM items WHERE id = ?').get(id) as {
      version: number;
    }
  ).version;
}

describe('DKT-235 cross-epic ticket dependency rule', () => {
  it('refuses a blocks link across epics and preserves valid boundaries', async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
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
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const moved = await create('Task', a);
    const link = expectOk(await h.call('link_items', { from, to: moved, type: 'blocks' }));
    // DKT-238's declaration prerequisite is satisfied before the historical pass.
    expectOk(await h.call('declare_shared_changes', { id: from, none: true }));
    expectOk(await h.call('declare_shared_changes', { id: moved, none: true }));
    const producer = expectOk(await h.call('claim_lead', { id: a, agent_label: 'producer' }))
      .structured.run_id as string;
    const verifier = expectOk(
      await h.call('start_run', { id: a, parent_run_id: producer, agent_label: 'verifier' }, h.b),
    ).structured.run_id as string;
    expectOk(
      await h.call(
        'add_note',
        {
          id: a,
          run_id: verifier,
          text: 'Passed before the epic boundary changed',
          readiness: 'pass',
          tickets: [from, moved],
        },
        h.b,
      ),
    );
    h.server.runtime.db.sqlite.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(b, moved);

    for (const ticket of [from, moved]) {
      const refused = expectValidation(
        await h.call('claim_lead', { id: ticket, agent_label: 'implementer' }),
      );
      expect(refused.message).toContain(`link ${link.structured.link_id}`);
      expect(refused.message).toContain(
        `Link the epics instead, or move the tickets into the same epic`,
      );
      expect(refused.message).toContain('do not claim or start');
    }

    const read = readContext(h.server.runtime.db, SYSTEM_ACTOR, new Date());
    for (const epic of [a, b]) {
      expect(
        h.server.runtime.services.views.itemDetail(read, { id: epic }).cross_epic_links,
      ).toEqual([{ link_id: link.structured.link_id, from, to: moved, from_epic: a, to_epic: b }]);
    }
    for (const ticket of [from, moved]) {
      const detail = h.server.runtime.services.views.itemDetail(read, { id: ticket });
      expect(detail.cross_epic_links).toEqual([
        { link_id: link.structured.link_id, from, to: moved, from_epic: a, to_epic: b },
      ]);
      expect(detail.problems).toContainEqual(
        expect.objectContaining({
          kind: 'cross_epic_link',
          link_id: link.structured.link_id,
          related: [from, moved],
          explanation: expect.objectContaining({
            fix: expect.stringContaining('Link'),
          }),
        }),
      );
    }
    expect(
      h.server.runtime.services.views.itemDetail(read, { id: a }).epic_planning?.readiness?.tickets,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: from, current: false }),
        expect.objectContaining({ id: moved, current: false }),
      ]),
    );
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

    const blocked = expectValidation(
      await h.call(
        'add_note',
        { id: a, run_id: verifier, text: 'Readiness pass', readiness: 'pass', tickets: [from] },
        h.b,
      ),
    );
    expect(blocked.message).toContain('cross-epic ticket dependency');
    expect(blocked.message).toContain('readiness: gaps');
    // The link remains the actionable refusal even if the ticket also lacks
    // DKT-238's declaration prerequisite.
    h.server.runtime.db.sqlite
      .prepare('UPDATE items SET shared_none_at = NULL WHERE id = ?')
      .run(from);
    const alsoUndeclared = expectValidation(
      await h.call(
        'add_note',
        {
          id: a,
          run_id: verifier,
          text: 'Readiness pass again',
          readiness: 'pass',
          tickets: [from],
        },
        h.b,
      ),
    );
    expect(alsoUndeclared.message).toContain(`link ${link.structured.link_id}`);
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
    const ready = expectValidation(
      await h.call('set_status', { id: from, status: 'ready', run_id: producer }),
    );
    expect(ready.message).toContain('cross-epic ticket dependency');
    expect(ready.message).toContain(a);
    expect(ready.message).toContain(b);
  });

  it('refuses an explicit ticket start and a child run after a legacy link crosses epics', async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const to = await create('Task', a);
    const link = expectOk(await h.call('link_items', { from, to, type: 'blocks' }));
    const sql = h.server.runtime.db.sqlite;
    sql.prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?, ?)").run(a, from, to);
    const epicLead = expectOk(await h.call('claim_lead', { id: a, agent_label: 'producer' }))
      .structured.run_id as string;
    const ticketLead = expectOk(
      await h.call('claim_lead', { id: from, agent_label: 'implementer' }),
    ).structured.run_id as string;
    expect(ticketLead).toMatch(/^run_/);
    sql.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(b, to);

    const explicit = expectValidation(
      await h.call('set_status', { id: to, status: 'progress', run_id: epicLead }),
    );
    expect(explicit.message).toContain(`link ${link.structured.link_id}`);
    const child = expectValidation(
      await h.call(
        'start_run',
        { id: from, parent_run_id: ticketLead, agent_label: 'verifier' },
        h.b,
      ),
    );
    expect(child.message).toContain(`link ${link.structured.link_id}`);
    expect(child.message).toContain('move the tickets into the same epic');
  });

  it('keeps both ends out of Startable and Pick next with indexed endpoint reads', async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const to = await create('Task', a);
    const link = expectOk(await h.call('link_items', { from, to, type: 'blocks' }));
    const sql = h.server.runtime.db.sqlite;
    sql.prepare("UPDATE items SET status = 'ready' WHERE id IN (?, ?, ?, ?)").run(a, b, from, to);
    expectOk(await h.call('claim_lead', { id: a, agent_label: 'producer-a' }));
    expectOk(await h.call('claim_lead', { id: b, agent_label: 'producer-b' }));
    sql.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(b, to);

    const ready = expectOk(
      await h.call('search_items', { project: 'RCP', filter: 'ready_to_start' }),
    ).structured.items as { id: string }[];
    expect(ready.map((item) => item.id)).not.toContain(from);
    expect(ready.map((item) => item.id)).not.toContain(to);
    const pick = h.server.runtime.services.subgraph.pickEpic(
      readContext(h.server.runtime.db, OWNER_ACTOR, new Date()),
      { key: 'RCP' },
    );
    for (const epic of [a, b]) {
      const row = pick.epics.find((item) => item.id === epic)!;
      expect(row.can_start.first.map((item) => item.id)).not.toContain(from);
      expect(row.can_start.first.map((item) => item.id)).not.toContain(to);
    }
    for (const ticket of [from, to]) {
      const refused = expectValidation(await h.call('claim_lead', { id: ticket }));
      expect(refused.message).toContain(`link ${link.structured.link_id}`);
    }

    expect(crossEpicTicketLinksForTickets(h.server.runtime.db, [from, to])).toHaveLength(1);
    const plan = sql
      .prepare(`EXPLAIN QUERY PLAN ${CROSS_EPIC_TICKET_LINKS_FOR_TICKETS_SQL}`)
      .all(JSON.stringify([from, to]), JSON.stringify([from, to])) as { detail: string }[];
    const linkReads = plan.map((step) => step.detail).filter((detail) => /\bl\b/.test(detail));
    expect(linkReads.some((detail) => detail.includes('links_from_to_type'))).toBe(true);
    expect(linkReads.some((detail) => detail.includes('links_to'))).toBe(true);
    expect(linkReads.every((detail) => !/SCAN l\b/.test(detail))).toBe(true);
  });

  it('refuses a ticket move that would turn a valid blocker into a cross-epic link', async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const other = await create('Task', a);
    const to = await create('Task', a);
    const link = expectOk(await h.call('link_items', { from, to, type: 'blocks' }));
    const second = expectOk(await h.call('link_items', { from: other, to, type: 'blocks' }));

    const refused = expectValidation(
      await h.call('update_item', { id: to, expected_version: version(to), epic: b }),
    );
    expect(refused.message).toContain(from);
    expect(refused.message).toContain(other);
    expect(refused.message).toContain(to);
    expect(refused.message).toContain(a);
    expect(refused.message).toContain(b);
    expect(refused.message).toContain('link the epics');
    expect(refused.message).toContain('move the related ticket');
    expect(refused.details).toMatchObject({
      links: [{ link_id: link.structured.link_id }, { link_id: second.structured.link_id }],
    });
    expect(
      (
        h.server.runtime.db.sqlite.prepare('SELECT epic_id FROM items WHERE id = ?').get(to) as {
          epic_id: string;
        }
      ).epic_id,
    ).toBe(a);
  });

  it('maps a Jira ticket blocker across epics to flagged relates with a reason', async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const issue = (id: string, type: string, parent?: string, outward?: string) => ({
      id,
      key: `JX-${id}`,
      fields: {
        summary: `${type} ${id}`,
        issuetype: { name: type },
        status: { name: 'To Do', statusCategory: { key: 'new' } },
        ...(parent ? { parent: { key: parent } } : {}),
        ...(outward
          ? {
              issuelinks: [
                { id: 'jira-link-1', type: { name: 'Blocks' }, outwardIssue: { key: outward } },
              ],
            }
          : {}),
      },
    });
    const plan = mapSnapshot({
      site: 'https://jira.example.test',
      project: { key: 'JX', name: 'Jira cross-epic fixture' },
      fields: [],
      issues: [
        issue('1', 'Epic'),
        issue('2', 'Epic'),
        issue('3', 'Task', 'JX-1', 'JX-4'),
        issue('4', 'Task', 'JX-2'),
      ],
      comments: {},
    });
    expect(plan.links).toEqual([
      expect.objectContaining({
        from: 'JX-3',
        to: 'JX-4',
        type: 'relates',
        reason: 'cross-epic dependency from Jira; reshape as an epic dependency',
      }),
    ]);
    expect(plan.outcomes.find((row) => row.key === 'JX-3')?.reasons.join(' ')).toContain(
      'cross-epic',
    );
    const { result } = h.server.runtime.write.run(
      { actor: OWNER_ACTOR, operation: 'test.jira_import', args: {} },
      (w) =>
        commitPlan(w, {
          import_id: 'imp_dkt235',
          site: 'https://jira.example.test',
          plan,
          report: buildReport(plan),
          target: { kind: 'new', key: 'JX', name: 'Jira cross-epic fixture' },
          docsDir: h!.server.runtime.config.paths.docs,
          documents: h!.server.runtime.services.documents,
          known: [],
        }),
    );
    const link = h.server.runtime.db.sqlite
      .prepare('SELECT type, reason FROM links WHERE from_id = ? AND to_id = ?')
      .get(result.ids.get('JX-3'), result.ids.get('JX-4')) as {
      type: string;
      reason: string | null;
    };
    expect(link).toEqual({
      type: 'relates',
      reason: 'cross-epic dependency from Jira; reshape as an epic dependency',
    });
  });

  it('keeps a legacy cross-epic blocker on the original when splitting', async () => {
    h = await startHarness({ env: { DOCKET_ENGINE_WRITES: '' } });
    const a = await create('Epic');
    const b = await create('Epic');
    const from = await create('Task', a);
    const source = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title: 'Legacy split source',
        epic: a,
        status: 'planning',
        acceptance: ['Keep original work', 'Move part of work'],
      }),
    ).structured.item as { id: string };
    const link = expectOk(await h.call('link_items', { from, to: source.id, type: 'blocks' }));
    h.server.runtime.db.sqlite.prepare('UPDATE items SET epic_id = ? WHERE id = ?').run(b, from);

    const split = expectOk(
      await h.call('create_item', {
        project: 'RCP',
        type: 'Task',
        title: 'Safe split part',
        split_from: {
          id: source.id,
          expected_version: version(source.id),
          move: [2],
          relation: 'none',
          also: [{ kind: 'blocker', id: from, copy: true }],
        },
      }),
    ).structured.item as { id: string };
    const rows = h.server.runtime.db.sqlite
      .prepare("SELECT id, to_id FROM links WHERE from_id = ? AND type = 'blocks'")
      .all(from) as { id: string; to_id: string }[];
    expect(rows).toEqual([{ id: link.structured.link_id, to_id: source.id }]);
    expect(rows.some((row) => row.to_id === split.id)).toBe(false);
    const read = readContext(h.server.runtime.db, SYSTEM_ACTOR, new Date());
    expect(
      h.server.runtime.services.views.itemDetail(read, { id: a }).cross_epic_links,
    ).toHaveLength(1);
  });
});
